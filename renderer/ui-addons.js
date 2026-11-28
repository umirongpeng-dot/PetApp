/*
 * 桌宠面板 v0.5.3 UI 增补（注入式）
 * ------------------------------------------------------------
 * 设计前提：宿主本机的 renderer/ 可能已经改过心情卡（arousal / intensity /
 * origin / 死区标签）。本模块**不覆盖任何既有渲染函数**，只做三件事：
 *   1. 包装 window.renderMind / window.renderPersona（先调原函数，再补渲染）
 *   2. 往既有容器里 append 新区块（幂等：先查 id，存在则只更新内容）
 *   3. 一个全局 click 委托，处理「复制 want」与「切到内心页立即刷新」
 *
 * v0.5.3 复查（WorkBuddy 回执）修掉的 4 类真问题：
 *   ① accDetail 读不到 → 后端第 12 处补丁补 lastResult 字段（见 apply-ui-patch.js）
 *   ② 模型页说明注不进 → getElementById('model') 取到的是 <input id="model">，
 *      真正的容器是 <section id="model">；改用 sectionById() 精确定位
 *   ③ 畸形数据整块中断 → 所有列表逐条 try + arr/obj/text 防御；
 *      每个增补块独立 safe() 包裹，一处坏不影响其余
 *   ④ 重复加载泄漏 → window.__uiaddBooted 幂等 + 保存 interval handle
 *   另：/mind 503 / ok:false 不再渲染全 0 账本；两块一次插入固定顺序与归属
 *
 * 所有新增展示均只读：不写状态、不改 verdict、不新增在线模型调用。
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  };
  var num = function (v, d) { var n = Number(v); return isFinite(n) ? n : (d || 0); };
  var text = function (v) { return v == null ? '' : String(v); };
  /* 防御三件套：任何一条后端字段畸形都退化成空集合/空对象，而不是整块抛错 */
  var arr = function (v) { return Array.isArray(v) ? v : []; };
  var obj = function (v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };

  var STYLE_ID = 'uiadd-style';
  var style = [
    '.uiadd-card{padding:10px;background:#fff;border:1px solid #dde3ec;border-radius:8px;margin-top:8px}',
    '.uiadd-item{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 0;border-bottom:1px dashed #eef2f7}',
    '.uiadd-item:last-child{border-bottom:0}',
    '.uiadd-item .nm{flex:1;min-width:120px;color:#334}',
    '.uiadd-item small{color:#889;flex-basis:100%;padding-left:2px;line-height:1.5}',
    '.uiadd-kv{color:#566;font-size:12px;line-height:1.7;border-top:1px dashed #dde3ec;margin-top:8px;padding-top:6px}',
    '.uiadd-badge{display:inline-block;font-size:11px;padding:1px 6px;border-radius:4px;background:#eaf1ff;color:#3a63c8;flex:none}',
    '.uiadd-warn{background:#fffaf0;border-color:#f0dcae;color:#8a6a20}',
    '.uiadd-acc{color:#889}',
    /* v0.5.4 布局修复：面板窗口固定 480×520，9 个 tab 在窄窗口换行后
       header 实际高于 54px，而 main 硬写 calc(100vh - 54px) → 纵向溢出；
       input 无 box-sizing，label.field input{width:100%} 每个再宽 18px → 横向溢出。
       两条滚动条同时出现，就是截图里的「双滑动条」。 */
    'html,body{height:100%}',
    'body{display:flex;flex-direction:column;overflow:hidden}',
    'header{flex:none}',
    'main{flex:1;min-height:0;height:auto;overflow-y:auto;overflow-x:hidden}',
    'input,textarea,select{box-sizing:border-box;max-width:100%}',
    'label.field input[type=text],label.field input[type=password],label.field input[type=number]{box-sizing:border-box}',
    '.row{flex-wrap:wrap}',
    '.opt-field{min-width:0;flex:1 1 110px}',
    /* v0.5.4 复制修复：显式覆盖任何继承来的 user-select:none */
    'label.field,label.field>span,.hint,.opt-card,.opt-out,.uiadd-card,#status,#envOut{user-select:text;-webkit-user-select:text}',
    'label.field>span[data-uiadd-copy]{cursor:copy}',
    '.uiadd-labnote{color:#667;font-size:12px;line-height:1.7}'
  ].join('');

  function injectStyle() {
    if ($(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = style;
    (document.head || document.body).appendChild(s);
  }

  /* 精确定位 <section id="...">。
     panel.html:425 有 <input id="model">，:435 才是 <section id="model">；
     getElementById('model') 永远返回前者（input 是 void element，往里插无效）。
     优先 querySelector('section#id')，老环境回退到 tagName 校验。 */
  function sectionById(id) {
    var d = document;
    if (typeof d.querySelector === 'function') {
      try { var s = d.querySelector('section#' + id); if (s) return s; } catch (e) {}
    }
    var e = $(id);
    return e && String(e.tagName || '').toUpperCase() === 'SECTION' ? e : null;
  }

  /* ────────────────────────────────────────────────────────────
   * 1) 内心页：截断详情 + 她想要什么 · 自律提案
   *    两块**一次插入**到「最近一次决策」卡片之后：顺序固定、同属 #mind section。
   *    截断详情用独立卡片，不与 renderMind 每次重写 mindVerdict.innerHTML 竞争。
   * ──────────────────────────────────────────────────────────── */
  var ACC_ID = 'uiaddAccCard';
  var INBOX_ID = 'uiaddInbox';

  var ACC_HTML = '<div class="uiadd-card uiadd-acc" id="' + ACC_ID + '" style="display:none">' +
    '<small id="uiaddAcc"></small></div>';

  var INBOX_HTML = '<div class="uiadd-card" id="' + INBOX_ID + '">' +
    '<div class="row" style="align-items:center;margin-bottom:6px">' +
      '<strong style="font-size:14px">她想要什么 · 自律提案</strong>' +
      '<span class="hint" style="margin-left:auto" id="uiaddInboxAt"></span>' +
    '</div>' +
    '<div class="hint" style="margin-bottom:6px;line-height:1.6">' +
      '②→⑤ 的宿主收件箱。在线只记证据（line 回退 / 未归类意图 / 边界拦截），' +
      '日结归并成提案写进灰名单自律位。技能由宿主在代码侧实现；这里只读，不写状态。' +
    '</div>' +
    '<div id="uiaddRequests"></div>' +
    '<div class="uiadd-kv" id="uiaddLedger"></div>' +
  '</div>';

  function ensureBlocks() {
    var acc = $(ACC_ID), inbox = $(INBOX_ID);
    if (acc && inbox) return true;
    var anchor = $('mindVerdict');
    if (!anchor) return false;
    var card = anchor.parentNode;
    // 压力验证发现：宿主改版把 mindVerdict 挪成孤儿节点时会抛 TypeError，
    // 若 boot 没兜住会连坐拖垮整个脚本。这里三层守卫 + 上层 safe() 包裹。
    if (!card || typeof card.insertAdjacentHTML !== 'function') return false;
    var html = (acc ? '' : ACC_HTML) + (inbox ? '' : INBOX_HTML);
    if (!html) return true;
    card.insertAdjacentHTML('afterend', html);
    return Boolean($(ACC_ID) && $(INBOX_ID));
  }

  /* 逐条降级：坏一条只影响那一行，整块收件箱不消失 */
  function renderRequests(list, minFreq) {
    var box = $('uiaddRequests');
    if (!box) return;
    var rows = [];
    arr(list).forEach(function (r) {
      try {
        if (!r || typeof r !== 'object') {
          rows.push('<div class="hint">（一条提案数据异常，已跳过）</div>');
          return;
        }
        var want = text(r.want || '（未命名能力）');
        var at = r.at ? new Date(r.at).toLocaleString('zh-CN',
          { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
        var slot = text(r.suggestedSlot || 'DEFAULT_SKILLS');
        var ev = arr(r.evidenceIds).map(text).filter(Boolean).slice(0, 3).join('、') || '—';
        rows.push('<div class="uiadd-item">' +
          '<span class="uiadd-badge">自律</span>' +
          '<span class="nm">' + esc(want) + '</span>' +
          '<button class="plain" data-uiadd-copy="' + esc(want) + '">复制</button>' +
          '<small>证据 ' + esc(num(r.freq, 0)) + ' 次 · 建议槽 ' + esc(slot) +
            ' · 来源 ' + esc(text(r.fromKind || 'agent')) + ' · ' + esc(at) +
            ' · 证据 id ' + esc(ev) + '</small>' +
        '</div>');
      } catch (e) {
        rows.push('<div class="hint">（一条提案渲染失败，已跳过）</div>');
      }
    });
    box.innerHTML = rows.length ? rows.join('') :
      '<div class="hint">（暂无自律提案 · 同类证据累计 ' + esc(num(minFreq, 3)) + ' 条后由日结归并）</div>';
  }

  function renderInboxLedger(d) {
    var box = $('uiaddLedger');
    if (!box) return;
    var p = obj(d.proposals);
    var atts = arr(p.attributions);
    var last = null;
    for (var i = atts.length - 1; i >= 0; i--) {
      if (atts[i] && typeof atts[i] === 'object') { last = atts[i]; break; }
    }
    var grey = arr(d.greylist);
    var agent = grey.filter(function (g) { return g && typeof g === 'object' && g.source === 'agent'; }).length;
    var host = grey.length - agent;

    var lastLine = '（无）';
    if (last) {
      try {
        lastLine = '<b>' + esc(text(last.verdict || '—')) + '</b>（' + esc(text(last.mode || '—')) +
          '，' + esc(new Date(last.at).toLocaleString('zh-CN')) + '）';
      } catch (e) { lastLine = '<b>' + esc(text(last.verdict || '—')) + '</b>'; }
    }

    box.innerHTML = [
      '提案账本：待归并证据 <b>' + num(p.signals, 0) + '</b> · 待消费 hint <b>' + num(p.hints, 0) +
        '</b> · 收件箱待办 <b>' + num(p.open, 0) + '</b> · 归并门槛 <b>' + num(p.minFreq, 3) + '</b> 条',
      '最近归因：' + lastLine,
      '灰名单自律位：agent <b>' + agent + '</b> 项 / 宿主 <b>' + host + '</b> 项'
    ].join('<br>');

    var at = $('uiaddInboxAt');
    if (at) at.textContent = '刷新于 ' + new Date().toLocaleTimeString('zh-CN');
  }

  function renderAccDetail(d) {
    var card = $(ACC_ID);
    if (!card) return;
    // v0.5.3：后端第 12 处补丁把 accDetail 补进 mindState.lastResult。
    // 在补丁未生效的旧后端上，这里读到空 → 卡片隐藏，不报错、不伪造数据。
    var lr = obj(d.lastResult);
    var detail = text(lr.accDetail || '');
    if (!detail) { card.style.display = 'none'; return; }
    card.style.display = '';
    var el = $('uiaddAcc');
    // textContent 而非 innerHTML：后端哪怕返回尖括号也不会被解析
    if (el) el.textContent = '截断详情：' + detail;
  }

  /* 每个增补块独立 safe()：畸形字段只让那一块降级，其余照常渲染 */
  function safe(name, fn) {
    try { return fn(); } catch (e) {
      console.error('[ui-addons] ' + name + ' 失败（其余增补不受影响）:', e && e.message);
      return null;
    }
  }

  function renderMindAddons(d) {
    // /mind 503 或 {ok:false} 时不渲染全 0 账本，避免把故障显示成「一切正常」
    if (!d || d.ok === false) return;
    safe('容器', ensureBlocks);
    safe('提案账本', function () { renderInboxLedger(d); });
    safe('自律提案', function () { renderRequests(d.skillRequests, num(obj(d.proposals).minFreq, 3)); });
    safe('截断详情', function () { renderAccDetail(d); });
    safe('校准保险', guardCalApply);
  }

  /* 读取 /calibration 失败时，原页面仍允许点「应用推荐值」——
     宿主会在看不见推荐值的情况下盲改 θ_val。这里补一道保险。
     loadCalibration 成功时会自己设 disabled=(recommended==null)，
     所以本函数只在失败时禁用并打标记，成功时只清标记、绝不碰 disabled。 */
  function guardCalApply() {
    var s = $('calStats'), b = $('calApply');
    if (!s || !b) return;
    var failed = /读取失败|Failed to fetch|加载中/.test(String(s.textContent || ''));
    if (failed) {
      b.disabled = true;
      b.title = '校准数据未就绪，先点「重新分析」';
      b.dataset.uiaddLocked = '1';
    } else if (b.dataset.uiaddLocked === '1') {
      delete b.dataset.uiaddLocked;
      b.title = '';
    }
  }

  /* ────────────────────────────────────────────────────────────
   * 2) 人格页：冻结根 / 派生词 / 实例暗记（B 的宿主可见性）
   * ──────────────────────────────────────────────────────────── */
  function renderPersonaAddons(d) {
    if (!d || !d.exists || !d.profile) return;
    var meta = $('psMeta');
    if (!meta || !meta.insertAdjacentHTML) return;
    var o = obj(d.profile.origin);
    var base = num(o.basePoolSize, arr(o.basePool).length);
    var derived = num(o.derivedCount, 0);
    var pool = num(o.poolSize, arr(o.pool).length);
    var slots = arr(d.profile.traits).length;
    var nonce = text(o.nonce || '—');
    var short = nonce.length > 10 ? nonce.slice(0, 10) + '…' : nonce;

    var html = '<div class="uiadd-kv" id="uiaddOrigin">' +
      '冻结根 <b>' + base + '</b> 项 · 已登记派生 <b>' + derived + '</b> 项 · 发牌池 <b>' + pool +
        '</b> 项 · 特质槽 <b>' + slots + '/9</b><br>' +
      '实例暗记 <b>' + esc(short) + '</b>（seed = 出生日期 + 暗记；四元组 + 账本才能重建同一个她）' +
    '</div>';
    var el = $('uiaddOrigin');
    if (el) { el.outerHTML = html; return; }
    meta.insertAdjacentHTML('afterend', html);
  }

  /* ────────────────────────────────────────────────────────────
   * 3) 测试页：接上 v0.5.1 的 85 项离线回归
   * ──────────────────────────────────────────────────────────── */
  function addVerifyTest() {
    var list = $('testList');
    if (!list) return;
    var existing = list.querySelector && list.querySelector('[data-test="verify-offline"]');
    if (existing) {
      // 升级 renderTestList() 重绘出的通用条目：补回徽标与完整描述（幂等）
      var row = existing.parentNode;
      if (row && row.querySelector && !row.querySelector('.opt-badge')) {
        var nm = row.querySelector('.nm');
        if (nm) nm.textContent = '离线回归（85 项 · 含边界闭合 / 归因回程 / 长周期）';
        if (row.insertAdjacentHTML) {
          row.insertAdjacentHTML('afterbegin', '<span class="opt-badge">v0.5.1</span>');
        }
      }
      return;
    }
    var html = '<div class="opt-item"><span class="opt-badge">v0.5.1</span>' +
      '<span class="nm">离线回归（85 项 · 含边界闭合 / 归因回程 / 长周期）</span>' +
      '<button class="plain" data-test="verify-offline">运行</button></div>';
    if (list.insertAdjacentHTML) list.insertAdjacentHTML('beforeend', html);
    else list.innerHTML += html;
    try {
      if (typeof TESTS !== 'undefined' && Array.isArray(TESTS) &&
          !TESTS.some(function (t) { return t.id === 'verify-offline'; })) {
        TESTS.push({ id: 'verify-offline', name: '离线回归（85 项）' });
      }
    } catch (e) { /* 本机若改了作用域，忽略 */ }
  }

  // v0.5.5 修订：renderTestList() 会用 innerHTML 整段重建 #testList，
  // 冲掉上面注入的徽标按钮。包装它——每次重绘后再补一次徽标（幂等）。
  function decorateTestList() {
    return wrap('renderTestList', function () { safe('测试页重绘补徽标', addVerifyTest); });
  }

  /* ────────────────────────────────────────────────────────────
   * 4) 设置 / 模型页：三端口说明 + 配置同源警告
   * ──────────────────────────────────────────────────────────── */
  function addModelNotes() {
    var settings = sectionById('settings');
    if (settings && !$('uiaddSettingsNote') && typeof settings.insertAdjacentHTML === 'function') {
      settings.insertAdjacentHTML('beforeend',
        '<div class="uiadd-card uiadd-warn" id="uiaddSettingsNote">' +
          '<strong style="font-size:13px">关于模型配置</strong>' +
          '<div class="hint" style="margin-top:4px;line-height:1.6">' +
            '本页的「模型 基础地址（Base URL）/ 模型名」与「模型」页指向同一份 <code>config.chat</code>，' +
            '在两处分别保存会互相覆盖。模型相关配置建议统一在「模型」页改；本页只管安装路径、窗口与开机项。' +
          '</div></div>');
    }
    // v0.5.3：必须用 section#model。getElementById('model') 命中 <input id="model">，
    // 往 void element 里插内容无效，说明块会出现在错误位置甚至完全看不见。
    var model = sectionById('model');
    if (model && !$('uiaddModelNote') && typeof model.insertAdjacentHTML === 'function') {
      model.insertAdjacentHTML('beforeend',
        '<div class="uiadd-card" id="uiaddModelNote">' +
          '<strong style="font-size:13px">三个端口分别是干什么的</strong>' +
          '<div class="hint" style="margin-top:4px;line-height:1.7">' +
            '<b>8090 / 11434</b>：本地模型服务（llama.cpp），桌宠真正调用的模型端点。<br>' +
            '<b>7340</b>：桌宠自己的本地 HTTP 接口（HTTP API），面板所有取数走它，不消耗模型令牌（token）。<br>' +
            '双模型分工（复杂任务走 API、简单任务走本地）仍在规划中，尚未落地；' +
            '届时本页会扩成两份配置 + 一张路由表。' +
          '</div></div>');
    }
  }

  /* ────────────────────────────────────────────────────────────
   * 4.5) v0.5.4 界面整理：合并、剪枝、可复制
   *      全部是 DOM 层操作，不改任何生产文件；每一步独立 safe()。
   * ──────────────────────────────────────────────────────────── */
  function mergedModelNote() {
    var ss = sectionById('settings');
    if (!ss || $('uiaddMergedModel') || typeof ss.insertAdjacentHTML !== 'function') return;
    ss.insertAdjacentHTML('afterbegin',
      '<div class="uiadd-card" id="uiaddMergedModel">' +
        '<strong style="font-size:13px">模型配置已合并到「模型」页</strong>' +
        '<div class="uiadd-labnote" style="margin-top:4px">' +
          '本页原有的 基础地址（Base URL）/ 接口密钥（API Key）/ 模型名 已移除。它们与「模型」页写的是同一份 ' +
          '<code>config.chat</code>，两处分别保存会互相覆盖；现在只有「模型」页能改。' +
          '<br>当前生效：<span id="uiaddMergedVal">读取中…</span>　' +
          '<button class="plain" data-uiadd-tab="model">前往「模型」页</button>' +
        '</div>' +
      '</div>');
    try {
      if (window.petApi && window.petApi.getConfig) {
        window.petApi.getConfig().then(function (c) {
          var chat = (c && c.config && c.config.chat) || {};
          var el = $('uiaddMergedVal');
          if (el) el.textContent = text(chat.model || '未设置') + ' · ' + text(chat.baseURL || '未设置');
        }).catch(function () {});
      }
    } catch (e) { /* 非 Electron 环境忽略 */ }
  }

  function fixCopy() {
    var ss = sectionById('settings');
    if (!ss || typeof ss.querySelectorAll !== 'function') return;
    // 复用 v0.5.3 已有的全局 click 委托（[data-uiadd-copy] → 写剪贴板），
    // 不新增按钮、不新增监听器：点一下说明文字即可复制整段。
    var spans = Array.prototype.slice.call(ss.querySelectorAll('label.field > span'));
    spans.forEach(function (s) {
      if (!s || !s.setAttribute || s.getAttribute('data-uiadd-copy')) return;
      // v0.5.5 修订：checkbox 行不复制，但挂 noToggle 标记——
      // 委托里对它 preventDefault，挡住 label 把点击转发给开关（否则点说明会误切开关）
      var p = s.parentNode;
      if (p && typeof p.querySelector === 'function' && p.querySelector('input[type=checkbox]')) {
        s.setAttribute('data-uiadd-noToggle', '1');
        return;
      }
      var t = String(s.textContent || '').trim();
      if (!t) return;
      s.setAttribute('data-uiadd-copy', t);
      s.setAttribute('title', '点击复制这段说明');
    });
  }

  function moveModelLab() {
    var ms = sectionById('model'), ts = sectionById('test');
    if (!ms || !ts || typeof ms.querySelectorAll !== 'function' || !ts.appendChild) return;
    var cards = Array.prototype.slice.call(ms.querySelectorAll('.opt-card'));
    // v0.5.5：预设卡的说明文字里也含「方式一」，扫整卡 textContent 会把它一起搬走
    // （WorkBuddy 实测搬了 4 张）。只认 <h3> 标题、且必须精确相等。
    var LAB_TITLES = ['方式一 · API 密钥调用', '方式二 · 本地模型搜索器', '模型输出'];
    var lab = cards.filter(function (c) {
      if (!c || typeof c.querySelector !== 'function') return false;
      var h = c.querySelector('h3');
      var title = h ? String(h.textContent || '').trim() : '';
      return title && LAB_TITLES.indexOf(title) >= 0;
    });
    if (!lab.length) return;                       // 本机已自行搬过就跳过
    lab.forEach(function (c) { ts.appendChild(c); });  // 移动节点，监听器跟着走
    if (!$('uiaddTestModelHead') && typeof ts.insertAdjacentHTML === 'function') {
      ts.insertAdjacentHTML('afterbegin',
        '<div class="uiadd-card" id="uiaddTestModelHead">' +
          '<strong style="font-size:13px">模型测试（从「模型」页并入）</strong>' +
          '<div class="uiadd-labnote" style="margin-top:4px">' +
            '调用 / 扫描 / 探测 / 输出 都是一次性测试，不写桌宠运行配置。' +
            '「模型」页现在只管预设与默认配置；所有测试统一放这一页。' +
          '</div></div>');
    }
    if (!$('uiaddModelLabNote') && typeof ms.insertAdjacentHTML === 'function') {
      ms.insertAdjacentHTML('beforeend',
        '<div class="uiadd-card uiadd-warn" id="uiaddModelLabNote">' +
          '<div class="uiadd-labnote">模型调用 / 本地搜索器 / 输出已并入「测试」页，' +
          '本页只保留预设与默认配置。<button class="plain" data-uiadd-tab="test">前往「测试」页</button></div>' +
        '</div>');
    }
  }

  function optimizeUI() {
    safe('合并说明', mergedModelNote);
    safe('说明可复制', fixCopy);
    safe('模型测试台并入测试页', moveModelLab);
  }

  /* ────────────────────────────────────────────────────────────
   * 5) 装配：包装优先，失败降级为独立取数
   * ──────────────────────────────────────────────────────────── */
  function wrap(name, after) {
    if (typeof window[name] !== 'function') return false;
    var orig = window[name];
    if (orig.__uiaddWrapped) return true;
    var wrapped = function () {
      // 先存参数：内层匿名函数有自己的 arguments，直接写 after(arguments[0])
      // 会把 undefined 传进去，异常再被 safe 吞掉 → 整块增补静默消失。
      var d0 = arguments[0];
      var r = orig.apply(this, arguments);
      safe(name + ' 增补', function () { after(d0); });
      return r;
    };
    wrapped.__uiaddWrapped = true;
    window[name] = wrapped;
    return true;
  }

  var PORT = 7340;
  var reqSeq = 0, appliedSeq = 0;
  function refreshMindAddons() {
    // v0.5.3：降级路径是 8 秒轮询 + 切 tab 即时刷新，两个请求可能乱序返回。
    // 慢的旧响应晚到会把新数据覆盖掉，账本周期性闪回 —— 按发起序号丢弃陈旧响应。
    var my = ++reqSeq;
    fetch('http://127.0.0.1:' + PORT + '/mind').then(function (r) {
      if (r && r.ok === false) return null;
      return r.json();
    }).then(function (d) {
      if (my < appliedSeq) return;
      if (d) { appliedSeq = my; renderMindAddons(d); }
    }).catch(function () { /* 服务未起时静默，不打扰宿主 */ });
  }

  function boot() {
    // v0.5.3：重复加载（热重载 / 多次注入 script）不再累积监听器与定时器
    if (window.__uiaddBooted) return;
    window.__uiaddBooted = true;

    safe('样式', injectStyle);
    safe('内心两块', ensureBlocks);
    safe('测试页', addVerifyTest);
    safe('端口说明', addModelNotes);
    safe('界面整理', optimizeUI);
    // 包装 renderTestList：其后任何整段重绘都会再补一次徽标（幂等、不新增监听器）
    safe('测试页重绘挂钩', decorateTestList);

    var okMind = wrap('renderMind', renderMindAddons);
    var okPersona = wrap('renderPersona', renderPersonaAddons);

    try {
      if (window.petApi && window.petApi.getConfig) {
        window.petApi.getConfig().then(function (c) {
          if (c && c.config && c.config.http && c.config.http.port) PORT = Number(c.config.http.port) || 7340;
          refreshMindAddons();
          if (!okPersona) {
            fetch('http://127.0.0.1:' + PORT + '/persona').then(function (r) { return r.json(); })
              .then(function (d) { safe('人格页降级', function () { renderPersonaAddons(d); }); })
              .catch(function () {});
          }
        }).catch(function () {});
      } else {
        refreshMindAddons();
      }
    } catch (e) { /* 非 Electron 环境（静态自检）下忽略 */ }

    if (!okMind) {
      if (window.__uiaddTimer) { try { clearInterval(window.__uiaddTimer); } catch (e) {} }
      window.__uiaddTimer = setInterval(refreshMindAddons, 8000);
    }

    // 一个全局委托：切到内心页时立即刷新 + 复制 want
    document.addEventListener('click', function (e) {
      var t = e.target;
      var tab = t && t.closest && t.closest('[data-tab]');
      if (tab && tab.getAttribute('data-tab') === 'mind') { refreshMindAddons(); return; }

      var go = t && t.closest && t.closest('[data-uiadd-tab]');
      if (go) {
        var targetTab = document.querySelector && document.querySelector('[data-tab="' + go.getAttribute('data-uiadd-tab') + '"]');
        if (targetTab && targetTab.click) targetTab.click();
        return;
      }

      // v0.5.5 修订：checkbox 说明行只挡 label 默认切换，不写剪贴板
      var nt = t && t.closest && t.closest('[data-uiadd-noToggle]');
      if (nt) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        return;
      }
      var b = t && t.closest && t.closest('[data-uiadd-copy]');
      if (!b) return;
      // v0.5.5：说明文字常在 <label> 内，不挡默认行为会连带切换 checkbox
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      var want = b.getAttribute('data-uiadd-copy') || '';
      var done = function (ok) {
        var old = b.textContent;
        b.textContent = ok ? '已复制' : '请手动选中';
        setTimeout(function () { b.textContent = old; }, 1400);
      };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(want).then(function () { done(true); }, function () { done(false); });
        } else {
          var ta = document.createElement('textarea');
          ta.value = want; ta.style.position = 'fixed'; ta.style.opacity = '0';
          (document.body || document.documentElement).appendChild(ta);
          ta.select();
          var ok = document.execCommand && document.execCommand('copy');
          if (ta.parentNode) ta.parentNode.removeChild(ta);
          done(Boolean(ok));
        }
      } catch (err) { done(false); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
