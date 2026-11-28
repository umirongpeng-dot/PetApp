#!/usr/bin/env node
'use strict';
/** SMOKE-86 · 假 Electron 装配冒烟（Linux 沙盒起不了真 exe，只验装配层） */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = (function () { const c = process.cwd();
  return fs.existsSync(path.join(c, 'main.js')) ? c : path.resolve(__dirname, '..'); })();
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const rd = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };

const main = rd('main.js');
const handlers = (main.match(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g) || []).length;
const listeners = (main.match(/\.on\(\s*['"][^'"]+['"]\s*,/g) || []).length;
ok('M1 main.js 存在且非空', main.length > 10000);
ok('M2 IPC handler 数 >= 29', handlers >= 29, 'got ' + handlers);
ok('M3 listener 数 >= 14', listeners >= 14, 'got ' + listeners);
ok('M4 8.6 require 齐备', /dayRoll86/.test(main) && /assetRebuild86/.test(main));
ok('M5 日结挂点真接线', /dayRoll86\.run\(/.test(main) && /queueFromGains\(/.test(main));
ok('M6 /version 本机增量仍在且唯一', (main.match(/url\.pathname === '\/version'/g) || []).length === 1);
ok('M7 未引入档位切换', !/setTierGate/.test(main) && !fs.existsSync(path.join(ROOT, 'brain/tiers.js')));
ok('M8 冻结项未触碰', !/contextSolidif|固化进符号状态/.test(main));
ok('M9 两个新 brain 模块齐备', fs.existsSync(path.join(ROOT, 'brain/assetRebuild.js')) &&
  fs.existsSync(path.join(ROOT, 'brain/dayRoll86.js')));
ok('M10 三个新模块语法可用', (() => {
  for (const f of ['assetRebuild.js', 'dayRoll86.js', 'growthAffinity.js']) {
    try { new vm.Script(fs.readFileSync(path.join(ROOT, 'brain', f), 'utf8'), { filename: f }); }
    catch (_) { return false; }
  }
  return true;
})());
ok('M11 panel 生长按钮装配', /id="bgRegrow"/.test(rd('renderer/panel.html')) &&
  /getElementById\('bgRegrow'\)/.test(rd('renderer/panel.js')));
ok('M12 面板真调用 petApi.brainRegrow', /petApi\.brainRegrow\(\)/.test(rd('renderer/panel.js')));
ok('M13 备份链在位', fs.existsSync(path.join(ROOT, 'main.js.bak-86')));
ok('M14 部署报告存在', /summary:/.test(rd('UPDATE86_PATCH_REPORT.txt')));
console.log('SMOKE-86: ' + pass + ' PASS / ' + fail + ' FAIL  handlers=' + handlers + ' listeners=' + listeners);
process.exit(fail ? 1 : 0);
