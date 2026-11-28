#!/usr/bin/env node
'use strict';
/**
 * v0.8.2 装配冒烟（Linux 沙盒内假 Electron）
 * 真 require main.js（追加一次 registerIpc() 调用），清点 handler / listener，
 * 并真调用 opt:relations:view 验返回形状。不启窗口 / 不开端口 / 不跑定时器。
 * Windows 真 exe 在 Linux 起不来，这里只验「逻辑装配层」，动画真播放仍需本机冒烟。
 */
const path = require('path'), fs = require('fs'), os = require('os');
const Module = require('module');
const ROOT = (() => {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  return path.resolve(__dirname, '..');
})();
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };

const handled = [], listened = [], handlers = new Map();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke82-'));
const fakeElectron = {
  app: {
    getPath: () => tmpDir, setPath: () => {}, on: () => {}, quit: () => {},
    getVersion: () => '0.8.2', isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then: () => {} }),
    getAppPath: () => ROOT, getName: () => 'pet',
  },
  BrowserWindow: function () { return { loadFile: () => {}, on: () => {}, webContents: { send: () => {}, on: () => {} }, setBounds: () => {}, getBounds: () => ({ x: 0, y: 0, width: 200, height: 200 }), show: () => {}, hide: () => {}, isDestroyed: () => false }; },
  ipcMain: {
    handle: (name, fn) => { handled.push(name); handlers.set(name, fn); },
    on: (name, fn) => { listened.push(name); handlers.set('on:' + name, fn); },
  },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  Tray: function () { return { setToolTip: () => {}, setContextMenu: () => {}, on: () => {}, destroy: () => {} }; },
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({}), createEmpty: () => ({}) },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showMessageBox: async () => ({}) },
  shell: { openPath: async () => '' },
};

const origLoad = Module._load;
Module._load = function (request) { if (request === 'electron') return fakeElectron; return origLoad.apply(this, arguments); };

const mainPath = path.join(ROOT, 'main.js');
let err = null, exposed = {};
try {
  const saved = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tmpDir;
  process.env.PET_DATA_DIR = tmpDir;
  const src = fs.readFileSync(mainPath, 'utf8')
    + '\n\n/* SMOKE-82 */\ntry { registerIpc(); globalThis.__S82 = { relations81: typeof relations81 !== "undefined" ? relations81 : null, readV2M: typeof readV2M !== "undefined" ? readV2M : null, arousalSignals82: typeof arousalSignals82 !== "undefined" ? arousalSignals82 : null, relationsHooks82: typeof relationsHooks82 !== "undefined" ? relationsHooks82 : null }; } catch (e) { console.error("[smoke] " + e.message); }\n';
  const m = new Module(mainPath, module);
  m.filename = mainPath;
  m.paths = Module._nodeModulePaths(path.dirname(mainPath));
  m._compile(src, mainPath);
  exposed = globalThis.__S82 || {};
  if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved;
} catch (e) { err = e; }
Module._load = origLoad;

ok('E1 main.js 可加载（补丁无语法错）', !err, err && (err.stack || err.message).slice(0, 300));
ok('E2 registerIpc 注册了 handler', handled.length >= 20, 'handled=' + handled.length);
ok('E3 8.1 三个 handler 仍在', ['opt:anim:next', 'opt:relations:view', 'opt:relations:clear'].every((h) => handled.includes(h)));
ok('E4 既有 handler 未被破坏', handled.includes('config:get') && handled.includes('chat:send') && handled.includes('opt:test:run'));
ok('E5 无重复注册', handled.filter((h, i) => handled.indexOf(h) !== i).length === 0);
ok('E6 pet:state 监听仍在', listened.includes('pet:state'));
ok('E7 8.2 四模块在装配层可见',
  !!exposed.readV2M && !!exposed.arousalSignals82 && !!exposed.relationsHooks82 && !!exposed.relations81);

// 真调用 opt:relations:view：返回形状稳定、M 字段完整
if (handlers.has('opt:relations:view')) {
  let r = null, threw = false;
  try { r = handlers.get('opt:relations:view')(); } catch (_) { threw = true; }
  ok('E8 opt:relations:view 真调用不抛', !threw);
  ok('E9 返回含 M 与 pendingCount', !!r && r.ok === true && !!r.M && Number.isFinite(r.pendingCount), JSON.stringify(r && r.M));
}

// 真跑 arousalSignals82：形状稳定、值有界
if (exposed.arousalSignals82) {
  let s = null;
  try { s = exposed.arousalSignals82(Date.now()); } catch (_) {}
  ok('E10 arousalSignals82 四信号形状稳定',
    !!s && ['novelty', 'urgency', 'interruption', 'startle'].every((k) => Number.isFinite(s[k]) && s[k] >= 0 && s[k] <= 1),
    JSON.stringify(s));
}

// 真跑 readV2M.read 在装配上下文里
if (exposed.readV2M) {
  let r = null;
  try { r = exposed.readV2M.read({ memory: null, now: Date.now(), signals: { novelty: 0.6 }, M: exposed.relations81.view({ now: Date.now(), dir: tmpDir }).M }); } catch (_) {}
  ok('E11 装配层 (V,A,M) 读数可产出', !!r && !!r.axes && r.arousalIndependent === true);
}

ok('E12 补丁后 main.js 语法合法', (() => {
  const r = require('child_process').spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' });
  return r.status === 0;
})());

console.log('SMOKE-82: ' + pass + ' PASS / ' + fail + ' FAIL  handlers=' + handled.length + ' listeners=' + listened.length);
process.exit(fail > 0 ? 1 : 0);
