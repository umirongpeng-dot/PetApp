#!/usr/bin/env node
'use strict';
/**
 * v0.8.1 装配冒烟（Linux 沙盒内假 Electron）
 * 真 require main.js（用 Module._compile 追加一次 registerIpc() 调用），
 * 清点 ipcMain.handle 注册名。不启动窗口 / 不开 HTTP 端口 / 不跑 setInterval。
 * 注：Windows 真 exe 在 Linux 起不来，这里只验「逻辑装配层」。
 */
const path = require('path'), fs = require('fs'), os = require('os');
const Module = require('module');
const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };

const handled = [], listened = [];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke81-'));
const fakeElectron = {
  app: {
    getPath: (k) => (k === 'desktop' ? tmpDir : tmpDir),
    setPath: () => {}, on: () => {}, quit: () => {},
    getVersion: () => '0.8.1', isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then: () => {} }),     // ★ 不执行启动回调，避免开端口/定时器
    getAppPath: () => ROOT,getName: () => 'pet',
  },
  BrowserWindow: function () { return { loadFile: () => {}, on: () => {}, webContents: { send: () => {}, on: () => {} }, setBounds: () => {}, getBounds: () => ({ x: 0, y: 0, width: 200, height: 200 }), show: () => {}, hide: () => {}, isDestroyed: () => false }; },
  ipcMain: {
    handle: (name) => handled.push(name),
    on: (name) => listened.push(name),
  },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  Tray: function () { return { setToolTip: () => {}, setContextMenu: () => {}, on: () => {}, destroy: () => {} }; },
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({}), createEmpty: () => ({}) },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showMessageBox: async () => ({}) },
  shell: { openPath: async () => '' },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return origLoad.apply(this, arguments);
};

const mainPath = path.join(ROOT, 'main.js');
let err = null;
try {
  const env = Object.assign({}, process.env, { LOCALAPPDATA: tmpDir, PET_DATA_DIR: tmpDir });
  const saved = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tmpDir;
  const src = fs.readFileSync(mainPath, 'utf8')
    + '\n\n/* SMOKE-81 */\ntry { registerIpc(); } catch (e) { console.error("[smoke] registerIpc: " + e.message); }\n';
  const m = new Module(mainPath, module);
  m.filename = mainPath;
  m.paths = Module._nodeModulePaths(path.dirname(mainPath));
  m._compile(src, mainPath);
  if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved;
} catch (e) { err = e; }
Module._load = origLoad;

ok('E1 main.js 可加载', !err, err && (err.stack || err.message).slice(0, 260));
ok('E2 registerIpc 注册了 handler', handled.length >= 20, 'handled=' + handled.length);
ok('E3 opt:anim:next 已装配', handled.includes('opt:anim:next'));
ok('E4 opt:relations:view 已装配', handled.includes('opt:relations:view'));
ok('E5 opt:relations:clear 已装配', handled.includes('opt:relations:clear'));
ok('E6 既有 handler 未被破坏', handled.includes('config:get') && handled.includes('chat:send') && handled.includes('opt:test:run'));
ok('E7 三个新 handler 各注册一次',
  handled.filter((h) => h === 'opt:anim:next').length === 1 &&
  handled.filter((h) => h === 'opt:relations:view').length === 1 &&
  handled.filter((h) => h === 'opt:relations:clear').length === 1);
ok('E8 pet:state 监听仍在', listened.includes('pet:state'));
const dup = handled.filter((h, i) => handled.indexOf(h) !== i);
ok('E9 无重复注册', dup.length === 0, dup.slice(0, 5).join(','));
ok('E10 补丁后 main.js 语法合法', (() => {
  const r = require('child_process').spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' });
  return r.status === 0;
})());

console.log('SMOKE-81: ' + pass + ' PASS / ' + fail + ' FAIL  handlers=' + handled.length + ' listeners=' + listened.length);
if (fail) process.exit(1);
