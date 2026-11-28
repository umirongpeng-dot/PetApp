'use strict';
/**
 * v0.8.3 · 子情绪二级库（元情绪 + 子情绪分类）
 * ------------------------------------------------------------
 * 驳回「命中后就是该情绪」：valence × arousal 本来就是连续坐标，
 * labelOf 是「取最近类别」不是「等于」。偏差稍大是常态，不该因此让模型现编情绪名。
 *
 * 结构：
 *   元情绪 = (V,A) 连续坐标，不命名、不落盘（不是第三层心境！
 *            48h 心境 / 45m 事件两层已经分得很好）
 *   算式 → labelOf 查封闭 8 标签 → 子情绪库按 (vCenter,aCenter,spread) 取最近
 *   dist ≥ spread → 只留坐标 + 父标签，不硬凹、不调模型；日结再由模型「提案」新增
 *
 * 硬边界：子情绪只进 hint() / 留痕 / UI，不进 salience / askVerdict；
 * parent 必须是 8 封闭标签之一，自指情绪库没有评测口径（127 项锚着 8 标签）。
 */
const fs = require('fs'), path = require('path');
const FILE = 'subEmotions.json';

const PARENTS = Object.freeze(['开心', '满足', '委屈', '生气', '难过', '烦', '担心', '平静']);

/** 模板降级表：模型从未参与时的封闭基线（可离线细化，带版本）。 */
const TEMPLATE = Object.freeze([
  { id: 's_01', parent: '生气', label: '被冤枉的憋屈', vCenter: -0.60, aCenter: 0.72, spread: 0.28 },
  { id: 's_02', parent: '生气', label: '被催烦了',     vCenter: -0.45, aCenter: 0.65, spread: 0.24 },
  { id: 's_03', parent: '委屈', label: '话到嘴边又咽回去', vCenter: -0.40, aCenter: 0.35, spread: 0.26 },
  { id: 's_04', parent: '担心', label: '怕你忽然不说话', vCenter: -0.30, aCenter: 0.55, spread: 0.25 },
  { id: 's_05', parent: '开心', label: '被夸得有点飘',   vCenter: 0.62, aCenter: 0.70, spread: 0.28 },
  { id: 's_06', parent: '满足', label: '安静地待着就好', vCenter: 0.35, aCenter: 0.18, spread: 0.26 },
  { id: 's_07', parent: '难过', label: '没来由地空了一块', vCenter: -0.55, aCenter: 0.22, spread: 0.28 },
  { id: 's_08', parent: '烦',   label: '说不清哪里不对劲', vCenter: -0.30, aCenter: 0.40, spread: 0.24 },
]);

function validateRow(r) {
  const e = (r && typeof r === 'object') ? r : {};
  const errs = [];
  if (!PARENTS.includes(String(e.parent))) errs.push('parent 非 8 标签');
  if (!String(e.label || '').trim()) errs.push('label 空');
  for (const k of ['vCenter', 'aCenter', 'spread']) {
    const v = Number(e[k]);
    if (!Number.isFinite(v)) errs.push(k + ' 非数值');
  }
  // V3.0：坐标值域校验，脏数据（如 vCenter=100）会扭曲欧氏距离。
  const vc = Number(e.vCenter), ac = Number(e.aCenter);
  if (Number.isFinite(vc) && (vc < -1 || vc > 1)) errs.push('vCenter 越界[-1,1]');
  if (Number.isFinite(ac) && (ac < 0 || ac > 1)) errs.push('aCenter 越界[0,1]');
  if (Number(e.spread) <= 0 || Number(e.spread) > 1) errs.push('spread 越界');
  return { ok: errs.length === 0, errors: errs };
}

// V1.0 mtime 缓存：按文件路径记住 {mtimeMs, data}，文件未变不再 readFileSync
const LOAD_CACHE = new Map();
function load(dir) {
  const f = path.join(dir, FILE);
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(f).mtimeMs; } catch (_) { /* 文件不存在 → 模板降级 */ }
  const hit = LOAD_CACHE.get(f); // V1.0
  if (hit && hit.mtimeMs === mtimeMs) return hit.data;
  let data;
  try {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    const rows = Array.isArray(d.rows) ? d.rows : [];
    data = { meta: d.meta || { source: 'template', modelMeta: null }, rows: rows.filter((r) => validateRow(r).ok) };
  } catch (_) {
    data = { meta: { source: 'template', modelMeta: null }, rows: TEMPLATE.slice() };
  }
  // V3.0：缓存键加入 size，避免同毫秒内 mtime 不变但内容变更读到旧数据。
  let size = 0;
  try { size = fs.statSync(f).size; } catch (_) {}
  LOAD_CACHE.set(f, { mtimeMs, size, data });
  return data;
}

/**
 * 命中：同父标签下算二维距离，取最近且 dist < spread。
 * 超界不硬凹、不调模型 —— 返回 { hit:false, parent, V, A } 供日结提案。
 */
function match(V, A, parent, dir) {
  const d = load(dir);
  const v = Number(V), a = Number(A);
  if (!Number.isFinite(v) || !Number.isFinite(a) || !PARENTS.includes(parent)) {
    return { hit: false, parent: PARENTS.includes(parent) ? parent : null, V: v, A: a, reason: '输入非法' };
  }
  let best = null, bestD = Infinity;
  for (const r of d.rows) {
    if (r.parent !== parent) continue;
    const dist = Math.sqrt(Math.pow(v - Number(r.vCenter), 2) + Math.pow(a - Number(r.aCenter), 2));
    if (dist < bestD) { bestD = dist; best = r; }
  }
  if (!best || bestD >= Number(best.spread)) {
    return { hit: false, parent, V: v, A: a, nearest: best ? best.label : null,
      dist: Number(bestD.toFixed(4)), reason: '超界：只留坐标 + 父标签' };
  }
  return { hit: true, parent, V: v, A: a, label: best.label, id: best.id,
    dist: Number(bestD.toFixed(4)), source: d.meta.source };
}

/** 只用于 hint / 留痕 / UI，绝不返回给 salience 或 buildPrompt。 */
function hintOf(m) {
  return m && m.hit ? '（' + m.label + '）' : '';
}

function writeAssets(dir, rows, o) {
  const x = (o && typeof o === 'object') ? o : {};
  const good = (Array.isArray(rows) ? rows : []).filter((r) => validateRow(r).ok);
  const payload = {
    meta: { generatedAt: new Date(Number(x.now) || Date.now()).toISOString(),
      source: String(x.source || 'template'), modelMeta: x.modelMeta || null,
      brainId: String(x.brainId || 'unknown'), basedOn: 'PARENTS-8',
      note: '子情绪只进 hint/留痕/UI，不进 salience / askVerdict。' },
    rows: good.length ? good : TEMPLATE.slice(),
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

module.exports = { FILE, PARENTS, TEMPLATE, validateRow, load, match, hintOf, writeAssets };
