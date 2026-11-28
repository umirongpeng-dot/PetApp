'use strict';
/** P17-R2 裁决账 · 全局单调递增 baseVersion（第 7 轮 11.3 落盘）
 *  契约引用：P17-R2 / 11.3 / C-9 / 5-4 / P18-R。
 *  硬纪律：conceptAnswers / clusterDecisions / modelAssessments 三本账
 *  **统一分配、统一比较** baseVersion；非每账独立版本号。
 *  daySeq = 日期 + '#' + baseVersion；跨账可排序，重算基线确定。 */
const fs = require('fs'), path = require('path');
const GLOBAL = 'conceptLedger.jsonl';
const LEDGERS = {
  answer: 'conceptAnswers.jsonl',
  cluster: 'clusterDecisions.jsonl',
  adopt: 'modelAssessments.jsonl'
};
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch(_){return [];} };
const dayKey = (ts) => { const d=new Date(ts),p=(n)=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); };

function lastVersion(dir) {
  // R2-4：全局单调必须取**所有合法行的最大值**，不能取末行——
  // 末行若被写成较小值/非数字，新号会倒退，settle 的跨账定序随即错乱。
  const rows = rd(path.join(dir, GLOBAL));
  let max = 0;
  for (const r of rows) {
    const v = Number(r.baseVersion);
    if (Number.isFinite(v) && v > 0 && v > max) max = v;
  }
  return max;
}
/** 全局单调：任何一本账 append 都从这里取号，跨账不重复、可比较。 */
function append(dir, kind, row, now) {
  if (!LEDGERS[kind]) throw new Error('UNKNOWN-LEDGER');
  const baseVersion = lastVersion(dir) + 1;
  const at = now || Date.now();
  const daySeq = dayKey(at) + '#' + baseVersion;
  const r = Object.assign({ baseVersion, daySeq, at, ledger: kind }, row);
  // V1.0：先占 GLOBAL 号，再写具体账。具体账写失败时号已保留但账无行，
  // 下次 lastVersion 会跳过该号，绝不重复发号（不静默吞失败）。
  fs.appendFileSync(path.join(dir, GLOBAL),
    JSON.stringify({ baseVersion, daySeq, at, ledger: kind })+'\n','utf8');
  try {
    fs.appendFileSync(path.join(dir, LEDGERS[kind]), JSON.stringify(r)+'\n','utf8');
  } catch (e) {
    const err = new Error('LEDGER-WRITE-FAILED: ' + String((e && e.message) || e));
    err.code = 'LEDGER-WRITE-FAILED'; err.baseVersion = baseVersion;
    throw err;
  }
  return r;
}
function readLedger(dir, kind) { return rd(path.join(dir, LEDGERS[kind])); }
/** 跨账按 baseVersion 全局排序（5-4 的定序基础）。 */
function readAllSorted(dir, kinds) {
  const out = [];
  for (const k of (kinds || Object.keys(LEDGERS))) {
    for (const r of readLedger(dir, k)) out.push(Object.assign({ _kind:k }, r));
  }
  return out.sort((a,b) => (a.baseVersion||0) - (b.baseVersion||0) || a.daySeq.localeCompare(b.daySeq));
}
module.exports = { GLOBAL, LEDGERS, lastVersion, append, readLedger, readAllSorted, dayKey, rd };
