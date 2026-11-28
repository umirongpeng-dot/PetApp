#!/usr/bin/env node
/*
 * 桌宠 UI v0.5.3 自检
 *   node tools/check-ui.js               开发自检（自造临时干净基线，验脚本自身逻辑）
 *   node tools/check-ui.js --deployed    部署验收（直接断言当前目录，不造临时基线）
 *
 * ⚠️ 两种模式不是一回事。v0.5.2 及以前只有前者：它把当前文件反向还原成
 * 未打补丁基线再测，所以**在根本没打补丁的目录上也会全 PASS**，不能当部署验收。
 * 验收必须跑 --deployed，它检查的是宿主手上的那三份文件。
 *
 * 覆盖：
 *   1. 语法（vm 编译 ui-addons.js / apply-ui-patch.js）
 *   2. DOM 引用：ui-addons.js 里引用的固定 id 必须真的在 panel.html 里
 *   3. 所有 fetch 必须是绝对地址（杜绝 /calibration 那类 file:// 陷阱）
 *   4. 不整体覆盖既有渲染函数（只允许包装）
 *   5. 补丁幂等 + 备份 + 可回滚
 *   6. 双基线：模拟宿主本机已改过心情卡，补丁不得冲掉那些改动
 *   7. 模拟 DOM 冒烟：包装后 renderMind / renderPersona 不抛错、新区块有内容
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ADDON = path.join(ROOT, 'renderer', 'ui-addons.js');
const HTML = path.join(ROOT, 'renderer', 'panel.html');
const PATCH = path.join(ROOT, 'tools', 'apply-ui-patch.js');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

for (const f of [ADDON, HTML, PATCH, path.join(ROOT, 'renderer', 'panel.js'), path.join(ROOT, 'main.js')]) {
  if (!fs.existsSync(f)) {
    console.error('缺少文件：' + f + '\n请在 resources\\app\\ 完整目录下运行本自检（UI 包只含增量文件）。');
    process.exit(1);
  }
}
const addonSrc = fs.readFileSync(ADDON, 'utf8');
const htmlSrc = fs.readFileSync(HTML, 'utf8');

console.log('\n== 1. 语法 ==');
try { new vm.Script(addonSrc, { filename: 'ui-addons.js' }); ok('ui-addons.js 可编译', true); }
catch (e) { ok('ui-addons.js 可编译', false, e.message); }
try { new vm.Script(fs.readFileSync(PATCH, 'utf8'), { filename: 'apply-ui-patch.js' }); ok('apply-ui-patch.js 可编译', true); }
catch (e) { ok('apply-ui-patch.js 可编译', false, e.message); }

console.log('\n== 2. DOM 引用 ==');
const htmlIds = new Set();
for (const m of htmlSrc.matchAll(/\bid="([^"]+)"/g)) htmlIds.add(m[1]);
// ui-addons.js 自己动态创建的 id（不在 panel.html 里是预期行为）
const dynamic = new Set([
  'uiadd-style', 'uiaddInbox', 'uiaddInboxAt', 'uiaddRequests', 'uiaddLedger',
  'uiaddAcc', 'uiaddAccCard', 'uiaddOrigin', 'uiaddSettingsNote', 'uiaddModelNote',
  'uiaddMergedModel', 'uiaddMergedVal', 'uiaddTestModelHead', 'uiaddModelLabNote',
]);
const refs = new Set();
for (const m of addonSrc.matchAll(/\$\('([^']+)'\)/g)) refs.add(m[1]);
for (const m of addonSrc.matchAll(/getElementById\('([^']+)'\)/g)) refs.add(m[1]);
for (const m of addonSrc.matchAll(/querySelector\('#([^']+)'\)/g)) refs.add(m[1]);
// sectionById(id) 里的 $(id) 是变量名，不是 DOM id，别误判成缺失引用
refs.delete('id');
const missing = [...refs].filter((id) => !htmlIds.has(id) && !dynamic.has(id));
ok('引用的固定 DOM id 全部存在（' + refs.size + ' 个引用）', missing.length === 0, '缺失: ' + missing.join(', '));
ok('panel.html 至少含 9 个 section', (htmlSrc.match(/<section id=/g) || []).length >= 9);

console.log('\n== 3. fetch 绝对地址 ==');
const badFetch = [...addonSrc.matchAll(/fetch\(\s*'(\/[^']*)'/g)].map((m) => m[1]);
ok('不存在 fetch(\'/\') 相对路径', badFetch.length === 0, badFetch.join(', '));
const panelJs = fs.readFileSync(path.join(ROOT, 'renderer', 'panel.js'), 'utf8');
// 补丁前的基线允许有 /calibration；这里只检查补丁脚本会把它换成绝对地址
ok('补丁脚本含 /calibration 修复', fs.readFileSync(PATCH, 'utf8').includes("fetch('/calibration')"));

console.log('\n== 4. 只包装、不覆盖 ==');
ok('不含 function renderMind( 定义', !/function\s+renderMind\s*\(/.test(addonSrc));
ok('不含 function renderPersona( 定义', !/function\s+renderPersona\s*\(/.test(addonSrc));
ok('使用 wrap() 包装', /wrap\('renderMind'/.test(addonSrc) && /wrap\('renderPersona'/.test(addonSrc));
ok('包装保留原函数返回值', /var r = orig\.apply\(this, arguments\);/.test(addonSrc));

console.log('\n== 5. 补丁幂等 / 备份 / 回滚 ==');
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
/* 把「已打过补丁」的当前文件反向还原成未打补丁基线。
   宿主很可能在打完补丁后才跑本自检；若不还原，临时基线本身就带补丁，
   备份/回滚两项会假 FAIL。这里保证无论当前状态如何，基线都是干净的。 */
const UNPATCH = {
  'renderer/panel.html': [
    ['  <script src="panel.js"></script>\n  <script src="ui-addons.js"></script>', '  <script src="panel.js"></script>'],
    ['；种子 = 出生日期 + 实例暗记，同生日也可能不同', '；同生日必得同一性格'],
    ['（不选，只按种子抽 3 个）', '（不选，只按生日抽 3 个）'],
    ['出生日期 + 实例暗记作种子，在发牌池内确定性抽 3 个', '出生日期作种子在二级库内确定性抽 3 个'],
    ['姓名不参与首次抽牌，只影响销账补位时的候选权重。', '姓名改为成长中新增性格的赋权种子。'],
    ['名字不参与首次抽牌，只影响销账补位时的候选权重', '名字仅在首次生成时作种子'],
    ['发牌池（冻结根 + 已登记派生词，销账补位只在此池内取）', '二级库（命名固化，历史修正只在此池内补位）'],
    // v0.5.4 新增 2 处 html 补丁的反向还原
    ['        <!-- 模型配置统一在「模型」页：Base URL / API Key / 模型名 已从本页移除 -->',
     '        <label class="field"><span>模型 Base URL</span><input id="baseURL" type="text" /></label>\n' +
     '        <label class="field"><span>API Key</span><input id="apiKey" type="password" /></label>\n' +
     '        <label class="field"><span>模型名</span><input id="model" type="text" /></label>'],
    ['          <button id="addPet" class="plain" hidden data-uiadd-legacy-pets>添加一只宠物</button>\n' +
     '          <button id="removePet" class="plain" hidden data-uiadd-legacy-pets>删除当前宠物</button>\n' +
     '          <div class="hint" data-uiadd-legacy-pets>多宠物为实验功能：人格 / 记忆 / 思维层目前是全局单实例，' +
     '添加的第二只会共用同一个她与同一份记忆库，已隐藏。</div>',
     '          <button id="addPet" class="plain">添加一只宠物</button>\n' +
     '          <button id="removePet" class="plain">删除当前宠物</button>'],
  ],
  'renderer/panel.js': [
    ["const r = await fetch('http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/calibration');", "const r = await fetch('/calibration');"],
    ['（不选，只按种子抽 3 个）', '（不选，只按生日抽 3 个）'],
    ['  // 模型字段已移至「模型」页，设置页不再读写 config.chat',
     "  $('baseURL').value = cfg.chat.baseURL || '';\n" +
     "  $('apiKey').value = cfg.chat.apiKey || '';\n" +
     "  $('model').value = cfg.chat.model || '';"],
    ['  // config.chat 只由「模型」页写入，避免两处保存互相覆盖',
     "  next.chat.baseURL = $('baseURL').value.trim();\n" +
     "  next.chat.apiKey = $('apiKey').value.trim();\n" +
     "  next.chat.model = $('model').value.trim();"],
    // v0.5.5：不再有误删的剪枝反向对；补三处存在性过滤的还原
    ["  window.UI_TESTS_AVAILABLE = data.availableTests || null;\n" +
     "  if (typeof renderTestList === 'function') renderTestList();", ''],
    ["// v0.5.5：入口全部保留；只隐藏主进程确认不存在的测试文件。\n" +
     "function visibleTests() {\n" +
     "  return TESTS.filter((t) => !window.UI_TESTS_AVAILABLE || window.UI_TESTS_AVAILABLE.includes(t.id));\n" +
     "}\n" +
     "function renderTestList() {\n" +
     "  $('testList').innerHTML = visibleTests().map((t) =>\n" +
     "    '<div class=\"opt-item\"><span class=\"nm\">' + t.name + '</span><button class=\"plain\" data-test=\"' + t.id + '\">运行</button></div>'\n" +
     "  ).join('');\n" +
     "}\n" +
     "renderTestList();",
     "$('testList').innerHTML = TESTS.map((t) =>\n" +
     "  '<div class=\"opt-item\"><span class=\"nm\">' + t.name + '</span><button class=\"plain\" data-test=\"' + t.id + '\">运行</button></div>'\n" +
     ").join('');"],
    ['  for (const t of visibleTests()) {', '  for (const t of TESTS) {'],
  ],
  'main.js': [
    ["    // v0.5.5：按文件存在性下发可用测试；null = 检测失败，前端降级为全显示\n" +
     "    availableTests: (() => {\n" +
     "      try {\n" +
     "        const ids = ['test-memory', 'test-taxonomy', 'test-schedule', 'test-persona',\n" +
     "          'test-mind', 'verify-traits', 'verify-offline'];\n" +
     "        return ids.filter((id) => fs.existsSync(id === 'verify-offline'\n" +
     "          ? path.join(ROOT, 'tools', 'verify-offline.js') : path.join(ROOT, 'brain', id + '.js')));\n" +
     "      } catch { return null; }\n" +
     "    })(),\n", ''],
    ["|verify-traits|verify-offline)$/.test(String(id || ''))", "|verify-traits)$/.test(String(id || ''))"],
    ["const file = String(id) === 'verify-offline'\n        ? path.join(ROOT, 'tools', 'verify-offline.js')\n        : path.join(ROOT, 'brain', id + '.js');\n" +
     "      // v0.5.5：文件不存在时给清晰提示（有文件就照常跑，绝不误删入口）\n" +
     "      if (!fs.existsSync(file)) return { ok: false, error: '该测试文件未随当前包提供：' + path.basename(file) };",
     "const file = String(id) === 'verify-offline'\n        ? path.join(ROOT, 'tools', 'verify-offline.js')\n        : path.join(ROOT, 'brain', id + '.js');"],
    ["const file = String(id) === 'verify-offline'\n        ? path.join(ROOT, 'tools', 'verify-offline.js')\n        : path.join(ROOT, 'brain', id + '.js');",
     "const file = path.join(ROOT, 'brain', id + '.js');"],
    ["salience: r.salience, gateOpen: r.gateOpen, calls: r.calls, accDetail: r.accDetail || '',", 'salience: r.salience, gateOpen: r.gateOpen, calls: r.calls,'],
  ],
};

function makeBaseline(dir, withLocalMindCard) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  for (const f of ['renderer/panel.html', 'renderer/panel.js', 'renderer/ui-addons.js', 'tools/apply-ui-patch.js']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.copyFileSync(path.join(ROOT, 'main.js'), path.join(dir, 'main.js'));
  for (const [rel, pairs] of Object.entries(UNPATCH)) {
    const p = path.join(dir, rel);
    // 归一化 CRLF：UNPATCH 表里的多行串用 \n，不归一化会在 Windows 文件上全部失配
    let t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    for (const [to, from] of pairs) t = t.split(to).join(from);
    fs.writeFileSync(p, t, 'utf8');
  }
  if (withLocalMindCard) {
    // 模拟宿主本机 v0.5.1 心情卡改动（图 25：唤醒 0.30 · 强度 0.03 · 归属 baseline）
    // 幂等：当前基线若已含 marker（例如正好在模拟目录里跑自检），不再重复注入
    const p = path.join(dir, 'renderer', 'panel.js');
    let t = fs.readFileSync(p, 'utf8');
    if (!t.includes('LOCAL-UI-MARKER')) {
      const marker = 'function renderMind(d) {';
      t = t.replace(marker, marker + "\n  // LOCAL-UI-MARKER: 本机自己加的两针小字\n  $('mindMentalNote').textContent = '唤醒 0.30 · 强度 0.03 · 归属 baseline';");
      fs.writeFileSync(p, t, 'utf8');
    }
  }
}
const TMP = path.join(ROOT, '.ui-check-tmp');
makeBaseline(TMP, false);
const runPatch = () => execFileSync(process.execPath, [path.join(TMP, 'tools', 'apply-ui-patch.js')], { cwd: TMP, encoding: 'utf8' });
let r1 = '', r2 = '';
try { r1 = runPatch(); } catch (e) { r1 = 'ERROR ' + e.message; }
const after1 = fs.readFileSync(path.join(TMP, 'renderer', 'panel.html'), 'utf8');
try { r2 = runPatch(); } catch (e) { r2 = 'ERROR ' + e.message; }
const after2 = fs.readFileSync(path.join(TMP, 'renderer', 'panel.html'), 'utf8');
ok('首次打补丁成功执行', !r1.startsWith('ERROR'));
ok('第二次运行无 OK 变更（幂等）', !/^OK     \[/m.test(r2), r2.split('\n').filter((x) => x.startsWith('OK')).join(' | '));
ok('两次产物完全一致', after1 === after2);
ok('ui-addons.js 只注入一次', (after2.match(/ui-addons\.js/g) || []).length === 1);
ok('备份文件已生成', fs.existsSync(path.join(TMP, 'renderer', 'panel.html.bak-ui')));
ok('补丁后 panel.js 无 /calibration 相对路径', !fs.readFileSync(path.join(TMP, 'renderer', 'panel.js'), 'utf8').includes("fetch('/calibration')"));
ok('补丁后 main.js 放行 verify-offline', fs.readFileSync(path.join(TMP, 'main.js'), 'utf8').includes('verify-traits|verify-offline'));
// v0.5.3 新增断言：口径 + 第 12 处补丁 + revert 前置
// 只匹配真正的补丁行「MISS   [文件]」，别把报告末尾的说明文字「MISS 不算失败」算进去
ok('二次运行文案补丁报 SKIP 而非 MISS', !/^MISS   \[/m.test(r2), r2.split('\n').filter((x) => /^MISS   \[/.test(x)).join(' | '));
ok('第 12 处补丁两处 lastResult 都补上 accDetail',
  (fs.readFileSync(path.join(TMP, 'main.js'), 'utf8').match(/accDetail: r\.accDetail/g) || []).length === 2);
ok('二次运行第 12 处报 SKIP（幂等）', /SKIP.*lastResult 补 accDetail/.test(r2));
// 回执真 bug：删掉 addon 后 --revert 不该被「ui-addons.js 不在包内」无谓中止
fs.rmSync(path.join(TMP, 'renderer', 'ui-addons.js'), { force: true });
let rr = '';
try { rr = execFileSync(process.execPath, [path.join(TMP, 'tools', 'apply-ui-patch.js'), '--revert'], { cwd: TMP, encoding: 'utf8' }); } catch (e) { rr = 'ERROR ' + e.message; }
ok('删掉 ui-addons.js 后 --revert 仍成功', !/ERROR|ui-addons\.js 不在包内/.test(rr), rr.split('\n').filter((x) => /ERROR|不在包内/.test(x)).join(' | '));
ok('回滚可恢复（ui-addons 注入消失）', !fs.readFileSync(path.join(TMP, 'renderer', 'panel.html'), 'utf8').includes('ui-addons.js'));

console.log('\n== 6. 双基线：本机已改过心情卡时不被覆盖 ==');
makeBaseline(TMP, true);
try { runPatch(); } catch (e) {}
const bJs = fs.readFileSync(path.join(TMP, 'renderer', 'panel.js'), 'utf8');
ok('本机心情卡改动仍在', bJs.includes('LOCAL-UI-MARKER') && bJs.includes('归属 baseline'));
ok('本机心情卡改动没被重复注入', (bJs.match(/LOCAL-UI-MARKER/g) || []).length === 1);
ok('补丁仍修好了 /calibration', !bJs.includes("fetch('/calibration')"));
ok('包装式增补不依赖 renderMind 函数体', /wrap\('renderMind'/.test(addonSrc));

console.log('\n== 7. 模拟 DOM 冒烟 ==');
function makeDom() {
  const REG = Object.create(null);
  const section = { id: '__section', innerHTML: '', children: [], style: {}, dataset: {}, parentNode: null,
    insertAdjacentHTML(pos, html) { register(html, this); this.innerHTML += html; }, appendChild(c) { c.parentNode = this; this.children.push(c); return c; } };

  function El(tag, id) {
    this.tagName = tag || 'div'; this.id = id || ''; this.innerHTML = ''; this.textContent = '';
    this.parentNode = section; this.style = {}; this.dataset = {}; this.disabled = false; this.title = '';
    this.children = []; this._attrs = {}; this.classList = { toggle() {}, add() {}, remove() {} };
  }
  El.prototype.appendChild = function (c) { c.parentNode = this; this.children.push(c); if (c.id) REG[c.id] = c; return c; };
  El.prototype.insertAdjacentHTML = function (pos, html) { register(html, this); this.innerHTML += html; };
  El.prototype.removeChild = function (c) { if (c && c.id) delete REG[c.id]; this.children = this.children.filter((x) => x !== c); };
  El.prototype.querySelector = function (sel) { const m = /\[data-test="([^"]+)"\]/.exec(sel); return m ? (this.innerHTML.includes('data-test="' + m[1] + '"') ? new El('button') : null) : null; };
  // v0.5.4：addon 用 querySelectorAll 找说明 span 与模型测试台卡片
  El.prototype.querySelectorAll = function (sel) { return (this._qsa && this._qsa[String(sel)]) || []; };
  El.prototype.click = function () { this._clicked = true; };
  El.prototype.getAttribute = function (k) { return this._attrs[k] || ''; };
  El.prototype.setAttribute = function (k, v) { this._attrs[k] = v; };
  El.prototype.closest = function () { return null; };
  Object.defineProperty(El.prototype, 'outerHTML', {
    get() { return this.innerHTML; },
    set(v) { register(v, this); this.innerHTML = v; },
  });

  function register(html, parent) {
    for (const m of String(html).matchAll(/\bid="([^"]+)"/g)) {
      if (!REG[m[1]]) { const e = new El('div', m[1]); e.parentNode = parent; REG[m[1]] = e; }
    }
  }

  const head = new El('head'); const body = new El('body');
  const SECTIONS = Object.create(null);
  // v0.5.3：真实 panel.html 有 <input id="model">(:425) 和 <section id="model">(:435)。
  // 旧 mock 给所有元素都加了 insertAdjacentHTML，把「getElementById 取到 input」盖住 → 假 PASS。
  // 这里如实复现：getElementById('model') 返回 INPUT，另建 SECTION 供 querySelector 命中。
  section.tagName = 'SECTION'; section.id = 'mind';
  for (const m of htmlSrc.matchAll(/<section id="([^"]+)"/g)) {
    const s = new El('section', m[1]);
    s.tagName = 'SECTION'; s.parentNode = section;
    SECTIONS[m[1]] = s;
  }
  // v0.5.5：WorkBuddy 实测预设卡的说明文字里也含「方式一」，
  // 旧版扫整卡 textContent 会把它一起搬走（实际 4 张）。mock 如实复现。
  function mkCard(title, body) {
    const c = new El('div'); c.tagName = 'DIV';
    c.textContent = title + ' ' + body; c._title = title; c.parentNode = SECTIONS['model'];
    c._html = '<h3>' + title + '</h3>' + body;
    c.querySelector = function (sel) {
      return sel === 'h3' ? { textContent: this._title } : null;
    };
    return c;
  }
  const labCards = [
    mkCard('方式一 · API 密钥调用', ''),
    mkCard('方式二 · 本地模型搜索器', ''),
    mkCard('模型输出', ''),
    // 预设卡：h3 完全不匹配，但正文含「方式一」→ 必须留在 model 页
    mkCard('模型预设 · 一键切换', '「保存当前为预设」会抓取下方「方式一」里填的 Base URL / 模型名 / API Key。'),
  ];
  if (SECTIONS['model']) SECTIONS['model']._qsa = { '.opt-card': labCards };
  const fieldSpans = ['程序位置', '记忆地址', '显示宽度', '本地 HTTP API 端口'].map((t) => {
    const s = new El('span'); s.textContent = t; s.parentNode = SECTIONS['settings'];
    return s;
  });
  // 两行 checkbox 说明：span 的父 label 内含 input[type=checkbox]
  const checkboxLabels = ['开机自动启动', '把问句也记进记忆库'].map((t) => {
    const lab = new El('label'); const cb = new El('input'); cb.tagName = 'INPUT'; cb.type = 'checkbox';
    const s = new El('span'); s.textContent = t; s.parentNode = lab; lab.children.push(cb, s);
    lab.querySelector = function (sel) { return sel === 'input[type=checkbox]' ? cb : null; };
    return { lab, s, cb };
  });
  if (SECTIONS['settings']) {
    SECTIONS['settings']._qsa = {
      'label.field > span': fieldSpans.concat(checkboxLabels.map((x) => x.s)),
    };
  }
  const TABS = Object.create(null);
  for (const t of ['model', 'test', 'settings', 'mind']) { TABS[t] = new El('button'); TABS[t]._attrs['data-tab'] = t; }
  const document = {
    readyState: 'complete', head, body,
    getElementById: (id) => REG[id] || null,
    querySelector: (sel) => {
      const m = /^section#([\w-]+)$/.exec(String(sel));
      if (m) return SECTIONS[m[1]] || null;
      const t = /^\[data-tab="([\w-]+)"\]$/.exec(String(sel));
      return t ? (TABS[t[1]] || null) : null;
    },
    createElement: (tag) => new El(tag),
    addEventListener: (ev, fn) => { (document._ev[ev] = document._ev[ev] || []).push(fn); },
    execCommand: () => true,
    _ev: {},
  };
  // 先把 panel.html 里的所有 id 注册成哑元素；id="model" 首个命中是 <input>
  for (const m of htmlSrc.matchAll(/\bid="([^"]+)"/g)) {
    if (REG[m[1]]) continue;
    const e = new El('div', m[1]);
    // 无论生产是否已移除该 input，mock 都保留冲突以做严苛回归
    if (m[1] === 'model') e.tagName = 'INPUT';
    e.parentNode = section;
    REG[m[1]] = e;
  }
  return { document, REG, El, SECTIONS, section };
}

const mockMind = {
  cfg: { enabled: true, useModel: true, vecRecall: false, thetaVal: 0.4, quietFactor: 0.6 },
  lastResult: { at: Date.now(), verdict: { speak: 0, skill: '', reason: 'quiet' }, accDetail: '本小时已主动找过宿主' },
  proposals: { signals: 2, hints: 1, open: 1, minFreq: 3,
    attributions: [{ verdict: 'repeat', mode: 'model', at: Date.now() }] },
  skillRequests: [{ id: 'sr1', want: '话术去重与重复开口抑制', freq: 3, suggestedSlot: 'DEFAULT_SKILLS',
    fromKind: 'repeat', at: Date.now(), evidenceIds: ['e1', 'e2'] }],
  greylist: [{ id: 'sr1', source: 'agent' }, { id: 'g1', source: 'host' }],
  pendingReplace: {}, ledger: [],
};
const mockPersona = {
  exists: true,
  profile: { origin: { basePoolSize: 21, derivedCount: 12, poolSize: 33, nonce: '8f3a91c2d4', zodiac: '鼠', blood: 'A', sign: '白羊' },
    traits: [{ id: 'talkative' }, { id: 'calm' }, { id: 'lively' }], createdAt: Date.now(), ledger: [] },
  traits: [],
};

const dom = makeDom();
let origMindCalls = 0, origPersonaCalls = 0;
const addonErrors = [];
const sandbox = {
  // v0.5.3：收集被 safe() 吞掉的错误。之前 console 是 Node 全局，
  // 增补块静默失败时测试照样全绿 —— 这正是回执指出的假绿机制之一。
  console: { log() {}, error: function () { addonErrors.push(Array.prototype.join.call(arguments, ' ')); } },
  setTimeout: () => 0, setInterval: () => 0, clearInterval: () => {},
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  fetch: () => Promise.reject(new Error('offline')),
  petApi: { getConfig: () => Promise.resolve({ config: { http: { port: 7340 } } }) },
  TESTS: [{ id: 'test-memory', name: '记忆库' }],
  document: dom.document,
  renderMind: function (d) { origMindCalls++; dom.document.getElementById('mindVerdict').innerHTML = '说：不说'; return d; },
  renderPersona: function (d) { origPersonaCalls++; return d; },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
try {
  vm.createContext(sandbox);
  new vm.Script(addonSrc, { filename: 'ui-addons.js' }).runInContext(sandbox);
  ok('ui-addons.js 在模拟 DOM 中无异常加载', true);
} catch (e) { ok('ui-addons.js 在模拟 DOM 中无异常加载', false, e.message); }

try {
  sandbox.renderMind(mockMind);
  sandbox.renderPersona(mockPersona);
  ok('包装后 renderMind 不抛错', true);
  ok('原 renderMind 仍被调用', origMindCalls === 1, 'calls=' + origMindCalls);
  ok('原 renderPersona 仍被调用', origPersonaCalls === 1, 'calls=' + origPersonaCalls);
  const inbox = dom.REG['uiaddInbox'];
  ok('收件箱容器已创建', Boolean(inbox));
  const req = dom.REG['uiaddRequests'];
  const wantCount = () => req.innerHTML.split('话术去重与重复开口抑制').length - 1;
  // want 在行内出现 2 次：显示文本 + 复制按钮的 data 属性
  ok('提案渲染出 want', Boolean(req) && wantCount() === 2, 'count=' + wantCount());
  ok('提案渲染出证据次数', Boolean(req) && req.innerHTML.includes('证据 3 次'));
  const led = dom.REG['uiaddLedger'];
  ok('账本显示 3 项计数', Boolean(led) && led.innerHTML.includes('待归并证据 <b>2</b>') && led.innerHTML.includes('agent <b>1</b>'));
  const acc = dom.REG['uiaddAcc'];
  ok('accDetail 截断详情被补显示', Boolean(acc) && acc.textContent.includes('本小时已主动找过宿主'));
  const origin = dom.REG['uiaddOrigin'];
  // 桩的 insertAdjacentHTML 会注册新 id，但不填子节点内容；内容落在宿主 psMeta 上
  const originHtml = String(dom.REG['psMeta'].innerHTML || '');
  ok('人格页显示冻结根/派生/暗记', Boolean(origin) && originHtml.includes('冻结根 <b>21</b>') && originHtml.includes('8f3a91c2d4'));
  ok('测试页追加 85 项按钮', dom.REG['testList'].innerHTML.includes('data-test="verify-offline"'));
  ok('TESTS 数组被追加（全部跑一遍会包含）', sandbox.TESTS.some((t) => t.id === 'verify-offline'));
  ok('设置页端口说明已注入', Boolean(dom.REG['uiaddSettingsNote']));
  ok('模型页三端口说明已注入', Boolean(dom.REG['uiaddModelNote']));
  // 幂等：再渲染一次不应重复堆叠（renderRequests 是覆盖赋值，不是 append）
  const before = wantCount();
  sandbox.renderMind(mockMind);
  sandbox.renderPersona(mockPersona);
  ok('重复渲染不重复插入收件箱', wantCount() === before, before + ' -> ' + wantCount());
  ok('重复渲染 accDetail 只有一个节点', dom.REG['uiaddAcc'] && dom.document.getElementById('uiaddAcc') === dom.REG['uiaddAcc']);
  ok('重复渲染人格页不重复插入暗记块', (dom.REG['psMeta'].innerHTML.match(/uiaddOrigin/g) || []).length === 1);
  // accDetail 为空时应隐藏独立卡片（不 remove，幂等且不与宿主重绘竞争）
  sandbox.renderMind(Object.assign({}, mockMind, { lastResult: { accDetail: '' } }));
  const accCard = dom.document.getElementById('uiaddAccCard');
  ok('accDetail 为空时卡片隐藏', Boolean(accCard) && accCard.style.display === 'none');
  // 宿主随后重绘 mindVerdict，独立卡片必须仍在
  dom.REG['mindVerdict'].innerHTML = '宿主重绘';
  ok('宿主重绘后独立卡片未被注销', dom.document.getElementById('uiaddAccCard') === accCard);
  const again = Object.assign({}, mockMind);
  sandbox.renderMind(again);
  ok('accDetail 恢复时重新显示', dom.document.getElementById('uiaddAccCard').style.display === '');

  // guardCalApply：不得越权解除 loadCalibration 因「样本不足」设的禁用
  var calBtn = dom.REG['calApply'], calStats = dom.REG['calStats'];
  calStats.textContent = '当前 θ_val = 0.40　| 样本不足';
  calBtn.disabled = true; calBtn.title = '';
  sandbox.renderMind(mockMind);
  ok('样本不足的禁用未被 guard 误解除', calBtn.disabled === true);
  calStats.textContent = '读取失败：Failed to fetch';
  calBtn.disabled = false;
  sandbox.renderMind(mockMind);
  ok('校准读取失败时禁用「应用推荐值」', calBtn.disabled === true && calBtn.dataset.uiaddLocked === '1');
  calStats.textContent = '当前 θ_val = 0.40　| P75 0.42';
  sandbox.renderMind(mockMind);
  ok('恢复后清除锁定标记且不擅自改 disabled', calBtn.dataset.uiaddLocked !== '1');
  ok('渲染期间没有增补块被 safe() 静默吞掉', addonErrors.length === 0, addonErrors.join(' | '));
} catch (e) {
  ok('模拟渲染过程无异常', false, e.message);
}

// 包装失败降级路径
const dom2 = makeDom();
const s2 = Object.assign({}, sandbox, {
  __uiaddBooted: false,   // Object.assign 会继承主 sandbox 的幂等标记，必须重置
  document: dom2.document, renderMind: undefined, renderPersona: undefined,
  petApi: { getConfig: () => Promise.resolve({ config: { http: { port: 7340 } } }) },
  fetch: (url) => Promise.resolve({ json: () => Promise.resolve(url.includes('/mind') ? mockMind : mockPersona) }),
});
s2.window = s2; s2.globalThis = s2;
try {
  vm.createContext(s2);
  new vm.Script(addonSrc, { filename: 'ui-addons.js' }).runInContext(s2);
  ok('renderMind 缺失时仍能加载（降级路径）', Boolean(dom2.REG['uiaddInbox']));
} catch (e) { ok('renderMind 缺失时仍能加载（降级路径）', false, e.message); }

console.log('\n== 8. v0.5.3 专项（回执指出的假绿，逐条针尖对针尖）==');
{
  // ① id 冲突：说明块必须挂在 section#model，不是 <input id="model">
  // v0.5.4 生产已删掉 <input id="model">；mock 仍保留最严苛的 id 冲突，
  // 用来回归 sectionById 不会退化回 getElementById。
  ok('mock 保留 input#model / section#model 冲突（严苛回归）',
    dom.REG['model'].tagName === 'INPUT' && Boolean(dom.SECTIONS['model']));
  ok('三端口说明挂在 section#model 上',
    String(dom.SECTIONS['model'].innerHTML || '').includes('uiaddModelNote'));
  ok('没有误插进 <input id="model">',
    !String(dom.REG['model'].innerHTML || '').includes('uiaddModelNote'));
  ok('设置页说明挂在 section#settings 上',
    String(dom.SECTIONS['settings'].innerHTML || '').includes('uiaddSettingsNote'));

  // ② 生产形态（后端未打第 12 处补丁）：没有 accDetail → 卡片隐藏，不伪造
  const prodMind = Object.assign({}, mockMind, {
    lastResult: { at: Date.now(), verdict: { speak: 0, skill: '', reason: 'quiet' } },
  });
  sandbox.renderMind(prodMind);
  ok('生产 lastResult 无 accDetail 时卡片隐藏（不伪造数据）',
    dom.document.getElementById('uiaddAccCard').style.display === 'none');
  sandbox.renderMind(mockMind);
  ok('打过补丁后 accDetail 正常显示',
    dom.document.getElementById('uiaddAccCard').style.display === '' &&
    String(dom.REG['uiaddAcc'].textContent).includes('本小时已主动找过宿主'));

  // ③ 畸形数据：逐条降级，整块收件箱不消失，其他增补块照常
  const bad = Object.assign({}, mockMind, {
    skillRequests: [{ id: 'ok', want: '正常提案', freq: 2, evidenceIds: ['e1'] }, null,
      { id: 'x', want: '证据是字符串', evidenceIds: 'e1,e2' },
      { id: 'y', want: '证据是数字', evidenceIds: 123 }, 42],
    greylist: [null, 'oops', { source: 'agent' }],
    proposals: { signals: 2, attributions: { verdict: 'right' }, minFreq: 3 },
  });
  let threw = null;
  try { sandbox.renderMind(bad); } catch (e) { threw = e; }
  ok('畸形数据不抛异常', !threw, threw && threw.message);
  ok('坏条目逐行跳过、好条目仍在',
    String(dom.REG['uiaddRequests'].innerHTML).includes('正常提案') &&
    String(dom.REG['uiaddRequests'].innerHTML).includes('数据异常'));
  ok('畸形 proposals 不拖垮账本',
    String(dom.REG['uiaddLedger'].innerHTML).includes('提案账本'));
  ok('畸形数据下截断详情卡片仍在',
    dom.document.getElementById('uiaddAccCard').style.display === '');

  // ④ /mind 503 / ok:false 不渲染全 0 账本
  const ledBefore = dom.REG['uiaddLedger'].innerHTML;
  sandbox.renderMind({ ok: false, error: '思维层未就绪' });
  ok('ok:false 时不覆盖成全 0 账本', dom.REG['uiaddLedger'].innerHTML === ledBefore);

  // ⑤ 重复加载不累积 click 监听器
  const dom3 = makeDom();
  const s3 = Object.assign({}, sandbox, {
    __uiaddBooted: false,
    document: dom3.document, renderMind: undefined, renderPersona: undefined,
    petApi: undefined, fetch: () => Promise.reject(new Error('offline')),
  });
  s3.window = s3; s3.globalThis = s3;
  try {
    vm.createContext(s3);
    const script = new vm.Script(addonSrc, { filename: 'ui-addons.js' });
    script.runInContext(s3);
    const n1 = (dom3.document._ev['click'] || []).length;
    script.runInContext(s3);
    const n2 = (dom3.document._ev['click'] || []).length;
    ok('重复加载不累积 click 监听器', n1 === 1 && n2 === n1, n1 + ' -> ' + n2);
    ok('重复加载不重复建容器',
      dom3.REG['uiaddInbox'] && (dom3.REG['uiaddAccCard']._html || '').indexOf('uiaddAccCard') === -1);
  } catch (e) { ok('重复加载幂等', false, e.message); }
}

console.log('\n== 10. v0.5.4 专项（合并 / 剪枝 / 复制 / 布局）==');
{
  const dom4 = makeDom();
  const s4 = Object.assign({}, sandbox, {
    __uiaddBooted: false,
    document: dom4.document, renderMind: undefined, renderPersona: undefined,
    petApi: { getConfig: () => Promise.resolve({ config: { chat: { model: 'local', baseURL: '8090/v1' } } }) },
    fetch: () => Promise.reject(new Error('offline')),
  });
  s4.window = s4; s4.globalThis = s4;
  const errors4 = [];
  s4.console = { log() {}, error: function () { errors4.push(Array.prototype.join.call(arguments, ' ')); } };
  try {
    vm.createContext(s4);
    new vm.Script(addonSrc, { filename: 'ui-addons.js' }).runInContext(s4);
    ok('v0.5.4 增补加载无异常', true);
    ok('设置页「已合并」说明卡已注入', Boolean(dom4.REG['uiaddMergedModel']));
    ok('合并说明挂在 section#settings', String(dom4.SECTIONS['settings'].innerHTML || '').includes('uiaddMergedModel'));
    const spans = dom4.SECTIONS['settings']._qsa['label.field > span'];
    ok('普通说明文字标注可点复制',
      spans.slice(0, 4).every((s) => s.getAttribute('data-uiadd-copy')));
    ok('checkbox 两行说明不挂复制、改挂 noToggle（不误切开关）',
      spans.slice(4).every((s) => !s.getAttribute('data-uiadd-copy') && s.getAttribute('data-uiadd-noToggle') === '1'));
    let cbPrevented = false;
    const cbEv = { target: { closest: (sel) => (sel === '[data-uiadd-noToggle]' ? spans[4] : null) },
      preventDefault: () => { cbPrevented = true; } };
    for (const fn of (dom4.document._ev['click'] || [])) fn(cbEv);
    ok('点击 checkbox 说明触发 preventDefault（挡住 label 切开关）', cbPrevented);
    ok('复制走既有委托，没有新增 click 监听器', (dom4.document._ev['click'] || []).length === 1);
    let prevented = false;
    const ev = { target: { closest: (sel) => (sel === '[data-uiadd-copy]' ? spans[0] : null) },
      preventDefault: () => { prevented = true; } };
    for (const fn of (dom4.document._ev['click'] || [])) fn(ev);
    ok('点击说明复制会 preventDefault（挡 label 默认行为）', prevented);
    const cards = dom4.SECTIONS['model']._qsa['.opt-card'];
    ok('只搬 3 张测试卡，预设卡（正文含「方式一」）留在模型页',
      cards.length === 4 &&
      cards.slice(0, 3).every((c) => c.parentNode === dom4.SECTIONS['test']) &&
      cards[3].parentNode === dom4.SECTIONS['model']);
    ok('测试页出现「模型测试」分区标题', Boolean(dom4.REG['uiaddTestModelHead']));
    ok('模型页留下跳转说明', Boolean(dom4.REG['uiaddModelLabNote']));
    ok('增补期间没有被 safe() 吞掉的错误', errors4.length === 0, errors4.join(' | '));
    // 再跑一次 boot 幂等（模拟重复注入）
    new vm.Script(addonSrc, { filename: 'ui-addons.js' }).runInContext(s4);
    ok('重复加载不重复搬移/建卡',
      (dom4.document._ev['click'] || []).length === 1 &&
      cards.slice(0, 3).every((c) => c.parentNode === dom4.SECTIONS['test']) &&
      cards[3].parentNode === dom4.SECTIONS['model'] &&
      String(dom4.SECTIONS['test'].innerHTML || '').split('uiaddTestModelHead').length === 2);
  } catch (e) { ok('v0.5.4 模拟渲染无异常', false, e.message); }

  // 跳转按钮走的是 data-uiadd-tab，复用同一个委托
  const dom5 = makeDom();
  const s5 = Object.assign({}, sandbox, {
    __uiaddBooted: false, document: dom5.document,
    renderMind: undefined, renderPersona: undefined, petApi: undefined,
    fetch: () => Promise.reject(new Error('offline')),
    console: { log() {}, error() {} },
  });
  s5.window = s5; s5.globalThis = s5;
  try {
    vm.createContext(s5);
    new vm.Script(addonSrc, { filename: 'ui-addons.js' }).runInContext(s5);
    const go = { closest: (sel) => (sel === '[data-uiadd-tab]'
      ? { getAttribute: () => 'model' } : null) };
    for (const fn of (dom5.document._ev['click'] || [])) fn({ target: go });
    ok('「前往模型页」按钮能触发对应 tab',
      Boolean(dom5.document.querySelector('[data-tab="model"]')._clicked));
  } catch (e) { ok('跳转按钮可用', false, e.message); }
}

console.log('\n== 11. v0.5.5 双环境：有 / 无那 5 个测试文件都不误删 ==');
{
  // 直接执行补丁后 panel.js 里真实的 visibleTests()，不重写逻辑
  const mVis = /function visibleTests\(\)\s*\{[\s\S]*?\n\}/.exec(
    fs.readFileSync(path.join(TMP, 'renderer', 'panel.js'), 'utf8'));
  const TEST_SRC = fs.readFileSync(path.join(TMP, 'renderer', 'panel.js'), 'utf8');
  const block = /const TESTS = \[([\s\S]*?)\n\];/.exec(TEST_SRC);
  // 只在 TESTS 数组块内取 id；班排表里也有 {id,name} 会误匹配。
  // verify-offline 由 ui-addons.js 注入按钮，不在 TESTS 数组里 → 共 6 项。
  const TEST_IDS = block ? [...block[1].matchAll(/\{ id: '([\w-]+)'/g)].map((x) => x[1]) : [];
  const IDS = ['test-memory', 'test-taxonomy', 'test-schedule', 'test-persona',
    'test-mind', 'verify-traits', 'verify-offline'];
  const A = path.join(TMP, 'envA'), B = path.join(TMP, 'envB'), NUL = path.join(TMP, 'envNull');
  for (const d of [A, B, NUL]) {
    fs.mkdirSync(path.join(d, 'brain'), { recursive: true });
    fs.mkdirSync(path.join(d, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(d, 'brain', 'verify-traits.js'), '// stub');
    fs.writeFileSync(path.join(d, 'tools', 'verify-offline.js'), '// stub');
  }
  // B = 本机完整包：WorkBuddy 实测这 5 个文件都在
  for (const id of IDS.slice(0, 5)) fs.writeFileSync(path.join(B, 'brain', id + '.js'), '// stub');

  function availOf(dir) {
    return IDS.filter((id) => fs.existsSync(id === 'verify-offline'
      ? path.join(dir, 'tools', 'verify-offline.js') : path.join(dir, 'brain', id + '.js')));
  }
  function visibleOf(avail) {
    const s = { window: { UI_TESTS_AVAILABLE: avail }, TESTS: TEST_IDS.map((id) => ({ id })),
      result: null };
    try {
      const src = mVis ? mVis[0] : 'function visibleTests(){ return TESTS; }';
      vm.runInNewContext(src + '; result = visibleTests().map(function(t){return t.id});', s);
    } catch (e) { return null; }
    return s.result;
  }
  ok('mock 基线确实用的是补丁后的 visibleTests()', Boolean(mVis));
  ok('TESTS 入口共 6 项（5 组旧套件一个没删）',
    TEST_IDS.length === 6 && IDS.slice(0, 6).every((x) => TEST_IDS.includes(x)),
    JSON.stringify(TEST_IDS));
  const vA = visibleOf(availOf(A)), vB = visibleOf(availOf(B)), vN = visibleOf(null);
  ok('环境 A（云端包，缺 5 个文件）自动隐藏缺失项，只留 verify-traits',
    Array.isArray(vA) && vA.length === 1 && vA[0] === 'verify-traits', JSON.stringify(vA));
  ok('环境 B（本机完整包，5 个文件都在）6 项全部显示',
    Array.isArray(vB) && vB.length === 6, JSON.stringify(vB));
  ok('检测失败(null) 降级为全显示，绝不误删',
    Array.isArray(vN) && vN.length === 6, JSON.stringify(vN));
  ok('环境 A 下 opt:test:run 有 existsSync 兜底（静态已验）',
    fs.readFileSync(path.join(TMP, 'main.js'), 'utf8').includes('if (!fs.existsSync(file))'));
}

// ── 部署验收：直接断言当前目录的三份文件，不造临时基线 ──
// v0.5.2 及以前只有「自造干净基线」的自检，在没打补丁的目录上也会全 PASS。
if (process.argv.includes('--deployed')) {
  console.log('\n== 9. 部署验收（当前目录，非临时基线）==');
  const H = fs.readFileSync(path.join(ROOT, 'renderer', 'panel.html'), 'utf8');
  const J = fs.readFileSync(path.join(ROOT, 'renderer', 'panel.js'), 'utf8');
  const M = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const A = fs.readFileSync(ADDON, 'utf8');
  const checks = [
    ['ui-addons.js 已注入且只注入一次', (H.match(/ui-addons\.js/g) || []).length === 1],
    ['旧种子文案「同生日必得同一性格」已改', !H.includes('同生日必得同一性格')],
    ['/calibration 相对路径已修', !J.includes("fetch('/calibration')")],
    ['main.js 放行 verify-offline', M.includes('verify-traits|verify-offline')],
    ['main.js 指向 tools/verify-offline.js', M.includes("String(id) === 'verify-offline'")],
    ['两处 lastResult 都补了 accDetail', (M.match(/accDetail: r\.accDetail/g) || []).length === 2],
    ['源头 think.result() 顶层确实有 accDetail',
      /accDetail:\s*extra\.accDetail/.test(fs.readFileSync(path.join(ROOT, 'brain', 'think.js'), 'utf8'))],
    ['两处构造语句运行时都保留 accDetail', (() => {
      const stmts = [...M.matchAll(/mindState\.lastResult = \{[\s\S]*?\};/g)].map((x) => x[0]);
      let kept = 0;
      for (const st of stmts) {
        const s = { mindState: {}, Date,
          r: { accDetail: '行动前边界拦截', verdict: {}, insula: {}, mental: {},
               salience: {}, gateOpen: false, calls: 0 } };
        try {
          vm.runInNewContext(st, s);
          if (s.mindState.lastResult && s.mindState.lastResult.accDetail === '行动前边界拦截') kept++;
        } catch (e) {}
      }
      return stmts.length === 2 && kept === 2;
    })()],
    ['ui-addons.js 是 v0.5.4（含 optimizeUI / sectionById / __uiaddBooted）',
      A.includes('optimizeUI') && A.includes('sectionById') && A.includes('__uiaddBooted')],
    ['设置页 3 个重复模型字段已移除',
      !H.includes('id="baseURL"') && !H.includes('id="apiKey"') && !/<input id="model"/.test(H)],
    ['section#model 仍在（模型页的唯一配置入口）', /<section id="model"/.test(H)],
    // v0.5.5 行为断言：不再只查「注释文字在不在」，而是抽出函数体真的跑一遍
    ['fillSettings 运行时不读 config.chat、不访问被删的 3 个 id', (() => {
      const m = /function fillSettings\(\)\s*\{[\s\S]*?\n\}/.exec(J);
      if (!m || /cfg\.chat/.test(m[0])) return false;
      const touched = [];
      const s = { cfg: { chat: { baseURL: 'SHOULD_NOT_READ' }, http: { port: 7340, enabled: true } },
        pet: { size: 320, fixed: false }, Boolean, Number,
        $: (id) => { touched.push(id); return { value: '', checked: false }; } };
      try { vm.runInNewContext(m[0] + '; fillSettings();', s); } catch (e) { return false; }
      return !touched.some((x) => ['baseURL', 'apiKey', 'model'].includes(x)) &&
        !/cfg\.chat/.test(m[0]);
    })()],
    ['save() 回调体源码里没有 next.chat 赋值（行为，不是注释）', (() => {
      const m = /\$\('save'\)\.addEventListener\('click',\s*async\s*\(\)\s*=>\s*\{([\s\S]*?)\n\}\);/.exec(J);
      return Boolean(m) && !/next\.chat\.(?:baseURL|apiKey|model)\s*=/.test(m[1]) &&
        !/\$\('(?:baseURL|apiKey|model)'\)/.test(m[1]);
    })()],
    ['被删的 3 个 id 在 panel.js 里零残留（顶层不会抛 TypeError）',
      !/\$\('(baseURL|apiKey|model)'\)/.test(J)],
    ['配置唯一入口仍是模型页 mBase/mKey/mModel',
      J.includes("$('mBase')") && J.includes("$('mKey')") && J.includes("$('mModel')")],
    // v0.5.5：入口全部保留，按文件存在性动态过滤 —— 撤销 v0.5.4 的误删
    ['5 组旧测试入口全部保留（本机文件存在就照常显示）',
      ["test-memory", "test-taxonomy", "test-schedule", "test-persona", "test-mind"]
        .every((id) => J.includes("id: '" + id + "'"))],
    ['v0.5.4 的误删注释已清除（升级路径也恢复）',
      !J.includes('未随当前包提供，已移除') &&
      fs.readFileSync(path.join(ROOT, 'tools', 'apply-ui-patch.js'), 'utf8').includes('恢复被 v0.5.4 误删')],
    ['visibleTests() 按 window.UI_TESTS_AVAILABLE 过滤，检测失败降级全显示',
      J.includes('function visibleTests()') && J.includes('!window.UI_TESTS_AVAILABLE')],
    ['tRunAll 也走 visibleTests()', J.includes('for (const t of visibleTests())')],
    ['config:get 下发 availableTests', M.includes('availableTests:')],
    ['opt:test:run 有文件存在性保护', M.includes('if (!fs.existsSync(file))')],
    ['moveModelLab 用 h3 标题精确匹配（不扫整卡文本）',
      A.includes('LAB_TITLES') && A.includes("c.querySelector('h3')") &&
      !/\/方式一\|方式二\|模型输出\/\.test/.test(A)],
    ['fixCopy 对 checkbox 行挂 noToggle', A.includes("setAttribute('data-uiadd-noToggle'")],
    ['测试页重绘挂了补徽标包装', A.includes("wrap('renderTestList'")],
    ['addVerifyTest 升级已有通用按钮（幂等补徽标）', A.includes("row.querySelector('.opt-badge')")],
    ['重绘补徽标 hook 在 boot 中注册', A.includes("safe('测试页重绘挂钩', decorateTestList)") || A.includes('测试页重绘挂钩')],
    ['click 委托对复制分支 preventDefault', A.includes('e.preventDefault()')],
    ['多宠物伪功能按钮已隐藏', H.includes('data-uiadd-legacy-pets')],
    ['布局修复 CSS 已注入（双滚动条）', A.includes('main{flex:1') && A.includes('overflow-x:hidden')],
    ['说明文字可复制（user-select + data-uiadd-copy）',
      A.includes('-webkit-user-select:text') && A.includes("setAttribute('data-uiadd-copy'")],
  ];
  for (const [name, cond] of checks) ok('[部署] ' + name, cond);
  console.log('  提示：未打补丁的目录跑 --deployed 应当 FAIL，这才说明验收有效。');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('\n========================================');
console.log('  UI 自检' + (process.argv.includes('--deployed') ? ' + 部署验收' : '') + ': ' +
  pass + ' PASS / ' + fail + ' FAIL');
console.log('========================================\n');
process.exit(fail ? 1 : 0);
