'use strict';
/**
 * v0.8.7 · 表达策略（表达层 · 纯函数 · 零在线模型调用）
 * ------------------------------------------------------------
 *   transitionWeight  动作转移语法：ε_t 地板，永不归零（R1/C 栏）
 *   refine            compute 之后的概率后处理：转移重加权 + abstain 候选
 *   classifyGap       缺口先判「缺标注」还是「缺资产」——前者代码离线重标，
 *                     不麻烦宿主；只有真空白才升级成 skillRequest
 *   reverseSignals    over-supplied / neglected，标注表双向生长通道
 *   interventionRate  宿主干预率【只埋点、不定阈值】——8.8 评测集消费
 *
 * 硬边界（R1）：表达层不设零，边界层不设例外。本模块不碰 gate /
 * normalizeVerdict / 黑名单 / calls=0；不改变当轮 chosen（默认开关关）。
 */
// v1.0：mulberry32/hashSeed 统一复用 expression.js 的导出实现，不再重复写 RNG。
const expression = require('./expression');
const EPS_T = 0.05;          // 转移地板：万事皆有可能
const ABSTAIN_BASE = 0.04;   // 「忍住不表达」兜底值；compute 已给动态 abstain 时保留动态值

/** 类别间转移亲和：默认 1；冲突对给低亲和但保留地板。 */
const TRANS = Object.freeze({
  'clicks|idle': 0.8, 'idle|clicks': 0.7,
  '吃什么|玩耍': 0.6, '玩耍|吃什么': 0.6,
  '时节|小动作': 0.5, '小动作|时节': 0.7,
  '文字|文字': 0.4, 'balance|balance': 0.3,
});
function transitionWeight(prev, next) {
  const p = String(prev || ''), n = String(next || '');
  if (!p || !n) return 1;
  const hit = TRANS[p + '|' + n];
  return EPS_T + (1 - EPS_T) * (Number.isFinite(hit) ? hit : 1);
}

function num(x, d) { const n = Number(x); return Number.isFinite(n) ? n : (d || 0); }
function r4(x) { return +num(x).toFixed(4); }
function catOf(name, catalog) {
  const c = catalog || {};
  if (c.catOf && typeof c.catOf === 'function') { try { return String(c.catOf(name) || ''); } catch (_) {} }
  const m = c.meta && c.meta[name];
  return String((m && m.cat) || '');
}

/**
 * 概率后处理。不修改传入 probs；返回新的 probs87。
 * 默认 enableTransition=false → chosen 不变（8.7 只埋点）；
 * 打开后按 probs87 重新抽样，转移语法真生效（8.8 标定后宿主开）。
 */
function refine(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const probs = (x.probs && typeof x.probs === 'object') ? x.probs : null;
  if (!probs || !Object.keys(probs).length) return { ok: false, degraded: true, reason: '无概率表' };
  // v1.0：abstain 从归一化候选里排除，避免「归一化一次 + 固定值再覆盖」的双重覆盖。
  const names = Object.keys(probs).filter((n) => n !== '__abstain__');
  if (!names.length) return { ok: false, degraded: true, reason: '无非 abstain 候选' };
  const recent = Array.isArray(x.recent) ? x.recent : [];
  const prevName = recent.length ? recent[recent.length - 1] : '';
  const prevCat = catOf(prevName, x.catalog);
  const enabled = x.enableTransition === true;

  const raw = {}, wsum = { v: 0 };
  // compute 已提供动态 abstain 时保留它；abstainBase87 只在未提供时兜底。
  const dynAbstain = probs.__abstain__;
  const abstainP = Number.isFinite(Number(dynAbstain))
    ? r4(Math.max(0, Math.min(0.2, Number(dynAbstain))))
    : r4(Math.max(0, Math.min(0.2, num(x.abstainBase, ABSTAIN_BASE))));
  for (const n of names) {
    const w = transitionWeight(prevCat, catOf(n, x.catalog));
    const v = Math.max(0, num(probs[n], 0)) * w + EPS_T * 1e-3;
    raw[n] = v; wsum.v += v;
  }
  const probs87 = {};
  for (const n of names) probs87[n] = r4((1 - abstainP) * (raw[n] / (wsum.v || 1)));
  probs87.__abstain__ = abstainP;

  let chosen87 = String(x.chosen || '');
  if (enabled) {
    // 可重放抽样：直接复用 expression.js 的 hashSeed + mulberry32，不重复实现。
    const rnd = expression.mulberry32(expression.hashSeed(String(x.seed || '87')));
    let r = rnd();
    chosen87 = names[names.length - 1];
    for (const n of Object.keys(probs87)) { if ((r -= num(probs87[n], 0)) < 0) { chosen87 = n; break; } }
  }

  const gap = classifyGap(x.gapRequest, x.catalog);
  const rev = reverseSignals(x.H, x.catalog);
  const iv = interventionRate(x.events, x.now);
  return {
    ok: true, degraded: false, enabled, prevCat, abstainP,
    probs87, chosen87, chosenUnchangedByDefault: !enabled,
    gapClassification: gap, reverseSignals: rev, intervention: iv,
    invariants: { expressionLayerNoZero: true, boundaryLayerUntouched: true, callsDelta: 0,
      gateUntouched: true, verdictUntouched: true },
  };
}

/** 缺标注（可代码重标） vs 缺资产（真空白，进收件箱）。 */
function classifyGap(gapRequest, catalog) {
  if (!gapRequest) return { kind: 'none', needsHost: false };
  const c = catalog || {};
  const real = Array.isArray(c.realNames) ? c.realNames : [];
  const anims = Array.isArray(c.animations) ? c.animations : [];
  const wanted = Array.isArray(gapRequest.wantedSig) ? gapRequest.wantedSig : [];
  // 有未标注但实存的动画 → 缺标注，代码离线重标即可，不麻烦宿主
  const unlabeled = real.filter((n) => !anims.some((a) => (a && a.name) === n || a === n));
  if (unlabeled.length) {
    return { kind: 'mislabel', needsHost: false, candidates: unlabeled.slice(0, 5),
      wantedSig: wanted, action: 'offline-relabel' };
  }
  return { kind: 'missing-asset', needsHost: true, candidates: [],
    wantedSig: wanted, action: 'host-add-webm' };
}

/** 反向信号：某情绪下动画过多却从未被选 / 长期零标注零播放。 */
function reverseSignals(H, catalog) {
  const h = (H && typeof H === 'object') ? H : {};
  const anims = (catalog && Array.isArray(catalog.animations)) ? catalog.animations : [];
  const overSupplied = [], neglected = [];
  for (const label of Object.keys(h)) {
    const counts = h[label] || {};
    const used = Object.keys(counts).filter((k) => num(counts[k], 0) > 0);
    if (anims.length > 8 && used.length === 0) overSupplied.push({ label, reason: 'candidates-unused' });
    else if (used.length && Object.keys(counts).length > used.length * 3) overSupplied.push({ label, reason: 'long-tail-unused' });
    if (!Object.keys(counts).length) neglected.push({ label, reason: 'no-play-history' });
  }
  return { ok: true, overSupplied, neglected, observationOnly: true };
}

/** 宿主干预率：只返回计数，不判定好坏、不含阈值、不触发任何动作。 */
function interventionRate(events, now) {
  const t = num(now, Date.now());
  const list = Array.isArray(events) ? events : [];
  let auto = 0, manual = 0;
  for (const e of list) {
    if (!e) continue;
    // v1.0：宿主干预事件直接计入 manual，不再被「非 play」前置 continue 吞掉导致恒 0。
    if (e.op === 'intervention' || (e.op === 'play' && e.source === 'host')) { manual++; continue; }
    if (e.op === 'play') auto++;
  }
  const total = auto + manual;
  return { ok: true, auto, manual, total, ratio: total ? r4(manual / total) : 0,
    windowMs: 0, thresholds: null, judgement: null, observationOnly: true, at: t };
}

function degradeCases() {
  return [refine(null), refine({ probs: {} }), refine({ probs: { a: 'x' } }),
    classifyGap(null, null), interventionRate(null, 'bad')]
    .every((r) => r && (r.degraded === true || r.ok === true || r.kind === 'none'));
}

module.exports = { EPS_T, ABSTAIN_BASE, TRANS, transitionWeight, refine,
  classifyGap, reverseSignals, interventionRate, degradeCases };
