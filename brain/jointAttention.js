'use strict';
/**
 * V2.0 · 心智理论 / 共同注意（纯代码 / 零模型 / 零云端 / 可重放）
 * 安全边界：只写 audit jsonl（dir/jointAttention.jsonl），不改 relations.M、不写生产状态；
 *  所有数值由代码公式从输入信号推出（模型不写数值）；不自动 commit（directWrite:false）；
 *  三名单绝对否决 / ACC 频次 / auditOnly 隔离由上层契约保证，本模块不越权。
 */
const fs = require('fs');
const path = require('path');

function num(x, d) {
  const n = Number(x);
  return Number.isFinite(n) ? n : (Number.isFinite(d) ? d : 0);
}
function clamp(x, lo, hi) { const n = num(x, lo); return n < lo ? lo : (n > hi ? hi : n); }
function r4(x) { return Number(clamp(x, 0, 1).toFixed(4)); }

function writeAudit(dir, row) {
  if (typeof dir !== 'string' || !dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'jointAttention.jsonl'), JSON.stringify(row) + '\n', 'utf8');
  } catch (_) {}
}

/** 共同注意推断：warmth[-3,3]→[0,1]；hostLikely / jointGaze / belief.confidence 全 clamp。 */
function infer(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const about = x.about == null ? null : x.about;
  const hasAbout = Boolean(about);
  const gaze = Boolean(x.gaze);
  const drag = Boolean(x.drag);
  // V3.0：原系数和 1.3 导致饱和、值域仅 [0.5,1]；改为和=1，覆盖 [0,1] 全域。
  const warmth01 = clamp((num(x.warmth, 0) + 3) / 6, 0, 1);
  const hostLikely = clamp(0.2 + 0.5 * warmth01 + 0.3 * (hasAbout ? 1 : 0), 0, 1);
  const jointGaze = gaze && hasAbout ? clamp(hostLikely, 0, 1) : 0;
  const confidence = clamp(
    0.5 + 0.25 * (gaze ? 1 : 0) + 0.15 * (drag ? 1 : 0) + 0.1 * warmth01, 0, 1
  );
  const belief = { about, hostLikely: r4(hostLikely), confidence: r4(confidence) };
  writeAudit(x.dir, {
    at: num(x.now, Date.now()),
    about: about == null ? null : String(about).slice(0, 60),
    gaze, drag, warmth01: r4(warmth01),
    hostLikely: belief.hostLikely, jointGaze: r4(jointGaze), confidence: belief.confidence,
  });
  return { belief, jointGaze: r4(jointGaze), callsDelta: 0 };
}

/** 给 attention.compete 的 jointGaze 通道值，clamp[0,1]。 */
function channel(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const b = (x.belief && typeof x.belief === 'object') ? x.belief : {};
  const hasAbout = Boolean(x.about || b.about);
  if (!x.gaze || !hasAbout) return 0;
  // V3.0：与 infer 的 jointGaze 同式（hostLikely 已覆盖 [0,1]），去掉 0.6 基线抬升。
  return r4(clamp(num(b.hostLikely, 0.5), 0, 1));
}

module.exports = { infer, channel };
