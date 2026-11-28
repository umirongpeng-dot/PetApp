'use strict';

// 班排表调度核心（纯逻辑，不依赖 Electron）
// 规则（2026-11-21 用户定稿 v3）：
//   - 一日作息：早八上课 → 午休2h → 下午课 → 放学自由 → 晚自习 → 就寝
//   - 上课时段细化到每节课：每节 50 分钟上课 + 10 分钟课间
//   - 上课节：宿主可排「固定课」(桌宠不能改) 或标「自由选课」(桌宠自己安排)
//   - 课间10分钟：完全由桌宠自主，宿主无法干涉
//   - 长休息(午休/放学后/就寝)：桌宠自主；宿主仅能强制「睡觉」+ 改就寝时间
//   - 排课按「本地小时」为键，每天循环（像真实课程表）

// v1.0：白名单同时兼容字符串与 {id}/{skillId} 对象，与 gate.listIds 同口径。
const gate = require('./gate');
const ACTION_MIN = 50;
const REST_MIN = 10;
const CYCLE_MIN = ACTION_MIN + REST_MIN; // 60
// v1.0：默认就寝与 insula.DEFAULT_BED 统一为 23:00（1380 分钟）；require 不可用时回落字面量。
let DEFAULT_BEDTIME = 1380;
try { DEFAULT_BEDTIME = Number(require('./insula').DEFAULT_BED) || 1380; } catch (_) { /* 保持 1380 */ }
const SCHOOL_START = 8 * 60;

const DEFAULT_SKILLS = [
  { id: 'idle',    name: '待机发呆', group: 'rest',   cmd: { type: 'anim', name: '待机呼吸休闲' } },
  { id: 'walk',    name: '散步',     group: 'active', cmd: { type: 'anim', name: '螃蟹走路' } },
  { id: 'play',    name: '玩耍',     group: 'active', cmd: { type: 'anim', name: '原地专心玩魔方' } },
  { id: 'eat',     name: '吃东西',   group: 'active', cmd: { type: 'anim', name: '吃大闸蟹' } },
  { id: 'music',   name: '听歌',     group: 'active', cmd: { type: 'anim', name: '小提琴演奏' } },
  { id: 'chat',    name: '碎碎念',   group: 'social', cmd: { type: 'whisper' } },
  { id: 'work',    name: '学习',     group: 'work',   cmd: { type: 'work', level: 2 } },
  { id: 'sleep',   name: '睡觉',     group: 'rest',   cmd: { type: 'sleep' } },
];

function buildSegments(bedtime) {
  return [
    { id: 'morning',     name: '上午课程',       start: 8 * 60,   end: 12 * 60,  kind: 'class' },
    { id: 'noon',        name: '午休 · 自由',    start: 12 * 60,  end: 14 * 60,  kind: 'free' },
    { id: 'afternoon',   name: '下午课程',       start: 14 * 60,  end: 17 * 60,  kind: 'class' },
    { id: 'afterschool', name: '放学 · 自由活动', start: 17 * 60,  end: 19 * 60,  kind: 'free' },
    { id: 'evening',     name: '晚自习',         start: 19 * 60,  end: bedtime,  kind: 'class' },
    { id: 'sleep',       name: '就寝 · 自由',    start: bedtime,  end: SCHOOL_START, kind: 'rest' },
  ];
}

class Schedule {
  constructor(options = {}) {
    this.actionMin = ACTION_MIN;
    this.restMin = REST_MIN;
    this.cycleMin = CYCLE_MIN;
    this.skills = options.skills || DEFAULT_SKILLS.slice();

    this.bedtime = options.bedtime ?? DEFAULT_BEDTIME;
    this.segments = buildSegments(this.bedtime);

    // 排课：{ [本地小时0-23]: {kind:'fixed',skillId} | {kind:'auto'} }，每天循环
    this.lessons = options.lessons || {};
    // 休息段强制睡觉：{ [segmentId]: true }
    this.forcedSleep = options.forcedSleep || {};

    this.preferences = options.preferences || {};
    this.blacklist = options.blacklist || [];
    this.whitelist = options.whitelist || [];
    this.lastUsed = options.lastUsed || {};
    this.recent = options.recent || [];
    // 精力低时「活泼权重 ×0.5」（架构基调 §6）。只压社交/活动组，不动休息/学习。
    this.energyScale = Number(options.energyScale) > 0 ? Number(options.energyScale) : 1;

    this.RECENT_MAX = 5;
    this.now = options.now || (() => Date.now());
    this.rand = options.rand || Math.random;
  }

  localMinute(ts) {
    const d = new Date(ts);
    return d.getHours() * 60 + d.getMinutes();
  }

  hhmm(minutes) {
    const h = Math.floor(minutes / 60) % 24;
    const mm = minutes % 60;
    return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  // 按本地分钟找作息段（segmentAt 的内部实现）
  segmentAtMinute(m) {
    return this.segments.find((s) => {
      if (s.end <= s.start) return m >= s.start || m < s.end; // 跨午夜（就寝）
      return m >= s.start && m < s.end;
    }) || this.segments[0];
  }

  segmentAt(ts = this.now()) {
    return this.segmentAtMinute(this.localMinute(ts));
  }

  // 当前槽：index 为绝对槽号(供新鲜度)，hour 为本地小时(供排课)，phase 分上课/课间
  slotAt(ts = this.now()) {
    const m = this.localMinute(ts);   // v1.0：hour / phase 用本地分钟基准
    // V3.0：index 原为 floor(m/cycleMin)，cycleMin=60 时等于 hour、每天 [0,23] 重置，
    // pickSkill 的新鲜度跨天归零。改用跨天单调的绝对槽号（epoch 分钟）。
    const index = Math.floor(Number(ts) / 60000 / this.cycleMin);
    const hour = Math.floor(m / 60);
    const into = m % 60;
    const phase = into < this.actionMin ? 'action' : 'rest';
    const remain = phase === 'action' ? this.actionMin - into : this.cycleMin - into;
    const seg = this.segmentAtMinute(m);
    return {
      index, hour, phase, into, remainMin: remain, cycleMin: this.cycleMin,
      segment: { id: seg.id, name: seg.name, kind: seg.kind, start: seg.start, end: seg.end },
    };
  }

  skillById(id) {
    return this.skills.find((s) => s.id === id) || null;
  }

  /** 岛叶→行动层接口：只把传入系数钳到 (0,1]；能量<0.3 时由调用方传 0.5 来压活泼组。 */
  setEnergyScale(v) {
    const n = Number(v);
    this.energyScale = Number.isFinite(n) && n > 0 ? Math.min(1, n) : 1;
    return this.energyScale;
  }

  // 某本地小时是否落在上课时段
  isClassHour(hour) {
    const h = Number(hour);
    if (!Number.isInteger(h) || h < 0 || h > 23) return false;
    return this.segmentAtMinute(h * 60 + 1).kind === 'class';
  }

  // 生成一个上课段的所有课节（上课行 + 课间行交替），供 UI 展示
  coursesOf(seg) {
    if (seg.kind !== 'class') return [];
    const out = [];
    let t = seg.start;
    let no = 1;
    while (t < seg.end) {
      const hour = Math.floor(t / 60);
      const courseEnd = Math.min(t + this.actionMin, seg.end);
      const restEnd = Math.min(t + this.cycleMin, seg.end);
      const lesson = this.lessons[hour];
      const skillName = lesson && lesson.kind === 'fixed'
        ? ((this.skillById(lesson.skillId) || {}).name || lesson.skillId) : null;
      out.push({
        no, hour, rest: false, start: this.hhmm(t), end: this.hhmm(courseEnd),
        lesson: lesson ? { ...lesson } : null, skillName,
      });
      if (restEnd > courseEnd) {
        out.push({ no, hour, rest: true, start: this.hhmm(courseEnd), end: this.hhmm(restEnd) });
      }
      t += this.cycleMin;
      no++;
    }
    return out;
  }

  // 某时刻该做什么
  planFor(ts = this.now()) {
    const slot = this.slotAt(ts);
    const seg = slot.segment;

    // 长休息(午休/放学后/就寝)：桌宠自主；宿主可强制睡觉
    if (seg.kind !== 'class') {
      if (this.forcedSleep[seg.id]) {
        return { kind: 'sleep', skill: this.skillById('sleep'), reason: '宿主强制睡觉 · ' + seg.name, slot };
      }
      return { kind: 'free', skill: this.pickSkill(slot.index), reason: seg.name + ' · 桌宠自由', slot };
    }

    // 课间10分钟：完全自主，宿主无法干涉（不查 lessons、不查 forcedSleep）
    if (slot.phase === 'rest') {
      return { kind: 'break', skill: this.pickSkill(slot.index), reason: '课间 · 桌宠自主', slot };
    }

    // 上课节：宿主固定课优先，否则桌宠自主
    const lesson = this.lessons[slot.hour];
    if (lesson && lesson.kind === 'fixed') {
      const skill = this.skillById(lesson.skillId);
      if (skill) return { kind: 'fixed', skill, reason: '宿主固定课 · ' + seg.name, slot };
    }
    return {
      kind: 'auto', skill: this.pickSkill(slot.index), slot,
      reason: (lesson && lesson.kind === 'auto' ? '自由选课' : seg.name + ' · 桌宠自主'),
    };
  }

  // 选课：黑名单硬义务 > 白名单 > 偏好 > 新鲜度 + 最近去重 + 类别冷却
  pickSkill(index = this.slotAt().index) {
    const whiteIds = new Set(gate.listIds(this.whitelist));
    const banned = new Set(this.blacklist.filter((b) => b.kind === 'ban').map((b) => b.skillId));
    const candidates = this.skills.filter((s) => !banned.has(s.id));
    if (!candidates.length) return null;

    const duties = this.blacklist.filter((b) => b.kind === 'duty').map((b) => b.skillId);
    const dutySkill = duties.map((id) => this.skillById(id)).find(Boolean);
    if (dutySkill) return dutySkill;

    const weights = candidates.map((s) => {
      let w = 1;
      if (whiteIds.has(s.id)) w *= 2.2;
      w *= 1 + (Number(this.preferences[s.id]) || 0);
      const last = this.lastUsed[s.id];
      const gap = last == null ? 6 : Math.max(0, index - last);
      w *= Math.min(1, 0.15 + gap * 0.15);
      const ri = this.recent.lastIndexOf(s.id);
      if (ri >= 0) w *= Math.min(1, 0.12 * (this.recent.length - ri));
      const sameGroup = this.recent.slice(-3).filter((id) => {
        const rs = this.skillById(id);
        return rs && rs.group === s.group;
      }).length;
      if (sameGroup > 0) w *= Math.pow(0.5, sameGroup);
      if (this.energyScale < 1 && (s.group === 'social' || s.group === 'active')) w *= this.energyScale;
      return Math.max(w, 0.0001);
    });

    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.rand() * total;
    let pick = candidates[candidates.length - 1];
    for (let i = 0; i < candidates.length; i++) {
      r -= weights[i];
      if (r <= 0) { pick = candidates[i]; break; }
    }
    this.lastUsed[pick.id] = index;
    this.recent.push(pick.id);
    if (this.recent.length > this.RECENT_MAX) this.recent.shift();
    return pick;
  }

  // 宿主给某节课(按本地小时)排课：fixed / auto / clear。课间与休息段不可排。
  setLesson(hour, kind, skillId) {
    if (!this.isClassHour(hour)) return { ok: false, error: '只能给上课节排课，课间与休息时间由桌宠自主' };
    const h = Number(hour);
    if (kind === 'fixed') {
      if (!this.skillById(String(skillId || ''))) return { ok: false, error: '技能不存在' };
      this.lessons[h] = { kind: 'fixed', skillId: String(skillId) };
    } else if (kind === 'auto') {
      this.lessons[h] = { kind: 'auto' };
    } else if (kind === 'clear') {
      delete this.lessons[h];
    } else {
      return { ok: false, error: 'kind 须为 fixed / auto / clear' };
    }
    return { ok: true, hour: h, lesson: this.lessons[h] || null };
  }

  // 宿主对长休息段强制/取消睡觉——宿主在休息时间的唯一主动指令
  setForcedSleep(segmentId, value) {
    const id = String(segmentId || '');
    const seg = this.segments.find((s) => s.id === id);
    if (!seg) return { ok: false, error: '作息段不存在' };
    if (seg.kind === 'class') return { ok: false, error: '上课时段不能强制睡觉' };
    if (value) this.forcedSleep[id] = true;
    else delete this.forcedSleep[id];
    return { ok: true, segmentId: id, forced: Boolean(value) };
  }

  setBedtime(minutes) {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m < 19 * 60 || m >= 24 * 60) {
      return { ok: false, error: '就寝时间须在 19:00–23:59 之间' };
    }
    this.bedtime = m;
    this.segments = buildSegments(m);
    return { ok: true, bedtime: m };
  }

  // UI 作息表：每段带 courses（上课段细化到每节课）
  timetable() {
    return this.segments.map((s) => ({
      id: s.id, name: s.name, kind: s.kind,
      start: this.hhmm(s.start), end: this.hhmm(s.end),
      forcedSleep: Boolean(this.forcedSleep[s.id]),
      courses: this.coursesOf(s),
    }));
  }

  snapshot() {
    return {
      bedtime: this.bedtime,
      lessons: this.lessons,
      forcedSleep: this.forcedSleep,
      preferences: this.preferences,
      blacklist: this.blacklist,
      whitelist: this.whitelist,
      lastUsed: this.lastUsed,
      recent: this.recent,
    };
  }
}

module.exports = { Schedule, DEFAULT_SKILLS, ACTION_MIN, REST_MIN, CYCLE_MIN, DEFAULT_BEDTIME, buildSegments };
