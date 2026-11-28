'use strict';
/**
 * v1.0 · 内在动机（纯代码 / 零模型 / 可重放）
 * ------------------------------------------------------------
 * compute(input) -> { value, drives, intent, coping, callsDelta:0 }
 *   drives  = { boredom, hunger, curiosity, energy, social }
 *   intent  = { speak, anim, explore }  供 lowerBoundSpeak / U(a) / 好奇心消费
 *
 * value = 内在驱力加权 × coping × (1 - 成本)
 * coping 优先复用 appraiseShape87.copingPotential；取不到时用同式本地实现。
 * 所有输出 clamp[0,1] 并保留 4 位小数；不读 fs、不调模型、不写状态。
 */
const appraise = (() => { try { return require('./appraiseShape87'); } catch (_) { return null; } })();

function num(x, d) { const n = Number(x); return Number.isFinite(n) ? n : (d || 0); }
function clamp(x, lo, hi) { const n = num(x, lo); return n < lo ? lo : (n > hi ? hi : n); }
function clamp01(x) { const n = num(x, 0); return n < 0 ? 0 : (n > 1 ? 1 : n); }
function r4(x) { return Number(clamp01(x).toFixed(4)); }

/** 与 appraiseShape87.copingPotential 同式的本地兜底。 */
function localCoping(energy, support, pastSuccess, intensity) {
  return clamp01(energy * 0.6 + (support ? 0.2 : 0) + pastSuccess * 0.15 - intensity * 0.3);
}

function copingOf(energy, support, pastSuccess, intensity) {
  if (appraise && typeof appraise.copingPotential === 'function') {
    try {
      const r = appraise.copingPotential(
        { intensity },
        { energy, hasSupport: !!support, pastSuccess }
      );
      const v = num(r && r.coping, NaN);
      if (Number.isFinite(v)) return clamp01(v);
    } catch (_) {}
  }
  return localCoping(energy, support, pastSuccess, intensity);
}

function compute(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const segment = String(x.segment || 'free');

  const energy = clamp01(num(x.energy, 0.7));
  const boredom = clamp01(num(x.boredom, 0));
  const hunger = clamp01(num(x.hunger, 0));
  const novelty = clamp01(num(x.novelty, 0));
  // V2.0：warmth 数域 [-3,3]，按域 clamp；clamp01 会把负值误归 0、把 1 以上截平。
  const warmth = clamp(num(x.warmth, 0), -3, 3);
  const inhibition = clamp01(num(x.inhibition, 0));
  const intensity = clamp01(num(x.intensity, 0));
  const confidence = clamp01(num(x.confidence, 0.5));
  const pending = clamp01(num(x.pendingCount, 0) / 5);
  // valence 约定 [-1,1]；arousal [0,1]
  const valence = Math.max(-1, Math.min(1, num(x.valence, 0)));
  const arousal = clamp01(num(x.arousal, 0));

  const support = pending > 0 || warmth > 0.3;
  const pastSuccess = confidence; // 无显式输入时以置信度作既往成功代理
  const coping = copingOf(energy, support, pastSuccess, intensity);

  // V3.0：warmth∈[-3,3] 必须按域归一，否则 -3/-1/0 全塌到 0、2/3 全饱和 1，负段信息全丢。
  const warmth01 = clamp01((clamp(warmth, -3, 3) + 3) / 6);
  const pending01 = clamp01(pending);
  const drives = {
    boredom,
    hunger,
    curiosity: clamp01(novelty * (1 - 0.5 * inhibition) + 0.2 * (1 - energy)),
    energy,
    social: clamp01(pending01 * 0.5 + warmth01 * 0.5),
  };

  // 成本：抑制 / 高强度 / 上课段都会压低动机（不改变绝对否决边界）
  const cost = clamp01(0.25 * inhibition + 0.2 * intensity + (segment === 'class' ? 0.15 : 0));
  const weighted = 0.25 * drives.boredom + 0.18 * drives.hunger + 0.22 * drives.curiosity
    + 0.15 * drives.energy + 0.20 * drives.social;
  const value = clamp01(weighted * coping * (1 - cost));

  const intent = {
    speak: clamp01(coping * (0.4 + 0.6 * drives.social) * (1 - 0.3 * inhibition)
      + Math.max(0, valence) * 0.1),
    anim: clamp01(value * (0.6 + 0.4 * drives.curiosity) * (1 - 0.2 * inhibition)),
    explore: clamp01(drives.curiosity * (0.7 + 0.3 * (1 - energy))
      * (segment === 'free' ? 1 : 0.7) + 0.1 * arousal),
  };

  return {
    value: r4(value),
    drives: {
      boredom: r4(drives.boredom), hunger: r4(drives.hunger),
      curiosity: r4(drives.curiosity), energy: r4(drives.energy), social: r4(drives.social),
    },
    intent: { speak: r4(intent.speak), anim: r4(intent.anim), explore: r4(intent.explore) },
    coping: r4(coping),
    callsDelta: 0,
  };
}

module.exports = { compute, localCoping, copingOf };
