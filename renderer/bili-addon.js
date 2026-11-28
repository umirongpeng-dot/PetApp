/* BILI-PET-INJECT addon —— B站控制台渲染逻辑（登录/取数/评分/落库），不改 panel.js。 */
(function () {
  'use strict';
  if (window.__biliAddonReady) return;
  window.__biliAddonReady = true;
  var $ = function (id) { return document.getElementById(id); };
  var pollTimer = null, curLoginId = null;
  function esc(s) {
    if (typeof window.__esc === 'function') return window.__esc(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function boot() {
    if (!window.petApi) return;

    // ── ① 登录 ──
    var loginBtn = $('biliLoginBtn'), cancelBtn = $('biliLoginCancel');
    var status = $('biliLoginStatus'), qrBox = $('biliQrBox'), qrImg = $('biliQrImg'), qrHint = $('biliQrHint');
    function setStatus(t) { if (status) status.textContent = '状态：' + t; }
    function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
    if (loginBtn) loginBtn.addEventListener('click', async function () {
      stopPoll(); setStatus('生成二维码…');
      try {
        var r = await petApi.biliLoginStart();
        if (!r || !r.ok) throw new Error((r && r.error) || '生成失败');
        var st = r.state; curLoginId = st.id;
        var textUrl = '';
        if (st.image && qrImg) {
          var img = String(st.image);
          // 协议白名单：仅 https 或 png dataURL，杜绝 javascript:/file: 等注入
          if (/^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/.test(img) || /^https:\/\/\S+$/i.test(img)) {
            qrImg.src = img; qrBox.style.display = 'block';
          } else {
            qrBox.style.display = 'none'; textUrl = img;
          }
        }
        setStatus('待扫码（' + st.id.slice(0, 8) + '）');
        qrHint.textContent = textUrl
          ? ('二维码库不可用，请用此链接登录：' + textUrl)
          : '用 B 站 App 扫码，扫完点确认；3 分钟内有效。';
        pollTimer = setInterval(async function () {
          try {
            var p = await petApi.biliLoginPoll(curLoginId);
            if (!p || !p.ok) { setStatus((p && p.error) || '轮询失败'); stopPoll(); return; }
            var s = p.state;
            if (s.status === 'scanned') { setStatus('已扫码，等你在 App 上确认'); qrHint.textContent = '已扫到，请在手机上点「确认登录」'; }
            else if (s.status === 'success') {
              stopPoll(); qrBox.style.display = 'none';
              setStatus('登录成功：' + (s.account || '已授权')); qrHint.textContent = '';
            } else if (s.status === 'expired' || s.status === 'error' || s.status === 'cancelled') {
              stopPoll(); qrBox.style.display = 'none'; setStatus(s.status + (s.error ? '：' + s.error : '，请重试'));
            }
          } catch (e) { stopPoll(); setStatus('轮询异常：' + e.message); }
        }, 2200);
      } catch (e) { setStatus('失败：' + e.message); }
    });
    if (cancelBtn) cancelBtn.addEventListener('click', async function () {
      stopPoll();
      try { if (curLoginId) await petApi.biliLoginCancel(curLoginId); } catch (_) {}
      qrBox.style.display = 'none'; setStatus('已取消');
    });
    setStatus('未登录也可评分；登录后可捞候选');
    // 查当前登录账号
    (function checkAccount(){
      var ac = $('biliAccount'); if (!ac || !petApi.biliLoginStatus) return;
      petApi.biliLoginStatus().then(function(r){
        if (r && r.ok && r.logged) { ac.textContent = '当前登录：' + r.account; setStatus('已登录'); }
        else ac.textContent = '当前未登录（点「弹二维码登录」）';
      }).catch(function(){});
    })();

    // ── ② 捞候选 ──
    var feedBtn = $('biliFeedBtn'), feedOut = $('biliFeedOut'), feedList = $('biliFeedList');
    if (feedBtn) feedBtn.addEventListener('click', async function () {
      feedOut.textContent = '捞取中…';
      try {
        var r = await petApi.biliFeed({ n: 6 });
        if (!r || !r.ok) throw new Error((r && r.error) || '失败');
        feedOut.textContent = '候选 ' + r.candidates.length + ' 条';
        feedList.innerHTML = r.candidates.length
          ? r.candidates.map(function (c, i) {
              return '<div style="padding:3px 0;cursor:pointer" data-bv="' + esc(c.bvid) + '">' +
                (i + 1) + '. <b>' + esc(c.bvid) + '</b> ' + esc(c.title || '') + ' @' + esc(c.up || '') + '</div>';
            }).join('') : '（没有候选，检查登录态）';
        Array.prototype.forEach.call(feedList.querySelectorAll('[data-bv]'), function (el) {
          el.addEventListener('click', function () {
            $('biliBvInput').value = el.getAttribute('data-bv');
            $('biliFetchBtn').click();
          });
        });
      } catch (e) { feedOut.textContent = '失败：' + e.message; feedList.textContent = e.message; }
    });

    // ── ② 看懂并评分 ──
    var fetchBtn = $('biliFetchBtn'), fetchOut = $('biliFetchOut');
    if (fetchBtn) fetchBtn.addEventListener('click', async function () {
      var bv = ($('biliBvInput').value || '').trim();
      fetchOut.textContent = '取数+评分中…';
      try {
        var r = await petApi.biliFetch({ bvid: bv });
        if (!r || !r.ok) throw new Error((r && r.error) || '失败');
        $('biliInput').value = JSON.stringify(r.material, null, 2);
        var sc = r.score;
        $('biliResult').textContent = 'BV：' + r.bvid + '\n总分 ' + sc.total + '/20（原始 ' + sc.rawTotal + '，含性格情绪偏向）\n' +
          '五项：' + JSON.stringify(sc.parts, null, 2) + '\n依据：' + ((sc.taste && sc.taste.note) || '—') +
          '\n素材不足：' + (sc.insufficient ? '是' : '否') + '\n\n── 原项目报告（前 2000 字）──\n' + (r.raw || '').slice(0, 2000);
        fetchOut.textContent = '完成 ' + sc.total + '/20';
      } catch (e) { fetchOut.textContent = '失败：' + e.message; }
    });

    // ── ③ 离线评分 ──
    var btn = $('biliScore');
    if (btn) btn.addEventListener('click', async function () {
      var out = $('biliOut'), res = $('biliResult');
      out.textContent = '复算中…';
      try {
        var material = JSON.parse($('biliInput').value || '{}');
        var r = await petApi.biliScore(material);
        if (!r || !r.ok) throw new Error((r && r.error) || '评分失败');
        out.textContent = '已复算';
        res.textContent = '总分 ' + r.total + '/' + r.max + '（阈值 ' + r.threshold + '）\n' +
          '五项：' + JSON.stringify(r.parts, null, 2) + '\n性格情绪：' + ((r.taste && r.taste.note) || '—') +
          '\n原始分：' + (r.rawTotal != null ? r.rawTotal : '—') + '\n素材不足：' + (r.insufficient ? '是' : '否');
      } catch (e) { out.textContent = '失败：' + e.message; res.textContent = ''; }
    });

    var mb = $('biliModel');
    if (mb) mb.addEventListener('click', async function () {
      var out = $('biliModelOut'); out.textContent = '本地模型评分中…';
      try {
        var material = JSON.parse($('biliInput').value || '{}');
        var r = await petApi.biliModelScore(material);
        if (!r || !r.ok) throw new Error((r && r.error) || '模型评分失败');
        out.textContent = (r.source === 'model' ? '本地模型 ' : '降级启发式 ') + r.total + '/20';
        $('biliResult').textContent = '来源: ' + r.source + '\n总分: ' + r.total + '/20\n五项: ' + JSON.stringify(r.parts, null, 2) + '\n理由: ' + (r.reason || '—');
      } catch (e) { out.textContent = '失败:' + e.message; }
    });

    var ing = $('biliIngest');
    if (ing) ing.addEventListener('click', async function () {
      var out = $('biliIngestOut'); out.textContent = '写入中…';
      try {
        var material = JSON.parse($('biliInput').value || '{}');
        var r = await petApi.biliIngest(material);
        out.textContent = r && r.ok ? ('已写入 事件#' + (r.eventId || '?') + ' 日记:' + (r.journal ? '是' : '否') + ' 分' + r.total) : ('失败:' + ((r && r.error) || (r && r.detail) || '?'));
      } catch (e) { out.textContent = '失败:' + e.message; }
    });

    var snap = $('biliSnap');
    if (snap) snap.addEventListener('click', async function () {
      var res = $('biliResult');
      try {
        var r = await petApi.biliSnapshot();
        res.textContent = r && r.ok ? JSON.stringify(r.state, null, 2) : ('快照读取失败：' + ((r && r.error) || ''));
      } catch (e) { res.textContent = '快照失败：' + e.message; }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
