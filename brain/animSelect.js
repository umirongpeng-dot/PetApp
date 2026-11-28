'use strict';
/**
 * v0.8.1 · 动画选择总装（主进程侧，renderer 通过 opt:anim:next 拉取）
 * ------------------------------------------------------------
 * 为什么是「拉取」而不是 onAffect 推送：
 *   UI 包踩过「宿主 5s 重绘 vs 8s 轮询 → 慢响应晚到覆盖新数据」；动画每 8s
 *   一次，推送同样有乱序风险。请求-响应天然有序，且不需要往 renderer 注入
 *   新脚本、不需要定时推送、不需要处理缓存失效。M 由主进程当场读，不落渲染层。
 *
 * 链路：
 *   renderer.next() → petApi.nextAnim(hint) → ipcMain opt:anim:next
 *     → select() → expression.compute(ε 地板 / ρ 饱和 / overlay / gap)
 *     → 返回 choice + M 摘要；异常一律 degraded → renderer 回退原 pickWeighted()
 *
 * 五态降级：缺 E / 缺 animations / 非法数值 / 全零 / 账本读失败
 *          都必须逐条等同「什么都没发生」。
 */
const fs = require('fs'), path = require('path');
const expression = require('./expression');
const resolveMod = require('./anims.resolve');
const relations = require('./relations');
const animHistory = require('./animHistory');
const DD = require('./dataDir');
let motivationMod = null;
try { motivationMod = require('./motivation'); } catch (_) {}
function numOr(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function clamp01(x) { return Math.max(0, Math.min(1, numOr(x, 0))); }

/* v1.0：一次 select 一份账本快照。relations / animHistory 的读取按文件 mtime+size
 * 失效后复用缓存，避免 histogram / lastFire / events 各自全量 readEvents（4 次）。 */
const _ledger = new Map();
function fileTag(dir, file) {
  try {
    const st = fs.statSync(path.join(dir || DD.resolveDataDir(), file));
    return st.mtimeMs + ':' + st.size;
  } catch (_) { return '0'; }
}
function ledgerSnapshot(o) {
  const dir = o.dir, brainId = String(o.brainId || 'unknown'), now = o.now;
  const key = String(dir || '') + '|' + brainId;
  const tag = fileTag(dir, relations.FILE) + '|' + fileTag(dir, animHistory.FILE);
  const hit = _ledger.get(key);
  if (hit && hit.tag === tag) return hit.data;
  const data = { view: null, H: {}, lastFire: {}, events: [] };
  try { data.view = relations.view({ now, brainId, dir }); } catch (_) {}
  try { data.H = animHistory.histogram({ now, brainId, dir }); } catch (_) {}
  try { data.lastFire = animHistory.lastFire(dir, brainId); } catch (_) {}
  try { data.events = animHistory.readEvents(dir); } catch (_) {}
  _ledger.set(key, { tag, data });
  if (_ledger.size > 32) _ledger.delete(_ledger.keys().next().value);
  return data;
}

/** 内状态「想吃东西」：饭点 + 精力 + 距上次进食事件。纯函数、可重放，不藏漂移量。 */
function appetite(o) {
  const x = o || {};
  const now = Number(x.now) || Date.now();
  const h = (new Date(now)).getHours();
  const meal = (h >= 7 && h <= 9) || (h >= 11 && h <= 13) || (h >= 17 && h <= 20);
  const energy = Number.isFinite(Number(x.energy)) ? Math.max(0, Math.min(1, Number(x.energy))) : 0.7;
  const gapH = Number.isFinite(Number(x.lastMealAt)) ? Math.max(0, (now - Number(x.lastMealAt)) / 3600000) : 5;
  const v = (meal ? 0.55 : 0.12) + 0.25 * (1 - energy) + 0.20 * Math.min(1, gapH / 6);
  return Math.max(0, Math.min(1, +v.toFixed(4)));
}

/** 把 compute 用的「标注名」映射回可播放的实存名。 */
function toReal(name, cat) {
  if (!name || name === '__abstain__') return name;
  return (cat && cat.alias && cat.alias[name]) || resolveMod.ALIAS[name] || name;
}

/**
 * 性格轴：8.1 先用封闭查表给真实加权（纯代码、零模型、同输入同结果）。
 * 8.2 接入 traitWeights 正式消费端后，这张表可整体退役；不假装已接。
 */
const TRAIT_AXIS = Object.freeze({
  talkative: ['expressivity', 0.5], lively: ['playfulness', 0.5], playful: ['playfulness', 0.5],
  humorous: ['playfulness', 0.3], witty: ['expressivity', 0.3], curious: ['playfulness', 0.3],
  calm: ['inhibition', 0.4], patient: ['inhibition', 0.3], taciturn: ['inhibition', 0.6],
  shy: ['inhibition', 0.5], sensitive: ['expressivity', 0.3], emotional: ['expressivity', 0.4],
  warm: ['warmth', 0.5], gentle: ['warmth', 0.4], sincere: ['warmth', 0.3],
  restless: ['restlessness', 0.5], impatient: ['restlessness', 0.4],
  optimistic: ['expressivity', 0.2], gloomy: ['inhibition', 0.2],
});
function axesFromTraits(ids) {
  const T = { expressivity: 0, inhibition: 0, playfulness: 0, warmth: 0, restlessness: 0 };
  for (const id of (Array.isArray(ids) ? ids : [])) {
    const hit = TRAIT_AXIS[String(id)];
    if (hit) T[hit[0]] = Math.max(-1, Math.min(1, T[hit[0]] + hit[1]));
  }
  return T;
}

function select(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const now = Number(x.now) || Date.now();
  const brainId = String(x.brainId || 'unknown');
  const degraded = (reason) => ({
    ok: true, mode: 'degraded', degraded: true, chosen: null, probs: null,
    overlay: [], gapRequest: null, M: null, reason,
  });

  let cat, M, H, lastFire, events;
  try {
    cat = resolveMod.buildCatalog({ realNames: x.realNames, meta: x.meta });
  } catch (e) { return degraded('标注表构建失败：' + (e && e.message)); }
  if (!cat.ok || !cat.animations.length) return degraded('无实存动画 → 回退原 pickWeighted');

  // 单次批量快照：relations.view / histogram / lastFire / events 共用同一份 mtime 缓存。
  const snap = ledgerSnapshot({ now, brainId, dir: x.dir });
  M = snap.view ? (snap.view.M || null) : null;   // M 缺失不阻断选择
  H = snap.H || {};
  lastFire = snap.lastFire || {};
  events = snap.events || [];
  // 偏好账本存「实存名」，compute 用「标注名」→ 做一次键映射，否则 alias 两项永远读不到习惯
  const rev = resolveMod.REVERSE_ALIAS || {};
  const Hm = {};
  for (const label of Object.keys(H)) {
    Hm[label] = {};
    for (const nm of Object.keys(H[label] || {})) {
      const k = rev[nm] || nm;
      Hm[label][k] = (Hm[label][k] || 0) + H[label][nm];
    }
  }
  H = Hm;

  const E = x.E;
  if (!E || !Number.isFinite(Number(E.V)) || !Number.isFinite(Number(E.A))) return degraded('缺统一读数 → 回退原 pickWeighted');

  const I = Object.assign({ boredom: 0, energy: 0.7, segment: 'free', gateOpen: true }, x.I || {});
  const energy = Number(I.energy);
  // v1.0：novelty 由上一轮 maxMatch 派生（1-maxMatch），未提供时缺省 0。
  const novelty = x.maxMatch == null ? 0 : clamp01(1 - numOr(x.maxMatch, 0));
  // v1.0：动机读数优先复用调用方已算好的 x.motivation，否则本地纯代码算一次。
  let mot = (x.motivation && typeof x.motivation === 'object') ? x.motivation : null;
  if (!mot && motivationMod) {
    try {
      mot = motivationMod.compute({
        boredom: numOr(I.boredom, 0), energy, valence: numOr(E.V, 0),
        arousal: numOr(E.A, 0), intensity: numOr(E.intensity, 0),
        pendingCount: M ? numOr(M.pendingCount, 0) : 0,
        warmth: M ? numOr(M.warmth, 0) : 0,
        novelty, segment: String(I.segment || 'free'), confidence: 1,
      });
    } catch (_) { mot = null; }
  }
  const S_in = Object.assign({
    hunger: appetite({ now, energy, lastMealAt: x.lastMealAt }),
    lowEnergy: Math.max(0, 1 - energy),
    shyness: Number(x.shyness) || 0,
    startle: Number(x.startle) || 0,
    novelty,
    // V3.0：DEMAND 中 6 个动画以 valence/arousal 为签名，缺注入会让 relOf 恒 0。
    valence: numOr(E.V, 0),
    arousal: numOr(E.A, 0),
    curiosity: (mot && mot.intent) ? clamp01(mot.intent.explore) : 0,
  }, x.S_in || {});
  // M 只作为「社会性内状态」进入算式，不进 prompt、不进 recall
  if (M) {
    S_in.social = Math.min(1, (M.pendingCount || 0) * 0.2 + Math.max(0, M.warmth || 0) * 0.1);
    S_in.neglected = Math.min(1, (M.unresponded || 0) * 0.15);
  }
  const date = new Date(now);
  const S_out = Object.assign({
    season: resolveMod.seasonOf(date),
    timeOfDay: resolveMod.timeOfDayOf(date),
    segment: String(I.segment || 'free'),
    festival: String(x.festival || ''),
  }, x.S_out || {});

  const T = Object.assign(axesFromTraits(x.traitIds), x.T || {});
  // M 对性格轴的软调制：仍由代码给数值，模型不进在线链
  if (M && M.warmth) T.warmth = Math.max(-1, Math.min(1, Number(T.warmth || 0) + M.warmth * 0.15));

  let r;
  try {
    r = expression.compute({
      animations: cat.animations,
      E, S_in, S_out, T, I, H,
      recent: Array.isArray(x.recent) ? x.recent : [],
      pickTick: Number(x.pickTick) || 0,
      lastCatAt: x.lastCatAt || {},
      lastFire, now,
      seed: String(x.seed || (new Date(now)).toISOString().slice(0, 10) + '|' + brainId),
      demand: cat.demandOf, context: cat.contextOf,
      // v1.0：intent.anim 随 opts.motivation 进入 U(a)；旧调用不传也不受影响。
      opts: Object.assign({}, x.opts || {}, { motivation: mot ? mot.intent : null }),
    });
  } catch (e) { return degraded('compute 异常：' + (e && e.message)); }
  if (!r || r.degraded) return degraded('compute 降级');

  const chosen = toReal(r.chosen, cat);
  // 缺口：止步于记录，由日结 scanGaps → proposals.note → 收件箱 → 宿主补资产
  if (r.gapRequest) {
    try { animHistory.noteGap(Object.assign({}, r.gapRequest, { brainId, at: now }), x.dir); } catch (_) {}
  }
  // overlay 反射：确定性叠加 + 不应期落到账本（不二次播放）
  const overlay = [];
  for (const ov of (Array.isArray(r.overlay) ? r.overlay : [])) {
    overlay.push({ id: resolveMod.canonical(ov.id), refractoryMs: ov.refractoryMs });
    try { animHistory.noteOverlay({ id: ov.id, brainId, at: now }, x.dir); } catch (_) {}
  }

  /* v0.8.7 表达策略后处理：转移语法 / abstain / 缺口分级 / 干预率埋点。
   * 默认 enableTransition=false → 当轮 chosen 一字不动（只埋点）；
   * 8.8 评测集标定后宿主可开 opts.enableTransition87 让转移语法真生效。 */
  let policy87 = { ok: false, reason: '策略降级' };
  try {
    const expressionPolicy87 = require('./expressionPolicy87');
    policy87 = expressionPolicy87.refine({
      probs: r.probs, chosen: r.chosen, recent: x.recent,
      gapRequest: r.gapRequest, catalog: { catOf: (n) => (cat.catOf ? cat.catOf(n) : ''),
        realNames: cat.realNames || [], animations: cat.animations || [] },
      H, lastCatAt: x.lastCatAt, now, brainId, dir: x.dir,
      enableTransition: !!(x.opts && x.opts.enableTransition87),
      abstainBase: (x.opts && x.opts.abstainBase87),
      seed: String(x.seed || '87'),
      events,
    });
  } catch (_) { /* 表达层失败等同什么都没发生 */ }

  return {
    ok: true, mode: 'active', degraded: false,
    chosen, probs: r.probs, rho: r.rho, tau: r.tau, maxMatch: r.maxMatch,
    credit: r.credit, overlay, gapRequest: r.gapRequest || null,
    M, stats: cat.stats, S_in, S_out, policy87,
  };
}

/** 五态真断言：全零 / 畸形 / 缺 E / 无动画 / 非法数值 逐条等同什么都没发生。 */
function degradeCases() {
  const bad = [
    {}, null,
    { realNames: ['a'], E: { V: 'x', A: null } },
    { realNames: [], E: { V: 0, A: 0.3 } },
    { realNames: ['a'], E: null },
  ];
  return bad.map((b) => select(b)).every((r) => r.degraded === true && r.chosen === null && r.probs === null);
}

/** 账本不可读是「优雅降级」而非「整链降级」：M 中性、选择仍可跑。 */
function ledgerFailureCase() {
  const r = select({
    realNames: ['a'], meta: {}, now: Date.now(), seed: 'ledger-fail',
    E: { V: 0, A: 0.3, label: '平静', intensity: 0 },
    dir: '/__definitely_missing__/__nope__',
  });
  return !r.degraded && !!r.M && r.M.pendingCount === 0;
}

module.exports = { select, appetite, toReal, axesFromTraits, TRAIT_AXIS, degradeCases, ledgerFailureCase };
