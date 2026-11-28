'use strict';
const whale = require('./biliWhale');
const taste = require('./biliTaste');
const { toMaterial } = require('./biliParse');
function keyOf(c) { return (c && (c.bvid || c.cvId || c.title)) || ''; }
function biasScore(c, b) {
  const t = String((c && c.title) || '');
  const hit = (L) => (L || []).filter((w) => w && t.includes(w)).length;
  const like = hit(b.likes || []), dis = hit(b.dislikes || []);
  const heat = Math.log10(1 + ((c && c.play) || 0)) + Math.log10(1 + ((c && c.danmaku) || 0)) / 2;
  return { pre: like * 2 - dis * 3 + heat * 0.5 + ((((b.mood || {}).arousal) >= 0.55) ? heat : 0), like, dislike: dis };
}
function pickThin(candidates, persona, mental, opts = {}) {
  const b = taste.bias(persona, mental);
  const topK = Math.max(1, Number(opts.topK) || 5);
  const ranked = (candidates || []).map((c) => ({ candidate: c, pre: biasScore(c, b).pre }))
    .sort((x, y) => y.pre - x.pre || keyOf(x.candidate).localeCompare(keyOf(y.candidate)));
  return { bias: b, shortlist: ranked.slice(0, topK).map((x) => x.candidate) };
}
function pickFull(sixMaterialCandidates, persona, mental, opts = {}) {
  const b = taste.bias(persona, mental);
  const ranked = (sixMaterialCandidates || []).map((c) => ({
    candidate: c,
    scored: taste.adjust(whale.score(toMaterial(c, {
      likes: opts.memoryLikes, dislikes: opts.memoryDislikes, seen: opts.memorySeen })), b),
  })).filter((x) => !x.scored.insufficient)
    .sort((x, y) => y.scored.total - x.scored.total || keyOf(x.candidate).localeCompare(keyOf(y.candidate)));
  return { bias: b, ranked, picks: ranked.slice(0, Math.max(1, Number(opts.topN) || 1)) };
}
module.exports = { pickThin, pickFull, biasScore, keyOf };
