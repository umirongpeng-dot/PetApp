'use strict';
/** P12-R3 簇执行端 · 观察→簇→概念三层身份
 *  契约引用：P12-R3 / 5-3 / C-13 / P4 / P5(边界：分组入口迁移归 10.x)。
 *  冷启动：每观察自成一簇；日结按 Jaccard 产 merge/split 提案；宿主裁决后执行。
 *  clusterId = sha(最终成员 evidenceIds 并集)，路径只记 mergedFrom，不进 id。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };
const DEFAULT_THRESHOLD = 0.6;

/** 身份由最终成员集合决定（交换律：{A,B,C} 任意合并顺序同 id）。 */
function clusterIdOf(memberIds) {
  return sha(JSON.stringify((memberIds||[]).slice().sort())).slice(0, 20);
}
function jaccard(a, b) {
  const A = new Set(a||[]), B = new Set(b||[]); if (!A.size && !B.size) return 0;
  let inter=0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
function signatureOf(e) {
  return [].concat(e.positive||[], e.negative||[], e.contradiction||[]).map(String).sort();
}
/** 初始簇：每观察自成一簇。不假装有先验分组。 */
function initialClusters(events) {
  return (events||[]).filter((e)=>e && e.id).map((e)=>({
    clusterId: clusterIdOf([e.id]), members:[e.id], provenance:e.group||'',
    signature: signatureOf(e)
  }));
}
/** 日结聚合动力：只比当日新增簇 vs 现存簇（O(N·M)，非全量 O(N²)）。 */
function proposeMerges(fresh, existing, threshold) {
  const t = Number.isFinite(threshold) ? threshold : DEFAULT_THRESHOLD, out=[];
  const fl = (fresh||[]).filter(Boolean), ex = (existing||[]).filter(Boolean);
  for (const a of fl) for (const b of ex) {
    if (a.clusterId === b.clusterId) continue;
    const sim = jaccard(a.signature, b.signature);
    if (sim >= t) out.push({ type:'merge', a:a.clusterId, b:b.clusterId,
      similarity:Number(sim.toFixed(4)), reason:'jaccard>=threshold', autoExecute:false });
  }
  // V1.0：补 fresh×fresh 提案；同样只进裁决账，绝不自动执行（宿主 approve 才生效）。
  for (let i=0; i<fl.length; i++) for (let j=i+1; j<fl.length; j++) {
    const a=fl[i], b=fl[j];
    if (!a.clusterId || !b.clusterId || a.clusterId === b.clusterId) continue;
    const sim = jaccard(a.signature, b.signature);
    if (sim >= t) out.push({ type:'merge', a:a.clusterId, b:b.clusterId,
      similarity:Number(sim.toFixed(4)), reason:'fresh×fresh jaccard>=threshold', autoExecute:false });
  }
  return out;
}
/** 执行 merge：新 id 由并集决定；旧簇只记 mergedInto 审计。 */
function executeMerge(dir, a, b) {
  const rows = rd(path.join(dir,'clusters.jsonl'));
  // 新-2：a/b 必须是 clusters.jsonl 里**已登记的 final 簇**（event-level clusterId），
  // 拒绝 group 名等任意字符串。否则成员会退化成 ['g1','g2']，身份变成 group-level hash，
  // 与「clusterId 由最终成员 evidenceIds 并集决定」契约不符。
  // V1.0：复用 resolveClusterIds 的链式 finalOf（A→B→C 取 C），消除只看一层的重复实现；
  // fa===fb 说明裁决已执行过，拒绝重复落账（幂等）。
  const chain = resolveClusterIds(dir);
  const finalOf = (id) => {
    const f = chain.finalOf(id);
    return rows.some((x) => x.clusterId === f && x.kind !== 'mergedInto' && Array.isArray(x.members)) ? f : null;
  };
  const fa = finalOf(a), fb = finalOf(b);
  if (!fa || !fb || fa === fb) return null;
  const ca = rows.filter((x)=>x.clusterId===fa && x.kind!=='mergedInto').slice(-1)[0];
  const cb = rows.filter((x)=>x.clusterId===fb && x.kind!=='mergedInto').slice(-1)[0];
  const members = Array.from(new Set([].concat(ca.members||[], cb.members||[]))).sort();
  const newId = clusterIdOf(members);
  const f = path.join(dir,'clusters.jsonl');
  fs.appendFileSync(f, JSON.stringify({ clusterId:newId, members, kind:'merge',
    mergedFrom:[fa,fb], mergedInto:null, at:Date.now() })+'\n','utf8');
  for (const old of [fa,fb]) fs.appendFileSync(f, JSON.stringify({
    clusterId:old, kind:'mergedInto', mergedInto:newId, at:Date.now() })+'\n','utf8');
  return newId;
}
/** split：各产新 id + splitFrom，不复用旧 id。 */
function executeSplit(dir, oldId, groups) {
  const out=[];
  for (const g of (groups||[])) {
    const id=clusterIdOf(g);
    fs.appendFileSync(path.join(dir,'clusters.jsonl'), JSON.stringify({
      clusterId:id, members:g.slice().sort(), kind:'split', splitFrom:oldId, at:Date.now() })+'\n','utf8');
    out.push(id);
  }
  return out;
}
/**
 * 断-2 接线：把 clusters.jsonl 里**宿主已 approve 的 merge 裁决**解析成
 * 「eventId / group → 最终 clusterId」映射，供 induce 按簇归桶。
 * 边界：只消费裁决账，**不自动产 merge 提案**（proposeMerges 仍是工具函数）；
 * P5 分组入口自动迁移归 10.x，9.x 不碰。
 * mergedInto 链支持链式合并，finalOf 取最终 id（C-13：路径只审计）。
 */
function resolveClusterIds(dir) {
  const rows = rd(path.join(dir, 'clusters.jsonl'));
  const into = {};
  for (const r of rows) if (r.kind === 'mergedInto' && r.mergedInto) into[r.clusterId] = r.mergedInto;
  const finalOf = (id) => {
    let x = id; const seen = new Set();
    while (into[x] && !seen.has(x)) { seen.add(x); x = into[x]; }
    return x;
  };
  const map = {};
  for (const r of rows) {
    if (!Array.isArray(r.members)) continue;
    const cid = finalOf(r.clusterId);
    for (const m of r.members) map[String(m)] = cid;
  }
  return { map, finalOf, rows };
}
module.exports = { DEFAULT_THRESHOLD, clusterIdOf, jaccard, signatureOf,
  initialClusters, proposeMerges, executeMerge, executeSplit, resolveClusterIds, sha, rd };
