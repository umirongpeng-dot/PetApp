'use strict';
/*
 * 阶段 2 增量安装：专家模式自选开关 + 两个「单窗口也能做」的验收按钮。
 * 用 Electron 自带 Node 跑（ELECTRON_RUN_AS_NODE=1 桌宠.exe apply-toggle.js）。
 *
 * 只打 4 处精确锚点，全部带 BEGIN/END 标记，可逐文件精确切除回滚：
 *   main.js                -> 新增 4 个 IPC 通道
 *   preload.js             -> 暴露 4 个 petApi 方法
 *   renderer/panel.html    -> 测试页新增一张 opt-card
 *   renderer/panel.js      -> 绑定开关 / 自检 / 双桶验证
 * 最后调用 brain/expert/wire.js --apply 把 v1.0 接线平滑升级到 v1.1。
 *
 * 两个 tools 目录一个字节不碰；不动 config:set 白名单（开关走专用 IPC）。
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const ROOT = __dirname;
const BAK = path.join(ROOT, '.bak-expert-toggle');
const WIRE = path.join(ROOT, 'brain', 'expert', 'wire.js');

const B_MAIN = '/* === EXPERT-TOGGLE BEGIN (main.js) === */';
const E_MAIN = '/* === EXPERT-TOGGLE END (main.js) === */';
const B_PRE = '/* === EXPERT-TOGGLE BEGIN (preload.js) === */';
const E_PRE = '/* === EXPERT-TOGGLE END (preload.js) === */';
const B_HTML = '<!-- === EXPERT-TOGGLE BEGIN (panel.html) === -->';
const E_HTML = '<!-- === EXPERT-TOGGLE END (panel.html) === -->';
const B_JS = '// === EXPERT-TOGGLE BEGIN (panel.js) ===';
const E_JS = '// === EXPERT-TOGGLE END (panel.js) ===';

const BLOCK_MAIN = [
  B_MAIN,
  '/* 专家模式自选开关 + 单窗口可做的两项验收。',
  '   config.expert.enabled 未定义 = 开（保持装机后既有行为）；显式 false 才关。 */',
  "ipcMain.handle('expert:mode:get', () => ({",
  '  ok: true,',
  '  enabled: !(config && config.expert && config.expert.enabled === false),',
  '  defaultOn: true,',
  '}));',
  "ipcMain.handle('expert:mode:set', (_e, v) => {",
  '  const enabled = Boolean(v);',
  '  config.expert = Object.assign({}, config.expert || {}, { enabled });',
  '  try { saveConfig(); } catch (_) {}',
  '  return { ok: true, enabled };',
  '});',
  "ipcMain.handle('expert:diag', () => {",
  '  try {',
  "    const ex = require('./brain/expert');",
  '    const d = ex.getDiag();',
  "    let convTail = '';",
  "    try { convTail = String(readConversations('all') || '').slice(-1200); } catch (_) {}",
  '    return { ok: true, diag: d, convTail };',
  '  } catch (e) { return { ok: false, error: e.message }; }',
  '});',
  "ipcMain.handle('expert:pets', () => {",
  "  try { return require('./brain/expert').simulatePets(); }",
  '  catch (e) { return { ok: false, error: e.message, steps: [] }; }',
  '});',
  E_MAIN,
].join('\n');

const BLOCK_PRE = [
  '  ' + B_PRE,
  "  expertModeGet: () => ipcRenderer.invoke('expert:mode:get'),",
  "  expertModeSet: (v) => ipcRenderer.invoke('expert:mode:set', v),",
  "  expertDiag: () => ipcRenderer.invoke('expert:diag'),",
  "  expertPets: () => ipcRenderer.invoke('expert:pets'),",
  '  ' + E_PRE,
].join('\n');

const BLOCK_HTML = [
  B_HTML,
  '<div class="opt-card">',
  '<h3>专家模式 · 阶段 2</h3>',
  '<div class="hint">打开后，简单问题由本地规则直接作答；关掉则整层不跑，完全交回本地模型。开关状态存进 config.json，重启仍生效。</div>',
  '<div class="row"><label class="field"><span>启用专家模式</span><input id="expertEnabled" type="checkbox" /></label><span id="expertOut" class="hint">读取中…</span></div>',
  '<div class="row"><button id="expertDiag" class="plain">专家自检 + 查看落账</button><button id="expertPets" class="plain">双桶不串验证</button></div>',
  '<div id="expertDetail" class="opt-out" style="white-space:pre-wrap">点上面的按钮看结果。</div>',
  '</div>',
  E_HTML,
].join('\n');

const BLOCK_JS = [
  B_JS,
  'async function expertRefresh() {',
  '  try {',
  '    const r = await window.petApi.expertModeGet();',
  "    if ($('expertEnabled')) $('expertEnabled').checked = Boolean(r.enabled);",
  "    if ($('expertOut')) $('expertOut').textContent = r.enabled ? '当前：已启用' : '当前：已关闭';",
  "  } catch (e) { if ($('expertOut')) $('expertOut').textContent = '读取失败：' + e.message; }",
  '}',
  "if ($('expertEnabled')) {",
  '  expertRefresh();',
  "  $('expertEnabled').addEventListener('change', async () => {",
  "    const r = await window.petApi.expertModeSet($('expertEnabled').checked);",
  "    $('expertOut').textContent = r.ok ? (r.enabled ? '已启用' : '已关闭') : '设置失败';",
  '  });',
  "  $('expertDiag').addEventListener('click', async () => {",
  '    const r = await window.petApi.expertDiag();',
  "    $('expertDetail').textContent = r.ok",
  "      ? ('专家层诊断：\\n' + JSON.stringify(r.diag, null, 2)",
  "        + '\\n\\n会话档案尾部 · 第 0 验，看有没有被规则答案灌爆：\\n' + (r.convTail || '（空）'))",
  "      : ('失败：' + r.error);",
  '  });',
  "  $('expertPets').addEventListener('click', async () => {",
  '    const r = await window.petApi.expertPets();',
  "    $('expertDetail').textContent = (r.ok ? 'PASS ' : 'FAIL ') + (r.note || '') + '\\n'",
  "      + (r.steps || []).map((s) => s.step + '：' + (s.text || 'ABSTAIN') + '  [' + (s.source || '-') + ']').join('\\n');",
  '  });',
  '}',
  E_JS,
].join('\n');

const TASKS = [
  { rel: 'main.js', begin: B_MAIN, end: E_MAIN, anchor: "ipcMain.handle('env:info', () => ({", before: true, block: BLOCK_MAIN },
  { rel: 'preload.js', begin: B_PRE, end: E_PRE,
    anchor: "setRecordQuestions: (value) => ipcRenderer.invoke('memory:recordQuestions:set', value),", before: false, block: BLOCK_PRE },
  { rel: 'renderer/panel.html', begin: B_HTML, end: E_HTML, anchor: '<section id="test">', before: false, block: BLOCK_HTML },
  { rel: 'renderer/panel.js', begin: B_JS, end: E_JS, anchor: '// === 测试页 ===', before: true, block: BLOCK_JS },
];

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function status() {
  const out = [];
  for (const t of TASKS) {
    const p = path.join(ROOT, t.rel);
    if (!fs.existsSync(p)) { out.push({ file: t.rel, found: false }); continue; }
    const s = fs.readFileSync(p, 'utf8');
    out.push({ file: t.rel, found: true, installed: s.includes(t.begin), anchors: s.split(t.anchor).length - 1 });
  }
  return { ok: true, files: out };
}

function backup(rel, src) {
  const dest = path.join(BAK, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, src, 'utf8');
}

function applyOne(t, dry) {
  const p = path.join(ROOT, t.rel);
  if (!fs.existsSync(p)) return { file: t.rel, ok: false, reason: 'FILE-NOT-FOUND' };
  const src = fs.readFileSync(p, 'utf8');
  if (src.includes(t.begin)) return { file: t.rel, ok: true, reason: 'ALREADY-INSTALLED', written: 0 };
  const n = src.split(t.anchor).length - 1;
  if (n !== 1) return { file: t.rel, ok: false, reason: 'ANCHOR-NOT-FOUND', anchorCount: n };
  const at = src.indexOf(t.anchor);
  const next = t.before
    ? src.slice(0, at) + t.block + '\n' + src.slice(at)
    : src.slice(0, at + t.anchor.length) + '\n' + t.block + src.slice(at + t.anchor.length);
  if (dry) return { file: t.rel, ok: true, dryRun: true, written: 0 };
  backup(t.rel, src);
  fs.writeFileSync(p, next, 'utf8');
  return { file: t.rel, ok: true, written: 1 };
}

function revertOne(t) {
  const p = path.join(ROOT, t.rel);
  const bak = path.join(BAK, t.rel);
  if (!fs.existsSync(p)) return { file: t.rel, ok: false, reason: 'FILE-NOT-FOUND' };
  const src = fs.readFileSync(p, 'utf8');
  const re = new RegExp('\\r?\\n?' + esc(t.begin) + '[\\s\\S]*?' + esc(t.end) + '\\r?\\n?');
  if (re.test(src)) {
    fs.writeFileSync(p, src.replace(re, '\n'), 'utf8');
    return { file: t.rel, ok: true, reverted: 'block' };
  }
  if (fs.existsSync(bak)) {
    fs.writeFileSync(p, fs.readFileSync(bak, 'utf8'), 'utf8');
    return { file: t.rel, ok: true, reverted: 'backup' };
  }
  return { file: t.rel, ok: true, reverted: 'nothing-to-do' };
}

function runWire(args) {
  if (!fs.existsSync(WIRE)) return { ok: false, reason: 'WIRE-NOT-FOUND', path: WIRE };
  const r = cp.spawnSync(process.execPath, [WIRE].concat(args), { encoding: 'utf8', cwd: ROOT });
  let parsed = null;
  try { const m = (r.stdout || '').match(/\{[\s\S]*\}/); if (m) parsed = JSON.parse(m[0]); } catch (_) {}
  return { ok: r.status === 0, status: r.status, out: parsed, raw: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function main() {
  const a = process.argv.slice(2);
  const dry = a.indexOf('--dry-run') >= 0;
  let r;
  if (a.indexOf('--status') >= 0) r = status();
  else if (a.indexOf('--revert') >= 0) {
    /*
     * 回滚语义：精确回到「安装本增量包之前的一刻」。
     * main.js 的备份就是那一刻的完整原文（含用户已装的 v1.0 接线补丁），
     * 直接写回即可，不必切除 v1.1 块再重打 v1.0 —— 那样反而多一次改动。
     * 其余三个文件没有备份依赖，按 BEGIN/END 标记块精确切除。
     */
    const mainBak = path.join(BAK, 'main.js');
    const files = [];
    if (fs.existsSync(path.join(ROOT, 'main.js')) && fs.existsSync(mainBak)) {
      fs.writeFileSync(path.join(ROOT, 'main.js'), fs.readFileSync(mainBak, 'utf8'), 'utf8');
      files.push({ file: 'main.js', ok: true, reverted: 'backup-exact', note: '含安装前已装的 v1.0 接线，原样恢复' });
    } else {
      files.push(revertOne(TASKS[0]));
    }
    for (const t of TASKS.slice(1)) files.push(revertOne(t));
    const wire = { ok: true, skipped: true, note: 'main.js 已由备份原样恢复，无需单独回退接线' };
    r = { ok: files.every((x) => x.ok), files, wire };
  } else {
    const st = status();
    const bad = st.files.filter((x) => !x.found || (x.anchors !== 1 && !x.installed));
    if (bad.length) { r = { ok: false, reason: 'PRECHECK-FAILED', detail: bad }; }
    else {
      const files = TASKS.map((t) => applyOne(t, dry));
      const wire = dry ? { ok: true, dryRun: true } : runWire(['--apply']);
      r = { ok: files.every((x) => x.ok) && wire.ok, dryRun: dry, files, wire };
    }
  }
  console.log('EXPERT-TOGGLE 阶段2 增量安装 [' + (a.indexOf('--revert') >= 0 ? 'revert' : a.indexOf('--status') >= 0 ? 'status' : dry ? 'dry-run' : 'apply') + ']');
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}

main();
