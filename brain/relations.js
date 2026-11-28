'use strict';
/**
 * v0.8.1 · M 关系账本（「她惦记你」那一列）
 * ------------------------------------------------------------
 * 纪律（宿主已拍板「做 M」，四条默认口径）：
 *   1. 归中性契约改口：无对象分量仍按 45m/20m 归零；
 *      有对象分量按「闭合事件」销账，不按时间衰减归零。
 *   2. 旧数据不回填：文件不存在 → 空账本，从启用日起算。
 *   3. 边界写死：只记「我们之间」，不记「她关窗后自己在想什么」。
 *      冻结三项（自言自语 / chat 状态对齐 / 持续意图位）不借这次推开。
 *      本模块不导出任何 recall / contextFor / prompt 素材接口。
 *   4. 隐私：append-only jsonl + reset 墓碑（不物理删）；面板只读 + 宿主一键清空；
 *      换脑时旧 brainId 的事件按 KAPPA 降权继承，每条带 brainId。
 *
 * 纯重放：所有状态从事件重算，不藏隐式漂移量。同输入（含账本）同结果。
 */
const fs = require('fs'), path = require('path');
const DD = require('./dataDir');

const FILE = 'relations.jsonl';
const KAPPA = 0.3;                 // 换脑降权继承
const HALF_LIFE_MS = 14 * 24 * 3600 * 1000;
const WARMTH_LAMBDA = 0.15;        // V2.0：warmth 走 EMA λ=0.15，不再无界累加
const WARMTH_MIN = -3, WARMTH_MAX = 3;
const VALID_OPS = new Set(['open', 'interaction', 'closure', 'reset', 'tick']);
const VIEW_CACHE = new Map();      // view 内存快照：文件 mtime/size 失效

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const ema = (prev, target) => clamp(prev * (1 - WARMTH_LAMBDA) + WARMTH_LAMBDA * target, WARMTH_MIN, WARMTH_MAX);

function fileOf(dir) { return path.join(dir || DD.resolveDataDir(), FILE); }

function statKey(dir) {
  try {
    const s = fs.statSync(fileOf(dir));
    return s.mtimeMs + '|' + s.size;
  } catch (_) { return 'none'; }
}

function readEvents(dir) {
  let txt;
  try { txt = fs.readFileSync(fileOf(dir), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const rows = [];
  for (const line of txt.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object' && VALID_OPS.has(r.op)) rows.push(r); }
    catch (_) { /* 坏行跳过，不整表失效 */ }
  }
  return rows;
}

/** append-only 写入。所有写口都走这里，reset 也是追加墓碑而非删文件。 */
function append(row, dir) {
  const p = fileOf(dir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const r = Object.assign({ at: Date.now(), op: 'tick', brainId: 'unknown' }, row || {});
  if (!VALID_OPS.has(r.op)) throw new Error('非法关系事件 op=' + r.op);
  r.at = Number(r.at) || Date.now();
  fs.appendFileSync(p, JSON.stringify(r) + '\n', 'utf8');
  return r;
}

/** 一笔未闭合的惦记。aboutKey 是结构化对象键，不是自由文本。 */
function open(o, dir) {
  return append({
    op: 'open',
    aboutKey: String((o && o.aboutKey) || 'unspecified').slice(0, 60),
    who: String((o && o.who) || 'host').slice(0, 30),
    valence: clamp(Number.isFinite(Number(o && o.valence)) ? Number(o.valence) : 0, -1, 1),
    label: String((o && o.label) || '').slice(0, 20),
    brainId: String((o && o.brainId) || 'unknown'),
    at: (o && o.at) || Date.now(),
  }, dir);
}

/** 宿主回应：这不是销账，只是「接住了」；销账要显式 closure。 */
function interaction(o, dir) {
  const row = {
    op: 'interaction',
    who: String((o && o.who) || 'host').slice(0, 30),
    valence: clamp(Number.isFinite(Number(o && o.valence)) ? Number(o.valence) : 0, -1, 1),
    brainId: String((o && o.brainId) || 'unknown'),
    at: (o && o.at) || Date.now(),
  };
  // 可选：宿主回应围绕什么话题；不传则旧账本形状不变
  if (o && o.aboutKey != null && String(o.aboutKey).trim()) {
    row.aboutKey = String(o.aboutKey).slice(0, 60);
  }
  return append(row, dir);
}

/** 闭合事件：唯一能让有对象分量归零的东西。 */
function close(o, dir) {
  return append({
    op: 'closure',
    aboutKey: String((o && o.aboutKey) || 'unspecified').slice(0, 60),
    brainId: String((o && o.brainId) || 'unknown'),
    at: (o && o.at) || Date.now(),
  }, dir);
}

/** 宿主一键清空：默认追加墓碑（可重放、可恢复）；opts.physical=true 才真删文件。 */
function clear(o, dir) {
  if (o && o.physical === true) {
    const p = fileOf(dir);
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
      VIEW_CACHE.clear();
      return { ok: true, op: 'reset', physical: true, brainId: String(o.brainId || 'unknown'),
        at: Number(o.at) || Date.now() };
    } catch (e) {
      return { ok: false, op: 'reset', physical: true, reason: String((e && e.message) || e) };
    }
  }
  return append({ op: 'reset', brainId: String((o && o.brainId) || 'unknown'), at: (o && o.at) || Date.now() }, dir);
}

/** 日结：只读统计，不自动销账、不写事件（避免账本每天膨胀）。 */
function settle(o) {
  return view(o || {});
}

/**
 * 重放 → 聚合。返回形状稳定，任何异常都退回空视图（逐条等同「什么都没发生」）。
 * V2.0 生产契约：M = { about, pendingCount, warmth, sinceLastTalkMs, unresponded }
 *  · warmth 走 EMA λ=0.15，clamp 到 [-3,3]；顶层 warmth 与 M.warmth 同源。
 *  · pendingCount = 未闭合 open 的 aboutKey 去重数；about 取最久未闭合的 aboutKey
 *    派生（不再写死），无 pending 时为 null。
 *  · think.js:139-198 直接读 rv.M 消费 warmth / pendingCount / about，无需改 think。
 */
function view(o) {
  const x = o || {};
  const now = Number(x.now) || Date.now();
  const brainId = String(x.brainId || 'unknown');
  // 内存快照：同 now + 同文件 mtime/size 直接复用，文件一变即失效
  const st = statKey(x.dir);
  const ck = fileOf(x.dir) + '|' + brainId + '|' + now + '|' + st;
  const hit = VIEW_CACHE.get(ck);
  if (hit) return hit;
  const empty = {
    ok: true, enabled: true, pending: [], pendingCount: 0, warmth: 0,
    sinceLastTalkMs: null, unresponded: 0, brainId,
    M: { about: null, pendingCount: 0, warmth: 0, sinceLastTalkMs: null, unresponded: 0 },
    events: 0, note: '从启用日起算，旧数据不回填',
  };
  let rows;
  try { rows = readEvents(x.dir); } catch (_) { return Object.assign({}, empty, { enabled: false }); }

  // reset 墓碑：只保留最后一条 reset 之后的事件
  let lastReset = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].op === 'reset') { lastReset = i; break; }
  const live = lastReset >= 0 ? rows.slice(lastReset + 1) : rows;

  const opened = new Map();     // aboutKey -> 最近一次 open
  const closed = new Set();
  let lastInteraction = null, lastGoodTalk = null, unresponded = 0, warmth = 0;

  for (const r of live) {
    /* v0.8.3 */
    // unknown = 出厂前攒下的无版本旧账，跨脑不降权（否则 8.3 一旦落真
    // brainId，这批 animHistory / relations 记录会一夜之间被误判成旧脑）。
    const rid = String(r.brainId || 'unknown');
    const w = (rid === 'unknown' || rid === brainId) ? 1 : KAPPA;
    const age = Math.max(0, now - (Number(r.at) || now));
    const decay = Math.pow(0.5, age / HALF_LIFE_MS);
    if (r.op === 'open') {
      opened.set(r.aboutKey, r);
      closed.delete(r.aboutKey);
      unresponded += 1; // 挂账即未接住：原实现只有递减，永远归零
      // V3.0：挂账 valence 必须带符号，否则负性互动也抬高 warmth（关系温度只升不降）。
      const rv = Number(r.valence) || 0;
      const rvSigned = Math.max(-1, Math.min(1, Number.isFinite(rv) ? rv : 0)); // V3.0
      const target = rvSigned * decay * (0.4 + 0.6 * Math.abs(rvSigned));
      warmth = ema(warmth, w * target);
    } else if (r.op === 'closure') {
      closed.add(r.aboutKey);
      opened.delete(r.aboutKey);
    } else if (r.op === 'interaction') {
      lastInteraction = Number(r.at) || now;
      const v = Number(r.valence) || 0;
      if (v >= 0) lastGoodTalk = lastInteraction;
      unresponded = Math.max(0, unresponded - 1);
      warmth = ema(warmth, w * decay * (0.2 + 0.3 * v));
    }
  }

  const pending = [];
  for (const [k, r] of opened) {
    if (closed.has(k)) continue;
    pending.push({ aboutKey: k, who: r.who, label: r.label, sinceMs: Math.max(0, now - (Number(r.at) || now)) });
  }
  pending.sort((a, b) => b.sinceMs - a.sinceMs);
  const about = pending.length ? pending[0].aboutKey : null;
  const M = {
    about,
    pendingCount: pending.length,
    warmth: +Math.max(-3, Math.min(3, warmth)).toFixed(4),
    sinceLastTalkMs: lastInteraction == null ? null : Math.max(0, now - lastInteraction),
    unresponded,
  };
  const result = {
    ok: true, enabled: true, pending: pending.slice(0, 12), pendingCount: pending.length,
    warmth: M.warmth, sinceLastTalkMs: M.sinceLastTalkMs, unresponded, brainId,
    lastGoodTalk, M, events: live.length, note: '从启用日起算，旧数据不回填',
  };
  if (VIEW_CACHE.size > 64) VIEW_CACHE.clear();
  VIEW_CACHE.set(ck, result);
  return result;
}

module.exports = { FILE, KAPPA, HALF_LIFE_MS, fileOf, readEvents, append, open, interaction, close, clear, settle, view };
