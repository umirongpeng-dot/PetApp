'use strict';
/**
 * v0.8.2 · 统一读数 (V, A, M) —— 所有消费端的新出口
 * ------------------------------------------------------------
 * mstate.read() 原样保留（127 项契约回归锚着它，一行不动）。
 * 本模块只做三件事：
 *   V ← mstate.read()（心境 48h + 情绪 45m 的合成，旧语义不变）
 *   A ← arousalV2.fromSignals(...)  ← 独立轴，不再由 |V| 推出
 *   M ← relations.view().M          ← 「关于谁 / 我们之间」，只伴随不参与数值合成
 *
 * M 刻意不进 valence/arousal/intensity 的算式：它是收件人，不是强度。
 * 归中性契约改口在这里只体现为 M 分量按闭合事件销账（relations.js 已实现），
 * 无对象分量仍按 45m/20m 归零，read() 的行为完全不变。
 *
 * 纯函数、零模型、可重放；任何异常退回旧读数，逐条等同「什么都没发生」。
 */
const mstate = require('./mental_state');
const arousalV2 = require('./arousalV2');

const EMPTY_M = Object.freeze({
  about: null, pendingCount: 0, warmth: 0, sinceLastTalkMs: null, unresponded: 0,
});

/** 把代码侧可重放信号收敛成 arousalV2 的输入。缺信号一律 0，不猜。 */
function signalsOf(o) {
  const x = (o && typeof o === 'object') ? o : {};
  return {
    // V1.0 valence 不在此置 0（冗余）：由 read() 统一从读数写入 sig.valence
    // V2.0：think 路径传入的 novelty 已乘 habituation.H；本模块不再二次折算。
    novelty: Math.max(0, Math.min(1, Number(x.novelty) || 0)),
    urgency: Math.max(0, Math.min(1, Number(x.urgency) || 0)),
    interruption: Math.max(0, Math.min(1, Number(x.interruption) || 0)),
    startle: Math.max(0, Math.min(1, Number(x.startle) || 0)),
  };
}

/**
 * @param {object} o  同 mstate.read 的 { memory, now, eventState }，
 *                    另加 { signals, M }（V1.0 eventArousal 已废弃：原始 ev.arousal 不再作为唤醒来源）
 * @returns 旧读数全字段 + arousal(独立) / arousalIndependent / M / axes
 */
function read(o) {
  const x = (o && typeof o === 'object') ? o : {};
  // V1.0 唤醒读取走 mstate.readV2：内部取 eventOf(ev, now).arousal（已衰减），
  // 不再读调用方传入的原始 ev.arousal（x.eventArousal）。
  let r;
  try { r = mstate.readV2(x); }
  catch (_) { r = { valence: 0, arousal: arousalV2.AROUSAL_BASE, intensity: 0, label: '平静', origin: 'baseline' }; }

  const sig = signalsOf(x.signals);
  sig.valence = Number(r.valence) || 0;
  // V2.0 复核：事件唤醒只认 readV2 给出的衰减后值；不读原始 ev.arousal，也不二次 decay。
  const evA = Number(r.arousal);
  let A = arousalV2.fromSignals(sig);
  if (Number.isFinite(evA) && evA > A) {
    A = Number(arousalV2.clamp(evA, 0, 1).toFixed(4));
  }

  const M = (x.M && typeof x.M === 'object') ? Object.assign({}, EMPTY_M, x.M) : Object.assign({}, EMPTY_M);

  return Object.assign({}, r, {
    arousal: A,
    arousalIndependent: true,
    M,
    axes: { V: Number(r.valence) || 0, A, M: M.pendingCount || 0 },
  });
}

/** 降级出口：无 signals / 无 M / 异常时，形状仍稳定。 */
function empty(now) {
  return Object.assign({}, mstate.read({ memory: null, now: now || Date.now(), eventState: null }), {
    arousal: arousalV2.AROUSAL_BASE, arousalIndependent: true,
    M: Object.assign({}, EMPTY_M), axes: { V: 0, A: arousalV2.AROUSAL_BASE, M: 0 },
  });
}

module.exports = { EMPTY_M, signalsOf, read, empty, AROUSAL_BASE: arousalV2.AROUSAL_BASE };
