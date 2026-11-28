'use strict';
/* biliChoose.js — 裁决 v2 修订 + v3 生产校准：类人脑选片
 *                 （显著性 → 注意 → 快/慢双系统 → 可解释 trace）
 *
 * v2 落地：
 *  1.1  drive 不再是装饰：driveGate 低于阈值即便 salience open 也 skip（兑现「降低优先级」注释）。
 *  1.3  overlayTaste()：把 biliMemory.readTaste 的衰减口味覆盖到 bias，供 feedback → 选片闭环。
 *  P0.5 全部输入支持函数型 deps；节律由 loop 侧无聊累积器 + 饱厌期提供。
 *
 * v3 生产校准（准 app 树实测后回写，见《预检与 V3 复验报告》R1/R2）：
 *  R2  DRIVE_MIN 0.35 → 0.2。真实 motivation.compute 典型输出 ~0.252，
 *      按 fallback(0.45) 校准的 0.35 会让 driveGate 在真机恒挡、自主浏览仍为 0；
 *      0.2 同时保证 fallback 0.45 不被误挡。
 *  R1  salienceOf 真实分支不再 clamp01。真实 salience 的 ENTER=1.0 / EXIT=0.9
 *      期望未截断原值（空闲 60min 的真实值 1.905 会被 clamp01 抹成 1.0）；
 *      fallback 分支保留 clamp01 + 0.55/0.30 自有阈值。
 *  阈值归属：ENTER_THRESHOLD 仅描述 fallback 口径；真实实现由 salience.nextOpen 决定，
 *      断言按实现分流，不把任何一套数字焊死。
 *
 * 接进现有 brain 资产（全部防御式探测，缺失即内置确定性降级）：
 *   salience.computeSalience / nextOpen · attention.compete · dualProcess.habituation/decide
 *   motivation.compute · ikigai.compute · jointAttention.infer
 *   biliPick.pickThin/pickFull · biliTaste.bias
 * 纯逻辑、零网络、零账号。
 */
function tryRequire(rel) { try { return require(rel); } catch (_) { return null; } }
const SAL = tryRequire('./salience');
const ATT = tryRequire('./attention');
const DP = tryRequire('./dualProcess');
const MOT = tryRequire('./motivation');
const IKI = tryRequire('./ikigai');
const JA = tryRequire('./jointAttention');
const PICK = tryRequire('./biliPick');
const TASTE = tryRequire('./biliTaste');

const DRIVE_MIN = 0.2;         // v3：按真实 motivation.compute(~0.252) 校准；fallback 0.45 仍不误挡
const ENTER_THRESHOLD = 0.55; // 仅 fallback 公式的进入阈值；真实实现由 salience.nextOpen 决定

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function clamp01(v) { return clamp(num(v, 0), 0, 1); }
function pickNum(o, keys, d) {
  for (const k of keys) if (o && o[k] != null && Number.isFinite(Number(o[k]))) return Number(o[k]);
  return d;
}

/** 口味叠加：traits 为先验，主人反馈为 overlay；去重、限长、不改 persona。 */
function overlayTaste(bias, overlay) {
  const b = Object.assign({}, bias || {});
  const o = overlay || {};
  const merge = (a, x) => {
    const out = (Array.isArray(a) ? a : []).slice();
    for (const v of (Array.isArray(x) ? x : [])) {
      const w = String(v == null ? '' : v).trim().slice(0, 60);
      if (w && !out.includes(w)) out.push(w);
    }
    return out.slice(0, 20);
  };
  b.likes = merge(b.likes, o.likes);
  b.dislikes = merge(b.dislikes, o.dislikes);
  b.overlay = { likes: (Array.isArray(o.likes) ? o.likes : []).slice(),
    dislikes: (Array.isArray(o.dislikes) ? o.dislikes : []).slice() };
  return b;
}

function salienceOf(c) {
  const m = (c && c.mental) || {};
  const input = {
    boredom: clamp01(num(c && c.boredom, 0.2)),
    valence: clamp(num(m.valence, 0), -1, 1),
    novelty: clamp01(num(c && c.novelty, 0.3)),
    whiteHit: !!(c && c.whiteHit),
    busy: !!(c && c.busy),
    t1: 0.35, thetaVal: 0.25,
    attentionWeight: clamp01(num(c && c.attentionWeight, 0.3)),
    jointGaze: clamp01(num(c && c.jointGaze, 0)),
  };
  if (SAL && typeof SAL.computeSalience === 'function') {
    try {
      const s = SAL.computeSalience(input);
      const v = pickNum(s, ['salience', 'value', 'score', 's'], NaN);
      // v3/R1：真实 salience 的 ENTER=1.0 期望未截断原值；clamp01 会把 1.905 压成 1.0，
      // 抹平高无聊信号并制造假阳性。fallback 分支仍在下方自行 clamp01。
      if (Number.isFinite(v)) return { value: v, open: !!(s && s.open),
        source: 'salience', input, raw: true };
    } catch (_) {}
  }
  const v = 0.25 + 0.30 * input.boredom + 0.25 * input.novelty
    + 0.20 * input.attentionWeight + 0.20 * input.jointGaze - (input.busy ? 0.35 : 0);
  return { value: clamp01(v), open: clamp01(v) >= ENTER_THRESHOLD, source: 'fallback', input };
}

function nextOpen(prev, value) {
  if (SAL && typeof SAL.nextOpen === 'function') {
    try { return !!SAL.nextOpen(!!prev, value); } catch (_) {}
  }
  return prev ? value >= 0.30 : value >= ENTER_THRESHOLD;
}

function attentionOf(c, sal) {
  const m = (c && c.mental) || {};
  const sig = {
    hostMessage: !!(c && c.hostFocus),
    valence: clamp(num(m.valence, 0), -1, 1),
    novelty: sal.input.novelty,
    urgency: clamp01(num(c && c.urgency, 0)),
    interruption: clamp01(num(c && c.interruption, 0)),
    whiteHit: !!(c && c.whiteHit),
    boredom: sal.input.boredom,
  };
  if (ATT && typeof ATT.compete === 'function') {
    try {
      const a = ATT.compete(sig);
      const w = (a && (a.weights || a.p || a.softmax || a.channels)) || null;
      if (w && typeof w === 'object') return { weights: w, source: 'attention', signals: sig };
    } catch (_) {}
  }
  return { weights: { novelty: 0.4, valence: 0.2, boredom: 0.2, urgency: 0.1, interruption: 0.1, whiteHit: 0 },
    source: 'fallback', signals: sig };
}

function decidePath(c, att, key) {
  const now = num(c && c.now, Date.now());
  let H = 1;
  if (DP && typeof DP.habituation === 'function') {
    try {
      const h = DP.habituation({ key, now, windowMs: 86400000, per: 0.2, dir: 'bili' });
      H = clamp(num(pickNum(h, ['H', 'h', 'habituation'], 1), 1), 0, 1);
    } catch (_) {}
  }
  const attW = clamp01(pickNum(att.weights, ['attentionWeight', 'attWeight', 'novelty'], 0.3));
  const nov = clamp01(num(c && c.novelty, 0.3));
  let d = null;
  if (DP && typeof DP.decide === 'function') {
    try {
      d = DP.decide({ signals: { focus: c && c.hostFocus ? 'host' : '', novelty: nov,
        attWeight: attW, habituationH: H }, noveltyEff: nov,
        focus: c && c.hostFocus ? 'host' : '', attWeight: attW, habituationH: H });
    } catch (_) {}
  }
  const path = (d && (d.path === 'slow' || d.path === 'fast')) ? d.path
    : (H >= 0.8 || attW >= 0.5 || (c && c.hostFocus) ? 'slow' : 'fast');
  return { path, reason: (d && d.reason) || 'fallback: H/attWeight 阈值', H, attW,
    callsDelta: (d && d.callsDelta) || 0, key };
}

function driveOf(c, mental) {
  const x = {
    segment: (c && c.segment) || 'free',
    energy: num(c && c.energy, 0.7), boredom: num(c && c.boredom, 0.2),
    novelty: num(c && c.novelty, 0.3), warmth: num(c && c.warmth, 0),
    valence: num(mental && mental.valence, 0), arousal: num(mental && mental.arousal, 0.3),
    confidence: 0.6,
  };
  let v = null;
  if (MOT && typeof MOT.compute === 'function') { try { v = MOT.compute(x); } catch (_) {} }
  let ik = null;
  if (IKI && typeof IKI.compute === 'function') {
    try { ik = IKI.compute({ competence: 0.6, belonging: num(x.warmth, 0) / 3 + 0.4, autonomy: 0.7 }); } catch (_) {}
  }
  return {
    motivation: clamp01(num(pickNum(v, ['value', 'drive', 'motivation'], 0.45), 0.45)),
    ikigai: num(ik && ik.value, 0.5),
    source: v ? 'motivation' : 'fallback',
  };
}

function fallbackRank(candidates, bias) {
  const likes = (bias && bias.likes) || [], dislikes = (bias && bias.dislikes) || [];
  const arousal = num(bias && bias.mood && bias.mood.arousal, 0.3);
  return (candidates || []).map((c) => {
    const t = String((c && c.title) || '');
    const hit = (L) => (L || []).filter((w) => w && t.includes(w)).length;
    const like = hit(likes), dis = hit(dislikes);
    const heat = Math.log10(1 + num(c && c.play, 0)) + Math.log10(1 + num(c && c.danmaku, 0)) / 2;
    const pre = like * 2 - dis * 3 + heat * 0.5 + (arousal >= 0.55 ? heat : 0);
    return { candidate: c, pre, why: 'like×2 - dislike×3 + heat' };
  }).sort((a, b) => b.pre - a.pre || String(a.candidate.bvid || '').localeCompare(String(b.candidate.bvid || '')));
}

/**
 * choose({ candidates, persona, mental, tasteOverlay, driveMin, prevOpen, ... })
 * v2 返回新增 driveGate / overlay，open=false 时 trace.skipped 给出真实原因。
 */
function choose(input = {}) {
  const candidates = (Array.isArray(input.candidates) ? input.candidates : []).slice(0, 30);
  const persona = input.persona || null;
  const mental = input.mental || {};
  const c = {
    mental, hostFocus: !!input.hostFocus, busy: !!input.busy, whiteHit: !!input.whiteHit,
    boredom: input.boredom, novelty: input.novelty, urgency: input.urgency,
    interruption: input.interruption, jointGaze: input.jointGaze,
    attentionWeight: input.attentionWeight, segment: input.segment,
    energy: input.energy, warmth: input.warmth, now: num(input.now, Date.now()),
  };
  const fallbacks = [];

  let joint = { jointGaze: clamp01(num(c.jointGaze, 0)), about: input.about || null };
  if (JA && typeof JA.infer === 'function' && input.about) {
    try {
      const j = JA.infer({ about: input.about, gaze: !!input.gaze, drag: !!input.drag,
        warmth: num(c.warmth, 0), now: c.now, dir: input.dir || null });
      joint = { jointGaze: clamp01(num(j && j.jointGaze, joint.jointGaze)), about: input.about,
        hostLikely: num(j && j.belief && j.belief.hostLikely, 0.5) };
    } catch (_) { fallbacks.push('jointAttention'); }
  }
  c.jointGaze = joint.jointGaze;

  const sal = salienceOf(c);
  if (sal.source === 'fallback') fallbacks.push('salience');
  const salOpen = nextOpen(!!input.prevOpen, sal.value);

  // 1.1：动机门控 —— drive 输出第一次拥有消费者
  const drive = driveOf(c, mental);
  const driveMin = clamp01(num(input.driveMin, DRIVE_MIN));
  const driveBlocked = drive.motivation < driveMin;
  const driveGate = { min: driveMin, blocked: driveBlocked, value: drive.motivation };
  const open = salOpen && !driveBlocked;

  const trace = {
    at: c.now, salience: sal.value, salienceSource: sal.source, salOpen, open,
    prevOpen: !!input.prevOpen, drive, driveGate, joint,
    mental: { valence: num(mental.valence, 0), arousal: num(mental.arousal, 0.3), label: String(mental.label || '') },
    fallbacks: fallbacks.slice(),
  };
  if (!open || !candidates.length) {
    trace.skipped = driveBlocked ? 'drive-below-threshold'
      : (!salOpen ? 'salience-below-hysteresis' : 'no-candidates');
    return { ok: true, open: !!open && candidates.length > 0, skipped: trace.skipped,
      salience: sal, attention: null, decision: null, drive, driveGate,
      bias: null, shortlist: [], pick: null, trace, degraded: fallbacks.length > 0 };
  }

  const att = attentionOf(c, sal);
  if (att.source === 'fallback') fallbacks.push('attention');
  const first = candidates[0] || {};
  const dec = decidePath(c, att, String(first.bvid || first.title || 'bili'));
  if (String(dec.reason).indexOf('fallback') === 0) fallbacks.push('dualProcess');

  let bias = null;
  if (TASTE && typeof TASTE.bias === 'function') { try { bias = TASTE.bias(persona, mental); } catch (_) {} }
  if (!bias) {
    fallbacks.push('biliTaste');
    bias = { likes: [], dislikes: [], weights: {}, mood: { arousal: num(mental.arousal, 0.3) }, note: 'fallback' };
  }
  // 1.3：主人反馈 overlay（traits 先验 + 反馈后验）
  bias = overlayTaste(bias, input.tasteOverlay);

  let shortlist = [];
  if (PICK && typeof PICK.pickThin === 'function') {
    try {
      const fast = PICK.pickThin(candidates, persona, mental, { topK: Math.max(1, num(input.topK, 3)) });
      shortlist = (fast && fast.shortlist) || [];
    } catch (_) {}
  }
  if (!shortlist.length) {
    fallbacks.push('biliPick.pickThin');
    shortlist = fallbackRank(candidates, bias).slice(0, Math.max(1, num(input.topK, 3))).map((x) => x.candidate);
  }
  const pick = shortlist[0] || null;

  Object.assign(trace, {
    attention: att.weights, attentionSource: att.source,
    path: dec.path, pathReason: dec.reason, habituationH: dec.H, attWeight: dec.attW, callsDelta: dec.callsDelta,
    tasteNote: bias.note || '', likes: bias.likes || [], dislikes: bias.dislikes || [],
    overlay: bias.overlay || null,
    shortlist: shortlist.map((x) => ({ bvid: x && (x.bvid || x.cvId) || '', title: String((x && x.title) || '').slice(0, 80) })),
    pick: pick ? { bvid: pick.bvid || '', title: String(pick.title || '').slice(0, 80),
      why: dec.path === 'slow' ? '高注意/新奇 → 待慢系统深评' : '口味命中 + 热度快判' } : null,
    fallbacks: fallbacks.slice(),
  });

  return { ok: true, open: true, salience: sal, attention: att, decision: dec, drive, driveGate,
    bias, shortlist, pick, trace, degraded: fallbacks.length > 0 };
}

/** 慢系统：拿到真实六路素材后再审慎重排；overlay 一并透传给 pickFull。 */
function refineWithMaterials(choice, materials, persona, mental, opts = {}) {
  if (!choice || !choice.open || !Array.isArray(materials) || !materials.length) return choice;
  let ranked = null;
  if (PICK && typeof PICK.pickFull === 'function') {
    try {
      const bias = choice.bias || {};
      const r = PICK.pickFull(materials, persona, mental, {
        topN: 1, memoryLikes: opts.likes || bias.likes,
        memoryDislikes: opts.dislikes || bias.dislikes, memorySeen: opts.seen,
      });
      ranked = r && r.ranked;
    } catch (_) {}
  }
  if (!ranked || !ranked.length) {
    return Object.assign({}, choice, { refined: false,
      trace: Object.assign({}, choice.trace, { slow: 'unavailable-degraded-to-fast' }) });
  }
  const top = ranked[0];
  return Object.assign({}, choice, {
    refined: true, refinedPick: top && top.candidate,
    refinedTotal: num(top && top.scored && top.scored.total, 0),
    trace: Object.assign({}, choice.trace, {
      slowRank: ranked.slice(0, 3).map((x) => ({
        bvid: x && x.candidate && x.candidate.bvid || '',
        total: num(x && x.scored && x.scored.total, 0),
        insufficient: !!(x && x.scored && x.scored.insufficient),
      })),
    }),
  });
}

module.exports = { choose, refineWithMaterials, overlayTaste, salienceOf, nextOpen,
  attentionOf, decidePath, driveOf, fallbackRank, DRIVE_MIN, ENTER_THRESHOLD };
