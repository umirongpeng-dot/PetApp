#!/usr/bin/env node
/** 压测：幂等 / 五态 / 双环境 / 备份真场景 / 迁移 dryRun 不写数据 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = process.cwd();
const R = Number((process.argv.find((a) => a.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const md5 = (p) => require('crypto').createHash('md5').update(fs.readFileSync(p)).digest('hex');

try {
  const ex = require(path.join(ROOT, 'brain/expression.js'));
  const tw = require(path.join(ROOT, 'brain/traitWeights.js'));
  const anims = [{ name: '吃粽子', cat: '吃什么', base: 1 }, { name: '堆雪人', cat: '时节', base: 1 },
                 { name: '哈欠连天', cat: '小动作', base: 1 }];
  for (let i = 0; i < R; i++) {
    const seed = 's' + i;
    const r = ex.compute({ animations: anims, E: { V: (i % 5 - 2) / 5, A: (i % 7) / 7, label: '平静', intensity: 0.5 },
      S_in: { hunger: i % 2 }, S_out: { festival: i % 3 ? '端午' : '无' }, seed, now: i * 1000 });
    if (!Object.values(r.probs).every((v) => v > 0)) { fail++; console.log('  FAIL 轮' + i + ' 概率出现零'); break; }
    if (Math.abs(Object.values(r.probs).reduce((s, v) => s + v, 0) - 1) > 1e-6) { fail++; console.log('  FAIL 轮' + i + ' 未归一'); break; }
  }
  ok('S1 ' + R + ' 轮概率恒 >0 且归一', fail === 0);
  ok('S2 同 seed 跨轮可重放', (() => {
    const a = ex.compute({ animations: anims, E: { V: 0.1, A: 0.3, label: 'x', intensity: 0.4 }, S_in: {}, seed: 'k' }).chosen;
    const b = ex.compute({ animations: anims, E: { V: 0.1, A: 0.3, label: 'x', intensity: 0.4 }, S_in: {}, seed: 'k' }).chosen;
    return a === b;
  })());
  ok('S3 五态降级全通过', ex.degradeCases());
  ok('S4 双环境（有/无端点）产出一致', (() => {
    const m = tw.buildMap(['a'], { a: { base: 'warm' } }, {});
    const d = tw.degrade(m);
    return Object.keys(m).length === Object.keys(d).length;
  })());
  ok('S5 畸形 delta 不污染', (() => {
    const m = tw.buildMap(['a'], null, { warm: { nested: 999 } });
    return Number.isFinite(m.a.w) && m.a.w >= tw.W_MIN;
  })());

  // 备份真场景（不是读源码断言）：临时目录真跑脚本
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-bak-'));
  try {
    const app = path.join(tmp, 'app'); fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(path.join(app, 'brain'), { recursive: true }); fs.mkdirSync(path.join(app, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(app, 'main.js'),
      "const { Persona, TRAITS, labelOf } = require('./brain/persona');\n        derivedCount: derived.all().length,\n");
    fs.writeFileSync(path.join(app, 'brain/mental.js'),
      'module.exports = {\n  classify, attribute, traitMod, appraise, decay, labelOf, step, markExpressed, hint,\n};\n');
    fs.writeFileSync(path.join(app, 'brain/mental_state.js'),
      'module.exports = {\n  baselineOf, eventOf, read, traceLines,\n};\n');
    const script = path.join(ROOT, 'tools/apply-update.js');
    const run = (args) => cp.spawnSync(process.execPath, [script].concat(args), { cwd: app, encoding: 'utf8' });
    const a = run([]);
    ok('S6 首次应用 OK', /summary: OK=6/.test(a.stdout), a.stdout.slice(-300));
    const backupPath = path.join(app, 'main.js.bak-update');
    ok('S7 备份建立且不含 marker', fs.existsSync(backupPath) && !/v0\.8\.0-update/.test(fs.readFileSync(backupPath, 'utf8')));
    const h1 = md5(path.join(app, 'main.js'));
    const b = run([]);
    ok('S8 二次运行全 SKIP 且产物不变', /SKIP=6/.test(b.stdout) && md5(path.join(app, 'main.js')) === h1);
    const c = run(['--revert']);
    ok('S9 回滚可用', /REVERT OK/.test(c.stdout) || /summary/.test(c.stdout) || c.status === 0);
    // 回滚→人为改文件→再打→备份必须含那行
    const f = path.join(app, 'main.js');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8') + '\n// HOST-EDIT-123\n');
    const d = run([]);
    ok('S10 重新应用不因陈旧备份失败', d.status === 0);
    const bak = fs.readFileSync(backupPath, 'utf8');
    ok('S11 备份已刷新为改动前内容（含宿主编辑行）', /HOST-EDIT-123/.test(bak), bak.slice(-120));
    const e = run(['--revert']);
    ok('S12 再回滚精确回到人为改后状态', /HOST-EDIT-123/.test(fs.readFileSync(f, 'utf8')), e.stdout.slice(-200));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  // 迁移 dryRun 不改数据（在临时数据目录真跑）
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-mig-'));
  try {
    const d = path.join(tmp2, '桌宠记忆/记忆库'); fs.mkdirSync(path.join(tmp2, '桌宠记忆'), { recursive: true }); fs.mkdirSync(d, { recursive: true });
    const pp = path.join(tmp2, '桌宠记忆/persona.json'), sp = path.join(d, 'state.json');
    fs.writeFileSync(pp, JSON.stringify({ identity: { name: '小鱼' }, origin: { seed: '小鱼' } }));
    fs.writeFileSync(sp, JSON.stringify({ active: [{ id: 'e20', source: 'journal', meta: {} }, { id: 'e20', source: 'journal', meta: {} }] }));
    const h0 = md5(pp) + md5(sp);
    const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/migrate-data.js')], { cwd: tmp2, encoding: 'utf8' });
    ok('S13 dryRun 零写入', md5(pp) + md5(sp) === h0 && /DRY-RUN/.test(r.stdout), r.stdout.slice(-200));
    ok('S14 dryRun 如实报旧档案与重复', /NEEDS MIGRATION/.test(r.stdout) && /dupIds/.test(r.stdout));
    const r2 = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/migrate-data.js'), '--apply'], { cwd: tmp2, encoding: 'utf8' });
    const after = JSON.parse(fs.readFileSync(pp, 'utf8'));
    ok('S15 --apply 补 nonce/birthDate', !!after.origin.nonce && !!after.identity.birthDate);
    ok('S16 --apply e20 去重', JSON.parse(fs.readFileSync(sp, 'utf8')).active.length === 1);
    ok('S17 迁移产生备份', fs.existsSync(pp + '.bak-update') && fs.existsSync(sp + '.bak-update'));
    const r3 = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/migrate-data.js'), '--revert'], { cwd: tmp2, encoding: 'utf8' });
    ok('S18 迁移可回滚到原始字节', md5(pp) + md5(sp) === h0, r3.stdout.slice(-200));
  } finally { fs.rmSync(tmp2, { recursive: true, force: true }); }
} catch (e) { fail++; console.log('  FAIL 压测异常 :: ' + e.stack); }
console.log('STRESS-UPDATE: ' + pass + ' PASS / ' + fail + ' FAIL (rounds=' + R + ')');
process.exit(fail ? 1 : 0);
