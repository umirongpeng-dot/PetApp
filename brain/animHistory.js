'use strict';
/**
 * v0.8.1 · 动画播放历史 / 偏好直方图 / 缺口扫描
 * ------------------------------------------------------------
 * 「它更喜欢用哪一个」不是当场公式拍出来的，是历史累计长出来的。
 * 与记忆库「提取加固挪日结、在线 markUse:false 不动」同一范式：
 *   在线只 append 一条播放事件；H 在日结/查询时重放计算，运行期只读。
 *
 * 纪律：
 *   - ε 地板离群抽中按 credit 加权计入，绝不把一次抽风读成「她开始喜欢雪了」
 *   - 换脑：旧 brainId 的事件按 KAPPA 降权继承，每条带 brainId
 *   - 缺口扫描：按 (label, wantedSig) 去重 + 冷却，止步于请求，不自己长出动画
 *   - 不进 recall / 不进 prompt
 */
const fs = require('fs'), path = require('path');
const DD = require('./dataDir');

const FILE = 'animHistory.jsonl';
const KAPPA = 0.3;
const HALF_LIFE_MS = 7 * 24 * 3600 * 1000;
const GAP_COOLDOWN_MS = 7 * 24 * 3600 * 1000;
const MAX_GAPS = 3;
// V3.0: 旧实现把不应期窗口加进 lastFire（at+0.3*60s），写入未来时间戳并误屏蔽后续同脑事件。
// 现 lastFire 恒写真实 at；不应期统一由查询端 expression 的 ov.refractoryMs 判定。
// 本常量仅作导出兼容保留（标称窗口），不再参与数值计算。
const CROSS_BRAIN_REFRACTORY_MS = 60 * 1000;

function fileOf(dir) { return path.join(dir || DD.resolveDataDir(), FILE); }
/* v1.0：同一 dir 的多次读取共用缓存，以 mtime+size 失效；
 * 这样 histogram / lastFire / readEvents 在一次 select 内只读一次磁盘。 */
const _eventsCache = new Map();
function readEvents(dir) {
  const p = fileOf(dir);
  let tag = '0';
  try { const st = fs.statSync(p); tag = st.mtimeMs + ':' + st.size; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const hit = _eventsCache.get(p);
  if (hit && hit.tag === tag) return hit.rows;
  let txt;
  try { txt = fs.readFileSync(p, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') { _eventsCache.set(p, { tag, rows: [] }); return []; }
    throw e;
  }
  const rows = [];
  for (const line of txt.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') rows.push(r); } catch (_) {}
  }
  _eventsCache.set(p, { tag, rows });
  return rows;
}
function append(row, dir) {
  const p = fileOf(dir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const r = Object.assign({ at: Date.now(), op: 'play', brainId: 'unknown', credit: 1 }, row || {});
  r.at = Number(r.at) || Date.now();
  r.credit = Number.isFinite(Number(r.credit)) ? Math.max(0, Math.min(1, Number(r.credit))) : 1;
  fs.appendFileSync(p, JSON.stringify(r) + '\n', 'utf8');
  _eventsCache.delete(p); // 写入后立即失效，避免同毫秒 mtime 未变时读到旧快照
  return r;
}

/** 在线：主进程 pet:state 收到 {anim} 时调。name 为空或非法 → 不写。 */
function record(o, dir) {
  const x = o || {};
  const name = String(x.name || '').trim().slice(0, 80);
  if (!name || name === '__abstain__') return null;
  return append({
    op: 'play', name,
    /* v0.8.8：缺省不再压成「平静」，区分「取不到」与「真的平静」；历史行不回填 */
    label: x.label == null ? null : String(x.label).slice(0, 20),
    labelSource: x.label == null ? 'absent' : 'readout',
    V: Number.isFinite(Number(x.V)) ? Number(x.V) : 0,
    A: Number.isFinite(Number(x.A)) ? Number(x.A) : 0.3,
    M: x.M && typeof x.M === 'object' ? {
      /* v0.8.3 */ about: x.M.about == null ? null : String(x.M.about).slice(0, 60),
      pendingCount: Number(x.M.pendingCount) || 0,
      warmth: Number(x.M.warmth) || 0,
    } : null,
    credit: x.credit,
    brainId: String(x.brainId || 'unknown'),
    at: x.at || Date.now(),
  }, dir);
}

/** 缺口候选：由 expression.compute 的 gapRequest 落一条，日结再扫描。 */
function noteGap(g, dir) {
  const x = g || {};
  const label = String(x.label || '').slice(0, 20);
  if (!label) return null;
  return append({
    op: 'gap', label,
    V: Number(x.V) || 0, A: Number(x.A) || 0,
    sig: Array.isArray(x.wantedSig) ? x.wantedSig.slice(0, 8).map(String) : [],
    nearest: String(x.nearest || '').slice(0, 80),
    gap: Number(x.gap) || 0,
    brainId: String(x.brainId || 'unknown'),
    at: x.at || Date.now(),
  }, dir);
}

/** overlay 反射的不应期表（防止 ρ→1 时脸红连播三遍）。 */
function noteOverlay(o, dir) {
  return append({ op: 'overlay', name: String((o && o.id) || (o && o.name) || '').slice(0, 80),
    brainId: String((o && o.brainId) || 'unknown'), at: (o && o.at) || Date.now() }, dir);
}

function lastFire(dir, brainId) {
  const out = {};
  for (const r of readEvents(dir)) {
    if (r.op !== 'overlay' || !r.name) continue;
    const at = Number(r.at) || 0;
    // V3.0: 只写真实 at，不写未来时间；异脑不改时间戳（不应期由查询端 ov.refractoryMs 判定）。
    if (!out[r.name] || at > out[r.name]) {
      out[r.name] = at;
    }
  }
  return out;
}

/** 偏好直方图 H[label][name]，重放计算；decay + brainId 加权 + credit 加权。 */
function histogram(o) {
  const x = o || {};
  const now = Number(x.now) || Date.now();
  const brainId = String(x.brainId || 'unknown');
  let rows;
  try { rows = readEvents(x.dir); } catch (_) { return {}; }
  const H = {};
  for (const r of rows) {
    if (r.op !== 'play' || !r.name) continue;
    const w = (String(r.brainId || 'unknown') === brainId ? 1 : KAPPA)
      * Math.pow(0.5, Math.max(0, now - (Number(r.at) || now)) / HALF_LIFE_MS)
      * (Number.isFinite(Number(r.credit)) ? Number(r.credit) : 1);
    // v1.0：labelSource:'absent' 不归「平静」，进独立桶，区分「取不到」与「真的平静」。
    const label = (r.labelSource === 'absent' || r.label == null || r.label === '')
      ? '__unknown__' : String(r.label).slice(0, 20);
    (H[label] = H[label] || {})[r.name] = ((H[label][r.name] || 0) + w);
  }
  return H;
}

/** 日结缺口扫描：按 (label, sig) 去重 + 冷却，返回最多 MAX_GAPS 条给 proposals.note。 */
function scanGaps(o) {
  const x = o || {};
  const now = Number(x.now) || Date.now();
  const brainId = String(x.brainId || 'unknown');
  let rows;
  try { rows = readEvents(x.dir); } catch (_) { return []; }
  const seen = new Map();
  for (const r of rows) {
    // 墓碑语义：reset 先清空此前所有缺口，再继续（原实现在 continue 之后，永远走不到）。
    if (r.op === 'reset') { seen.clear(); continue; }
    if (r.op !== 'gap') continue;
    const key = String(r.label || '') + '|' + (Array.isArray(r.sig) ? r.sig.join(',') : '');
    const cur = seen.get(key);
    if (!cur || (Number(r.at) || 0) > (Number(cur.at) || 0)) seen.set(key, r);
  }
  const out = [];
  for (const [key, r] of seen) {
    if (now - (Number(r.at) || 0) > GAP_COOLDOWN_MS) continue;
    // 已被宿主处理过的（同 key 有更晚的 handled 事件）由调用方过滤；这里只做冷却+去重
    out.push({
      key, label: String(r.label || ''), sig: Array.isArray(r.sig) ? r.sig : [],
      nearest: String(r.nearest || ''), gap: Number(r.gap) || 0,
      brainId: String(r.brainId || brainId), at: Number(r.at) || 0,
    });
  }
  out.sort((a, b) => b.gap - a.gap);
  return out.slice(0, MAX_GAPS);
}

function clear(o, dir) {
  return append({ op: 'reset', brainId: String((o && o.brainId) || 'unknown'), at: (o && o.at) || Date.now() }, dir);
}

/** v0.8.7 宿主干预埋点：只 append，不判定、不定阈值、不触发动作。8.8 评测集消费。 */
function noteIntervention(o, dir) {
  const x = o || {};
  return append({ op: 'intervention', source: 'host',
    name: String(x.name || '').trim().slice(0, 80), label: String(x.label || ''),
    brainId: String(x.brainId || 'unknown'), at: Number(x.at) || Date.now() }, dir);
}
/** 只读统计：返回事件列表，阈值与好坏判断一律留给 8.8。 */
function interventions(dir, sinceMs) {
  const cut = Date.now() - Math.max(0, Number(sinceMs) || 0);
  try { return readEvents(dir).filter((r) => r.op === 'intervention' && (Number(r.at) || 0) >= cut); }
  catch (_) { return []; }
}

module.exports = {
  FILE, KAPPA, HALF_LIFE_MS, GAP_COOLDOWN_MS, MAX_GAPS,
  fileOf, readEvents, append, record, noteGap, noteOverlay, lastFire, histogram, scanGaps, clear,
  noteIntervention, interventions,
};
