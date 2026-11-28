'use strict';
/** 唯一使用点 · D4 真读 approved / P16 改名在认知链路生效
 *  契约引用：D4 / D1-c / P16 / 2-5 / 5-2(模型数值不进偏置) / P2-R3。
 *  硬纪律：零概念/未审阅 → 一个字段都不写；有界 ≤0.3；纯函数不读盘不调模型。 */
const BIAS_CAP=0.3;
function cuesOf(r) {
  const e=(r && r.entry)||{};
  return [].concat(e.tags||[],e.entities||[],e.topics||[]).map(String);
}
function biasFor(concepts, cues) {
  const q=new Set(Array.isArray(cues)?cues:[]), out=[];
  for (const c of concepts||[]) {
    if (!c || c.state!=='approved') continue;               // 未审阅零效力
    const pos=(c.positive||[]).filter((x)=>q.has(x)).length;
    const neg=(c.negative||[]).filter((x)=>q.has(x)).length;
    const base=(c.positive||[]).length ? pos/(c.positive||[]).length : 0;
    const cf = Number(c.confidence);
    const conf = Number.isFinite(cf) ? cf : 0;              // R2-3：非有限置信度按零效力
    const raw=Math.max(0,Math.min(1,base*conf-0.25*neg));
    const delta=Number((BIAS_CAP*raw).toFixed(4));
    if (delta>0) out.push({ id:c.id, concept:c.displayName||c.concept, delta, pos, neg });
  }
  return out;
}
/** 供 brain/memory.js::recall() 字段级插入；零概念短路，行为逐字节不变。 */
function applyConceptBias(out, concepts) {
  if (!Array.isArray(concepts) || concepts.length===0) return out;
  for (const r of out) {
    const q=new Set(cuesOf(r)); let add=0, names=[];
    for (const c of concepts) {
      if (!c || c.state!=='approved') continue;
      const pos=(c.positive||[]).filter((x)=>q.has(x)).length;
      const neg=(c.negative||[]).filter((x)=>q.has(x)).length;
      const base=(c.positive||[]).length ? pos/(c.positive||[]).length : 0;
      const cf = Number(c.confidence);
      const conf = Number.isFinite(cf) ? cf : 0;            // R2-3：非有限置信度按零效力
      const raw=Math.max(0,Math.min(1,base*conf-0.25*neg));
      add += BIAS_CAP*raw;
      if (BIAS_CAP*raw>0) names.push(c.displayName||c.concept);   // P16：改名进认知链路
    }
    const delta=Number(Math.min(BIAS_CAP,add).toFixed(4));
    if (delta===0) continue;                       // 真零效力：一个字段都不写
    const sv = Number(r.score);
    const baseScore = Number.isFinite(sv) ? sv : 0;         // R2-2：畸形 score 不得变 NaN
    r.score=Number((baseScore+delta).toFixed(6));
    r.conceptBias=delta;
    r.conceptNames=Array.from(new Set(names));     // 审计字段，用 displayName
  }
  return out;
}
module.exports = { BIAS_CAP, biasFor, applyConceptBias, cuesOf };
