'use strict';

/**
 * 显著性网络（架构基调 v0.4 §8.7，已锁）
 *
 * 职责：决定要不要检索记忆（通路 B）和进前额叶掷骰。
 * 过不了闸 = speak=0，零模型调用。
 *
 * 方案：归一化 max + 各信号自己的线（替代统一阈值，避免把「想找事」压到闸下）
 *   salience_bored = 无聊 / t1
 *   salience_val   = |valence| / θ_val
 *   salience_white = 1.2（白名单硬命中）
 *   salience_novel = 0.8 × novelty（V1.0 第四通道；V2.0 并入 jointGaze 通道值）
 *   salience_attn  = 1.0 × attentionWeight（V2.0 只抬不降的附加项）
 *   salience = max(五者)
 * 过闸：进入 1.0 / 退出 0.9（迟滞，V2.0 不变）
 */

const THETA_VAL_V0 = 0.4;   // v0 初值，未校准；跑日志一周后按 valence 分位数定
const WHITE_SALIENCE = 1.2; // 逻辑保证：白名单硬命中必过闸
const ENTER = 1.0;
const EXIT = 0.9;
const BUSY_FACTOR = 0.5;    // 忙碌时段折算
const NOVELTY_WEIGHT = 0.8; // V1.0 第四通道：新奇性权重，clamp[0,1] 后最大贡献 0.8
// V2.0：注意权重 1.0 系数，只抬不降（ENTER/EXIT 迟滞不变）。
const ATTENTION_WEIGHT = 1.0;

function unit(x) { const n = Number(x); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; }

// V2.0：新增可选 opts.attentionWeight / opts.jointGaze；不传时行为与 V1.0 完全一致。
function computeSalience({ boredom = 0, valence = 0, whiteHit = false, busy = false, t1 = 0.35, thetaVal = THETA_VAL_V0, novelty = 0, attentionWeight = 0, jointGaze = 0 } = {}) {
  // V1.0 Number.isFinite 判定，显式 0 不再被 `||` 吞成默认值
  const nT1 = Number(t1);
  const nTheta = Number(thetaVal);
  const boredLine = Math.max(0.0001, Number.isFinite(nT1) ? nT1 : 0.35);
  const theta = Math.max(0.0001, Number.isFinite(nTheta) ? nTheta : THETA_VAL_V0);
  // V3.0：jointGaze 不再并入 novelty 打 0.8 折，作为独立满额通道（系数 1.0）参与 max。
  const novelIn = NOVELTY_WEIGHT * unit(novelty);
  const jointIn = 1.0 * unit(jointGaze);
  const attn = ATTENTION_WEIGHT * unit(attentionWeight);
  const parts = {
    bored: Math.max(0, Number(boredom) || 0) / boredLine,
    val: Math.abs(Number(valence) || 0) / theta,
    white: whiteHit ? WHITE_SALIENCE : 0,
    novel: novelIn, // V1.0 第四通道
    joint: jointIn, // V3.0 共同注意独立通道
    attn, // V2.0 只抬不降附加项
  };
  let value = Math.max(parts.bored, parts.val, parts.white, parts.novel, parts.joint);
  const before = value;
  if (busy && !whiteHit) value *= BUSY_FACTOR; // 白名单命中豁免折算，但仍过 ACC
  // V2.0/V3.0：附加项在忙碌折算之后取 max，确保绝不被折算压低。
  value = Math.max(value, attn, jointIn);
  const raw = Math.max(before, attn, jointIn);
  return {
    value: Number(value.toFixed(3)),
    raw: Number(raw.toFixed(3)),
    parts: {
      bored: Number(parts.bored.toFixed(3)),
      val: Number(parts.val.toFixed(3)),
      white: parts.white,
      novel: Number(parts.novel.toFixed(3)), // V1.0
      attn: Number(attn.toFixed(3)), // V2.0
    },
    busy, whiteHit, factored: busy && !whiteHit,
  };
}

/**
 * 迟滞判定：进入 1.0 / 退出 0.9。
 * 临界抖动靠迟滞 + 同信号冷却（复用 ACC 同类冷却，不新增参数）。
 */
function nextOpen(prevOpen, salience) {
  const v = Number(salience) || 0;
  if (prevOpen) return v >= EXIT;
  return v >= ENTER;
}

module.exports = {
  THETA_VAL_V0, WHITE_SALIENCE, ENTER, EXIT, BUSY_FACTOR, NOVELTY_WEIGHT,
  ATTENTION_WEIGHT, // V2.0
  computeSalience, nextOpen,
};
