'use strict';
/** 离线日结钩子 v3 · 显式调用，不自动接管任何既有链路
 *  --auto-review 仍拒绝（审阅权在宿主）。
 *  第 9 条：data-dir / config 只走 resolvePaths，不再各自列候选。
 *  第 7 条：enabledAt 一次性不可变，0 / NaN / 未来 / 倒退一律拒绝。
 *  C-3：emit 是 async，必须 await，且打印 modelConsult 条数。 */
const fs = require('fs'), path = require('path');
const { resolveDataDir } = require('./resolvePaths');
const { emit } = require('../brain/concept/propose');
const { approved } = require('../brain/concept/review');

if (process.argv.includes('--auto-review')) {
  console.error('REFUSED: 概念审阅权在宿主，不允许自动通过'); process.exit(2);
}
const argVal = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i+1] : null; };

(async () => {
  const dir = resolveDataDir(argVal('--data-dir'));
  if (!dir || !fs.existsSync(path.join(dir, 'events'))) {
    console.error('DATA-DIR-NOT-FOUND: 未找到含 events/ 的记忆目录。请显式传 --data-dir。');
    console.error('  未造目录、未写盘、未伪造事件。'); process.exit(2);
  }
  const enabledFile = path.join(dir, 'conceptEnabledAt.txt');
  let enabledAt;
  try {
    const raw = fs.readFileSync(enabledFile, 'utf8').trim();
    enabledAt = Number(raw);
    if (!Number.isFinite(enabledAt) || enabledAt <= 0 || enabledAt > Date.now()) throw new Error('bad');
  } catch (_) {
    if (fs.existsSync(enabledFile)) {
      console.error('ENABLED-AT-REJECTED: conceptEnabledAt.txt 内容非法（0 / NaN / 未来时间）。');
      console.error('  拒绝回填历史；未改动任何文件。'); process.exit(2);
    }
    enabledAt = Date.now();
    fs.writeFileSync(enabledFile, String(enabledAt)+'\n', 'utf8');
    console.log('INIT enabledAt='+enabledAt+'（此前 events 不回填）');
  }

  // provider 由宿主注入；不传即 cfg.enabled=false，行为等同无模型（P2-R3③）。
  let cfg = null, providers = null;
  const modPath = argVal('--provider-module') || process.env.PET_CONCEPT_PROVIDER_MODULE;
  if (modPath) {
    try {
      providers = require(path.resolve(modPath));
      cfg = { enabled:true };
      console.log('MODEL-CONSULT enabled（咨询支路），provider=host-provided');
    } catch (e) {
      console.error('PROVIDER-MODULE-FAILED: '+e.message); process.exit(2);
    }
  }
  // P3 有状态路由：从已落盘 modelTrace 回读成功率 EMA，注入 resolve（v2→full 唯一新增行）。
  let routing = null;
  try { routing = require('../brain/concept/routing').snapshot(dir); } catch (_) { routing = null; }
  const r = await emit(dir, { enabledAt, now:Date.now(), cfg, providers, routing });

  // 认知重评提案：只产提案，不直写状态；采纳走既有日结/③写入点
  let cs = [];
  try { cs = approved(dir); } catch (_) { cs = []; }
  let nRep = 0;
  try {
    const { propose: reappraise, emit: emitReappraisal } = require('../brain/concept/reappraisal');
    const evDir = path.join(dir, 'events');
    const last = fs.readdirSync(evDir).filter((f) => f.endsWith('.jsonl')).sort().slice(-1)[0];
    const ev = last ? fs.readFileSync(path.join(evDir, last), 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean)
      .filter((e) => Number(e.at) >= enabledAt) : [];
    const rows = [];
    for (const c of cs) for (const e of ev.slice(-8))
      rows.push(reappraise(c, { cues:e.cues||[], label:e.group||'', at:e.at }));
    nRep = emitReappraisal(dir, rows);
  } catch (_) { /* 读不到就 0 条，等同什么都没发生 */ }

  console.log('DAILY-CONCEPT-9X: 候选 '+r.all.length+' / 新提案 '+r.emitted.length+
    ' / 歧义问题 '+r.questions.length+' / 重评提案 '+nRep+' / 已生效概念 '+cs.length+
    ' / 模型咨询 '+r.modelConsult.length+' 条 → '+r.tracePath);
  r.all.forEach((p) => console.log('  ['+p.concept+'] conf='+p.confidence+
    ' 矛盾='+p.contradictionCount+' eligible='+!!p.eligible));
  r.questions.forEach((q) => console.log('  Q: '+q.text));
  console.log('NOTE: 提案需宿主审阅；模型咨询结果只进 modelTrace，不改变规则归纳产物。');
  try {
    const { adopt } = require('../brain/concept/adopt');
    console.log('ADOPT: 本次采纳重评提案 '+adopt(dir)+' 条（append-only，幂等）');
  } catch (_) { /* 采纳失败等同什么都没发生 */ }
})().catch((e) => { console.error('DAILY-CONCEPT-FAILED: '+e.message); process.exit(1); });
