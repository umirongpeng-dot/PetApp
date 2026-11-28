'use strict';
/** 反证编排 · 单向 spawn check-full.js 副本，绝不互调
 *  每条：把一处实现退回旧写法 → 期望 exit=1 且命中预期 FAIL 名。
 *  双判据：exit code + 原因字符串（第 4 轮「反证只认 exit code」的修正）。 */
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const B=path.resolve(__dirname,'..');
const CASES=[
 {id:'N1 2-2 空壳',file:'brain/concept/safety.js',
  old:"  const out = {};\n  for (const k of PROPOSAL_KEYS) if (Object.prototype.hasOwnProperty.call(p, k)) out[k] = p[k];\n  if (!('evidenceCount' in out) && Array.isArray(p.evidenceIds)) out.evidenceCount = p.evidenceIds.length;\n  return assertOutboundPayload(out, 'proposal');",
  new:"  return ok({ day:'', op:'', cues:[], concept:String(p.concept||'') });",
  expect:'FAIL  2-2 空壳 payload 被拒'},
 {id:'N2 I-2 sig 碰撞',file:'brain/concept/propose.js',
  old:"    const sig = JSON.stringify([memberSig, SCHEMA_VERSION, st.positive, st.negative,\n      st.contradiction, st.nameCount, st.answerCount, st.counterCount, days]);",
  new:"    const sig = [memberSig, SCHEMA_VERSION, st.positive.join(','), st.negative.join(','),\n      st.contradiction.join(','), st.nameCount, st.answerCount, st.counterCount, days].join('|');",
  expect:'FAIL  I-2 sig 逗号不碰撞'},
 {id:'N3 A-04 反例',file:'brain/concept/reappraisal.js',
  old:"  const actionBias = polarity === 'tension' ? 0 : Math.min(CAP, hit * 0.05);\n  const valenceBias = polarity === 'tension'\n    ? -Math.min(CAP, neg * 0.04) : Math.min(CAP, hit * 0.03);",
  new:"  const actionBias = Math.min(CAP, hit * 0.05);\n  const valenceBias = 0;",
  expect:'FAIL  A-04'},
 {id:'N4 跨账单调',file:'brain/concept/ledger.js',
  old:"  const baseVersion = lastVersion(dir) + 1;",
  new:"  const baseVersion = readLedger(dir, kind).length + 1;",
  expect:'FAIL  跨账 baseVersion 全局单调'},
 {id:'N5 5-2 confidence 进渲染',file:'brain/concept/modelAssessment.js',
  edits:[
    {old:"      payload: t === 'confidence' ? null : out[t],   // 5-2：confidence 值不落裁决账",
     new:"      payload: out[t],"},
    {old:"      payload:x.traceOnly ? null : x.payload, traceId:x.traceId,",
     new:"      payload:x.payload, traceId:x.traceId,"}],
  expect:'FAIL  5-2 / F14 listParallel'},
 {id:'N6 rename from 链',file:'brain/concept/naming.js',
  old:"  const from = prev.length ? prev[prev.length-1].to : src.concept;   // ★ 修第 5 条",
  new:"  const from = src.concept;",
  expect:'FAIL  第 5 条 rename from 链连续'},
 {id:'N7 ANCHOR-NOT-FOUND',file:'tools/install-code.js',
  old:"  if(n!==1)return {ok:false,reason:'ANCHOR-NOT-FOUND',anchorCount:n};",
  new:"  if(n!==1 && n!==0)return {ok:false,reason:'ANCHOR-NOT-FOUND',anchorCount:n};",
  expect:'FAIL  ANCHOR-NOT-FOUND'},
 {id:'N11 新-1 current 退回行内死字段',file:'brain/concept/revision.js',
  old:"  const live = rows.filter((x) => !isSuperseded(dir, x.id));",
  new:"  const live = rows.filter((x) => !x.supersededBy);",
  expect:'FAIL  新-1 current 过滤被 superseded 的最后一行'},
 {id:'N12 新-2 去 executeMerge 校验',file:'brain/concept/cluster.js',
  old:"  if (!finalOf(a) || !finalOf(b)) return null;",
  new:"  void finalOf;",
  expect:'FAIL  新-2 executeMerge 拒绝未登记的 group 名'},
 {id:'N9 断-1 去 conceptKey',file:'brain/concept/propose.js',
  old:"    const conceptKey = REV.conceptKey(clusterId, contentSig);",
  new:"    const conceptKey = null;",
  expect:'FAIL  断-1 induce 产 conceptKey 非 null'},
 {id:'N10 断-2 去 cluster 解析',file:'brain/concept/propose.js',
  old:"  const cl = CLU.resolveClusterIds(dir);",
  new:"  const cl = { map:{} };",
  expect:'FAIL  断-2 merge 裁决后两组归纳合并'},
 {id:'N8 拒 superseded',file:'brain/concept/review.js',
  old:"  if (isSuperseded(dir, id)) return { ok:false, reason:'superseded', superseded:true };",
  new:"  void isSuperseded;",
  expect:'FAIL  P11-R3 review 拒 superseded'},
 {id:'N13 readTrace 退回整表吞',file:'brain/concept/modelChannel.js',
  old:".map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean)\n    .filter((t) => t.day === day);",
  new:".map((l) => JSON.parse(l)).filter((t) => t.day === day);",
  expect:'FAIL  G12 modelTrace 坏一行预算不清零'},
 {id:'N14 review rd 退回整表吞',file:'brain/concept/review.js',
  old:".map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch (_) { return []; } };",
  new:".map((l)=>JSON.parse(l)); } catch (_) { return []; } };",
  expect:'FAIL  G12 conceptProposals 坏一行仍可审阅'},
 {id:'N15 adopt 退回 find 首行',file:'brain/concept/modelAssessment.js',
  old:"  if (rows.some((x)=>x.assessmentId === assessmentId && x.decision)) return { ok:false, reason:'已裁决' };\n  const row = rows.find((x)=>x.assessmentId === assessmentId && !x.decision);",
  new:"  const row = rows.find((x)=>x.assessmentId === assessmentId);\n  if (row.decision) return { ok:false, reason:'已裁决' };",
  expect:'FAIL  G12 重复 adopt 被拒'},
 {id:'N16 去 negativeCandidate',file:'brain/concept/modelAssessment.js',
  old:"const ALLOWED = ['concept','nameKind','negative','negativeCandidate','confidence'];",
  new:"const ALLOWED = ['concept','nameKind','negative','confidence'];",
  expect:'FAIL  G12 negativeCandidate 归一化产 negative 候选'},
 {id:'N17 appendTrace 退回无容错',file:'brain/concept/modelChannel.js',
  old:"  try { fs.appendFileSync(tracePath(dir), JSON.stringify(row) + '\\n', 'utf8'); return true; }\n  catch (_) { return false; }",
  new:"  fs.appendFileSync(tracePath(dir), JSON.stringify(row) + '\\n', 'utf8'); return true;",
  expect:'FAIL  G12 appendTrace 写失败降级'},
 {id:'N18 去 mergedInto 检查',file:'brain/concept/cluster.js',
  old:"    !rows.some((x) => x.clusterId === id && x.kind === 'mergedInto' && x.mergedInto);",
  new:"    true;",
  expect:'FAIL  G12 executeMerge 已合并旧簇被拒'},
 {id:'N19 去孤儿守卫',file:'brain/concept/consumers.js',
  old:"  if (!positive || !positive.length) return true;",
  new:"  void positive;",
  expect:'FAIL  G12 孤儿 answer 不写空 cues 事件'},
 {id:'N20 去 NaN 校验',file:'brain/concept/modelChannel.js',
  old:"      (!Number.isFinite(v.confidence) || v.confidence < (cfg.minConfidence || 0.5))) return true;",
  new:"      (v.confidence < (cfg.minConfidence || 0.5))) return true;",
  expect:'FAIL  G12 provider NaN 降级'},

 {id:'N21 R2-1 去 cues 标量归一化',file:'brain/concept/propose.js',
  old:"  const cueList = (e) => (Array.isArray(e.cues) ? e.cues : [])\n    .filter((c) => c !== null && c !== undefined && typeof c !== 'object')\n    .map((c) => String(c));",
  new:"  const cueList = (e) => (Array.isArray(e.cues) ? e.cues : []);",
  expect:'FAIL  R2-1 对象 cue 不进 positive'},
 {id:'N22 R2-2 去 score 有限数守卫',file:'brain/concept/recallBias.js',
  old:"    const sv = Number(r.score);\n    const baseScore = Number.isFinite(sv) ? sv : 0;         // R2-2：畸形 score 不得变 NaN\n    r.score=Number((baseScore+delta).toFixed(6));",
  new:"    r.score=Number((Number(r.score||0)+delta).toFixed(6));",
  expect:'FAIL  R2-2 畸形 score 不被写成 NaN'},
 {id:'N23 R2-3 去 confidence 有限数守卫',file:'brain/concept/recallBias.js',
  old:"      const cf = Number(c.confidence);\n      const conf = Number.isFinite(cf) ? cf : 0;            // R2-3：非有限置信度按零效力\n      const raw=Math.max(0,Math.min(1,base*conf-0.25*neg));",
  new:"      const raw=Math.max(0,Math.min(1,base*Number(c.confidence||0)-0.25*neg));",
  expect:'FAIL  R2-3 畸形 confidence 零效力'},
 {id:'N24 R2-4 lastVersion 退回末行',file:'brain/concept/ledger.js',
  old:"  let max = 0;\n  for (const r of rows) {\n    const v = Number(r.baseVersion);\n    if (Number.isFinite(v) && v > 0 && v > max) max = v;\n  }\n  return max;",
  new:"  return rows.length ? Number(rows[rows.length-1].baseVersion) || 0 : 0;",
  expect:'FAIL  R2-4 lastVersion 取全局 max 不倒退'},
 {id:'N25 R2-5 reappraisal rd 退回无容错',file:'brain/concept/reappraisal.js',
  old:"  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean);}catch(_){return [];}};",
  new:"  .map((l)=>JSON.parse(l));}catch(_){return [];}};",
  expect:'FAIL  R2-5 conceptReappraisals 坏一行幂等仍生效'},
 {id:'N26 R2-6 去 BACKUP-MISSING 守卫',file:'tools/install-code.js',
  old:"  if(!fs.existsSync(bakDir)||!fs.existsSync(path.join(bakDir,'memory.js')))\n    return {ok:false,reason:'BACKUP-MISSING'};",
  new:"  void bakDir;",
  expect:'FAIL  R2-6 revert 备份缺失必须拒绝且零改动'},
 {id:'N27 R2-7 锚点退回纯文本 split',file:'tools/install-code.js',
  old:"  const idxs=anchorIndexes(src), n=idxs.length;",
  new:"  const idxs=[], n=src.split(ANCHOR).length-1;",
  expect:'FAIL  R2-7 注释里的锚点不得误判为有效'},
 {id:'N28 R2-8 gate 容错退回',file:'tools/gate-order.js',
  old:"  let m;\n  try { m=JSON.parse(fs.readFileSync(manifestPath,'utf8')); }\n  catch (e) { return {mode:GATE_MODE,checked:0,ok:false,\n    errors:['MANIFEST-UNREADABLE: '+(e.code||e.message)],\n    note:'SIGNATURE-ONLY：只查声明/签名/依赖边存在性，不冒充验收绿'}; }",
  new:"  const m=JSON.parse(fs.readFileSync(manifestPath,'utf8'));",
  expect:'FAIL  R2-8 gate manifest 不可读不得抛崩'}
];
function copyDir(a,b){fs.mkdirSync(b,{recursive:true});
  for(const f of fs.readdirSync(a)){const s=path.join(a,f),d=path.join(b,f);
    if(fs.statSync(s).isDirectory())copyDir(s,d);else fs.copyFileSync(s,d);}}
let ok=0,bad=0;
for(const c of CASES){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'c9x-reproof-'));
  copyDir(B,tmp);
  const p=path.join(tmp,c.file);let src=fs.readFileSync(p,'utf8');
  const edits=c.edits||[{old:c.old,new:c.new}];
  let miss=false;
  for(const e of edits){if(!src.includes(e.old)){miss=true;break;}src=src.replace(e.old,e.new);}
  if(miss){console.log('  !! '+c.id+' 锚点未找到（反证编排自身错误）');bad++;fs.rmSync(tmp,{recursive:true,force:true});continue;}
  fs.writeFileSync(p,src);
  const r=cp.spawnSync(process.execPath,[path.join(tmp,'tools','check-full.js')],
    {encoding:'utf8',timeout:120000});
  const out=(r.stdout||'')+(r.stderr||'');
  const hit=out.includes(c.expect);
  const good=r.status===1 && hit;
  console.log('  '+(good?'有效反证':'!! 无效')+'  '+c.id+'  exit='+r.status+'  预期FAIL命中='+hit);
  if(good)ok++;else{bad++;if(!hit)console.log('     末行: '+out.trim().split('\n').slice(-2).join(' / '));}
  fs.rmSync(tmp,{recursive:true,force:true});
}
console.log('\n==== REPROOF: '+ok+' 有效 / '+bad+' 无效 ====');
process.exit(bad?1:0);
