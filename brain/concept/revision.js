'use strict';
/** P4 概念实体化 · 稳定 conceptKey / 版本化 revision / supersededBy 链
 *  契约引用：第 11 条 / P4 / P12-R3 / C-13 / P11-R3 / 5-3。
 *  硬纪律：身份由最终成员集合 + 内容签名决定；审计路径只记 mergedFrom，不进 id。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };

/** 稳定身份：clusterId（成员集合签名）+ 内容签名；group 不参与。 */
function conceptKey(clusterId, contentSig) {
  return sha(JSON.stringify([clusterId, contentSig])).slice(0, 20);
}
/** revision：证据集合签名（可复算），不含路径、不含时间。 */
function revisionOf(evidenceIds, positive, negative, contradiction, counts) {
  return sha(JSON.stringify([
    (evidenceIds || []).slice().sort(), positive, negative, contradiction, counts || {}
  ])).slice(0, 16);
}
/** 找 conceptKey 的当前 revision：最后一条未被 superseded 的行。 */
/**
 * 新-1：concepts.jsonl 的行**不写** supersededBy 字段（supersede 只写
 * conceptRevisions.jsonl 的 {from,to,kind:'supersededBy'}）。
 * 故必须按 id 回查审计账，不能过滤行内字段（原写法恒 true，等于没过滤）。
 */
function current(dir, key, opts) {
  const rows = rd(path.join(dir, 'concepts.jsonl')).filter((x) => x.conceptKey === key);
  // V1.0：兼容旧签名（两参）；opts.includeSuperseded 仅审计时用，默认过滤旧版。
  if (opts && opts.includeSuperseded) return rows.length ? rows[rows.length - 1] : null;
  const live = rows.filter((x) => !isSuperseded(dir, x.id));
  return live.length ? live[live.length - 1] : null;
}
/** 标旧版：append-only 审计行，不改写历史行。 */
function supersede(dir, oldId, newId, reason) {
  const f = path.join(dir, 'conceptRevisions.jsonl');
  fs.appendFileSync(f, JSON.stringify({
    from: oldId, to: newId, reason: reason || 'new-revision', at: Date.now(),
    kind: 'supersededBy'
  }) + '\n', 'utf8');
  return { from: oldId, to: newId };
}
/** P11-R3：review 用；旧 revision 一律拒绝。 */
function isSuperseded(dir, id) {
  return rd(path.join(dir, 'conceptRevisions.jsonl')).some((x) => x.from === id);
}
module.exports = { conceptKey, revisionOf, current, supersede, isSuperseded, sha, rd };
