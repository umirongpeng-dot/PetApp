'use strict';
// 本地模型管理：自动探测服务地址、关闭其它本地模型、按所选 GGUF 启动并连接。
// 主进程专用（Node / Electron main），不依赖渲染层。

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');

const LOCAL_ROOT = path.join(os.homedir(), 'local-llm');
const DEFAULT_PORT = 8080;
const DEFAULT_BASE = 'http://127.0.0.1:' + DEFAULT_PORT + '/v1';
const MODEL_PROCS = ['llama-server.exe', 'ollama.exe', 'ollama_llama_server.exe', 'llama-cli.exe'];
const CANDIDATE_BASES = [
  'http://127.0.0.1:8080/v1',
  'http://127.0.0.1:11434/v1',
  'http://127.0.0.1:8000/v1',
  'http://127.0.0.1:1234/v1',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:11434',
];

let managedPid = 0;

// 「停止本地模型」后的持久禁用状态：阻止自动拉起，直到用户显式选用/直接调用。
const STATE_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'PetApp');
const STATE_FILE = path.join(STATE_DIR, 'local-model-state.json');
let autoStartDisabled = false;
try {
  autoStartDisabled = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).autoStartDisabled === true;
} catch {}
function setAutoStartDisabled(value) {
  autoStartDisabled = !!value;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ autoStartDisabled }), 'utf8');
  } catch {}
}

/**
 * V5.0 · single-flight：并发 ensureConnected/switchModel 共享同一次探测与启动。
 * 原竞态：B站评分、对话、离线层多处同时调用 → 都看到"服务离线" → 各自 spawn
 * llama-server，卡爆内存。这里把整个"探测→启动→等待就绪"串行化，
 * 后到者复用先到者的结果，不再重复 spawn。
 */
const _flights = new Map();
function singleFlight(key, fn) {
  if (_flights.has(key)) return _flights.get(key);
  const p = Promise.resolve().then(fn).finally(() => { _flights.delete(key); });
  _flights.set(key, p);
  return p;
}

/** 启动参数：GPU 卸载层数。优先显式 ngl，其次 config.localModel.ngl，默认 -1（全部层上 GPU）。 */
function resolveNgl(opts) {
  if (Number.isFinite(Number(opts.ngl))) return Number(opts.ngl);
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'AppData', 'Local', 'StandalonePet', 'config.json'), 'utf8'));
    if (Number.isFinite(Number(cfg.localModel && cfg.localModel.ngl))) return Number(cfg.localModel.ngl);
  } catch {}
  return -1;
}

function normBase(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (s && !/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function probeOne(baseURL, timeout = 1500) {
  const b = normBase(baseURL);
  if (!b) return null;
  const urls = /\/v1$/i.test(b)
    ? [b + '/models', b.replace(/\/v1$/i, '') + '/models']
    : [b + '/v1/models', b + '/models'];
  for (const u of urls) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(timeout) });
      if (!res.ok) continue;
      const j = await res.json();
      if (j && Array.isArray(j.data)) {
        // 保留调用方期望的 /v1 前缀，确保后续 chat/completions 走 OpenAI 兼容路径。
        const useBase = /\/v1$/i.test(b) ? b : (u.includes('/v1/models') ? b + '/v1' : b);
        return {
          baseURL: useBase,
          models: j.data.map((m) => m.id).filter(Boolean),
        };
      }
    } catch {}
  }
  return null;
}

function runningProcesses() {
  const filter = MODEL_PROCS.map((n) => "Name='" + n + "'").join(' or ');
  const ps = 'Get-CimInstance Win32_Process -Filter "' + filter + '" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 6000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve([]);
        try {
          const raw = JSON.parse(String(stdout || '').trim() || '[]');
          resolve(Array.isArray(raw) ? raw : [raw]);
        } catch { resolve([]); }
      });
  });
}

function portFromCommand(cmd) {
  const m = String(cmd || '').match(/--port[= ]+(\d{2,5})/);
  return m ? Number(m[1]) : 0;
}

function modelFromCommand(cmd) {
  const m = String(cmd || '').match(/-m\s+("[^"]+\.gguf"|'[^']+\.gguf'|\S+\.gguf)/i);
  return m ? m[1].replace(/^["']|["']$/g, '') : '';
}

function sameModel(a, b) {
  const norm = (s) => String(s || '').replace(/\//g, '\\').toLowerCase();
  return !!a && norm(a) === norm(b);
}

/** 探测本机已启动的本地模型服务；不传地址时自动扫常见端口。
 * 返回 { ok, baseURL, models, error, running:[{pid,name,model,port}] } */
async function probe(baseURL) {
  try {
    const running = await runningProcesses();
    const infos = running.map((p) => ({
      pid: Number(p.ProcessId) || 0,
      name: String(p.Name || ''),
      model: modelFromCommand(p.CommandLine),
      port: portFromCommand(p.CommandLine),
      command: String(p.CommandLine || ''),
    }));
    const bases = [];
    const add = (u) => { const b = normBase(u); if (b && !bases.includes(b)) bases.push(b); };
    add(baseURL);
    for (const i of infos) if (i.port) add('http://127.0.0.1:' + i.port + '/v1');
    for (const b of CANDIDATE_BASES) add(b);
    for (const b of bases) {
      const r = await probeOne(b);
      if (r) return { ok: true, baseURL: r.baseURL, models: r.models, running: infos, error: '' };
    }
    return {
      ok: false,
      baseURL: '',
      models: [],
      running: infos,
      error: infos.length
        ? '本机有本地模型进程但未响应 /models（已试：' + bases.join('、') + '）'
        : ('未发现运行中的本地模型服务（已试：' + bases.join('、') + '），请先启动或点「选用」自动启动'),
    };
  } catch (e) {
    return { ok: false, baseURL: '', models: [], running: [], error: e.message };
  }
}

function findServerExe() {
  const candidates = [];
  if (process.env.LOCAL_LLM_SERVER) candidates.push(process.env.LOCAL_LLM_SERVER);
  candidates.push(path.join(LOCAL_ROOT, 'bin-cuda-new', 'llama-server.exe'));
  candidates.push(path.join(LOCAL_ROOT, 'bin-cuda', 'llama-server.exe'));
  candidates.push(path.join(LOCAL_ROOT, 'bin', 'llama-server.exe'));
  for (const p of candidates) if (p && fs.existsSync(p)) return p;
  try {
    for (const e of fs.readdirSync(LOCAL_ROOT, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(LOCAL_ROOT, e.name, 'llama-server.exe');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  return '';
}

function killPids(pids) {
  return Promise.all(pids.map((pid) => new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/F', '/T'],
      { timeout: 6000, windowsHide: true }, () => resolve());
  })));
}

/** 关闭其它本地模型进程（llama-server / ollama 等），只保留 keepPids 中的 PID。 */
async function stopOthers(keepPids = []) {
  const procs = await runningProcesses();
  const targets = procs.map((p) => Number(p.ProcessId) || 0)
    .filter((pid) => pid && !keepPids.includes(pid));
  await killPids(targets);
  if (targets.length) await sleep(600);
  return targets;
}

/** 关闭全部本地模型服务。 */
async function stop() {
  const killed = await stopOthers([]);
  managedPid = 0;
  setAutoStartDisabled(true);   // 关掉后不再被对话/探测/后台层自动拉起
  return { ok: true, killed, autoStartDisabled: true };
}

/** 启动/切换到指定 GGUF：关掉其它本地模型 → 启动所选模型 → 探测连接。
 * 入参 { model, baseURL, port, ngl, ctx }
 * 返回 { ok, baseURL, models, pid, exe, model, killed, error } */
async function switchModel(opts = {}) {
  const model = String(opts.model || '').trim();
  if (!model || !/\.gguf$/i.test(model) || !fs.existsSync(model)) {
    return { ok: false, error: 'GGUF 模型文件不存在：' + (model || '（未选择）') };
  }
  const exe = findServerExe();
  if (!exe) return { ok: false, error: '未找到 llama-server.exe（可设 LOCAL_LLM_SERVER 环境变量指向它）' };

  const running = await runningProcesses();
  const runningPid = running.find((p) => sameModel(modelFromCommand(p.CommandLine), model));
  const wantedPort = Number(opts.port) ||
    portFromCommand((baseFromProc(running, model)) || '') ||
    portFromUrl(opts.baseURL) || DEFAULT_PORT;
  const baseURL = 'http://127.0.0.1:' + wantedPort + '/v1';

  // 若目标模型已经在该端口上服务，直接复用，不重复启停。
  if (runningPid) {
    const same = await probeOne(baseURL);
    if (same) {
      setAutoStartDisabled(false);   // 用户显式选用后恢复自动连接
      return { ok: true, baseURL: same.baseURL, models: same.models,
        pid: Number(runningPid.ProcessId), exe, model, killed: [], reused: true, error: '' };
    }
  }

  const killed = await stopOthers([]);
  const ngl = resolveNgl(opts);
  const ctx = Number(opts.ctx) || 8192;
  const args = ['-m', model, '-c', String(ctx), '-ngl', String(ngl), '--host', '127.0.0.1', '--port', String(wantedPort)];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(exe) });
  managedPid = child.pid || 0;
  child.on('error', () => {});
  child.unref();

  const up = await waitFor(baseURL, Number(opts.waitMs) || 90000);
  if (!up) {
    if (child.pid) await killPids([child.pid]);
    managedPid = 0;
    return { ok: false, baseURL, models: [], pid: 0, exe, model, killed,
      error: '模型已启动但服务未就绪（' + baseURL + '），请检查 llama-server 日志/显存' };
  }
  setAutoStartDisabled(false);       // 用户显式选用后恢复自动连接
  return { ok: true, baseURL: up.baseURL, models: up.models, pid: child.pid || 0,
    exe, model, killed, reused: false, error: '' };
}

function baseFromProc(running, model) {
  const p = running.find((x) => sameModel(modelFromCommand(x.CommandLine), model));
  return p ? p.CommandLine : '';
}

function portFromUrl(u) {
  const m = String(u || '').match(/:(\d{2,5})(?:\/|$)/);
  return m ? Number(m[1]) : 0;
}

async function waitFor(baseURL, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await probeOne(baseURL, 1200);
    if (r) return r;
    await sleep(800);
  }
  return null;
}

/** 扫描常见目录的 GGUF 模型（与 main.js scanGguf 同源，供自动启动用） */
function scanGguf() {
  const home = os.homedir() || process.env.USERPROFILE || process.env.HOME || '';
  const roots = [
    path.join(home, 'local-llm', 'models'),
    path.join(path.dirname(__dirname), 'models'),   // <install>/resources/models
    path.join(__dirname, '..', 'models'),           // app/models
  ];
  const found = [];
  const walk = (dir, depth) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 4 && found.length < 100) walk(p, depth + 1);
        else if (e.isFile() && /\.gguf$/i.test(e.name)) {
          let size = 0;
          try { size = fs.statSync(p).size; } catch {}
          found.push({ file: p, size });
        }
      }
    } catch {}
  };
  for (const r of roots) if (r && fs.existsSync(r)) walk(r, 0);
  // 大文件优先（通常主模型），同尺寸按路径稳定排序
  return found.sort((a, b) => (b.size - a.size) || a.file.localeCompare(b.file));
}

/** 直接调用前的自动连接：
 *  ① 传了 GGUF 路径 → 关其它旧模型、启动所选模型并连接；
 *  ② 服务在线 → 直接复用（模型名自动取服务列表首个）；
 *  ③ 服务离线且没指定模型 → 自动扫描本机 GGUF，启动第一个并连接。
 *  这样"重启桌宠、关掉本地模型后从面板连接"也能一次成功。 */
async function ensureConnected(opts = {}) {
  let model = String(opts.model || '').trim();
  const wantBase = normBase(opts.baseURL) || DEFAULT_BASE;

  if (model && /\.gguf$/i.test(model) && fs.existsSync(model)) {
    if (autoStartDisabled && opts.explicit !== true) {
      return { ok: false, baseURL: wantBase, model, models: [],
        error: '本地模型已停止并禁用自动启动；请点「选用」或「直接调用」手动启动',
        autoStartDisabled: true };
    }
    const r = await switchModel(Object.assign({}, opts, { baseURL: wantBase }));
    if (!r.ok) return r;
    return { ok: true, baseURL: r.baseURL, model: path.basename(model, path.extname(model)),
      models: r.models, pid: r.pid, killed: r.killed, reused: !!r.reused, error: '' };
  }

  const probed = await probe(wantBase);
  if (probed.ok) {
    // 服务已在跑：模型名留空或给服务列表首个，llama.cpp 会忽略该字段。
    const choose = model || (probed.models || [])[0] || 'local-model';
    return { ok: true, baseURL: probed.baseURL, model: choose,
      models: probed.models, error: '' };
  }

  // 服务离线：自动挑一个本机 GGUF 启动（仅在用户显式调用时）
  if (!model) {
    if (autoStartDisabled && opts.explicit !== true) {
      return { ok: false, baseURL: wantBase, model, models: probed.models,
        error: '本地模型已停止并禁用自动启动；请点「选用」或「直接调用」手动启动',
        autoStartDisabled: true };
    }
    const models = scanGguf();
    if (models.length) {
      model = models[0].file;
      const r = await switchModel(Object.assign({}, opts, { model, baseURL: wantBase }));
      if (r.ok) return { ok: true, baseURL: r.baseURL,
        model: path.basename(model, path.extname(model)), models: r.models,
        pid: r.pid, killed: r.killed, autoStarted: model, reused: !!r.reused, error: '' };
      return r;
    }
  }
  return { ok: false, baseURL: wantBase, model, models: probed.models,
    error: probed.error || '未发现可用的本地模型服务或 GGUF 文件' };
}

/** 带系统提示词的对话调用（对话页 / 低语 / 日记共用），优先本地模型，失败返回 null 让调用方降级 */
async function chat(messages, opts = {}) {
  // V5.0：走 single-flight 入口，避免并发 chat 各自拉起 llama-server。
  const conn = await singleFlight('ensure', () => ensureConnected(opts || {}));
  if (!conn.ok) return null;
  try {
    const res = await fetch(conn.baseURL.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: conn.model,
        messages: messages || [],
        temperature: 0.85,
        chat_template_kwargs: { enable_thinking: false },
        max_tokens: Number(opts.maxTokens) || 2048,
      }),
      signal: AbortSignal.timeout(Number(opts.timeoutMs) || 60000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
  } catch { return null; }
}

// V5.0：对外入口加 single-flight。ensureConnected 内部会调 switchModel，
// 因此只锁外层入口，避免自锁死锁；手动 switchModel 用独立 key。
const _ensureLocked = (opts) => singleFlight('ensure', () => ensureConnected(opts));
const _switchLocked = (opts) => singleFlight('switch', () => switchModel(opts));
const _stopLocked = () => singleFlight('ensure', () => stop());

module.exports = {
  probe, probeOne, scanGguf, chat,
  findServerExe, runningProcesses, DEFAULT_BASE,
  switchModel: _switchLocked,
  ensureConnected: _ensureLocked,
  stop: _stopLocked,
};
