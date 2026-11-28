'use strict';
/**
 * V1.0 统一模型网关：本地优先 + 云端仅离线层。
 * 安全底线（不可突破）：
 *  - decision 层永不走云端（在线链确定性）
 *  - 本地端点仅 127.0.0.1 / localhost / [::1]
 *  - 云端仅 https + 显式配置主机 + 显式 apiKey，密钥不入日志/不回传渲染层
 *  - 每日预算硬上限，任何失败一律降级返回 ok:false，不抛错
 *  - 模型输出只当数据；调用方必须自行做白名单校验
 */
const fs = require('fs');
const path = require('path');

const LOCAL_HOST = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/i;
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

function readCfg(root) {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')) || {};
  } catch (_) {}
  const llm = cfg.llm || {};
  return {
    mode: String(process.env.PET_LLM_MODE || llm.mode || 'auto').toLowerCase(),
    localBase: String(process.env.PET_LOCAL_BASE_URL || llm.localBase || DEFAULT_LOCAL),
    localModel: String(process.env.PET_LOCAL_MODEL || llm.localModel || ''),
    cloudBase: String(process.env.PET_CLOUD_BASE_URL || llm.cloudBase || ''),
    cloudModel: String(process.env.PET_CLOUD_MODEL || llm.cloudModel || ''),
    cloudKey: String(process.env.PET_CLOUD_API_KEY || llm.cloudKey || ''),
    budgetOffline: clamp(process.env.PET_CLOUD_BUDGET || llm.budgetOffline || 8, 0, 200),
    timeout: clamp(process.env.PET_LLM_TIMEOUT || llm.timeout || DEFAULT_TIMEOUT, 1000, 60000),
    dataDir: String(process.env.PET_DATA_DIR || cfg.dataDir || '')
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
    const u = new URL(base);
    return LOCAL_HOST.test(`${u.protocol}//${u.host}`);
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
    const r = await post({ base: cfg.localBase, model: cfg.localModel, key: '', messages, timeout: cfg.timeout, temperature, maxTokens });
    return { ...r, provider: 'local', callsDelta: r.ok ? 1 : 0 };
  }

  // 离线/对话层：本地优先，云端兜底（受预算与白名单约束）
  if (!preferCloud && localAllowed(cfg.localBase)) {
    const r = await post({ base: cfg.localBase, model: cfg.localModel, key: '', messages, timeout: cfg.timeout, temperature, maxTokens });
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
      cloudBase: cfg.cloudBase, cloudModel: cfg.cloudModel, configured: cloudAllowed(cfg) };
  },
  _internal: { dayKey, usedToday, localAllowed, cloudAllowed }
};
