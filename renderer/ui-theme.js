/* ui-theme.js — 桌宠面板 UI 重构（注入式，零改 panel.js / panel.html 结构）
 * 框架：左侧文字导航栏 + 总览首页 + 卡片化；配色：白底黑线（沿用原面板风格）。
 * 安全边界：保留所有 id、<header>/<main>/<section id> 标签、脚本加载顺序不变。
 * 幂等：可一键卸载（window.uiThemeUninstall()）。
 */
(function () {
  'use strict';
  if (window.__uiThemeReady) return;
  window.__uiThemeReady = true;
  var $ = function (id) { return document.getElementById(id); };
  var STYLE = 'ui-theme-style';

  var CSS = [
    /* ── 白底黑线配色（沿用原面板） ── */
    ':root{--bg:#f7f9fc;--bg2:#fff;--card:#fff;--card2:#f4f7fb;--line:#dde3ec;',
    '--txt:#223;--txt2:#667;--accent:#3b7ddd;--accent2:#2f6fd0;--danger:#c0392b;--ok:#2a8a55;--pet-name:"小鱼"}',
    'html,body{height:100%;margin:0}',
    'body{display:flex!important;flex-direction:row!important;overflow:hidden;background:var(--bg);color:var(--txt);',
    'font:13px/1.5 "Microsoft YaHei",sans-serif}',

    /* ── 左侧文字导航（原 header 复用，纯文字，无图标） ── */
    'header{position:relative;flex:none;width:150px;min-width:150px;max-width:150px;',
    'display:flex;flex-direction:column;flex-wrap:nowrap!important;align-items:stretch;gap:2px;padding:12px 8px;',
    'background:#fff;border-right:1px solid var(--line);box-sizing:border-box;overflow-x:hidden!important;overflow-y:auto!important}',
    'header:before{content:var(--pet-name) " 面板";font-size:14px;font-weight:700;color:#223;',
    'padding:2px 8px 10px;border-bottom:1px solid var(--line);margin-bottom:4px;white-space:nowrap}',
    'header button{display:block;width:100%;text-align:left;padding:8px 10px;margin:0;flex:0 0 auto!important;',
    'border:1px solid transparent;border-radius:6px;background:transparent;color:#445;',
    'font-size:13px;cursor:pointer;transition:.15s}',
    'header button:hover{background:#eef3fb;color:#223}',
    'header button.active{background:#e8f0ff;color:var(--accent);border-color:#c9dcf8;font-weight:600}',
    'header button[data-tab]:before{content:none!important;margin:0}',
    'header #close{margin:12px 0 0;color:var(--danger);text-align:left;border:0!important;background:transparent!important;font-size:13px;font-weight:600;padding:8px 10px}',
    'header::-webkit-scrollbar{width:6px}header::-webkit-scrollbar-thumb{background:#c8d3e4;border-radius:3px}',
    'header #appVersion{order:-2;display:block;font-size:10px;color:#889;margin:0 6px 6px;white-space:normal!important;word-break:break-all;overflow-wrap:anywhere;max-width:100%;box-sizing:border-box;border-bottom:1px solid var(--line);padding-bottom:6px}',
    'header:before{order:-1}',

    /* ── 主内容区 ── */
    'main{flex:1 1 auto!important;min-width:0;width:auto;height:100vh;padding:16px 18px;',
    'overflow-x:hidden!important;overflow-y:auto!important;background:var(--bg);box-sizing:border-box}',
    'section{animation:fade .18s ease}',
    '@keyframes fade{from{opacity:0}to{opacity:1}}',
    'section>h3,section>h2{color:#223;font-size:16px;margin:0 0 12px;',
    'border-bottom:1px solid var(--line);padding-bottom:8px}',

    /* ── 卡片（白底黑线，沿用原 opt-card 风格） ── */
    '.opt-card,.uiadd-card,.mind-card,.sch-now{background:#fff!important;',
    'border:1px solid var(--line)!important;border-radius:8px;padding:12px 14px;margin:10px 0}',
    '.opt-card h3,.mind-card h3{margin:0 0 9px;font-size:13px;color:#334}',
    '.opt-out{background:#fafbfd!important;border:1px solid var(--line)!important;',
    'border-radius:6px;color:var(--txt)!important}',
    '.hint,.opt-field>span,label.field span{color:var(--txt2)!important}',

    /* ── 控件保持原样（白底黑线） ── */
    'input,textarea,select{background:#fff!important;color:var(--txt)!important;',
    'border:1px solid #ccd5e2!important;border-radius:6px}',
    'input:focus,textarea:focus,select:focus{border-color:var(--accent)!important;outline:none}',
    'button.primary{background:#3b7ddd!important;color:#fff!important;border:0!important;border-radius:6px}',
    'button.plain{background:#fff!important;color:var(--txt)!important;',
    'border:1px solid #ccd5e2!important;border-radius:6px}',
    '#messages{background:#fff!important;border-color:var(--line)!important}',
    '.msg{background:#eef3fb!important;color:var(--txt)}',
    '.msg.me{background:#dcecff!important}',

    /* ── 总览首页（白底黑线，纯文字） ── */
    '#home .hero{background:#fff;border:1px solid var(--line);border-radius:8px;',
    'padding:16px;margin-bottom:12px}',
    '#home .hero h2{margin:0 0 4px;color:#223;font-size:18px}',
    '#home .hero p{margin:0;color:var(--txt2)}',
    '#home .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}',
    '#home .tile{background:#fff;border:1px solid var(--line);border-radius:8px;',
    'padding:12px 14px;cursor:pointer;transition:.15s}',
    '#home .tile:hover{border-color:var(--accent);background:#f5f9ff}',
    '#home .tile .t{font-weight:600;margin-bottom:2px;color:#223}',
    '#home .tile .d{font-size:11px;color:var(--txt2)}',
    '#home .stat{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}',
    '#home .stat div{background:#fff;border:1px solid var(--line);border-radius:6px;',
    'padding:8px 12px;min-width:92px}',
    '#home .stat b{display:block;color:var(--accent);font-size:16px}',
    '#home .stat span{font-size:11px;color:var(--txt2)}'
  ].join('\n');

  function applyCSS() {
    var old = $(STYLE); if (old) old.remove();
    var s = document.createElement('style'); s.id = STYLE; s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* 新增总览首页（纯文字，无图标） */
  function addHome() {
    var header = document.querySelector('header'), main = document.querySelector('main');
    if (!header || !main) return;
    if (!$('home')) {
      var btn = document.createElement('button');
      btn.setAttribute('data-tab', 'home'); btn.textContent = '总览';
      var firstTab = header.querySelector('button[data-tab]');
      header.insertBefore(btn, firstTab || header.firstChild);
      // panel.js 的 tab click 监听在 init() 时绑定，晚插入的 home 按钮不会自动获得监听
      btn.addEventListener('click', function () {
        try { if (typeof window.showTab === 'function') window.showTab('home'); } catch (_) {}
      });
      var sec = document.createElement('section'); sec.id = 'home';
      sec.innerHTML =
        '<div class="hero"><h2><span class="pet-name">小鱼</span> · 控制台</h2><p>四性一体：唯一性 · 思维性 · 记忆性 · 行动性</p></div>' +
        '<div class="grid">' +
        tile('chat', '对话', '跟<span class="pet-name">小鱼</span>说话') + tile('mind', '内心', '心情 / 显著性 / 决策') +
        tile('memory', '记忆', '分层记忆库') + tile('persona', '人格', '特质与发牌池') +
        tile('schedule', '班排表', '作息与课程') + tile('bili', 'B站', '看懂 / 评分 / 落库') +
        tile('model', '模型', '本地 4B / API') + tile('settings', '设置', '路径与端口') +
        '</div>' +
        '<div class="stat" id="homeStat"><div><b>—</b><span>加载中</span></div></div>';
      main.insertBefore(sec, main.firstChild);
      sec.querySelectorAll('.tile').forEach(function (t) {
        t.addEventListener('click', function () {
          var b = header.querySelector('button[data-tab="' + t.dataset.go + '"]');
          if (b) b.click();
        });
      });
    }
  }
  function tile(go, title, desc) {
    return '<div class="tile" data-go="' + go + '">' +
      '<div class="t">' + title + '</div><div class="d">' + desc + '</div></div>';
  }

  function apiBase() {
    var c = window.__panelCfg; // panel.js 在 init / 保存后同步暴露
    var p = c && c.http && c.http.port;
    return p ? 'http://127.0.0.1:' + p : null; // 端口统一读 cfg.http.port，不再写死 7340
  }
  function refreshHome(mindData) {
    var home = $('home');
    if (!home || !home.classList.contains('active')) return; // #home 不活跃时跳过
    var box = $('homeStat'); if (!box) return;
    var base = apiBase(); if (!base) return;
    Promise.all([
      fetch(base + '/health', { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return null; }),
      mindData ? Promise.resolve(mindData) : fetch(base + '/mind', { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return null; }),
    ]).then(function (rs) {
      var h = rs[0], m = rs[1];
      var mental = (m && (m.mental || m.mind)) || {};
      var esc = window.__esc || function (s) { return String(s == null ? '' : s); };
      box.innerHTML =
        '<div><b>' + (h && h.ok ? '在线' : '离线') + '</b><span>服务状态</span></div>' +
        '<div><b>' + esc(mental.label || '—') + '</b><span>当前心情</span></div>' +
        '<div><b>' + (mental.valence != null ? Number(mental.valence).toFixed(2) : '—') + '</b><span>效价 V</span></div>' +
        '<div><b>' + (mental.arousal != null ? Number(mental.arousal).toFixed(2) : '—') + '</b><span>唤醒 A</span></div>';
    });
  }
  // V1.0：由 panel.js 唯一的 5s tick 驱动，本模块不再自建轮询定时器
  window.__uiThemeTick = function (mindData) { try { refreshHome(mindData); } catch (_) {} };

  window.uiThemeUninstall = function () {
    var old = $(STYLE); if (old) old.remove();
    var btn = document.querySelector('header button[data-tab="home"]'); if (btn) btn.remove();
    var sec = $('home'); if (sec) sec.remove();
    window.__uiThemeTick = null;
    window.__uiThemeReady = false;
  };

  function applyPetName(name) {
    name = String(name || '小鱼');
    document.documentElement.style.setProperty('--pet-name', '"' + name + '"');
    document.querySelectorAll('.pet-name').forEach(function (e) { e.textContent = name; });
  }
  function boot() {
    applyCSS(); addHome(); refreshHome();
    // 动态读宠物名：用户改名后自动生效，不硬编码
    try {
      if (window.petApi && petApi.getConfig) petApi.getConfig().then(function (c) {
        var nm = c && c.config && c.config.pets && c.config.pets[0] && c.config.pets[0].name;
        if (nm) applyPetName(nm);
      }).catch(function () {});
    } catch (_) {}
    var hadKind = !!new URLSearchParams(location.search).get('kind');
    if (!hadKind) { try { history.replaceState(null, '', location.pathname + '?kind=home'); } catch (_) {} }
    (function ensure() {
      setTimeout(function () {
        if (hadKind) return; // URL 带 ?kind= 时尊重 panel.js 已选的 tab，不强制回首页
        try { if (typeof window.showTab === 'function') window.showTab('home'); } catch (_) {}
        var sec = document.getElementById('home');
        if (sec && !sec.classList.contains('active')) {
          document.querySelectorAll('main section').forEach(function (x) { x.classList.remove('active'); });
          sec.classList.add('active');
          var hb = document.querySelector('header button[data-tab="home"]');
          if (hb) { document.querySelectorAll('header button').forEach(function (b) { b.classList.remove('active'); }); hb.classList.add('active'); }
        }
      }, 100);
    })();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
