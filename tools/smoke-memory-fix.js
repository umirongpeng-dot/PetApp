#!/usr/bin/env node
'use strict';
/*
 * 记忆库修订 v0.6.1 · 装配冒烟
 * 不装真 Electron 也能加载补丁后的 main.js，验证顶层装配 / IPC /
 * 档位闸门（若已装 v0.7.0）/ 回归真跑通。
 */
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-smoke-'));
process.env.LOCALAPPDATA = dir;

const noop = () => {};
class FakeWin {
  constructor() {
    this.webContents = new Proxy({ send: noop, on: noop, isDestroyed: () => false, openDevTools: noop },
      { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)) });
    this.isDestroyed = () => false;
    return new Proxy(this, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)) });
  }
  loadFile() {} on() {} show() {} hide() {} focus() {} close() {} setBounds() {}
  getBounds() { return { x: 0, y: 0, width: 320, height: 320 }; }
  setAlwaysOnTop() {} setIgnoreMouseEvents() {} setSkipTaskbar() {} isVisible() { return false; } setPosition() {}
}
const handlers = {};
const fakeElectron = {
  app: { getPath: () => dir, setPath: noop, whenReady: () => Promise.resolve(), on: noop, quit: noop,
    getVersion: () => '0.0.0', isPackaged: false, requestSingleInstanceLock: () => true,
    getName: () => 'StandalonePet', getLocale: () => 'zh-CN', dock: { hide: noop } },
  BrowserWindow: Object.assign(FakeWin, { getAllWindows: () => [], fromWebContents: () => null }),
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on: noop, removeHandler: noop },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [], on: noop },
  Tray: class { constructor() {} setToolTip() {} setContextMenu() {} on() {} destroy() {} setIgnoreDoubleClickEvents() {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: noop },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }), createFromBuffer: () => ({ isEmpty: () => true }) },
  dialog: { showErrorBox: noop, showMessageBox: () => Promise.resolve({ response: 0 }), showOpenDialog: () => Promise.resolve({ canceled: true }) },
  shell: { openExternal: noop, openPath: noop },
  globalShortcut: { register: noop, unregisterAll: noop }, powerMonitor: { on: noop },
  clipboard: { writeText: noop }, nativeTheme: { on: noop },
};
const fakeHttp = { createServer: () => ({ on: noop, listen: noop, close: noop, address: () => ({ port: 7340 }) }) };
const orig = Module._load;
Module._load = function (req) {
  if (req === 'electron') return fakeElectron;
  if (req === 'node:http' || req === 'http') return fakeHttp;
  return orig.apply(this, arguments);
};
process.on('uncaughtException', (e) => { console.log('UNCAUGHT:', e.message); process.exit(2); });
process.on('unhandledRejection', (e) => { console.log('REJECT:', e && e.message); process.exit(3); });

(async () => {
  let bad = 0;
  const check = (n, c, x) => { console.log((c ? '  OK   ' : '  FAIL ') + n + (x ? '  ' + x : '')); if (!c) bad++; };
  try {
    require(path.join(ROOT, 'main.js'));
    check('补丁后 main.js 顶层装配无引用错误', true);
  } catch (e) { console.log('LOAD FAIL:', e.stack); process.exit(1); }
  await new Promise((r) => setTimeout(r, 1000));
  check('whenReady 启动路径未抛异常', true);
  check('IPC handler 注册数 > 20', Object.keys(handlers).length > 20, '实际 ' + Object.keys(handlers).length);

  try {
    const sem = require(path.join(ROOT, 'brain', 'memory_semantics.js'));
    check('consistencyCheck 仍导出', typeof sem.consistencyCheck === 'function');
    check('callLocal 仍导出（回归直调依赖）', typeof sem.callLocal === 'function');
    // 真造一个 Memory 并校验
    const { Memory } = require(path.join(ROOT, 'brain', 'memory.js'));
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-smoke-mem-'));
    const m = new Memory({ dir: d, indexDir: path.join(d, 'index'), diaryDir: path.join(d, 'diary'), now: () => 1700000000000 });
    m.addEvent({ text: '事实', kind: 'fact', source: 'host', at: 1700000000000 });
    m.syncIndexSnapshot();
    const r = sem.consistencyCheck(m);
    check('装配态 consistencyCheck 返回 ok + compared', r.ok === true && r.compared.length >= 2,
      JSON.stringify(r.diffs));
    fs.rmSync(d, { recursive: true, force: true });
  } catch (e) { check('装配态语义层无异常', false, e.message); }

  const h = handlers['opt:test:run'];
  if (!h) { console.log('FAIL: opt:test:run 未注册'); process.exit(1); }
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  if (/verify-offline/.test(mainSrc)) {
    const good = await h({}, 'verify-offline');
    check('opt:test:run("verify-offline") 真跑通', good.ok === true &&
      /\d+ PASS\s*\/\s*0 FAIL/.test(String(good.output || '')),
      String(good.output || '').trim().split('\n').slice(-1)[0]);
  } else {
    console.log('  INFO  未装 UI v0.5.3：未放行 verify-offline，跳过该断言');
  }
  const badId = await h({}, 'not-a-real-test');
  check('非法测试 id 仍被拒绝', badId.ok === false);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(bad === 0 ? '\nALL OK' : '\n' + bad + ' FAILED');
  process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('SMOKE ERROR', e); process.exit(1); });
