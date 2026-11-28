'use strict';
/**
 * V1.0 概念语义层：本地 L2 向量（embed.js / ONNX）接入 induce 粗桶，
 * cos 矩阵补强 Jaccard。零云端、绝不自动 approve、directWrite:false。
 * 主进程防御式调用：proposeSemanticMerges({dir,rows,embedder,threshold}) -> proposals[]
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_THRESHOLD = 0.82;
const MAX_TEXT = 160;

function cos(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0, y = Number(b[i]) || 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
function jaccard(a, b) {
  const A = new Set((a || []).map(String)), B = new Set((b || []).map(String));
  if (!A.size && !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
function cuesOf(row) {
  const src = Array.isArray(row.cues) ? row.cues
    : (Array.isArray(row.positive) ? row.positive
    : (Array.isArray(row.negative) ? row.negative : []));
  return src.filter((c) => c !== null && c !== undefined && typeof c !== 'object').map(String);
}
function textOf(row) {
  return cuesOf(row).slice(0, 12).join(' ').slice(0, MAX_TEXT);
}
function fallbackEmbedder() {
  try {
    const { LocalEmbedder } = require('../embed');
    const e = new LocalEmbedder();
    return (e && typeof e.embed === 'function' && e.available()) ? e : null;
  } catch (_) { return null; }
}
function existingPairs(dir) {
  const out = new Set();
  try {
    const f = path.join(dir, 'conceptProposals.jsonl');
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!l) continue;
      let r;
      try { r = JSON.parse(l); } catch (_) { continue; }
      if (r && r.type === 'semantic-merge' && r.a && r.b) out.add([r.a, r.b].sort().join('|'));
    }
  } catch (_) {}
  return out;
}

async function proposeSemanticMerges(opts) {
  const o = opts || {};
  const rows = Array.isArray(o.rows) ? o.rows.filter((r) => r && (r.conceptKey || r.id)) : [];
  if (rows.length < 2) return [];
  const emb = o.embedder || fallbackEmbedder();
  if (!emb || typeof emb.embed !== 'function') return [];   // 降级：无本地模型 → []
  let vecs;
  try { vecs = await emb.embed(rows.map(textOf)); }
  catch (_) { return []; }
  if (!Array.isArray(vecs) || vecs.length !== rows.length) return [];
  const t = Number.isFinite(o.threshold) ? o.threshold : DEFAULT_THRESHOLD;
  const seen = o.dir ? existingPairs(o.dir) : new Set();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      const c = cos(vecs[i], vecs[j]);
      const jac = jaccard(cuesOf(a), cuesOf(b));
      if (c < t && jac < t) continue;
      const ak = a.conceptKey || a.id, bk = b.conceptKey || b.id;
      const pair = [ak, bk].sort().join('|');
      if (seen.has(pair)) continue;
      seen.add(pair);
      out.push({
        type: 'semantic-merge', a: ak, b: bk,
        cos: Number(c.toFixed(4)), jaccard: Number(jac.toFixed(4)),
        evidenceIds: Array.from(new Set([].concat(a.evidenceIds || [], b.evidenceIds || []))),
        group: a.group || b.group || 'semantic',
        concept: String(a.concept || ak).slice(0, 64), conceptKey: ak,
        schemaVersion: 3, positive: cuesOf(a).slice(0, 12), negative: cuesOf(b).slice(0, 12),
        confidence: Number(c.toFixed(4)),
        namedBy: 'system', state: 'proposed',
        enabledAt: Number(o.enabledAt) || 0, at: Number(o.now) || Date.now(),
        directWrite: false, autoApprove: false,
      });
    }
  }
  // 默认只返回；显式 persist + directWrite 双开关才落盘，且绝不 approve。
  if (o.persist === true && o.directWrite === true && o.dir && out.length) {
    try {
      fs.appendFileSync(path.join(o.dir, 'conceptProposals.jsonl'),
        out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
    } catch (_) { /* S5：写失败降级，仅返回提案 */ }
  }
  return out;
}

module.exports = { proposeSemanticMerges, DEFAULT_THRESHOLD, cos, jaccard, cuesOf };
