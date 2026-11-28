# 接线增量片段 · 裁决 v2 修订版（main.js / preload.js / panel.html / bili-addon.js）

> **载体**：仍只是代码稿片段，未落盘、未部署。按裁决 v2 交付 diff，不假装已改现有文件。
> **纪律**：现有 `bili:score / modelScore / ingest / feed / fetch / snapshot` 一行不改，它们是全部降级路径的回退面。
> **O8**：断言口径统一见第 5 节；`config.biliActions.secretInjected=false` 占位**已撤销**（抗辩一裁决后，留占位等于暗示装填）。
> ** honesty**：凡标注「宿主侧粘贴」的片段，均作用于现有文件；本稿只提供 diff，不声称已执行。

---

## 1. main.js — 顶部 require 区

```js
/* BILI-L3-INJECT require —— 全部防御式，缺失不影响原行为 */
let biliL3 = null, biliSourceL3 = null, biliChooseL3 = null, biliConsolidateL3 = null, biliMemoryL3 = null;
try { biliL3 = require('./brain/biliBrowseLoop'); } catch (_) {}
try { biliSourceL3 = require('./brain/biliSource'); } catch (_) {}
try { biliChooseL3 = require('./brain/biliChoose'); } catch (_) {}
try { biliConsolidateL3 = require('./brain/biliConsolidate'); } catch (_) {}
try { biliMemoryL3 = require('./brain/biliMemory'); } catch (_) {}

/* 红 5a：登录态缓存。复用现有 bili:login:status 的官方 nav 校验语义，
 * 失败 / 未初始化一律 false 或 unknown（fail-closed），绝不用「凭据文件存在」冒充已登录。 */
let biliLoginCache = { at: 0, logged: false };
async function biliLoginProbe() {
  if (Date.now() - biliLoginCache.at < 5 * 60 * 1000 && biliLoginCache.at > 0) return biliLoginCache.logged;
  const f = path.join(os.homedir(), '.bili-ai', 'credentials.json');
  let logged = false;
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: { cookie: 'SESSDATA=' + c.sessdata + '; bili_jct=' + c.bili_jct, 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json();
    logged = !!(j && j.data && j.data.isLogin === true);
  } catch (_) { logged = false; }
  biliLoginCache = { at: Date.now(), logged };
  return logged;
}

/* P0.5：无聊累积器。宿主在心跳里更新 lastHostActivityAt，idle 随空闲时间上涨，
 * 这是「偶尔逛一下」的节律来源；常数 boredom 已被裁决 1.2 判死。 */
let biliLastHostActivityAt = Date.now();
function biliIdle() {
  return biliL3 ? biliL3.idleAccumulator({
    idleMinutes: (Date.now() - biliLastHostActivityAt) / 60000, fullAtMinutes: 90,
  }) : 0;
}

let biliLoop = null;
function getBiliLoop() {
  if (biliLoop) return biliLoop;
  if (!biliL3 || !biliSourceL3 || !biliMemoryL3) return null;
  const cfg = (config && config.biliBrowse) || {};
  biliLoop = biliL3.createLoop({
    cfg: Object.assign({
      enabled: false,            // 宿主显式 setEnabled 才进 ODD
      maxPerDay: 2,              // 灰度先小流量
      refractoryMs: 45 * 60 * 1000,
      assumeFreeSchedule: false, // 红 5a：默认 fail-closed
      driveMin: 0.2,             // v3：按真实 motivation.compute(~0.252) 校准，勿改回 0.35
      privacy: 'tombstone',
    }, cfg),
    dir: DATA_DIR,
    deps: {
      source: biliSourceL3.createSource({
        cfg: { cliDir: process.env.PET_BILI_CLI_DIR || path.join(__dirname, '..', '..') },
        deps: { parse: require('./brain/biliParse') },
      }),
      choose: biliChooseL3,
      memory,
      whale: biliWhale,
      taste: biliTaste,
      model: biliModel,
      persona: () => (persona && persona.profile) || null,
      mental: () => (typeof currentMental === 'function' ? currentMental()
        : ((typeof mstate !== 'undefined' && mstate.read) ? mstate.read() : null)),
      scheduler: schedule81 || null,          // 接真实 Schedule 实例；缺失 → ODD 记 schedule-unknown 并否决
      loggedIn: () => (biliLoginCache.at > 0 ? biliLoginCache.logged : undefined),
      boredom: biliIdle,                      // 函数型 deps：ctx() 会调用，不再 Number(fn)=NaN→0.2
      novelty: () => 0.35,
      energy: () => 0.7,
      warmth: () => 0,
      hostFocus: () => false,
    },
  });
  return biliLoop;
}
```

> `schedule81 / currentMental / mstate / persona / memory / DATA_DIR` 按 main.js 真实变量名替换（唯一现场调整处）。
> 面板打开或心跳里调一次 `biliLoginProbe()` 刷新缓存；宿主有交互时更新 `biliLastHostActivityAt = Date.now()`。

---

## 2. main.js — registerIpc() 内新增（接在现有 `bili:snapshot` 之后）

```js
/* BILI-L3-INJECT ipc —— 只管自主浏览的开关、可解释性与手动分享记账，不碰任何写动作 */
ipcMain.handle('bili:browse:start', async () => {
  const L = getBiliLoop();
  if (!L) return { ok:false, degraded:true, reason:'l3-module-missing', fallback:'manual' };
  try { await biliLoginProbe(); } catch (_) {}
  const e = L.setEnabled(true);        // 1.6：按钮真的开总开关
  const s = L.start();                 // 返回真实 odd，不再乐观 note
  return { ok:true, started:s, enabled:e.enabled, odd:s.odd, reason:s.text,
    note: s.odd.ok ? '已进入 ODD' : '未进入 ODD：' + s.text };
});
ipcMain.handle('bili:browse:stop', () => {
  const L = getBiliLoop(); return L ? { ok:true, stopped:L.stop() } : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:setEnabled', (_e, v) => {
  const L = getBiliLoop(); return L ? L.setEnabled(v) : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:takeover', (_e, reason) => {
  const L = getBiliLoop();
  return L ? L.takeover(reason || 'host') : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:resume', () => {
  const L = getBiliLoop(); return L ? L.resume() : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:status', () => {
  const L = getBiliLoop();
  return L ? L.status() : { ok:false, degraded:true, reason:'l3-module-missing', fallback:'manual' };
});
/* O7：理由上浮 —— 面板渲染 oddReasonText；每日主动汇总 ≤1 条 */
ipcMain.handle('bili:browse:reason', () => {
  const L = getBiliLoop();
  return L ? { ok:true, text:L.status().oddReasonText, odd:L.status().odd }
           : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:summary', () => {
  const L = getBiliLoop(); return L ? L.dailySummary() : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:trace', (_e, opt) => {
  try {
    const f = path.join(DATA_DIR, 'biliWhale', 'biliBrowseTrace.jsonl');
    const n = Math.max(1, Math.min(50, Number(opt && opt.n) || 20));
    const rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean).slice(-n) : [];
    return { ok:true, rows };
  } catch (err) { return { ok:false, error:err.message }; }
});
/* O3'：宿主用 tools/bili-cli.js 手动发完动态后点一下，7 天去重当场生效。
 * 本 IPC 不发送任何 B站请求，只记账；recordShare 因此不再零调用。 */
ipcMain.handle('bili:share:record', (_e, o) => {
  const L = getBiliLoop();
  if (!L || !biliWhale) return { ok:false, reason:'l3-module-missing' };
  try {
    const bv = String((o && o.bvid) || '').trim();
    if (!/^BV[0-9A-Za-z]{10}$/.test(bv)) return { ok:false, reason:'bad-bvid' };
    const scored = biliWhale.score((o && o.material) || {});
    scored.bvid = bv;
    return L.recordShare(Object.assign(scored, { bvid:bv, total:(o && o.total) || scored.total }));
  } catch (err) { return { ok:false, error:err.message }; }
});
ipcMain.handle('bili:choose', (_e, payload) => {
  if (!biliChooseL3) return { ok:false, degraded:true, reason:'choose-missing' };
  try {
    const ov = biliMemoryL3 ? biliMemoryL3.readTaste(DATA_DIR, Date.now(), {}) : { likes:[], dislikes:[] };
    const r = biliChooseL3.choose(Object.assign({}, payload, {
      persona: (persona && persona.profile) || null,
      mental: (typeof currentMental === 'function' ? currentMental() : null) || {},
      tasteOverlay: ov,
    }));
    return { ok:true, choice:r };
  } catch (err) { return { ok:false, degraded:true, error:err.message, fallback:'manual' }; }
});
ipcMain.handle('bili:consolidate:dayRoll', () => {
  if (!biliConsolidateL3) return { ok:false, degraded:true, reason:'consolidate-missing' };
  try {
    const C = biliConsolidateL3.createConsolidator({ dir:DATA_DIR, deps:{ memory, whale:biliWhale } });
    // O4'：候选文本取 title/trace，隐私档不动；只发起不写回
    return C.dayRoll({ mental:(typeof currentMental === 'function' ? currentMental() : {}) || {},
      state:memory.state, dreamCandidates:[] });
  } catch (err) { return { ok:false, degraded:true, error:err.message }; }
});
ipcMain.handle('bili:feedback', (_e, o) => {
  if (!biliConsolidateL3) return { ok:false, degraded:true, reason:'consolidate-missing' };
  try {
    const C = biliConsolidateL3.createConsolidator({ dir:DATA_DIR });
    const r = C.feedback({ like:(o && o.like) || [], dislike:(o && o.dislike) || [] });
    return Object.assign(r, { consumedBy:'biliMemory.readTaste → loop.tasteOverlay → choose.overlayTaste' });
  } catch (err) { return { ok:false, error:err.message }; }
});
```

---

## 3. O5 · `bili:modelScore` 空转修复（宿主侧粘贴的 diff）

现状：`main.js` 组装 `fetchImpl` / 调 `localModel.ensureConnected`，但 `biliModel.scoreWithModel` 只把 `baseURL` 用于白名单，实际统一走 `llmGateway.chat({layer:'offline'})`。这些参数无人消费，且注释谎称「可自动拉起」。

**删除**，不假装接线。本地模型拉起归对话页 / `local-model-manager`，B站评分只保留「网关可用则用、不可用降级启发式」：

```diff
   ipcMain.handle('bili:modelScore', async (_e, material) => {
     try {
       const base = biliWhale.normalize(material || {});
-      const lmCfg = config.localModel || {};
       let r = null;
-      // 优先用对话页已连接的本地模型（可自动拉起），失败再用云端 API 配置
-      if (lmCfg.file && fs.existsSync(lmCfg.file)) {
-        r = await biliModel.scoreWithModel(base, {
-          baseURL: lmCfg.baseURL || 'http://127.0.0.1:8080/v1', model: path.basename(lmCfg.file, '.gguf'),
-          apiKey: '', timeoutMs: 30000,
-          fetchImpl: async (url, opts) => {
-            const conn = await localModel.ensureConnected({ model: lmCfg.file, baseURL: lmCfg.baseURL || '' });
-            if (!conn.ok) throw new Error('本地模型未就绪');
-            const body = JSON.parse(opts.body);
-            body.model = conn.model;
-            return fetch(conn.baseURL.replace(/\/+$/, '') + '/chat/completions',
-              Object.assign({}, opts, { body: JSON.stringify(body) }));
-          },
-        });
-      }
-      const cc = (config.chat && config.chat.baseURL) ? config.chat : { baseURL: 'http://127.0.0.1:8090/v1', model: 'local', apiKey: 'local' };
-      if (!r) r = await biliModel.scoreWithModel(base, { baseURL: cc.baseURL, model: cc.model, apiKey: cc.apiKey, timeoutMs: 30000 });
+      // O5：删掉无人消费的 fetchImpl 组装。scoreWithModel 只认安全白名单 + llmGateway，
+      // 模型不可用由下方降级启发式兜底；本地服务拉起不属 B站评分职责。
+      const cc = (config.chat && config.chat.baseURL) ? config.chat : {};
+      r = await biliModel.scoreWithModel(base, {
+        baseURL: cc.baseURL || 'http://127.0.0.1:8090/v1',
+        model: cc.model || 'local', apiKey: cc.apiKey || '', timeoutMs: 30000,
+      });
       if (!r) { const f = biliTaste.adjust(biliWhale.score(material || {}), biliTasteBias());
         return { ok: true, source: 'heuristic', total: f.total, parts: f.parts, taste: f.taste, reason: '模型不可用，降级启发式' }; }
       return { ok: true, source: 'model', total: r.total, parts: r.parts, reason: r.reason };
     } catch (err) { return { ok: false, error: err.message }; }
   });
```

> 这是**宿主侧 diff**：本稿未改 main.js。`biliModel.scoreWithModel` 本身不改（保持 `baseURL` 白名单 + gateway 契约）。

---

## 4. preload.js — contextBridge 内追加

```js
  /* BILI-L3-INJECT api */
  biliBrowseStart:    ()      => ipcRenderer.invoke('bili:browse:start'),
  biliBrowseStop:     ()      => ipcRenderer.invoke('bili:browse:stop'),
  biliBrowseSetEnabled:(v)    => ipcRenderer.invoke('bili:browse:setEnabled', v),
  biliBrowseTakeover: (r)     => ipcRenderer.invoke('bili:browse:takeover', r),
  biliBrowseResume:   ()      => ipcRenderer.invoke('bili:browse:resume'),
  biliBrowseStatus:   ()      => ipcRenderer.invoke('bili:browse:status'),
  biliBrowseReason:   ()      => ipcRenderer.invoke('bili:browse:reason'),
  biliBrowseSummary:  ()      => ipcRenderer.invoke('bili:browse:summary'),
  biliBrowseTrace:    (o)     => ipcRenderer.invoke('bili:browse:trace', o),
  biliShareRecord:    (o)     => ipcRenderer.invoke('bili:share:record', o),
  biliChoose:         (p)     => ipcRenderer.invoke('bili:choose', p),
  biliFeedback:       (o)     => ipcRenderer.invoke('bili:feedback', o),
```

---

## 5. renderer/panel.html — B站 section 卡片④

```html
<div class="opt-card"><h3>④ 自主浏览（L3 · 可随时接管）</h3>
  <div class="hint">ODD 内桌宠自己决定看什么；睡眠/上课/预算耗尽/登录态未知会自动退回手动模式，理由如实显示。绝不自动评论或私信。</div>
  <div class="row">
    <button id="biliL3Start" class="plain">开始自主浏览</button>
    <button id="biliL3Stop" class="plain">暂停</button>
    <button id="biliL3Takeover" class="primary">立即接管</button>
    <button id="biliL3Trace" class="plain">看决策 trace</button>
    <button id="biliL3ShareRecord" class="plain">记录一次手动分享</button>
    <span id="biliL3Out" class="hint"></span>
  </div>
  <div class="row"><input id="biliL3ShareBv" placeholder="手动分享过的 BV 号" style="width:230px"/></div>
  <div id="biliL3Result" class="opt-out">决策轨迹与理由显示在这里。</div>
</div>
```

## 6. renderer/bili-addon.js — 卡片④ 完整 JS（v2 真交付，不再「只描述」）

```js
/* BILI-L3-INJECT addon④ —— 卡片④交互；独立 IIFE，不改 panel.js */
(function () {
  'use strict';
  if (window.__biliL3Ready) return;
  window.__biliL3Ready = true;
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return typeof window.__esc === 'function' ? window.__esc(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
          return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
        });
  }
  function show(text) { var r = $('biliL3Result'); if (r) r.textContent = text; }
  function out(text) { var o = $('biliL3Out'); if (o) o.textContent = text; }
  function boot() {
    if (!window.petApi || !petApi.biliBrowseStatus) return;
    var start = $('biliL3Start'), stop = $('biliL3Stop'), tk = $('biliL3Takeover'),
        tr = $('biliL3Trace'), sr = $('biliL3ShareRecord');
    function refresh() {
      return petApi.biliBrowseStatus().then(function (r) {
        if (!r || !r.ok) { out('L3 模块不可用，保持手动链路'); return; }
        out('ODD：' + (r.oddReasonText || '—') + ' · 今日 ' +
          (r.browse && r.browse.dayCount && r.browse.dayCount[r.day] || 0) + ' 条' +
          ' · 抑制 skip 行 ' + (r.skipSuppressed || 0));
      }).catch(function (e) { out('状态失败：' + e.message); });
    }
    if (start) start.addEventListener('click', function () {
      petApi.biliBrowseStart().then(function (r) {
        // 1.6：如实渲染 odd.reason，不再乐观 note
        out(r && r.ok ? ((r.odd && r.odd.ok) ? '已进入 ODD' : '未进入 ODD：' + (r.reason || '—'))
                      : ('失败：' + ((r && r.reason) || '?')));
        return refresh();
      }).catch(function (e) { out('失败：' + e.message); });
    });
    if (stop) stop.addEventListener('click', function () {
      petApi.biliBrowseStop().then(function () { out('已暂停'); return refresh(); }).catch(function(){});
    });
    if (tk) tk.addEventListener('click', function () {
      petApi.biliBrowseTakeover('面板立即接管').then(function (r) {
        out(r && r.ok ? '已接管（即时生效）' : '接管失败'); return refresh();
      }).catch(function (e) { out('失败：' + e.message); });
    });
    if (tr) tr.addEventListener('click', function () {
      Promise.all([petApi.biliBrowseTrace({ n:20 }), petApi.biliBrowseReason()]).then(function (a) {
        var rows = (a[0] && a[0].rows) || [], reason = (a[1] && a[1].text) || '—';
        show('当前理由：' + reason + '\n\n' + (rows.length
          ? rows.map(function (x) {
              return '[' + new Date(x.at).toLocaleString() + '] ' + (x.mode || x.event || '') +
                ' · ' + (x.reason || x.text || '') + (x.bvid ? ' · ' + esc(x.bvid) : '') +
                (x.total != null ? ' · ' + x.total + '/20' : '');
            }).join('\n')
          : '（暂无决策痕迹；常规 skip 不落盘）'));
      }).catch(function (e) { show('trace 失败：' + e.message); });
    });
    if (sr) sr.addEventListener('click', function () {
      var bv = (($('biliL3ShareBv') || {}).value || '').trim();
      if (!/^BV[0-9A-Za-z]{10}$/.test(bv)) { out('BV 号格式不对'); return; }
      // O3'：宿主用 bili-cli 手动发完动态后点一下；本按钮不发任何 B站请求
      petApi.biliShareRecord({ bvid:bv }).then(function (r) {
        out(r && r.ok ? '已记账（7 天去重生效）' : ('未记账：' + ((r && r.reason) || '?')));
      }).catch(function (e) { out('失败：' + e.message); });
    });
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
```

---

## 7. 接线顺序（将来执行，不是当前待办）

1. 复制 5 个 `brain/bili*.js`（含新增 `biliMemory.js`）→ `resources/app/brain/`；`node --check` 全通过。
2. 跑 `node tools/v1-l3-scenarios.js` → 断言全 PASS（口径见核心代码稿，含 V1/V2/V3）。
3. **只接只读** `status / reason / takeover / trace`，观察 1–2 天；此时 `enabled` 仍 false，skip 行不落盘。
4. 替换第 1 节现场变量名；确认 `schedule81` 真实存在，否则 ODD 会如实挡 `schedule-unknown`（红 5a，方向正确）。
5. 按第 3 节粘贴 O5 diff；宿主侧 `bili:share:record` 与卡片④ JS 一并接上（O3'/O7）。
6. `setEnabled(true)` + `maxPerDay:2` 灰度，验证 V1「7 天内 >0 且 ≤2、且不是每 tick 打满」。
7. **回退一步**：`setEnabled(false)`。手动链路一行未改。

**断言口径（O8 单一事实源）**：以 `tools/v1-l3-scenarios.js` 实际输出为准，不再写「8 条 / 16 条」等固定数字；核心代码稿与计划书只引用运行结果。

---

## 8. 待现场确认项（不臆造）

| 项 | 现状 | 处理 |
|---|---|---|
| `tools/bili.mjs` | 不在 185 个文件内 | `PET_BILI_CLI_DIR` 指向宿主机原项目；唯一硬外部依赖，缺了它 ODD 记 `source` 否决，手动链路仍可用 |
| main.js 变量名 | `schedule81 / currentMental / mstate / persona / memory / DATA_DIR` 为语义占位 | 接线时按现场替换 |
| `concept/propose.readEvents` 事件文件名 | 快照未核实 | P2 把 `biliCues.jsonl` 适配过去；不直接调 `emit` |
| `expressionPolicy87.refine` catalog | 签名已确认 | P3 填；O7 的 `dailySummary()` 已提供 ≤1 条/日 mechanism，推到对话流属宿主侧 |
| `memory.js` 消费 `noPrompt/visibility` | 现仍是 backlog | O4' 不动隐私档；`noPrompt` 语义仍欠定义，记入欠账 |
| `setSecret` | 全包无调用点 | 裁决已让步：归 T3 前置 + 独立合规评审；本稿不注入、不留配置占位 |
