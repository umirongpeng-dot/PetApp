'use strict';
/**
 * V2.0 · 技能熟练度与迁移（纯代码 / 零模型 / 零云端 / 可重放）
 * 安全边界：只 append-only 写 dir/skills.jsonl，不改生产状态、不碰 relations.M；
 *  熟练度与 delta 全由代码公式计算（模型不写数值）；不自动 commit（directWrite:false）；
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

/** 技能名白名单化：只留中文/字母/数字/空格，截 40 字。 */
function normSkill(skill) {
  const s = String(skill == null ? '' : skill)
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9 ]/g, '').trim().slice(0, 40);
  return s || 'unnamed';
}
function normCue(c) { return String(c == null ? '' : c).trim().slice(0, 60); }
function cueSet(cues) {
  const out = new Set();
  if (Array.isArray(cues)) {
    for (const c of cues) { const v = normCue(c); if (v) out.add(v); }
  } else if (cues && typeof cues === 'object') {
    for (const k of Object.keys(cues)) { const v = normCue(k); if (v) out.add(v); }
  } else {
    const v = normCue(cues); if (v) out.add(v);
  }
  return out;
}
function fileOf(dir) { return path.join(typeof dir === 'string' && dir ? dir : '', 'skills.jsonl'); }
function rows(dir) {
  try {
    return fs.readFileSync(fileOf(dir), 'utf8').split(/\r?\n/).filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch (_) { return null; } })
      .filter(Boolean);
  } catch (_) { return []; }
}
function lastOf(dir, skill) {
  const key = normSkill(skill);
  const rs = rows(dir);
  for (let i = rs.length - 1; i >= 0; i--) if (normSkill(rs[i].skill) === key) return rs[i];
  return null;
}

/**
 * V3.0：EMA(prev,0.15,success?1:0)，n 累加，append-only 落盘。
 * 修复首次饱和：原实现 prev=null 时 conf=target，首次成功即 conf=1、所有技能直接"大师"。
 * 改为贝叶斯先验：先验强度 PRIOR_N=3，先验均值 0.5（既非无知也非全知），
 * conf=(PRIOR_N*0.5 + n_success)/(PRIOR_N + n_total)，随真实成败渐进累积。
 */
const PRIOR_N = 3;
function update(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const skill = normSkill(x.skill);
  const prevRow = lastOf(x.dir, skill);
  const prev = prevRow && Number.isFinite(Number(prevRow.conf)) ? Number(prevRow.conf) : null;
  const nPrev = prevRow ? Math.max(0, Math.floor(num(prevRow.n, 0))) : 0;
  const target = x.success ? 1 : 0;
  // V3.0：从先验起步，首次成功只小幅上升；后续按 EMA 渐进。
  const conf = clamp(prev != null
    ? 0.85 * prev + 0.15 * target
    : (PRIOR_N * 0.5 + target) / (PRIOR_N + 1), 0, 1);
  const n = nPrev + 1;
  try {
    fs.mkdirSync(typeof x.dir === 'string' && x.dir ? x.dir : '.', { recursive: true });
    fs.appendFileSync(fileOf(x.dir), JSON.stringify({
      skill, conf: r4(conf), n, at: num(x.now, Date.now()), success: !!x.success,
    }) + '\n', 'utf8');
  } catch (_) {}
  return { conf: r4(conf), n, callsDelta: 0 };
}

/**
 * V3.0：迁移应取"源技能熟练度 × 线索重叠"，原实现用目标技能 conf（新技能=0）导致迁移永不启动。
 * delta=0.3*jaccard(cuesA,cuesB)*conf(from)，clamp[0,0.3]。
 */
function transfer(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const a = cueSet(x.cuesA);
  const b = cueSet(x.cuesB);
  let inter = 0;
  for (const c of a) if (b.has(c)) inter++;
  const union = a.size + b.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  const source = x.from != null ? x.from : x.to;
  const conf = view({ dir: x.dir, skill: source }).conf;
  return { delta: Number(clamp(0.3 * jaccard * conf, 0, 0.3).toFixed(4)), callsDelta: 0 };
}

function view(input) {
  const x = (input && typeof input === 'object') ? input : {};
  const r = lastOf(x.dir, x.skill);
  if (!r) return { conf: 0, n: 0 };
  return { conf: r4(clamp(num(r.conf, 0), 0, 1)), n: Math.max(0, Math.floor(num(r.n, 0))) };
}

function levelOf(conf) {
  const c = clamp(num(conf, 0), 0, 1);
  return c < 0.3 ? 'novice' : (c < 0.7 ? 'practiced' : 'mastered');
}

module.exports = { update, transfer, view, levelOf, normSkill, cueSet };
