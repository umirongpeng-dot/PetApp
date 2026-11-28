'use strict';
/** P18-R gate · SIGNATURE-ONLY
 *  契约引用：P18 / P18-R / 4-6 / C-6 / 5-5 / 10.2 第 3 问 / 12.2。
 *  检查三项**存在性**：(a) 可失败断言 ID  (b) 消费端桩/函数签名  (c) 依赖边。
 *  明确边界：gate 只查声明与签名，**不查实现正确性**；输出强制 SIGNATURE-ONLY，
 *  防止把 gate 绿当成验收绿。实现正确性由 check-full.js / 工程验收兜底。 */
const fs=require('fs'),path=require('path');
const GATE_MODE='SIGNATURE-ONLY';
function gateOrder(manifestPath, root) {
  // R2-8：manifest 缺失/是目录/坏 JSON 时返回明确拒绝，不抛崩 CLI。
  let m;
  try { m=JSON.parse(fs.readFileSync(manifestPath,'utf8')); }
  catch (e) { return {mode:GATE_MODE,checked:0,ok:false,
    errors:['MANIFEST-UNREADABLE: '+(e.code||e.message)],
    note:'SIGNATURE-ONLY：只查声明/签名/依赖边存在性，不冒充验收绿'}; }
  const ids=new Set((m.items||[]).map(x=>x.id));
  const asserts=new Set((m.assertIds||[]));
  const errors=[];
  for(const it of (m.items||[])){
    if(!it.assertId || !asserts.has(it.assertId)) errors.push(it.id+': 缺可失败断言 ID');
    if(!it.consumerSig || !it.consumerFile) errors.push(it.id+': 缺消费端契约');
    else {
      const f=path.join(root,it.consumerFile);
      let src=''; try{src=fs.readFileSync(f,'utf8');}catch(_){}
      const fn=it.consumerSig.split('(')[0].replace('function','').trim();
      if(!src.includes('function '+fn+'(')) errors.push(it.id+': 消费端签名不存在 '+fn);
    }
    for(const dep of (it.dependsOn||[])) if(!ids.has(dep)) errors.push(it.id+': 依赖边悬空 '+dep);
  }
  const out={mode:GATE_MODE,checked:(m.items||[]).length,
    ok:errors.length===0,errors,
    note:'SIGNATURE-ONLY：只查声明/签名/依赖边存在性，不冒充验收绿'};
  return out;
}
module.exports={gateOrder,GATE_MODE};
if(require.main===module){
  const argVal=(n)=>{const i=process.argv.indexOf(n);return i>=0?process.argv[i+1]:null;};
  const mf=argVal('--manifest')||path.join(__dirname,'..','order.manifest.json');
  const root=argVal('--root')||path.resolve(__dirname,'..');
  const r=gateOrder(mf,root);
  console.log('GATE '+GATE_MODE+' checked='+r.checked+' ok='+r.ok);
  r.errors.forEach(e=>console.log('  '+e));
  console.log('NOTE: '+r.note);
  process.exit(r.ok?0:1);
}
