'use strict';
/** 出站脱敏契约 v3 · P14-R3
 *  契约引用：2-2 / 3-3 / C-4 / C-8 / P1-R3(A-03a,A-03b) / P2-R2 / 5-2。
 *  按出站对象类型拆映射；外部返回只当数据不执行；自由文本一律不出站。 */
const RAW_KEY = /^(text|user|reply|主人|对话内容|events|raw|prompt|content)$/i;
const EVENT_KEYS = ['day', 'op', 'cues', 'concept'];
const PROPOSAL_KEYS = ['group','positive','negative','confidence','evidenceCount','days','questionReasons'];
const PROPOSAL_REQUIRED = ['positive', 'negative', 'confidence'];
const REAPPRAISAL_KEYS = ['conceptId', 'targets', 'suggest', 'polarity'];
// insufficient 必须可读（第 3 条）。confidence 仅用于降级判据；
// 按 5-2 定稿，该数值不进入 eligible / 排序 / 渲染 / 任何审阅输入。
const EXTERNAL_KEYS = ['concept','nameKind','positiveCandidate','negativeCandidate','negative','confidence','insufficient','reason'];

// V1.0：云端出站仅限 offline 层；decision 层永不云端。
const CLOUD_SCOPE = 'offline';
const RAW_HINT = /用户|主人|对话|prompt|content/i;
function failSilent(reason) { return { ok:false, blocked:true, reason, value:null, outboundScope:'none' }; }
function ok(value) { return { ok:true, blocked:false, reason:'', value, outboundScope:CLOUD_SCOPE }; }
function rawString(s) {
  if (typeof s !== 'string') return false;
  // V1.0：长文本或含对话关键词的数组内字符串一律视为原文，不得出站。
  return s.length > 40 || RAW_HINT.test(s);
}
function hasRawText(o) {
  if (typeof o === 'string') return rawString(o);
  if (!o || typeof o !== 'object') return false;
  for (const k of Object.keys(o)) {
    if (RAW_KEY.test(k)) return true;
    const v = o[k];
    // I-4 / V1.0：数组元素递归；字符串元素也判长度与关键词。
    if (Array.isArray(v)) { if (v.some((x) => hasRawText(x))) return true; }
    else if (v && typeof v === 'object' && hasRawText(v)) return true;
  }
  return false;
}
function looksExecutable(v) {
  if (!v || typeof v !== 'object') return false;
  for (const k of ['__proto__','constructor','prototype','eval','function','code','script'])
    if (Object.prototype.hasOwnProperty.call(v, k)) return true;
  return false;
}
/** 反向白名单：出站对象只许声明键；任何额外键一律拒绝（C-8 / A-03b）。 */
function assertOutboundPayload(payload, kind) {
  const allow = kind === 'proposal' ? PROPOSAL_KEYS
              : kind === 'reappraisal' ? REAPPRAISAL_KEYS : EVENT_KEYS;
  if (!payload || typeof payload !== 'object') return failSilent('payload-contract-missing');
  if (Object.keys(payload).some((k) => !allow.includes(k))) return failSilent('payload-contract-violation');
  if (hasRawText(payload)) return failSilent('raw-text-blocked');
  if (kind === 'proposal') {
    for (const k of PROPOSAL_REQUIRED) if (!(k in payload)) return failSilent('payload-contract-missing');
    if (!Array.isArray(payload.positive) || !Array.isArray(payload.negative) ||
        typeof payload.confidence !== 'number') return failSilent('payload-contract-missing');
  }
  return ok(payload);
}
/** 事件 → 模型：前置原文闸门（A-03a），先查再脱敏（第 2 条）。 */
function eventToModel(evt, cfg) {
  if (hasRawText(evt) && !(cfg && cfg.allowRawText)) return failSilent('raw-text-blocked');
  const e = evt || {};
  const out = {
    day: String(e.day || ''), op: String(e.op || ''),
    cues: (Array.isArray(e.cues) ? e.cues : []).map(String).slice(0, 24),
    concept: typeof e.concept === 'string' ? e.concept.slice(0, 64) : ''
  };
  return assertOutboundPayload(out, 'event');
}
/** proposal → 模型：显式挑字段；evidenceIds 禁出站只传 count（P14-R2 / 4-4）。
 *  不再把事件脱敏函数套在 proposal 上（2-2 类型错配）。 */
function proposalToModel(p) {
  if (!p || typeof p !== 'object') return failSilent('payload-contract-missing');
  const out = {};
  for (const k of PROPOSAL_KEYS) if (Object.prototype.hasOwnProperty.call(p, k)) out[k] = p[k];
  if (!('evidenceCount' in out) && Array.isArray(p.evidenceIds)) out.evidenceCount = p.evidenceIds.length;
  return assertOutboundPayload(out, 'proposal');
}
/** 重评 → 模型：selfCongruence / label 等自由文本一律不构造（3-3）。 */
function reappraisalToModel(r) {
  if (!r || typeof r !== 'object') return failSilent('payload-contract-missing');
  const s = (r.suggest && typeof r.suggest === 'object') ? r.suggest : {};
  const out = {
    conceptId: String(r.conceptId || r.id || ''),
    targets: Array.isArray(r.targets) ? r.targets.slice(0, 8).map(String) : [],
    suggest: { valenceBias: Number(s.valenceBias) || 0, actionBias: Number(s.actionBias) || 0,
               arousalIndependent: Boolean(s.arousalIndependent) },
    polarity: String(r.polarity || '')
  };
  return assertOutboundPayload(out, 'reappraisal');
}
/** 外部返回只当数据：白名单 + 正确层级 insufficient（第 3 条）。 */
function pickExternal(r) {
  const v = (r && r.value != null && typeof r.value === 'object') ? r.value : r;
  if (!r || r.ok === false || !v || typeof v !== 'object') return null;
  if (looksExecutable(v) || v.insufficient === true) return null;
  const out = {};
  for (const k of EXTERNAL_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = v[k];
  return Object.keys(out).length ? out : null;
}
module.exports = { hasRawText, looksExecutable, failSilent, ok, assertOutboundPayload,
  eventToModel, proposalToModel, reappraisalToModel, pickExternal,
  CLOUD_SCOPE, EVENT_KEYS, PROPOSAL_KEYS, REAPPRAISAL_KEYS };
