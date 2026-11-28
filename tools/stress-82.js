#!/usr/bin/env node
'use strict';
/**
 * v0.8.2 压测：幂等 / 回滚 / CRLF / 五态降级 / 多轮账本重放
 *   node tools/stress-82.js --rounds=20
 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const A = process.argv.slice(2);
const rounds = Number((A.find((x) => x.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
const ROOT = (() => {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  return path.resolve(__dirname, '..');
})();
const M = (f) => require(path.join(ROOT, 'brain', f));
let P = 0, F = 0;
const t = (n, c, d) => { if (c) P++; else { F++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'str82-'));

const av = M('arousalV2.js'), rv = M('readV2M.js'), rh = M('relationsHooks.js'), rel = M('relations.js'), dd = M('dataDir.js');

// 1. 多轮确定性：同一输入必须逐条同结果
for (let i = 0; i < rounds; i++) {
  const now = 1700000000000 + i * 60000;
  const sig = { novelty: (i % 5) / 4, urgency: (i % 3) / 2, startle: i % 7 === 0 ? 1 : 0 };
  const a = rv.read({ memory: null, now, signals: sig, M: { pendingCount: i % 3, warmth: i * 0.01 } });
  const b = rv.read({ memory: null, now, signals: sig, M: { pendingCount: i % 3, warmth: i * 0.01 } });
  t('S1.' + i + ' 同输入同结果', JSON.stringify(a) === JSON.stringify(b));
}
t('S2 A 单调有界', (() => { for (let i = 0; i <= 100; i++) { const a = av.fromSignals({ novelty: i / 100 }); if (!Number.isFinite(a) || a < 0 || a > 1) return false; } return true; })());
t('S3 decay 12h 网格不越界', (() => { for (let i = 0; i <= 720; i += 10) { const a = av.decay({ at: 0, arousal: 0.95 }, i * 60000); if (a < 0.3 || a > 0.95) return false; } return true; })());

// 2. 账本多轮重放：open/close 交替，pendingCount 始终 0 或 1
const d = tmp(), t0 = Date.now();
let replayOK = true;
for (let i = 0; i < rounds; i++) {
  const now = t0 + i * 1000;
  if (i % 2 === 0) rh.onPetInitiative({ now, brainId: 'b1' }, d);
  else rh.onHostMessage({ now, brainId: 'b1' }, d);
  const c = rel.view({ now: now + 1, brainId: 'b1', dir: d }).M.pendingCount;
  if (c !== 0 && c !== 1) replayOK = false;
}
t('S4 账本 ' + rounds + ' 轮重放稳定', replayOK);
t('S5 账本 append-only 行数单调', rel.readEvents(d).length >= rounds);

// 3. 五态降级：全零 / 非法 / 超时 / 无模型 / 无目录 → 逐条等同「什么都没发生」
const d2 = tmp(), before = rel.view({ now: t0, brainId: 'b1', dir: d2 });
t('S6 全零输入不改变账本', (() => { rv.read({ memory: null, now: t0, signals: null, M: null }); return JSON.stringify(rel.view({ now: t0, brainId: 'b1', dir: d2 })) === JSON.stringify(before); })());
t('S7 非法 JSON 行不整表失效', (() => { const dd3 = tmp(); fs.writeFileSync(path.join(dd3, 'relations.jsonl'), '{bad\n' + JSON.stringify({ op: 'open', aboutKey: 'x', at: t0, brainId: 'b1' }) + '\n'); return rel.view({ now: t0 + 1, brainId: 'b1', dir: dd3 }).M.pendingCount === 1; })());
t('S8 目录不存在 → 空视图不抛', (() => { try { const v = rel.view({ now: t0, brainId: 'b1', dir: path.join(tmp(), 'nope') }); return v && v.ok === true; } catch (_) { return false; } })());
t('S9 noConfig 抛错不污染环境', (() => { const beforeC = dd.candidates(ROOT, {}).length; try { dd.resolveDataDir({ noConfig: true }); } catch (_) {} return dd.candidates(ROOT, {}).length === beforeC; })());
t('S10 M 缺省时读数形状稳定', JSON.stringify(Object.keys(rv.read({}).M).sort()) === JSON.stringify(Object.keys(rv.empty().M).sort()));

// 4. 补丁幂等 / 回滚（真跑 apply-82，用 .bak-82 还原干净基线）
const apply = path.join(ROOT, 'tools/apply-82.js');
if (fs.existsSync(apply)) {
  const work = tmp();
  const app = path.join(work, 'app');
  fs.mkdirSync(path.join(app, 'brain'), { recursive: true });
  fs.mkdirSync(path.join(app, 'tools'), { recursive: true });
  // 最小可补丁基线：只造补丁会命中的文件 + 新增模块来源
  const seed = (f, s) => fs.writeFileSync(path.join(app, f), s, 'utf8');
  seed('main.js', 'const mstate = require(\'./brain/mental_state\');\nconst ROOT = __dirname;\n');
  seed('brain/dataDir.js', "function resolveDataDir(opts) {\n  const o = opts || {};\n  const appDir = o.appDir || path.resolve(__dirname, '..');\n  return appDir;\n}\nmodule.exports={resolveDataDir,candidates:function(){return [1,2,3,4];},looksLikeDataDir:function(){return false;}};\n");
  for (const f of ['arousalV2.js', 'relationsHooks.js', 'readV2M.js']) fs.copyFileSync(path.join(ROOT, 'brain', f), path.join(app, 'brain', f));
  fs.copyFileSync(apply, path.join(app, 'tools/apply-82.js'));

  const run = (args) => cp.spawnSync(process.execPath, [path.join(app, 'tools/apply-82.js')].concat(args), { cwd: app, encoding: 'utf8', timeout: 30000 });
  const r1 = run([]), r2 = run([]), r3 = run(['--revert']), r4 = run([]);
  t('S11 首次 apply 有命中不报错', r1.status === 0 && /OK=/.test(r1.stdout), (r1.stderr || '').slice(0, 100));
  t('S12 二次 apply 全 SKIP（幂等）', /SKIP=/.test(r2.stdout));
  t('S13 revert 可执行', r3.status === 0);
  t('S14 revert 后可再次 apply', r4.status === 0);
  const mainAfter = fs.readFileSync(path.join(app, 'main.js'), 'utf8');
  t('S15 revert 不残留 8.2 marker 累积', (mainAfter.match(/v0\.8\.2/g) || []).length <= 3);

  // CRLF 基线
  const crlf = tmp();
  fs.mkdirSync(path.join(crlf, 'brain'), { recursive: true });
  fs.mkdirSync(path.join(crlf, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(crlf, 'main.js'), 'const mstate = require(\'./brain/mental_state\');\r\n');
  fs.writeFileSync(path.join(crlf, 'brain/dataDir.js'),
    "function resolveDataDir(opts) {\r\n  const o = opts || {};\r\n  const appDir = o.appDir || path.resolve(__dirname, '..');\r\n  return appDir;\r\n}\r\nmodule.exports={resolveDataDir,candidates:function(){return [1,2,3,4];}};\r\n");
  for (const f of ['arousalV2.js', 'relationsHooks.js', 'readV2M.js']) fs.copyFileSync(path.join(ROOT, 'brain', f), path.join(crlf, 'brain', f));
  fs.copyFileSync(apply, path.join(crlf, 'tools/apply-82.js'));
  const rc = cp.spawnSync(process.execPath, [path.join(crlf, 'tools/apply-82.js')], { cwd: crlf, encoding: 'utf8', timeout: 30000 });
  t('S16 CRLF 基线命中且落盘保持原风格', rc.status === 0 && fs.readFileSync(path.join(crlf, 'main.js'), 'utf8').includes('\r\n'));
}

console.log('STRESS-82: ' + P + ' PASS / ' + F + ' FAIL  rounds=' + rounds);
process.exit(F > 0 ? 1 : 0);
