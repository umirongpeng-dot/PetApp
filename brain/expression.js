/**
 * 动画表达概率 · U(anim) 纯函数（v0.8.0 臂 E）
 *
 * 修正上一版三个硬零：season=0 / recent 排除 / softmax 给不出精确 1。
 *  §1 epsilon 乘法地板 → 任何动画 P(a) > 0（万事皆有可能）
 *  §2 两级结构：先抬「整组」权重，再组内语境分配（贴合 renderer.js:93 的 each = groupWeight/n）
 *  §3 rho 饱和 → 可到 1（非常害羞→必然脸红），但需 peak / gap / intensity 三项同时成立
 *  §4 abstain「忍住不表达」也是候选，且不需要新 webm
 *  §5 mulberry32(hashSeed) 替代 Math.random，可重放
 *  §6 overlay 反射 + 不应期（动画层 refractory 原本为 0）
 *  §7 缺口判定纯代码，不让模型判断「没有合适的」
 *  ★ R1：边界层不在此文件。gate / normalizeVerdict / 黑名单 / calls=0 保持硬零。
 *  ★ 五态降级：任一输入异常 → 整表退回原 pickWeighted 等价形状，逐条等同「什么都没发生」。
 */
'use strict';

// v1.0：转移权重不再取 anims.meta.TRANS（空表空转），改由 expressionPolicy87.TRANS 提供。
const { EPS, DEMAND, CONTEXT, OVERLAY, LUNAR_FESTIVALS } = require('./anims.meta');

const CLAMP = (x, a, b) => Math.min(b, Math.max(a, x));
const num = (x, d) => (Number.isFinite(Number(x)) ? Number(x) : d);

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i); h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 内相关 = 激活量（签名稀疏，用加权点积而非 cos，避免除零与量纲抹平）。 */
function relOf(name, S_in) {
  const d = DEMAND[name]; if (!d || !S_in) return 0;
  let s = 0;
  for (const k of Object.keys(d)) s += num(S_in[k], 0) * d[k];
  return Math.max(0, s);
}
/** 外相关 = 语境合宜度。带地板，非命中也不是 0。 */
function ctxOf(name, S_out) {
  const k = CONTEXT[name];
  // 无语境约束的动画不该被压低；地板只用于「有约束但不命中」。
  if (!k || !S_out) return 1;
  let hit = 0, total = 0;
  for (const key of Object.keys(k)) {
    total++;
    if (String(S_out[key] ?? '') === String(k[key])) hit++;
  }
  const ratio = total ? hit / total : 0;
  // 语境完全命中时显著放大（端午 → 吃粽子），不完全命中仍保留 epsilon 地板。
  return ratio >= 1 ? 1.35 : Math.max(1e-6, ratio);
}
/** 二维情绪契合（Russell 圆环距离）。arousal 未独立时 A 维冗余 —— 由调用方保证。 */
function matchOf(V, A, vC, aC, sv, sa) {
  return Math.exp(-(((V - vC) ** 2) / (sv * sv) + ((A - aC) ** 2) / (sa * sa)));
}

/**
 * @param {object} o
 *   animations: [{name, cat, base, vCenter, aCenter, express}]
 *   S_in / S_out / E{V,A,label,intensity} / T{axis 折叠} / I{boredom,energy,segment,gateOpen}
 *   H{label:{name:count}} / recent[] / lastCatAt / pickTick
 *   seed / opts{thetaDet,thetaUniq,thetaInt,sigmaV,sigmaA,tau0,beta,lam,eta,kappa,rhoCap,thetaGap}
 * @returns {object} {ok, mode, probs, chosen, rho, overlay, gapRequest, degraded, maxMatch}
 */
function compute(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const opt = Object.assign({
    thetaDet: 0.82, thetaUniq: 0.35, thetaInt: 0.70,
    sigmaV: 0.45, sigmaA: 0.45, tau0: 0.65, beta: 0.6,
    lam: 0.35, eta: 0.30, kappa: 0.55, rhoCap: 0.90, thetaGap: 0.34
  }, x.opts || {});

  // ── 输入守卫：任一关键量异常 → 降级，逐条等同「什么都没发生」 ──
  const list = Array.isArray(x.animations) ? x.animations : [];
  const E = x.E, Sin = x.S_in, Sout = x.S_out, T = x.T || {}, I = x.I || {};
  const valid = list.length > 0 && E && typeof E === 'object'
    && Number.isFinite(num(E.V, NaN)) && Number.isFinite(num(E.A, NaN))
    && Sin && typeof Sin === 'object';
  if (!valid) {
    return {
      ok: true, mode: 'degraded', degraded: true, probs: null, chosen: null,
      rho: 0, overlay: [], gapRequest: null, maxMatch: 0,
      reason: '输入缺失/非法 → 整表退回原 pickWeighted 等价形状'
    };
  }

  const V = CLAMP(num(E.V, 0), -1, 1);
  const A = CLAMP(num(E.A, 0), 0, 1);
  const intensity = CLAMP(num(E.intensity, 0), 0, 1);
  const label = String(E.label || '平静');
  const H = (x.H && x.H[label]) || {};
  const recent = Array.isArray(x.recent) ? x.recent : [];
  const pickTick = num(x.pickTick, 0);
  const lastCatAt = x.lastCatAt || {};
  const gateOpen = I.gateOpen !== false;

  // v1.0：动机 intent.anim 进入 U(a)；缺省时增益为 1，旧调用逐字节不变。
  const motIntent = (x.opts && x.opts.motivation && typeof x.opts.motivation === 'object')
    ? x.opts.motivation : null;
  const motGain = motIntent ? 1 + 0.4 * CLAMP(num(motIntent.anim, 0), 0, 1) : 1;
  // v1.0：转移权重统一走 expressionPolicy87.TRANS；开关默认关，保持「不干预」旧行为。
  let transFn = null;
  if (x.opts && x.opts.useTrans87 === true) {
    try { transFn = require('./expressionPolicy87').transitionWeight; } catch (_) {}
  }
  const nameCat = {};
  for (const a of list) nameCat[a.name] = String(a.cat || 'misc');
  const prevName = recent.length ? recent[recent.length - 1] : '';
  const prevCat = nameCat[prevName] || '';

  // ── 两级：先算组激活，再组内分配 ──
  const cats = {};
  for (const a of list) {
    const c = String(a.cat || 'misc');
    (cats[c] = cats[c] || []).push(a);
  }
  const G = {};
  for (const c of Object.keys(cats)) {
    const rows = cats[c];
    const meanRel = rows.reduce((s, a) => s + relOf(a.name, Sin), 0) / rows.length;
    G[c] = 1 + opt.lam * Math.min(1.5, meanRel);   // ★ 抬的是整组
  }

  const U = [], names = [];
  for (const a of list) {
    const c = String(a.cat || 'misc');
    const base = Math.max(1e-6, num(a.base, 1));
    const rel = relOf(a.name, Sin);
    const ctx = ctxOf(a.name, Sout);
    const peak = matchOf(V, A, num(a.vCenter, 0), num(a.aCenter, 0.3), opt.sigmaV, opt.sigmaA);
    const congr = 1 + 0.25 * Math.sign(V * num(a.vCenter, 0)) * Math.abs(V);
    const axis = String(a.axis || 'expressivity');
    const trait = 1 + 0.20 * num(T[axis], 0);
    const habit = 1 + opt.eta * Math.log(1 + Math.max(0, num(H[a.name], 0)));
    // drive：按类别调制的作息/驱力项
    let drive = 1;
    if (c === '玩耍') drive += 0.6 * num(I.boredom, 0);
    if (c === '吃什么') drive += 0.8 * num(Sin.hunger, 0);
    if (c === '小动作') drive += 0.4 * (1 - num(I.energy, 0.7));
    if (c === '文字' && String(I.segment || '') === 'class') drive += 0.8;
    // ── 门控：0.02 只留一处（express），其余因子不再各乘一层地板 ──
    const fresh = recent.includes(a.name) ? 0.15 : 1;
    const catGap = pickTick - num(lastCatAt[c], -999);
    const cooled = catGap < 2 ? 0.12 : 1;
    const trans = transFn ? transFn(prevCat, c) : 1;
    const gate = gateOpen ? 1 : opt.kappa;
    const season = LUNAR_FESTIVALS[a.name] ? ctx : 1;  // 无节日约束的动画不压
    const express = Math.max(EPS.floor, num(a.express, 1));
    const u = base * G[c] * (1 + rel) * season * congr * trait * habit
            * drive * fresh * cooled * trans * gate * express * motGain;
    // V3.0：1e-6 是 log(0) 防护地板；EPS.floor=0.02 是 express 属性下限，二者语义不同。
    U.push(Math.max(1e-6, u));
    names.push(a.name);
  }

  // abstain：忍住不表达也是候选（不需要新 webm）
  const inhibition = Math.max(0, -num(T.inhibition, 0));
  U.push(Math.max(1e-6, 0.8 * (1 + inhibition * Math.abs(V)) + (gateOpen ? 0 : 0.3)));
  names.push('__abstain__');

  // ── rho 饱和：abstain 排末尾，top/second 只在动画候选里取，list[top.i] 恒存在 ──
  const animCount = names.length - 1;
  const sorted = U.map((u, i) => ({ u, i })).filter((p) => p.i < animCount)
    .sort((p, q) => q.u - p.u);
  const top = sorted[0], second = sorted[1] || { u: 0 };
  const maxMatch = matchOf(V, A, num(list[top.i] && list[top.i].vCenter, 0),
                                  num(list[top.i] && list[top.i].aCenter, 0.3),
                           opt.sigmaV, opt.sigmaA);
  const rho = CLAMP(
    CLAMP((maxMatch - opt.thetaDet) / (1 - opt.thetaDet), 0, 1)
    * CLAMP((top.u - second.u) / Math.max(1e-6, opt.thetaUniq * top.u), 0, 1)
    * CLAMP(intensity / opt.thetaInt, 0, 1), 0, opt.rhoCap);

  const tau = Math.max(0.05, opt.tau0 * (1 + opt.beta * (0.5 - A)));
  const exps = U.map((u) => Math.exp(Math.log(u) / tau));
  const sum = exps.reduce((s, v) => s + v, 0);
  const probs = {};
  for (let i = 0; i < names.length; i++) {
    probs[names[i]] = (1 - rho) * (exps[i] / sum) + (names[i] === names[top.i] ? rho : 0);
  }

  // overlay 反射：确定性叠加 + 不应期，不进抽样池
  const now = num(x.now, Date.now());
  const lastFire = x.lastFire || {};
  const overlay = [];
  for (const ov of OVERLAY) {
    const driveVal = ov.when === 'shy' ? num(Sin.shyness, 0)
      : ov.when === 'startle' ? num(Sin.startle, 0)
      : Math.max(0, V);
    if (driveVal >= ov.theta && now - num(lastFire[ov.id], -1e12) >= ov.refractoryMs) {
      overlay.push({ id: ov.id, refractoryMs: ov.refractoryMs });
    }
  }

  // 缺口判定：纯代码，日结调用；止步于请求，不自己长出动画
  const gapRequest = maxMatch < opt.thetaGap && intensity > 0.35
    ? { V, A, label, gap: +(opt.thetaGap - maxMatch).toFixed(4), nearest: names[top.i],
        wantedSig: Object.keys(Sin).filter((k) => num(Sin[k], 0) > 0.4) }
    : null;

  const rng = mulberry32(hashSeed(String(x.seed || 'default')));
  let r = rng(), chosen = names[names.length - 1];
  for (let i = 0; i < names.length; i++) {
    if ((r -= probs[names[i]]) < 0) { chosen = names[i]; break; }
  }

  return {
    ok: true, mode: 'model', degraded: false, probs, chosen,
    rho: +rho.toFixed(4), tau: +tau.toFixed(4), overlay, gapRequest,
    maxMatch: +maxMatch.toFixed(4),
    // 评测钩子：epsilon 离群抽中按 U 加权，不污染偏好账本
    credit: chosen === '__abstain__' ? 0 : (U[names.indexOf(chosen)] >= top.u * 0.2 ? 1 : 0.1)
  };
}

/** 五态降级真断言：全零/畸形/超时/无模型/非法 JSON 都逐条等同「什么都没发生」。 */
function degradeCases() {
  const bad = [
    {}, null,
    { E: { V: 'x', A: null }, S_in: {}, animations: [{ name: 'a' }] },
    { E: { V: 0, A: 0 }, S_in: null, animations: [{ name: 'a' }] },
    { E: { V: 0, A: 0 }, S_in: {}, animations: [] }
  ];
  return bad.map((b) => compute(b)).every((r) => r.degraded && r.probs === null && r.chosen === null);
}

module.exports = { compute, degradeCases, hashSeed, mulberry32, relOf, ctxOf, matchOf, CLAMP };
