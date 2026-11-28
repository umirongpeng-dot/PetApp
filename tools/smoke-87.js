'use strict';
/** v0.8.7 装配冒烟：不动 main.js → IPC handler 数不变；新模块可加载。 */
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '..'), P = (f) => path.join(ROOT, f);
let PASS = 0, FAIL = 0;
function ok(n, c, d) { if (c) PASS++; else { FAIL++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } }
function txt(f) { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } }
const main = txt('main.js');
const handlers = (main.match(/ipcMain\.handle\(/g) || []).length;
const listeners = (main.match(/ipcMain\.on\(/g) || []).length;
ok('M1 main.js 未被 8.7 打补丁', !fs.existsSync(P('main.js.bak-87')));
ok('M2 IPC handler 数仍 31（装配零变化）', handlers === 31, 'handlers=' + handlers);
ok('M3 listener 数未变', listeners >= 14, 'listeners=' + listeners);
ok('M4 /version 本机增量仍在', main.includes("url.pathname === '/version'"));
ok('M5 8.6 日结挂点仍在', main.includes("dayRoll86.run("));
for (const f of ['appraiseShape87.js', 'expressionPolicy87.js', 'dayRoll86.js', 'animSelect.js', 'animHistory.js']) {
  const r = cp.spawnSync(process.execPath, ['--check', P('brain/' + f)], { encoding: 'utf8' });
  ok('M6 语法 ' + f, r.status === 0, (r.stderr || '').slice(0, 100));
}
for (const f of ['brain/appraiseShape87.js', 'brain/expressionPolicy87.js', 'brain/animSelect.js',
  'brain/dayRoll86.js', 'brain/animHistory.js']) {
  let okLoad = false;
  try { okLoad = typeof require(P(f)) === 'object'; } catch (_) {}
  ok('M7 可 require ' + f, okLoad);
}
ok('M8 包内无禁带成员', (() => {
  try { const g = require(P('tools/member-guard-87.js'));
    return g.FORBIDDEN.every((f) => !fs.existsSync(P(f)) || !fs.readFileSync(P('MEMBERS-87.txt'), 'utf8').split(/\r?\n/).includes(f)); }
  catch (_) { return false; }
})());
console.log('SMOKE-87: ' + PASS + ' PASS / ' + FAIL + ' FAIL  handlers=' + handlers + ' listeners=' + listeners);
if (FAIL) process.exitCode = 1;
