'use strict';
/**
 * v0.8.4 · 日记 / 梦境 / 心理活动 —— 发起权归位②（主线遗漏清单 34 条主体）
 *
 * 实证基线（v0.8.1 真实包扫描）：
 *  · 日记触发/抓取/模型调用/写回调度全在 main.js（④），② 一行没参与；
 *    ③ 只提供写入工具。不是「记忆性自治」，是 ④→③ 跨层直连。
 *  · generateDiaryText 直接读 state.active.slice(0,8)，不按 weightOf 排序；
 *    比例 8/30/200、截断 60/200 全硬编码。
 *  · 日结在 hour>=4 跑，事件分量经一夜 45m 半衰归零 → |v|≈baseline，
 *    「情绪越强越想写」几乎吃不到白天峰值（D1 时序错配）。
 *  · 日结抓 today，packDay 补 yesterday（D2 日期错位）。
 *  · 梦境只在 /mind action='dream' 宿主按钮里调用，正常运行永不做梦；
 *    dreamRecall 的 rng 只用于「抽哪条」而非「做不做梦」。
 *  · 心理活动 M5：expressed 零消费端；markExpressed 只改 mindState.mental，
 *    而 read() 返回的新对象不含该字段 → 不进读数 / hint / buildPrompt。
 *
 * 本模块是 ② 的**离线调度层**：不改在线链、不改③的写入语义、不改变
 * /mind dream 后门，只在 mindDayRoll 里发起。全部纯函数、失败等同什么都没发生。
 */
'use strict';

const DEFAULT = Object.freeze({
  diaryTopK: 8,
  diaryLongK: 30,
  clipShort: 60,
  clipLong: 200,
  baseP: 0.25,
  moodGain: 0.5,
  dreamWeightFloor: 0.15,   // 「万事皆有可能」：加权抽样也保留地板，不归零
});

function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, num(x))); }

/** 可重放伪随机（替代 Math.random；与 expression.js 同族）。 */
function hashSeed(s) {
  let h = 2166136261 >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 抓取排序化：按 weightOf 降序，替代 state.active 数组顺序 slice。
 * 保留来源标注形状（梦境/日记不可当作既成事实）。
 */
function selectDiaryMaterials(state, now, opts) {
  const o = Object.assign({}, DEFAULT, opts || {});
  const k = opts && opts.long ? o.diaryLongK : o.diaryTopK;
  const clip = opts && opts.long ? o.clipLong : o.clipShort;
  const active = (state && Array.isArray(state.active)) ? state.active : [];
  const rows = active
    .filter((e) => e && !e.forgotten && e.kind !== 'auditOnly')
    .map((e) => ({ e, w: num(e.weightOfNow) || num(e.weight) || num(e.initWeight) || 0.5 }))
    .sort((a, b) => b.w - a.w)
    .slice(0, k)
    .map(({ e, w }) => ({
      id: e.id || null,
      text: String(e.text || '').slice(0, clip),
      weight: Number(w.toFixed(4)),
      kind: e.kind || 'fact',
      sourceTag: e.kind === 'dream' ? '【梦境记录·非真实事件】'
        : e.kind === 'journal' ? '【日记·仅你自己知道】' : '',
    }));
  return { ok: true, rows, total: active.length, byWeight: true, k, clip };
}

/**
 * 日记概率：修 D1。取「当日峰值」而非日结时刻已衰减的 |v|。
 * 传 peakToday（由 mentalHistory 当日 max 算出，代码给）；没传才退回当前值。
 */
function shouldWrite(mental, opts) {
  const o = Object.assign({}, DEFAULT, opts || {});
  const cur = Math.abs(num(mental && mental.valence));
  const peak = (opts && Number.isFinite(opts.peakToday))
    ? clamp(Math.abs(opts.peakToday), 0, 1) : cur;
  const v = Math.max(cur, peak);
  const p = clamp(o.baseP + o.moodGain * v, 0, 1);
  const rnd = (opts && Number.isFinite(opts.rngValue)) ? opts.rngValue : null;
  return {
    ok: true,
    p: Number(p.toFixed(4)),
    usedPeak: peak > cur,
    write: rnd === null ? null : rnd < p,   // 不传 rng 就只出概率，不替③做决定
  };
}

/**
 * 日结日期口径：修 D2。凌晨跑时「今天」还没事件 → 素材应取「刚结束那天」。
 */
function dayScope(now, opts) {
  const o = opts || {};
  const hour = new Date(now).getHours();
  const early = hour < 6;
  const d = new Date(now - (early ? 864e5 : 0));
  const key = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')].join('-');
  return { ok: true, dayKey: key, early, packed: early ? 'yesterday' : 'today' };
}

/**
 * 梦境加权：按情绪残留 / 未闭合意图加权，替代 dreamRecall 的均匀随机。
 * 地板保证任何条目 >0（万事皆有可能），但不会让完全不相关的条目夺冠。
 */
function selectDream(candidates, mood, opts) {
  const o = Object.assign({}, DEFAULT, opts || {});
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (!list.length) return { ok: true, picked: null, reason: 'empty', scoredW: [] };
  const v = num(mood && mood.valence);
  const pending = num(mood && mood.M && mood.M.pendingCount);
  /* V2.0：w = dreamWeightFloor(0.15) + closeness*0.8 + closenessV*0.5
   *          + unfinished*0.8 + residual*0.4；closenessV 为 0/1 同号指示。
   * scoredW 同时暴露权重与各分量，供 consolidate.replay 生产消费。 */
  const scored = list.map((e) => {
    const ev = num(e.valence);
    // V1.0：符号敏感，closeness = 1 - min(1, |ev - mood.v|)，不再取绝对值抹掉正负。
    const closeness = 1 - Math.min(1, Math.abs(ev - v));
    const closenessV = (v !== 0 && ev !== 0 && Math.sign(v) === Math.sign(ev)) ? 1 : 0;
    const unfinished = (pending > 0 && e.unclosed) ? 1 : 0;
    const residual = num(e.residual);
    const w = o.dreamWeightFloor + closeness * 0.8 + closenessV * 0.5 +
      unfinished * 0.8 + residual * 0.4;
    return { e, id: e.id || null, w: Number(w.toFixed(4)), weight: Number(w.toFixed(4)),
      closeness: Number(closeness.toFixed(4)), closenessV: closenessV * 0.5,
      unfinished: unfinished * 0.8, residual: Number(residual.toFixed(4)) };
  });
  // V1.0：梦境频次上限（默认 1），按权重无放回抽取，seed 可重放。
  const maxDreams = Math.max(1, Math.floor(num(o.maxDreams) || 1));
  const rng = mulberry32(hashSeed(String(opts && opts.seed || 'dream') + ':' + Math.floor(num(opts && opts.now) / 864e5)));
  const pool = scored.slice(), pickedList = [];
  while (pickedList.length < maxDreams && pool.length) {
    const sum = pool.reduce((s, x) => s + x.w, 0);
    let r = rng() * sum, idx = pool.length - 1;
    for (let k = 0; k < pool.length; k++) { r -= pool[k].w; if (r <= 0) { idx = k; break; } }
    pickedList.push(pool[idx].e); pool.splice(idx, 1);
  }
  return { ok: true, picked: maxDreams === 1 ? pickedList[0] : pickedList, pickedList,
    scored: scored.length, scoredW: scored, weights: scored,
    weighted: true, seedReplayable: true, maxDreams };
}

/**
 * V2.0：把 main.js 传来的 mindState.psychTrace84（consumePsych 留痕）换成
 * consolidate.replay 可直接消费的真实 dream 权重。
 * 公式与 selectDream 完全一致：floor0.15 + closeness*0.8 + closenessV*0.5
 *   + unfinished*0.8 + residual*0.4。
 * 纯函数：不写盘、不改事件、writeBack 恒 false；坏输入降级为空权重。
 */
function dreamWeightsFrom(trace, events, now) {
  const list = Array.isArray(trace) ? trace : [trace];
  let mood = null;
  for (const t of list) {
    if (t && typeof t === 'object' && (t.V != null || t.layer === 'dayroll-trace')) mood = t;
  }
  const at = Number(now) || Date.now();
  const day = new Date(at).toISOString().slice(0, 10);
  const evs = Array.isArray(events) ? events.filter(Boolean) : [];
  if (!mood || !evs.length) return { weights: [], trace: [], mood: null, day, at };
  const v = num(mood.V != null ? mood.V : mood.valence);
  const pending = num(mood.M && mood.M.pendingCount);
  const floor = num(DEFAULT.dreamWeightFloor);
  const weights = [], outTrace = [];
  for (const e of evs) {
    const ev = num(e.valence != null ? e.valence : e.V);
    const closeness = 1 - Math.min(1, Math.abs(ev - v));
    const closenessV = (v !== 0 && ev !== 0 && Math.sign(v) === Math.sign(ev)) ? 1 : 0;
    const unfinished = (pending > 0 && (e.unclosed || e.unfinished || e.pending)) ? 1 : 0;
    const residual = num(e.residual);
    const w = floor + closeness * 0.8 + closenessV * 0.5 +
      unfinished * 0.8 + residual * 0.4;
    const id = e.id != null ? e.id : (e.eventId != null ? e.eventId : null);
    weights.push({ id, e, w: Number(w.toFixed(4)), weight: Number(w.toFixed(4)) });
    outTrace.push({ id, eventId: id, conceptKey: e.conceptKey || null,
      V: Number(v.toFixed(4)), valence: Number(ev.toFixed(4)),
      closeness: Number(closeness.toFixed(4)), closenessV: closenessV * 0.5,
      unfinished: unfinished * 0.8, residual: Number(residual.toFixed(4)),
      weight: Number(w.toFixed(4)), day, at });
  }
  return { weights, trace: outTrace, mood, day, at };
}

/**
 * 心理活动消费端（补 M5）：把 expressed / 子情绪 / cause 写进日结留痕。
 * 只读、只产记录，不改 read() 返回形状、不进 buildPrompt、不进 salience。
 */
function consumePsych(mindState, readOut, opts) {
  const o = opts || {};
  const m = mindState || {};
  const mental = m.mental || {};
  const r = readOut || {};
  const line = {
    ok: true,
    at: num(o.now) || Date.now(),
    expressed: !!mental.expressed,
    cause: mental.cause ? String(mental.cause).slice(0, 60) : null,
    label: r.label || null,
    V: Number(num(r.valence).toFixed(4)),
    A: Number(num(r.arousal).toFixed(4)),
    subEmotion: (r.subEmotion && r.subEmotion.name) || null,
    M: r.M ? { about: r.M.about === '' ? null : (r.M.about || null), pendingCount: num(r.M.pendingCount) } : null,
    // 明确：这是一条留痕，不是新的第三层心境
    layer: 'dayroll-trace',
  };
  return line;
}

/** ② 的离线总入口：只发起、只产结构化结果，写回仍交既有③调用点。
 *  input = 数据（state / mental / mindState / readOut / dreamCandidates / peakToday）
 *  opts  = 行为参数（now / long / seed / baseP ...）
 *  ★ 二者不可混：早期版本误从 opts 取 state，导致离线臂静默空转，
 *    而只查 owner/invariants 的断言照样全绿 —— 由压测 S8 抓出。
 */
function runDayRoll(input, opts) {
  const i = input || {}, o = opts || {};
  const now = num(o.now) || Date.now();
  try {
    const scope = dayScope(now, o);
    const mats = selectDiaryMaterials(i.state, now, o);
    const sw = shouldWrite(i.mental, Object.assign({}, o, { peakToday: i.peakToday }));
    const dream = selectDream(i.dreamCandidates, i.mental, Object.assign({}, o, { now, seed: o.seed }));
    const psych = consumePsych(i.mindState, i.readOut, { now });
    return {
      ok: true, layer: 2, owner: 'thinking',         // ★ 发起权归②
      scope, materials: mats, diary: sw, dream, psych,
      // V1.0：显式声明只发起不写回，写回仍交宿主既有③调用点。
      writeBack: false,
      // 不变式：不碰在线链、不碰 calls=0、不碰③的写入语义、不碰 /mind 后门
      invariants: { onlineChainUntouched: true, callsDelta: 0, memoryWriteSemanticsUntouched: true, writeBack: false },
    };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e), layer: 2, owner: 'thinking' };
  }
}

module.exports = {
  DEFAULT, hashSeed, mulberry32,
  selectDiaryMaterials, shouldWrite, dayScope, selectDream, dreamWeightsFrom, consumePsych, runDayRoll,
};
