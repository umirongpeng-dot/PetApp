'use strict';
/* V5.0 三问题修复契约测试 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function t(n, fn) { try { fn(); console.log('PASS  ' + n); pass++; } catch (e) { console.log('FAIL  ' + n + ' :: ' + e.message); fail++; } }
const ok = (v, m) => { if (!v) throw new Error(m); };
const main = R('main.js'), js = R('renderer/renderer.js'), lm = R('tools/local-model-manager.js');

t('1 窗口尺寸锁死（V9 架构）', () => {
  ok(/^\s*resizable:\s*false/m.test(main), '窗口应禁用系统 resize');
  ok(/win\.setMinimumSize\(width, height\)/.test(main), '缺少 min 锁定');
  ok(/win\.setMaximumSize\(width, height\)/.test(main), '缺少 max 锁定');
  ok(!/win\.setAspectRatio/.test(main), '仍有 setAspectRatio');
  ok(!/ipcMain\.on\('pet:resize'/.test(main), '不应有自定义 resize IPC');
  ok(/每帧边界巡检/.test(main), '缺少每帧边界巡检');
});
t('2 checkSize 不引发位置弹回', () => {
  const i = main.indexOf("ipcMain.on('pet:check-size'");
  const seg = main.slice(i, main.indexOf("ipcMain.on('pet:drag-start'"));
  ok(!/^\s*s\.win\.setBounds/m.test(seg), 'check-size 仍调用 setBounds 改位置');
  ok(!/clampPosition/.test(seg), 'check-size 仍做 clamp 导致连点弹回');
});
t('3 点击并发闸门', () => {
  ok(/let clickBusy = false/.test(js), '缺少 clickBusy 标志');
  ok(/if \(now - lastClickAt < 320\)[\s\S]{0,80}doWhisper/.test(js), '双击判定被闸门挡住');
  ok(/if \(clickBusy\) return/.test(js), '缺少并发拦截');
  ok(/clickBusy = true;[\s\S]{0,120}clickBusy = false/.test(js), '闸门未复位');
});
t('4 llama-server single-flight', () => {
  ok(/const _flights = new Map\(\)/.test(lm), '缺少 flight 表');
  ok(/function singleFlight\(key, fn\)/.test(lm), '缺少 singleFlight');
  ok(/if \(_flights\.has\(key\)\) return _flights\.get\(key\)/.test(lm), '未复用在途 Promise');
  ok(/ensureConnected: _ensureLocked/.test(lm), 'ensureConnected 未加锁导出');
  ok(/switchModel: _switchLocked/.test(lm), 'switchModel 未加锁导出');
  ok(/singleFlight\('ensure', \(\) => ensureConnected/.test(lm), 'chat 未走锁');
});
t('5 无死锁风险（内层不重复上锁）', () => {
  const fn = lm.slice(lm.indexOf('async function ensureConnected'), lm.indexOf('async function chat'));
  ok(!/singleFlight/.test(fn), 'ensureConnected 内部误加锁会死锁');
});

console.log('\n合计: ' + pass + ' PASS / ' + fail + ' FAIL （共 ' + (pass + fail) + ' 项）');
process.exit(fail ? 1 : 0);
