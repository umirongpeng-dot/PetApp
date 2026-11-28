'use strict';
/** 模型咨询支路 v3 · P3-R / P15a-R / P14-R3 / 11.3
 *  契约引用：第 1/3/4/9 条裁定、5-2 定稿、P2-R3③「可选模型评估咨询支路」。
 *  边界：只产 modelTrace 行 + 规则降级；不落 proposal、不改写规则归纳产物。
 *  模型 confidence 只进 trace.modelOutput，不返回给上层（5-2）。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const S = require('./safety');
const { resolveDataDir, readCfg } = require('../../tools/resolvePaths');

const DEFAULT_CFG = {
  enabled: false, allowRawText: false, timeoutMs: 3000, minConfidence: 0.5,
  callsBudget: 8,          // per-DAY：读已落盘 trace 累加（第 4 条 / C-1）
  // V1.0：apiKey / apiEndpoint 不再由本模块从 cfg/env 读取，统一由 llmGateway 管理。
  // 保留字段只为导出形状兼容，恒为空串。
  apiKey: '',
  apiEndpoint: ''
};
function loadCfg() {
  const host = (readCfg().conceptModel || {});
  const c = Object.assign({}, DEFAULT_CFG, host);
  if (process.env.PET_CONCEPT_MODEL === '1') c.enabled = true;
  // 即便宿主 cfg 残留密钥也不采用：由 gateway 管理。
  c.apiKey = ''; c.apiEndpoint = '';
  return c;
}
function dayKey(ts) { const d = new Date(ts), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate()); }
function tracePath(dir) { return path.join(dir, 'modelTrace.jsonl'); }
function readTrace(dir, day) {
  // 故障注入修复：一行损坏不得吞掉整表（否则 per-day 预算被清零，可绕过出站预算）。
  try { return fs.readFileSync(tracePath(dir), 'utf8').split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean)
    .filter((t) => t.day === day); }
  catch (_) { return []; }
}
/** V1.0：坏行也计入 raw；good<raw 视为账本损坏，供预算判据保守阻断。 */
function scanTrace(dir) {
  let raw = 0, good = 0;
  try {
    for (const l of fs.readFileSync(tracePath(dir), 'utf8').split(/\r?\n/).filter(Boolean)) {
      raw++;
      try { const r = JSON.parse(l); if (r && typeof r === 'object') good++; } catch (_) {}
    }
  } catch (_) {}
  return { raw, good };
}
/** S5：写失败一律降级，不抛、不崩日结。返回 boolean 供 finish 判断。 */
function appendTrace(dir, row) {
  try { fs.appendFileSync(tracePath(dir), JSON.stringify(row) + '\n', 'utf8'); return true; }
  catch (_) { return false; }
}
/** per-day 预算：读已落盘 trace，不读局部数组（第 4 条 / C-1）。 */
function outboundAllowed(cfg, dir, now) {
  if (!cfg.enabled) return { ok:false, used:0, reason:'model-disabled' };
  // 故障注入修复：trace 文件存在、非空、却一行都解析不出来 → 视为账本损坏，
  // 保守阻断出站（S5 失败降级），不把「全坏」当成 used=0 放行。
  // V1.0：部分损坏同样阻断（good<raw），坏行也计入 raw，不再被 readTrace 静默吞掉绕过预算。
  const health = scanTrace(dir);
  if (health.raw > 0 && health.good < health.raw) {
    return { ok:false, used:health.good, reason:'trace-corrupt' };
  }
  const used = readTrace(dir, dayKey(now)).filter((t) => t.outbound === true).length;
  if (used >= cfg.callsBudget) return { ok:false, used, reason:'budget-exhausted' };
  return { ok:true, used, reason:'' };
}
/** withTimeout 返回 {ok,value}；insufficient 在 r.value 里（第 3 条）。 */
function withTimeout(fn, ms) {
  return new Promise((done) => {
    let settled = false;
    const t = setTimeout(() => { if (!settled) { settled = true;
      done({ ok:false, value:null, reason:'timeout' }); } }, ms);
    Promise.resolve().then(() => fn()).then((v) => {
      if (!settled) { settled = true; clearTimeout(t); done({ ok:true, value:v, reason:'' }); }
    }).catch(() => {
      if (!settled) { settled = true; clearTimeout(t); done({ ok:false, value:null, reason:'provider-threw' }); }
    });
  });
}
/** 结构化能力不足判据；confidence 仅用于降级决策，不外传（5-2）。 */
function insufficient(r, cfg) {
  if (!r || r.ok === false) return true;
  const v = (r.value != null && typeof r.value === 'object') ? r.value : r;
  if (v.insufficient === true) return true;
  if (!v.concept && !v.nameKind && !v.negativeCandidate) return true;
  if (typeof v.confidence === 'number' &&
      (!Number.isFinite(v.confidence) || v.confidence < (cfg.minConfidence || 0.5))) return true;
  return false;
}
/** V1.0 云端适配：remote 走 llmGateway 的 offline 层；任何失败降级 rules（S5）。 */
async function gatewayRemote(payload) {
  try {
    const gw = require('../llmGateway');
    const messages = [
      { role: 'system', content: '只输出一个 JSON 对象，字段限 concept/nameKind/positiveCandidate/negativeCandidate/negative/confidence/insufficient/reason，不要解释或 Markdown。' },
      { role: 'user', content: JSON.stringify(payload).slice(0, 4000) }
    ];
    const r = await gw.chat({ layer: 'offline', messages, opts: { temperature: 0, maxTokens: 400 } });
    if (!r || r.ok !== true) return { ok:false, value:null, reason:(r && r.reason) || 'gateway-failed' };
    let v = null;
    try { v = JSON.parse(String(r.text || '')); } catch (_) { v = null; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok:false, value:null, reason:'gateway-non-json' };
    return { ok:true, value:v, reason:'', callsDelta:Number(r.callsDelta) || 0, viaGateway:true };
  } catch (e) {
    return { ok:false, value:null, reason:'gateway-error' };
  }
}
/**
 * 单次 resolve → 一行 modelTrace（P3-R / P15a-R 统一 schema）。
 * payload 必须是 proposalToModel 的输出；basedOn 记录当时基于的 revision，
 * 按 11.3 它是重算时按 baseVersion 重新解析的基线，非静态快照。
 * baseVersion 字段随 P17-R2 三 consumer 落地（本批不含，见审阅件「本批不含」清单）。
 * 返回值不含模型数值，上层只拿 {ok, channel, degraded, reason, traceId, tracePath}。
 */
async function resolve(payload, opts) {
  const o = opts || {}, dir = o.dir || resolveDataDir();
  const cfg = Object.assign({}, loadCfg(), o.cfg || {}), now = o.now || Date.now();
  const providers = o.providers || {};              // I-3：不与 cfg 合并
  const traceId = crypto.randomBytes(8).toString('hex'), hops = [];
  // I-1：dir 不存在时不写盘、不抛错，直接降级（单独 require resolve 也不能崩）。
  if (!dir || !fs.existsSync(dir)) {
    return { ok:false, channel:'rules', degraded:true, reason:'data-dir-missing',
             traceId, tracePath:null };
  }
  const base = { traceId, day: dayKey(now), proposalId: o.proposalId || null,
    basedOn: o.basedOn || null, at: now, hops, provider: null, channel: 'rules',
    outbound: false, outboundScope: 'none', ok: true, reason: '', decision: 'sent', modelOutput: null };
  const finish = (ret) => {
    // 审计留痕写失败 → 不采用模型结论，降级到 rules（S5）。
    if (!appendTrace(dir, base)) return Object.assign({ traceId, tracePath: null },
      { ok:false, channel:'rules', degraded:true, reason:'trace-write-failed' });
    return Object.assign({ traceId, tracePath: tracePath(dir) }, ret);
  };

  // A-03b / C-8：出站前反向白名单；空壳直接 blocked，不烧算力
  const gate = S.assertOutboundPayload(payload, o.kind || 'proposal');
  base.outboundScope = gate.ok ? (gate.outboundScope || 'offline') : 'none';
  if (!gate.ok) { base.decision='blocked'; base.ok=false; base.reason=gate.reason;
    return finish({ ok:false, channel:'rules', degraded:true, reason:gate.reason }); }
  const budget = outboundAllowed(cfg, dir, now);
  if (!budget.ok) { base.decision='blocked'; base.ok=false; base.reason=budget.reason;
    return finish({ ok:false, channel:'rules', degraded:true, reason:budget.reason }); }

  // P3 / routing.js：成功率 EMA 决定 provider 顺序；纯注入，未注入时行为与 v2 一致。
  const rt = o.routing || null;
  const preferApi = !!(rt && rt.ema && typeof rt.ema.remoteAPI === 'number' &&
    rt.ema.local4B !== undefined && rt.ema.remoteAPI > rt.ema.local4B);
  const local = (!preferApi && providers.localProvider)
    ? await withTimeout(() => providers.localProvider(payload), cfg.timeoutMs)
    : { ok:false, value:null, reason: preferApi ? 'routing-prefers-api' : 'no-local-provider' };
  hops.push({ channel:'local4B', outbound:false, ok:local.ok, reason:local.reason });
  if (!insufficient(local, cfg)) {
    const ext = S.pickExternal(local);
    base.provider='local4B'; base.channel='local4B'; base.modelOutput=ext;
    // 外部返回被安全白名单拒绝时，不能仍报「成功」却交出 null（审计语义不实）。
    if (!ext) { base.ok=false; base.decision='degraded';
      return finish({ ok:false, channel:'rules', degraded:true, reason:'external-rejected' }); }
    return finish({ ok:true, channel:'local4B', degraded:false, reason:'' });
  }
  // V1.0：remote 改走 llmGateway 的 offline 层（本地优先顺序不变）；
  // 保留 providers.apiProvider 注入接口供宿主/单测覆盖；密钥由 gateway 管理，不再读 cfg。
  const remoteUsable = cfg.enabled && !(rt && rt.skipRemote);
  const api = remoteUsable
    ? await withTimeout(() => providers.apiProvider
        ? providers.apiProvider(payload) : gatewayRemote(payload), cfg.timeoutMs)
    : { ok:false, value:null, reason:'remote-disabled' };
  hops.push({ channel:'remoteAPI', outbound:true, ok:api.ok, reason:api.reason });
  if (!insufficient(api, cfg)) {
    const ext = S.pickExternal(api);
    base.provider = api.viaGateway ? 'gateway-offline' : 'remoteAPI';
    base.channel='remoteAPI'; base.outbound=true; base.outboundScope='offline';
    base.modelOutput=ext;
    if (!ext) { base.ok=false; base.decision='degraded';
      return finish({ ok:false, channel:'rules', degraded:true, reason:'external-rejected' }); }
    return finish({ ok:true, channel:'remoteAPI', degraded:false, reason:'' });
  }
  base.provider='rules'; base.channel='rules'; base.ok=false;
  base.reason='all-providers-insufficient'; base.decision='degraded';
  return finish({ ok:false, channel:'rules', degraded:true, reason:'all-providers-insufficient' });
}
module.exports = { DEFAULT_CFG, loadCfg, dayKey, tracePath, readTrace, scanTrace, appendTrace,
  outboundAllowed, insufficient, withTimeout, gatewayRemote, resolve };
