#!/usr/bin/env node
'use strict';
/** v0.8.1 压测：路径四场景（真 spawn）、幂等/回滚 ×3、CRLF、多轮 fuzz */
const path = require('path'), fs = require('fs'), os = require('os'), cp = require('child_process'), crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..');
const A = process.argv.slice(2);
const ROUNDS = Number((A.find((x) => x.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 's81-'));
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, fs.readFileSync(src));   // 不带元数据，避开权限复制失败
}
const PATCHED = ['main.js', 'preload.js', 'renderer/renderer.js', 'brain/proposals.js',
  'tools/migrate-data.js', 'tools/verify-update.js'];
const NEWBRAIN = ['brain/dataDir.js', 'brain/relations.js', 'brain/anims.resolve.js',
  'brain/animHistory.js', 'brain/animSelect.js', 'brain/expression.js', 'brain/anims.meta.js',
  'brain/traitWeights.js'];
const NEWTOOLS = ['tools/apply-81.js', 'tools/check-81.js', 'tools/verify-81.js',
  'tools/stress-81.js', 'tools/smoke-81.js', 'tools/webm-names-81.json'];
function makeApp() {
  const d = tmp(), app = path.join(d, 'app');
  const all = new Set(PATCHED.concat(NEWBRAIN).concat(NEWTOOLS)
    .concat(['brain/mental.js', 'brain/mental_state.js', 'brain/proposals.js']));
  for (const f of all) if (fs.existsSync(path.join(ROOT, f))) copyFile(path.join(ROOT, f), path.join(app, f));
  // ★ 在「已打过 8.1」的目录里跑时，用 .bak-81 把 6 个文件还原成干净基线，
  //   否则第一次 apply 全 SKIP，压测验的就不是「全新部署」。
  for (const f of PATCHED) {
    const b = path.join(ROOT, f + '.bak-81');
    if (fs.existsSync(b)) copyFile(b, path.join(app, f));
  }
  return app;
}
function makeData() {
  const d = tmp();
  fs.mkdirSync(path.join(d, '记忆库'), { recursive: true });
  fs.writeFileSync(path.join(d, 'persona.json'), JSON.stringify({ origin: { seed: 'x' }, ledger: [] }));
  fs.writeFileSync(path.join(d, '记忆库', 'state.json'), JSON.stringify({ active: [], forgetting: [] }));
  return d;
}

// ── 1 路径四场景：真 spawn migrate-data.js，不读源码断言 ──────────
const dataDir = makeData();
const script = path.join(ROOT, 'tools', 'migrate-data.js');
const cwds = [ROOT, os.tmpdir(), path.join(os.tmpdir(), 'any-cwd-81')];
try { fs.mkdirSync(cwds[2], { recursive: true }); } catch (_) {}
const reports = [];
for (const cwd of cwds) {
  const r = cp.spawnSync(process.execPath, [script, '--dry-run'], {
    encoding: 'utf8', cwd,
    env: Object.assign({}, process.env, { PET_DATA_DIR: dataDir }),
  });
  reports.push((r.stdout || '').trim());
  ok('S1 cwd=' + path.basename(cwd) + ' dry-run 成功', r.status === 0 && /MIGRATION REPORT/.test(r.stdout || ''),
    'status=' + r.status + ' ' + (r.stderr || '').slice(0, 160));
}
ok('S2 三个 cwd 报告逐字一致', reports[0] === reports[1] && reports[1] === reports[2],
  reports.map((r) => r.split('\n')[1]).join(' | '));
ok('S3 dry-run 确实读到真实数据', /persona:/.test(reports[0]) && /state:/.test(reports[0]));

const badDir = path.join(tmp(), '__does_not_exist__');
const bad = cp.spawnSync(process.execPath, [script, '--apply'], {
  encoding: 'utf8', cwd: ROOT,
  env: Object.assign({}, process.env, { PET_DATA_DIR: badDir }),
});
ok('S4 数据目录不存在必须报错退出（不再假 APPLIED）',
  bad.status !== 0 && /缺少必需文件|未找到/.test((bad.stdout || '') + (bad.stderr || '')),
  'status=' + bad.status + ' out=' + ((bad.stdout || '') + (bad.stderr || '')).slice(-180));
ok('S5 报错时不得出现 APPLIED', !/APPLIED/.test(bad.stdout || ''));

// ── 2 幂等 / 回滚 ×3 ────────────────────────────────────────────
const app = makeApp();
const run = (args) => cp.spawnSync(process.execPath, [path.join(app, 'tools', 'apply-81.js')].concat(args),
  { encoding: 'utf8', cwd: app });
const r1 = run(['--apply']);
ok('S6 全新基线 apply 全 OK', /OK=11/.test(r1.stdout || '') && /MISS=0/.test(r1.stdout || ''), (r1.stdout || '').slice(-260));
const hashes1 = PATCHED.map((f) => md5(path.join(app, f))).join('|');
const r2 = run(['--apply']);
ok('S7 二次运行全 SKIP', /OK=0/.test(r2.stdout || '') && /SKIP=11/.test(r2.stdout || ''), (r2.stdout || '').slice(-220));
ok('S8 二次运行产物不变', PATCHED.map((f) => md5(path.join(app, f))).join('|') === hashes1);
const rv = run(['--revert']);
ok('S9 revert 恢复未打补丁基线', rv.status === 0 && !fs.readFileSync(path.join(app, 'main.js'), 'utf8').includes('opt:anim:next'));
const r3 = run(['--apply']);
ok('S10 revert 后再打 OK=11', /OK=11/.test(r3.stdout || ''), (r3.stdout || '').slice(-200));
ok('S11 回滚→再打产物哈希一致', PATCHED.map((f) => md5(path.join(app, f))).join('|') === hashes1);

let stable = true;
for (let i = 0; i < 3; i++) {
  run(['--revert']); run(['--apply']);
  if (PATCHED.map((f) => md5(path.join(app, f))).join('|') !== hashes1) stable = false;
}
ok('S12 回滚/再打 ×3 哈希稳定', stable);

// ── 3 备份「本次有 OK 才刷新」真场景 ────────────────────────────
const app2 = makeApp();
const run2 = (args) => cp.spawnSync(process.execPath, [path.join(app2, 'tools', 'apply-81.js')].concat(args),
  { encoding: 'utf8', cwd: app2 });
run2(['--apply']);
const mf = path.join(app2, 'main.js');
const bakHash = md5(mf + '.bak-81');            // 首轮备份 = 干净基线
run2(['--revert']);
fs.appendFileSync(mf, '\n// host-local-edit-81\n');   // 宿主在回滚后手动改文件
run2(['--apply']);                                    // 再打：备份必须刷新为「改动前」
const bak2 = fs.readFileSync(mf + '.bak-81', 'utf8');
ok('S13 备份不含本次 marker', !bak2.includes('opt:anim:next'));
ok('S14 备份确实被刷新（不是陈旧 bak）', md5(mf + '.bak-81') !== bakHash);
ok('S15 补丁仍在', fs.readFileSync(mf, 'utf8').includes('opt:anim:next'));
run2(['--revert']);
const restored = fs.readFileSync(mf, 'utf8');
ok('S16 再回滚精确回到宿主改动后的文件', restored.includes('// host-local-edit-81') && !restored.includes('opt:anim:next'));

// ── 4 CRLF 基线 ────────────────────────────────────────────────
const app3 = makeApp();
for (const f of PATCHED) {
  const p = path.join(app3, f);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\n/g, '\r\n'));
}
const rc = cp.spawnSync(process.execPath, [path.join(app3, 'tools', 'apply-81.js'), '--apply'],
  { encoding: 'utf8', cwd: app3 });
ok('S17 CRLF 基线 11 处全命中', /OK=11/.test(rc.stdout || '') && /MISS=0/.test(rc.stdout || ''), (rc.stdout || '').slice(-220));
ok('S18 CRLF 落盘保持原风格', fs.readFileSync(path.join(app3, 'main.js'), 'utf8').includes('\r\n'));
const chk = cp.spawnSync(process.execPath, [path.join(app3, 'tools', 'check-81.js'), '--deployed'],
  { encoding: 'utf8', cwd: app3 });
ok('S19 CRLF 基线部署验收全绿', chk.status === 0 && /0 FAIL/.test(chk.stdout || ''), (chk.stdout || '').slice(-200));

// ── 5 多轮 fuzz（含多轮数档位）──────────────────────────────────
let crashes = 0;
const sel = require(path.join(ROOT, 'brain', 'animSelect.js'));
const names = require('./webm-names-81.json').names;
const META = require(path.join(ROOT, 'brain', 'anims.meta.js'));
for (let i = 0; i < ROUNDS; i++) {
  try {
    sel.select({
      realNames: names, meta: META, dir: tmp(), now: Date.now() + i * 1000,
      E: { V: Math.sin(i), A: Math.abs(Math.cos(i)), label: '平静', intensity: (i % 10) / 10 },
      S_in: { hunger: (i % 4) / 3 }, S_out: { festival: i % 2 ? '端午' : '' },
      seed: 'stress-' + i, brainId: 'b' + (i % 2),
    });
  } catch (_) { crashes++; }
}
ok('S20 ' + ROUNDS + ' 轮 fuzz 零异常', crashes === 0, String(crashes));

console.log('STRESS-81: ' + pass + ' PASS / ' + fail + ' FAIL  rounds=' + ROUNDS);
if (fail) process.exit(1);
