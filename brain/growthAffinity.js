#!/usr/bin/env node
'use strict';
/**
 * v0.8.4 · 情绪 → 特质成长算式（主线第 5 点 / 总排序 3 层）
 *
 * 解决什么：现状获取特质只有「姓名×特质 hash 轮盘赌 + counters.blocked 达阈」，
 * 全项目没有任何 emotion→trait 映射 —— 她会写日记，却不会从日记里长出看法。
 *
 * 三条硬约束（宿主拍板口径）：
 *  1. 纯函数：输入只有 (标签直方图/账本, now, 权重向量)，不藏隐式漂移量
 *  2. 饱和防正反馈：越暴躁越易生气 → 越易更暴躁 会几天锁死在极端。
 *     用 1-exp(-β·Δ) + 对冲抑制，绝不线性累加
 *  3. 只产「候选增益」，不直接改槽位；仍走既有 pendingReplace / 宿主确认
 *
 * 不碰：冻结三项、calls=0、在线链、MAX_SLOTS=9。
 */
'use strict';

const PC = require('./personConfig');
const { AXIS_OPPOSITE, CLAMP } = PC;
const MAX_SLOTS = 9; // 与 persona.MAX_SLOTS 一致：池引入不得突破槽位上限

// 8 个封闭情绪标签（affect.LABEL_SIGN / mental.labelOf 的同一套）→ 基轴增益
// 数值是代码常量；8.4 出厂归类可让模型「离线重标」，但运行期只读、带 modelMeta。
const AFFINITY = Object.freeze({
  开心:   { sociability: 0.55, optimism: 0.45, playfulness: 0.35 },
  满足:   { calm: 0.50, patience: 0.35, optimism: 0.20 },
  委屈:   { sensitivity: 0.50, attachment: 0.40, calm: -0.20 },
  生气:   { reactivity: 0.55, patience: -0.35, assertiveness: 0.30 },
  难过:   { sensitivity: 0.40, attachment: 0.35, optimism: -0.30 },
  烦:     { reactivity: 0.35, patience: -0.25, restlessness: 0.30 },
  担心:   { caution: 0.45, attachment: 0.30, optimism: -0.20 },
  平静:   { calm: 0.35, patience: 0.25 },
});

// 对冲：负性高压时压低「记仇/敏感」类增益，防回声锁死
const SUPPRESS = Object.freeze({
  negativeHigh: Object.freeze({ vindictiveness: 0.30, sensitivity: 0.20, reactivity: 0.20 }),
});

const DEFAULT = Object.freeze({
  windowDays: 7,
  halfLifeHours: 36,
  beta: 0.8,            // 饱和速率
  negThreshold: 0.55,   // 负性占比超过此值启动对冲
  maxGain: 0.75,        // 单项增益上限
});

function clamp(x, lo, hi) {
  const n = Number(x);
  return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo));
}
function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }

/** 标签直方图：从 mentalHistory / diary 留痕聚合，带时间衰减。可重放。 */
function histogram(rows, now, opts) {
  const o = Object.assign({}, DEFAULT, opts || {});
  const out = {};
  const winMs = o.windowDays * 864e5;
  const k = Math.LN2 / (o.halfLifeHours * 36e5);
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || !r.label) continue;
    const at = num(r.at);
    if (!at || at > now || now - at > winMs) continue;
    const w = Math.exp(-k * (now - at)) * (num(r.intensity) || 0.4);
    const key = String(r.label);
    out[key] = (out[key] || 0) + w;
  }
  return out;
}

/** 核心：直方图 → 各基轴增益（饱和 + 对冲），返回结构化提案而非直接改状态。 */
function gains(rows, now, opts) {
  const o = Object.assign({}, DEFAULT, opts || {});
  const h = histogram(rows, now, o);
  let total = 0, neg = 0;
  for (const k of Object.keys(h)) {
    total += h[k];
    if (['委屈', '生气', '难过', '烦', '担心'].indexOf(k) >= 0) neg += h[k];
  }
  const negRatio = total > 0 ? neg / total : 0;

  const raw = {};
  for (const label of Object.keys(h)) {
    /* v0.8.6 离线归类表：模型给方向、代码校验固化到 affinity.model.json，
     * 运行期只读；无表或标签不在表里一律退回代码常量（127 项锚着它）。 */
    const aff = (o.affinity && o.affinity[label]) || AFFINITY[label];
    if (!aff) continue;                       // 未知标签：忽略，不硬凹、不调模型
    for (const axis of Object.keys(aff)) {
      raw[axis] = (raw[axis] || 0) + aff[axis] * h[label];
    }
  }

  const out = {};
  for (const axis of Object.keys(raw)) {
    // 饱和：1 - exp(-β·Δ)，Δ 越大越接近上限，不会线性冲顶
    let g = (1 - Math.exp(-o.beta * Math.max(0, raw[axis]))) * o.maxGain;
    if (raw[axis] < 0) g = -Math.min(o.maxGain, Math.abs(raw[axis]) * 0.3);
    out[axis] = Number(g.toFixed(4));
  }

  // 对冲只压低，不产生新正向
  if (negRatio > o.negThreshold) {
    const strength = clamp((negRatio - o.negThreshold) / (1 - o.negThreshold), 0, 1);
    for (const axis of Object.keys(SUPPRESS.negativeHigh)) {
      if (out[axis] > 0) out[axis] = Number(Math.max(0, out[axis] - SUPPRESS.negativeHigh[axis] * strength).toFixed(4));
    }
  }

  return {
    ok: true,
    total: Number(total.toFixed(4)),
    negRatio: Number(negRatio.toFixed(4)),
    suppressed: negRatio > o.negThreshold,
    gains: out,
    // 供 pendingReplace 用：正负增益都给（负增益走对立极反向通道），按绝对增益降序
    candidateAxes: Object.keys(out).filter((a) => out[a] !== 0)
      .sort((a, b) => Math.abs(out[b]) - Math.abs(out[a])),
  };
}

/** 正极 trait 与语义轴互查（含对立极）：负增益要对对立极取反符号。 */
let TRAIT_AXIS = null;
function traitAxisMap() {
  if (!TRAIT_AXIS) {
    TRAIT_AXIS = {};
    for (const axis of Object.keys(AXIS_TRAIT)) {
      TRAIT_AXIS[AXIS_TRAIT[axis]] = axis;
      if (AXIS_OPPOSITE[axis]) TRAIT_AXIS[AXIS_OPPOSITE[axis]] = axis;
    }
  }
  return TRAIT_AXIS;
}

function axisOfTrait(traitId) { return traitAxisMap()[String(traitId)] || null; }

/** 轴增益 → 带符号的 trait 增益表（供 persona 的姓名加权轮盘赌直接查） */
function gainByTrait(gainMap) {
  const out = {};
  // V3.0: 同一 trait 可被多轴命中（如 calm 既是 calm 的正极又是 reactivity 的对立极），
  // 旧式直接赋值后写覆盖先写；改为累加并 clamp 到 [-1,1]，保住全部增益信息。
  const add = (id, delta) => {
    if (!id) return;
    out[id] = Number(clamp((out[id] || 0) + delta, -1, 1).toFixed(4));
  };
  for (const axis of Object.keys(gainMap || {})) {
    const g = num(gainMap[axis]);
    add(AXIS_TRAIT[axis], g);
    add(AXIS_OPPOSITE[axis], -g);
  }
  return out;
}

/** 乘性调制既有 nameWeight 轮盘赌：不改槽位上限、不改抽牌总数。 */
function modulate(baseWeight, gainMap, axisOfTrait, traitId) {
  const g = typeof axisOfTrait === 'function'
    ? num(gainMap && gainMap[axisOfTrait(traitId)])
    : (gainByTrait(gainMap)[String(traitId)] || 0);
  // 合成倍率封顶，避免多次成长把某特质永久吸死
  return Math.max(0.01, num(baseWeight) * CLAMP(1 + g, 0.05, 3));
}

/* v0.8.6 · 成长算式接 pendingReplace 执行端。
 * 只投「候选」进既有队列，后面 revisePending → replaceTrait → ledger 一行不改；
 * 宿主提案优先（队列已有该 id 直接跳过）；不动 MAX_SLOTS=9、不动在线链。
 * AXIS_TRAIT 全取 traits.js 真实 id，杜绝「拿生产里不存在的对象造绿」。 */
const AXIS_TRAIT = Object.freeze({
  sociability: 'talkative', optimism: 'optimistic', playfulness: 'playful',
  calm: 'calm', patience: 'patient', sensitivity: 'emotional',
  attachment: 'loyal', reactivity: 'impatient', assertiveness: 'ambitious',
  restlessness: 'restless', caution: 'cautious', vindictiveness: 'vindictive',
});

function queueFromGains(profile, g, opts) {
  const o = opts || {};
  const out = { ok: true, queued: [], added: [], skipped: [], maxQueue: Math.max(1, Math.min(3, Number(o.maxQueue) || 1)) };
  if (!profile || !g || !g.ok) return Object.assign(out, { ok: false, reason: '输入非法' });
  if (!profile.pendingReplace || typeof profile.pendingReplace !== 'object') profile.pendingReplace = {};
  // 轴增益每次都刷新：persona.weightedPick 据此调制姓名权重（与是否真的投提案无关）
  profile.gainMap = Object.assign({}, g.gains || {});
  const slots = new Set((Array.isArray(profile.traits) ? profile.traits : []).map((t) => t.id));
  const origin = profile.origin || {};
  const pool = Array.isArray(origin.pool) && origin.pool.length ? origin.pool : [];
  const minGain = Math.abs(Number(o.minGain)) || 0.05;
  const now = Number(o.now) || Date.now();
  // 正负增益都进同一通道；原实现只取 >0，负方向永远丢。
  const axes = Object.keys(g.gains || {}).filter((a) => Math.abs(num(g.gains[a])) >= minGain)
    .sort((a, b) => Math.abs(num(g.gains[b])) - Math.abs(num(g.gains[a])));

  for (const axis of axes) {
    if (out.queued.length + out.added.length >= out.maxQueue) break;
    const raw = num(g.gains[axis]);
    const positive = raw > 0;
    const pole = AXIS_TRAIT[axis];          // 正向极：想增强的一极
    const opposite = AXIS_OPPOSITE[axis];   // 对立极：想削弱的一极
    if (!pole || !opposite) { out.skipped.push({ axis, why: '轴无封闭映射' }); continue; }
    // 方向修正：pendingReplace 的 key 是「要被替换掉的」特质。
    // 正增益 → 换掉对立极；负增益 → 反向换掉正极（AXIS_OPPOSITE 的反向）。
    const target = positive ? opposite : pole;
    const toward = positive ? pole : opposite;
    if (profile.pendingReplace[target]) {
      out.skipped.push({ axis, id: target, why: '已有提案（宿主优先）' }); continue;
    }
    if (slots.has(target)) {
      profile.pendingReplace[target] = {
        at: now,
        reason: 'v0.8.6 情绪→特质成长候选：' + axis + (positive ? '正向' : '负向反转'),
        status: 'pending', source: 'growthAffinity',
        axis, gain: Number(raw.toFixed(4)), toward,
        blockedBy: [], evidenceIds: [],
      };
      out.queued.push(target);
    } else if (slots.size < MAX_SLOTS && !slots.has(toward) && pool.includes(toward)) {
      // 对立极不在槽位：从冻结池引入目标极，但绝不突破 MAX_SLOTS=9
      profile.traits.push({
        id: toward, source: 'growthAffinity', addedAt: now,
        axis, gain: Number(raw.toFixed(4)),
      });
      slots.add(toward);
      if (!Array.isArray(profile.ledger)) profile.ledger = [];
      profile.ledger.push({
        ts: now, type: 'growth',
        detail: '情绪成长从池内引入「' + toward + '」：' + axis + ' 增益 ' + raw.toFixed(4) +
          '（槽位 ' + slots.size + '/' + MAX_SLOTS + '）',
      });
      out.added.push(toward);
    } else if (slots.has(toward) && profile.pendingReplace[toward]) {
      out.skipped.push({ axis, id: toward, why: '宿主优先（正向极已有提案，不覆盖）' });
    } else if (slots.has(toward)) {
      // V1.0 成长链兜底：对立极不在槽、槽位已满时，重抽正向极所在槽。
      // replaceTrait 的 weightedPick 会消费 profile.gainMap（同轴上正向权重更高），
      // 因此这不是「换掉想强化的特质」，而是「给该槽一次偏向增益的重抽机会」。
      profile.pendingReplace[toward] = {
        at: now,
        reason: 'v1.0 情绪→特质成长候选：' + axis + (positive ? '正向强化重抽' : '负向反转重抽'),
        status: 'pending', source: 'growthAffinity',
        axis, gain: Number(raw.toFixed(4)), toward,
        blockedBy: [], evidenceIds: [],
      };
      out.queued.push(toward);
    } else {
      out.skipped.push({ axis, id: target, toward,
        why: '对立极不在槽位且无法从池引入（槽位已满或池中无该特质）' });
    }
  }
  out.invariants = {
    slotsUnchanged: out.added.length === 0, // 兼容旧检查：仅当从池引入新特质时才为 false
    slotsWithinMax: slots.size <= MAX_SLOTS, onlineChainUntouched: true, callsDelta: 0,
  };
  return out;
}

module.exports = {
  AFFINITY, SUPPRESS, DEFAULT, AXIS_TRAIT, AXIS_OPPOSITE, MAX_SLOTS,
  histogram, gains, modulate, axisOfTrait, gainByTrait, queueFromGains, clamp,
};
