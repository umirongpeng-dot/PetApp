'use strict';
/* biliMemory.js — 裁决 v2 / 3.2 与 1.3：
 *  ① B站记忆落库的【唯一实现】。biliBrowseLoop.ingest 与 biliConsolidate.encode 都调它，
 *     杜绝「toMemoryEvent + journalWrite 同模板两份拷贝」；P2 接主链路也不会双重日记。
 *  ② 口味反馈状态的【唯一读取口】。biliConsolidate.feedback 写，loop 经 readTaste 读并
 *     overlay 到 bias，形成 feedback → bias → 选片 的端到端闭环（V2 可测）。
 * 纯逻辑 + 可注入 memory/whale；零网络、零账号、不碰凭据。
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  tasteStateRel: path.join('biliWhale', 'biliTasteState.json'),
  feedbackHalfLifeMs: 7 * 86400000,
  maxWords: 20,
  maxWordLen: 60,
});

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }
function cleanWord(v) { return String(v == null ? '' : v).trim().slice(0, DEFAULTS.maxWordLen); }

/**
 * 唯一落库函数。
 * 返回 { ok, eventId, journal, degraded, reason }；任何失败都结构化返回，不抛。
 */
function writeMemory({ memory, whale, scored, material, privacy, at }) {
  const res = { ok: false, eventId: null, journal: false, degraded: false, reason: '' };
  if (!memory || typeof memory.addEvent !== 'function') {
    res.degraded = true; res.reason = 'memory-missing'; return res;
  }
  const t = num(at, Date.now());
  const s = scored || {};
  const m = material || s.normalized || {};
  try {
    let evt = null;
    if (whale && typeof whale.toMemoryEvent === 'function') {
      evt = whale.toMemoryEvent(s, { privacy: privacy || 'tombstone', at: t });
    }
    if (!evt) {
      // 兜底事件形状与 biliWhale 默认墓碑一致；不引入第二套语义
      evt = { kind: 'episode', source: 'agent', at: t, initWeight: 0.4, halfLife: 168,
        tags: ['bili', s.bvid || ''].filter(Boolean), text: 'bili-watch:' + (s.bvid || ''),
        meta: { origin: 'biliMemory', bvid: s.bvid || '', score: num(s.total, 0) } };
    }
    const saved = memory.addEvent(evt);
    res.eventId = saved && saved.id || null;

    if (whale && typeof whale.toDiaryMaterial === 'function' && typeof memory.journalWrite === 'function') {
      const mat = whale.toDiaryMaterial(s, { at: t });
      const title = String((mat && mat.title) || (m && m.title) || (mat && mat.bvid) || '一条视频');
      const lead = String((mat && mat.summary && mat.summary[0]) || '').slice(0, 120);
      const jr = memory.journalWrite({
        text: 'B站看过《' + title + '》：' + lead + '（评分 ' + num(s.total, 0) + '/20）',
        force: false,
      });
      res.journal = !!(jr && (jr.written || jr.ok));
    }
    res.ok = true;
  } catch (e) { res.degraded = true; res.reason = String(e && e.message || e); }
  return res;
}

/** 读口味状态并按 7 天半衰衰减（只读不写盘，与 feedback 的落盘衰减幂等一致）。 */
function readTaste(root, now, opts = {}) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const t = num(now, Date.now());
  const file = path.join(root || process.cwd(), o.tasteStateRel);
  const empty = { likes: [], dislikes: [], found: false, file };
  let st;
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return empty; }
  const decay = (rows) => (Array.isArray(rows) ? rows : [])
    .map((r) => ({ w: cleanWord(r && r.w), at: num(r && r.at, t), v: num(r && r.v, 1) }))
    .map((r) => Object.assign({}, r, {
      v: r.v * Math.pow(0.5, Math.max(0, t - r.at) / o.feedbackHalfLifeMs),
    }))
    .filter((r) => r.w && r.v > 0.05);
  const likes = decay(st.likes).map((r) => r.w).slice(-o.maxWords);
  const dislikes = decay(st.dislikes).map((r) => r.w).slice(-o.maxWords);
  return { likes, dislikes, found: true, file };
}

module.exports = { writeMemory, readTaste, DEFAULTS };
