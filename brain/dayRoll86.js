'use strict';
/**
 * v0.8.6 · 日结链路归位剩余项（8.4 只做了「发起权归②」，剩下三件在这里）
 * ------------------------------------------------------------
 *  1. 抓取比例可配：8/30/200 与 60/200 原先硬编码在 diaryDream.DEFAULT，
 *     宿主 config.dayRoll 可覆盖，白名单键 + 有界钳制，防止把 8 改成 8e6。
 *  2. kind 配额：按 weightOf 降序之后，fact / journal / dream 各自设占比上限。
 *     否则「今天刚好写了 8 条日记」会把素材清单全占满，梦境与事实被挤掉。
 *  3. 心理活动消费端落盘：8.4 的 consumePsych 只产 line 存进
 *     mindState.psychTrace84（内存），重启即丢、日结留痕没有可审计载体。
 *     这里 append-only 写 psychTrace.jsonl，失败等同什么都没发生。
 *
 * 不改 diaryDream.js 一行（8.4 补丁链原样）、不改③写入语义、不动 /mind
 * dream 后门、不碰在线链与 calls=0。全部纯函数 + append-only。
 */
'use strict';

const fs = require('fs'), path = require('path');
const diaryDream84 = require('./diaryDream');

const TRACE_FILE = 'psychTrace.jsonl';
const RATIO_KEYS = Object.freeze([
  'diaryTopK', 'diaryLongK', 'clipShort', 'clipLong', 'baseP', 'moodGain', 'maxQueue',
]);
const BOUNDS = Object.freeze({
  diaryTopK: [1, 40], diaryLongK: [1, 120], clipShort: [20, 400], clipLong: [40, 1000],
  baseP: [0, 1], moodGain: [0, 1], maxQueue: [1, 3],
});
const DEFAULT_RATIOS = Object.freeze({
  diaryTopK: 8, diaryLongK: 30, clipShort: 60, clipLong: 200,
  baseP: 0.25, moodGain: 0.5, maxQueue: 1,
  // V3.0：原默认 {0.6,0.3,0.2} 和=1.1，归一到和=1。
  kindQuota: Object.freeze({ fact: 0.5455, journal: 0.2727, dream: 0.1818 }),
});

function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, num(x))); }

/** 配置归一化：只认白名单键；kindQuota 必须归一到 1，否则回退默认。被拒键返回给宿主可见。 */
function normalizeRatios(raw) {
  const out = Object.assign({}, DEFAULT_RATIOS);
  out.rejected = [];
  const src = (raw && typeof raw === 'object') ? raw : {};
  for (const k of RATIO_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    const v = Number(src[k]);
    if (!Number.isFinite(v)) { out.rejected.push(k); continue; }
    const b = BOUNDS[k] || [0, 1];
    out[k] = clamp(v, b[0], b[1]);
  }
  const q = src.kindQuota;
  const qKeys = Object.keys(DEFAULT_RATIOS.kindQuota);
  if (q && typeof q === 'object') {
    const clean = {};
    let valid = true, sum = 0;
    for (const k of qKeys) {
      const v = Number(q[k]);
      if (!Number.isFinite(v) || v < 0) { valid = false; break; }
      clean[k] = v; sum += v;
    }
    if (valid && sum > 0) {
      const norm = {};
      for (const k of qKeys) norm[k] = Number((clean[k] / sum).toFixed(4));
      out.kindQuota = norm;                       // 归一到 1
    } else {
      out.rejected.push('kindQuota');             // 不静默：回退默认并上报
    }
  }
  return out;
}

/**
 * kind 配额：降序清单里每个 kind 最多 ceil(k × quota) 条。
 * 地板保证弱势 kind 仍可能入选（万事皆有可能），但不会反客为主。
 */
function applyKindQuota(rows, k, quota) {
  const list = Array.isArray(rows) ? rows : [];
  const q = quota || DEFAULT_RATIOS.kindQuota;
  const caps = {};
  for (const kind of Object.keys(q)) caps[kind] = Math.max(1, Math.ceil(k * q[kind]));
  const used = {}, kept = [], deferred = [];
  for (const r of list) {
    const kind = String((r && r.kind) || 'fact');
    const cap = Object.prototype.hasOwnProperty.call(caps, kind) ? caps[kind] : k;
    if ((used[kind] || 0) < cap) { kept.push(r); used[kind] = (used[kind] || 0) + 1; }
    else deferred.push(r);
  }
  /* ★ 8.6 云端自查 bug#2：首版把 deferred 无条件回填到 k，等于把刚设的
   * 硬上限又拆了（12 条 journal / k=8 / cap=3 → 回填后仍 8 条 journal）。
   * 配额必须是硬上限：deferred 全是「该 kind 已达 cap」的项，不回填；
   * 清单允许少于 k，绝不为了凑数突破 cap。 */
  return { rows: kept.slice(0, k), droppedByQuota: list.length - kept.slice(0, k).length,
    caps, used, hardCap: true };
}

/** append-only 心理留痕；返回结构化结果，绝不改传入 line。 */
function persistPsych(dir, line, opts) {
  const o = opts || {};
  if (!dir || !line || !line.ok) return { ok: false, persisted: false, reason: '无目录或无留痕' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const rec = Object.assign({}, line, {
      at: Number(o.now) || Date.now(),
      brainId: String(o.brainId || 'unknown'),
      layer: 'dayroll-trace-v0.8.6',
    });
    fs.appendFileSync(path.join(dir, TRACE_FILE), JSON.stringify(rec) + '\n', 'utf8');
    return { ok: true, persisted: true, file: TRACE_FILE, bytes: Buffer.byteLength(JSON.stringify(rec) + '\n', 'utf8') };
  } catch (e) { return { ok: false, persisted: false, reason: String((e && e.message) || e) }; }
}

/** ② 离线总入口：先跑 8.4 的发起臂，再补配额、比例、落盘三件。 */
function run(input, opts) {
  const i = input || {}, o = opts || {};
  const ratios = normalizeRatios(o.ratios || (o.config && o.config.dayRoll));
  const now = Number(o.now) || Date.now();
  try {
    const base = diaryDream84.runDayRoll({
      state: i.state, mental: i.mental, mindState: i.mindState, readOut: i.readOut,
      peakToday: i.peakToday, dreamCandidates: i.dreamCandidates,
    }, Object.assign({}, ratios, { now, long: !!o.long, seed: String(o.seed || 'dayroll86') }));
    if (!base.ok) return { ok: false, reason: base.reason, layer: 2, owner: 'thinking' };
    const k = o.long ? ratios.diaryLongK : ratios.diaryTopK;
    const quota = applyKindQuota(base.materials.rows, k, ratios.kindQuota);
    const materials = Object.assign({}, base.materials, {
      rows: quota.rows, k, byKindQuota: true,
      droppedByQuota: quota.droppedByQuota, caps: quota.caps,
      configurable: true,
    });
    const persisted = persistPsych(o.dir, base.psych, { now, brainId: o.brainId });
    /* v0.8.7 情绪形状离线结算：只追加 shape87 字段，既有字段一字不动。
     * 失败等同什么都没发生；不进在线链、不改 verdict、calls 增量恒 0。 */
    let shape87 = { ok: false, reason: '未启用' };
    try {
      const appraiseShape87 = require('./appraiseShape87');
      shape87 = appraiseShape87.settle({
        mentalHistory: (i.mindState && i.mindState.mentalHistory) || (i.history) || [],
        state: i.state, readOut: i.readOut, energy: i.energy, now,
      }, { now, dir: o.dir, brainId: o.brainId || o.seed });
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }
    return {
      ok: true, layer: 2, owner: 'thinking',
      scope: base.scope, materials, diary: base.diary, dream: base.dream,
      psych: base.psych, persisted, ratios, shape87,
      invariants: {
        onlineChainUntouched: true, callsDelta: 0,
        memoryWriteSemanticsUntouched: true, mindDreamBackdoorUntouched: true,
        diaryDreamJsUntouched: true,
      },
    };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e), layer: 2, owner: 'thinking' };
  }
}

module.exports = {
  TRACE_FILE, RATIO_KEYS, BOUNDS, DEFAULT_RATIOS,
  normalizeRatios, applyKindQuota, persistPsych, run,
};
