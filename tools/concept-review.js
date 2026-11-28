'use strict';
/** 宿主审阅面 v3 · 第 9 条：只走 resolvePaths，不再各自列候选
 *  新增：--settle / --answer / --approve-cluster / --adopt-model / --parallel */
const fs=require('fs'),path=require('path');
const {resolveDataDir}=require('./resolvePaths');
const {review,approved,rename}=require('../brain/concept/review');
const {displayName}=require('../brain/concept/naming');
const {settle}=require('../brain/concept/settle');
const ledger=require('../brain/concept/ledger');
const MA=require('../brain/concept/modelAssessment');
const argVal=(n)=>{const i=process.argv.indexOf(n);return i>=0?process.argv[i+1]:null;};
const rd=(f)=>{try{return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));}catch(_){return [];}};
const d=resolveDataDir(argVal('--data-dir'));
if(!d){console.error('DATA-DIR-NOT-FOUND');process.exit(2);}

if(process.argv.includes('--list')){
  const ps=rd(path.join(d,'conceptProposals.jsonl'));
  console.log('PROPOSALS: '+ps.length);
  ps.forEach(p=>console.log('  '+p.id+'  ['+displayName(d,p.id,p.concept)+'] pos=['+p.positive.join(',')+'] conf='+p.confidence+' answers='+(p.answerCount||0)));
  console.log('APPROVED: '+approved(d).length);
  console.log('QUESTIONS: '+rd(path.join(d,'conceptQuestions.jsonl')).length);
  console.log('REAPPRAISALS: '+rd(path.join(d,'conceptReappraisals.jsonl')).length);
  console.log('ASSESSMENTS: '+rd(path.join(d,'modelAssessments.jsonl')).filter(x=>x.state==='proposed').length);
  console.log('LEDGER baseVersion(global): '+ledger.lastVersion(d));
}else if(process.argv.includes('--rename')){
  const i=process.argv.indexOf('--rename');
  console.log(JSON.stringify(rename(d,process.argv[i+1],process.argv[i+2],'host')));
}else if(process.argv.includes('--approve')||process.argv.includes('--reject')){
  const id=argVal('--approve')||argVal('--reject');
  console.log(JSON.stringify(review(d,id,process.argv.includes('--approve')?'approved':'rejected','host')));
}else if(process.argv.includes('--answer')){
  const i=process.argv.indexOf('--answer'), qId=process.argv[i+1], name=process.argv[i+2];
  const q=rd(path.join(d,'conceptQuestions.jsonl')).find(x=>x.id===qId);
  if(!q){console.error('QUESTION-NOT-FOUND');process.exit(2);}
  // I-5：概念名只来自宿主指认；cues 继承由 answerConsumer 用 conceptKey 找当前 revision
  const row=ledger.append(d,'answer',{ qId, conceptKey:q.conceptKey||q.conceptId,
    provenance:q.concept||'', lexicalName:name||'', decision:'approved', reviewedBy:'host' });
  console.log(JSON.stringify({ok:true,baseVersion:row.baseVersion,daySeq:row.daySeq}));
}else if(process.argv.includes('--approve-cluster')){
  const a=argVal('--a'), b=argVal('--b');
  const CL=require('../brain/concept/cluster');
  const rows=CL.rd(path.join(d,'clusters.jsonl'));
  const isFinal=(id)=>rows.some(x=>x.clusterId===id && x.kind!=='mergedInto' && Array.isArray(x.members));
  if(!isFinal(a)||!isFinal(b)){
    console.error('CLUSTER-NOT-FOUND: --a/--b 必须是 clusters.jsonl 中已登记的 event-level clusterId（新-2）');
    process.exit(2);
  }
  const r=ledger.append(d,'cluster',{ type:'merge', a, b,
    decision:'approved', reviewedBy:'host' });
  console.log(JSON.stringify({ok:true,baseVersion:r.baseVersion}));
}else if(process.argv.includes('--adopt-model')){
  console.log(JSON.stringify(MA.adopt(d,argVal('--adopt-model'),'host')));
}else if(process.argv.includes('--parallel')){
  console.log(JSON.stringify(MA.listParallel(d,argVal('--parallel')),null,2));
}else if(process.argv.includes('--settle')){
  const r=settle(d,{});
  console.log(JSON.stringify({consumed:r.consumed,proposals:r.proposals.length,
    computedFrom:r.computedFrom,noOrphan:r.noOrphan},null,2));
}else console.log('用法: --list | --approve <id> | --reject <id> | --rename <id> <新名> | '+
  '--answer <qId> <名称> | --approve-cluster --a <id> --b <id> | --adopt-model <id> | '+
  '--parallel <proposalId> | --settle');
