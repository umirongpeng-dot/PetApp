'use strict';
/** v0.8.7 静态与部署完整性：dry-run 零写入、幂等、CRLF、回滚链。 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '..'), P = (f) => path.join(ROOT, f);
let PASS = 0, FAIL = 0;
function ok(n, c, d) { if (c) PASS++; else { FAIL++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } }
function has(f, s) { try { return fs.readFileSync(P(f), 'utf8').includes(s); } catch (_) { return false; } }
const md5 = (f) => { try { return require('crypto').createHash('md5').update(fs.readFileSync(P(f))).digest('hex'); } catch (_) { return ''; } };

ok('V1 两个新模块到位', fs.existsSync(P('brain/appraiseShape87.js')) && fs.existsSync(P('brain/expressionPolicy87.js')));
ok('V2 三处补丁落点齐', has('brain/dayRoll86.js', 'shape87 = appraiseShape87.settle') &&
  has('brain/animSelect.js', 'expressionPolicy87.refine') && has('brain/animHistory.js', 'function noteIntervention'));
ok('V3 包体成员清单无禁带项', (() => {
  try { const g = require(P('tools/member-guard-87.js'));
    const m = fs.readFileSync(P('MEMBERS-87.txt'), 'utf8').split(/\r?\n/);
    return g.FORBIDDEN.every((f) => !m.includes(f)); } catch (_) { return false; }
})());
ok('V4 --report 与无参数等价（8.5 口径不漂移）', (() => {
  const s = fs.readFileSync(P('tools/apply-87.js'), 'utf8');
  return !/if \(REPORT\)[\s\S]{0,80}return;/.test(s);
})());
ok('V5 --revert 保留新模块', has('tools/apply-87.js', 'new modules kept'));
ok('V6 探测式 skipIf 三处齐', ['shape87 = appraiseShape87.settle', 'expressionPolicy87.refine',
  'function noteIntervention'].every((s) => has('tools/apply-87.js', s)));

// 在隔离副本上真跑 dry-run / 幂等 / 回滚→再打
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ver87-')), app = path.join(d, 'app');
for (const x of ['brain', 'tools']) fs.mkdirSync(path.join(app, x), { recursive: true });
/* ★ 云端自查：首版复制的是【已打补丁】的当前文件，隔离副本一上来就 SKIP=3，
 *  V8「首次 apply OK=3」永远验不到。必须从 .bak-87 还原干净基线。 */
for (const f of ['dayRoll86.js', 'animSelect.js', 'animHistory.js']) {
  const bak = P('brain/' + f + '.bak-87');
  fs.copyFileSync(fs.existsSync(bak) ? bak : P('brain/' + f), path.join(app, 'brain', f));
}
for (const f of ['apply-87.js', 'check-87.js', 'member-guard-87.js', 'verify-87.js']) fs.copyFileSync(P('tools/' + f), path.join(app, 'tools', f));
fs.copyFileSync(P('MEMBERS-87.txt'), path.join(app, 'MEMBERS-87.txt'));
for (const f of ['appraiseShape87.js', 'expressionPolicy87.js', 'expression.js', 'anims.resolve.js',
  'relations.js', 'anims.meta.js', 'diaryDream.js', 'dataDir.js']) {  // ★ 不含 animHistory.js：它是补丁目标，会被当前已打补丁版覆盖干净基线
  if (fs.existsSync(P('brain/' + f))) fs.copyFileSync(P('brain/' + f), path.join(app, 'brain', f));
}
const run = (args) => cp.spawnSync(process.execPath, [path.join(app, 'tools/apply-87.js')].concat(args || []),
  { encoding: 'utf8', timeout: 120000, cwd: app });
const before = fs.readFileSync(path.join(app, 'brain/dayRoll86.js'), 'utf8');
const dry = run(['--dry-run']);
ok('V7 dry-run 零写入', dry.status === 0 && fs.readFileSync(path.join(app, 'brain/dayRoll86.js'), 'utf8') === before);
const a1 = run([]);
ok('V8 首次 apply OK=3', a1.status === 0 && /summary: OK=3 SKIP=0 MISS=0/.test(a1.stdout), a1.stdout.slice(-160));
const a2 = run([]);
ok('V9 幂等 SKIP=3', a2.status === 0 && /summary: OK=0 SKIP=3 MISS=0/.test(a2.stdout), a2.stdout.slice(-160));
const a3 = run(['--report']);
ok('V10 --report 与无参数等价', a3.status === 0 && /summary: OK=0 SKIP=3 MISS=0/.test(a3.stdout));
const patched = fs.readFileSync(path.join(app, 'brain/dayRoll86.js'), 'utf8');
const rv = run(['--revert']);
ok('V11 --revert 还原到打补丁前', rv.status === 0 && fs.readFileSync(path.join(app, 'brain/dayRoll86.js'), 'utf8') === before);
const a4 = run([]);
ok('V12 回滚后再打 md5 一致', a4.status === 0 && fs.readFileSync(path.join(app, 'brain/dayRoll86.js'), 'utf8') === patched);

// CRLF 基线：把三个文件整体转 CRLF，锚点应仍能命中（按归一化后找）
const cr = fs.mkdtempSync(path.join(os.tmpdir(), 'ver87cr-')), app2 = path.join(cr, 'app');
for (const x of ['brain', 'tools']) fs.mkdirSync(path.join(app2, x), { recursive: true });
for (const f of ['dayRoll86.js', 'animSelect.js', 'animHistory.js']) {
  const t = fs.readFileSync(P('brain/' + f + '.bak-87'), 'utf8').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(path.join(app2, 'brain', f), t, 'utf8');
}
for (const f of ['apply-87.js', 'check-87.js', 'member-guard-87.js']) fs.copyFileSync(P('tools/' + f), path.join(app2, 'tools', f));
fs.copyFileSync(P('MEMBERS-87.txt'), path.join(app2, 'MEMBERS-87.txt'));
const crRun = cp.spawnSync(process.execPath, [path.join(app2, 'tools/apply-87.js')],
  { encoding: 'utf8', timeout: 120000, cwd: app2 });
ok('V13 CRLF 基线 3 处 0 MISS', crRun.status === 0 && /summary: OK=3 SKIP=0 MISS=0/.test(crRun.stdout), crRun.stdout.slice(-160));
ok('V14 CRLF 落盘保持原风格', (() => {
  const t = fs.readFileSync(path.join(app2, 'brain/dayRoll86.js'), 'utf8');
  const crlf = (t.match(/\r\n/g) || []).length, lf = (t.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf;
})());

console.log('VERIFY-87: ' + PASS + ' PASS / ' + FAIL + ' FAIL');
if (FAIL) process.exitCode = 1;
