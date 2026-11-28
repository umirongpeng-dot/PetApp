'use strict';
/**
 * V1.0 统一模型网关：本地优先 + 云端仅离线层。
 * V1.1（LAN 补丁）：本地端点从「仅回环」放宽到「回环 + RFC1918 私网」，
 *   以便 llm.localBase 指向局域网模型机（如 http://192.168.1.50:8000/v1），
 *   decision / offline 层也能用上局域网模型；同时把配置读取位置修正为
 *   主进程真实落盘的 %LOCALAPPDATA%\StandalonePet\config.json。
 * 安全底线（不可突破）：
 *  - decision 层永不走云端（在线链确定性）；局域网属「本地」侧，非云
 *  - 本地端点仅回环 + 私网 IP；公网 IP / 域名一律拒绝（SSRF 防护不变）
 *  - 云端仅 https + 显式配置主机 + 显式 apiKey，密钥不入日志/不回传渲染层
 *  - 每日预算硬上限，任何失败一律降级返回 ok:false，不抛错
 *  - 模型输出只当数据；调用方必须自行做白名单校验
 */
const fs = require('fs');
const path = require('path');

// 回环：localhost / 127.0.0.0-8 / ::1
const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;
// RFC1918 私网：10/8、172.16-31/12、192.168/16（与 main.js validateBaseURL 同源）
function privateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}
const DEFAULT_LOCAL = 'http://127.0.0.1:8080/v1';
const DEFAULT_TIMEOUT = 8000;
const BUDGET_FILE = 'llmBudget.jsonl';
const MAX_RECORDS = 2000;

function clamp(v, lo, hi) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo;
}

function dayKey(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 配置候选路径：主进程真实落盘位置优先，其次应用根目录（便携/旧约定）
function configCandidates(root) {
  const raw = [];
  const local = process.env.LOCALAPPDATA || process.env.APPDATA;
  if (local) raw.push(path.join(local, 'StandalonePet', 'config.json'));
  if (process.env.USERPROFILE) {
    raw.push(path.join(process.env.USERPROFILE, 'AppData', 'Local', 'StandalonePet', 'config.json'));
  }
  raw.push(path.join(root, 'config.json'));
  // 去重：LOCALAPPDATA 与 USERPROFILE\AppData\Local 通常指向同一目录
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    const k = path.resolve(p).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

// 多路径合并：先出现的优先（高优先级覆盖低优先级）
function readAppConfig(root) {
  const files = [];
  let merged = {};
  for (const p of configCandidates(root)) {
    let c = null;
    try { c = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { continue; }
    if (!c || typeof c !== 'object') continue;
    files.push(p);
    merged = Object.assign({}, c, merged);
  }
  merged.configFiles = files;
  return merged;
}

function readCfg(root) {
  let cfg = {};
  try { cfg = readAppConfig(root); } catch (_) {}
  const llm = cfg.llm || {};
  return {
    mode: String(process.env.PET_LLM_MODE || llm.mode || 'auto').toLowerCase(),
    localBase: String(process.env.PET_LOCAL_BASE_URL || llm.localBase || DEFAULT_LOCAL),
    localModel: String(process.env.PET_LOCAL_MODEL || llm.localModel || ''),
    // 局域网服务若开了鉴权（llama.cpp --api-key / vLLM --api-key / 代理网关），
    // 本地侧也要带 Bearer；旧配置缺这一项时行为与原来完全一致（不带鉴权头）
    localKey: String(process.env.PET_LOCAL_API_KEY || llm.localKey || ''),
    cloudBase: String(process.env.PET_CLOUD_BASE_URL || llm.cloudBase || ''),
    cloudModel: String(process.env.PET_CLOUD_MODEL || llm.cloudModel || ''),
    cloudKey: String(process.env.PET_CLOUD_API_KEY || llm.cloudKey || ''),
    budgetOffline: clamp(process.env.PET_CLOUD_BUDGET || llm.budgetOffline || 8, 0, 200),
    timeout: clamp(process.env.PET_LLM_TIMEOUT || llm.timeout || DEFAULT_TIMEOUT, 1000, 60000),
    dataDir: String(process.env.PET_DATA_DIR || cfg.dataDir || ''),
    configFiles: cfg.configFiles || []
  };
}

function cloudAllowed(cfg) {
  if (!cfg.cloudBase || !cfg.cloudKey) return false;
  try {
    const u = new URL(cfg.cloudBase);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch (_) {
    return false;
  }
}

function localAllowed(base) {
  try {
    const u = new URL(String(base || ''));
    if (u.username || u.password) return false;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (LOOPBACK_HOST.test(h)) return true;   // 回环
    return privateHost(h);                     // 局域网私网 IP
  } catch (_) {
    return false;
  }
}

function budgetPath(cfg) {
  if (!cfg.dataDir) return '';
  return path.join(cfg.dataDir, BUDGET_FILE);
}

function usedToday(cfg, now) {
  const p = budgetPath(cfg);
  if (!p || !fs.existsSync(p)) return 0;
  const day = dayKey(now);
  let used = 0;
  try {
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch (_) { continue; }
      if (row && row.day === day && row.provider === 'cloud') used++;
    }
  } catch (_) {}
  return used;
}

function charge(cfg, provider, now) {
  const p = budgetPath(cfg);
  if (!p) return;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, JSON.stringify({ day: dayKey(now), provider, at: now }) + '\n', 'utf8');
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
    if (lines.length > MAX_RECORDS) {
      fs.writeFileSync(p, lines.slice(-MAX_RECORDS).join('\n') + '\n', 'utf8');
    }
  } catch (_) {}
}

function fail(reason, provider) {
  return { ok: false, text: '', provider: provider || 'none', callsDelta: 0, reason };
}

function normMessages(messages, maxChars) {
  if (!Array.isArray(messages)) return [];
  const cap = clamp(maxChars || 6000, 200, 20000);
  const out = [];
  let total = 0;
  for (const m of messages) {
    if (!m || typeof m.content !== 'string') continue;
    const role = m.role === 'system' ? 'system' : (m.role === 'user' ? 'user' : 'assistant');
    const content = m.content.slice(0, cap - total);
    if (!content) break;
    out.push({ role, content });
    total += content.length;
    if (total >= cap) break;
  }
  return out;
}

async function post({ base, model, key, messages, timeout, temperature, maxTokens }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {})
      },
      body: JSON.stringify({
        model,
        messages: normMessages(messages),
        temperature,
        max_tokens: maxTokens,
        stream: false
      }),
      signal: ctl.signal
    });
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    const j = await res.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty' };
    return { ok: true, text: text.slice(0, 8000) };
  } catch (e) {
    return { ok: false, reason: String((e && e.name === 'AbortError') ? 'timeout' : (e && e.message || 'network')).slice(0, 80) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * layer: 'offline' | 'chat' | 'diary'；'decision' 一律拒绝云端。
 * 返回 { ok, text, provider, model, callsDelta, reason }
 */
async function chat({ layer, messages, opts, root }) {
  const cfg = readCfg(root || path.join(__dirname, '..'));
  const now = Date.now();
  const o = opts || {};
  const temperature = clamp(o.temperature ?? 0, 0, 2);
  const maxTokens = clamp(o.maxTokens || 400, 16, 4096);
  const preferCloud = cfg.mode === 'cloud' || (cfg.mode === 'auto' && !localAllowed(cfg.localBase));

  if (layer === 'decision') {
    if (!localAllowed(cfg.localBase)) return fail('decision-local-only', 'none');
    const r = await post({ base: cfg.localBase, model: cfg.localModel, key: cfg.localKey, messages, timeout: cfg.timeout, temperature, maxTokens });
    return { ...r, provider: 'local', callsDelta: r.ok ? 1 : 0 };
  }

  // 离线/对话层：本地优先，云端兜底（受预算与白名单约束）
  if (!preferCloud && localAllowed(cfg.localBase)) {
    const r = await post({ base: cfg.localBase, model: cfg.localModel, key: cfg.localKey, messages, timeout: cfg.timeout, temperature, maxTokens });
    if (r.ok) return { ...r, provider: 'local', callsDelta: 1 };
  }

  if (!cloudAllowed(cfg)) return fail('cloud-not-configured', 'none');
  if (usedToday(cfg, now) >= cfg.budgetOffline) return fail('budget-exceeded', 'cloud');
  const r = await post({
    base: cfg.cloudBase, model: cfg.cloudModel, key: cfg.cloudKey,
    messages, timeout: cfg.timeout, temperature, maxTokens
  });
  if (r.ok) charge(cfg, 'cloud', now);
  return { ...r, provider: 'cloud', callsDelta: r.ok ? 1 : 0 };
}

module.exports = {
  chat,
  localAvailable: () => localAllowed(readCfg(path.join(__dirname, '..')).localBase),
  cloudAvailable: () => cloudAllowed(readCfg(path.join(__dirname, '..'))),
  budget: (root) => {
    const cfg = readCfg(root || path.join(__dirname, '..'));
    return { limit: cfg.budgetOffline, used: usedToday(cfg, Date.now()), mode: cfg.mode };
  },
  // 仅供测试/面板展示，绝不返回 key
  publicConfig: (root) => {
    const cfg = readCfg(root || path.join(__dirname, '..'));
    return { mode: cfg.mode, localBase: cfg.localBase, localModel: cfg.localModel,
      cloudBase: cfg.cloudBase, cloudModel: cfg.cloudModel, configured: cloudAllowed(cfg),
      localConfigured: localAllowed(cfg.localBase), hasLocalKey: Boolean(cfg.localKey),
      configFiles: cfg.configFiles || [] };
  },
  _internal: { dayKey, usedToday, localAllowed, cloudAllowed, privateHost, readCfg, configCandidates }
};
