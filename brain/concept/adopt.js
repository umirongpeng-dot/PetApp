'use strict';
/** 认知重评 · 采纳点（D4 消费端真读）
 *  契约引用：D4 / P2-R3④ / 第 10 条 / P17(执行端) / P7。
 *  真读 conceptReappraisals → 按既有 psychTrace.jsonl 形态 append-only 落痕。
 *  硬纪律：不 new Memory / 不 require boot / 不直写 (V,A,M)/chosen；
 *  零提案零写入、幂等、失败等同什么都没发生。 */
const fs = require('fs'), path = require('path');
const RF='conceptReappraisals.jsonl', TF='psychTrace.jsonl';
const rd=(f)=>{try{return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean);}catch(_){return [];}};
function adopt(dir) {
  // 只采纳未直接写状态、且未被宿主否决的提案；旧格式（无 decision）兼容。
  const rows = rd(path.join(dir,RF)).filter((r)=>r && r.directWrite===false && r.conceptId &&
    r.decision!=='rejected');
  if (!rows.length) return 0;
  const tf=path.join(dir,TF), seen=new Set(rd(tf).map((x)=>x.id).filter(Boolean));
  const fresh=rows.filter((r)=>!seen.has(r.id));
  if (!fresh.length) return 0;
  const lines=fresh.map((r)=>JSON.stringify({
    id:r.id, at:r.at, source:'conceptReappraisal', kind:'mental',
    line:'[认知重评] '+String(r.selfCongruence||''),
    conceptId:r.conceptId, concept:r.displayName||r.concept, targets:r.targets,
    polarity:r.polarity||'', suggest:r.suggest||{}, writeVia:r.writeVia, directWrite:false,
  }));
  try { fs.appendFileSync(tf, lines.join('\n')+'\n','utf8'); return fresh.length; }
  catch (_) { return 0; }
}
module.exports = { adopt, RF, TF, rd };
