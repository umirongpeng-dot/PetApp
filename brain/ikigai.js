'use strict';
/**
 * V2.0 · 意义感驱动（纯代码 / 零模型 / 零云端 / 可重放）
 * 安全边界：纯函数，不读不写任何状态、不改已有 motivation 权重表、不自动 commit
 *  （directWrite:false）；全部数值来自输入与代码常量（模型不写数值），clamp 并保留
 *  toFixed(4) 风格；三名单绝对否决 / ACC 频次 / auditOnly 隔离由上层契约保证。
 */
function num(x, d) {
  const n = Number(x);
  return Number.isFinite(n) ? n : (Number.isFinite(d) ? d : 0);
}
function clamp(x, lo, hi) { const n = num(x, lo); return n < lo ? lo : (n > hi ? hi : n); }
function r4(x) { return Number(clamp(x, 0, 1).toFixed(4)); }

/** value=0.4*competence+0.3*belonging+0.3*autonomy；意图偏置=0.1*value；缺失默认 0.5。 */
function compute(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const competence = x.competence == null ? 0.5 : num(x.competence, 0.5);
  const belonging = x.belonging == null ? 0.5 : num(x.belonging, 0.5);
  const autonomy = x.autonomy == null ? 0.5 : num(x.autonomy, 0.5);
  const value = clamp(0.4 * competence + 0.3 * belonging + 0.3 * autonomy, 0, 1);
  const intentBias = clamp(0.1 * value, 0, 0.1);
  return { value: r4(value), intentBias: r4(intentBias), callsDelta: 0 };
}

module.exports = { compute };
