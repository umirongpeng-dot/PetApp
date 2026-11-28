'use strict';
/** P17-R2 三 consumer · 签名统一 consumerName(ledgerRow, ctx) -> void
 *  契约引用：P17-R2 / P11-R2 / P11-R3 / P15-R3 / P12-R3 / 5-1 / 5-2 / I-5 / C-9。
 *  硬纪律：只 append 自己的账 / 标准事件，**不产 proposal**；
 *  proposal 唯一出口是 settle.js 末尾的单次 induce。
 *  裁决权归宿主（append 裁决账），包内不自动 approve，但按显式契约消费已 approve 行。 */
const fs = require('fs'), path = require('path');
const { revisionOf } = require('./revision');
const { executeMerge, executeSplit } = require('./cluster');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };
function appendEvent(dir, e) {
  // S5：写失败返回 false（调用方不标 cursor，下次可重试），不抛、不崩日结。
  const f = path.join(dir, 'events', 'concept-derived.jsonl');
  try { fs.appendFileSync(f, JSON.stringify(Object.assign({ at: Date.now() }, e))+'\n','utf8'); return true; }
  catch (_) { return false; }
}
/** I-5：用 conceptKey（稳定身份）找当前 revision，不用 q.conceptId（旧 id）。 */
function answerConsumer(row, ctx) {
  if (!row || row.decision !== 'approved') return;
  const cur = ctx.currentRevision ? ctx.currentRevision(row.conceptKey) : null;
  const positive = cur ? cur.positive : (row.inheritedPositive || []);
  // 故障注入修复：孤儿 conceptKey（找不到当前 revision 且无继承证据）不得写空 cues 事件，
  // 否则会虚增 answerCount、稀释正例交集。视为「已处理的无效裁决」，返回 true 不重试。
  if (!positive || !positive.length) return true;
  return appendEvent(ctx.dir, {
    id: 'ans-' + row.baseVersion, group: row.provenance || row.conceptKey,
    op: 'name', evidenceKind: 'answer-confirm', derivedFrom: row.qId,
    conceptKey: row.conceptKey, hintName: row.lexicalName || '',
    cues: positive.slice(),                         // P11-R2：继承被问 proposal 的 positive
    confirmWeight: 1,                               // C-10：不计入 nameCount，独立通道
    baseVersion: row.baseVersion
  });
  // cues 继承不改交集；weight 进 C-10 影响矩阵（由 induce 的 evidenceStats 读）
}
function clusterConsumer(row, ctx) {
  if (!row || row.decision !== 'approved') return;
  if (row.type === 'merge') {
    const newId = executeMerge(ctx.dir, row.a, row.b);
    if (!newId) return true;                         // 新-2：未登记的簇拒绝，不写事件
    return appendEvent(ctx.dir, { id:'clu-'+row.baseVersion, op:'cluster-merge',
      clusterId:newId, mergedFrom:[row.a,row.b], baseVersion:row.baseVersion });
  } else if (row.type === 'split') {
    const ids = executeSplit(ctx.dir, row.a, row.groups);
    return appendEvent(ctx.dir, { id:'cls-'+row.baseVersion, op:'cluster-split',
      splitFrom:row.a, into:ids, baseVersion:row.baseVersion });
  }
}
/** 5-1：concept / nameKind / negative / confidence 候选全允许；
 *  5-2：confidence 只写 acknowledged 审计痕，不重算数值、不进审阅输入。 */
function adoptConsumer(row, ctx) {
  if (!row || row.decision !== 'approved') return true;
  const t = row.candidateType;
  if (t === 'confidence') {
    return appendEvent(ctx.dir, { id:'cf-'+row.baseVersion, op:'candidate-acknowledged',
      candidateType:'confidence', traceOnly:true, baseVersion:row.baseVersion,
      note:'5-2：模型自评只进 modelTrace，不改变规则版置信度' });
  }
  if (t === 'negative') {
    // V1.0：payload 若为字符串，(row.payload||[]).slice() 仍是字符串；统一数组化。
    const payload = row.payload;
    const cues = Array.isArray(payload) ? payload.slice()
      : (typeof payload === 'string' ? [payload] : []);
    return appendEvent(ctx.dir, { id:'neg-'+row.baseVersion, op:'counter',
      derivedFrom:row.assessmentId, cues, baseVersion:row.baseVersion });
  }
  if (t === 'concept' || t === 'nameKind') {
    return appendEvent(ctx.dir, { id:'nm-'+row.baseVersion, op:'name',
      derivedFrom:row.assessmentId, hintName:String(row.payload||''),
      cues:(row.inheritedPositive||[]).slice(), baseVersion:row.baseVersion });
  }
  return true;   // 未知候选类型：标记已处理，不重试
}
/** 自检用：确认三个 consumer 都不产 proposal。 */
function assertNoProposal(dir, before) {
  const f = path.join(dir,'conceptProposals.jsonl');
  const after = fs.existsSync(f) ? fs.readFileSync(f,'utf8') : '';
  return after === before;
}
module.exports = { answerConsumer, clusterConsumer, adoptConsumer,
  appendEvent, assertNoProposal, rd };
