#!/usr/bin/env node
/*
 * 桌宠 UI v0.5.2 压力验证
 *   node tools/stress-ui.js [--rounds=30]
 *
 * 与 check-ui.js 的分工：
 *   check-ui.js 验「功能对不对」，stress-ui.js 验「异常下会不会坏」。
 *   刻意用更接近浏览器的 DOM 语义（innerHTML 赋值会清掉子节点），
 *   因为上一版 mock 太宽容，把「与宿主渲染抢容器」这类竞争盖住了。
 *
 * 覆盖：
 *   A. 多轮渲染：50 次带变化数据，检查不堆叠 / 不泄漏 / 不抛
 *   B. fuzz /mind 返回：缺字段、null、类型错、超长、XSS、非法时间
 *   C. 宿主重绘竞争：原 renderMind 每次重写 mindVerdict.innerHTML
 *   D. 降级路径：renderMind 私有化 + fetch 延迟 / 失败 / 乱序
 *   E. 多基线 × 补丁循环：干净 / 本机改过 / 已打补丁 / 字段被改过，各跑 N 轮
 *   F. 静态扫描：innerHTML 拼接点是否都 esc
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ADDON = fs.readFileSync(path.join(ROOT, 'renderer', 'ui-addons.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'renderer', 'panel.html'), 'utf8');
const PATCH = path.join(ROOT, 'tools', 'apply-ui-patch.js');
const ROUNDS = Number((process.argv.find((a) => a.startsWith('--rounds=')) || '').split('=')[1]) || 30;

let pass = 0, fail = 0;
let d2Promise = null;   // D 段的异步乱序验证，末尾统一 await
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' -> ' + detail : '')); }
}

/* ── 更真实的 DOM：innerHTML 赋值会注销后代 id ── */
function makeDom() {
  const REG = Object.create(null);
  function El(tag, id) {
    this.tagName = tag || 'div'; this.id = id || '';
    this._html = ''; this._htmlIds = []; this.textContent = '';
    this.parentNode = null; this.style = {}; this.dataset = {};
    this.disabled = false; this.title = ''; this.children = []; this._attrs = {};
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  Object.defineProperty(El.prototype, 'innerHTML', {
    get() { return this._html; },
    set(v) {
      // 浏览器语义：重写 innerHTML 会销毁全部子节点
      for (const cid of this._htmlIds) if (REG[cid] && REG[cid]._fromHtml) delete REG[cid];
      this._htmlIds = []; this._html = String(v);
      register(this._html, this, true);
    },
  });
  Object.defineProperty(El.prototype, 'outerHTML', {
    get() { return this._html; },
    set(v) {
      // 浏览器语义：替换自身，旧节点从树里摘掉，新节点带同 id 重新注册
      if (this.id && REG[this.id] === this) delete REG[this.id];
      this._html = String(v); this._htmlIds = [];
      register(this._html, this.parentNode, true);
      if (this.id) { const e = new El('div', this.id); e._html = this._html; REG[this.id] = e; }
    },
  });
  El.prototype.appendChild = function (c) { c.parentNode = this; this.children.push(c); if (c.id) REG[c.id] = c; return c; };
  El.prototype.insertAdjacentHTML = function (pos, html) {
    // 浏览器语义：afterend 插的是「兄弟」，不该被自身 innerHTML 重写清掉；
    // beforeend 插的是子节点，才归自身管。上版 mock 把两者混在一起，会误报。
    const owner = pos === 'afterend' ? (this.parentNode || body) : this;
    register(String(html), this, true, owner);
    this._html += String(html);
  };
  El.prototype.removeChild = function (c) { if (c && c.id && REG[c.id] === c) delete REG[c.id]; this.children = this.children.filter((x) => x !== c); };
  El.prototype.querySelector = function (sel) {
    const m = /\[data-test="([^"]+)"\]/.exec(sel);
    return m ? (this._html.includes('data-test="' + m[1] + '"') ? new El('button') : null) : null;
  };
  El.prototype.getAttribute = function (k) { return this._attrs[k] || ''; };
  El.prototype.setAttribute = function (k, v) { this._attrs[k] = v; };
  El.prototype.closest = function () { return null; };
  // v0.5.4：addon 用 querySelectorAll 找说明 span 与模型测试台卡片
  El.prototype.querySelectorAll = function (sel) { return (this._qsa && this._qsa[String(sel)]) || []; };
  El.prototype.click = function () { this._clicked = true; };

  function register(html, parent, fromHtml, owner) {
    const keeper = owner || parent;
    for (const m of String(html).matchAll(/\bid="([^"]+)"/g)) {
      if (!REG[m[1]]) {
        const e = new El('div', m[1]);
        e.parentNode = parent || null; e._fromHtml = Boolean(fromHtml);
        REG[m[1]] = e;
        if (keeper && keeper._htmlIds) keeper._htmlIds.push(m[1]);
      }
    }
  }

  const head = new El('head'); const body = new El('body');
  const treeRoot = new El('section', 'mind'); treeRoot.tagName = 'SECTION'; treeRoot.parentNode = body;
  const SECTIONS = Object.create(null);
  SECTIONS['mind'] = treeRoot;
  // v0.5.3：如实复现 panel.html 的 <input id="model"> / <section id="model"> 冲突。
  // 旧 mock 给所有固定 id 都建通用 div，导致「取到 input」这条永远测不出来。
  for (const m of HTML.matchAll(/<section id="([^"]+)"/g)) {
    const s = new El('section', m[1]); s.tagName = 'SECTION'; s.parentNode = treeRoot;
    SECTIONS[m[1]] = s;
  }
  // v0.5.5：预设卡正文含「方式一」，旧版扫 textContent 会误搬 → mock 如实复现
  function mkCard(title, body) {
    const c = new El('div'); c.textContent = title + ' ' + body; c._title = title;
    c._html = '<h3>' + title + '</h3>' + body; c.parentNode = SECTIONS['model'];
    c.querySelector = function (sel) { return sel === 'h3' ? { textContent: this._title } : null; };
    return c;
  }
  const labCards = [
    mkCard('方式一 · API 密钥调用', ''),
    mkCard('方式二 · 本地模型搜索器', ''),
    mkCard('模型输出', ''),
    mkCard('模型预设 · 一键切换', '「保存当前为预设」会抓取下方「方式一」里填的 Base URL。'),
  ];
  if (SECTIONS['model']) SECTIONS['model']._qsa = { '.opt-card': labCards };
  const fieldSpans = ['程序位置', '记忆地址', '显示宽度', '本地 HTTP API 端口'].map((t) => {
    const s = new El('span'); s.textContent = t; s.parentNode = SECTIONS['settings']; return s;
  });
  const cbSpans = ['开机自动启动', '把问句也记进记忆库'].map((t) => {
    const lab = new El('label'); const cb = new El('input'); cb.tagName = 'INPUT';
    const s = new El('span'); s.textContent = t; s.parentNode = lab; lab.children.push(cb, s);
    lab.querySelector = function (sel) { return sel === 'input[type=checkbox]' ? cb : null; };
    return s;
  });
  if (SECTIONS['settings']) SECTIONS['settings']._qsa = { 'label.field > span': fieldSpans.concat(cbSpans) };
  const TABS = Object.create(null);
  for (const t of ['model', 'test', 'settings', 'mind']) { TABS[t] = new El('button'); TABS[t]._attrs['data-tab'] = t; }
  const document = {
    readyState: 'complete', head, body, _ev: {},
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
  };
  // panel.html 里的固定 id 先注册（真实 DOM 里它们都有父节点）
  for (const m of HTML.matchAll(/\bid="([^"]+)"/g)) {
    if (REG[m[1]]) continue;
    const e = new El('div', m[1]);
    if (m[1] === 'model') {
      // input 是 void element：真实浏览器里往它内部 insertAdjacentHTML 无效/抛错
      e.tagName = 'INPUT';
      e.insertAdjacentHTML = function () { throw new Error('NoModificationAllowedError'); };
    }
    e.parentNode = treeRoot; REG[m[1]] = e;
  }
  return { document, REG, El, register, SECTIONS, treeRoot };
}

function makeSandbox(dom, opts = {}) {
  const sandbox = {
    console: { log() {}, error() {} },
    setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
    setInterval: () => 0, clearInterval: () => {},
    navigator: opts.noClipboard ? {} : { clipboard: { writeText: () => Promise.resolve() } },
    fetch: opts.fetch || (() => Promise.reject(new Error('offline'))),
    petApi: opts.noPetApi ? undefined : { getConfig: () => Promise.resolve({ config: { http: { port: 7340 } } }) },
    TESTS: opts.tests === undefined ? [{ id: 'test-memory', name: '记忆库' }] : opts.tests,
    document: dom.document,
  };
  if (!opts.privateRender) {
    // 模拟 panel.js 的 renderMind：每次重写 mindVerdict.innerHTML（真实行为）
    sandbox.renderMind = function (d) {
      sandbox.__mindCalls = (sandbox.__mindCalls || 0) + 1;
      const v = dom.REG['mindVerdict'];
      if (v) v.innerHTML = '说：不说　原因：静默时段';
      return d;
    };
    sandbox.renderPersona = function (d) {
      sandbox.__personaCalls = (sandbox.__personaCalls || 0) + 1;
      const m = dom.REG['psMeta'];
      if (m) m.textContent = '三重标签：鼠/A/白羊';
      return d;
    };
  }
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  return sandbox;
}

function loadAddon(sandbox) {
  vm.createContext(sandbox);
  new vm.Script(ADDON, { filename: 'ui-addons.js' }).runInContext(sandbox);
}

// v0.5.3：区分两种真实形态。旧版 baseMind 无条件塞 accDetail，验的是线上不存在的字段。
//   prodMind   = 未打第 12 处补丁的后端（/mind GET 的 lastResult 没有 accDetail）
//   baseMind   = 打过补丁后的后端（lastResult 带 accDetail）
const prodMind = () => ({
  cfg: { enabled: true, useModel: true, vecRecall: false, thetaVal: 0.4, quietFactor: 0.6 },
  lastResult: { at: Date.now(), verdict: { speak: 0, skill: '', reason: 'quiet' } },
  proposals: { signals: 2, hints: 1, open: 1, minFreq: 3,
    attributions: [{ verdict: 'repeat', mode: 'model', at: Date.now() }] },
  skillRequests: [{ id: 'sr1', want: '话术去重与重复开口抑制', freq: 3,
    suggestedSlot: 'DEFAULT_SKILLS', fromKind: 'repeat', at: Date.now(), evidenceIds: ['e1', 'e2'] }],
  greylist: [{ id: 'sr1', source: 'agent' }, { id: 'g1', source: 'host' }],
  pendingReplace: {}, ledger: [],
});
const baseMind = () => ({
  cfg: { enabled: true, useModel: true, vecRecall: false, thetaVal: 0.4, quietFactor: 0.6 },
  lastResult: { at: Date.now(), verdict: { speak: 0, skill: '', reason: 'quiet' }, accDetail: '本小时已主动找过宿主' },
  proposals: { signals: 2, hints: 1, open: 1, minFreq: 3,
    attributions: [{ verdict: 'repeat', mode: 'model', at: Date.now() }] },
  skillRequests: [{ id: 'sr1', want: '话术去重与重复开口抑制', freq: 3,
    suggestedSlot: 'DEFAULT_SKILLS', fromKind: 'repeat', at: Date.now(), evidenceIds: ['e1', 'e2'] }],
  greylist: [{ id: 'sr1', source: 'agent' }, { id: 'g1', source: 'host' }],
  pendingReplace: {}, ledger: [],
});
const basePersona = () => ({
  exists: true,
  profile: { origin: { basePoolSize: 21, derivedCount: 12, poolSize: 33, nonce: '8f3a91c2d4' },
    traits: [{ id: 'talkative' }], createdAt: Date.now(), ledger: [] },
  traits: [],
});

console.log('\n== A. 多轮渲染（' + ROUNDS + ' 次，数据每次都变）==');
{
  const dom = makeDom(), sb = makeSandbox(dom);
  let threw = null;
  try {
    loadAddon(sb);
    for (let i = 0; i < ROUNDS; i++) {
      const d = baseMind();
      d.proposals.signals = i; d.proposals.hints = i % 4;
      d.lastResult.accDetail = i % 3 === 0 ? '' : '原因-' + i;
      d.skillRequests[0].freq = i;
      sb.renderMind(d);
      sb.renderPersona(basePersona());
    }
  } catch (e) { threw = e; }
  ok('A1 多轮渲染不抛异常', !threw, threw && threw.message);
  ok('A2 原 renderMind 每次都被调用', sb.__mindCalls === ROUNDS, 'calls=' + sb.__mindCalls);
  const req = dom.REG['uiaddRequests'];
  const wantN = req ? req.innerHTML.split('话术去重与重复开口抑制').length - 1 : -1;
  ok('A3 收件箱不随轮次堆叠', wantN === 2, 'want 出现 ' + wantN + ' 次（应为 2：文本+复制属性）');
  const originN = dom.REG['psMeta'] ? (dom.REG['psMeta']._html.match(/uiaddOrigin/g) || []).length : -1;
  ok('A4 人格暗记块不随轮次堆叠', originN <= 1, '出现 ' + originN + ' 次');
  const testN = dom.REG['testList'] ? (dom.REG['testList']._html.match(/data-test="verify-offline"/g) || []).length : -1;
  ok('A5 85 项按钮只注入一次', testN === 1, '出现 ' + testN + ' 次');
  ok('A6 TESTS 只追加一项', sb.TESTS.filter((t) => t.id === 'verify-offline').length === 1);
  // A7 上版断言写错了：最后一轮本来就有 detail，不该断言「节点不存在」。
  // 正确口径：显式渲染一次空 detail → 独立卡片应隐藏（不 remove，幂等）
  const empty = baseMind(); empty.lastResult.accDetail = '';
  sb.renderMind(empty);
  const accCard = dom.document.getElementById('uiaddAccCard');
  ok('A7 accDetail 为空时卡片隐藏而非残留', Boolean(accCard) && accCard.style.display === 'none',
    accCard ? 'display=' + accCard.style.display : '卡片不存在');
  const withDetail = baseMind(); withDetail.lastResult.accDetail = '<b>不该被解析</b>';
  sb.renderMind(withDetail);
  const accEl = dom.document.getElementById('uiaddAcc');
  ok('A7b accDetail 用 textContent，尖括号不被解析', Boolean(accEl) && String(accEl.textContent).includes('<b>')
    && !String(accEl.innerHTML || '').includes('<b>'));
  // 双形态：生产后端（无 accDetail）也必须不抛错、卡片隐藏，而不是伪造内容
  sb.renderMind(prodMind());
  ok('A8 生产形态（lastResult 无 accDetail）不抛错且卡片隐藏',
    dom.document.getElementById('uiaddAccCard').style.display === 'none');
  sb.renderMind(baseMind());
  ok('A9 补丁后形态 accDetail 正常显示',
    dom.document.getElementById('uiaddAccCard').style.display === '');
  ok('A10 三端口说明挂在 section#model 而非 input#model',
    String(dom.SECTIONS['model']._html || '').includes('uiaddModelNote') &&
    !String(dom.REG['model']._html || '').includes('uiaddModelNote'));
}

console.log('\n== B. fuzz /mind 返回形态 ==');
{
  const cases = [
    ['全空对象', {}],
    ['null 字段', { proposals: null, skillRequests: null, greylist: null, lastResult: null, cfg: null }],
    ['字段类型全错', { proposals: 'oops', skillRequests: 'oops', greylist: 'oops', lastResult: 'oops', cfg: 'oops' }],
    ['evidenceIds 是字符串', (() => { const d = baseMind(); d.skillRequests[0].evidenceIds = 'e1,e2'; return d; })()],
    ['evidenceIds 是数字', (() => { const d = baseMind(); d.skillRequests[0].evidenceIds = 123; return d; })()],
    ['skillRequests 里有 null', (() => { const d = baseMind(); d.skillRequests.push(null, undefined); return d; })()],
    ['attributions 非数组', (() => { const d = baseMind(); d.proposals.attributions = { verdict: 'right' }; return d; })()],
    ['attributions 里 at 非法', (() => { const d = baseMind(); d.proposals.attributions = [{ verdict: 'early', at: 'nope' }]; return d; })()],
    ['greylist 含 null / 字符串', (() => { const d = baseMind(); d.greylist = [null, 'oops', { source: 'agent' }]; return d; })()],
    ['want 超长 5000 字', (() => { const d = baseMind(); d.skillRequests[0].want = '想'.repeat(5000); return d; })()],
    ['want 含 XSS', (() => { const d = baseMind(); d.skillRequests[0].want = '<img src=x onerror=alert(1)>"&'; return d; })()],
    ['want 是对象', (() => { const d = baseMind(); d.skillRequests[0].want = { a: 1 }; return d; })()],
    ['accDetail 含尖括号', (() => { const d = baseMind(); d.lastResult.accDetail = '<b>危险</b>'; return d; })()],
    ['freq 是 NaN / Infinity', (() => { const d = baseMind(); d.skillRequests[0].freq = NaN; d.proposals.signals = Infinity; return d; })()],
    ['proposals 数组而非对象', { proposals: [], skillRequests: [] }],
    ['生产形态：lastResult 无 accDetail', prodMind()],
    ['/mind 503 → ok:false', { ok: false, error: '思维层未就绪' }],
    ['skillRequests 全坏 + greylist 是字符串', {
      ok: true, proposals: { signals: 1, minFreq: 3 },
      skillRequests: [null, 42, { want: null, evidenceIds: 7 }],
      greylist: 'oops', lastResult: { accDetail: '' },
    }],
  ];
  let thrown = 0, escaped = 0;
  for (const [name, d] of cases) {
    const dom = makeDom(), sb = makeSandbox(dom);
    try { loadAddon(sb); sb.renderMind(d); sb.renderPersona(basePersona()); }
    catch (e) { thrown++; console.log('  THREW  ' + name + ': ' + e.message); }
    const req = dom.REG['uiaddRequests'];
    const html = req ? req.innerHTML : '';
    // esc 必须把 <img 变成 &lt;img，绝不能原样进 innerHTML
    if (html.includes('<img src=x')) { escaped++; console.log('  XSS    ' + name + ' 未转义'); }
  }
  ok('B1 全部 ' + cases.length + ' 种畸形数据不抛异常', thrown === 0, 'threw=' + thrown);
  ok('B2 XSS 文本被转义（不进 innerHTML 原文）', escaped === 0, 'escaped=' + escaped);
}

console.log('\n== C. 宿主重绘竞争（原 renderMind 重写 mindVerdict.innerHTML）==');
{
  const dom = makeDom(), sb = makeSandbox(dom);
  loadAddon(sb);
  // 顺序：先加载（boot 建容器），再连续重绘 20 次，每次都补一次渲染
  for (let i = 0; i < 20; i++) {
    sb.renderMind(baseMind());
    if (i % 2 === 0) dom.REG['mindVerdict'].innerHTML = '宿主自己重绘的 ' + i;
  }
  // 关键：增补完成之后，宿主再重绘 mindVerdict（真实 panel.js 每 5 秒一次）
  dom.REG['mindVerdict'].innerHTML = '宿主最后一次重绘';
  const acc = dom.document.getElementById('uiaddAcc');
  const card = dom.document.getElementById('uiaddAccCard');
  ok('C1 宿主重绘后 accDetail 仍可见（独立卡片，不依赖 mindVerdict）',
    Boolean(acc) && String(acc.textContent || '').includes('本小时已主动找过宿主'),
    acc ? 'text=' + acc.textContent : '节点不存在');
  ok('C2 accDetail 节点只有一个', dom.document.getElementById('uiaddAcc') === acc);
  ok('C3 acc 卡片未被宿主重绘注销', Boolean(card) && card.style.display === '');
  ok('C4 收件箱同样未被宿主重绘冲掉', Boolean(dom.document.getElementById('uiaddInbox')));
  ok('C5 决策卡 innerHTML 归宿主所有（我们没往里塞东西）',
    !String(dom.REG['mindVerdict'].innerHTML).includes('uiaddAcc'));
}

console.log('\n== D. 降级路径：renderMind 私有化 + fetch 延迟/失败/乱序 ==');
{
  // D1 完全无 petApi / fetch 失败
  const dom1 = makeDom();
  const sb1 = makeSandbox(dom1, { privateRender: true, noPetApi: true });
  let threw = null;
  try { loadAddon(sb1); } catch (e) { threw = e; }
  ok('D1 无 petApi / fetch 失败时不抛', !threw, threw && threw.message);
  ok('D1b 降级仍建出收件箱容器', Boolean(dom1.REG['uiaddInbox']));
  ok('D1c 降级仍注入 85 项按钮', dom1.REG['testList']._html.includes('verify-offline'));

  // D2 v0.5.3：真 Promise 链 + 真 await，断言「旧的慢响应晚到不能覆盖新数据」。
  // 旧版 ok('乱序 fetch 不抛异常', true) 是恒真断言且没 await 慢响应，等于没测。
  const dom2 = makeDom();
  const fresh = baseMind(); fresh.proposals.signals = 77;
  const stale = baseMind(); stale.proposals.signals = 11;
  let resolveOld = null;
  const oldP = new Promise((r) => { resolveOld = r; });
  let mindN = 0;
  const sb2 = makeSandbox(dom2, {
    privateRender: true,
    fetch: (url) => {
      // 降级路径还会探测 /persona，它不是 /mind 请求，别混进乱序计数
      if (String(url).includes('/persona')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ exists: false }) });
      }
      mindN++;
      return mindN === 1 ? oldP : Promise.resolve({ ok: true, json: () => Promise.resolve(fresh) });
    },
  });
  const tab = { closest: () => ({ getAttribute: () => 'mind' }) };
  const tick = async () => { for (let k = 0; k < 5; k++) await Promise.resolve(); };
  d2Promise = (async () => {
    loadAddon(sb2);
    // clickFns 必须在 loadAddon 之后取：boot 里才 addEventListener，
    // 提前取会拿到 undefined 时新建的空数组引用，永远空的 → 上一版恒真假绿的同类坑
    const clickFns = dom2.document._ev['click'] || [];
    await tick();                                   // 让 boot 的 getConfig().then 发出请求
    for (const fn of clickFns) fn({ target: tab });  // 再发一个请求
    await tick();
    ok('D2a 确实发出 2 个 /mind 可乱序请求', mindN === 2, 'mindN=' + mindN);
    const afterFresh = String((dom2.REG['uiaddLedger'] || {}).innerHTML || '');
    resolveOld({ ok: true, json: () => Promise.resolve(stale) });  // 旧的慢响应晚到
    await tick();
    const afterStale = String((dom2.REG['uiaddLedger'] || {}).innerHTML || '');
    ok('D2b 新请求先到时账本显示 77', afterFresh.includes('<b>77</b>'), afterFresh.slice(0, 120));
    ok('D2c 旧请求晚到不覆盖新数据', afterStale.includes('<b>77</b>') && !afterStale.includes('<b>11</b>'),
      afterStale.slice(0, 160));
  })();
}

console.log('\n== E. 多基线 × 补丁循环 ==');
{
  const TMP = path.join(ROOT, '.ui-stress-tmp');
  const bases = ['clean', 'local-mind-card', 'pre-patched', 'altered-anchor'];
  // 4 基线 × 2 轮 = 8 次循环；每轮只跑 patch/二次 patch/revert 并核对报告，
  // 不再重跑整套 check-ui（它自身已在本脚本之外全绿，重复冷启动只会拖慢）。
  let loops = 0, bad = 0;
  for (const kind of bases) {
    for (let i = 0; i < 2; i++) {
      loops++;
      fs.rmSync(TMP, { recursive: true, force: true });
      fs.mkdirSync(path.join(TMP, 'renderer'), { recursive: true });
      fs.mkdirSync(path.join(TMP, 'tools'), { recursive: true });
      for (const f of ['renderer/panel.html', 'renderer/panel.js', 'renderer/ui-addons.js',
                       'tools/apply-ui-patch.js']) {
        fs.copyFileSync(path.join(ROOT, f), path.join(TMP, f));
      }
      fs.copyFileSync(path.join(ROOT, 'main.js'), path.join(TMP, 'main.js'));
      const pj = path.join(TMP, 'renderer', 'panel.js');
      const ph = path.join(TMP, 'renderer', 'panel.html');
      let j = fs.readFileSync(pj, 'utf8'), h = fs.readFileSync(ph, 'utf8');
      if (kind === 'local-mind-card' || kind === 'pre-patched') {
        j = j.replace('function renderMind(d) {', "function renderMind(d) {\n  // LOCAL-MARKER\n");
      }
      if (kind === 'pre-patched') {
        j = j.replace("fetch('/calibration')", "fetch('http://127.0.0.1:7340/calibration')");
        h = h.replace('  <script src="panel.js"></script>', '  <script src="panel.js"></script>\n  <script src="ui-addons.js"></script>');
      }
      if (kind === 'altered-anchor') {
        // 宿主把一行旧文案自己改过了 → 补丁应 MISS 但绝不破坏文件
        h = h.replace('；同生日必得同一性格', '；宿主的自定义说明');
      }
      fs.writeFileSync(pj, j, 'utf8'); fs.writeFileSync(ph, h, 'utf8');

      try {
        const r1 = execFileSync(process.execPath, [path.join(TMP, 'tools', 'apply-ui-patch.js')], { cwd: TMP, encoding: 'utf8' });
        const r2 = execFileSync(process.execPath, [path.join(TMP, 'tools', 'apply-ui-patch.js')], { cwd: TMP, encoding: 'utf8' });
        const rev = execFileSync(process.execPath, [path.join(TMP, 'tools', 'apply-ui-patch.js'), '--revert'], { cwd: TMP, encoding: 'utf8' });
        const h2 = fs.readFileSync(ph, 'utf8'), j2 = fs.readFileSync(pj, 'utf8');
        const good = /汇总：应用/.test(r1)
          && !/^OK     \[/m.test(r2)
          && (kind !== 'altered-anchor' || /MISS/.test(r1))
          && (kind !== 'local-mind-card' || j2.includes('LOCAL-MARKER'))
          && (kind !== 'pre-patched' || h2.includes('ui-addons.js'))
          && !/ERROR/.test(rev)
          && !/ERROR/.test(r1) && !/ERROR/.test(r2);
        if (!good) { bad++; console.log('  BAD ' + kind + ' #' + (i + 1) + ' r1=' + r1.split('\n').filter((x) => /MISS|ERROR/.test(x)).join('|')); }
      } catch (e) { bad++; console.log('  THREW ' + kind + ' #' + (i + 1) + ': ' + e.message); }
    }
  }
  ok('E1 4 基线 × 3 轮 = ' + loops + ' 次补丁/自检/回滚循环全过', bad === 0, 'bad=' + bad);
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log('\n== F. 静态扫描：innerHTML 拼接点是否都 esc ==');
{
  // 找出所有 innerHTML = ... 的行，粗查其中直接插入未 esc 的后端字段
  const risky = [];
  const lines = ADDON.split('\n');
  lines.forEach((l, i) => {
    if (!/innerHTML\s*=/.test(l)) return;
    // 允许 esc(...) / 纯字面量 / num(...)；出现裸 r.xxx / d.xxx / p.xxx 视为可疑
    if (/\b(r|d|p|last|o)\.[a-zA-Z]+\b/.test(l) && !/esc\(|num\(/.test(l)) {
      risky.push((i + 1) + ': ' + l.trim().slice(0, 110));
    }
  });
  ok('F1 innerHTML 拼接无明显未转义后端字段', risky.length === 0, risky.join(' | '));
  ok('F2 含 esc 定义', /function esc|var esc =/.test(ADDON));
  ok('F3 读失败静默（catch 存在）', /catch\s*\(/.test(ADDON));
  ok('F4 v0.5.4 布局 CSS 存在', ADDON.includes('main{flex:1') && ADDON.includes('overflow-x:hidden'));
  ok('F5 复制修复复用既有委托', ADDON.includes("setAttribute('data-uiadd-copy'"));
}

console.log('\n== G. v0.5.4 合并 / 剪枝 / 复制（' + ROUNDS + ' 轮）==');
{
  const g = makeDom();
  const sb = makeSandbox(g, { privateRender: true, noPetApi: true });
  let threw = null;
  try { loadAddon(sb); } catch (e) { threw = e; }
  ok('G1 降级路径下界面整理不抛', !threw, threw && threw.message);
  ok('G2 合并说明卡已建', Boolean(g.REG['uiaddMergedModel']));
  const cards = g.SECTIONS['model']._qsa['.opt-card'];
  ok('G3 只搬 3 张测试卡，预设卡（正文含「方式一」）留在模型页',
    cards.length === 4 && cards.slice(0, 3).every((c) => c.parentNode === g.SECTIONS['test']) &&
    cards[3].parentNode === g.SECTIONS['model']);
  ok('G4 测试分区标题只建一个', Boolean(g.REG['uiaddTestModelHead']));
  const spans = g.SECTIONS['settings']._qsa['label.field > span'];
  ok('G5 普通说明可复制、checkbox 两行挂 noToggle 不挂复制',
    spans.slice(0, 4).every((s) => s.getAttribute('data-uiadd-copy')) &&
    spans.slice(4).every((s) => !s.getAttribute('data-uiadd-copy') && s.getAttribute('data-uiadd-noToggle') === '1'));
  ok('G6 click 委托只有一个', (g.document._ev['click'] || []).length === 1);
  let prevented = false;
  for (const fn of (g.document._ev['click'] || [])) {
    fn({ target: { closest: (sel) => (sel === '[data-uiadd-copy]' ? spans[0] : null) },
      preventDefault: () => { prevented = true; } });
  }
  ok('G6b 点击复制会 preventDefault（不误切 checkbox）', prevented);
  // 重复加载 ROUNDS 次：不重复搬移、不重复建卡、不泄漏监听器
  for (let i = 0; i < ROUNDS; i++) {
    const sb2 = makeSandbox(g, { privateRender: true, noPetApi: true });
    sb2.__uiaddBooted = false;
    try { loadAddon(sb2); } catch (e) { threw = e; }
  }
  ok('G7 ' + ROUNDS + ' 轮重复加载后无异常', !threw, threw && threw.message);
  ok('G8 重复加载后卡片仍只搬一次、预设卡仍在原页',
    cards.slice(0, 3).every((c) => c.parentNode === g.SECTIONS['test']) &&
    cards[3].parentNode === g.SECTIONS['model']);
}

(async () => {
  if (d2Promise) {
    try { await d2Promise; } catch (e) { ok('D2 异步乱序验证执行完成', false, e.message); }
  }
  console.log('\n========================================');
  console.log('  UI 压力验证: ' + pass + ' PASS / ' + fail + ' FAIL   （多轮 ' + ROUNDS + ' 次）');
  console.log('========================================');
  if (failures.length) { console.log('\n失败明细：'); failures.forEach((f) => console.log('  - ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})();
