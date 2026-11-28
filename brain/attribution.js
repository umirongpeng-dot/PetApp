'use strict';
/**
 * V2.0 · 在线错误归因 + 原因推断（纯代码 / 零模型 / 零云端 / 可重放）
 * 安全边界：只写 audit jsonl（dir/attribution.jsonl），不改生产状态、不碰 relations.M；
 *  所有数值来自代码常量与输入信号（模型不提供数值）；不自动 commit（directWrite:false）；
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
function r4s(x) { return Number(clamp(x, -1, 1).toFixed(4)); }
function sanitize(v) {
  if (typeof v === 'boolean') return v;
  if (v == null) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return r4s(n);
  return String(v).slice(0, 60);
}

/**
 * V3.0：预测误差。raw=outcome-predicted∈[-1,1]。
 * EMA 半衰修正：原注释称 0.15 学习率≈14d 半衰是错的——0.85^n 半衰仅 ln0.5/ln0.85≈4.27 样本。
 * 要按"日"累积（14d 半衰），需 α_daily≈0.048（0.952^14≈0.5）。
 * 新增可选 alpha（默认 0.048），调用方按日传 prev；majority 用法不变。
 */
const RPE_ALPHA_DEFAULT = 0.048; // V3.0：≈14 日半衰
function rpe(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const raw = clamp(num(x.outcome, 0) - num(x.predicted, 0), -1, 1);
  const prev = x.prev != null && Number.isFinite(Number(x.prev)) ? Number(x.prev) : null;
  const alpha = clamp(num(x.alpha, RPE_ALPHA_DEFAULT), 0.001, 1);
  const ema = prev != null ? clamp((1 - alpha) * prev + alpha * raw, -1, 1) : raw;
  return { raw: Number(raw.toFixed(4)), ema: Number(ema.toFixed(4)), callsDelta: 0 };
}

const FIELD = Object.freeze({
  host: ['hostMessage', 'hostInitiated', 'proactive', 'hostMsg'],
  context: ['schedule', 'scheduled', 'environment', 'class', 'noise'],
  self: ['selfState', 'mood', 'arousal', 'energy', 'valence'],
});

function truth(s, k) {
  const v = s[k];
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 0;
}
function maxOf(s, keys) {
  let m = 0;
  for (const k of keys) { const v = truth(s, k); if (v > m) m = v; }
  return m;
}
function selfScore(s) {
  return Math.max(
    truth(s, 'selfState'), truth(s, 'mood'),
    clamp((truth(s, 'arousal') - 0.5) * 2, 0, 1),
    clamp((1 - truth(s, 'energy') - 0.3) / 0.7, 0, 1),
    clamp(-num(s.valence, 0), 0, 1)
  );
}
// 优先级：host 主动消息 > context 日程/环境 > self 自身状态 > chance
const RULES = [
  { cause: 'host', fields: FIELD.host, score: (s) => maxOf(s, FIELD.host) },
  { cause: 'context', fields: FIELD.context, score: (s) => maxOf(s, FIELD.context) },
  { cause: 'self', fields: FIELD.self, score: selfScore },
];

function writeAudit(dir, row) {
  if (typeof dir !== 'string' || !dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'attribution.jsonl'), JSON.stringify(row) + '\n', 'utf8');
  } catch (_) {}
}

/** 原因判定 + 置信度，只留 audit 痕迹。 */
function attribute(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const s = (x.signals && typeof x.signals === 'object') ? x.signals : {};
  let cause = 'chance', score = 0.2, fields = [];
  for (const r of RULES) {
    const sc = clamp(r.score(s), 0, 1);
    if (sc >= 0.3) { cause = r.cause; score = sc; fields = r.fields.slice(); break; }
  }
  if (cause === 'chance') fields = ['outcome', 'prediction'];
  const confidence = r4(clamp((cause === 'chance' ? 0.2 : 0.5) + 0.5 * score, 0, 1));
  const values = {};
  for (const k of fields) if (s[k] != null) values[k] = sanitize(s[k]);
  const trace = {
    cause,
    matchedFields: fields,
    values,
    outcome: r4s(num(x.outcome, 0)),
    prediction: r4s(num(x.prediction, 0)),
    rpe: rpe({ predicted: x.prediction, outcome: x.outcome }).raw,
  };
  writeAudit(x.dir, { at: num(x.now, Date.now()), cause, confidence, trace });
  return { cause, confidence, trace, callsDelta: 0 };
}

/**
 * V3.0：纯代码映射（供 big5 消费）：host→A / context→C / self→N / chance→O。
 * 修复：固定幅度改为与 RPE 幅度 × 置信度成比例；对齐 persona.applyBig5Delta 语义
 * （persona 约定 delta=RPE×salience 后再乘 η，这里不再重复折减，直接给"RPE×salience"语义的 delta）。
 * 方向由 RPE 符号决定，基线幅度取正值，不再用 cause 自带正负（避免 context 基线为负被二次翻转）。
 */
const AXIS_OF = Object.freeze({ host: 'A', context: 'C', self: 'N', chance: 'O' });
const GAIN_OF = Object.freeze({ host: 1.0, context: 0.7, self: 0.8, chance: 0.35 });
const DELTA_MAX = 0.02;

function causeToAxis(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const cause = String(x.cause || 'chance');
  const axis = AXIS_OF[cause] || 'O';
  const sig = x.signals && typeof x.signals === 'object' ? x.signals : {};
  const r = num(sig.rpe, 0);
  const conf = clamp(num(x.confidence != null ? x.confidence : sig.confidence, 0.5), 0, 1);
  const rpeMag = clamp(Math.abs(r), 0, 1);
  const gain = GAIN_OF[cause] != null ? GAIN_OF[cause] : 0.35;
  const salience = clamp(num(sig.salience, conf), 0, 1);
  // delta = RPE符号 × 幅度 × 增益 × 显著性，上限 0.02（persona 内部再乘 η）
  let delta = (r >= 0 ? 1 : -1) * rpeMag * gain * salience;
  delta = clamp(delta, -DELTA_MAX, DELTA_MAX);
  return { axis, delta: Number(delta.toFixed(4)) };
}

module.exports = { rpe, attribute, causeToAxis };
