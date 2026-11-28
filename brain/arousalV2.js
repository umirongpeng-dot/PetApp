'use strict';
/**
 * v0.8.2 · 独立唤醒轴（Russell 两轴正交）
 * ------------------------------------------------------------
 * 修 v0.8.1 实证：animHistory 里 V=0 → A=0.3 恒定，因为旧式子
 *   arousal = AROUSAL_BASE + |v|*0.45 + 强词 + 感叹 + mod.arousal
 * 完全由效价推出，(V,A) 实际塌成一维，match/rel 的 A 维是冗余自由度。
 *
 * 本模块给 A 自己的输入通道：新奇性 / 紧迫 / 被打断 / 惊跳，
 * 与 V 正交；双指数衰减（快 20m + 慢 240m）给出「还没完全缓过来」的余韵。
 * 纯函数、零模型、不写任何状态；所有信号由调用方（代码侧）给，可重放。
 */
const AROUSAL_BASE = 0.3;
const FAST_HALF_MIN = 20;
const SLOW_HALF_MIN = 240;
// V1.0 权重和归一到 1.0（原 1.32 会让多信号同开时提前饱和到 1）
const W = Object.freeze({ novelty: 0.26, urgency: 0.23, interruption: 0.17, startle: 0.23, valence: 0.11 });

function clamp(x, lo, hi) { const n = Number(x); return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo)); }
function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }

/** 独立信号 → A ∈ [0,1]。同一 V 下不同信号必须给出不同 A（正交性的行为断言）。 */
function fromSignals(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const v = clamp(x.valence, -1, 1);
  // V3.0：ΣW=1.0 时全信号 raw=1.3 会被 clamp 到 1，ΣW·x≥0.7 即饱和、高端无区分度。
  // 乘 0.7 使满信号恰为 AROUSAL_BASE+0.7=1.0，恢复高端分辨率。
  const raw = AROUSAL_BASE
    + 0.7 * (
      W.novelty * clamp(x.novelty, 0, 1)
      + W.urgency * clamp(x.urgency, 0, 1)
      + W.interruption * clamp(x.interruption, 0, 1)
      + W.startle * clamp(x.startle, 0, 1)
      + W.valence * Math.abs(v)
    );
  return Number(clamp(raw, 0, 1).toFixed(4));
}

/** 双指数衰减：快分量 20m、慢分量 240m，回到 AROUSAL_BASE，不回 0。 */
function decay(prev, now) {
  const p = (prev && typeof prev === 'object') ? prev : null;
  const t = Number(now);
  const at = p && Number.isFinite(Number(p.at)) ? Number(p.at) : t;
  const dtMin = Math.max(0, (t - at) / 60000);
  const a0 = p && Number.isFinite(Number(p.arousal)) ? Number(p.arousal) : AROUSAL_BASE;
  const delta = a0 - AROUSAL_BASE;
  const fast = Math.pow(0.5, dtMin / FAST_HALF_MIN);
  const slow = Math.pow(0.5, dtMin / SLOW_HALF_MIN);
  const a = AROUSAL_BASE + delta * (0.7 * fast + 0.3 * slow);
  return Number(clamp(a, 0, 1).toFixed(4));
}

/** 正交性诊断：给两个同 V、不同信号的输入，A 必须不同。供验收脚本真跑。 */
function independenceProbe(v) {
  const base = fromSignals({ valence: v });
  const lifted = fromSignals({ valence: v, novelty: 1, startle: 0.5 });
  return { base, lifted, orthogonal: Math.abs(lifted - base) > 0.05 };
}

module.exports = {
  AROUSAL_BASE, FAST_HALF_MIN, SLOW_HALF_MIN, W,
  fromSignals, decay, independenceProbe, clamp, num,
};
