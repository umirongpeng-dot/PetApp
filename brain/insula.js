'use strict';

/**
 * 岛叶 v0（架构基调 v0.4 §6，已锁）
 *
 * 纪律：**性格调参数，不调数据**。
 * - 数据：lastInteractionTs、wakeTime/bedtime、当前时刻 → 任何性格下完全一致
 * - 参数：无聊增速 r、两条阈值线 t1/t2、精力 floor → 由二级库特质调制
 *
 * 一切状态都是「时间 + 上一次互动 + 参数」的纯函数，不存漂移量：
 * 这样重启不丢、改作息立刻正确、同一输入重复计算完全一致（验证 3/4/5）。
 */

const HOUR_MS = 3600 * 1000;
const MIN_MS = 60 * 1000;
const DEADZONE_MIN = 30;              // 宿主发言后 30 分钟死区：无聊不涨、禁开口
const DEADZONE_HOLD = 0.25;           // 死区内的账面值；死区结束扣掉即归零（§6 原文）

// 无聊增速（每小时）
const R_BASE = 0.12;
const R_STEP = 0.02;
const R_MIN = 0.06;
const R_MAX = 0.20;

// 两条线：想找事 / 想找宿主
const T1_BASE = 0.35;
const T2_BASE = 0.60;
const T_STEP = 0.03;
const T_MIN = 0.2;
const T_MAX = 0.75;
const T1_MAX = 0.65;         // V1.0 t1 上限收紧，与 t2 保持 ≥0.05 区分度

// 精力下限
const FLOOR_BASE = 0.25;
const FLOOR_STEP = 0.025;
const FLOOR_MIN = 0.15;
const FLOOR_MAX = 0.35;

const DEFAULT_WAKE = 420;   // 07:00
const DEFAULT_BED = 1380;   // 23:00

/**
 * 三张常量表：从 traits.js 的 94 项人工挑定，互斥，每个特质只归属一张。
 * 不做名字模糊匹配（§6「特质映射（确定性，纯函数）」）。
 */
const TALKATIVE_SET = [
  'talkative', 'humorous', 'witty', 'playful', 'passionate', 'flamboyant', 'blunt',
  'assertive', 'competitive', 'restless', 'emotional', 'sweet', 'generous', 'warm',
];
const CALM_SET = [
  'calm', 'taciturn', 'reserved', 'stoic', 'steady', 'moderate', 'detached',
  'unhurried', 'patient', 'reflective', 'orderly', 'rigorous', 'aloof', 'pragmatic',
];
const LIVELY_SET = [
  'lively', 'adventurous', 'curious', 'imaginative', 'optimistic', 'quirky',
  'whimsical', 'hasty', 'impatient', 'proud', 'hedonistic', 'carefree',
];

const derived = require('./derived');

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function countIn(set, ids) {
  if (!Array.isArray(ids) || !ids.length) return 0;
  const s = new Set(set);
  return ids.filter((id) => s.has(id)).length;
}

/**
 * 特质 → 岛叶参数。同库同结果（验证 5）。
 * @param {string[]} traitIds 二级库槽位里的特质 id
 */
function paramsFor(traitIds = []) {
  // 主线 B：派生特质由「代码查封闭档位表」折算，模型只做归类，不写数值。
  // 原 trait id 在登记表里查不到 → 增量全 0，旧行为逐字节不变（纯函数保持）。
  const d = derived.countsOf(traitIds);
  const talk = countIn(TALKATIVE_SET, traitIds) + d.talk;
  const calm = countIn(CALM_SET, traitIds) + d.calm;
  const lively = countIn(LIVELY_SET, traitIds) + d.lively;

  const r = clamp(R_BASE + R_STEP * talk - R_STEP * calm, R_MIN, R_MAX);
  // V1.0 t1 上限 T1_MAX=0.65；t2 钳到 ≥t1+0.05，两条线不交叉且保证区分度
  const t1 = clamp(T1_BASE - T_STEP * talk + T_STEP * calm, T_MIN, T1_MAX);
  const t2 = clamp(T2_BASE - T_STEP * talk + T_STEP * calm, t1 + 0.05, T_MAX);
  // 活泼型精力下探更狠（floor 更低），钳到 0.15 不触底（验证 7）
  const floor = clamp(FLOOR_BASE - FLOOR_STEP * lively, FLOOR_MIN, FLOOR_MAX);

  return { r, t1, t2, floor, counts: { talk, calm, lively } };
}

/**
 * 无聊：死区内禁开口；账面值从 0.25 线性衰减到 0，死区结束从 0 按 r 线性上涨。
 * V1.0 修 0.25→0 阶跃：死区末端与续接段同值 0，全程连续。
 * 解析式（不存漂移量），因此「空闲 N 小时」= 互动后 N 小时，含 30min 死区。
 */
function boredomAt(now, lastInteractionTs, params = paramsFor()) {
  const last = Number(lastInteractionTs) || 0;
  const elapsed = Math.max(0, now - last);
  const r = Number(params.r) || R_BASE;
  if (elapsed < DEADZONE_MIN * MIN_MS) {
    // V1.0 死区内线性衰减：elapsed=0 → 0.25，逼近死区末端 → 0，与续接段连续
    const frac = elapsed / (DEADZONE_MIN * MIN_MS);
    return {
      value: DEADZONE_HOLD * (1 - frac), inDeadzone: true, elapsedH: elapsed / HOUR_MS,
      sinceDeadzoneH: 0, r,
    };
  }
  const h = (elapsed - DEADZONE_MIN * MIN_MS) / HOUR_MS;
  return {
    value: clamp(r * h, 0, 1), inDeadzone: false, elapsedH: elapsed / HOUR_MS,
    sinceDeadzoneH: h, r,
  };
}

function normMinute(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return ((Math.round(n) % 1440) + 1440) % 1440;
}

/**
 * 精力：清醒期从起床 1.0 线性降到睡前 floor；睡眠期从 floor 线性回升到 1.0。
 * 跨天统一规则（§6）：bed < wake 时 bed 先 +1440；nowMin < wake 时 +1440。
 */
function energyAt(now, opts = {}) {
  const wake = normMinute(opts.wakeTime, DEFAULT_WAKE);
  let bed = normMinute(opts.bedtime, DEFAULT_BED);
  const floor = clamp(Number(opts.floor) || FLOOR_BASE, FLOOR_MIN, FLOOR_MAX);
  if (bed < wake) bed += 1440; // 例：01:00 睡、07:00 起

  const d = new Date(now);
  const minute = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  const m = minute < wake ? minute + 1440 : minute;

  if (m < bed) {
    const span = Math.max(1, bed - wake);
    const slope = (1 - floor) / span;
    return {
      value: clamp(1 - slope * (m - wake), 0, 1),
      phase: 'awake', floor, wake, bedtime: bed % 1440, slopePerMin: slope,
    };
  }
  // 睡眠期：bed → wake(+1440) 从 floor 回到 1.0；跨天长度兜底 480 分钟
  const sleepLen = ((wake + 1440 - bed) || 480);
  const slope = (1 - floor) / sleepLen;
  return {
    value: clamp(floor + slope * (m - bed), 0, 1),
    phase: 'sleep', floor, wake, bedtime: bed % 1440, slopePerMin: slope,
  };
}

/**
 * 开口速率（次/小时）= 全局安静系数 × 无聊加成 × 精力修正（§6 口径）
 * 性格影响集中在到达速度与阈值，下游从状态派生，不重复乘 sociability。
 */
// V1.0 命名澄清：参数 quietFactor 的真实语义是「活跃系数」——值越大开口越勤
// （speakRate 乘它、whisperInterval 以 GLOBAL_QUIET/q 除它）。公式保持不变，
// 面板请用导出别名 activityFactor 理解/调参，避免按"安静"语义把方向调反。
const GLOBAL_QUIET = 0.6;
function speakRatePerHour({ boredom, energy, quietFactor = GLOBAL_QUIET, params = paramsFor() }) {
  const b = Number(boredom) || 0;
  const e = Number(energy) || 0;
  let rate = Number(quietFactor) || GLOBAL_QUIET;
  if (b > params.t2) rate *= 2.0;
  else if (b > params.t1) rate *= 1.5;
  if (e < 0.3) rate *= 0.5;
  return rate;
}

/** 一次决策周期内的开口概率：rate(次/h) × 决策间隔(h) */
function speakChance(rate, intervalSec) {
  return clamp((Number(rate) || 0) * (Number(intervalSec) || 0) / 3600, 0, 1);
}

/**
 * 碎碎念周期（秒）：完全由性格加权决定，不再由宿主手填。
 * 基准 300s；话多每个 -35%、话少每个 +45%、活泼每个 -15%；
 * V1.0 活跃系数（参数名仍为 quietFactor，默认 0.6）——值越大开口越勤；GLOBAL_QUIET/q。钳到 [60, 1800]。
 */
function whisperIntervalSec(traitIds = [], quietFactor = GLOBAL_QUIET) {
  const p = paramsFor(traitIds);
  const { talk, calm, lively } = p.counts;
  const q = clamp(Number(quietFactor) || GLOBAL_QUIET, 0.1, 4);
  let sec = 300 * (1 - Math.min(0.7, talk * 0.35)) *
    (1 + Math.min(2, calm * 0.45)) *
    (1 - Math.min(0.45, lively * 0.15)) *
    (GLOBAL_QUIET / q);
  return Math.max(60, Math.min(1800, Math.round(sec)));
}

/** 一次性快照，供 UI / 黑板使用 */
function snapshot(now, state = {}, cfg = {}) {
  const p = paramsFor(state.traitIds || []);
  const boredom = boredomAt(now, state.lastInteractionTs, p);
  const energy = energyAt(now, {
    wakeTime: cfg.wakeTime ?? DEFAULT_WAKE,
    bedtime: cfg.bedtime ?? DEFAULT_BED,
    floor: p.floor,
  });
  const rate = speakRatePerHour({ boredom: boredom.value, energy: energy.value, params: p, quietFactor: cfg.quietFactor });
  return {
    params: p, boredom, energy, speakRatePerHour: Number(rate.toFixed(3)),
    deadzoneMin: DEADZONE_MIN,
  };
}

module.exports = {
  HOUR_MS, MIN_MS, DEADZONE_MIN, DEADZONE_HOLD,
  R_BASE, R_STEP, R_MIN, R_MAX,
  T1_BASE, T2_BASE, T_STEP, T_MIN, T_MAX,
  FLOOR_BASE, FLOOR_STEP, FLOOR_MIN, FLOOR_MAX,
  GLOBAL_QUIET,
  // V3.0：activityFactor 旧为固定常量 0.6，无法随实际 quietFactor 变化。
  // 改为标称值常量（保留兼容），真实值请用 quietFactor 参数；新增取值函数。
  activityFactor: GLOBAL_QUIET, activityFactorOf: (q) => clamp(q != null ? q : GLOBAL_QUIET, 0, 1),
  T1_MAX, DEFAULT_WAKE, DEFAULT_BED,
  TALKATIVE_SET, CALM_SET, LIVELY_SET,
  clamp, countIn, paramsFor, boredomAt, energyAt, speakRatePerHour, speakChance, snapshot, whisperIntervalSec,
};
