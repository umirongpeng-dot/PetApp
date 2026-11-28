'use strict';

/**
 * 统一心情读数（主线 A）
 * ------------------------------------------------------------
 * 解决的问题：系统里原本有两个都叫 mental 的对象——
 *   A 套 affect.mentalFrom(mood 记忆, 48h) → 管 salience / lowerBound / buildPrompt「心情：」
 *   B 套 mental.step(一句话, 45m/20m)     → 管 mentalHint / 日记概率 / logMental
 * 两者互不通信，主人问「你刚才不是还挺开心吗」内部没有单一答案。
 *
 * 本模块不删任何一套，只给它们一个共同出口：
 *   baseline = 心境（长、淡、无明确对象）  ← affect.moodRows 派生量，不独立存储
 *   event    = 情绪（短、有对象、带唤醒）  ← mental.decay(mindState.mental)
 *   read()   = 两者合成，所有消费端只读这一个读数
 *
 * 三条前提原样保住：
 *   ① valence 是派生量，不独立存储（每次 read 重算）
 *   ② 48h 自动归中性（baseline 来自 mood 记忆自身衰减）
 *   ③ sampleValence 仍采 event 冲量，不采合成值 —— θ_val 校准语义不变
 *
 * 纯代码、零模型、可离线单测；不写任何状态。
 */
const affect = require('./affect');
const mental = require('./mental');

const HOUR_MS = 3600000;

/** V1.0 平方耦合：w=|event.valence|∈[0,1]，实际贡献 = event.valence × w = sign(v)·v²；弱事件被平方压低、强事件接近全额，且保留原符号 */
const EVENT_COUPLING = 1.0;
/** 无事件时的静息唤醒（与 mental.AROUSAL_BASE 对齐，避免两处常量漂移） */
const AROUSAL_BASE = mental.AROUSAL_BASE;

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

/** 背景分量：mood 记忆加权 → { valence, label, source, rows } */
function baselineOf(memory, now) {
  if (!memory || !memory.state || !Array.isArray(memory.state.active)) {
    return { valence: 0, label: '平静', source: 'host', rows: [] };
  }
  let rows = [];
  try { rows = affect.moodRows(memory, now) || []; } catch { rows = []; }
  const valence = affect.valenceFromRows(rows);
  const top = rows.find((r) => affect.matchWords(r.text).length) || null;
  let label = top ? affect.labelFrom(top.text) : null;
  if (!label || !affect.LABELS.includes(label)) {
    label = valence > 0.05 ? '满足' : valence < -0.05 ? '烦' : '平静';
  }
  const source = top && affect.SOURCES.includes(top.source) ? top.source : 'host';
  return { valence, label, source, rows };
}

/** 事件分量：读时衰减，不跑定时器、不写快照 */
function eventOf(eventState, now) {
  if (!eventState || !Number.isFinite(Number(eventState.at))) {
    return {
      valence: 0, arousal: AROUSAL_BASE, intensity: 0, label: '平静',
      kind: '', note: '', cause: '', active: false,
    };
  }
  const d = mental.decay(eventState, now);
  return {
    valence: Number(d.valence) || 0,
    arousal: Number(d.arousal) || AROUSAL_BASE,
    intensity: Number(d.intensity) || 0,
    label: d.label || '平静',
    kind: eventState.kind || '',
    note: eventState.note || '',
    cause: eventState.cause || '',
    active: Math.abs(Number(d.valence) || 0) > 0.005 || Number(d.intensity) > 0.01,
  };
}

/**
 * 唯一对外读数。
 * @param {object} o
 * @param {object|null} o.memory      Memory 实例（可为 null）
 * @param {number}      o.now
 * @param {object|null} o.eventState  mindState.mental（mental.step 的持久化 state）
 * @returns 兼容旧 mental 对象字段 + baseline / event / origin / arousal / intensity / kind
 */
function read({ memory = null, now = Date.now(), eventState = null } = {}) {
  const baseline = baselineOf(memory, now);
  const event = eventOf(eventState, now);

  // 弱事件自动被压低（|v|=0.2 只贡献 0.04），强事件全额叠加
  const w = clamp(Math.abs(event.valence), 0, 1);
  const valence = Number(clamp(
    baseline.valence + event.valence * w * EVENT_COUPLING, -1, 1,
  ).toFixed(3));
  const arousal = Number(clamp(event.arousal, 0, 1).toFixed(2));
  const intensity = Number(clamp(
    Math.max(Math.abs(valence), event.intensity * 0.4), 0, 1,
  ).toFixed(2));

  const label = mental.labelOf(valence, arousal, null, event.kind || 'neutral') || '平静';
  const origin = !event.active ? 'baseline' : (w >= 0.5 ? 'event' : 'mixed');

  return {
    // ── 兼容旧字段（所有既有消费端无需改签名）──
    valence, label, source: event.active ? (eventState.source || 'host') : baseline.source,
    sign: affect.LABEL_SIGN[label] ?? 0,
    // ── 新增字段 ──
    arousal, intensity,
    kind: event.active ? event.kind : 'baseline',
    note: event.note || '',
    cause: event.cause || '',
    origin,
    baseline: { valence: Number(baseline.valence.toFixed(3)), label: baseline.label, source: baseline.source },
    event: {
      valence: Number(event.valence.toFixed(3)), arousal, intensity,
      label: event.label, kind: event.kind, active: event.active,
    },
  };
}

/** 二级库留痕用：一个读数写成两行，不再出现"两个心情各记一份" */
function traceLines(m) {
  if (!m) return [];
  return [
    '- 背景心境：' + (m.baseline ? m.baseline.label + '（valence ' + m.baseline.valence + '）' : '—'),
    '- 即时情绪：' + (m.event ? m.event.label + '（valence ' + m.event.valence + '，唤醒 ' + m.event.arousal + '）' : '—'),
    '- 合成读数：' + m.label + '（valence ' + m.valence + '，来源 ' + m.origin + '）',
  ];
}

/* v0.8.0-update */
/** v0.8.0：独立 A 轴出口。read() 原样保留，readV2 供下一包按真实分布切换。 */
function readV2(ctx) {
  const r = read(ctx);
  const ev = ctx && ctx.eventState;
  // V1.0 读衰减后值：eventOf(ev, now).arousal，不再读原始 ev.arousal
  // V2.0 复核：readV2 唯一唤醒出口已是读时衰减值，readV2M 侧不得回退到原始 ev.arousal。
  const evNow = ev ? eventOf(ev, (ctx && ctx.now) || Date.now()) : null;
  const a = evNow && Number.isFinite(Number(evNow.arousal)) ? Number(evNow.arousal) : r.arousal;
  return Object.assign({}, r, { arousal: a, arousalIndependent: !!ev });
}
module.exports = {
  HOUR_MS, EVENT_COUPLING, AROUSAL_BASE,
  baselineOf, eventOf, read, readV2, traceLines,
};
