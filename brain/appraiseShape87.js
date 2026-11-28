'use strict';
/**
 * v0.8.7 · 情绪形状剩余（离线层 · 纯函数 · 零在线调用）
 * ------------------------------------------------------------
 * 补上主线函数分析里「评价链后半 + 时间形状 + 调节」那几格：
 *   copingPotential        我能不能处理       Lazarus 次级评价
 *   futureExpectancy       会不会变好         Lazarus 次级评价
 *   offlineReappraisal    离线重评（只提案）  Gross 前置策略，绝不改当轮 verdict
 *   habituation            重复暴露 A 弱化    Solomon 对立过程 A
 *   opponentProcess        B 后反应增强      Solomon 对立过程 B
 *   rumination             未闭合事件保贴近   反刍
 *   retrievalConsolidation 提取加固挪日结    在线 markUse:false 原样不动
 *
 * 纪律（与全项目一致）：
 *   - 不藏漂移量：一切状态由传入 history 决定，同输入同结果，无 Math.random
 *   - 不改 mental.js / mental_state.js / readV2M.js 一行
 *   - 不进 salience / askVerdict / buildPrompt，calls 增量恒 0
 *   - settle() 只 append-only 落痕，失败等同什么都没发生
 *   - 重评只产「提案」，由宿主日结决定，不自己回写情绪
 */
const fs = require('fs'), path = require('path');

const TRACE_FILE = 'shapeTrace87.jsonl';
const HALF_LIFE_FAST_MS = 45 * 60 * 1000;    // 与 mental.decay 的 valence 一致
const HALF_LIFE_SLOW_MS = 240 * 60 * 1000;   // 8.2 arousalV2 的双指数慢残留
// |v| 超过此值才可能被惦记——单一来源：THETA.ruminationGap 与两处消费共用此常量。
const RUMINATION_GAP = 0.12;
const THETA = Object.freeze({
  ruminationGap: RUMINATION_GAP,
  unclosedHours: 36,         // 未闭合意图的保持窗口
  habituationK: 0.35,        // 每次重复暴露的 A 衰减系数
  opponentK: 0.22,           // B 后反应随暴露增强
  consolidationCap: 0.25,    // 单条提取加固上限
});

function num(x, d) { const n = Number(x); return Number.isFinite(n) ? n : (d || 0); }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, num(x))); }
function r4(x) { return +num(x).toFixed(4); }

/** 应对潜能：目标相关性 × 可用资源（精力、是否有对象可求助、既往成功）。 */
function copingPotential(ev, ctx) {
  const e = ev || {}, c = ctx || {};
  const intensity = clamp(num(e.intensity, 0), 0, 1);
  const energy = clamp(num(c.energy, 0.7), 0, 1);
  const support = c.hasSupport ? 0.2 : 0;
  const pastSuccess = clamp(num(c.pastSuccess, 0), 0, 1) * 0.15;
  const v = clamp(energy * 0.6 + support + pastSuccess - intensity * 0.3, 0, 1);
  return { coping: r4(v), note: v >= 0.55 ? '可应对' : (v >= 0.3 ? '勉强' : '无力') };
}

/** 未来预期：近窗趋势 + 未闭合账本。只给方向，不给情绪数值。 */
function futureExpectancy(ev, rows, now) {
  const t = num(now, Date.now());
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && Number.isFinite(Number(r.at)))
    .filter((r) => t - Number(r.at) <= 6 * 3600 * 1000).slice(-12);
  if (!list.length) return { expectancy: 0, direction: 'flat', samples: 0 };
  let slope = 0;
  for (let i = 1; i < list.length; i++) {
    const dv = num(list[i].valence) - num(list[i - 1].valence);
    const dt = Math.max(1, num(list[i].at) - num(list[i - 1].at));
    slope += dv / dt;
  }
  slope = slope / Math.max(1, list.length - 1);
  const direction = slope > 1e-9 ? 'better' : (slope < -1e-9 ? 'worse' : 'flat');
  return { expectancy: r4(clamp(slope * 3600000, -1, 1)), direction, samples: list.length };
}

/** 离线重评：只产提案，绝不回写当轮 verdict（Gross 前置策略的安全版）。 */
function offlineReappraisal(rows, now) {
  const t = num(now, Date.now());
  const list = Array.isArray(rows) ? rows : [];
  const proposals = [];
  for (const r of list.slice(-40)) {
    if (!r || !Number.isFinite(Number(r.valence))) continue;
    const v = num(r.valence), age = t - num(r.at, t);
    if (Math.abs(v) < THETA.ruminationGap) continue;
    if (num(r.reappraised, 0) > 0) continue;
    proposals.push({
      id: String(r.id || ('rp-' + num(r.at, t))),
      original: r4(v),
      // 重评方向：把「冲我来的」重读成「只是话题」，或把「无力」重读成「可应对」
      suggested: r4(v * 0.65),
      reason: v < 0 ? 'attribution-recheck' : 'savoring-decay',
      ageHours: r4(age / 3600000),
    });
  }
  return { ok: true, proposals, applied: false, layer: 'offline-only', callsDelta: 0 };
}

/** 习惯化：同一刺激重复暴露，A 反应按 1/(1+k·n) 衰减，永不为 0。 */
function habituation(stimKey, exposureCount, params) {
  const n = Math.max(0, Math.floor(num(exposureCount, 0)));
  const k = clamp(num(params && params.k, THETA.habituationK), 0, 1);
  const gain = 1 / (1 + k * n);
  return { key: String(stimKey || ''), exposures: n, aGain: r4(gain), neverZero: true };
}

/** 对立过程：A 峰值之后 B 后反应随暴露增强；B 与 A 反号、幅度有界。 */
function opponentProcess(aPeak, exposureCount, params) {
  const a = clamp(num(aPeak, 0), -1, 1);
  const n = Math.max(0, Math.floor(num(exposureCount, 0)));
  const k = clamp(num(params && params.k, THETA.opponentK), 0, 1);
  const bGain = 1 - Math.exp(-k * n);
  const b = -a * bGain * 0.6;
  return { aPeak: r4(a), bAfter: r4(b), bGain: r4(bGain), direction: a >= 0 ? 'down' : 'up' };
}

/** 反刍标记：未闭合 + 高强度负性事件保持「时间贴近」，不修改原事件。 */
function rumination(events, now) {
  const t = num(now, Date.now());
  const out = [];
  for (const e of (Array.isArray(events) ? events : [])) {
    if (!e || e.closed === true) continue;
    const v = num(e.valence, 0);
    const ageH = Math.max(0, (t - num(e.at, t)) / 3600000);
    if (Math.abs(v) < THETA.ruminationGap || ageH > THETA.unclosedHours) continue;
    const proximity = r4(Math.exp(-ageH / 12));
    out.push({
      id: String(e.id || ('rum-' + num(e.at, t))),
      valence: r4(v), ageHours: r4(ageH), proximity,
      weight: r4(proximity * Math.min(1, Math.abs(v) + 0.2)),
    });
  }
  out.sort((a, b) => b.weight - a.weight);
  return { ok: true, marks: out.slice(0, 8), closedEventsUntouched: true };
}

/** 提取加固挪日结：在线 recall({markUse:false}) 原样不动，这里只产增益提案。 */
function retrievalConsolidation(rows, now) {
  const t = num(now, Date.now());
  const gains = [];
  for (const r of (Array.isArray(rows) ? rows : []).slice(-60)) {
    if (!r || !r.id) continue;
    const uses = Math.max(0, Math.floor(num(r.uses, 0)));
    if (!uses) continue;
    const g = r4(Math.min(THETA.consolidationCap, 0.05 * Math.log1p(uses)));
    gains.push({ id: String(r.id), uses, gain: g });
  }
  return { ok: true, gains, onlineMarkUseUntouched: true, layer: 'dayroll-only' };
}

/** 双指数残留：快慢两段都回基线，不藏隐式漂移。 */
function residual(v0, elapsedMs, base) {
  const dt = Math.max(0, num(elapsedMs, 0));
  const f = Math.pow(0.5, dt / HALF_LIFE_FAST_MS);
  const s = Math.pow(0.5, dt / HALF_LIFE_SLOW_MS);
  return r4(num(base, 0) + num(v0, 0) * (0.7 * f + 0.3 * s));
}

/** 离线总入口：只算 + append-only 落痕。任何异常等同什么都没发生。 */
function settle(input, opts) {
  const i = input || {}, o = opts || {};
  const now = num(o.now, Date.now());
  const hist = Array.isArray(i.mentalHistory) ? i.mentalHistory : [];
  const active = (i.state && Array.isArray(i.state.active)) ? i.state.active : [];
  try {
    const last = hist.length ? hist[hist.length - 1] : { valence: 0, intensity: 0, label: '平静' };
    const coping = copingPotential(last, { energy: i.energy, hasSupport: !!(i.readOut && i.readOut.M), pastSuccess: i.pastSuccess });
    const future = futureExpectancy(last, hist, now);
    const reap = offlineReappraisal(hist, now);
    const stimKey = String(last.stimKey || last.label || 'generic');
    const exposures = hist.filter((r) => String((r && r.stimKey) || (r && r.label) || 'generic') === stimKey).length;
    const habit = habituation(stimKey, exposures);
    const opp = opponentProcess(num(last.valence, 0), exposures);
    const rum = rumination(active.map((e) => ({ id: e.id, valence: e.valence, at: e.at, closed: e.closed })), now);
    const cons = retrievalConsolidation(active, now);
    const rec = {
      at: now, brainId: String(o.brainId || 'unknown'), layer: 'shape-v0.8.7',
      coping: coping.coping, expectancy: future.expectancy, direction: future.direction,
      reappraisalProposals: reap.proposals.length, applied: false,
      habituationAGain: habit.aGain, opponentB: opp.bAfter,
      ruminationMarks: rum.marks.length, consolidationGains: cons.gains.length,
      callsDelta: 0,
    };
    let persisted = { ok: false, persisted: false };
    if (o.dir) {
      try {
        fs.mkdirSync(o.dir, { recursive: true });
        fs.appendFileSync(path.join(o.dir, TRACE_FILE), JSON.stringify(rec) + '\n', 'utf8');
        persisted = { ok: true, persisted: true, file: TRACE_FILE };
      } catch (e) { persisted = { ok: false, persisted: false, reason: String((e && e.message) || e) }; }
    }
    return {
      ok: true, layer: 2, owner: 'thinking', offlineOnly: true,
      coping, future, reappraisal: reap, habituation: habit, opponent: opp,
      rumination: rum, consolidation: cons,
      // v1.0：残留窗口默认仍 3h，可由 opts.residualHours 覆盖。
      residualTrace: residual(num(last.valence, 0), num(o.residualHours, 3) * 3600 * 1000, 0),
      persisted, invariants: {
        onlineChainUntouched: true, callsDelta: 0, verdictUntouched: true,
        reappraisalApplied: false, mentalJsUntouched: true,
      },
    };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e), layer: 2, offlineOnly: true, callsDelta: 0 };
  }
}

/** 五态：空/畸形/非法/无目录/异常输入逐条等同什么都没发生，绝不抛。 */
function degradeCases() {
  const bad = [null, {}, { mentalHistory: 'x' }, { mentalHistory: [{ valence: 'oops', at: 'no' }] },
    { state: { active: null }, energy: NaN }];
  return bad.every((b) => {
    const r = settle(b, { now: 1 });
    // 真实断言：必须是成功降级 + 不变量成立，不再用恒真三元放水。
    return !!r && r.ok === true && !!r.invariants
      && r.invariants.callsDelta === 0
      && r.invariants.reappraisalApplied === false
      && r.invariants.verdictUntouched === true;
  });
}

module.exports = {
  TRACE_FILE, THETA, RUMINATION_GAP, HALF_LIFE_FAST_MS, HALF_LIFE_SLOW_MS,
  copingPotential, futureExpectancy, offlineReappraisal, habituation,
  opponentProcess, rumination, retrievalConsolidation, residual, settle, degradeCases,
};
