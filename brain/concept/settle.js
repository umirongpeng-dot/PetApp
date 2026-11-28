'use strict';
/** P17-R2 调度契约 · answer → cluster → adopt → 末尾单 induce
 *  契约引用：5-4 / P17-R2 / 11.3 / C-9 / D2。
 *  basedOn 在重算时按 baseVersion 重新解析为当日最新证据基线，非静态快照；
 *  差异记入 modelTrace（由 modelChannel 写）。 */
const fs = require('fs'), path = require('path');
const ledger = require('./ledger');
const consumers = require('./consumers');
const { induce } = require('./propose');
const { current, revisionOf, supersede } = require('./revision');
const CURSOR = 'conceptSettleCursor.jsonl';
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };
const ORDER = { answer:0, cluster:1, adopt:2 };

function settle(dir, opts) {
  const o = opts || {}, now = o.now || Date.now();
  const evDir = path.join(dir,'events');
  if (!fs.existsSync(evDir)) fs.mkdirSync(evDir, { recursive:true });
  const done = new Set(rd(path.join(dir, CURSOR)).map((x)=>x.ledger+'#'+x.baseVersion));
  const rows = ledger.readAllSorted(dir).filter((r)=>!done.has(r.ledger+'#'+r.baseVersion));
  // 定序：同 baseVersion 内按 answer → cluster → adopt；跨账按 baseVersion 全局单调
  rows.sort((a,b)=>(a.baseVersion-b.baseVersion) || ((ORDER[a.ledger]??9)-(ORDER[b.ledger]??9)));
  const pf = path.join(dir,'conceptProposals.jsonl');
  const before = fs.existsSync(pf) ? fs.readFileSync(pf,'utf8') : '';
  const ctx = {
    dir,
    currentRevision: (key) => current(dir, key)
  };
  for (const r of rows) {
    // S5：consumer 写失败时**不标 cursor**，下次 settle 可重试，避免静默丢裁决。
    const okc = r.ledger === 'answer' ? consumers.answerConsumer(r, ctx)
              : r.ledger === 'cluster' ? consumers.clusterConsumer(r, ctx)
              : r.ledger === 'adopt' ? consumers.adoptConsumer(r, ctx) : true;
    if (okc === false) continue;
    try { fs.appendFileSync(path.join(dir, CURSOR),
      JSON.stringify({ ledger:r.ledger, baseVersion:r.baseVersion, at:now })+'\n','utf8'); }
    catch (_) { /* cursor 写失败：不中断其余账，下次会重跑 */ }
  }
  // consumer 只 append 账/事件，不产 proposal（D4 无孤儿产物）
  const noOrphan = consumers.assertNoProposal(dir, before);
  // 末尾单次 induce：按当日最新基线重算（含同日 answer / cluster 变更）
  const enabledFile = path.join(dir,'conceptEnabledAt.txt');
  // V1.0：opts.enabledAt 优先；缺失/非法时不再静默 []，显式 ENABLED-REQUIRED 退出。
  // 与 daily-concept 第 7 条守卫对齐：0 / NaN / 负数 / 未来一律拒绝，不静默回填。
  let enabledAt = Number(o.enabledAt);
  if (!Number.isFinite(enabledAt) || enabledAt <= 0 || enabledAt > now) enabledAt = 0;
  if (!enabledAt) {
    try { const v = Number(fs.readFileSync(enabledFile,'utf8').trim());
      if (Number.isFinite(v) && v > 0 && v <= now) enabledAt = v; } catch (_) { enabledAt = 0; }
  }
  const computedFrom = { daySeq: ledger.dayKey(now),
    baseVersions: rows.map((r)=>r.baseVersion), consumers:['answer','cluster','adopt'] };
  if (!enabledAt) {
    return { ok:false, reason:'ENABLED-REQUIRED', proposals:[],
      consumed: rows.length, computedFrom, noOrphan, assertSingleInduce: false };
  }
  const proposals = induce(dir, { enabledAt, now, cfg:o.cfg });
  return { ok:true, consumed: rows.length, proposals, computedFrom, noOrphan,
    assertSingleInduce: true };
}
module.exports = { settle, CURSOR, ORDER, rd };
