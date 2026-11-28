'use strict';
/**
 * V1.0 睡眠巩固：消费 diaryDream 的 dream.scored 作为重放权重，
 * 按权重采样当日 events 写 conceptReplay.jsonl 审计。
 * 只给出 confidence/days 的建议值，不改 concepts 状态、不产 proposal、零云端。
 */
const fs = require('fs');
const path = require('path');
const { hashSeed, mulberry32 } = require('../diaryDream');

function dayKey(ts) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
/** dreamWeights 兼容三种形状：{e,w}[] / {id:w} / 数字（视为条数，均匀权重）。 */
function weightMap(dw) {
  const m = new Map();
  if (Array.isArray(dw)) {
    for (const x of dw) {
      if (!x || typeof x !== 'object') continue;
      const id = (x.id != null) ? x.id : (x.e && x.e.id);
      const w = Number(x.w != null ? x.w : (x.weight != null ? x.weight : x.score));
      if (id != null && Number.isFinite(w)) m.set(String(id), w);
    }
  } else if (dw && typeof dw === 'object') {
    for (const k of Object.keys(dw)) {
      const w = Number(dw[k]);
      if (Number.isFinite(w)) m.set(k, w);
    }
  }
  return m;
}

function replay(opts) {
  const o = opts || {};
  const now = Number(o.now) || Date.now();
  const events = Array.isArray(o.events) ? o.events.filter(Boolean) : [];
  const trace = [];
  if (!events.length) return { ok: true, trace, callsDelta: 0, sampled: 0, writeBack: false };
  const wm = weightMap(o.dreamWeights);
  const scored = events.map((e) => {
    let w = wm.get(String(e.id));
    if (!Number.isFinite(w) || w < 0) w = Number(e.weight) || 0.1;
    return { e, w: Math.max(0, w) };
  }).filter((x) => x.w > 0);
  if (!scored.length) return { ok: true, trace, callsDelta: 0, sampled: 0, writeBack: false };
  const limit = Math.max(1, Math.min(Number(o.maxEvents) || 5, scored.length));
  const rng = mulberry32(hashSeed(String(o.seed || 'replay') + ':' + dayKey(now)));
  const pool = scored.slice(), picked = [];
  while (picked.length < limit && pool.length) {
    const sum = pool.reduce((s, x) => s + x.w, 0);
    let r = rng() * sum, idx = pool.length - 1;
    for (let k = 0; k < pool.length; k++) { r -= pool[k].w; if (r <= 0) { idx = k; break; } }
    picked.push(pool[idx]); pool.splice(idx, 1);
  }
  for (const x of picked) {
    trace.push({
      type: 'replay', eventId: x.e.id || null, conceptKey: x.e.conceptKey || null,
      weight: Number(x.w.toFixed(4)), day: dayKey(now), at: now,
      // 只建议 confidence/days，不改 concepts 状态、不进 proposal
      suggest: { confidenceDelta: Number((x.w * 0.01).toFixed(4)), day: dayKey(Number(x.e.at) || now) },
      directWrite: false, autoApprove: false,
    });
  }
  if (o.dir) {
    try {
      fs.mkdirSync(o.dir, { recursive: true });
      fs.appendFileSync(path.join(o.dir, 'conceptReplay.jsonl'),
        trace.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
    } catch (_) { /* S5：审计写失败不抛，仅内存 trace */ }
  }
  return { ok: true, trace, callsDelta: 0, sampled: picked.length, writeBack: false };
}

module.exports = { replay, weightMap, dayKey };
