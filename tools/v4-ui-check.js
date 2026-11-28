'use strict';
/* V4.0 UI 修复契约测试：圆点与缩放 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + ' :: ' + e.message); fail++; }
}
const ok = (v, m) => { if (!v) throw new Error(m); };
const html = R('renderer/index.html');
const css = R('renderer/style.css');
const js = R('renderer/renderer.js');
const main = R('main.js');

t('1 圆点元素已移除', () => {
  ok(!/class="gaze-eye/.test(html), 'HTML 仍有 gaze-eye span');
  ok(!/id="gazeLayer"[^>]*>[^<]*<span/.test(html), 'gazeLayer 仍有子元素');
  ok(/id="gazeLayer" aria-hidden="true"><\/div>/.test(html), 'gazeLayer 应为空容器');
});
t('2 圆点样式已移除', () => {
  ok(!/\.gaze-eye\s*\{/.test(css), 'CSS 仍有 .gaze-eye 规则');
  ok(!/\.active\s+\.gaze-eye/.test(css), 'CSS 仍有 active 圆点规则');
  ok(/#gazeLayer\s*\{/.test(css), '保留 #gazeLayer 容器规则（契约）');
});
t('3 不上屏但视线仍上报', () => {
  ok(!/gazeLayer\.querySelectorAll\('\.gaze-eye'\)/.test(js), '仍在写圆点位置');
  ok(/petApi\.reportState\(\{ gaze:/.test(js), '仍应上报 gaze 供 jointAttention');
});
t('4 尺寸锁死（V9 稳定架构）', () => {
  // V9.0：窗口尺寸完全锁死（resizable:false + min=max），杜绝"移动变大"；
  // 改大小只走面板 config:set。这是 V3 被验证过的稳定做法。
  ok(/^\s*resizable:\s*false/m.test(main), '窗口应禁用系统 resize');
  ok(/win\.setResizable\(false\)/.test(main), '应显式 setResizable(false)');
  ok(/win\.setMinimumSize\(width, height\)/.test(main), '缺少 min 锁定');
  ok(/win\.setMaximumSize\(width, height\)/.test(main), '缺少 max 锁定');
  ok(!/win\.setAspectRatio/.test(main), '仍有 setAspectRatio');
  ok(!/ipcMain\.on\('pet:resize'/.test(main), '不应有自定义 resize IPC');
});
t('5 物理帧容差看门狗 + 边界巡检', () => {
  const physics = main.slice(main.indexOf('function physicsTick'), main.indexOf('function startHttpServer'));
  ok(!/s\.width\s*=/.test(physics), 'physicsTick 仍在改尺寸');
  ok(!/s\.height\s*=/.test(physics), 'physicsTick 仍在改尺寸');
  ok(/guard0\.width !== s\.width/.test(physics), '缺少零容差看门狗');
  ok(/setMinimumSize\(s\.width, s\.height\)/.test(physics), '看门狗未重置 min/max（关键修复）');
  ok(/每帧边界巡检/.test(physics), '缺少每帧边界巡检');
  ok(/clampPosition\(s, b\.x, b\.y\)/.test(physics), '边界巡检未用 clampPosition');
});
t('6 无残留缩放手柄', () => {
  ok(!/id="resizeHandle"/.test(html), 'HTML 仍有缩放手柄');
  ok(!/#resizeHandle/.test(css), 'CSS 仍有手柄样式');
  ok(!/initResizeHandle/.test(js), 'renderer 仍有手柄逻辑');
  ok(!/petApi\.resize\(/.test(js), 'renderer 仍调用 resize');
  ok(!/isResizeEdge/.test(js), '仍有隐式边缘缩放判定');
});
t('7 退出仍保存配置', () => {
  ok(/app\.on\('before-quit'[\s\S]{0,600}saveConfig\(\)/.test(main), '退出未保存配置');
});

console.log('\n合计: ' + pass + ' PASS / ' + fail + ' FAIL （共 ' + (pass + fail) + ' 项）');
process.exit(fail ? 1 : 0);
