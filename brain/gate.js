'use strict';

/**
 * 分类闸门 + ACC（架构基调 v0.4 §3/§4/§7，已锁）
 *
 * 分工边界：
 * - 分类闸门：查三名单 → class + 权重修正；黑名单当场否决，**不进模型上下文**
 * - ACC：闸门执行端，只管黑名单表达不了的三件事
 *     ① 频次 / 冷却上限（不记「做过几次」）
 *     ② 免打扰时段（不管时间，读 schedule 三档）
 *     ③ 单 tick 单动作（不约束并发）
 * 内容级 / 对象级 / 语气话题判定全部交黑名单，闸门不做，避免双规则打架。
 */

const MIN_MS = 60 * 1000;
const HOUR_MS = 3600 * 1000;

/** class 权重（白名单软要求 > agent 自主偏好；黑名单硬约束最高，直接 blocked） */
const CLASS_WEIGHT = { black: 0, white: 1.2, grey: 0.7, unknown: 0.8, duty: 1.3 };

function listIds(list) {
  const out = [];
  for (const it of list || []) {
    if (typeof it === 'string') out.push(it);
    else if (it && typeof it === 'object') out.push(String(it.id || it.skillId || ''));
  }
  return out.filter(Boolean);
}

function matchesEntry(entry, intent) {
  if (!entry || typeof entry !== 'object') return false;
  const sid = String(entry.skillId || entry.id || '');
  if (sid && sid === String(intent.skillId || intent.id || '')) return true;
  const txt = String(entry.text || entry.match || '');
  // 单字子串太容易误伤（如「考」命中「思考」）：内容级匹配要求至少 2 字。
  if (txt.length >= 2 && String(intent.text || '').includes(txt)) return true;
  // 内容级黑名单也可直接挂在特质上（人格演化用）
  if (Array.isArray(entry.traits) && intent.traitId && entry.traits.includes(intent.traitId)) return true;
  return false;
}

/**
 * 任何候选意图进入思维层先归类。
 * @returns {{class:'black'|'white'|'grey'|'unknown', blocked:boolean, duty:boolean, weight:number, hit:object|null}}
 */
function classify(intent = {}, lists = {}) {
  const blacklist = lists.blacklist || [];
  const whitelist = lists.whitelist || [];
  const greylist = lists.greylist || [];

  // ① 黑名单：绝对否决 / 绝对要做（硬义务）
  for (const b of blacklist) {
    if (!matchesEntry(b, intent)) continue;
    if (b.kind === 'duty') {
      return { class: 'black', blocked: false, duty: true, weight: CLASS_WEIGHT.duty, hit: b };
    }
    return { class: 'black', blocked: true, duty: false, weight: 0, hit: b };
  }

  // ② 白名单：更想做 + 记忆更易想起（软要求）
  const whiteIds = listIds(whitelist);
  const target = String(intent.skillId || intent.id || '');
  if (target && whiteIds.includes(target)) {
    return { class: 'white', blocked: false, duty: false, weight: CLASS_WEIGHT.white, hit: { id: target } };
  }

  // ③ 灰名单：他律（宿主写入，询问）/ 自律（agent 写入，仅提示）
  for (const g of greylist) {
    if (g && typeof g === 'object' && String(g.id || '') === target) {
      return { class: 'grey', blocked: false, duty: false, weight: CLASS_WEIGHT.grey, hit: g };
    }
  }

  // ④ 未知：首次触发当灰名单处理，用后固化
  return { class: 'unknown', blocked: false, duty: false, weight: CLASS_WEIGHT.unknown, hit: null };
}

/** 免打扰：上课段 = 忙；就寝段 = 静（宿主在睡）。均为 schedule 三档读出来的 */
function scheduleState(scheduler, now = Date.now()) {
  if (!scheduler || typeof scheduler.segmentAt !== 'function') {
    return { busy: false, quiet: false, segment: null };
  }
  let seg;
  try { seg = scheduler.segmentAt(now); } catch { return { busy: false, quiet: false, segment: null }; }
  const busy = seg.kind === 'class';
  const quiet = busy || seg.id === 'sleep';
  return { busy, quiet, segment: { id: seg.id, name: seg.name, kind: seg.kind } };
}

/**
 * ACC 闸门执行端。
 * state 形态（由调用方持久化）：{ speaks: [{at, speak, skill, reason}], lastTickKey: string }
 */
class ACC {
  constructor(opts = {}) {
    // V3.0：显式 0 是合法配置（不主动），旧式 `|| 1` 会吞成默认值。
    this.perHour = Number.isFinite(Number(opts.perHour)) ? Number(opts.perHour) : 1;
    this.selfRepeatMin = Number.isFinite(Number(opts.selfRepeatMin)) ? Number(opts.selfRepeatMin) : 15;
    this.maxLog = 50;
  }

  /** 前置校验：不通过则本轮直接 speak=0，不进模型 */
  allow(speak, skill, now, o = {}) {
    if (!speak) return { ok: true, why: 'none' };
    const st = o.state || { speaks: [] };
    const log = Array.isArray(st.speaks) ? st.speaks : [];

    if (o.quiet) return { ok: false, why: 'quiet', detail: '免打扰时段' };

    if (speak === 2) {
      const recent = log.filter((x) => x.speak === 2 && now - Number(x.at) < HOUR_MS).length;
      if (recent >= this.perHour) return { ok: false, why: 'freq', detail: '本小时已主动找过宿主' };
    }
    if (speak === 1) {
      const same = log.filter((x) => x.speak === 1 && String(x.skill) === String(skill || '')
        && now - Number(x.at) < this.selfRepeatMin * MIN_MS).length;
      if (same > 0) return { ok: false, why: 'repeat', detail: '同类自言自语冷却中' };
    }
    return { ok: true, why: 'pass' };
  }

  /** 单 tick 单动作：同一决策周期只允许一次 */
  tickKey(now) { return String(Math.floor(now / MIN_MS)); }

  record(state, { speak, skill, reason, at }) {
    const st = state || { speaks: [] };
    if (!Array.isArray(st.speaks)) st.speaks = [];
    st.speaks.push({ at, speak, skill: skill || '', reason: reason || '' });
    if (st.speaks.length > this.maxLog) st.speaks = st.speaks.slice(-this.maxLog);
    return st;
  }
}

module.exports = {
  CLASS_WEIGHT, ACC, classify, scheduleState, listIds, matchesEntry,
};
