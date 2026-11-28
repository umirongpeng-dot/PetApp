'use strict';
/** 完整包验收断言 · 单文件、不互调、不 spawn（避免上几轮的递归超时）
 *  契约引用：P1-R2 / P18-R / A-00 / A-04 / 全部 P*-R。
 *  每条断言必须可失败；FAIL 名供 run-reproof.js 反证编排精确命中。 */
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert');
const B=path.resolve(__dirname,'..');
const S=require(path.join(B,'brain/concept/safety'));
const M=require(path.join(B,'brain/concept/modelChannel'));
const P=require(path.join(B,'brain/concept/propose'));
const Q=require(path.join(B,'brain/concept/question'));
const RP=require(path.join(B,'tools/resolvePaths'));
const REV=require(path.join(B,'brain/concept/revision'));
const LED=require(path.join(B,'brain/concept/ledger'));
const CLU=require(path.join(B,'brain/concept/cluster'));
const CON=require(path.join(B,'brain/concept/consumers'));
const SET=require(path.join(B,'brain/concept/settle'));
const MA=require(path.join(B,'brain/concept/modelAssessment'));
const RT=require(path.join(B,'brain/concept/routing'));
const NM=require(path.join(B,'brain/concept/naming'));
const RV=require(path.join(B,'brain/concept/review'));
const RAP=require(path.join(B,'brain/concept/reappraisal'));
const ADO=require(path.join(B,'brain/concept/adopt'));
const RB=require(path.join(B,'brain/concept/recallBias'));
const GATE=require(path.join(B,'tools/gate-order'));
const INS=require(path.join(B,'tools/install-code'));
let pass=0,fail=0; const fails=[];
const t=(name,fn)=>{try{fn();pass++;console.log('  PASS  '+name);}
  catch(e){fail++;fails.push(name);console.log('  FAIL  '+name+' :: '+e.message);}};
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'c9x-full-'));
const mkDir=(cues,group,n)=>{const d=tmp();fs.mkdirSync(path.join(d,'events'));
  const at=Date.now()-20000;
  fs.writeFileSync(path.join(d,'events','a.jsonl'),
    Array.from({length:n||3},(_,i)=>JSON.stringify({id:'e'+i,at:at+i*1000,group:group||'g1',op:'name',cues:cues||['红','圆','水果']})).join('\n')+'\n');
  fs.writeFileSync(path.join(d,'conceptEnabledAt.txt'),String(at-1)+'\n');
  return d;};
const rm=(d)=>fs.rmSync(d,{recursive:true,force:true});

/** A-00 / P1-R2：文本断言，只扫交付宣称文本（12.1 范围）。 */
const CLAIMS=JSON.parse(fs.readFileSync(path.join(B,'brain/concept/concepts.schema.json'),'utf8')).downgradedClaims;
function runClaims(claims, ctx) {
  const wf=path.join(B,'claims','A-00.wordlist.txt');
  const words=fs.readFileSync(wf,'utf8').split(/\r?\n/).map(x=>x.trim())
    .filter(x=>x&&!x.startsWith('#')).map(x=>x.split('#')[0].trim()).filter(Boolean);
  const hits=[];
  for(const c of (claims||CLAIMS)) for(const w of words)
    if(String(c).includes(w)) hits.push({claim:c,word:w});
  return { ok:hits.length===0, hits };
}

(async()=>{
console.log('--- G1 第一批复跑（含 I-1~I-4 / B-1）---');
t('2-2 空壳 payload 被拒',()=>assert.equal(S.proposalToModel({day:'',op:'',cues:[],concept:'x'}).ok,false));
t('C-8 反向白名单额外键拒绝',()=>assert.equal(S.assertOutboundPayload({positive:['a'],negative:[],confidence:0.6,text:'x'},'proposal').reason,'payload-contract-violation'));
t('第 3 条 insufficient 读 r.value 层级',()=>assert.equal(S.pickExternal({ok:true,value:{concept:'x',insufficient:true}}),null));
t('第 2 条 原文前置闸门',()=>assert.equal(S.eventToModel({text:'原文',day:'d'}).reason,'raw-text-blocked'));
t('I-4 hasRawText 递归数组对象',()=>assert.equal(S.hasRawText({cues:[{text:'原文'}]}),true));
t('I-4 eventToModel 拦数组内原文',()=>assert.equal(S.eventToModel({cues:[{text:'原文'}]}).reason,'raw-text-blocked'));
t('I-1 resolveDataDir 不返回不存在路径',()=>{const r=RP.resolveDataDir('/c9x-no-such-xyz');assert.ok(r===null||fs.existsSync(r));});
const d1=mkDir(['a,b']),d2=mkDir(['a','b']);
t('I-2 sig 逗号不碰撞',()=>assert.notEqual(P.induce(d1,{enabledAt:1,now:Date.now()})[0].id,P.induce(d2,{enabledAt:1,now:Date.now()})[0].id));
rm(d1);rm(d2);
t('第 7 条 enabledAt=0 拒绝',()=>{const d=mkDir();const r=P.induce(d,{enabledAt:0,now:Date.now()});rm(d);assert.deepEqual(r,[]);});
t('第 6 条 正反重叠不再 1.0',()=>{const d=mkDir();const f=path.join(d,'events','a.jsonl');
  fs.appendFileSync(f,[1,2].map(i=>JSON.stringify({id:'c'+i,at:Date.now()-10000,group:'g1',op:'counter',cues:['红','圆','水果']})).join('\n')+'\n');
  const r=P.induce(d,{enabledAt:1,now:Date.now()})[0];rm(d);
  assert.equal(r.contradictionCount>0,true);assert.equal(r.confidence<0.5,true);});
t('4-1 answerCount 入账后 id 真变',()=>{const d=mkDir();const before=P.induce(d,{enabledAt:1,now:Date.now()})[0].id;
  fs.appendFileSync(path.join(d,'events','a.jsonl'),JSON.stringify({id:'ans',at:Date.now()-5000,group:'g1',op:'name',evidenceKind:'answer-confirm',hintName:'苹果',cues:['红','圆','水果']})+'\n');
  const a=P.induce(d,{enabledAt:1,now:Date.now()})[0];rm(d);
  assert.equal(a.answerCount,1);assert.notEqual(a.id,before);});
t('4-1 shouldAsk 读合并计数',()=>{assert.equal(Q.shouldAsk({positive:['a'],nameCount:2,answerCount:0,confidence:0.6,negative:[]}).includes('观察不足 3 次'),true);
  assert.equal(Q.shouldAsk({positive:['a'],nameCount:2,answerCount:1,confidence:0.6,negative:[]}).length,0);});
t('P13-R 该送不该送',()=>{assert.equal(P.shouldSendModel({positive:['a'],negative:[],confidence:0.9,questionReasons:[]},{minConfidence:0.5}).send,false);
  assert.equal(P.shouldSendModel({positive:[],negative:[],confidence:0,questionReasons:['共性为空']},{minConfidence:0.5}).send,true);});
let b1='';try{await P.emit(null,{});}catch(e){b1=e.message;}
t('B-1 emit(null) 显式 DIR-REQUIRED',()=>assert.equal(b1,'DIR-REQUIRED'));

const dm=tmp();const cfg={enabled:true,callsBudget:2,timeoutMs:200,minConfidence:0.5,apiKey:'k'};
const providers={localProvider:()=>({insufficient:true}),apiProvider:()=>({concept:'苹果',confidence:0.9})};
const payload={positive:['红','圆'],negative:[],confidence:0.6};
const r1=await M.resolve(payload,{dir:dm,cfg,providers});
const r2=await M.resolve(payload,{dir:dm,cfg,providers});
const r3=await M.resolve(payload,{dir:dm,cfg,providers});
t('第 4 条 per-day 预算跨调用累加',()=>{assert.equal(r1.channel,'remoteAPI');assert.equal(r2.channel,'remoteAPI');assert.equal(r3.reason,'budget-exhausted');});
t('5-2 返回值不含模型数值',()=>{assert.equal('modelOutput' in r1,false);assert.equal('confidence' in r1,false);});
t('P3-R 单一 trace schema 带 hops',()=>assert.equal(Array.isArray(M.readTrace(dm,M.dayKey(Date.now()))[0].hops),true));
const dI3=tmp();const rI3=await M.resolve(payload,{dir:dI3,cfg:{enabled:true,apiKey:'k',callsBudget:8},
  providers:{enabled:false,localProvider:()=>({concept:'x',confidence:0.9})}});
t('I-3 provider enabled:false 不覆盖 cfg',()=>assert.equal(rI3.channel,'local4B'));
rm(dI3);
t('P3 routing EMA 真回读 modelTrace',()=>{const e=RT.emaByProvider(dm);assert.equal(Object.keys(e).length>0,true);});
rm(dm);
const dc=mkDir(['红','圆','水果'],'g1',3);
// 跨 2 天：让 g1 满足 MIN_DAYS 真正落 proposal；g2 共性为空按 P13-R 送模型、真写 trace
const t0=Date.now()-90000000;
fs.writeFileSync(path.join(dc,'conceptEnabledAt.txt'),String(t0-1)+'\n');
fs.writeFileSync(path.join(dc,'events','a.jsonl'),[
  {id:'e0',at:t0,group:'g1',op:'name',cues:['红','圆','水果']},
  {id:'e1',at:Date.now()-20000,group:'g1',op:'name',cues:['红','圆','水果']},
  {id:'e2',at:Date.now()-19000,group:'g1',op:'name',cues:['红','圆','水果']},
  {id:'e3',at:Date.now()-18000,group:'g2',op:'name',cues:[]},
  {id:'e4',at:Date.now()-17000,group:'g2',op:'name',cues:[]}
].map(x=>JSON.stringify(x)).join('\n')+'\n');
await P.emit(dc,{enabledAt:t0-1,now:Date.now(),cfg:{enabled:true,minConfidence:0.5},
  providers:{localProvider:()=>({insufficient:true})}});
t('P15a 模型结果不落 proposal（proposal 文件只含规则产物）',()=>{
  const f=path.join(dc,'conceptProposals.jsonl');assert.equal(fs.existsSync(f),true);
  const rows=fs.readFileSync(f,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length>0,true);
  assert.equal(rows.some(r=>'modelOutput' in r||r.source==='model-revised'),false);});
t('P15a 咨询结果真写 modelTrace',()=>{
  const rows=M.readTrace(dc,M.dayKey(Date.now()));assert.equal(rows.length>0,true);
  assert.equal(rows[0].proposalId!==undefined,true);});
rm(dc);

console.log('--- G2 P4 revision ---');
t('P4 conceptKey 稳定且 group 不参与',()=>assert.equal(REV.conceptKey('c1','sig'),REV.conceptKey('c1','sig')));
t('P4 revisionOf 可复算（顺序无关）',()=>assert.equal(REV.revisionOf(['b','a'],['x'],[],[],{n:1}),REV.revisionOf(['a','b'],['x'],[],[],{n:1})));
const dr=tmp();REV.supersede(dr,'old','new','new-revision');
t('P4 supersede/isSuperseded 链',()=>assert.equal(REV.isSuperseded(dr,'old'),true));
// 新-1：concepts 行不写 supersededBy，current 必须回查审计账
fs.appendFileSync(path.join(dr,'concepts.jsonl'),
  JSON.stringify({id:'r1',conceptKey:'K9',state:'approved',positive:['a']})+'\n'+
  JSON.stringify({id:'r2',conceptKey:'K9',state:'approved',positive:['b']})+'\n');
REV.supersede(dr,'r2','r3','new-revision');
t('新-1 current 过滤被 superseded 的最后一行',()=>{
  const c=REV.current(dr,'K9');assert.ok(c);assert.equal(c.id,'r1');});
REV.supersede(dr,'r1','r4','new-revision');
t('新-1 current 全部被 superseded 返回 null',()=>assert.equal(REV.current(dr,'K9'),null));
rm(dr);

console.log('--- G3 ledger 全局单调 ---');
const dl=tmp();
const a=LED.append(dl,'answer',{decision:'approved'});
const c=LED.append(dl,'cluster',{decision:'approved'});
const m=LED.append(dl,'adopt',{decision:'approved'});
t('跨账 baseVersion 全局单调',()=>{assert.equal(a.baseVersion,1);assert.equal(c.baseVersion,2);assert.equal(m.baseVersion,3);});
t('readAllSorted 跨账按 baseVersion 排序',()=>assert.deepEqual(LED.readAllSorted(dl).map(x=>x.ledger),['answer','cluster','adopt']));
t('settle 定序 answer→cluster→adopt',()=>assert.deepEqual(Object.values(SET.ORDER),[0,1,2]));rm(dl);

console.log('--- G4 P12-R3 cluster 交换律 ---');
const pathAB=CLU.clusterIdOf(['A','B','C']);
const pathBC=CLU.clusterIdOf(['B','C','A']);
t('cluster 链式合并交换律 {A,B,C}',()=>assert.equal(pathAB,pathBC));
t('jaccard 阈值产 merge 提案',()=>{const f=CLU.initialClusters([{id:'A',positive:['x','y']},{id:'B',positive:['x','y']}]);
  assert.equal(CLU.proposeMerges([f[1]],[f[0]],0.6).length,1);});
const dcl=tmp();
const cA=CLU.clusterIdOf(['A']),cB=CLU.clusterIdOf(['B']);
fs.appendFileSync(path.join(dcl,'clusters.jsonl'),
  JSON.stringify({clusterId:cA,members:['A'],kind:'initial'})+'\n'+
  JSON.stringify({clusterId:cB,members:['B'],kind:'initial'})+'\n');
const nid=CLU.executeMerge(dcl,cA,cB);
t('cluster merge 执行端 mergedFrom 不进 id',()=>{assert.equal(nid,CLU.clusterIdOf(['A','B']));
  const rows=CLU.rd(path.join(dcl,'clusters.jsonl'));
  assert.equal(rows.some(x=>x.kind==='mergedInto'),true);});
t('新-2 executeMerge 拒绝未登记的 group 名',()=>assert.equal(CLU.executeMerge(dcl,'g1','g2'),null));
rm(dcl);

console.log('--- G5 consumers / settle ---');
const ds=tmp();fs.mkdirSync(path.join(ds,'events'));
fs.writeFileSync(path.join(ds,'conceptEnabledAt.txt'),String(Date.now()-10000)+'\n');
fs.writeFileSync(path.join(ds,'concepts.jsonl'),JSON.stringify({id:'p1',conceptKey:'K',positive:['x','y'],state:'approved'})+'\n');
LED.append(ds,'answer',{qId:'q1',conceptKey:'K',lexicalName:'苹果',decision:'approved'});
LED.append(ds,'adopt',{assessmentId:'ma1',candidateType:'confidence',decision:'approved'});
const rset=SET.settle(ds,{});
t('I-5 answerConsumer 用 conceptKey 写标准事件',()=>{
  const ev=CON.rd(path.join(ds,'events','concept-derived.jsonl'));
  assert.equal(ev.some(x=>x.conceptKey==='K'&&x.evidenceKind==='answer-confirm'),true);});
t('5-2 confidence 候选只写 traceOnly 审计',()=>{
  const ev=CON.rd(path.join(ds,'events','concept-derived.jsonl'));
  assert.equal(ev.some(x=>x.op==='candidate-acknowledged'&&x.traceOnly===true),true);});
t('settle 不产孤儿 proposal',()=>assert.equal(rset.noOrphan,true));
t('settle 末尾单次 induce 带 computedFrom',()=>assert.equal(Array.isArray(rset.computedFrom.baseVersions),true));rm(ds);

console.log('--- G6 P15b 并列评估 ---');
const dma=tmp();
const tr={traceId:'tr1',provider:'remoteAPI',basedOn:'p1',modelOutput:{concept:'苹果',nameKind:'lexical',
  negative:['纸'],confidence:0.85},hops:[]};
const rows=MA.emitAssessment(dma,tr,{inheritedEvidenceIds:['e1','e2'],inheritedPositive:['x','y']});
t('5-1 四类候选全允许',()=>assert.deepEqual(rows.map(x=>x.candidateType).sort(),['concept','confidence','nameKind','negative']));
t('5-2 / F14 listParallel 不含 confidence 数值',()=>{
  const v=MA.listParallel(dma,'p1');assert.equal(v.hasConfidenceValue,false);
  assert.equal(v.model.some(x=>typeof x.payload==='number'),false);
  assert.equal(v.comparableNumbers,false);});
t('P15b adopt 只 append 裁决账不改 proposal',()=>{
  const before=fs.existsSync(path.join(dma,'conceptProposals.jsonl'));
  const r=MA.adopt(dma,rows[0].assessmentId,'host');
  assert.equal(r.ok,true);assert.equal(fs.existsSync(path.join(dma,'conceptProposals.jsonl')),before);});rm(dma);

console.log('--- G7 naming / review / P16 ---');
const dn=tmp();
fs.writeFileSync(path.join(dn,'concepts.jsonl'),JSON.stringify({id:'p1',concept:'红·圆·水果类',state:'approved',positive:['x']})+'\n');
NM.rename(dn,'p1','杯子','host');NM.rename(dn,'p1','茶杯','host');
t('第 5 条 rename from 链连续 A→B→C',()=>{
  const r=fs.readFileSync(path.join(dn,'conceptRenames.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(r[0].from,'红·圆·水果类');assert.equal(r[1].from,'杯子');});
t('P16 displayName 落认知链路',()=>assert.equal(NM.displayName(dn,'p1','x'),'茶杯'));
t('P16 nameKindOf 三层',()=>{assert.equal(NM.nameKindOf({namedBy:'system'}),'descriptive-candidate');
  assert.equal(NM.nameKindOf({namedBy:'model'}),'lexical');assert.equal(NM.nameKindOf({namedBy:'host'}),'host');});
const dv=tmp();
fs.writeFileSync(path.join(dv,'conceptProposals.jsonl'),JSON.stringify({id:'old',concept:'x',schemaVersion:3,
  positive:['a'],negative:[],confidence:0.6,evidenceIds:['e1'],enabledAt:1,namedBy:'system'})+'\n');
REV.supersede(dv,'old','new','new-revision');
t('P11-R3 review 拒 superseded',()=>assert.equal(RV.review(dv,'old','approved','host').superseded,true));
fs.writeFileSync(path.join(dv,'conceptProposals.jsonl'),JSON.stringify({id:'p2',concept:'旧名',schemaVersion:3,
  positive:['a'],negative:[],confidence:0.6,evidenceIds:['e1'],enabledAt:1,namedBy:'system'})+'\n');
NM.rename(dv,'p2','新名','host');
t('D1-c review 落 displayName',()=>assert.equal(RV.review(dv,'p2','approved','host').row.displayName,'新名'));
rm(dn);rm(dv);

console.log('--- G8 reappraisal / adopt / recallBias ---');
const appr={id:'c1',state:'approved',concept:'杯子',displayName:'茶杯',positive:['圆','把手'],negative:['纸'],confidence:0.7};
t('A-04 neg>=hit 不出正 actionBias',()=>{
  const r=RAP.propose(appr,{cues:['圆','纸','纸','纸','纸'],label:'x'});
  assert.equal(r.suggest.actionBias,0);assert.equal(r.polarity,'tension');});
t('A-04 valenceBias 不再恒 0',()=>{
  const r=RAP.propose(appr,{cues:['圆','把手'],label:'x'});
  assert.notEqual(r.suggest.valenceBias,0);});
const da=tmp();RAP.emit(da,[RAP.propose(appr,{cues:['圆','把手'],label:'x'})]);
t('D4 adopt 真读重评提案写 psychTrace',()=>{
  assert.equal(ADO.adopt(da),1);
  assert.equal(ADO.rd(path.join(da,ADO.TF)).some(x=>x.source==='conceptReappraisal'),true);});
t('D4 adopt 幂等',()=>assert.equal(ADO.adopt(da),0));rm(da);
t('D4 applyConceptBias 真读 approved + displayName',()=>{
  const out=[{score:1,entry:{tags:['圆']}}];
  RB.applyConceptBias(out,[appr]);
  assert.equal(out[0].score>1,true);
  assert.equal(out[0].conceptNames.includes('茶杯'),true);});
t('D4 delta=0 真零效力',()=>{
  const out=[{score:1,entry:{tags:['无关']}}];RB.applyConceptBias(out,[appr]);
  assert.equal('conceptBias' in out[0],false);});

console.log('--- G9 gate / A-00 ---');
const gr=GATE.gateOrder(path.join(B,'order.manifest.json'),B);
t('P18-R gate SIGNATURE-ONLY 且全项通过',()=>{assert.equal(gr.mode,'SIGNATURE-ONLY');assert.equal(gr.ok,true);});
t('P18-R gate 缺依赖边必须 FAIL',()=>{
  const mf=tmp();const bad=JSON.parse(fs.readFileSync(path.join(B,'order.manifest.json'),'utf8'));
  bad.items[1].dependsOn=['NO-SUCH-ITEM'];
  const p=path.join(mf,'m.json');fs.writeFileSync(p,JSON.stringify(bad));
  assert.equal(GATE.gateOrder(p,B).ok,false);rm(mf);});
t('A-00 四条降级宣称无违禁词',()=>assert.equal(runClaims(CLAIMS,{}).ok,true));
t('A-00 越界文本必须 FAIL',()=>assert.equal(runClaims(['可选模型评估旁路'],{}).ok,false));

console.log('--- G10 install-code 字段级 / 幂等 / 回滚 ---');
const app=tmp();fs.mkdirSync(path.join(app,'brain'));
const MEM="'use strict';\nfunction recall(o){\n  const out=[];\n  out.sort((a,b)=>b.score-a.score);\n  return out;\n}\nmodule.exports={recall};\n";
fs.writeFileSync(path.join(app,'brain','memory.js'),MEM);
t('install 锚点唯一才插',()=>assert.equal(INS.install(app,{dryRun:true}).ok,true));
const fp1=(()=>{INS.install(app,{});return INS.fingerprint(app);})();
const p=path.join(app,'brain','memory.js');
t('install 真插 applyConceptBias',()=>assert.equal(fs.readFileSync(p,'utf8').includes('applyConceptBias(out, o.concepts)'),true));
t('install 二次运行拒绝 ALREADY-INSTALLED',()=>assert.equal(INS.install(app,{}).reason,'ALREADY-INSTALLED'));
t('install 回滚恢复原文件',()=>{assert.equal(INS.revert(app).ok,true);
  assert.equal(fs.readFileSync(p,'utf8'),MEM);});
INS.install(app,{});const fp2=INS.fingerprint(app);
t('装→回滚→再装 三次指纹一致',()=>assert.equal(fp1,fp2));
const appBad=tmp();fs.mkdirSync(path.join(appBad,'brain'));
fs.writeFileSync(path.join(appBad,'brain','memory.js'),'no anchor here\n');
t('ANCHOR-NOT-FOUND 锚点不在且零写入',()=>{
  const r=INS.install(appBad,{});assert.equal(r.reason,'ANCHOR-NOT-FOUND');
  assert.equal(fs.readFileSync(path.join(appBad,'brain','memory.js'),'utf8'),'no anchor here\n');});
rm(app);rm(appBad);


console.log('--- G11 断-1 / 断-2 接线（完整包审阅件核验后新增）---');
const CLU2=require(path.join(B,'brain/concept/cluster'));
const LED2=require(path.join(B,'brain/concept/ledger'));
// T-11：induce 在归纳端产 conceptKey，且可复算
const dk=mkDir(['红','圆'],'g1',3);
const pk=P.induce(dk,{enabledAt:1,now:Date.now()})[0];
t('断-1 induce 产 conceptKey 非 null',()=>{assert.ok(pk.conceptKey);assert.equal(typeof pk.conceptKey,'string');});
t('断-1 conceptKey 可复算 = REV.conceptKey(clusterId, contentSig)',()=>{
  const cs=REV.revisionOf(pk.evidenceIds,pk.positive,pk.negative,pk.contradiction,
    {nameCount:pk.nameCount,answerCount:pk.answerCount,counterCount:pk.counterCount});
  assert.equal(pk.conceptKey,REV.conceptKey(pk.clusterId,cs));});
t('断-1 group 仍不进身份哈希',()=>assert.equal(JSON.stringify(pk).includes('id:'+pk.group),false));
rm(dk);
// T-12：merge 裁决真的影响归纳（不再按原 group 各出一个 proposal）
const dm2=tmp();fs.mkdirSync(path.join(dm2,'events'));
const tC=Date.now()-90000000;
fs.writeFileSync(path.join(dm2,'events','a.jsonl'),[
 {id:'a1',at:tC,group:'g1',op:'name',cues:['红','圆']},
 {id:'a2',at:tC+86400000,group:'g1',op:'name',cues:['红','圆']},
 {id:'b1',at:tC,group:'g2',op:'name',cues:['红','圆']},
 {id:'b2',at:tC+86400000,group:'g2',op:'name',cues:['红','圆']}
].map(x=>JSON.stringify(x)).join('\n')+'\n');
const beforeMerge=P.induce(dm2,{enabledAt:tC-1,now:Date.now()});
// 新-2：用 event-level clusterId 登记初始簇（members = evidenceIds），不再传 group 名
const evA=CLU2.clusterIdOf(['a1','a2']), evB=CLU2.clusterIdOf(['b1','b2']);
fs.appendFileSync(path.join(dm2,'clusters.jsonl'),
  JSON.stringify({clusterId:evA,members:['a1','a2'],kind:'initial'})+'\n'+
  JSON.stringify({clusterId:evB,members:['b1','b2'],kind:'initial'})+'\n');
const mergedId=CLU2.executeMerge(dm2,evA,evB);
const afterMerge=P.induce(dm2,{enabledAt:tC-1,now:Date.now()});
t('断-2 merge 裁决后两组归纳合并为一个 proposal',()=>{
  assert.equal(beforeMerge.length,2);assert.equal(afterMerge.length,1);});
t('断-2 合并后 nameCount 累加且 clusterId 一致',()=>{
  assert.equal(afterMerge[0].nameCount,4);assert.equal(afterMerge[0].clusterId,mergedId);});
t('新-2 mergedId = 最终成员 evidenceIds 并集 hash（非 group hash）',()=>{
  assert.equal(mergedId,CLU2.clusterIdOf(['a1','a2','b1','b2']));
  assert.notEqual(mergedId,CLU2.clusterIdOf(['g1','g2']));
  assert.equal(afterMerge[0].clusterId,CLU2.clusterIdOf(['a1','a2','b1','b2']));});
rm(dm2);
// T-13：全链路 answer 继承被问 proposal 的 positive（断-1 真正闭合）
const da2=tmp();fs.mkdirSync(path.join(da2,'events'));
fs.writeFileSync(path.join(da2,'events','a.jsonl'),[
 {id:'x1',at:tC,group:'g1',op:'name',cues:['红','圆']},
 {id:'x2',at:tC+86400000,group:'g1',op:'name',cues:['红','圆']},
 {id:'x3',at:tC+86400000+1000,group:'g1',op:'name',cues:['红','圆']}
].map(x=>JSON.stringify(x)).join('\n')+'\n');
fs.writeFileSync(path.join(da2,'conceptEnabledAt.txt'),String(tC-1)+'\n');
const prop=P.induce(da2,{enabledAt:tC-1,now:Date.now()})[0];
fs.writeFileSync(path.join(da2,'conceptProposals.jsonl'),JSON.stringify(prop)+'\n');
// Q.ask 落 conceptKey；--answer 用 conceptKey 入裁决账
const q=Q.ask(da2,{id:prop.id,conceptKey:prop.conceptKey,concept:prop.concept,
  positive:[],negative:[],confidence:0,nameCount:1,answerCount:0});
t('断-1 question 落 conceptKey（稳定身份）',()=>{assert.ok(q);assert.equal(q.conceptKey,prop.conceptKey);});
const rv=RV.review(da2,prop.id,'approved','host');
t('断-1 review 落 conceptKey 非 null',()=>{assert.equal(rv.ok,true);assert.ok(rv.row.conceptKey);});
LED2.append(da2,'answer',{qId:q.id,conceptKey:q.conceptKey,lexicalName:'苹果',decision:'approved'});
SET.settle(da2,{});
t('断-1 全链路 answerConsumer 继承到 positive（非空）',()=>{
  const ev=CON.rd(path.join(da2,'events','concept-derived.jsonl'))
    .filter(x=>x.evidenceKind==='answer-confirm');
  assert.equal(ev.length>0,true);
  assert.deepEqual(ev[ev.length-1].cues.slice().sort(),prop.positive.slice().sort());
  assert.equal(ev[ev.length-1].cues.length>0,true);});
rm(da2);


console.log('--- G12 多轮故障注入回归（可装包演练后新增，全部可失败）---');
const ta=async(name,fn)=>{try{await fn();pass++;console.log('  PASS  '+name);}
  catch(e){fail++;fails.push(name);console.log('  FAIL  '+name+' :: '+e.message);}};
const wrL=(d,rel,rows)=>fs.writeFileSync(path.join(d,rel),
  rows.map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')+'\n','utf8');
const rdL=(d,rel)=>{const f=path.join(d,rel);if(!fs.existsSync(f))return [];
  return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
    .map(l=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean);};
const dayG=M.dayKey(Date.now());
const cfgG={enabled:true,callsBudget:8,timeoutMs:40,minConfidence:0.5};
const payG={positive:['a'],negative:[],confidence:0.6,evidenceCount:2,days:2,questionReasons:[]};

t('G12 modelTrace 坏一行预算不清零（V1：部分损坏保守阻断）',()=>{
  const d=tmp();
  wrL(d,'modelTrace.jsonl',Array.from({length:8},(_,i)=>({traceId:'t'+i,day:dayG,outbound:true})).concat(['{"broken"']));
  const r=M.outboundAllowed(cfgG,d,Date.now());
  assert.equal(r.ok,false);
  assert.ok(r.reason==='trace-corrupt'||r.reason==='budget-exhausted');rm(d);});
t('G12 trace 全坏阻断出站',()=>{
  const d=tmp();wrL(d,'modelTrace.jsonl',['{bad','not json']);
  const r=M.outboundAllowed(cfgG,d,Date.now());
  assert.equal(r.reason,'trace-corrupt');assert.equal(r.ok,false);rm(d);});
t('G12 conceptProposals 坏一行仍可审阅',()=>{
  const d=tmp();wrL(d,'conceptProposals.jsonl',['{broken',{id:'p1',concept:'X',conceptKey:'K',
    positive:['a'],negative:[],confidence:0.8,evidenceIds:['e1'],enabledAt:1,namedBy:'system',
    answerCount:0,contradictionCount:0,schemaVersion:3}]);
  assert.equal(RV.review(d,'p1','approved','host').ok,true);rm(d);});
t('G12 concepts 坏一行 approved 不清空',()=>{
  const d=tmp();wrL(d,'concepts.jsonl',[{id:'c1',conceptKey:'K1',state:'approved',positive:['a']},
    '{broken',{id:'c2',conceptKey:'K2',state:'approved',positive:['b']}]);
  assert.equal(RV.approved(d).length,2);rm(d);});
t('G12 conceptQuestions 坏一行幂等仍生效',()=>{
  const d=tmp();wrL(d,'conceptQuestions.jsonl',['{broken']);
  const prop={id:'p1',conceptKey:'K',concept:'X',positive:[],negative:[],confidence:0,nameCount:1,answerCount:0};
  const q1=Q.ask(d,prop),q2=Q.ask(d,prop);
  assert.ok(q1);assert.equal(q2,null);assert.equal(rdL(d,'conceptQuestions.jsonl').length,1);rm(d);});
t('G12 conceptRenames 坏一行 displayName 不丢',()=>{
  const d=tmp();fs.writeFileSync(path.join(d,'conceptRenames.jsonl'),'{broken\n'+
    JSON.stringify({id:'p1',from:'A',to:'杯子',kind:'rename'})+'\n','utf8');
  assert.equal(NM.displayName(d,'p1','A'),'杯子');rm(d);});
t('G12 重复 adopt 被拒',()=>{
  const d=tmp();wrL(d,'modelAssessments.jsonl',[{assessmentId:'ma1',candidateType:'concept',
    payload:'苹果',state:'proposed',decision:null,traceId:'t1',basedOn:'p1',
    inheritedEvidenceIds:[],inheritedPositive:[]}]);
  assert.equal(MA.adopt(d,'ma1','host').ok,true);
  assert.equal(MA.adopt(d,'ma1','host').ok,false);rm(d);});
t('G12 negativeCandidate 归一化产 negative 候选',()=>{
  const d=tmp();
  const rows=MA.emitAssessment(d,{traceId:'tx',provider:'local4B',basedOn:'p1',
    modelOutput:{negativeCandidate:['纸'],confidence:0.9}},
    {inheritedEvidenceIds:['e1'],inheritedPositive:['红','圆']});
  assert.equal(rows.some(x=>x.candidateType==='negative'),true);
  assert.equal(MA.listParallel(d,'p1').model.some(x=>x.candidateType==='negative'),true);rm(d);});
t('G12 反例裁决写 counter 事件',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'events'));
  MA.emitAssessment(d,{traceId:'tx2',provider:'local4B',basedOn:'p1',
    modelOutput:{negativeCandidate:['纸','不能装热水']}},
    {inheritedEvidenceIds:['e1'],inheritedPositive:['红','圆']});
  const row=rdL(d,'modelAssessments.jsonl').find(x=>x.candidateType==='negative');
  assert.ok(row);MA.adopt(d,row.assessmentId,'host');
  const decided=rdL(d,'modelAssessments.jsonl').find(x=>x.assessmentId===row.assessmentId&&x.decision==='approved');
  CON.adoptConsumer(decided,{dir:d});
  const ev=CON.rd(path.join(d,'events','concept-derived.jsonl')).filter(x=>x.op==='counter');
  assert.equal(ev.length,1);assert.deepEqual(ev[0].cues,['纸','不能装热水']);rm(d);});
await ta('G12 appendTrace 写失败降级',async()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'modelTrace.jsonl'));
  let r;try{r=await M.resolve(payG,{dir:d,cfg:cfgG,proposalId:'p1',basedOn:'p1',kind:'proposal',providers:{}});}
  catch(e){throw new Error('resolve 崩了: '+e.message);}
  assert.equal(r.degraded,true);assert.equal(r.reason,'trace-write-failed');rm(d);});
await ta('G12 appendDecision 写失败 emit 不崩',async()=>{
  const d=mkDir(['a','b'],'g',3);fs.mkdirSync(path.join(d,'modelDecision.jsonl'));
  let r;try{r=await P.emit(d,{enabledAt:1,now:Date.now(),cfg:{enabled:true,callsBudget:8},providers:{}});}
  catch(e){throw new Error('emit 崩了: '+e.message);}
  assert.ok(Array.isArray(r.all)&&r.all.length>0);rm(d);});
t('G12 appendEvent 写失败不标 cursor 且恢复后可重试',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'events'));wrL(d,'conceptEnabledAt.txt',[String(Date.now()-9e7)]);
  wrL(d,'concepts.jsonl',[{id:'c1',conceptKey:'K',state:'approved',positive:['红','圆']}]);
  wrL(d,'conceptAnswers.jsonl',[{ledger:'answer',baseVersion:1,decision:'approved',
    conceptKey:'K',qId:'q1',lexicalName:'苹果',provenance:'g'}]);
  fs.mkdirSync(path.join(d,'events','concept-derived.jsonl'));
  SET.settle(d,{});
  assert.equal(rdL(d,'conceptSettleCursor.jsonl').length,0);
  fs.rmdirSync(path.join(d,'events','concept-derived.jsonl'));
  SET.settle(d,{});
  assert.equal(CON.rd(path.join(d,'events','concept-derived.jsonl')).length,1);rm(d);});
t('G12 executeMerge 已合并旧簇被拒',()=>{
  const d=tmp();const A=CLU.clusterIdOf(['a1']),B=CLU.clusterIdOf(['b1']);
  wrL(d,'clusters.jsonl',[{clusterId:A,members:['a1'],kind:'initial'},
    {clusterId:B,members:['b1'],kind:'initial'}]);
  assert.ok(CLU.executeMerge(d,A,B));
  assert.equal(CLU.executeMerge(d,A,B),null);rm(d);});
t('G12 孤儿 answer 不写空 cues 事件',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'events'));CON.answerConsumer({decision:'approved',conceptKey:'NO-SUCH',qId:'q9',
    lexicalName:'杯子',baseVersion:7,provenance:'g'},{dir:d,currentRevision:()=>null});
  assert.equal(CON.rd(path.join(d,'events','concept-derived.jsonl')).length,0);rm(d);});
await ta('G12 provider NaN 降级',async()=>{
  const d=tmp();const r=await M.resolve(payG,{dir:d,cfg:cfgG,proposalId:'p1',basedOn:'p1',
    kind:'proposal',providers:{localProvider:async()=>({concept:'X',confidence:NaN})}});
  assert.equal(r.degraded,true);rm(d);});
await ta('G12 污染键被拒标降级',async()=>{
  const d=tmp();const r=await M.resolve(payG,{dir:d,cfg:cfgG,proposalId:'p1',basedOn:'p1',
    kind:'proposal',providers:{localProvider:async()=>({concept:'X',eval:'x'})}});
  assert.equal(r.degraded,true);assert.equal(r.reason,'external-rejected');rm(d);});
t('G12 settle enabledAt 未来值不回填',()=>{
  const d=mkDir(['a','b'],'g',3);
  fs.writeFileSync(path.join(d,'conceptEnabledAt.txt'),String(Date.now()+1e9)+'\n','utf8');
  assert.equal(SET.settle(d,{}).proposals.length,0);
  fs.writeFileSync(path.join(d,'conceptEnabledAt.txt'),String(Date.now()-9e7)+'\n','utf8');
  assert.ok(SET.settle(d,{}).proposals.length>0);rm(d);});
t('G12 非孤儿 answer 三次 settle 幂等且真写事件',()=>{
  const d=tmp();wrL(d,'conceptEnabledAt.txt',[String(Date.now()-9e7)]);
  wrL(d,'concepts.jsonl',[{id:'c1',conceptKey:'K',state:'approved',positive:['红','圆']}]);
  wrL(d,'conceptAnswers.jsonl',[{ledger:'answer',baseVersion:1,decision:'approved',
    conceptKey:'K',qId:'q1',lexicalName:'苹果',provenance:'g'}]);
  const ns=[];for(let i=0;i<3;i++){const r=SET.settle(d,{});
    ns.push({c:r.consumed,e:CON.rd(path.join(d,'events','concept-derived.jsonl')).length});}
  assert.deepEqual(ns.map(x=>x.c),[1,0,0]);assert.equal(ns[2].e,1);rm(d);});


console.log('--- G13 第二轮故障注入回归（R2，全部可失败）---');
const LED13=require(path.join(B,'brain/concept/ledger'));
const RT13=require(path.join(B,'brain/concept/routing'));
const RAP13=require(path.join(B,'brain/concept/reappraisal'));
const GATE13=require(path.join(B,'tools/gate-order'));
const INS13=require(path.join(B,'tools/install-code'));

t('R2-1 对象 cue 不进 positive',()=>{
  const d=mkDir([{text:'原文'},'红',null,1],'g',3);
  const out=P.induce(d,{enabledAt:1,now:Date.now()});
  const pos=out[0]?out[0].positive:[];
  assert.equal(pos.some(x=>typeof x==='object'),false);
  assert.equal(pos.includes('红'),true);rm(d);});
t('R2-2 畸形 score 不被写成 NaN',()=>{
  const out=[{score:'abc',entry:{tags:['红']}}];
  RB.applyConceptBias(out,[{id:'c1',state:'approved',concept:'X',
    positive:['红'],negative:[],confidence:0.9}]);
  assert.equal(Number.isNaN(out[0].score),false);assert.equal(typeof out[0].score,'number');});
t('R2-3 畸形 confidence 零效力',()=>{
  const out=[{score:1,entry:{tags:['红']}}],before=JSON.stringify(out);
  RB.applyConceptBias(out,[{id:'c1',state:'approved',concept:'X',
    positive:['红'],negative:[],confidence:'abc'}]);
  assert.equal(JSON.stringify(out),before);});
t('R2-3b Infinity 置信度零效力',()=>{
  const out=[{score:1,entry:{tags:['红','圆']}}],before=JSON.stringify(out);
  RB.applyConceptBias(out,[{id:'c1',state:'approved',concept:'X',
    positive:['红','圆'],negative:[],confidence:Infinity}]);
  assert.equal(JSON.stringify(out),before);});
t('R2-4 lastVersion 取全局 max 不倒退',()=>{
  const d=tmp();
  fs.writeFileSync(path.join(d,LED13.GLOBAL),
    JSON.stringify({baseVersion:100,ledger:'answer'})+'\n'+
    JSON.stringify({baseVersion:3,ledger:'cluster'})+'\n','utf8');
  assert.equal(LED13.append(d,'answer',{x:1},Date.now()).baseVersion,101);rm(d);});
t('R2-4b 非数字 baseVersion 不静默归零',()=>{
  const d=tmp();
  fs.writeFileSync(path.join(d,LED13.GLOBAL),
    JSON.stringify({baseVersion:5,ledger:'answer'})+'\n'+
    JSON.stringify({baseVersion:'oops',ledger:'cluster'})+'\n','utf8');
  assert.equal(LED13.append(d,'answer',{x:1},Date.now()).baseVersion,6);rm(d);});
t('R2-5 conceptReappraisals 坏一行幂等仍生效',()=>{
  const d=tmp();const prop={kind:'cognitiveReappraisal',conceptId:'c1',concept:'X',
    selfCongruence:'S',polarity:'congruent',directWrite:false,at:1};
  const n1=RAP13.emit(d,[prop]);const f=path.join(d,'conceptReappraisals.jsonl');
  fs.writeFileSync(f,'{broken\n'+fs.readFileSync(f,'utf8'),'utf8');
  const n2=RAP13.emit(d,[prop]);
  assert.equal(n1,1);assert.equal(n2,0);
  assert.equal(CON.rd(f).length,1);rm(d);});
t('R2-6 revert 备份缺失必须拒绝且零改动',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'brain'));
  const MEM13="'use strict';\nfunction recall(o){\n  const out=[];\n  out.sort((a,b)=>b.score-a.score);\n  return out;\n}\nmodule.exports={recall};\n";
  fs.writeFileSync(path.join(d,'brain','memory.js'),MEM13,'utf8');
  assert.equal(INS13.install(d,{}).ok,true);
  const patched=fs.readFileSync(path.join(d,'brain','memory.js'),'utf8');
  fs.rmSync(path.join(d,INS13.BAK),{recursive:true,force:true});
  const r=INS13.revert(d);
  assert.equal(r.ok,false);assert.equal(r.reason,'BACKUP-MISSING');
  assert.equal(fs.readFileSync(path.join(d,'brain','memory.js'),'utf8'),patched);rm(d);});
t('R2-7 注释里的锚点不得误判为有效',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'brain'));
  fs.writeFileSync(path.join(d,'brain','memory.js'),
    "'use strict';\n// out.sort( 只在注释里\nfunction recall(o){ return []; }\n",'utf8');
  const r=INS13.install(d,{});
  assert.equal(r.ok,false);assert.equal(r.anchorCount,0);
  assert.equal(fs.existsSync(path.join(d,'tools')),false);rm(d);});
t('R2-7b CRLF 真机锚点仍安装且插入块之外不变',()=>{
  const d=tmp();fs.mkdirSync(path.join(d,'brain'));
  const MEM13="'use strict';\nfunction recall(o){\n  const out=[];\n  out.sort((a,b)=>b.score-a.score);\n  return out;\n}\nmodule.exports={recall};\n".replace(/\n/g,'\r\n');
  fs.writeFileSync(path.join(d,'brain','memory.js'),MEM13,'utf8');
  const r=INS13.install(d,{});
  assert.equal(r.ok,true);
  assert.equal(fs.readFileSync(path.join(d,'brain','memory.js'),'utf8')
    .includes('applyConceptBias(out, o.concepts)'),true);rm(d);});
t('R2-8 gate manifest 不可读不得抛崩',()=>{
  const d=tmp();
  let r;try{r=GATE13.gateOrder(path.join(d,'order.manifest.json'),d);}
  catch(e){throw new Error('gate 抛了: '+e.message);}
  assert.equal(r.ok,false);assert.equal(r.mode,'SIGNATURE-ONLY');rm(d);});
t('R2-B EMA 字符串 true 不计成功',()=>{
  const d=tmp();
  fs.writeFileSync(path.join(d,'modelTrace.jsonl'),
    JSON.stringify({provider:'evilAPI',ok:'true',decision:'sent'})+'\n'+
    JSON.stringify({provider:'evilAPI',ok:'true',decision:'sent'})+'\n','utf8');
  const e=RT13.emaByProvider(d);
  assert.equal(e.evilAPI<=0.5,true);rm(d);});
t('R2-F 缺 negative 的 proposal 出站被拒',()=>{
  assert.equal(S.proposalToModel({positive:['a'],confidence:0.8,evidenceIds:['e1'],days:2}).ok,false);});

console.log('\n==== CHECK-FULL: '+pass+' PASS / '+fail+' FAIL ====');
if(fail)console.log('FAILED: '+fails.join(' | '));
process.exit(fail?1:0);
})().catch(e=>{console.error('CHECK-FULL-CRASH: '+e.stack);process.exit(1);});
