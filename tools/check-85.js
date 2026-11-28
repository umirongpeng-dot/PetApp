#!/usr/bin/env node
'use strict';
/** v0.8.5 部署验收。用法：node tools/check-85.js --deployed
 *  未打补丁目录必须 FAIL + exit 1（验收不恒真）。
 *  ★ 本单子刻意用「真跑」而非正则存在性：vm 真跑面板函数、真 require
 *    assetLedger 造两态、真 spawn regrow r4 验 env 解耦与零调用订正。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os'),
  { spawnSync } = require('child_process');
const DEPLOYED = process.argv.includes('--deployed');
const ROOT = (function () {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  return fs.existsSync(path.join(up, 'main.js')) ? up : cwd;
})();
const P = (f) => path.join(ROOT, f);
const read = (f) => { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } };
let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  PASS ' + name); }
  else { FAIL++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}
const main = read('main.js'), html = read('renderer/panel.html'), pjs = read('renderer/panel.js'),
  bg = read('brain/brainGrowth.js'), rl = read('tools/regrow-local.js');
console.log('CHECK-85 ' + (DEPLOYED ? '[deployed]' : '[standalone]'));

/* ── A. 本机增量保护（与 check-84 同口径，备份换成 .bak-85） ──────── */
// 8.5 不打 main.js 补丁，main.js 的本机增量基准取 .bak-84（8.4 打补丁前，含增量）；
// panel.html / panel.js 本次有改动，基准取 .bak-85。
const bMain = read('main.js.bak-84') || read('main.js.bak-85'),
  bHtml = read('renderer/panel.html.bak-85'), bPjs = read('renderer/panel.js.bak-85');
function segment(s, startRe, endRe) {
  if (!s) return null;
  const m = s.match(startRe); if (!m) return null;
  const tail = s.slice(m.index + m[0].length);
  const e = tail.match(endRe); if (!e) return null;
  return s.slice(m.index, m.index + m[0].length + e.index + e[0].length);
}
const SEG = {
  main: (s) => segment(s, /\/\/ 面板实时版本[^\n]*\n/, /if \(url\.pathname === '\/health'\)/),
  html: (s) => {
    const t = segment(s, /<title>[^<]*<\/title>/, /(?=)/);
    const line = s && (s.match(/[^\n]*id="appVersion"[^\n]*/) || [null])[0];
    return (t === null || !line) ? null : t + '\n' + line;
  },
  pjs: (s) => segment(s, /async function refreshAppVersion\s*\(/, /setInterval\s*\(\s*refreshAppVersion\s*,\s*\d+\s*\)\s*;/),
};
function cmpSeg(name, cur, bak, extract) {
  const a = extract(cur), b = extract(bak);
  ok(name + ' 本机增量逐字节一致（当前 ↔ .bak-85）', a !== null && b !== null && a === b,
    a === null ? '当前文件缺段' : b === null ? '备份缺失或不含该段' : '两段不同');
}
ok('A1 /version 路由仍在', /url\.pathname === '\/version'/.test(main));
ok('A2 #appVersion 仍在', /id="appVersion"/.test(html));
ok('A3 refreshAppVersion 仍在（词边界）', /\bfunction\s+refreshAppVersion\s*\(/.test(pjs));
ok('A4 title 未被改回硬编码版本号', /<title>[^<]*<\/title>/.test(html) && !/<title>\s*桌宠面板\s*v\d+\.\d+/.test(html));
cmpSeg('A5 main.js', main, bMain, SEG.main);
cmpSeg('A6 panel.html', html, bHtml, SEG.html);
cmpSeg('A7 panel.js', pjs, bPjs, SEG.pjs);
ok('A8 不重复 setInterval(refreshAppVersion)', (pjs.match(/setInterval\s*\(\s*refreshAppVersion\s*,\s*\d+\s*\)/g) || []).length === 1);
ok('A9 8.5 未重复插 /version 路由', (main.match(/url\.pathname === '\/version'/g) || []).length === 1);

/* ── B. 决定 B：assetLedger 双读数（真 require，造 template / model 两态） ── */
let BG = null;
try { BG = require(P('brain/brainGrowth.js')); } catch (_) {}
ok('B1 brainGrowth.js 可加载', !!BG && typeof BG.assetLedger === 'function');
function ledgerFor(sources) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg85-'));
  fs.writeFileSync(path.join(dir, 'derived.data.json'), JSON.stringify({ meta: { source: sources[0], model: 'm', deviation: 0.1 }, rows: [] }));
  fs.writeFileSync(path.join(dir, 'anims.meta.js'), "const META = { source: '" + sources[1] + "' };\n");
  const r = BG.assetLedger(dir, dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}
if (BG) {
  const t = ledgerFor(['template', 'template']);
  ok('B2 template 态：主读数 0、全景 0', t.rewritableContribution === 0 && t.modelContribution === 0);
  ok('B3 可重标资产恰好 2 张', t.rewritableTotal === 2 && t.total === 5);
  const m = ledgerFor(['model', 'model']);
  ok('B4 model 态：主读数 = 1.0（2/2）', m.rewritableContribution === 1.0 && m.rewritableContributed === 2,
    '实际=' + m.rewritableContribution);
  ok('B5 model 态：资产全景仍 0.4（2/5），两个数并列不混', m.modelContribution === 0.4 && m.contributed === 2,
    '实际=' + m.modelContribution);
  ok('B6 向后兼容：modelContribution 字段仍在', typeof m.modelContribution === 'number');
}

/* ── C. 8.4 真 bug 修复：面板读 ledger（vm 真跑 loadBrainGrowth） ── */
ok('C1 panel.js 已改读 s.ledger', /v0\.8\.5 ledger/.test(pjs) && /s\.ledger/.test(pjs));
ok('C2 卡片有 #bgModel 显示位', /id="bgModel"/.test(html));
(function () {
  const m = pjs.match(/async function loadBrainGrowth\(\)[\s\S]*?\n\}/);
  if (!m) { ok('C3 vm 真跑面板函数', false, '抽不到函数体'); return; }
  let out = '', modelLine = '';
  const doc = {
    getElementById: (id) => id === 'bgOut' ? { set textContent(v) { out = v; } } :
      id === 'bgMeta' ? { set textContent(v) {} } :
      id === 'bgModel' ? { set textContent(v) { modelLine = v; } } : null,
  };
  const sandbox = {
    document: doc,
    petApi: { brainStatus: () => ({
      ok: true, brainId: 'b_dfaa050af6e8',
      ledger: { assets: [{ file: 'derived.data.json', source: 'model', deviation: 0.065, modelMeta: { model: 'qwen3.5-4b-q4_k_m.gguf' } }],
        contributed: 2, total: 5, modelContribution: 0.4,
        rewritableTotal: 2, rewritableContributed: 2, rewritableContribution: 1 },
    }) },
  };
  try {
    // 把 await 去掉再跑：petApi.brainStatus 返回普通对象，函数体同步执行完，
    // 避免 vm 的 microtask 与文件末尾 finish() 竞争（否则总结会先于断言打印）。
    const sync = m[0].replace(/await\s+petApi\.brainStatus\(\)/, 'petApi.brainStatus()');
    vm.runInNewContext(sync + '\nloadBrainGrowth();', sandbox, { timeout: 2000 });
    ok('C3 面板真跑：主读数 1.000 而非 0.000', /主读数 1\.000/.test(out), '输出=' + out);
    ok('C4 面板真跑：brainId 真值而非 unknown', /b_dfaa050af6e8/.test(out) && !/brainId=unknown/.test(out));
    ok('C5 面板真跑：并列显示资产全景 2/5', /2\/5/.test(out) && /= 0\.400/.test(out));
    ok('C6 面板真跑：model 名与 deviation 有显示', /qwen3\.5/.test(modelLine) && /deviation=0\.065/.test(modelLine), modelLine);
  } catch (e) { ok('C3 vm 真跑面板函数', false, e.message); }
})();
let finished = false;
function finish() {
  if (finished) return; finished = true;
  console.log('CHECK-85: ' + PASS + ' PASS / ' + FAIL + ' FAIL' + (DEPLOYED ? '  [deployed]' : ''));
  process.exit(FAIL > 0 ? 1 : 0);
}

/* ── D. regrow r4：静态 + 真 spawn ───────────────────────────────── */
ok('D1 报告头为 v0.8.5（不再是 r2 标签）', /REGROW REPORT v0\.8\.5/.test(rl) && !/v0\.8\.4-r2  mode/.test(rl));
ok('D2 BASE/MODEL 已解耦（独立 if）', /if \(process\.env\.PET_LOCAL_BASE \|\| process\.env\.PET_LOCAL_MODEL\)/.test(rl) &&
  /if \(process\.env\.PET_LOCAL_MODEL\) chat\.model/.test(rl));
ok('D3 config 占位值会打 WARN', /WARN  config\.chat\.model 仍是占位值/.test(rl));
ok('D4 prompt 示例改占位符且禁止照抄', /<子词>/.test(rl) && /禁止照抄示例/.test(rl));
ok('D5 --tidy-meta 零调用分支存在', /A\.includes\('--tidy-meta'\)/.test(rl) && /function tidyMeta/.test(rl));
ok('D6 备份已存在不覆盖（保回滚链）', /if \(fs\.existsSync\(P\(b\)\)/.test(rl));

// 真 spawn：造 config（model=local、端点指向立即拒绝的端口），只给 PET_LOCAL_MODEL
(function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rg85-'));
  const la = path.join(tmp, 'StandalonePet'); fs.mkdirSync(la, { recursive: true });
  fs.writeFileSync(path.join(la, 'config.json'), JSON.stringify({
    brainId: 'b_dfaa050af6e8', chat: { baseURL: 'http://127.0.0.1:19998/v1', model: 'local' },
  }));
  const env = Object.assign({}, process.env, { LOCALAPPDATA: tmp });
  const run = (extra) => spawnSync(process.execPath, [P('tools/regrow-local.js'), '--probe'], {
    cwd: ROOT, env: Object.assign({}, env, extra), encoding: 'utf8', timeout: 20000,
  });
  const r1 = run({ PET_LOCAL_MODEL: 'qwen3.5-4b-q4_k_m.gguf' });
  ok('D7 只给 MODEL（不给 BASE）也生效', /model: qwen3\.5-4b-q4_k_m\.gguf/.test(r1.stdout || '') &&
    !/model: local/.test(r1.stdout || ''), (r1.stdout || '').split('\n').filter(x => /model:/.test(x)).join(' | '));
  const r2 = run({});
  ok('D8 不给 MODEL 时打 WARN（不静默）', /WARN  config\.chat\.model 仍是占位值/.test(r2.stdout || ''));
  ok('D9 --probe 不落盘（无 APPLIED/TIDIED）', !/APPLIED|TIDIED/.test(r1.stdout || ''));

  // 零调用订正：造 model 态但 model=local 的两表，跑 --tidy-meta，端点仍不可达
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg85app-'));
  fs.mkdirSync(path.join(appDir, 'brain'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'main.js'), '// stub\n');
  fs.copyFileSync(P('tools/regrow-local.js'), path.join(appDir, 'tools/regrow-local.js'));
  const before = { meta: { source: 'model', brainId: 'b_dfaa050af6e8', model: 'local', version: 'v0.8.4',
    promptHash: 'abc123', deviation: 0.065, deltas: { calm: 0.08 }, note: 'x' }, rows: [{ label: '慢半拍' }] };
  fs.writeFileSync(path.join(appDir, 'brain/derived.data.json'), JSON.stringify(before, null, 2));
  fs.writeFileSync(path.join(appDir, 'brain/anims.meta.js'),
    "const META = { source: 'model', modelMeta: {\"model\":\"local\",\"brainId\":\"b_dfaa050af6e8\"} };\n");
  const t = spawnSync(process.execPath, [path.join(appDir, 'tools/regrow-local.js'), '--tidy-meta'], {
    cwd: appDir, env: Object.assign({}, env, { PET_LOCAL_MODEL: 'qwen3.5-4b-q4_k_m.gguf' }),
    encoding: 'utf8', timeout: 20000,
  });
  const after = JSON.parse(fs.readFileSync(path.join(appDir, 'brain/derived.data.json'), 'utf8'));
  ok('D10 --tidy-meta 零调用成功（端点不可达仍 TIDIED）', /RESULT: TIDIED/.test(t.stdout || ''),
    (t.stdout || '').split('\n').filter(x => /RESULT|WARN/.test(x)).join(' | '));
  ok('D11 只订正 model 一栏', after.meta.model === 'qwen3.5-4b-q4_k_m.gguf' &&
    after.meta.brainId === 'b_dfaa050af6e8' && after.meta.deviation === 0.065 &&
    after.meta.promptHash === 'abc123' && after.meta.version === 'v0.8.4' &&
    JSON.stringify(after.rows) === JSON.stringify(before.rows) &&
    JSON.stringify(after.meta.deltas) === JSON.stringify(before.meta.deltas));
  ok('D12 订正前备份存在且仍是旧值', fs.existsSync(path.join(appDir, 'brain/derived.data.json.bak-regrow84')) &&
    JSON.parse(fs.readFileSync(path.join(appDir, 'brain/derived.data.json.bak-regrow84'), 'utf8')).meta.model === 'local');
  ok('D13 anims.meta.js 的 modelMeta.model 同步订正',
    /"model":"qwen3\.5-4b-q4_k_m\.gguf"/.test(fs.readFileSync(path.join(appDir, 'brain/anims.meta.js'), 'utf8')));
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(appDir, { recursive: true, force: true });
})();

/* ── E. 未打补丁反证（部署验收不恒真） ─────────────────────────── */
if (DEPLOYED) {
  ok('E1 8.5 三处补丁均已落地', /rewritableContribution/.test(bg) &&
    /v0\.8\.5 ledger/.test(pjs) && /id="bgModel"/.test(html));
  ok('E2 .bak-85 四份齐全', ['brain/brainGrowth.js', 'renderer/panel.js', 'renderer/panel.html', 'tools/regrow-local.js']
    .every((f) => fs.existsSync(P(f + '.bak-85'))));
} else {
  ok('E1 独立目录：8.5 补丁未落地应红', !/rewritableContribution/.test(bg), '若全绿说明验收恒真');
}
finish();
