'use strict';
/*
 * 阶段 1 命令行入口（契约 v0.3.1 第 10 章约定命令）
 *   --selftest              跑全部启用包的单包隔离自测
 *   --pack <id>             单包自测
 *   --regression            全装回归（regression.jsonl + framework-probe.jsonl）
 *   --verify                28 条验收（E-01~E-28）
 *   --diag                  装载/跳过/warning 诊断
 *   --chat                  交互试聊（stdin / stdout，不写盘）
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const loader = require('./loader');
const index = require('./index');
const session = require('./session');

function jsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .filter((x) => x.trim() && !x.trim().startsWith('//'))
    .map((x) => JSON.parse(x));
}

function selftest() {
  const packs = loader.load(index.PACKS_DIR).packs;
  let total = 0, passed = 0, bad = 0;
  for (const p of packs) {
    const r = index.runIsolatedSelftest(p, (q, o) => index.answer(q, Object.assign({}, o, { packs: [p] })));
    total += r.expected; passed += r.pass;
    if (!r.ok) {
      bad++;
      console.log('  FAIL ' + p.id + ' (' + r.pass + '/' + r.expected + ') ' + JSON.stringify(r.fail));
    } else {
      console.log('  OK   ' + p.id + ' (' + r.pass + '/' + r.expected + ') 用例 ' + p.selftest.length + ' 条');
    }
  }
  console.log('---------- 单包隔离自测：包 ' + packs.length + ' 个，断言 ' + passed + '/' + total + '，失败包 ' + bad + ' ----------');
  process.exitCode = bad ? 1 : 0;
}

function packTest(id) {
  const d = path.join(index.PACKS_DIR, id);
  if (!fs.existsSync(d)) { console.log('找不到包：' + id); process.exitCode = 1; return; }
  const r = loader.loadOne(d);
  if (r.error) { console.log('装载失败：' + JSON.stringify(r)); process.exitCode = 1; return; }
  if (!r.pack.enabled) { console.log('包已 disabled：' + id); return; }
  const s = index.runIsolatedSelftest(r.pack, (q, o) => index.answer(q, Object.assign({}, o, { packs: [r.pack] })));
  console.log(JSON.stringify({ id, cases: r.pack.selftest.length, expected: s.expected, pass: s.pass, fail: s.fail }, null, 2));
  process.exitCode = s.ok ? 0 : 1;
}

function regression() {
  const packs = loader.load(index.PACKS_DIR).packs;
  const cases = jsonl(path.join(__dirname, 'regression.jsonl'))
    .concat(jsonl(path.join(__dirname, 'framework-probe.jsonl')));
  let pass = 0; const fail = [];
  cases.forEach((c, ci) => {
    const petId = '__reg__' + ci;
    session.clear(petId);
    const turns = c.turns || [{ q: c.q, expect: c.expect, text: c.text }];
    turns.forEach((t, ti) => {
      const r = index.answer(t.q, { petId, packs });
      if (t.expect == null) return;
      let ok;
      if (t.expect === 'ABSTAIN') ok = (r.ok === false);
      else if (String(t.expect).indexOf('ANY:') === 0) ok = (r.ok === true && r.source.split('/')[0] === String(t.expect).slice(4));
      else ok = (r.ok === true && r.source.split('/')[1] === t.expect);
      if (ok && t.text) ok = (r.ok === true && String(r.text).includes(t.text));
      if (ok) pass++; else fail.push({ case: ci, turn: ti, expect: t.expect, got: r.reason + '/' + r.source });
    });
  });
  // 顺序无关性（E-14 的全装版）
  const desc = loader.load(index.PACKS_DIR, { order: 'desc' }).packs;
  const q = '水壶有水垢怎么清？';
  const p1 = fresh(), p2 = fresh();
  const same = JSON.stringify(index.answer(q, { petId: p1, packs })) ===
               JSON.stringify(index.answer(q, { petId: p2, packs: desc }));
  if (same) pass++; else fail.push({ case: 'order', got: '两种枚举顺序结果不一致' });
  console.log('---------- 全装回归：' + pass + ' 通过 / ' + fail.length + ' 失败 ----------');
  for (const f of fail) console.log('  FAIL ' + JSON.stringify(f));
  process.exitCode = fail.length ? 1 : 0;
}
let _n = 0;
function fresh() { return 'cli-' + (++_n) + '-' + process.pid; }

function diag() {
  const d = index.getDiag();
  console.log('框架版本    : ' + d.framework);
  console.log('启用包      : ' + d.loaded.map((x) => x.id + '(' + x.rules + ' 规则/' + x.cancel + ' CANCEL)').join(', '));
  console.log('计数        : loaded=' + d.counts.loaded + ' skipped=' + d.counts.skipped + ' stale=' + d.counts.stale);
  console.log('跳过        : ' + (d.skipped.length ? d.skipped.map((s) => s.id + ':' + (s.error || s.reason)).join(', ') : '无'));
  console.log('warning     : ' + (d.warnings.length ? d.warnings.join(' | ') : '无'));
  console.log('风格轴      : 已映射 ' + (d.styleTraitsMapped || 0) + ' 个特质 id / 未映射已见 ' + (d.styleUnmappedSeen || []).length + ' 个');
  if ((d.styleUnmappedSeen || []).length) console.log('              ' + d.styleUnmappedSeen.join(', '));
  console.log('deps(仅登记): ' + d.loaded.filter((x) => x.deps.length).map((x) => x.id + '→' + x.deps.join('+')).join(', ') || '无');
  const orph = d.synonymOrphans || [];
  console.log('同义词孤立键: ' + (orph.length ? orph.join(', ') : '无') + '  （可见不拒装，左侧规范词须出现在 WHEN.any）');
}

function chat() {
  const packs = loader.load(index.PACKS_DIR).packs;
  const petId = 'chat-' + process.pid;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '你 > ' });
  console.log('桌宠专家层 · 交互试聊（/重载 /诊断 /退出；未命中一律弃权，不兜底）');
  rl.prompt();
  rl.on('line', (line) => {
    const q = line.trim();
    if (q === '/退出' || q === '/exit') { rl.close(); return; }
    if (q === '/重载' || q === '/reload') {
      const r = index.reload();
      console.log('小专 > 重新扫描完成，已加载 ' + r.loaded + ' 个包，跳过 ' + r.skipped + ' 个。');
      rl.prompt(); return;
    }
    if (q === '/诊断' || q === '/diag') { diag(); rl.prompt(); return; }
    if (!q) { rl.prompt(); return; }
    const r = index.answer(q, { petId, packs });
    if (r.ok) console.log('小专 > ' + r.text + '   [' + r.source + ']');
    else console.log('小专 > （弃权，交回本地模型）   [' + r.reason + ']');
    rl.prompt();
  });
}

function main() {
  const a = process.argv.slice(2);
  if (a.indexOf('--verify') >= 0) { const r = require('./verify').run(); process.exitCode = r.fail ? 1 : 0; return; }
  if (a.indexOf('--audit') >= 0) { const r = require('./audit').run(); process.exitCode = r.fail ? 1 : 0; return; }
  if (a.indexOf('--pets') >= 0) { const r = index.simulatePets(); console.log(JSON.stringify(r, null, 2)); process.exitCode = r.ok ? 0 : 1; return; }
  if (a.indexOf('--selftest') >= 0) return selftest();
  if (a.indexOf('--pack') >= 0) return packTest(a[a.indexOf('--pack') + 1] || '');
  if (a.indexOf('--regression') >= 0) return regression();
  if (a.indexOf('--diag') >= 0) return diag();
  if (a.indexOf('--chat') >= 0) return chat();
  console.log('用法：node brain/expert/cli.js --selftest | --pack <id> | --regression | --verify | --audit | --pets | --diag | --chat');
}

main();
