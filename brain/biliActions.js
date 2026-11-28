'use strict';
/* biliActions.js — 对方回合五改稿（关键块全文；hint/note 按「原文案」最小补全） */
const crypto = require('crypto'), fs = require('fs'), path = require('path'), os = require('os');
const whale = require('./biliWhale');
const RISK_CODES = ['10031', '12051', '12015'];
const WRITES = Object.freeze(['comment', 'dm', 'dynamic', 'like', 'fav', 'follow']);
const TOKEN_TTL_MS = 5 * 60 * 1000;
const consumed = new Map();
const MSG_MAX = 500;

let _secret = null;
function setSecret(s) { if (typeof s !== 'string' || s.length < 32) return { ok:false, reason:'bad-secret' };
  _secret = s; return { ok: true }; }
/* B-7：宿主降权 / 单进程内回到拒绝态；密钥不出主进程 */
function clearSecret() { _secret = null; return { ok: true }; }
function signToken(base) { if (!_secret) return null;
  return crypto.createHmac('sha256', _secret).update(base).digest('hex').slice(0, 16); }
function tokenBase(d, createdAt, nonce) {
  return JSON.stringify({ action:d.action, targetMid:d.targetMid, targetThread:d.targetThread,
    message:d.message, replyTo:d.replyTo, atReply:d.atReply, via:d.via, createdAt, nonce }); }
/* makeToken：v4 定义（返回对象）；parseToken：原文字符串三段解析，改稿未给新版本 → 保留 */
function makeToken(desc) {
  const createdAt = Date.now(), nonce = crypto.randomBytes(12).toString('hex');
  const sig = signToken(tokenBase(desc, createdAt, nonce));
  if (!sig) return null;
  return createdAt.toString(36) + '.' + nonce + '.' + sig;
}
function parseToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const createdAt = parseInt(parts[0], 36);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null;
  if (!/^[0-9a-f]{24}$/i.test(parts[1]) || !/^[0-9a-f]{16}$/i.test(parts[2])) return null;
  return { createdAt, nonce: parts[1], sig: parts[2] };
}
function pruneConsumed(now) { for (const [t, at] of consumed) if (now - at > TOKEN_TTL_MS) consumed.delete(t); }

function preview(action, params = {}) {
  if (!WRITES.includes(action)) return { ok:false, reason:'unknown-action', detail:'不支持的写动作: '+action };
  const isDm = action === 'dm';
  const desc = {
    action,
    targetMid:    isDm ? String(params.targetMid || params.target || '') : '',
    targetThread: isDm ? String(params.targetThread || '') : String(params.target || params.bvid || ''),
    message: String(params.message || '').slice(0, MSG_MAX),
    replyTo: String(params.replyTo || params.parent || '').trim().slice(0, 64),
    via: params.via || 'local-executor',
    createdAt: Number(params.at) || Date.now(),
  };
  desc.atReply = !!desc.replyTo;
  const token = makeToken(desc);
  if (!token) return { ok:false, reason:'no-secret', detail:'未注入签名密钥（setSecret），拒绝预览' };
  return { ok:true, dry:true, desc, confirmToken: token,
    hint: '在宿主机用 --go --confirm ' + String(token) + ' 执行（5 分钟内有效、仅一次）。' };
}

const RATE = Object.freeze({ comment:5, dm:5, like:20, fav:10, follow:3, dynamic:3 });
const DEDUP_HOURS = Object.freeze({ comment:24, dm:24, like:1, fav:24, follow:168, dynamic:24 });
/* B-9：gate 日志按本地日分片，避免 replayGate 随历史全量线性增长。
 * 兼容：设置 BILI_GATE_LOG 时走单文件模式（测试注入用，行为与 v2.1 一致）。
 * 生产默认：~/.bili-ai/gate-log-YYYY-MM-DD.jsonl；只读文件名排序后最近
 * MAX_LOOKBACK_FILES 个分片（覆盖 follow 168h + 跨日界余量）。
 * 目录扫描仍是 O(天数)，但文件内容不再全量读 —— 申报在 README。 */
const GATE_DIR = process.env.BILI_GATE_LOG_DIR || path.join(os.homedir(), '.bili-ai');
const LEGACY_LOG = process.env.BILI_GATE_LOG || null;
const MAX_LOOKBACK_FILES = 10;
const num = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; };
function logFileFor(n) {
  return LEGACY_LOG || path.join(GATE_DIR, 'gate-log-' + require('./gateTime').localDay(n) + '.jsonl');
}
function logFiles() {
  if (LEGACY_LOG) return [LEGACY_LOG];
  try {
    const all = fs.readdirSync(GATE_DIR)
      .filter((f) => /^gate-log-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
    // T-2：以真实当天为锚点。历史只取最近 MAX_LOOKBACK_FILES 个（含当天），
    // 未来分片（假时钟/重放写入）单独附加，绝不挤掉当天分片。
    const anchor = 'gate-log-' + require('./gateTime').localDay(Date.now()) + '.jsonl';
    const past = all.filter((f) => f <= anchor).slice(-MAX_LOOKBACK_FILES);
    const future = all.filter((f) => f > anchor).slice(0, MAX_LOOKBACK_FILES);
    return past.concat(future).map((f) => path.join(GATE_DIR, f));
  } catch (_) { return []; }
}
function logGate(evt, now) { const n = num(now) || Date.now(); const f = logFileFor(n);
  try { fs.mkdirSync(path.dirname(f), { recursive:true });
    fs.appendFileSync(f, JSON.stringify(Object.assign({ at: n }, evt))+'\n', { mode:0o600 });
    return true; } catch(_) { return false; } }   // T-1：失败必须上抛给调用方，不静默吞
function replayGate(filter) { let ls=[];
  for (const f of logFiles()) { try { ls = ls.concat(fs.readFileSync(f,'utf8').split('\n').filter(Boolean)); } catch(_){} }
  return ls.map((l)=>{ try { return JSON.parse(l); } catch(_){ return null; } }).filter((e)=>e && filter(e)); }
function rateGate(action, targetThread, now) {
  const { localDay } = require('./gateTime'); const day = localDay(now);
  const used = replayGate((e)=>e.type==='write' && e.action===action && localDay(e.at)===day).length;
  if (used >= (RATE[action]||3)) return { ok:false, reason:'daily-cap' };
  // B-4：target 为空时跳过同目标去重（否则所有无 bvid 的同类动作共用一个键互相误挡）；
  // 此类动作仍受 daily-cap 约束，语义已申报。
  let last = 0;
  if (String(targetThread || '').trim()) {
    last = replayGate((e)=>e.type==='write' && e.action===action && e.target===targetThread)
      .map((e)=>e.at).sort((a,b)=>b-a)[0] || 0;
  }
  if (last && now-last < (DEDUP_HOURS[action]||24)*3600000) return { ok:false, reason:'target-dedup' };
  return { ok:true }; }
function isConsumed(sig) { if (consumed.has(sig)) return true;
  const ev = replayGate((e)=>e.tokId===sig && (e.type==='consume'||e.type==='refund'));
  return !!ev.length && ev[ev.length-1].type === 'consume'; }

async function execute(action, params = {}, ctx = {}) {
  const pv = preview(action, params);
  if (!pv.ok) return { ok:false, reason:pv.reason, detail:pv.detail };
  // B-5：安全 TTL 用真实时钟（不可被 ctx.now 绕过，否则过期 token 可用假时钟复活）；
  // 业务时钟 now 供 rateGate / logGate，支持宿主注入做确定性重放。
  const realNow = Date.now(); const now = Number(ctx.now) || realNow;
  const tok = parseToken(ctx.confirm); pruneConsumed(realNow);
  if (!tok || realNow - tok.createdAt > TOKEN_TTL_MS || tok.createdAt - realNow > 60000)
    return { ok:false, reason:'no-confirm', detail:'缺 --confirm 或 token 超时/无效' };
  const expected = signToken(tokenBase(pv.desc, tok.createdAt, tok.nonce));
  if (!expected || expected !== tok.sig) return { ok:false, reason:'no-confirm', detail:'token 与动作内容不符' };
  if (isConsumed(tok.sig)) return { ok:false, reason:'token-used', detail:'已消费（一次性）' };
  // B-1：验签后立即占位，跨实例可见。
  // T-1：账本不可写时 **fail-closed** —— 占位落不了盘就绝不放行 executor，
  // 否则 consume 行缺失会让第二个实例重新执行同一 token（静默双花）。
  if (!logGate({ type:'consume', tokId: tok.sig, action }, now))
    return { ok:false, reason:'ledger-write-failed', detail:'闸门账本不可写，拒绝执行写动作' };
  consumed.set(tok.sig, realNow);
  const fail = (r) => { consumed.delete(tok.sig);
    logGate({ type:'refund', tokId:tok.sig, reason:r.reason }, now); return r; };
  if (typeof ctx.executor !== 'function') return fail({ ok:false, reason:'no-executor' });
  if (action === 'dm') {
    const rel = typeof ctx.relationCheck === 'function'
      ? await Promise.resolve(ctx.relationCheck(pv.desc.targetMid)) : null;
    if (!rel || rel.mutual !== true) return fail({ ok:false, reason:'not-mutual' });
  }
  const gate = action === 'dynamic'
    ? whale.shouldShare(whale.score(params.material || params || {}),
        { now: ctx.now, shared: ctx.shared || [], dayCount: ctx.dayCount || {} })
    : rateGate(action, pv.desc.targetThread, now);
  if (!gate.ok) return fail({ ok:false, reason:'gate:'+gate.reason });
  let result;
  try { result = await ctx.executor(pv.desc); }
  catch (e) { return { ok:false, reason:'executor-error', detail:String(e && e.message || e) }; }
  const code = result && String(result.code || '');
  if (RISK_CODES.includes(code)) return { ok:false, reason:'risk-control', stopped:true };
  const auditOk = logGate({ type:'write', action, target: pv.desc.targetThread, tokId: tok.sig }, now);
  pv.desc.createdAt = tok.createdAt;
  return { ok: !!(result && result.ok), reason: result && result.ok ? 'sent' : 'executor-failed',
    desc: pv.desc, receipt: result && result.receipt || null,
    // 动作已发出无法回滚；审计缺失必须显式上抛，不许静默
    ...(auditOk ? {} : { warn: 'audit-write-failed' }),
    verify: { action: action === 'dm' ? 'thread' : 'check-comment', target: pv.desc.targetThread,
      rpid: result && result.rpid || null } };
}
module.exports = { WRITES, RISK_CODES, preview, execute, setSecret, clearSecret, parseToken, isConsumed };
