'use strict';
/**
 * V2.0 · 双系统快/慢通道（纯代码 / 零模型 / 零云端 / 可重放）
 * 安全边界：只做路径判定 + 进程内习惯化计数；不调模型、不写磁盘、不写生产状态、
 *  不自动 commit（directWrite:false）、不触碰三名单绝对否决与 ACC 频次（由上层负责）。
 *  fast 路径零模型；slow 路径也仅给建议，"是否 askModel" 永远由调用方决定。
 *  所有数值 clamp 并保留 toFixed(4) 风格；callsDelta 恒 0；随机性为零。
 *
 * V2.0 修订要点：
 *  1) floor 是 speak 下限（0/1/2），不是"是否需要慢思考"的门槛。原实现用 floor>=1
 *     判定导致 tick 基线 floor=0.25 时模型永不参与 → 智能退化为模板。已移除该门槛。
 *  2) 习惯化改为进程内 Map（按 dir+key 隔离），不读写 habituation.jsonl。
 *     旧实现把每次判定的审计写入也计入自身计数，形成自我强化，首次即 H=0.2。
 *     进程内计数在重启后清零，符合"睡眠后恢复好奇"的人脑机制。
 *  3) slow 条件：focus==='host' 或 未习惯化(H>=0.8) 或 显著新异(noveltyEff>=0.4) 或 高注意(attWeight>=0.5)。
 */
const path = require('path');

// 进程内习惯化计数：Map<dir|key, {count, at}>。只内存，不落盘。
const _HAB = new Map();

function num(x, d) {
  const n = Number(x);
  return Number.isFinite(n) ? n : (Number.isFinite(d) ? d : 0);
}
function clamp(x, lo, hi, d) { const n = num(x, d != null ? d : lo); return n < lo ? lo : (n > hi ? hi : n); }
function r4(x) { return Number(clamp(x, 0, 1).toFixed(4)); }

/**
 * 快/慢路径判定（V2.0 修订）。
 * floor 保留在签名里仅为兼容，不参与路径判定（它是 speak 下限）。
 */
function decide(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const s = (x.signals && typeof x.signals === 'object') ? x.signals : {};
  const noveltyEff = num(x.noveltyEff != null ? x.noveltyEff : s.novelty, 0);
  const focus = String(x.focus != null ? x.focus : (s.focus || ''));
  const attWeight = num(x.attWeight != null ? x.attWeight : s.attWeight, 0);
  const H = clamp(x.habituationH != null ? x.habituationH : s.habituationH, 0, 1, 1); // 缺省未习惯化

  const slow = focus === 'host'
    || H >= 0.8
    || noveltyEff >= 0.4
    || attWeight >= 0.5;
  if (slow) {
    const why = focus === 'host' ? 'focus=host'
      : attWeight >= 0.5 ? 'attWeight>=0.5'
        : noveltyEff >= 0.4 ? 'noveltyEff>=0.4'
          : 'H>=0.8 未习惯化';
    return { path: 'slow', reason: 'slow: ' + why + '（仅建议，是否 askModel 由调用方决定）', callsDelta: 0 };
  }
  return {
    path: 'fast',
    reason: 'fast: H<0.8 且 noveltyEff<0.4 且 attWeight<0.5 且 focus!=host（已习惯化，零模型）',
    callsDelta: 0,
  };
}

/** key 归一化：去所有空白并截 60 字。 */
function normKey(key) {
  return String(key == null ? '' : key).replace(/\s+/g, '').slice(0, 60);
}

/**
 * 进程内习惯化计数（V2.0：不落盘，避免审计写入污染判定）。
 * H=clamp(1-per*count, 0.2, 1)；count 为窗口内同 key 的累计次数（含本次）。
 */
function habituation(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const key = normKey(x.key);
  const now = num(x.now, Date.now());
  const windowMs = Math.max(1, num(x.windowMs, 86400000));
  const per = clamp(x.per != null ? x.per : 0.2, 0, 1);
  const dir = typeof x.dir === 'string' && x.dir ? x.dir : '__default__';
  const mapKey = dir + '|' + key;

  try {
    let rec = _HAB.get(mapKey);
    // V3.0：严格 24h 窗口——超过窗口重置计数；原实现每次 rec.at=now 实为"距上次<24h"滑动累加，
    // 持续调用下 H 恒触底 0.2，与"睡眠后恢复好奇"语义不符。
    if (!rec || now - rec.firstAt > windowMs || now < rec.at) rec = { count: 0, firstAt: now, at: now };
    rec.at = now;
    // V3.0：返回 count 为"既往暴露次数"（不含本次），首次 H=1 走 slow；
    // 第 4 次既往(count=3) H=0.4 才 fast，符合习惯化渐进。
    const priorCount = rec.count;
    rec.count += 1;
    _HAB.set(mapKey, rec);
    // 防止 Map 无限增长：超过 500 项时清理最旧的一半。
    if (_HAB.size > 500) {
      const sorted = Array.from(_HAB.entries()).sort((a, b) => a[1].at - b[1].at);
      for (const [k] of sorted.slice(0, 250)) _HAB.delete(k);
    }
    return { H: r4(clamp(1 - per * priorCount, 0.2, 1)), count: priorCount, callsDelta: 0 };
  } catch (_) {
    return { H: 1, count: 0, callsDelta: 0 };
  }
}

/** 仅供测试/调试：清空内存习惯化计数。 */
function resetHabituation() { _HAB.clear(); }

module.exports = { decide, habituation, normKey, resetHabituation };
