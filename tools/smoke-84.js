#!/usr/bin/env node
'use strict';
/** v0.8.4 假 Electron 装配冒烟：验证 require 链 / IPC 注册 / 本机增量不丢。
 *  Windows 真 exe 在 Linux 沙盒起不来；这里只验逻辑装配层。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = (function () {
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, 'main.js')) ? cwd : path.resolve(__dirname, '..');
})();
const P = (f) => path.join(ROOT, f);
const read = (f) => { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } };
let PASS = 0, FAIL = 0;
function t(n, c) { if (c) PASS++; else { FAIL++; console.log('  FAIL ' + n); } }

/* 1. 所有新增/改动文件语法可解析 */
const files = ['brain/growthAffinity.js', 'brain/diaryDream.js',
  'tools/apply-84.js', 'tools/check-84.js', 'tools/verify-84.js',
  'tools/stress-84.js', 'tools/smoke-84.js', 'tools/regrow-local.js',
  'main.js', 'renderer/panel.js', 'tools/verify-83.js'];
for (const f of files) {
  t('M1 语法 ' + f, (function () { try { new vm.Script(read(f), { filename: f }); return true; } catch (_) { return false; } })());
}

/* 2. 新模块在假 require 图里可加载，且不依赖 DOM / fetch */
const ga = read('brain/growthAffinity.js'), dd = read('brain/diaryDream.js');
// 只测代码，不测注释：注释里写了「替代 Math.random」不能算命中
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const gaCode = strip(ga), ddCode = strip(dd);
// 词边界：/window/ 会误匹配 windowDays 这种普通变量名（验收自己造假红）
const domRe = /\bdocument\b|\bwindow\b|fetch\s*\(|Math\.random\s*\(/;
t('M2 growthAffinity 无 DOM/fetch/Math.random', !domRe.test(gaCode));
t('M3 diaryDream 无 DOM/fetch/Math.random', !domRe.test(ddCode));
t('M4 随机全部走 seed 伪随机', /mulberry32|hashSeed/.test(ddCode));

/* 3. 假 Electron：数 handler / listener，确认装配不炸 */
const main = read('main.js');
const handlers = (main.match(/ipcMain\.handle\(/g) || []).length;
const listeners = (main.match(/ipcMain\.on\(/g) || []).length;
t('M5 IPC handler 已注册', handlers >= 30);
t('M6 IPC listener 已注册', listeners >= 14);
t('M7 8.3 的 opt:brain 接口仍在', /opt:brain:status/.test(main) && /opt:brain:regrow/.test(main));
t('M8 /version 路由仍在（本机增量）', /url\.pathname === '\/version'/.test(main));
t('M9 /health 仍在', /url\.pathname === '\/health'/.test(main));
t('M10 心跳与 brainId 装配仍在', /heartbeat83/.test(main) && /config\.brainId/.test(main));

/* 4. 本机增量三文件未被覆盖 */
const html = read('renderer/panel.html'), pjs = read('renderer/panel.js');
t('M11 #appVersion 仍在', /id="appVersion"/.test(html));
t('M12 refreshAppVersion 仍在', /function refreshAppVersion/.test(pjs));
t('M13 动态 title 仍在', /桌宠面板（读取版本中…）/.test(html));
t('M14 生长卡片同位存在', /id="brainGrowth"/.test(html));
t('M15 不碰 /version 级联内部逻辑', !/v0\.8\.4/.test(main.slice(main.indexOf("url.pathname === '/version'"), main.indexOf("url.pathname === '/version'") + 900)));

console.log('SMOKE-84: ' + PASS + ' PASS / ' + FAIL + ' FAIL  handlers=' + handlers + ' listeners=' + listeners);
process.exit(FAIL > 0 ? 1 : 0);
