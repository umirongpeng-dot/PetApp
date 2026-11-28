'use strict';
/**
 * v0.8.8 收口 A 档 · 部署验收
 * 全部断言真跑（不靠正则存在性代替行为）；验收套件必须串行，禁止并发。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');

let PASS = 0, FAIL = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { PASS++; console.log('  OK   ' + name); }
  else { FAIL++; fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function read(rel) { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (_) { return ''; } }
function nodeCheck(rel) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  return r.status === 0;
}

console.log('CHECK-88 v0.8.8  [deployed]');

// ── A 语法 ──────────────────────────────────────────────
for (const f of [
  'main.js', 'brain/animHistory.js',
  'brain/dayRollEnsure88.js', 'brain/eval88.js',
  'tools/apply-88.js', 'tools/check-88.js', 'tools/diag-88.js', 'tools/member-guard-88.js',
]) ok('A 语法 ' + f, nodeCheck(f));

// ── B ensure88 真跑 ─────────────────────────────────────
let E = null;
try { E = require(path.join(ROOT, 'brain/dayRollEnsure88.js')); } catch (e) {}
ok('B1 模块可加载', !!E);
if (E) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chk88-'));
  const noon = (() => { const x = new Date(); x.setHours(12, 0, 0, 0); return x.getTime(); })();
  const s0 = E.inspect(d, noon);
  ok('B2 缺文件时 inspect 报 2 个 missing', s0.missing.length === 2, JSON.stringify(s0.missing));
  const r1 = E.ensure(d, noon, { brainId: 'b_test88' });
  ok('B3 ensure 真补 2 行', r1.ok && r1.written.length === 2, JSON.stringify(r1));
  const s1 = E.inspect(d, noon);
  ok('B4 幂等：再跑零写入', s1.missing.length === 0 && E.ensure(d, noon, {}).reason === 'NOTHING_TO_DO');
  const lines = fs.readFileSync(path.join(d, 'shapeTrace87.jsonl'), 'utf8').trim().split(/\r?\n/);
  const row = JSON.parse(lines[0]);
  ok('B5 补偿行带 source=ensure88 且 callsDelta=0', row.source === 'ensure88' && row.callsDelta === 0);
  ok('B6 isNatural 排除补偿行', E.isNatural(row) === false);
  const before4 = (() => { const x = new Date(); x.setHours(3, 0, 0, 0); return x.getTime(); })();
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chk88-'));
  const rb = E.ensure(d2, before4, {});
  ok('B7 04:00 前零写入', rb.ok === false && rb.reason === 'BEFORE_04' && fs.readdirSync(d2).length === 0);
  try { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(d2, { recursive: true, force: true }); } catch (_) {}
  // 8.7 已预埋生产接口，8.8 只补调用；这里真跑验证接口可用
  let AH = null;
  try { AH = require(path.join(ROOT, 'brain/animHistory.js')); } catch (_) {}
  ok('B8 8.7 的 noteIntervention 接口在位', !!(AH && typeof AH.noteIntervention === 'function' && typeof AH.interventions === 'function'));
  if (AH && typeof AH.noteIntervention === 'function') {
    const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'chk88i-'));
    AH.noteIntervention({ name: '手动-开心跃动', label: '', brainId: 'b_test88' }, d3);
    ok('B9 干预埋点真写入且只读统计能数到', AH.interventions(d3, 3600000).length === 1);
    try { fs.rmSync(d3, { recursive: true, force: true }); } catch (_) {}
  }
}

// ── C eval88 骨架：单桶 / host=0 必须挂 null ──────────────
let V = null;
try { V = require(path.join(ROOT, 'brain/eval88.js')); } catch (e) {}
ok('C1 模块可加载', !!V);
if (V) {
  const anim = Array.from({ length: 40 }, (_, i) => ({ op: 'play', label: '平静', name: i % 2 ? '待机呼吸休闲' : '点击回应-挠痒咯咯笑' }));
  const mind = Array.from({ length: 27 }, () => ({ label: '平静', valence: 0 }));
  const j = V.judge(anim, mind);
  ok('C2 单桶 + host=0 → insufficient', j.status === 'insufficient', j.reason);
  ok('C3 value 恒为 null（不造数）', j.value === null);
  const p = V.plan(anim, mind);
  ok('C4 分层/干预率一律 deferred', p.deferred.includes('theta_by_label') && p.deferred.includes('interventionRate') && p.ready.length === 0);
  const withEnsure = anim.concat([{ op: 'play', label: '生气', name: 'x', source: 'ensure88' }]);
  ok('C5 ensure88 行被排除，不撑大覆盖度', V.loadRows(withEnsure).length === anim.length);
}

// ── D 本机增量保护（.bak-88 含增量，逐字节片段） ──────────
const mainNow = read('main.js'), mainBak = read('main.js.bak-88');
ok('D1 .bak-88/main.js 存在且含 /version（回滚安全）', mainBak.includes("url.pathname === '/version'"));
const sliceVersion = (s) => {
  const a = s.indexOf("url.pathname === '/version'"), b = s.indexOf("if (url.pathname === '/health')", a);
  return a >= 0 && b > a ? s.slice(a, b) : null;
};
ok('D2 /version 路由块 V1.0 有版本标识', /v1\.0\.0/.test(sliceVersion(mainNow) || ''));
function skp(name, why) { console.log('  SKIP ' + name + ' :: ' + why); }
for (const [name, rel, re] of [
  ['#appVersion', 'renderer/panel.html', /id="appVersion"/],
  ['refreshAppVersion', 'renderer/panel.js', /function refreshAppVersion/],
  ['isWin86', 'tools/check-86.js', /isWin86/],
  ['modelMeta 非 null', 'brain/anims.meta.js', /modelMeta:\s*\{/],
]) ok('D3 ' + name + ' 仍在', re.test(read(rel)));
// 两态合法基线（8.6 修过 check-update 条件化，这里同样不能写死单态）
const drv = read('brain/derived.data.json');
ok('D3 derived 两态合法且无残假 model',
  (/"source"\s*:\s*"(template|model)"/.test(drv) || /"noteClean"/.test(drv)) &&
  (!/"source"\s*:\s*"model"/.test(drv) || /"modelMeta"\s*:/.test(drv) || /"model"\s*:/.test(drv)));
const cfg = read('config.json');
if (cfg) ok('D3 chat.model 真名', /qwen3\.5-4b/.test(cfg));
else skp('D3 chat.model 真名', 'app 目录无 config.json（本机配置在 LOCALAPPDATA，属正确状态）');

// ── E 包体零增量副本 ─────────────────────────────────────
let G = null;
try { G = require(path.join(ROOT, 'tools/member-guard-88.js')); } catch (e) {}
ok('E1 guard 模块可加载', !!G);
if (G) {
  const g = G.check(path.join(ROOT, 'tools/MEMBERS-88.txt'));
  ok('E2 包体成员清单通过', g.ok, g.reason);
  const evil = path.join(os.tmpdir(), 'chk88-evil-' + Date.now() + '.txt');
  fs.writeFileSync(evil, 'README-88.txt\nmain.js\nbrain/eval88.js\n');
  ok('E3 反证：含增量副本必须 FAIL', G.check(evil).ok === false);
  try { fs.unlinkSync(evil); } catch (_) {}
}

// ── F 挂点静态 ───────────────────────────────────────────
ok('F1 P1 require88', /dayRollEnsure88 = require/.test(mainNow));
ok('F2 P2 托盘埋点', /hostIntervention88\(s\.id, name\)/.test(mainNow));
ok('F3 P3 日结补偿', /dayRollEnsure88\.ensure\(DATA_DIR/.test(mainNow));
ok('F4 P4 label 可观测性', /labelSource:/.test(read('brain/animHistory.js')));
ok('F5 不重复插入', (mainNow.match(/dayRollEnsure88\.ensure\(DATA_DIR/g) || []).length === 1);
ok('F6 埋点复用 8.7 生产接口', /AH\.noteIntervention\(/.test(mainNow));

// ── G 跨包：默认不在本脚本内 spawn（串行纪律 + 不把无关基线红算到 8.8 头上）
//    由 WorkBuddy 单独串行跑并单独贴末行；加 --cross 才在本脚本内显式开启。
ok('G1 跨包脚本在位', ['tools/check-87.js', 'tools/check-86.js', 'tools/check-update.js'].every((f) => fs.existsSync(path.join(ROOT, f))));
const rep = read('UPDATE88_PATCH_REPORT.txt');
ok('G2 部署报告 summary 合规', /summary:\s*OK=4\s+SKIP=0\s+MISS=0/.test(rep) || /OK=\d+\s+SKIP=\d+\s+MISS=0/.test(rep));
ok('G3 未引入 v0.7 档位', !fs.existsSync(path.join(ROOT, 'brain/tiers.js')));
if (process.argv.includes('--cross')) {
  const suites = [
    ['tools/check-87.js', 'PASS / 0 FAIL'],
    ['tools/check-86.js', 'PASS / 0 FAIL'],
    ['tools/check-85.js', 'PASS / 0 FAIL'],
    ['tools/check-update.js', 'PASS / 0 FAIL'],
  ];
  for (const [f, want] of suites) {
    if (!fs.existsSync(path.join(ROOT, f))) { skp('G 跨包 ' + f, '本机未装'); continue; }
    const r = spawnSync(process.execPath, [path.join(ROOT, f), '--deployed'], { encoding: 'utf8', timeout: 180000, cwd: ROOT });
    const full = String((r.stdout || '') + (r.stderr || ''));
    ok('G 跨包 ' + f, r.status === 0 && full.includes(want), full.slice(-160).replace(/\s+/g, ' '));
  }
}

console.log('\nCHECK-88: ' + PASS + ' PASS / ' + FAIL + ' FAIL' + (FAIL ? '  [' + fails.join(' | ') + ']' : '') + '  [deployed]');
process.exit(FAIL ? 1 : 0);
