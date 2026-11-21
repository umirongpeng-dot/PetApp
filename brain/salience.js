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
 *   salience = max(三者)
 * 过闸：进入 1.0 / 退出 0.9（迟滞）
 */

const THETA_VAL_V0 = 0.4;   // v0 初值，未校准；跑日志一周后按 valence 分位数定
const WHITE_SALIENCE = 1.2; // 逻辑保证：白名单硬命中必过闸
const ENTER = 1.0;
const EXIT = 0.9;
const BUSY_FACTOR = 0.5;    // 忙碌时段折算

function computeSalience({ boredom = 0, valence = 0, whiteHit = false, busy = false, t1 = 0.35, thetaVal = THETA_VAL_V0 } = {}) {
  const boredLine = Math.max(0.0001, Number(t1) || 0.35);
  const theta = Math.max(0.0001, Number(thetaVal) || THETA_VAL_V0);
  const parts = {
    bored: Math.max(0, Number(boredom) || 0) / boredLine,
    val: Math.abs(Number(valence) || 0) / theta,
    white: whiteHit ? WHITE_SALIENCE : 0,
  };
  let value = Math.max(parts.bored, parts.val, parts.white);
  const before = value;
  if (busy && !whiteHit) value *= BUSY_FACTOR; // 白名单命中豁免折算，但仍过 ACC
  return {
    value: Number(value.toFixed(3)),
    raw: Number(before.toFixed(3)),
    parts: {
      bored: Number(parts.bored.toFixed(3)),
      val: Number(parts.val.toFixed(3)),
      white: parts.white,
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
  THETA_VAL_V0, WHITE_SALIENCE, ENTER, EXIT, BUSY_FACTOR,
  computeSalience, nextOpen,
};
