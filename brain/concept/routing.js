'use strict';
/** P3 有状态路由 · 从已落盘 modelTrace 回读成功率 EMA
 *  契约引用：P3 / 2-7 / C-1 / 第 4 条 / P13-R。
 *  纯函数 + 只读盘；不新增出站、不改预算。未注入时 modelChannel 行为与 v2 一致。 */
const fs = require('fs'), path = require('path');
const ALPHA = 0.3, DEFAULT = 0.5;
function readTrace(dir) {
  try { return fs.readFileSync(path.join(dir,'modelTrace.jsonl'),'utf8').split(/\r?\n/)
    .filter(Boolean).map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); }
  catch (_) { return []; }
}
/** 按 provider 累计 EMA；成功 = ok && !degraded 且非 blocked。 */
function emaByProvider(dir) {
  const out = {};
  for (const t of readTrace(dir)) {
    const k = t.provider || t.channel || 'rules';
    if (!(k in out)) out[k] = DEFAULT;
    const success = (t.ok === true && t.decision !== 'blocked' && t.degraded !== true) ? 1 : 0;
    out[k] = Number((ALPHA * success + (1 - ALPHA) * out[k]).toFixed(4));
  }
  return out;
}
/** 日结注入的快照；case memory 即 modelTrace 本身，不另立账。 */
function snapshot(dir, now) {
  const rows = readTrace(dir);
  return { at: now || Date.now(), traceLines: rows.length,
    ema: emaByProvider(dir), skipRemote: false,
    note: 'P3：成功率 EMA 回读；budget 仍由 outboundAllowed per-day 读盘控制' };
}
module.exports = { ALPHA, DEFAULT, readTrace, emaByProvider, snapshot };
