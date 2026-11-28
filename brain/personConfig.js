'use strict';
/**
 * V1 · 人格/成长常量唯一源
 * ------------------------------------------------------------
 * traitWeights.js / metaBase.js / persona.js / growthAffinity.js 全部从本文件取常量。
 * 旧导出名保留在各自模块，调用方无需改 import，但数值只有一个出处。
 * META_BASE 为冻结基表：换模型换的是 δ 与派生 ε，不是基本身。
 */

const AXES = Object.freeze(['O', 'C', 'E', 'A', 'N']);
const W_MIN = 0;
const W_MAX = 1;
const GRADE = Object.freeze({ weak: 0.25, mid: 0.5, strong: 1.0 });
const CLAMP = (v, lo, hi) => {
  const n = Number(v);
  return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo));
};

const DEFAULT_BIG5 = Object.freeze({ O: 0.5, C: 0.5, E: 0.5, A: 0.5, N: 0.5 });
const ETA = 0.02;            // 单次学习率上限
const HOMEO_LAMBDA = 0.01;   // 稳态回归强度：-λ(x-0.5)
const DAILY_CAP = 0.05;      // 每轴每日总 |Δ| 上限

/** 语义极 ↔ 对立极（特质 id）。正增益替换对立极，负增益反向替换正极。 */
const AXIS_OPPOSITE = Object.freeze({
  sociability: 'taciturn', calm: 'restless', warmth: 'aloof', optimism: 'cynical',
  // V3.0：'serious' 非 traits.js 真实 id（悬空引用→换极分支永不命中），改为真实 id 'rigorous'。
  playfulness: 'rigorous', patience: 'impatient', sensitivity: 'steady',
  attachment: 'independent', reactivity: 'calm', assertiveness: 'submissive',
  restlessness: 'steady', caution: 'carefree',
  // V3.0：补 AXIS_TRAIT 有但原表缺的键，保证两表对称。
  vindictiveness: 'forgiving',
});

/** 冻结基表（16 项）：从 metaBase.js 复制并统一，运行期只读。 */
const META_BASE = Object.freeze([
  { id: 'talk',        zh: '表达欲',   g0: 0.50, axes: ['talk'],          note: '话多/寡言轴' },
  { id: 'calm',        zh: '平静度',   g0: 0.50, axes: ['calm'],          note: '情绪稳定性' },
  { id: 'lively',      zh: '活泼度',   g0: 0.50, axes: ['lively'],        note: '活动水平' },
  { id: 'positivity',  zh: '正向偏向', g0: 0.50, axes: ['emotion.pos'],   note: '乐观/悲观' },
  { id: 'sensitivity', zh: '敏感',     g0: 0.50, axes: ['emotion.neg'],   note: '情绪反应性' },
  { id: 'inertia',     zh: '情绪惯性', g0: 0.50, axes: ['inertia'],       note: '自相关/难改变' },
  { id: 'reactivity',  zh: '易激',     g0: 0.50, axes: ['reactivity'],    note: '对日常事件反应幅度' },
  { id: 'regulation',  zh: '调节',     g0: 0.50, axes: ['regulation'],    note: 'Gross 前置重评倾向' },
  { id: 'warmth',      zh: '亲和',     g0: 0.50, axes: ['social.warmth'], note: '依恋/亲近' },
  { id: 'avoidance',   zh: '回避',     g0: 0.50, axes: ['social.avoid'],  note: '社交退缩' },
  { id: 'selfeval',    zh: '自我评价', g0: 0.50, axes: ['self'],          note: '内疚/羞耻/自豪前提' },
  { id: 'curiosity',   zh: '好奇',     g0: 0.50, axes: ['explore'],       note: '新奇寻求' },
  { id: 'persistence', zh: '执拗',     g0: 0.50, axes: ['persist'],       note: '未闭合意图/反刍' },
  { id: 'order',       zh: '秩序',     g0: 0.50, axes: ['order'],         note: '条理/规矩' },
  { id: 'humor',       zh: '幽默',     g0: 0.50, axes: ['humor'],         note: 'playful 语义' },
  { id: 'empathy',     zh: '共情',     g0: 0.50, axes: ['empathy'],       note: 'EASI 双向通道' },
]);

module.exports = {
  AXES, W_MIN, W_MAX, GRADE, CLAMP,
  DEFAULT_BIG5, ETA, HOMEO_LAMBDA, DAILY_CAP,
  AXIS_OPPOSITE, META_BASE,
};
