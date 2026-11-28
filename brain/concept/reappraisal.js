'use strict';
/** 认知重评提案 v3 · A-04 反例响应 / valenceBias 不再恒 0
 *  契约引用：第 10 条 / A-04 / P2-R3④ / D3-a / P17(执行端)。
 *  边界不变：只产提案、directWrite:false、绝不直写 (V,A,M)/chosen；
 *  采纳由既有日结/③写入点决定（P2-R3④ 降级文本）。
 *  A-04 状态：停辩时该断言红 → 摘宣称④；本实现修绿后**不自动升回宣称**，
 *  由 P1-R2 的 run-claims.js 重新判定，本包不生成能力清单。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const CAP = 0.3;
function propose(concept, observation) {
  const c = concept || {}, o = observation || {};
  if (c.state !== 'approved') return null;                 // 未审阅零效力
  const hit = (c.positive || []).filter((x)=>(o.cues||[]).includes(x)).length;
  const neg = (c.negative || []).filter((x)=>(o.cues||[]).includes(x)).length;
  if (hit === 0) return null;
  // A-04：反例占优时禁止正动作偏置；情绪侧按极性给有界值，不再硬编码 0
  const polarity = neg >= hit ? 'tension' : 'congruent';
  const actionBias = polarity === 'tension' ? 0 : Math.min(CAP, hit * 0.05);
  const valenceBias = polarity === 'tension'
    ? -Math.min(CAP, neg * 0.04) : Math.min(CAP, hit * 0.03);
  const selfCongruence = '把「' + (o.label||'') + '」归到已知概念「' + (c.concept||'') + '」后，' +
    '与已有自我认知' + (neg ? '存在张力（命中边界 ' + neg + ' 项）' : '一致') + '，' +
    '故建议' + (polarity === 'tension' ? '谨慎' : '正常') + '调整内在评价与表达倾向。';
  return { kind:'cognitiveReappraisal', conceptId:c.id, concept:c.concept,
    displayName:c.displayName || c.concept,
    targets:['affect','action'], polarity, selfCongruence,
    suggest:{ valenceBias:Number(valenceBias.toFixed(4)), arousalIndependent:true,
      actionBias:Number(actionBias.toFixed(4)), hit, neg },
    writeVia:'existing-dayRoll/③', directWrite:false, at:o.at||Date.now() };
}
function emit(dir, rows) {
  const list=(rows||[]).filter(Boolean); if (!list.length) return 0;
  const f=path.join(dir,'conceptReappraisals.jsonl');
  const seen=new Set(rd(f).map((x)=>x.id).filter(Boolean));
  const fresh=list.filter((r)=>{
    r.id=crypto.createHash('sha256').update(r.conceptId+'|'+r.selfCongruence+'|'+r.polarity)
      .digest('hex').slice(0,16);
    return !seen.has(r.id);
  });
  if (fresh.length) fs.appendFileSync(f, fresh.map((r)=>JSON.stringify(r)).join('\n')+'\n','utf8');
  return fresh.length;
}
// R2-5：R-A 逐行容错的**第 6 处**，第一轮漏了这里；一行损坏会让 emit 的
// seen 清空，重评提案重复落盘（幂等失效）。
const rd=(f)=>{try{return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean);}catch(_){return [];}};
module.exports = { propose, emit, CAP };
