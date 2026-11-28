'use strict';
/** 宿主审阅面 v3 · displayName 落行 / 拒 superseded
 *  契约引用：补丁 diff 1/5 / P11-R3 / 5-6 / D1-c / P16 / P2-R3。
 *  审阅权归宿主；包内不自动 approve；旧 revision 一律拒绝。 */
const fs = require('fs'), path = require('path');
const { rename, displayName } = require('./naming');
const { isSuperseded, supersede } = require('./revision');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch (_) { return []; } };

function review(dir, id, decision, reviewer) {
  if (!['approved','rejected'].includes(decision)) throw new Error('decision 非法');
  const p = rd(path.join(dir,'conceptProposals.jsonl')).find((x)=>x.id===id);
  if (!p) return { ok:false, reason:'提案不存在' };
  // P11-R3 / 5-6：answerCount 进 sig 后 id 高频变动，旧 revision 不许 approve
  if (isSuperseded(dir, id)) return { ok:false, reason:'superseded', superseded:true };
  const cf = path.join(dir,'concepts.jsonl');
  if (rd(cf).some((x)=>x.id===id)) return { ok:false, reason:'已审阅过' };
  const row = { id, concept:p.concept,
    displayName: displayName(dir, id, p.concept),   // ★ 补丁 diff 1/5
    schemaVersion:p.schemaVersion, conceptKey:p.conceptKey || null,
    clusterId:p.clusterId || null,
    positive:p.positive, negative:p.negative, confidence:p.confidence,
    evidenceIds:p.evidenceIds, enabledAt:p.enabledAt, namedBy:p.namedBy,
    answerCount:p.answerCount || 0, contradictionCount:p.contradictionCount || 0,
    state:decision, reviewedBy:reviewer||'host', at:Date.now() };
  fs.appendFileSync(cf, JSON.stringify(row)+'\n','utf8');
  // V1.0 supersede 接线：审核通过后，同 conceptKey 的旧 approved id 全部标 supersededBy。
  // 只写 conceptRevisions.jsonl 审计行，不改写历史 concepts 行；写失败按 S5 降级不回滚。
  if (decision === 'approved' && row.conceptKey) {
    try {
      const oldLive = rd(cf).filter((x) => x.id !== id && x.conceptKey === row.conceptKey &&
        x.state === 'approved' && !isSuperseded(dir, x.id));
      for (const old of oldLive) supersede(dir, old.id, id, 'new-revision-approved');
    } catch (_) { /* S5：审计写失败不崩主审阅 */ }
  }
  return { ok:true, row };
}
function approved(dir, opts) {
  const rows = rd(path.join(dir,'concepts.jsonl')).filter((x)=>x.state==='approved');
  // V1.0：默认过滤已 superseded 的旧版；opts.includeSuperseded 供审计兼容。
  if (opts && opts.includeSuperseded) return rows;
  return rows.filter((x) => !isSuperseded(dir, x.id));
}
module.exports = { review, approved, rename };
