'use strict';
/** P15b 并列评估 · 规则版与模型版并列候选、宿主裁决入账
 *  契约引用：P15-R3 / 5-1 / 5-2 / 4-4 / F14 / P17-R2。
 *  边界：不做 C-12 统一 Candidate 管线（归 10.x）；本模块只管 modelAssessments 一本账。
 *  模型 confidence 不进渲染/排序/eligible，只以 traceId 引用（10.1 定稿）。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ledger = require('./ledger');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };
// 5-1：四类全允许。故障注入修复：provider 的 `negativeCandidate` 归一化为审阅面
// 的 `negative` 候选类型，否则第 5 轮拍板的「模型提反例」在 listParallel 消失。
const ALLOWED = ['concept','nameKind','negative','negativeCandidate','confidence'];

/** 从 modelTrace 的一行产出并列候选（规则版不改写）。 */
function emitAssessment(dir, traceRow, opts) {
  const o = opts || {};
  if (!traceRow || !traceRow.traceId) return null;
  const out = traceRow.modelOutput || {};
  const inheritedEvidenceIds = (o.inheritedEvidenceIds || []).slice();  // 4-4：包内继承，非模型返回
  const rows = [];
  for (const t of ALLOWED) {
    if (!(t in out)) continue;
    const kind = (t === 'negativeCandidate') ? 'negative' : t;   // 归一化给 adoptConsumer
    rows.push(ledger.append(dir, 'adopt', {
      assessmentId: 'ma-' + crypto.createHash('sha256')
        .update(traceRow.traceId+'|'+t).digest('hex').slice(0,12),
      candidateType: kind,
      payload: t === 'confidence' ? null : out[t],   // 5-2：confidence 值不落裁决账
      traceOnly: t === 'confidence',
      traceId: traceRow.traceId, provider: traceRow.provider,
      basedOn: traceRow.basedOn, inheritedEvidenceIds,
      inheritedPositive: (o.inheritedPositive || []).slice(),
      state: 'proposed', decision: null
    }));
  }
  return rows;
}
/** 宿主 --adopt-model：只 append 裁决账，不直接改 proposal。 */
function adopt(dir, assessmentId, by) {
  const f = path.join(dir,'modelAssessments.jsonl');
  const rows = rd(f);
  // 故障注入修复：裁决是 append-only 的第二行；原 .find 取到的是第一条未裁决行，
  // 导致宿主误点两次会重复 append 裁决账、consumer 重复写事件。
  if (rows.some((x)=>x.assessmentId === assessmentId && x.decision)) return { ok:false, reason:'已裁决' };
  const row = rows.find((x)=>x.assessmentId === assessmentId && !x.decision);
  if (!row) return { ok:false, reason:'不存在' };
  fs.appendFileSync(f, JSON.stringify(Object.assign({}, row, {
    decision:'approved', reviewedBy: by || 'host', at: Date.now(), kind:'decision'
  }))+'\n','utf8');
  return { ok:true, assessmentId };
}
/** 审阅面：并列的是候选条目，不是 confidence 数值（F14 / 5-2）。 */
function listParallel(dir, proposalId) {
  const rules = rd(path.join(dir,'conceptProposals.jsonl')).filter((p)=>p.id === proposalId);
  const model = rd(path.join(dir,'modelAssessments.jsonl'))
    .filter((x)=>x.basedOn === proposalId && x.state === 'proposed')
    .map((x)=>({ assessmentId:x.assessmentId, candidateType:x.candidateType,
      payload:x.traceOnly ? null : x.payload, traceId:x.traceId,
      inheritedEvidenceCount:x.inheritedEvidenceIds.length, traceOnly:!!x.traceOnly }));
  const hasConfidenceValue = model.some((x)=>typeof x.payload === 'number');
  return { rules, model, comparableNumbers:false, hasConfidenceValue };
}
module.exports = { ALLOWED, emitAssessment, adopt, listParallel, rd };
