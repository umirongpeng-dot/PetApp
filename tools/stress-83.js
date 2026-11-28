#!/usr/bin/env node
'use strict';
/**
 * v0.8.3 压测：多轮确定性 / 五态降级网格 / 补丁幂等/回滚 / CRLF
 *   node tools/stress-83.js --rounds=20
 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const A = process.argv.slice(2);
const rounds = Number((A.find((x) => x.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
const ROOT = (() => { const c = process.cwd(); return fs.existsSync(path.join(c, 'main.js')) ? c : path.resolve(__dirname, '..'); })();
const M = (f) => require(path.join(ROOT, 'brain', f));
let P = 0, F = 0;
const t = (n, c, d) => { if (c) P++; else { F++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'str83-'));

const MB = M('metaBase.js'), BG = M('brainGrowth.js'), SE = M('subEmotions.js'), HB = M('heartbeat.js');

// 1. 多轮确定性：δ / fold / match / heartbeat 同输入同结果
for (let i = 0; i < rounds; i++) {
  const now = 1700000000000 + i * 60000;
  const delta = { positivity: (i % 5 - 2) * 0.05, warmth: (i % 3 - 1) * 0.05 };
  const w1 = BG.applyDelta(BG.G0, delta), w2 = BG.applyDelta(BG.G0, delta);
  t('S1.' + i + ' applyDelta 确定性', JSON.stringify(w1) === JSON.stringify(w2));
  const ids = ['talkative', 'taciturn', 'forgiving', 'vindictive', '心胸狭窄'];
  t('S2.' + i + ' mapFrom 确定性', JSON.stringify(MB.mapFrom(ids)) === JSON.stringify(MB.mapFrom(ids)));
  const d = tmp();
  HB.touch(d, { pid: process.pid, at: now, brainId: 'b1' });
  t('S3.' + i + ' heartbeat 确定性', HB.inspect(d, { now: now + 1000 }).alive === true);
}
t('S4 δ 网格有界', (() => { for (let i = -25; i <= 25; i++) { const w = BG.applyDelta(BG.G0, { positivity: i / 100 }); if (w.positivity < BG.W_MIN || w.positivity > BG.W_MAX) return false; } return true; })());
t('S5 match 网格不抛', (() => { const d = tmp(); for (let v = -10; v <= 10; v++) for (let a = -10; a <= 10; a++) { SE.match(v / 10, a / 10, '生气', d); } return true; })());

// 2. 降级网格（同步部分：全零 / 非法 / 超幅逐条拒）。
//    ★ 真五态（含端点 stub / 超时 / 非法 JSON / 不写盘逐字节比对）在 check-83 里
//      异步真跑；这里不假装在同步脚本里验过 async 分支。
const d5 = tmp();
const snapshot0 = BG.load(d5);
for (let i = 0; i < rounds; i++) {
  const cases = [
    BG.validateDelta({ delta: {} }),
    BG.validateDelta({ delta: { positivity: 0.26 + (i % 5) * 0.2 } }),
    BG.validateDelta(null),
  ];
  t('S6.' + i + ' 全零/超幅/非法逐条拒', cases.every((v) => v.ok === false));
}
t('S7 多轮校验后默认表仍为 template', BG.load(d5).meta.source === snapshot0.meta.source);
t('S8 纯校验不产生 growth.json', !fs.existsSync(path.join(d5, BG.GROWTH_FILE)));

// 3. 换脑重放：不同 brainId 各自可重放，基不随脑变
const d6 = tmp();
const b1 = MB.writeAssets(d6, ['talkative', 'taciturn'], { brainId: 'b1', now: 1 });
const b2 = MB.writeAssets(d6, ['talkative', 'taciturn'], { brainId: 'b2', now: 2 });
t('S9 基表跨脑不变量', JSON.stringify(b1.payload.base) === JSON.stringify(b2.payload.base));
t('S10 brainId 随换脑变', b1.payload.meta.brainId === 'b1' && b2.payload.meta.brainId === 'b2');

// 4. relations unknown 无版本继承（8.3 落真 brainId 后旧账不误伤）
const rel = M('relations.js');
const d7 = tmp();
rel.open({ aboutKey: '旧账', brainId: 'unknown', at: 1000, valence: -0.4 }, d7);
const vb1 = rel.view({ now: 2000, brainId: 'b_new', dir: d7 });
const vunk = rel.view({ now: 2000, brainId: 'unknown', dir: d7 });
t('S11 unknown 旧账在新脑下不降权', Math.abs(vb1.warmth - vunk.warmth) < 0.0001,
  'new=' + vb1.warmth + ' unknown=' + vunk.warmth);

// 5. 补丁幂等 / 回滚 / 再打 / CRLF
const apply = path.join(ROOT, 'tools/apply-83.js');
if (fs.existsSync(apply)) {
  const mk = (crlf) => {
    const w = tmp(), app = path.join(w, 'app');
    for (const dir of ['brain', 'tools']) fs.mkdirSync(path.join(app, dir), { recursive: true });
    const seed = (f, s) => fs.writeFileSync(path.join(app, f), crlf ? s.replace(/\n/g, '\r\n') : s, 'utf8');
    seed('main.js', "const derived = require('./brain/derived');\nfunction loadConfig(){}\nfunction saveConfig(){}\nconst config={};\nlet DATA_DIR='.';\nconst TRAITS=[];\n");
    seed('preload.js', "  relationsClear: () => ipcRenderer.invoke('opt:relations:clear'),\n");
    seed('tools/migrate-data.js', "/* v0.8.2 */\n// 运行态锁：桌宠在跑时禁止 --apply（内存态会在下一次 save() 全量倒灌磁盘）。\n// 迁移脚本只动磁盘，不持有 Electron 进程；检测到锁文件即拒绝，绝不静默成功。\nconst LOCK82 = path.join(require('os').tmpdir(), 'pet-running.lock');\nif (APPLY && fs.existsSync(LOCK82)) {\n  console.error('x');\n  process.exit(1);\n}\nconst STAMP82 = 'v0.8.0-migrated';\nlet ROOT='.';\n/* v0.8.1 */\nconst CANDIDATES = [];\n");
    seed('tools/check-82.js', "  ok('E2 migrate --apply 有运行态锁拒绝', /pet-running\\.lock/.test(mig) && /process\\.exit\\(1\\)/.test(mig));\n");
    seed('brain/derived.js', " *   3 新词有影响力：量化轨由「代码查封闭档位表」拿到系数，阈值仍是纯函数常量\n");
    seed('brain/animHistory.js', "      about: String(x.M.about || '').slice(0, 60),\n");
    seed('brain/relations.js', "    const w = String(r.brainId || 'unknown') === brainId ? 1 : KAPPA;\n");
    seed('tools/apply-memory-fix.js', " * 前置：已打过记忆库 v0.6.0（本机通常还打过 UI v0.5.5 / 三档位 v0.7.0）。\n    \"// 刻意放在注释**之后**：三档位 v0.7.0 的补丁新串以这行注释结尾，\\n\" +\n");
    seed('tools/verify-memory-fix-addon.js', " *   · 静态：导出行不动（保护三档位 v0.7.0 锚点）/ --no-reproof\n");
    for (const f of ['metaBase.js', 'brainGrowth.js', 'subEmotions.js', 'heartbeat.js'])
      fs.copyFileSync(path.join(ROOT, 'brain', f), path.join(app, 'brain', f));
    fs.copyFileSync(apply, path.join(app, 'tools/apply-83.js'));
    return app;
  };
  const run = (app, args) => cp.spawnSync(process.execPath, [path.join(app, 'tools/apply-83.js')].concat(args),
    { cwd: app, encoding: 'utf8', timeout: 30000 });
  for (const crlf of [false, true]) {
    const app = mk(crlf);
    const r1 = run(app, []), r2 = run(app, []), r3 = run(app, ['--revert']), r4 = run(app, []);
    const tag = crlf ? 'CRLF' : 'LF';
    t('S12 ' + tag + ' 首次 apply 成功', r1.status === 0 && /OK=/.test(r1.stdout), (r1.stderr || '').slice(0, 90));
    t('S13 ' + tag + ' 二次 apply 全 SKIP（幂等）', /OK=0 SKIP=/.test(r2.stdout), (r2.stdout.match(/^summary.*$/m) || [''])[0]);
    t('S14 ' + tag + ' revert 可执行', r3.status === 0);
    t('S15 ' + tag + ' revert 后可再打', r4.status === 0);
    t('S16 ' + tag + ' 落盘保持原风格', fs.readFileSync(path.join(app, 'main.js'), 'utf8').includes('\r\n') === crlf);
  }
}

console.log('STRESS-83: ' + P + ' PASS / ' + F + ' FAIL  rounds=' + rounds);
process.exit(F > 0 ? 1 : 0);
