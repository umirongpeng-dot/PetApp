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
 *
 * 样本枯竭兜底（opt-in，opts.allowBootstrap）：
 * valence 是加权平均、会随记忆增多向 0 收敛，mood 又 48h 半衰，
 * 导致有效样本（directed/empathy 且 |v|≥0.12）可能长期凑不满 MIN_SAMPLES，
 * 校准机制永久停在初值。软启动在满足「有效样本 ≥ BOOTSTRAP_MIN 且
 * 采样时间跨度 ≥ BOOTSTRAP_DAYS」时给出收缩推荐：
 *   recommended = current + (P75 - current) * (effective / MIN_SAMPLES)
 * 样本越少越靠近当前值，避免少量噪声直接定死阈值。默认关闭，行为与旧版一致。
 */

const DEAD_ZONE = 0.12;        // 与 mental.js 一致：|v|<此值算平静，不算情绪事件
const THETA_MIN = 0.2;         // 推荐值下限：过低会让所有小波动都过闸
const THETA_MAX = 0.8;         // 推荐值上限：过高会让情绪路几乎永不触发
const MIN_SAMPLES = 30;        // 正式推荐所需的有效样本数
const TARGET_Q = 0.75;         // 目标分位数
const BOOTSTRAP_MIN = 8;       // 软启动最少有效样本（低于此仍然拒绝）
const BOOTSTRAP_DAYS = 14;     // 软启动最少采样跨度（天），防止短期噪声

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

  // ── 软启动兜底（opt-in）：默认关闭，行为与旧版完全一致 ──
  const allowBootstrap = opts.allowBootstrap === true;
  const bootMin = Number(opts.bootstrapMin ?? BOOTSTRAP_MIN);
  const bootDays = Number(opts.bootstrapDays ?? BOOTSTRAP_DAYS);
  const current = Number(opts.current ?? min);
  // 采样跨度：有效样本中最早 / 最晚 at 的差值（天）。无时间戳视为 0（拒绝软启动）。
  // V3.0：spanDays 必须与 effective 同源过滤（eventKinds + |v|≥deadZone），
  // 否则死区样本虚高跨度，bootstrap 误判 qualified。
  const times = rows
    .filter((s) => eventKinds.includes(s && s.kind)
      && Number.isFinite(Number(s && s.valence))
      && Math.abs(Number(s.valence)) >= deadZone
      && Number.isFinite(Number(s && s.at)))
    .map((s) => Number(s.at));
  const spanDays = times.length >= 2
    ? (Math.max(...times) - Math.min(...times)) / 86400000 : 0;

  let recommended = enough ? Number(clamp(raw, min, max).toFixed(2)) : null;
  let mode = enough ? 'full' : 'insufficient';
  let bootstrap = null;
  if (allowBootstrap) {
    bootstrap = {
      enabled: true,
      bootMin, bootDays,
      spanDays: Number(spanDays.toFixed(2)),
      current,
      qualified: false,
    };
    if (!enough && effective.length >= bootMin && spanDays >= bootDays) {
      bootstrap.qualified = true;
      // 收缩：样本越少越靠近 current，避免少量样本直接定死阈值
      const shrink = clamp(effective.length / minSamples, 0, 1);
      recommended = Number(clamp(current + (raw - current) * shrink, min, max).toFixed(2));
      mode = 'bootstrap';
      bootstrap.shrink = Number(shrink.toFixed(3));
      bootstrap.raw = Number(raw.toFixed(3));
    }
  }

  stats.mode = mode;
  stats.recommended = recommended;
  stats.enough = enough;
  // V1：bootstrap 给出收缩推荐即视为可 apply；只翻 enough，其余字段原样
  if (mode === 'bootstrap' && recommended != null) stats.enough = true;
  stats.minSamples = minSamples;
  if (bootstrap) stats.bootstrap = bootstrap;
  if (mode === 'full') {
    stats.reason = '有效样本 ' + effective.length + ' 条，取 P' + Math.round(targetQ * 100)
      + ' 分位（' + raw.toFixed(3) + '）→ 推荐 ' + recommended;
  } else if (mode === 'bootstrap') {
    stats.reason = '样本枯竭兜底：有效样本 ' + effective.length + ' 条（< ' + minSamples
      + '），但跨度 ' + bootstrap.spanDays + ' 天（≥ ' + bootDays + '）→ 收缩推荐 '
      + recommended + '（自当前 ' + current + ' 向 P75 ' + bootstrap.raw
      + ' 移动 ' + Math.round(bootstrap.shrink * 100) + '%）；样本仍少，建议继续积累';
  } else {
    stats.reason = '有效情绪样本仅 ' + effective.length + ' 条（需 ≥' + minSamples
      + '），继续积累；暂不推荐，保持当前阈值';
    if (allowBootstrap && effective.length < bootMin) {
      stats.reason += '（软启动需 ≥' + bootMin + ' 条）';
    } else if (allowBootstrap && spanDays < bootDays) {
      stats.reason += '（软启动需跨度 ≥' + bootDays + ' 天，当前 ' + bootstrap.spanDays + '）';
    }
  }
  return stats;
}

module.exports = {
  DEAD_ZONE, THETA_MIN, THETA_MAX, MIN_SAMPLES, TARGET_Q, BOOTSTRAP_MIN, BOOTSTRAP_DAYS,
  quantile, analyze,
};
