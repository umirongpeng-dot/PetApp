#!/usr/bin/env node
'use strict';
/**
 * v0.8.3 装配冒烟（Linux 沙盒内假 Electron）
 * 真 require main.js（追加一次 registerIpc()），清点 handler 并真调用
 * opt:brain:status。不启窗口 / 不开端口 / 不跑定时器。
 * Windows 真 exe 在 Linux 起不来，这里只验「逻辑装配层」。
 */
const path = require('path'), fs = require('fs'), os = require('os');
const Module = require('module');
const ROOT = (() => { const c = process.cwd(); return fs.existsSync(path.join(c, 'main.js')) ? c : path.resolve(__dirname, '..'); })();
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };

const handled = [], listened = [], handlers = new Map();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke83-'));
const fakeElectron = {
  app: {
    getPath: () => tmpDir, setPath: () => {}, on: () => {}, quit: () => {},
    getVersion: () => '0.8.3', isPackaged: false,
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
    + '\n\n/* SMOKE-83 */\ntry { registerIpc(); globalThis.__S83 = { bg: typeof brainGrowth83 !== "undefined" ? brainGrowth83 : null, mb: typeof metaBase83 !== "undefined" ? metaBase83 : null, se: typeof subEmotions83 !== "undefined" ? subEmotions83 : null, hb: typeof heartbeat83 !== "undefined" ? heartbeat83 : null, readV2M: typeof readV2M !== "undefined" ? readV2M : null }; } catch (e) { console.error("[smoke] " + e.message); }\n';
  const m = new Module(mainPath, module);
  m.filename = mainPath;
  m.paths = Module._nodeModulePaths(path.dirname(mainPath));
  m._compile(src, mainPath);
  exposed = globalThis.__S83 || {};
  if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved;
} catch (e) { err = e; }
Module._load = origLoad;

ok('E1 main.js 可加载（补丁无语法错）', !err, err && (err.stack || err.message).slice(0, 300));
ok('E2 registerIpc 注册了 handler', handled.length >= 20, 'handled=' + handled.length);
ok('E3 opt:brain:status 已装配', handled.includes('opt:brain:status'));
ok('E4 opt:brain:regrow 已装配', handled.includes('opt:brain:regrow'));
ok('E5 8.1/8.2 handler 全在', ['opt:anim:next', 'opt:relations:view', 'opt:relations:clear'].every((h) => handled.includes(h)));
ok('E6 既有 handler 未破坏', handled.includes('config:get') && handled.includes('chat:send') && handled.includes('opt:test:run'));
ok('E7 无重复注册', handled.filter((h, i) => handled.indexOf(h) !== i).length === 0);
ok('E8 pet:state 监听仍在', listened.includes('pet:state'));
ok('E9 四模块在装配层可见', !!exposed.bg && !!exposed.mb && !!exposed.se && !!exposed.hb);
ok('E10 readV2M 仍是唯一出口', !!exposed.readV2M);

// 真调用 opt:brain:status：返回形状稳定 + 台账可观测
if (handlers.has('opt:brain:status')) {
  let r = null, threw = false;
  try { r = handlers.get('opt:brain:status')(); } catch (_) { threw = true; }
  ok('E11 opt:brain:status 真调用不抛', !threw);
  ok('E12 返回含 brainId/growth/ledger', !!r && r.ok === true && !!r.growth && !!r.ledger,
    JSON.stringify(r && r.ledger && r.ledger.modelContribution));
  ok('E13 默认 modelContribution=0（不假装模型已参与）',
    !!r && !!r.ledger && r.ledger.modelContribution === 0);
}

// 真跑 heartbeat：装配上下文里 touch 后 inspect 必须判活
if (exposed.hb) {
  let a = null;
  try { exposed.hb.touch(tmpDir, { brainId: 'b1' }); a = exposed.hb.inspect(tmpDir, { now: Date.now() }); } catch (_) {}
  ok('E14 装配层 heartbeat 真跑判活', !!a && a.alive === true);
}

ok('E15 补丁后 main.js 语法合法', (() => {
  const r = require('child_process').spawnSync(process.execPath, ['--check', mainPath], { encoding: 'utf8' });
  return r.status === 0;
})());

console.log('SMOKE-83: ' + pass + ' PASS / ' + fail + ' FAIL  handlers=' + handled.length + ' listeners=' + listened.length);
process.exit(fail > 0 ? 1 : 0);
