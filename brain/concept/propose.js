'use strict';
/** 离线归纳 v3 · 主干重写
 *  契约引用：2-1 / 2-2 / C-3 / 第 6 条 / 4-1 / 2-7 / 第 11 条 / P13-R / P15a-R / P14-R3 / 5-2。
 *  边界：模型结果只进 modelTrace（P15a 咨询版），不落 proposal、不改写 all。
 *  模型 confidence 不参与任何判据（5-2 定稿）。
 *  本批不含 P4 完整 revision / P12 cluster 执行端 / P15b 并列版（下一轮完整包）。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const S = require('./safety');
const { autoName } = require('./naming');
const { ask, shouldAsk } = require('./question');
const { resolve, tracePath, outboundAllowed, loadCfg } = require('./modelChannel');
const CLU = require('./cluster');
const REV = require('./revision');

const SCHEMA_VERSION = 3;
// 阈值集中、给默认值、可经 cfg 覆盖（避免「拍脑袋常量」）
const CFG = { MIN_POSITIVE:3, MIN_DAYS:2, MIN_CONFIDENCE:0.5,
  FREQ_RATIO:0.5, SMOOTH:1, CONTRADICTION_WEIGHT:2, SUPPORT_K:3 };
const dayKey = (ts) => { const d = new Date(ts), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); };
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rdJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); }
  catch (_) { return []; } };
function readEvents(dir) {
  const evDir = path.join(dir, 'events'); if (!fs.existsSync(evDir)) return [];
  const out = [];
  for (const f of fs.readdirSync(evDir).sort())
    if (f.endsWith('.jsonl')) rdJsonl(path.join(evDir, f)).forEach((e) => out.push(e));
  return out;
}
/** P6 / C-10：正例、非重叠反例、矛盾集三者分开；带平滑的证据比 × 样本充分度。 */
function evidenceStats(g, k) {
  // R2-1：cues 约定为关键词标量数组（契约 §七 B-3）。对象/null 元素一律跳过，
  // 否则对象会进 positive、JSON 序列化成 [object Object]，且可能携带原文出站。
  const cueList = (e) => (Array.isArray(e.cues) ? e.cues : [])
    .filter((c) => c !== null && c !== undefined && typeof c !== 'object')
    .map((c) => String(c));
  // C-10：answer-confirm 的 confirmWeight 真正参与加权计数，缺省权重 1。
  const weightOf = (e) => {
    if (e && e.evidenceKind === 'answer-confirm') {
      const w = Number(e.confirmWeight);
      return Number.isFinite(w) && w > 0 ? w : 1;
    }
    return 1;
  };
  const freq = new Map();
  for (const e of g.names) {
    const w = weightOf(e);
    for (const c of cueList(e)) freq.set(c, (freq.get(c) || 0) + w);
  }
  const threshold = Math.max(1, Math.ceil(g.names.length * k.FREQ_RATIO));
  const positive = [...freq.entries()].filter(([, n]) => n >= threshold).map(([c]) => c).sort();
  const negAll = new Set();
  for (const e of g.counters) for (const c of cueList(e)) negAll.add(c);
  const contradiction = [...negAll].filter((c) => positive.includes(c)).sort();
  const negative = [...negAll].filter((c) => !positive.includes(c)).sort();
  const a = positive.length, b = negative.length, d = contradiction.length, n = g.names.length;
  const ratio = (a + k.SMOOTH) / (a + b + k.CONTRADICTION_WEIGHT * d + k.SMOOTH);
  const support = n / (n + k.SUPPORT_K);           // 样本量持续影响，不设天花板
  const confidence = Math.max(0, Math.min(1, ratio * support));
  const answerCount = g.answers.reduce((s, e) => s + weightOf(e), 0);
  return { positive, negative, contradiction, confidence,
    nameCount: n, counterCount: g.counters.length, contradictionCount: d,
    answerCount };
}
function induce(dir, opts) {
  const o = opts || {}, k = Object.assign({}, CFG, o.cfg && o.cfg.induce);
  const enabledAt = Number(o.enabledAt);
  // 第 7 条：0 / NaN / 负数一律拒绝，不静默吞成 0 回填全部历史
  if (!Number.isFinite(enabledAt) || enabledAt <= 0) return [];
  const all = readEvents(dir).filter((e) => Number(e.at) >= enabledAt);
  // 断-2：cluster 裁决接入归纳端。只消费宿主已 approve 的 merge，不自动分组（P5 归 10.x）。
  // 粗桶：命中裁决 → 最终 clusterId；未命中 → 原 group（仅 provenance 提示）。
  const cl = CLU.resolveClusterIds(dir);
  const coarse = new Map();
  for (const e of all) {
    if (!e.group) continue;
    const ck = cl.map[String(e.id)] || cl.map[String(e.group)] || null;
    const key = ck ? ('c:' + ck) : ('g:' + e.group);
    if (!coarse.has(key)) coarse.set(key, { names:[], counters:[], answers:[], group:e.group, clusterId:ck });
    const g = coarse.get(key);
    if (e.evidenceKind === 'answer-confirm') g.answers.push(e);
    else if (e.op === 'name') g.names.push(e);
    else if (e.op === 'counter' && !o.excludeCounters) g.counters.push(e);
  }
  // 最终桶：未被裁决命中的粗桶用「成员集合签名」生成初始簇 id（C-13）；
  // 多个粗桶命中同一 clusterId → 在此合并，merge 裁决真正影响归纳产物。
  const groups = new Map();
  for (const [key, g] of coarse) {
    const allEv = g.names.concat(g.counters, g.answers);
    const finalId = g.clusterId || CLU.clusterIdOf(allEv.map((e) => e.id).filter(Boolean));
    if (!groups.has(finalId)) groups.set(finalId, { names:[], counters:[], answers:[], group:g.group, clusterId:finalId });
    const t = groups.get(finalId);
    t.names.push.apply(t.names, g.names);
    t.counters.push.apply(t.counters, g.counters);
    t.answers.push.apply(t.answers, g.answers);
  }
  const out = [];
  for (const [clusterId, g] of groups) {
    const group = g.group;
    const st = evidenceStats(g, k);
    const days = new Set(g.names.concat(g.answers).map((e) => dayKey(Number(e.at)))).size;
    const hint = g.names.concat(g.answers).find((e) => e.hintName);
    const concept = autoName(st.positive, hint ? hint.hintName : null);
    // P12-R3：身份由最终成员集合决定，路径 / group 不进 id（2-6 / 5-3 / C-13）
    // I-2：JSON 序列化，避免 cues / id 含逗号时 join 碰撞（["a,b"] vs ["a","b"]）。
    const memberSig = sha(JSON.stringify(g.names.concat(g.counters, g.answers)
      .map((e) => e.id).filter(Boolean).sort()));
    // 第 11 条 / 4-1：计数进 sig → 答案入账后 revision 真变，不只是证据多一条
    const sig = JSON.stringify([memberSig, SCHEMA_VERSION, st.positive, st.negative,
      st.contradiction, st.nameCount, st.answerCount, st.counterCount, days]);
    // 断-1：conceptKey 在归纳端产出，链条 review → current() → answerConsumer 闭合。
    const contentSig = REV.revisionOf(g.names.concat(g.counters, g.answers).map((e) => e.id),
      st.positive, st.negative, st.contradiction,
      { nameCount:st.nameCount, answerCount:st.answerCount, counterCount:st.counterCount });
    const conceptKey = REV.conceptKey(clusterId, contentSig);
    out.push({
      id: sha(sig).slice(0, 16), group, clusterId, conceptKey,
      concept, schemaVersion: SCHEMA_VERSION,
      positive: st.positive, negative: st.negative, contradiction: st.contradiction,
      confidence: Number(st.confidence.toFixed(4)), questionReasons: shouldAsk({
        positive: st.positive, negative: st.negative, contradiction: st.contradiction,
        nameCount: st.nameCount, answerCount: st.answerCount, confidence: st.confidence }),
      evidenceIds: g.names.concat(g.counters, g.answers).map((e) => e.id),
      nameCount: st.nameCount, answerCount: st.answerCount, counterCount: st.counterCount,
      contradictionCount: st.contradictionCount, days,
      enabledAt, at: o.now || 0, state: 'proposed', namedBy: 'system',
      eligible: (st.nameCount + st.answerCount) >= k.MIN_POSITIVE && days >= k.MIN_DAYS &&
                st.positive.length > 0 && st.confidence >= k.MIN_CONFIDENCE
    });
  }
  return out;
}
/** P13-R：该不该送模型 = 信息增益预期；输入契约 = proposalToModel 输出（3-7）。 */
function shouldSendModel(p, cfg, dir, now) {
  const m = S.proposalToModel(p);
  if (!m.ok) return { send:false, reason:m.reason, decision:'blocked' };
  // V1.0：与 resolve 共用预算判据与默认配置；dir 缺省（单测/纯注入）时跳过磁盘预算检查。
  if (dir) {
    const full = Object.assign({}, loadCfg(), cfg);
    const budget = outboundAllowed(full, dir, now || Date.now());
    if (!budget.ok) return { send:false, reason:budget.reason, decision:'blocked' };
  }
  const v = m.value, k = cfg.minConfidence || 0.5;
  if (v.positive.length === 0) return { send:true, reason:'no-common-cues' };
  if (Array.isArray(v.questionReasons) && v.questionReasons.length) return { send:true, reason:'ambiguity' };
  if (typeof v.confidence === 'number' && v.confidence < k) return { send:true, reason:'low-confidence' };
  return { send:false, reason:'no-information-gain' };
}
function appendDecision(dir, p, d) {
  // S5：写失败返回 false；emit 跳过本次模型咨询，不让整个日结崩。
  try {
    fs.appendFileSync(path.join(dir, 'modelDecision.jsonl'),
      JSON.stringify({ proposalId:p.id, decision:d.send ? 'sent':'skipped', reason:d.reason, at:Date.now() })+'\n','utf8');
    return true;
  } catch (_) { return false; }
}
/**
 * C-3：async + await，modelResult 不再是一个未求值的 Promise。
 * 2-1 / P15a：咨询结果只写 modelTrace，返回 modelConsult 给调用方打印；
 * 不合并进 all / fresh / questions，不落 proposal。
 */
async function emit(dir, opts) {
  // B-1：调用方负责传有效 dir；dir 为空时 emit 明确拒绝，不 path.join(null) 崩。
  if (!dir || typeof dir !== 'string') throw new Error('DIR-REQUIRED');
  const o = opts || {}, cfg = o.cfg || {};
  const all = induce(dir, o);
  const pf = path.join(dir, 'conceptProposals.jsonl');
  const seen = new Set(rdJsonl(pf).map((x) => x.id));
  const fresh = all.filter((p) => p.eligible && !seen.has(p.id)).map((p) => {
    const q = Object.assign({}, p); delete q.eligible; return q; });
  // S5：提案 / 问题写盘失败一律降级，不抛、不崩日结。
  let emitted = [];
  if (fresh.length) {
    try {
      fs.appendFileSync(pf, fresh.map((p) => JSON.stringify(p)).join('\n')+'\n','utf8');
      emitted = fresh;
    } catch (_) { /* 写失败：本次 emitted 为空，记决策 trace 由上层感知 */ }
  }
  const questions = [];
  for (const p of all) {
    try { const q = ask(dir, p, o); if (q) questions.push(q); }
    catch (_) { /* 问题写失败降级，不影响其余提案 */ }
  }

  const modelConsult = [];
  if (cfg.enabled && o.providers && typeof o.providers === 'object') {
    for (const p of all) {                        // 2-7：删掉 slice(0,4) 硬截断
      const d = shouldSendModel(p, cfg, dir, o.now);
      if (!appendDecision(dir, p, d)) continue;    // 决策留痕失败 → 不烧模型调用
      if (!d.send) continue;
      const payload = S.proposalToModel(p);       // 2-2：不再 all.map(S.redact)
      if (!payload.ok) continue;
      const r = await resolve(payload.value, {
        dir, cfg, providers: o.providers,          // I-3：providers 独立传，不合并进 cfg
        routing: o.routing || null,                 // P3：EMA 快照透传
        proposalId: p.id, basedOn: p.id, kind: 'proposal'
      });
      modelConsult.push({ proposalId:p.id, traceId:r.traceId, channel:r.channel,
        degraded:r.degraded, reason:r.reason });
    }
  }
  return { all, emitted, questions, modelConsult,
    tracePath: tracePath(dir), file: pf };
}
module.exports = { SCHEMA_VERSION, CFG, induce, emit, shouldSendModel, readEvents, dayKey, sha };

if (require.main === module) {
  (async () => {
    const dir = process.argv[2] || path.resolve(__dirname);
    const raw = process.env.ENABLED_AT;
    if (raw === undefined || String(raw).trim() === '') {
      console.error('PROPOSE-FAILED: ENABLED_AT-REQUIRED'); process.exit(2);
    }
    const enabledAt = Number(raw);
    if (!Number.isFinite(enabledAt) || enabledAt <= 0) {
      console.error('PROPOSE-FAILED: ENABLED_AT-INVALID'); process.exit(2);
    }
    const r = await emit(dir, { enabledAt, now:Date.now() });
    console.log('PROPOSE-v3: 候选 '+r.all.length+' / 新提案 '+r.emitted.length+
                ' / 提问 '+r.questions.length+' / 咨询 '+r.modelConsult.length);
  })().catch((e) => { console.error('PROPOSE-FAILED: '+e.message); process.exit(1); });
}
