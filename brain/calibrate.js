'use strict';

/**
 * θ_val 校准（对应《思维层架构》§8.7 "跑日志一周后按 valence 分位数定"）
 * ------------------------------------------------------------
 * θ_val 的语义：|valence| / θ_val >= 1 时情绪路才过显著性闸。
 * 校准目标：让"少数真正强的情绪"才走情绪路，日常小波动不打断宿主。
 *
 * 做法：长期积累心情采样（append-only），用有效情绪样本的 |valence| 分位数
 * 定阈值。只统计 directed / empathy（真正产生情绪的外部事件）；排除 topic/self
 * （它们不改心情，采到的 valence 只是上一轮的惯性残留，计入会重复扭曲分布），
 * 以及死区内（|v| < 0.12）的样本。
 * 推荐取 P75：约 1/4 的有效情绪时刻能过闸，配合无聊路/白名单旁路，整体开口仍低频。
 * 样本不足时明确标记"不可应用"，不让噪声定阈值。
 */

const DEAD_ZONE = 0.12;        // 与 mental.js 一致：|v|<此值算平静，不算情绪事件
const THETA_MIN = 0.2;         // 推荐值下限：过低会让所有小波动都过闸
const THETA_MAX = 0.8;         // 推荐值上限：过高会让情绪路几乎永不触发
const MIN_SAMPLES = 30;        // 少于此数的有效样本不给可应用建议
const TARGET_Q = 0.75;         // 目标分位数

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** 线性插值分位数（p ∈ [0,1]，输入需已升序） */
function quantile(sorted, p) {
  if (!Array.isArray(sorted) || !sorted.length) return 0;
  const q = clamp(p, 0, 1);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * 分析采样样本 → 分布统计 + 推荐 θ_val。
 * @param samples [{at, valence, label, kind}]  允许为空
 * @returns {{total, effective, quantiles, meanAbs, recommended, enough, reason, targetQ}}
 */
function analyze(samples, opts = {}) {
  const deadZone = Number(opts.deadZone ?? DEAD_ZONE);
  const targetQ = Number(opts.targetQ ?? TARGET_Q);
  const min = Number(opts.min ?? THETA_MIN);
  const max = Number(opts.max ?? THETA_MAX);
  const minSamples = Number(opts.minSamples ?? MIN_SAMPLES);
  const rows = Array.isArray(samples) ? samples : [];
  const all = rows.map((s) => Math.abs(Number(s && s.valence) || 0)).filter(Number.isFinite);
  // 只统计真正产生情绪的外部事件；topic/self 的 valence 是惯性残留，不计
  const eventKinds = opts.eventKinds || ['directed', 'empathy'];
  const effective = rows
    .filter((s) => eventKinds.includes(s && s.kind))
    .map((s) => Math.abs(Number(s && s.valence) || 0))
    .filter((v) => Number.isFinite(v) && v >= deadZone)
    .sort((a, b) => a - b);
  const stats = {
    total: all.length,
    eventKinds,
    effective: effective.length,
    deadZone,
    targetQ,
    quantiles: {
      p10: Number(quantile(effective, 0.10).toFixed(3)),
      p25: Number(quantile(effective, 0.25).toFixed(3)),
      p50: Number(quantile(effective, 0.50).toFixed(3)),
      p75: Number(quantile(effective, 0.75).toFixed(3)),
      p90: Number(quantile(effective, 0.90).toFixed(3)),
    },
    meanAbs: effective.length
      ? Number((effective.reduce((a, b) => a + b, 0) / effective.length).toFixed(3))
      : 0,
  };
  const enough = effective.length >= minSamples;
  const raw = quantile(effective, targetQ);
  const recommended = enough ? Number(clamp(raw, min, max).toFixed(2)) : null;
  stats.recommended = recommended;
  stats.enough = enough;
  stats.minSamples = minSamples;
  stats.reason = enough
    ? '有效样本 ' + effective.length + ' 条，取 P' + Math.round(targetQ * 100)
      + ' 分位（' + raw.toFixed(3) + '）→ 推荐 ' + recommended
    : '有效情绪样本仅 ' + effective.length + ' 条（需 ≥' + minSamples
      + '），继续积累；暂不推荐，保持当前阈值';
  return stats;
}

module.exports = {
  DEAD_ZONE, THETA_MIN, THETA_MAX, MIN_SAMPLES, TARGET_Q,
  quantile, analyze,
};
