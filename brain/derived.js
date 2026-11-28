'use strict';

/**
 * 派生特质登记（主线 B / 支线 1.1.2）
 * ------------------------------------------------------------
 * 目标不是"让模型改写人格"，而是：
 *   出厂前一次 → 模型只答「归类」选择题（轴 / 档位 / 冲突面 / synonyms）
 *              → 代码校验 → 落成静态表 → 运行期只读，模型不在场
 *
 * 这样三点同时成立：
 *   1 解释权在模型：label 进 persona.systemLine()，语义轨由模型理解
 *   2 随机性够大：派生词进发牌池，C(n,3) 变大；实例暗记另拆 100% 撞车
 *   3 新词有影响力：量化轨由「代码查封闭档位表」拿到系数，阈值仍是纯函数常量。
 *     v0.8.3 更正：阈值在①人格权重命名空间可由模型给「以默认值为参考」的 δ，
 *     但只在出厂/换脑一次固化、带 brainId/version/promptHash，运行期只读；
 *     ③记忆条目权重仍禁数值。改的是纪律口径，不是把数值放进在线链。
 *
 * 绝不做的事：运行期调模型生成词、模型直接写数值阈值。
 * 后者会拆掉 paramsFor 的纯函数性质、与 calibrate 形成双数值源。
 *
 * 四本册子（缺一不可，否则新词只是挂牌装饰）：
 *   ① insula.paramsFor      → 轴 / 档位折算进 talk/calm/lively 计数
 *   ② mental.traitMod       → emotion 轴折算进情绪调制
 *   ③ evolve.conflictsOf    → 冲突面回填，宿主黑名单扫得到新词
 *   ④ persona.labelOf       → 中文 label，systemLine 不念英文 id
 */
const fs = require('node:fs');
const path = require('node:path');

const DATA_FILE = path.join(__dirname, 'derived.data.json');

/** 允许的轴（封闭枚举，校验不过的条目直接丢弃，不进运行期） */
const AXES = ['talk', 'calm', 'lively', 'emotion', 'none'];
/** 档位 → 权重。纯代码常量，不是模型输出 */
const GRADES = { weak: 0.25, mid: 0.5, strong: 1.0 };
/** emotion 轴在 traitMod 上的增量（按档位线性缩放） */
const EMOTION_STEP = { pos: 0.06, neg: 0.10, arousal: 0.03 };

let CACHE = null;
let CACHE_MTIME = 0; // V1.0 登记表 mtime：文件变动自动失效
let CACHE_SIZE = 0;  // V3.0：同毫秒变更防护

function load() {
  let mtimeMs = 0; // V1.0
  let size = 0;    // V3.0
  try { const st = fs.statSync(DATA_FILE); mtimeMs = st.mtimeMs; size = st.size; } catch (_) { /* 文件缺失按空表 */ }
  if (CACHE && CACHE_MTIME === mtimeMs && CACHE_SIZE === size) return CACHE; // V3.0
  let rows = [];
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      rows = Array.isArray(raw.rows) ? raw.rows : [];
    }
  } catch (e) {
    console.error('[derived] 登记表读取失败，按空表降级:', e.message);
    rows = [];
  }
  const byId = new Map();
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || !r.id) continue;
    if (!AXES.includes(r.axis) || !GRADES[r.grade]) continue;
    byId.set(r.id, {
      id: r.id,
      label: String(r.label || r.id),
      parent: String(r.parent || ''),
      axis: r.axis,
      grade: r.grade,
      conflicts: Array.isArray(r.conflicts) ? r.conflicts.filter(Boolean) : [],
      synonyms: Array.isArray(r.synonyms) ? r.synonyms.filter(Boolean) : [],
    });
  }
  CACHE = { rows: Array.from(byId.values()), byId };
  CACHE_MTIME = mtimeMs; CACHE_SIZE = size; // V3.0
  return CACHE;
}

function resetCache() { CACHE = null; CACHE_MTIME = 0; } // V1.0

function all() { return load().rows.slice(); }
function metaOf(id) { return load().byId.get(String(id || '')) || null; }
function labelOf(id) { const m = metaOf(id); return m ? m.label : null; }
function conflictsOf(id) { const m = metaOf(id); return m ? m.conflicts.slice() : []; }

/** 量化轨：把派生词的轴/档位折算成三个计数增量（纯函数，原 trait id 返回全 0） */
function countsOf(ids) {
  const out = { talk: 0, calm: 0, lively: 0, emotion: 0, derived: 0 };
  for (const id of Array.isArray(ids) ? ids : []) {
    const m = metaOf(id);
    if (!m) continue;
    out.derived += 1;
    const w = GRADES[m.grade] || 0;
    if (out[m.axis] != null) out[m.axis] += w;
  }
  return out;
}

/** emotion 轴折算进 mental.traitMod（返回增量，由调用方叠加并复用原有 clamp） */
function traitModDelta(ids) {
  const c = countsOf(ids).emotion;
  if (!c) return { pos: 0, neg: 0, arousal: 0 };
  return {
    pos: EMOTION_STEP.pos * c,
    neg: EMOTION_STEP.neg * c,
    arousal: EMOTION_STEP.arousal * c,
  };
}

/**
 * 发牌池扩池：只取 parent 落在当前二级库内的派生词。
 * 运行期只读静态表，不调模型。
 */
function forPool(baseIds) {
  const base = new Set((baseIds || []).map(String));
  if (!base.size) return [];
  return all().filter((r) => base.has(r.parent)).map((r) => r.id);
}

/** 文本命中的派生词条目（label / synonym / id） */
function matchedByText(text) {
  const t = String(text || '');
  if (!t) return [];
  return all().filter((r) => t.includes(r.label) || t.includes(r.id)
    || r.synonyms.some((s) => t.includes(s)));
}

/**
 * 冲突面回填：宿主黑名单文本命中派生词时，把它的等价 trait id 交回 evolve。
 * 注意：只返回父 trait 是不够的——见 idsByText。
 */
function conflictsByText(text) {
  const out = [];
  for (const r of matchedByText(text)) out.push(...r.conflicts);
  return Array.from(new Set(out.filter(Boolean)));
}

/**
 * v0.5.1 复查修复：派生词**自身的 id** 也必须回到 ① 侧。
 *
 * 原来 conflictsByText 只回填等价的一级库 trait id，于是当派生词真的进了
 * 特质槽时：
 *   scanAndMark 的 inSlots 里没有父 trait → 标记不到这个槽位（notInSlots）
 *   onBlocked 的 conflictsOf(...).filter(traits.includes) → 空，传感器静默失效
 * 宿主按中文标签加黑名单，边界就漏一块。两条路径共用 conflictsOf，这里一次补齐。
 */
function idsByText(text) {
  return matchedByText(text).map((r) => r.id);
}

/** 出厂前校验（tools/traits-expand.js 用）：返回 { ok, errors[], entry } */
function validate(entry, traitIds, seenLabels) {
  const errors = [];
  const e = entry || {};
  const label = String(e.label || '').trim();
  const parent = String(e.parent || '').trim();
  if (!label) errors.push('label 为空');
  if (!traitIds.has(parent)) errors.push('parent 不是一级库 trait id: ' + parent);
  if (!AXES.includes(e.axis)) errors.push('axis 非法: ' + e.axis);
  if (!GRADES[e.grade]) errors.push('grade 非法: ' + e.grade);
  if (seenLabels.has(label)) errors.push('label 重复: ' + label);
  const conflicts = Array.isArray(e.conflicts) ? e.conflicts : [];
  const bad = conflicts.filter((c) => !traitIds.has(String(c)));
  if (bad.length) errors.push('conflicts 含非 trait id: ' + bad.join(','));
  if (!conflicts.length) errors.push('conflicts 为空：新词会漏出宿主黑名单边界');
  const synonyms = Array.isArray(e.synonyms) ? e.synonyms.filter(Boolean) : [];
  if (!synonyms.length) errors.push('synonyms 为空');
  return { ok: errors.length === 0, errors, entry: {
    label, parent, axis: e.axis, grade: e.grade,
    conflicts: conflicts.map(String), synonyms,
  } };
}

module.exports = {
  DATA_FILE, AXES, GRADES, EMOTION_STEP,
  load, resetCache, all, metaOf, labelOf, conflictsOf,
  countsOf, traitModDelta, forPool, matchedByText, conflictsByText, idsByText, validate,
};
