/**
 * 权重契约 · 单一出口（v0.8.0 臂 C）
 *
 * 纪律：模型可以给数值 delta，但只在「出厂 / 换脑」一次固化；
 *      运行期只读；带 brainId / version / promptHash；五态降级逐条等同「什么都没发生」。
 *  命名空间：只放行①人格权重。③记忆条目权重仍由 memory_semantics 的禁数值校验挡着。
 *  轴映射：一个标量不能同时作用于六个量纲，全部折叠到 8 个语义轴。
 *  派生词：w(d) = w(parent) * (1 + eps)，相对偏移，防共线双计。
 *  同库 + 同 brainId 同结果；换脑 → 新表、旧版本仍可重放。
 */
'use strict';

const PC = require('./personConfig');

// V1：常量唯一源在 personConfig；旧导出名与本模块的 8 维语义轴保留兼容。
const { W_MIN, W_MAX, GRADE, CLAMP, META_BASE } = PC;
const AXES = ['pos', 'neg', 'arousal', 'inertia', 'reactivity', 'talk', 'restless', 'expressivity'];

/** 冻结基表：换模型换的是 delta，不是基本身（比较需要不变量）。 */
const BASE_IDS = Object.freeze(META_BASE.map((b) => b.id));

/** 默认公式：纯代码、可回归。g0 只作「参考」，不是上限也不是锁。 */
function defaultWeight(base, meta) {
  const g = GRADE[meta && meta.grade] ?? 0.5;
  return CLAMP(0.35 + 0.5 * g, W_MIN, W_MAX);
}

/**
 * 94 项映射表。真实包里 traits.js 的 94 个 id 由迁移脚本注入；
 * 未登记的 id 一律走 base='warm' + grade='weak'，绝不抛错。
 */
function buildMap(traitIds, metaRows, modelDeltas, brainId) {
  const out = {};
  const meta = (metaRows && typeof metaRows === 'object') ? metaRows : {};
  const delta = (modelDeltas && typeof modelDeltas === 'object') ? modelDeltas : {};
  for (const id of (Array.isArray(traitIds) ? traitIds : [])) {
    const m = meta[id] || {};
    const base = BASE_IDS.includes(m.base) ? m.base : 'warm';
    const grade = GRADE[m.grade] ? m.grade : 'weak';
    const polarity = m.polarity === -1 ? -1 : 1;
    const axis = AXES.includes(m.axis) ? m.axis : 'pos';
    const g0 = defaultWeight(base, { grade });
    // 命名空间放行：只接受该 base 上的 delta；任何字段含 'weight'/'threshold' 之外的键直接忽略
    const d = Number(delta[base]);
    const applied = Number.isFinite(d) ? CLAMP(d, -0.5, 0.5) : 0;
    out[id] = Object.freeze({
      base, axis, polarity, grade, g0,
      w: CLAMP(g0 + applied, W_MIN, W_MAX),
      brainId: brainId || 'template'
    });
  }
  return Object.freeze(out);
}

/** 轴折叠：94 项「全部进入」但走 (a) 可寻址 + (c) 按轴折叠，不是 94 个独立自由度。 */
function axisOf(map, weights) {
  const agg = Object.fromEntries(AXES.map((a) => [a, 0]));
  const w = weights || map;
  for (const id of Object.keys(map)) {
    const e = map[id];
    const v = (typeof w[id] === 'number' ? w[id] : e.w) * GRADE[e.grade] * e.polarity;
    agg[e.axis] += v;
  }
  for (const a of AXES) agg[a] = CLAMP(agg[a], -3, 3);
  return Object.freeze(agg);
}

/** 派生词：相对偏移，不各给绝对值。 */
function derivedWeight(map, parentId, eps) {
  const p = map[parentId] || { w: 0.5 };
  const e = Number(eps);
  const k = Number.isFinite(e) ? CLAMP(e, -0.75, 0.75) : 0;
  return CLAMP(p.w * (1 + k), W_MIN, W_MAX);
}

/** 五态降级：无模型 / 超时 / 非法 JSON / 全零 / 畸形 → 逐条等同「什么都没发生」。 */
function degrade(map) {
  const out = {};
  for (const id of Object.keys(map)) {
    const e = map[id];
    out[id] = Object.freeze({ ...e, w: e.g0, brainId: 'template' });
  }
  return Object.freeze(out);
}

/** 贡献度审计：回答「换脑到底换了多少」，对应 derived.data.json 的 source='template' 教训。 */
function audit(map) {
  let n = 0, dev = 0, model = 0, template = 0;
  for (const id of Object.keys(map)) {
    const e = map[id];
    n++; dev += Math.abs(e.w - e.g0);
    if (e.brainId && e.brainId !== 'template') model++; else template++;
  }
  return Object.freeze({
    count: n, model, template,
    meanDeviation: n ? +(dev / n).toFixed(4) : 0,
    source: model && template ? 'mixed' : (model ? 'model' : 'template')
  });
}

module.exports = {
  AXES, GRADE, META_BASE, BASE_IDS, W_MIN, W_MAX,
  defaultWeight, buildMap, axisOf, derivedWeight, degrade, audit
};
