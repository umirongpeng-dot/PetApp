'use strict';
/** 命名 v3 · P16 命名质量分层 / 第 5 条 rename from 链连续
 *  契约引用：2-3 / P16 / 第 5 条 / D1-c / P2-R3① / A-01。
 *  autoName 仍返回 string（A-01 断言不挂未实现字段）；nameKind 由 nameKindOf 给出。
 *  描述性候选名 ≠ 词汇名 ≠ 宿主名，三者挂同一 conceptKey 的 alias。 */
const fs = require('fs'), path = require('path');
const rd = (f) => { try { return fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)
  .map((l)=>{try{return JSON.parse(l);}catch(_){return null;}}).filter(Boolean); } catch (_) { return []; } };

function autoName(positive, modelName) {
  if (modelName && typeof modelName === 'string' && modelName.trim()) return modelName.trim().slice(0,64);
  const p = (positive || []).filter(Boolean).map(String);
  if (!p.length) return '未命名概念';
  return (p.slice(0,3).join('·') + '类').slice(0,64);
}
/** P16：三类名的来源标记；不写进 autoName 返回值，避免破坏 A-01。 */
function nameKindOf(row) {
  if (!row) return 'descriptive-candidate';
  if (row.namedBy === 'host') return 'host';
  if (row.namedBy === 'model' || row.modelName) return 'lexical';
  // V1.0：propose.js 写 namedBy:'system'；displayName 与 concept 不同也不算 host 命名。
  if (row.namedBy === 'system') return 'descriptive-candidate';
  return 'descriptive-candidate';
}
/** 第 5 条：from 取上一条 to，A→B→C 审计链在 from 维度连续。 */
function rename(dir, id, newName, by) {
  const nf = path.join(dir, 'conceptRenames.jsonl');
  const cf = path.join(dir, 'concepts.jsonl');
  const pf = path.join(dir, 'conceptProposals.jsonl');
  const src = rd(cf).find((x)=>x.id===id) || rd(pf).find((x)=>x.id===id);
  if (!src) return { ok:false, reason:'概念不存在' };
  if (!newName || !String(newName).trim()) return { ok:false, reason:'新名为空' };
  const prev = rd(nf).filter((x)=>x.id===id && x.kind !== 'rename-alias');
  const from = prev.length ? prev[prev.length-1].to : src.concept;   // ★ 修第 5 条
  const aliases = Array.from(new Set([src.concept].concat(prev.map((x)=>x.to)).filter(Boolean)));
  const row = { id, from, to:String(newName).trim().slice(0,64), aliases,
    by:by||'host', namedBy:'host', at:Date.now(), kind:'rename' };
  fs.appendFileSync(nf, JSON.stringify(row)+'\n','utf8');
  return { ok:true, row, aliases: Array.from(new Set(aliases.concat(row.to))) };
}
/** V1.0：别名显式落盘（kind:'rename-alias'），供 displayName 读取，不改历史 rename。 */
function addAlias(dir, id, alias, by) {
  if (!id || !alias || !String(alias).trim()) return { ok:false, reason:'别名无效' };
  const f = path.join(dir,'conceptRenames.jsonl');
  const rows = rd(f);
  const prev = rows.filter((x)=>x.id===id && x.kind==='rename-alias').slice(-1)[0];
  const aliases = Array.from(new Set([].concat((prev && prev.aliases) || [], String(alias).trim().slice(0,64))));
  const row = { id, kind:'rename-alias', aliases, by:by||'host', at:Date.now() };
  fs.appendFileSync(f, JSON.stringify(row)+'\n','utf8');
  return { ok:true, row, aliases };
}
function displayName(dir, id, fallback) {
  const rows = rd(path.join(dir,'conceptRenames.jsonl')).filter((x)=>x.id===id);
  const renames = rows.filter((x)=>x.kind==='rename');
  if (renames.length) return renames[renames.length-1].to;
  // V1.0：别名也参与 displayName 读取（没有显式 rename 时取最近别名）。
  const aliasRows = rows.filter((x)=>x.kind==='rename-alias');
  if (aliasRows.length) {
    const a = aliasRows[aliasRows.length-1].aliases || [];
    if (a.length) return a[a.length-1];
  }
  return fallback;
}
module.exports = { autoName, rename, addAlias, displayName, nameKindOf };
