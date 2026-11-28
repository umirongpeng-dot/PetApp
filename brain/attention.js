'use strict';
/**
 * v1.0 · 有限注意预算竞争（纯代码 / 零模型 / 可重放）
 * ------------------------------------------------------------
 * compete(signals) -> { focus, weights, winner, callsDelta:0 }
 *   signals = { boredom, valence, novelty, urgency, interruption, whiteHit, hostMessage }
 *
 * softmax(β·s) 分配有限注意预算，β=3 → winner-take-most；
 * hostMessage 绝对抢占（focus='host'），其余焦点落在权重最大的通道。
 * 新增 novelty 通道，基础权重 0.8（以 log 加权进入 logit）。
 * 所有输出 clamp[0,1] 并保留 4 位小数。
 */
function num(x, d) { const n = Number(x); return Number.isFinite(n) ? n : (d || 0); }
function clamp01(x) { const n = num(x, 0); return n < 0 ? 0 : (n > 1 ? 1 : n); }
function r4(x) { return Number(clamp01(x).toFixed(4)); }

const BETA = 3;
// 通道基础权重：novelty 为 0.8（用户指定），其余保持 1 量级，urgency 略高。
const BASE = Object.freeze({
  boredom: 1, valence: 1, novelty: 0.8, urgency: 1.2,
  interruption: 1, whiteHit: 1.5,
});

function compete(signals) {
  const s = (signals && typeof signals === 'object') ? signals : {};
  const host = Boolean(s.hostMessage);
  const rawValence = Math.max(-1, Math.min(1, num(s.valence, 0)));

  const channels = {
    boredom: clamp01(num(s.boredom, 0)),
    // valence 双极 [-1,1] 映射到显著度 [0,1]：极端正/负都更抓注意
    valence: clamp01(Math.abs(rawValence)),
    novelty: clamp01(num(s.novelty, 0)),
    urgency: clamp01(num(s.urgency, 0)),
    interruption: clamp01(num(s.interruption, 0)),
    whiteHit: s.whiteHit ? 1 : 0,
  };

  // softmax 用 logit 减最大值，数值稳定；除数恒 > 0。
  const logits = {};
  let mx = -Infinity;
  for (const k of Object.keys(channels)) {
    const z = BETA * channels[k] + Math.log(BASE[k]);
    logits[k] = z;
    if (z > mx) mx = z;
  }
  const exps = {};
  let sum = 0;
  for (const k of Object.keys(logits)) {
    const e = Math.exp(logits[k] - mx);
    exps[k] = e;
    sum += e;
  }
  const weights = {};
  for (const k of Object.keys(exps)) weights[k] = r4(exps[k] / sum);

  let winner = Object.keys(weights)[0];
  for (const k of Object.keys(weights)) if (weights[k] > weights[winner]) winner = k;
  let focus = winner;

  if (host) {
    // 宿主消息绝对抢占：清空其余通道预算，不参与 softmax 竞争。
    for (const k of Object.keys(weights)) weights[k] = 0;
    weights.hostMessage = 1;
    winner = 'hostMessage';
    focus = 'host';
  }

  return { focus, weights, winner, callsDelta: 0 };
}

module.exports = { compete, BETA, BASE };
