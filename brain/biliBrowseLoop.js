'use strict';
/* biliBrowseLoop.js — 裁决 v2 全量修订版：L3「有条件自主」浏览循环
 *
 * v3 生产校准：DEFAULTS.driveMin 0.35 → 0.2，与 biliChoose.DRIVE_MIN 同口径
 *      （真实 motivation.compute 典型 ~0.252；0.35 会让 driveGate 真机恒挡）。
 *
 * v2 清偿清单（逐条对应裁决）：
 *  1.1  choose() 的 driveGate 成为真实门控；loop 如实把 drive-below-threshold 上浮。
 *  1.2  ctx() 支持函数型 deps（boredom/novelty/energy/warmth/hostFocus），并提供
 *       idleAccumulator() 无聊累积器；默认 0.445 不再被伪装成「已自主」。
 *  1.3  tasteOverlay 经 biliMemory.readTaste 注入 choose，feedback → bias → 选片 闭环打通。
 *  1.4  所有 deps 可显式注入；model 覆盖优先于 tryRequire，测试不依赖活模型端口（红 8a / V3）。
 *  1.5  常规 ODD skip 不落盘，仅 status.skipSuppressed 计数；degraded/takeover/汇总仍落盘。
 *  1.6  setEnabled() + start() 返回 odd.reason 与中文理由，按钮不再乐观说谎。
 *  3.1  recordShare() 由新增 IPC bili:share:record 调用（见 patch），不再是零调用导出。
 *  3.2  ingest → biliMemory.writeMemory 唯一实现；consolidate.encode 复用同一函数。
 *  3.3  seen 命中即整轮 skip（reason:'seen-dedup'），不重复落库、不复读日记。
 *  3.4  保护性检查 fail-closed：schedule-unknown / login-unknown 如实标注并否决（红 5a）。
 *  O4'  梦境候选改用 title/trace 文本由 consolidate 负责；本环提供 browseTrace 供其读取。
 *  O7   oddReasonText() + dailySummary()（每日 ≤1 条）给出「理由上浮」mechanism。
 *
 * L3 口径：ODD 内自己决定何时看/看哪条/看多深/记什么；ODD 外退回手动链路；
 *          随时接管；每轮决策可解释、可移交。
 * 三条硬约束：N-1 全异步+超时+熔断；N-2 异常 100% 降级回现状；N-3 零自动写动作。
 * 零网络、零账号；不持有 executor、不碰凭据、不注入 setSecret。
 */
const fs = require('node:fs');
const path = require('node:path');

function tryRequire(rel) { try { return require(rel); } catch (_) { return null; } }
const WHALE_IMPL = tryRequire('./biliWhale');
const TASTE_IMPL = tryRequire('./biliTaste');
const MODEL_IMPL = tryRequire('./biliModel');
const GW = tryRequire('./llmGateway');
const GATE = tryRequire('./gate');
const GT = tryRequire('./gateTime');
const CHOOSE = tryRequire('./biliChoose');
const SOURCE = tryRequire('./biliSource');
const BM = tryRequire('./biliMemory');

const BV_RE = /^BV[0-9A-Za-z]{10}$/;
const DEFAULTS = Object.freeze({
  enabled: false,
  tickMs: 60 * 1000,
  maxPerDay: 8,
  maxDeepPerDay: 3,
  refractoryMs: 45 * 60 * 1000,   // v2：饱厌期，阻止常数 boredom 把预算每 tick 打满
  feedN: 6,
  topK: 3,
  privacy: 'tombstone',
  allowModel: true,
  minScoreToIngest: 0,
  traceKeep: 50,
  assumeFreeSchedule: false,      // v2 红5a：默认 fail-closed；显式豁免须标注
  driveMin: 0.2,               // v3：与 biliChoose.DRIVE_MIN 同步，按真实 motivation 校准
  stateRel: path.join('biliWhale', 'state.json'),
  traceRel: path.join('biliWhale', 'biliBrowseTrace.jsonl'),
});

const REASON_TEXT = Object.freeze({
  enabled: '宿主未开启自主浏览',
  takeover: '已被宿主接管',
  source: '外部取数 CLI 不可用',
  schedule: '当前为上课 / 睡眠段',
  'schedule-unknown': '调度状态未知（保护性 fail-closed）',
  'schedule-unknown-exempt': '调度状态未知，已由宿主显式豁免',
  loggedIn: '未登录 B站',
  'login-unknown': '登录态未知（保护性 fail-closed）',
  budget: '今日自主浏览额度已用完',
  refractory: '刚看过，仍在饱厌期',
  singleFlight: '上一轮尚未结束',
  'seen-dedup': '这条已看过',
  'drive-below-threshold': '动机不足，本轮不逛',
  'salience-below-hysteresis': '此刻显著性不足',
  'cli-missing': '外部取数 CLI 缺失，保持手动链路',
  'no-candidates': '没有候选',
  'debrief-failed': '取数失败，保持手动链路',
});
function oddReasonText(o) {
  const keys = String((o && o.reason) || '').split(',').map((s) => s.trim()).filter(Boolean);
  const parts = keys.map((k) => REASON_TEXT[k] || k);
  return parts.length ? parts.join('；') : '已进入 ODD';
}

/** 无聊累积器：随空闲时间增长，min(1, idleMinutes/90)。供 patch 作为函数型 deps 注入。 */
function idleAccumulator(opts = {}) {
  const idleMs = Math.max(0, num(opts.idleMinutes, 0) * 60000);
  const cap = Math.max(1, num(opts.fullAtMinutes, 90));
  return clamp01(idleMs / (cap * 60000));
}
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }
function clamp01(v) { return Math.max(0, Math.min(1, num(v, 0))); }
function dayKey(now) {
  if (GT && typeof GT.localDay === 'function') { try { return GT.localDay(now); } catch (_) {} }
  const d = new Date(now), p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function atomicJson(file, obj) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.tmp.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8));
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}
function readJson(file, dflt) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return dflt; }
}

/**
 * createLoop({ cfg, deps, now, dir })
 * deps 全部可选；boredom/novelty/energy/warmth/hostFocus 支持函数型（对齐 persona 写法）。
 * deps.loggedIn 必须显式提供（函数或布尔），否则 ODD 记 login-unknown 并否决。
 */
function createLoop(opts = {}) {
  const cfg = Object.assign({}, DEFAULTS, opts.cfg || {});
  const deps = opts.deps || {};
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const root = opts.dir || path.join(process.cwd(), 'memory-data');
  const stateFile = path.join(root, cfg.stateRel);
  const traceFile = path.join(root, cfg.traceRel);

  const source = deps.source || (SOURCE && SOURCE.createSource ? SOURCE.createSource({}) : null);
  const chooser = deps.choose || CHOOSE;
  const memory = deps.memory || null;
  const whale = deps.whale || WHALE_IMPL;
  const taste = deps.taste || TASTE_IMPL;
  const model = deps.model || MODEL_IMPL;   // 1.4：显式注入优先，隔离活模型端口
  let timer = null, takeoverFlag = false, prevOpen = false, inFlight = false;
  let satietyUntil = 0, skipSuppressed = 0;
  const state = readJson(stateFile, { shared: [], dayCount: {}, browse: { dayCount: {}, deepCount: {}, seen: [] } });
  state.shared = Array.isArray(state.shared) ? state.shared : [];
  state.dayCount = state.dayCount && typeof state.dayCount === 'object' ? state.dayCount : {};
  state.browse = Object.assign({ dayCount: {}, deepCount: {}, seen: [], lastSummaryDay: '' }, state.browse || {});
  if (!Array.isArray(state.browse.seen)) state.browse.seen = [];

  function dyn(v, d) { return typeof v === 'function' ? safe(v, d) : (v === undefined ? d : v); }
  function safe(fn, d) { try { return fn(); } catch (_) { return d; } }

  function ctx() {
    const t = now();
    return {
      now: t, day: dayKey(t),
      persona: dyn(deps.persona, null),
      mental: dyn(deps.mental, {}),
      scheduler: deps.scheduler || null,
      loggedIn: deps.loggedIn === undefined ? undefined : (typeof deps.loggedIn === 'function' ? safe(deps.loggedIn, false) : deps.loggedIn === true),
      energy: num(dyn(deps.energy, 0.7), 0.7),
      warmth: num(dyn(deps.warmth, 0), 0),
      boredom: clamp01(num(dyn(deps.boredom, 0.2), 0.2)),
      novelty: clamp01(num(dyn(deps.novelty, 0.3), 0.3)),
      hostFocus: !!dyn(deps.hostFocus, false),
      about: deps.about || null, gaze: !!deps.gaze,
    };
  }

  /** ODD：保护性检查缺失一律 fail-closed；未知项如实进 reason（红 5a）。 */
  function odd(c) {
    const unknown = [];
    const checks = {
      enabled: cfg.enabled === true,
      takeover: !takeoverFlag,
      source: (() => {
        if (!source || typeof source.probe !== 'function') return false;
        try { return !!source.probe().ok; } catch (_) { return false; }
      })(),
      schedule: (() => {
        if (!c.scheduler) {
          if (cfg.assumeFreeSchedule === true) { unknown.push('schedule-unknown-exempt'); return true; }
          unknown.push('schedule-unknown'); return false;
        }
        if (!GATE || typeof GATE.scheduleState !== 'function') { unknown.push('schedule-unknown'); return false; }
        try { const s = GATE.scheduleState(c.scheduler, c.now); return !(s && (s.busy || s.quiet)); }
        catch (_) { unknown.push('schedule-unknown'); return false; }
      })(),
      loggedIn: (() => {
        if (c.loggedIn === undefined) { unknown.push('login-unknown'); return false; }
        return c.loggedIn === true;
      })(),
      budget: num(state.browse.dayCount[c.day], 0) < cfg.maxPerDay,
      refractory: c.now >= satietyUntil,
      singleFlight: true,   // 防重入由 tick 入口守卫，不进 ODD（v1 自锁 bug 已修）
    };
    const reasons = Object.keys(checks).filter((k) => !checks[k]);
    const all = reasons.concat(unknown);
    return { ok: reasons.length === 0, mode: reasons.length ? 'manual' : 'autonomous',
      reason: all.join(','), text: oddReasonText({ reason: all.join(',') }), checks, unknown, day: c.day };
  }

  function modelAllowed(c) {
    if (!cfg.allowModel || !model || typeof model.scoreWithModel !== 'function') return false;
    if (num(state.browse.deepCount[c.day], 0) >= cfg.maxDeepPerDay) return false;
    if (GW && typeof GW.budget === 'function') {
      try {
        const b = GW.budget();
        if (b && Number.isFinite(Number(b.limit)) && Number(b.used) >= Number(b.limit)) return false;
      } catch (_) {}
    }
    return true;
  }

  function seenList() {
    const out = state.browse.seen.slice(-40);
    try {
      const active = (memory && memory.state && Array.isArray(memory.state.active)) ? memory.state.active : [];
      for (const e of active) {
        if (!e || !(e.tags || []).includes('bili')) continue;
        const tag = (e.tags || []).find((t) => BV_RE.test(t));
        const m = String(e.text || '').match(/bili-watch:(BV[0-9A-Za-z]{10})/);
        const bv = tag || (m && m[1]);
        if (bv && !out.includes(bv)) out.push(bv);
      }
    } catch (_) {}
    return out.slice(-40);
  }

  /** 1.3：唯一口味消费点 —— 衰减后的 tasteState overlay 到 bias（traits 为先验）。 */
  function tasteOverlay() {
    if (deps.tasteState) return deps.tasteState;
    if (!BM || typeof BM.readTaste !== 'function') return { likes: [], dislikes: [] };
    try { return BM.readTaste(root, now(), {}); } catch (_) { return { likes: [], dislikes: [] }; }
  }

  function scoreMaterial(material, c, bias, useModel) {
    const raw = whale && whale.score ? whale.score(material) : null;
    if (!raw) return { ok: false, degraded: true, reason: 'biliWhale-missing' };
    let base = raw, src = 'heuristic';
    if (useModel && model && typeof model.scoreWithModel === 'function') {
      try {
        const norm = whale.normalize ? whale.normalize(material) : material;
        const r = model.scoreWithModel(norm, {});
        if (r && r.parts) { base = Object.assign({}, raw, { parts: r.parts, total: r.total }); src = 'model'; }
      } catch (_) { src = 'heuristic'; }
    }
    const adj = taste && taste.adjust ? taste.adjust(base, bias) : base;
    return { ok: true, scored: adj, source: src, insufficient: !!raw.insufficient, rawTotal: raw.total };
  }

  /** 3.2：唯一落库实现在 biliMemory.writeMemory；本环不再自带第二份模板。 */
  function ingest(scored, material, c) {
    if (!BM || typeof BM.writeMemory !== 'function') {
      return { ok: false, eventId: null, journal: false, degraded: true, reason: 'biliMemory-missing' };
    }
    return BM.writeMemory({ memory, whale, scored, material, privacy: cfg.privacy, at: c.now });
  }

  function writeState() {
    try { atomicJson(stateFile, state); return true; } catch (_) { return false; }
  }
  /** 1.5：常规 ODD skip 不落盘；degraded / takeover / 每日汇总仍留痕。 */
  function writeTrace(row) {
    if (row.skipped && !row.degraded && !row.error && !row.takeover && !row.summaryEmitted) {
      skipSuppressed++;
      return false;
    }
    try {
      const dirPath = path.dirname(traceFile);
      fs.mkdirSync(dirPath, { recursive: true });
      fs.appendFileSync(traceFile, JSON.stringify(row) + '\n', { encoding: 'utf8', mode: 0o600 });
      const lines = fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean);
      if (lines.length > cfg.traceKeep) {
        const tmp = traceFile + '.tmp';
        fs.writeFileSync(tmp, lines.slice(-cfg.traceKeep).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, traceFile);
      }
      return true;
    } catch (_) { return false; }
  }

  function degraded(reason, extra) {
    inFlight = false;
    const row = Object.assign({ at: now(), degraded: true, fallback: 'manual', skipped: true,
      mode: 'manual', reason }, extra || {});
    writeTrace(row);
    return { ok: true, skipped: true, mode: 'manual', degraded: true, fallback: 'manual', reason, trace: row };
  }

  /** 一个心跳：odd → feed → 注意/快慢 → seen 去重 → debrief → 评分 → 落库 → 记账 → trace */
  async function tick() {
    if (inFlight) return { ok: true, skipped: true, reason: 'single-flight', mode: 'manual' };
    inFlight = true;
    const c = ctx();
    const o = odd(c);
    if (!o.ok) {
      inFlight = false;
      // 外部依赖缺失属 N-2 降级（须留痕）；其余 ODD 拒绝是正常门控，不是降级
      const depDegraded = o.checks.source === false;
      writeTrace({ at: c.now, day: c.day, mode: o.mode, odd: o, skipped: true,
        reason: o.reason, text: o.text, degraded: depDegraded,
        fallback: depDegraded ? 'manual' : null });
      return { ok: true, skipped: true, mode: 'manual', reason: o.reason, text: o.text, odd: o,
        degraded: depDegraded, fallback: depDegraded ? 'manual' : null };
    }
    try {
      const f = await source.feed(cfg.feedN);
      if (!f || !f.ok || !f.candidates || !f.candidates.length) {
        return degraded((f && f.reason) || 'no-candidates');
      }

      const ov = tasteOverlay();
      const choice = chooser && chooser.choose
        ? chooser.choose({
          candidates: f.candidates, persona: c.persona, mental: c.mental,
          hostFocus: c.hostFocus, prevOpen, boredom: c.boredom, novelty: c.novelty,
          energy: c.energy, warmth: c.warmth, about: c.about, gaze: c.gaze,
          now: c.now, topK: cfg.topK, driveMin: cfg.driveMin, tasteOverlay: ov,
        })
        : { ok: false, open: false, trace: { fallbacks: ['biliChoose-missing'] } };
      prevOpen = !!choice.open;
      if (!choice.ok || !choice.open || !choice.pick) {
        inFlight = false;
        writeTrace({ at: c.now, day: c.day, mode: 'manual', skipped: true,
          reason: choice.skipped || 'salience-or-pick-empty', choice: choice.trace, odd: o });
        return { ok: true, skipped: true, mode: 'manual',
          reason: choice.skipped || 'salience-or-pick-empty', text: oddReasonText({ reason: choice.skipped }), choice };
      }
      const bv = String(choice.pick.bvid || '');
      if (!BV_RE.test(bv)) return degraded('bad-bvid-from-pick', { bvid: bv });

      // 3.3：seen 命中即整轮 skip，不取数、不落库、不复读日记
      if (seenList().includes(bv)) {
        inFlight = false;
        writeTrace({ at: c.now, day: c.day, mode: 'manual', skipped: true, reason: 'seen-dedup', bvid: bv, odd: o });
        return { ok: true, skipped: true, mode: 'manual', reason: 'seen-dedup', bvid: bv,
          text: REASON_TEXT['seen-dedup'] };
      }

      const d = await source.debrief(bv);
      if (!d || !d.ok || !d.parsed) return degraded((d && d.reason) || 'debrief-failed', { bvid: bv });

      const bias = choice.bias || { likes: [], dislikes: [], weights: {}, mood: {}, note: 'fallback' };
      const material = source.toMaterial
        ? source.toMaterial(d.parsed, { likes: bias.likes, dislikes: bias.dislikes, seen: seenList() })
        : Object.assign({}, d.parsed, { likes: bias.likes || [], dislikes: bias.dislikes || [], seen: seenList() });

      const useModel = choice.decision && choice.decision.path === 'slow' && modelAllowed(c);
      const sr = scoreMaterial(material, c, bias, useModel);
      if (!sr.ok) return degraded(sr.reason, { bvid: bv });
      const scored = sr.scored;
      if (useModel && sr.source === 'model') state.browse.deepCount[c.day] = num(state.browse.deepCount[c.day], 0) + 1;

      let wrote = { ok: false, eventId: null, journal: false, degraded: true, reason: 'skipped-insufficient' };
      if (!scored.insufficient && num(scored.total, 0) >= cfg.minScoreToIngest) {
        wrote = ingest(scored, material, c);
      }

      state.browse.dayCount[c.day] = num(state.browse.dayCount[c.day], 0) + 1;
      if (!state.browse.seen.includes(bv)) state.browse.seen.push(bv);
      state.browse.seen = state.browse.seen.slice(-40);
      satietyUntil = c.now + num(cfg.refractoryMs, 45 * 60 * 1000);
      const persisted = writeState();

      const row = {
        at: c.now, day: c.day, mode: 'autonomous', odd: o, bvid: bv,
        title: String((choice.pick && choice.pick.title) || ''),
        total: num(scored.total, 0), rawTotal: sr.rawTotal, scoreSource: sr.source,
        path: choice.decision && choice.decision.path || 'fast',
        salience: num(choice.salience && choice.salience.value, 0),
        drive: choice.drive, driveGate: choice.driveGate, overlay: choice.trace && choice.trace.overlay,
        choice: choice.trace, insufficient: !!scored.insufficient,
        eventId: wrote.eventId, journal: wrote.journal, persisted,
        degraded: !!(wrote.degraded || choice.degraded || !persisted),
        fallback: (wrote.degraded || !persisted) ? 'manual' : null,
        writeActions: 0,
      };
      writeTrace(row);
      inFlight = false;
      return { ok: true, skipped: false, mode: 'autonomous', bvid: bv, total: row.total,
        path: row.path, scoreSource: sr.source, ingested: wrote, degraded: row.degraded, trace: row };
    } catch (e) {
      return degraded(String(e && e.message || e));
    }
  }

  /** 宿主接管：立即停机 + 清在途 + 审计落盘（SLA 低估了它，实为立即生效）。 */
  function takeover(reason) {
    takeoverFlag = true;
    stop();
    const row = { at: now(), event: 'takeover', takeover: true,
      reason: String(reason || 'host'), droppedInFlight: inFlight };
    writeTrace(row);
    inFlight = false;
    return { ok: true, stopped: true, at: row.at, droppedInFlight: row.droppedInFlight,
      note: '已落库记忆保留；待取数任务不再发起' };
  }
  function resume() { takeoverFlag = false; return { ok: true, takeover: false, odd: odd(ctx()) }; }

  /** 1.6：宿主显式开启总开关，cfg 可变；返回真实 odd 理由。 */
  function setEnabled(v) {
    cfg.enabled = (v === true);
    const o = odd(ctx());
    return { ok: true, enabled: cfg.enabled, odd: o, text: o.text };
  }
  function start() {
    if (timer) {
      const o0 = odd(ctx());
      return { ok: true, already: true, odd: o0, reason: o0.reason, text: o0.text };
    }
    timer = setInterval(() => { tick().catch(() => {}); }, Math.max(10000, num(cfg.tickMs, 60000)));
    if (timer && typeof timer.unref === 'function') timer.unref();
    const o = odd(ctx());
    return { ok: true, tickMs: cfg.tickMs, odd: o, reason: o.reason, text: o.text };
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } return { ok: true, stopped: true }; }

  /** O7：理由上浮 mechanism —— 每日 ≤1 条主动汇总，写 trace 供面板/expression 消费。 */
  function dailySummary() {
    const c = ctx(), o = odd(c);
    if (state.browse.lastSummaryDay === c.day) {
      return { ok: true, emitted: false, reason: 'already-today', odd: o, text: o.text };
    }
    const text = o.ok
      ? '今天我想逛一下 B站（' + o.text + '）'
      : '我今天想看 B站，但先缓一缓：' + o.text;
    state.browse.lastSummaryDay = c.day;
    writeState();
    writeTrace({ at: c.now, day: c.day, event: 'daily-summary', summaryEmitted: true,
      mode: o.mode, odd: o, text });
    return { ok: true, emitted: true, text, odd: o };
  }

  function status() {
    const c = ctx(), o = odd(c);
    return { ok: true, enabled: cfg.enabled, running: !!timer, takeover: takeoverFlag, inFlight,
      odd: o, oddReasonText: o.text, day: c.day, browse: state.browse,
      source: source && source.stats ? source.stats() : null,
      prevOpen, satietyUntil, skipSuppressed, privacy: cfg.privacy,
      driveMin: cfg.driveMin, assumeFreeSchedule: cfg.assumeFreeSchedule, writeActions: 0 };
  }

  /** 3.1：宿主用 bili-cli 手动发完动态后调用；本循环绝不自动调用。 */
  function recordShare(scored, c) {
    const t = num(c && c.now, now());
    const gate = whale && whale.shouldShare
      ? whale.shouldShare(scored, { now: t, shared: state.shared, dayCount: state.dayCount })
      : { ok: false, reason: 'biliWhale-missing' };
    if (!gate.ok) return { ok: false, reason: gate.reason };
    state.shared.push({ bvid: scored.bvid, at: t });
    const k = dayKey(t);
    state.dayCount[k] = num(state.dayCount[k], 0) + 1;
    const okWrite = writeState();
    writeTrace({ at: t, event: 'share-record', bvid: scored.bvid, reason: gate.reason, ok: okWrite });
    return { ok: okWrite, reason: gate.reason };
  }

  return { start, stop, tick, odd, oddReasonText, takeover, resume, setEnabled,
    status, dailySummary, recordShare, state, cfg, scoreMaterial, seenList,
    tasteOverlay, ingest };
}

module.exports = { createLoop, idleAccumulator, oddReasonText, REASON_TEXT,
  DEFAULTS, dayKey, atomicJson };
