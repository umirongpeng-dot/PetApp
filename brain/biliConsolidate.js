'use strict';
/* biliConsolidate.js — 裁决 v2 修订版：类人脑内化层
 *
 * v2 清偿：
 *  3.2  encode() 不再自带 toMemoryEvent + journalWrite 模板，统一调 biliMemory.writeMemory；
 *       P2 接进主链路不会双重日记（与 loop.ingest 同一实现）。
 *  O4'  梦境候选文本改用「日记标题 / browseTrace 的 title」，不再让桌宠做关于
 *       `bili-watch:BV…` 字符串的梦；隐私档全程 tombstone 不动。
 *  1.3  feedback() 写 biliTasteState.json，读取口在 biliMemory.readTaste，
 *       消费点在 biliBrowseLoop.tasteOverlay → choose.overlayTaste，闭环可测。
 *
 * 纪律：diaryDream.runDayRoll 只发起不写回（writeBack:false）照办；概念线索只记
 *       reviewed:false，绝不自动采纳；不碰 memory.js 分层语义、不碰 noPrompt/visibility。
 */
const fs = require('node:fs');
const path = require('node:path');

function tryRequire(rel) { try { return require(rel); } catch (_) { return null; } }
const DREAM = tryRequire('./diaryDream');
const DERV = tryRequire('./derived');
const BM = tryRequire('./biliMemory');

const DEFAULTS = Object.freeze({
  cueLedgerRel: path.join('biliWhale', 'biliCues.jsonl'),
  tasteStateRel: path.join('biliWhale', 'biliTasteState.json'),
  traceRel: path.join('biliWhale', 'biliBrowseTrace.jsonl'),
  maxCues: 5,
  feedbackHalfLifeMs: 7 * 86400000,
  maxCueLen: 40,
});

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }
function atomicJson(file, obj) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.tmp.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8));
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function cuesOf(material, bias) {
  const out = [];
  const push = (s) => {
    const v = String(s == null ? '' : s).trim().slice(0, DEFAULTS.maxCueLen);
    if (v && !out.includes(v)) out.push(v);
  };
  const likes = (bias && bias.likes) || [];
  const corpus = [material && material.title, material && material.desc,
    ...((material && material.hotComments) || []).map((x) => (x && x.text) || ''),
    ...((material && material.subtitles) || []).slice(0, 6)].filter(Boolean).join('\n');
  for (const w of likes) if (corpus.includes(w)) push(w);
  const title = String((material && material.title) || '');
  for (const seg of title.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i + 2 <= seg.length && out.length < DEFAULTS.maxCues; i++) push(seg.slice(i, i + 2));
  }
  if (DERV && typeof DERV.matchedByText === 'function' && out.length < DEFAULTS.maxCues) {
    try {
      const ids = DERV.matchedByText(corpus) || [];
      for (const id of ids) { if (out.length >= DEFAULTS.maxCues) break; push(DERV.labelOf(id)); }
    } catch (_) {}
  }
  return out.slice(0, DEFAULTS.maxCues);
}

/** O4'：从日记文本 / browseTrace 提取可读标题，替代墓碑 BV 串。 */
function titleOf(row, traceMap) {
  const text = String((row && row.text) || '');
  const m = text.match(/B站看过《([^》]{1,120})》/);
  if (m) return { text: 'B站看过《' + m[1] + '》', source: 'journal' };
  const tag = (row && Array.isArray(row.tags) ? row.tags : []).find((t) => /^BV[0-9A-Za-z]{10}$/.test(String(t)));
  const mm = text.match(/bili-watch:(BV[0-9A-Za-z]{10})/);
  const bv = tag || (mm && mm[1]);
  if (bv && traceMap && traceMap[bv]) {
    const t = String(traceMap[bv] || '').trim().slice(0, 120);
    if (t) return { text: 'B站看过《' + t + '》', source: 'trace' };
  }
  return { text: text || ('看过 ' + (bv || '一条视频')), source: bv ? 'tombstone' : 'empty',
    tombstoneOnly: !!bv };
}
function readTraceMap(root, cfg) {
  const map = {};
  try {
    const f = path.join(root || process.cwd(), cfg.traceRel);
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    for (const l of lines) {
      try { const r = JSON.parse(l); if (r && r.bvid && r.title) map[r.bvid] = r.title; } catch (_) {}
    }
  } catch (_) {}
  return map;
}

function createConsolidator(opts = {}) {
  const cfg = Object.assign({}, DEFAULTS, opts.cfg || {});
  const deps = opts.deps || {};
  const root = opts.dir || path.join(process.cwd(), 'memory-data');
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const cueFile = path.join(root, cfg.cueLedgerRel);
  const tasteFile = path.join(root, cfg.tasteStateRel);
  const memory = deps.memory || null;
  const whale = deps.whale || null;
  const writeMemory = deps.writeMemory || (BM && BM.writeMemory) || null;

  /** 3.2：编码的唯一落库路径与 loop.ingest 相同。 */
  function encode({ scored, material, bias, privacy, at }) {
    const t = num(at, now());
    const res = { ok: true, at: t, eventId: null, journal: false, cues: [], ledger: false,
      degraded: false, reason: '' };
    if (!writeMemory) {
      res.degraded = true; res.reason = 'biliMemory-missing'; return res;
    }
    try {
      const w = writeMemory({ memory, whale, scored, material,
        privacy: privacy || 'tombstone', at: t });
      res.eventId = w.eventId; res.journal = w.journal;
      res.degraded = !!w.degraded; res.reason = w.reason || '';
      res.cues = cuesOf(material || (scored && scored.normalized) || {}, bias);
      res.ledger = writeCues({ at: t, bvid: scored && scored.bvid || '',
        title: String((material && material.title) || ''), cues: res.cues, score: num(scored.total, 0) });
    } catch (e) { res.degraded = true; res.reason = String(e && e.message || e); }
    return res;
  }

  function writeCues(row) {
    try {
      const dir = path.dirname(cueFile);
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(cueFile, JSON.stringify(Object.assign({ source: 'biliBrowse', reviewed: false }, row)) + '\n',
        { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch (_) { return false; }
  }
  function readCues() {
    try {
      return fs.readFileSync(cueFile, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
    } catch (_) { return []; }
  }

  /** 睡眠回放：bili 记忆以可读标题进入梦境候选；只发起不写回。 */
  function dayRoll({ mental, state, dreamCandidates, opts }) {
    const o = opts || {};
    const active = state && Array.isArray(state.active) ? state.active : [];
    const traceMap = readTraceMap(root, cfg);
    const biliRows = active.filter((e) => e && (e.tags || []).includes('bili') && !e.forgotten)
      .map((e) => {
        const t = titleOf(e, traceMap);
        return { id: e.id || null, text: t.text, titleSource: t.source,
          tombstoneOnly: !!t.tombstoneOnly, kind: e.kind || 'episode',
          weight: num(e.weightOfNow || e.weight || e.initWeight, 0.4) };
      });
    const merged = (Array.isArray(dreamCandidates) ? dreamCandidates : []).concat(biliRows);
    if (!DREAM || typeof DREAM.runDayRoll !== 'function') {
      return { ok: true, degraded: true, reason: 'diaryDream-missing', materials: [], dream: null,
        writeBack: false, biliCandidates: biliRows.length,
        candidateTexts: biliRows.map((r) => r.text) };
    }
    try {
      const r = DREAM.runDayRoll({ state, mental: mental || {}, dreamCandidates: merged,
        mindState: o.mindState || null, readOut: o.readOut || null, peakToday: o.peakToday || 0 },
        Object.assign({ now: now() }, o));
      return { ok: !!(r && r.ok), degraded: false, materials: (r && r.materials) || [],
        diary: r && r.diary, dream: r && r.dream, writeBack: false,
        invariants: (r && r.invariants) || null, biliCandidates: biliRows.length,
        candidateTexts: biliRows.map((x) => x.text) };
    } catch (e) {
      return { ok: true, degraded: true, reason: String(e && e.message || e),
        materials: [], dream: null, writeBack: false, biliCandidates: biliRows.length,
        candidateTexts: biliRows.map((x) => x.text) };
    }
  }

  /** 反馈：写 tasteState（读取口 BM.readTaste，消费点 loop.tasteOverlay）。 */
  function feedback({ like = [], dislike = [], at }) {
    const t = num(at, now());
    let st;
    try { st = JSON.parse(fs.readFileSync(tasteFile, 'utf8')); } catch (_) { st = { likes: [], dislikes: [] }; }
    const decay = (rows) => (Array.isArray(rows) ? rows : [])
      .map((r) => ({ w: String((r && r.w) || '').trim().slice(0, 60), at: num(r && r.at, t), v: num(r && r.v, 1) }))
      .map((r) => Object.assign({}, r, {
        v: r.v * Math.pow(0.5, Math.max(0, t - r.at) / cfg.feedbackHalfLifeMs),
      }))
      .filter((r) => r.w && r.v > 0.05);
    st.likes = decay(st.likes); st.dislikes = decay(st.dislikes);
    for (const w of like) st.likes.push({ w: String(w).slice(0, 60), at: t, v: 1 });
    for (const w of dislike) st.dislikes.push({ w: String(w).slice(0, 60), at: t, v: 1 });
    st.likes = st.likes.slice(-20); st.dislikes = st.dislikes.slice(-20);
    const ok = (() => { try { atomicJson(tasteFile, st); return true; } catch (_) { return false; } })();
    return { ok, likes: st.likes.map((r) => r.w), dislikes: st.dislikes.map((r) => r.w),
      note: '写入 biliTasteState.json；由 biliMemory.readTaste 读取并在 loop.tasteOverlay 覆盖 bias（不改 persona.traits）' };
  }

  return { encode, writeCues, readCues, dayRoll, feedback, cuesOf, titleOf, cfg };
}

module.exports = { createConsolidator, cuesOf, titleOf, DEFAULTS };
