'use strict';
/**
 * V1.0 概念链接提案：conceptKey 间 cos 与 cue 共现 → 有向 related-to / is-a 候选。
 * 写 conceptLinks.jsonl 的提案行；只有宿主 approve 后才生效（本模块只产提案）。
 * 零云端、directWrite:false。
 */
const fs = require('fs');
const path = require('path');
const { cos, jaccard, cuesOf } = require('./semantic');

const DEFAULT_THRESHOLD = 0.6;
const textOf = (c) => cuesOf(c).slice(0, 12).join(' ').slice(0, 160);
function edgeKey(from, to) { return String(from) + '->' + String(to); }
function existingEdges(dir) {
  const out = new Set();
  try {
    const f = path.join(dir, 'conceptLinks.jsonl');
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!l) continue;
      let r;
      try { r = JSON.parse(l); } catch (_) { continue; }
      if (r && r.from != null && r.to != null) out.add(edgeKey(r.from, r.to));
    }
  } catch (_) {}
  return out;
}
async function vectorsFor(list, embedder) {
  const texts = list.map(textOf);
  if (embedder && typeof embedder.embed === 'function') {
    try {
      const v = await embedder.embed(texts);
      if (Array.isArray(v) && v.length === list.length) return v;
    } catch (_) {}
  }
  try {
    const { LocalEmbedder } = require('../embed');
    const e = new LocalEmbedder();
    if (e.available()) {
      const v = await e.embed(texts);
      if (Array.isArray(v) && v.length === list.length) return v;
    }
  } catch (_) {}
  return list.map(() => null);   // 向量不可用时退回纯 cue 共现
}

async function proposeLinks(opts) {
  const o = opts || {};
  const list = (Array.isArray(o.concepts) ? o.concepts : [])
    .filter((c) => c && (c.conceptKey || c.id));
  if (list.length < 2) return [];
  const t = Number.isFinite(o.threshold) ? o.threshold : DEFAULT_THRESHOLD;
  const vecs = await vectorsFor(list, o.embedder);
  const seen = o.dir ? existingEdges(o.dir) : new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const A = cuesOf(a), B = cuesOf(b);
      const co = jaccard(A, B);
      const cmax = Math.max(A.length, B.length) || 1;
      const overlap = A.filter((x) => B.includes(x)).length / cmax;
      const c = (vecs[i] && vecs[j]) ? cos(vecs[i], vecs[j]) : 0;
      const aInB = A.length > 0 && B.length > 0 && A.every((x) => B.includes(x));
      const bInA = A.length > 0 && B.length > 0 && B.every((x) => A.includes(x));
      let from = a.conceptKey || a.id, to = b.conceptKey || b.id, type = 'related-to';
      if (aInB && A.length < B.length) type = 'is-a';
      else if (bInA && B.length < A.length) { type = 'is-a'; from = b.conceptKey || b.id; to = a.conceptKey || a.id; }
      if (type !== 'is-a' && c < t && co < t && overlap < t) continue;
      const k = edgeKey(from, to);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        id: 'lnk-' + require('crypto').createHash('sha256').update(k).digest('hex').slice(0, 12),
        from, to, type, cos: Number(c.toFixed(4)),
        cooccurrence: Number(co.toFixed(4)), overlap: Number(overlap.toFixed(4)),
        evidenceIds: Array.from(new Set([].concat(a.evidenceIds || [], b.evidenceIds || []))),
        state: 'proposed', writeVia: 'host-approval', at: Number(o.now) || Date.now(),
        directWrite: false, autoApprove: false,
      });
    }
  }
  if (o.persist === true && o.directWrite === true && o.dir && out.length) {
    try {
      fs.appendFileSync(path.join(o.dir, 'conceptLinks.jsonl'),
        out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
    } catch (_) { /* S5：写失败降级，仅返回提案 */ }
  }
  return out;
}

module.exports = { proposeLinks, DEFAULT_THRESHOLD, cos, jaccard, cuesOf };
