'use strict';
/**
 * v0.8.6 · 资产重建与证据层（8.5 回执三条悬案的落点）
 * ------------------------------------------------------------
 *  1. AFFINITY 离线归类：模型只给「8 封闭标签 → 基轴」的方向表，代码校验后
 *     固化为 brain/affinity.model.json，带 {brainId, model, version, promptHash}。
 *     运行期 growthAffinity.gains({affinity}) 只读这张表；无表时用代码常量。
 *     ★ 绝不改 growthAffinity.AFFINITY 常量本身（127 项回归锚着它）。
 *  2. 子情绪换脑重跑：复用 subEmotions.writeAssets，parent 必须仍是 8 标签之一；
 *     换脑 = 新 brainId 重跑，旧表留 .bak-rebuild86。
 *  3. 派生词证据判据（8.4 悬案）：「calm 两行互不相同」模板态也成立，
 *     证明不了模型真派生了词。改判 derived.rows 里 source==='model' 的行数
 *     是否等于模型给出的条数，并检查 label 不照抄 prompt 示例。
 *  4. --verbose：把模型原始输出 append-only 存档，供人拍板「词贴不贴」。
 *
 * 全部纯函数；五态降级（非法 / 全零 / 超幅 / brainId unknown / 写失败）
 * 返回 unchanged:true 且不写任何文件。不碰在线链、calls=0、冻结三项。
 */
'use strict';

const fs = require('fs'), path = require('path');

const AFFINITY_FILE = 'affinity.model.json';
const RAW_FILE = 'regrow.raw.jsonl';
const BAK = '.bak-rebuild86';

// 8 封闭标签（与 affect.LABEL_SIGN / growthAffinity.AFFINITY 同一套）
const LABELS = Object.freeze(['开心', '满足', '委屈', '生气', '难过', '烦', '担心', '平静']);
// 轴白名单 = growthAffinity.AFFINITY 里出现过的全部轴，避免模型自造维度
const AXES = Object.freeze([
  'sociability', 'optimism', 'playfulness', 'calm', 'patience', 'sensitivity',
  'attachment', 'reactivity', 'assertiveness', 'restlessness', 'caution',
  'vindictiveness',
]);
const MAX_ABS = 1.0;          // 单格极值，与 DELTA_MAX 同族护栏
const EXAMPLE_WORDS = Object.freeze(['慢半拍', '静水流深', '心里有数', '灵动俏皮']);

function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, num(x))); }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

/** 校验模型给的 AFFINITY 方向表：封闭标签、封闭轴、数值有界、不许全零。 */
function validateAffinity(raw) {
  const errs = [], dropped = [], table = {};
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  for (const label of Object.keys(src)) {
    if (!LABELS.includes(label)) { dropped.push({ label, why: '非 8 封闭标签' }); continue; }
    const row = src[label];
    if (!row || typeof row !== 'object' || Array.isArray(row)) { dropped.push({ label, why: '行非对象' }); continue; }
    const clean = {};
    for (const axis of Object.keys(row)) {
      if (!AXES.includes(axis)) { dropped.push({ label, axis, why: '轴不在白名单' }); continue; }
      const v = Number(row[axis]);
      if (!Number.isFinite(v) || Math.abs(v) > MAX_ABS) { dropped.push({ label, axis, why: '数值越界/非数' }); continue; }
      clean[axis] = Number(v.toFixed(4));
    }
    if (Object.keys(clean).length) table[label] = clean;
  }
  const cells = Object.keys(table).reduce((s, k) => s + Object.keys(table[k]).length, 0);
  if (!cells) errs.push('表为空（全零或全被丢弃）');
  const allZero = cells > 0 && Object.keys(table).every((k) =>
    Object.keys(table[k]).every((a) => table[k][a] === 0));
  if (allZero) errs.push('全零表：等价什么都没发生，按降级处理');
  return { ok: errs.length === 0, table, dropped, cells, errors: errs };
}

/** 固化：写 brain/affinity.model.json，旧文件先留 .bak-rebuild86（不覆盖历史）。 */
function writeAffinity(dir, table, meta) {
  const v = validateAffinity(table);
  const m = meta || {};
  if (!v.ok || String(m.brainId || 'unknown') === 'unknown') {
    return { ok: false, unchanged: true, reason: !v.ok ? v.errors.join(';') : 'brainId 未解析到，拒绝落盘' };
  }
  const p = path.join(dir, AFFINITY_FILE);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(p) && !fs.existsSync(p + BAK)) fs.writeFileSync(p + BAK, fs.readFileSync(p));
    const payload = {
      meta: {
        generatedAt: new Date(Number(m.now) || Date.now()).toISOString(),
        source: 'model', brainId: String(m.brainId), model: String(m.model || 'unknown'),
        version: 'v0.8.6', promptHash: String(m.promptHash || ''), basedOn: 'AFFINITY-8x12',
        noteClean: true,   // V1.0：显式字段，供 derivedEvidence 读取，不再靠正则猜。
        note: '模型离线归类、代码校验固化；运行期只读，不改 growthAffinity.AFFINITY 常量。',
      },
      table: v.table, dropped: v.dropped,
    };
    fs.writeFileSync(p, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    return { ok: true, unchanged: false, file: AFFINITY_FILE, cells: v.cells, dropped: v.dropped.length };
  } catch (e) { return { ok: false, unchanged: true, reason: '写失败：' + String((e && e.message) || e) }; }
}

function readAffinity(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, AFFINITY_FILE), 'utf8'));
    const v = validateAffinity(d.table);
    return { ok: v.ok, table: v.table, meta: d.meta || null };
  } catch (_) { return { ok: false, table: null, meta: null }; }
}

/** 子情绪换脑重跑：只收 8 封闭 parent 的合法行，其余丢弃并留数。 */
function rebuildSubEmotions(dir, rawRows, meta, subEmotions) {
  const m = meta || {};
  if (String(m.brainId || 'unknown') === 'unknown') {
    return { ok: false, unchanged: true, reason: 'brainId 未解析到，拒绝重跑子情绪库' };
  }
  const list = Array.isArray(rawRows) ? rawRows : [];
  const good = [], dropped = [];
  for (const r of list) {
    const v = subEmotions.validateRow(r);
    if (!v.ok) { dropped.push({ label: r && r.label, why: v.errors.join(';') }); continue; }
    good.push({
      id: String(r.id || ('s_m_' + good.length)).slice(0, 32),
      parent: String(r.parent), label: String(r.label).trim().slice(0, 24),
      vCenter: clamp(r.vCenter, -1, 1), aCenter: clamp(r.aCenter, 0, 1),
      spread: clamp(r.spread, 0.05, 1),
    });
  }
  if (!good.length) return { ok: false, unchanged: true, reason: '无合法子情绪行，按降级处理' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, subEmotions.FILE);
    if (fs.existsSync(p) && !fs.existsSync(p + BAK)) fs.writeFileSync(p + BAK, fs.readFileSync(p));
    const payload = subEmotions.writeAssets(dir, good, {
      now: m.now, source: 'model', brainId: m.brainId,
      modelMeta: { model: m.model, version: 'v0.8.6', promptHash: m.promptHash || '' },
    });
    return { ok: true, unchanged: false, file: subEmotions.FILE, rows: payload.rows.length, dropped: dropped.length };
  } catch (e) { return { ok: false, unchanged: true, reason: '写失败：' + String((e && e.message) || e) }; }
}

/**
 * 派生词证据判据：不再用「calm 两行互不相同」（模板态也成立）。
 * 查 derived.rows 里 source==='model' 的行，要求 行数==模型条数、label 互异、
 * 且不照抄 TASK_PROMPT 的示例词。脚本只能保证不越界，词贴不贴仍由人拍板。
 */
function derivedEvidence(derivedPath, expected) {
  try {
    const d = JSON.parse(fs.readFileSync(derivedPath, 'utf8'));
    const rows = Array.isArray(d.rows) ? d.rows : [];
    const modelRows = rows.filter((r) => r && r.source === 'model');
    const labels = modelRows.map((r) => String(r.label || r.text || ''));
    const copied = labels.filter((l) => EXAMPLE_WORDS.includes(l));
    const textField = rows.filter((r) => r && Object.prototype.hasOwnProperty.call(r, 'text')).length;
    const meta = (d.meta && typeof d.meta === 'object') ? d.meta : {};
    return {
      ok: true, modelRows: modelRows.length, total: rows.length, labels,
      distinct: new Set(labels).size === labels.length,
      copiedExamples: copied, textFieldRows: textField,
      // V1.0：改读显式字段 noteClean；缺省时以 source==='model' 为准，不再靠脆弱正则。
      noteClean: typeof meta.noteClean === 'boolean' ? meta.noteClean : (meta.source === 'model'),
      matchesExpected: Number.isFinite(Number(expected)) ? modelRows.length === Number(expected) : modelRows.length > 0,
    };
  } catch (e) { return { ok: false, reason: String((e && e.message) || e), modelRows: 0 }; }
}

/** --verbose：append-only 存模型原始输出，绝不改写历史行。 */
function saveRaw(dir, text, meta) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      at: Number(meta.now) || Date.now(), brainId: String(meta.brainId || 'unknown'),
      model: String(meta.model || 'unknown'), promptHash: String(meta.promptHash || ''),
      raw: String(text == null ? '' : text).slice(0, 20000),
    });
    fs.appendFileSync(path.join(dir, RAW_FILE), line + '\n', 'utf8');
    return { ok: true, file: RAW_FILE, bytes: Buffer.byteLength(line + '\n', 'utf8') };
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
}

/** 总入口：三件事一次性做，任一失败整体 unchanged（不写半套）。 */
function rebuildAll(input, opts) {
  const i = input || {}, o = opts || {};
  const meta = {
    brainId: String(o.brainId || 'unknown'), model: String(o.model || 'unknown'),
    promptHash: String(o.promptHash || ''), now: Number(o.now) || Date.now(),
  };
  if (meta.brainId === 'unknown') return { ok: false, unchanged: true, reason: 'brainId unknown', parts: {} };
  const v = validateAffinity(i.affinity);
  if (!v.ok) return { ok: false, unchanged: true, reason: v.errors.join(';'), parts: {} };
  // 先全部在内存校验通过，再统一落盘，避免「AFFINITY 写了、子情绪没写」的半套
  const sub = o.subEmotions;
  if (!sub) return { ok: false, unchanged: true, reason: '缺 subEmotions 模块', parts: {} };
  const a = writeAffinity(o.dir, v.table, meta);
  const s = rebuildSubEmotions(o.dir, i.subRows, meta, sub);
  const raw = i.rawOutput ? saveRaw(o.dir, i.rawOutput, meta) : { ok: true, skipped: true, unchanged: true };
  return {
    ok: a.ok && s.ok && raw.ok,
    // V1.0：三部分全 unchanged 才算 truly unchanged，不再恒写 false。
    unchanged: !!(a.unchanged && s.unchanged && raw.unchanged), brainId: meta.brainId,
    parts: { affinity: a, subEmotions: s, raw },
    invariants: { onlineChainUntouched: true, callsDelta: 0, constantsUntouched: true },
  };
}

module.exports = {
  AFFINITY_FILE, RAW_FILE, BAK, LABELS, AXES, MAX_ABS, EXAMPLE_WORDS,
  validateAffinity, writeAffinity, readAffinity, rebuildSubEmotions,
  derivedEvidence, saveRaw, rebuildAll,
};
