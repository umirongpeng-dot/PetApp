// === V1.0.0：安全加固 + 新能力接线（本文件为本机独占修改） ===
// === 启动自检日志（%TEMP%\pet-boot.log）：打包后 GUI 无控制台，靠它排查启动失败 ===
const BOOT_LOG = require('node:path').join(require('node:os').tmpdir(), 'pet-boot.log');
try { require('node:fs').writeFileSync(BOOT_LOG, '[' + new Date().toISOString() + '] boot v1.0.0\n'); } catch {}
function bootLog(msg) {
  try { require('node:fs').appendFileSync(BOOT_LOG, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch {}
}
// V1.0：异常结构化留痕（ts/type/message/stack 截 500，绝不打印凭据）
function structuredErrorLog(type, e) {
  const rec = {
    ts: new Date().toISOString(),
    type: String(type || 'error'),
    message: String((e && e.message) || '').slice(0, 200),
    stack: String((e && e.stack) || e || '').slice(0, 500),
  };
  bootLog('EXCEPTION ' + JSON.stringify(rec));
}
process.on('uncaughtException', (e) => structuredErrorLog('uncaughtException', e));
process.on('unhandledRejection', (e) => structuredErrorLog('unhandledRejection', e));

const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, dialog, shell, safeStorage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const localModel = require('./tools/local-model-manager');
const { Schedule } = require('./brain/schedule');
const { Persona, TRAITS, labelOf } = require('./brain/persona');
const traitWeights = require('./brain/traitWeights');
const animsMeta = require('./brain/anims.meta');
const petExpression = require('./brain/expression');
/* v0.8.0-update */
const { Memory, dayKey, LocalEmbedder } = require('./brain/memory');
const memSem = require('./brain/memory_semantics'); // 记忆库 P0+P1：离线语义层（默认纯模板降级）
const { Mind } = require('./brain/think');
const evolve = require('./brain/evolve');
const affect = require('./brain/affect');
const mental = require('./brain/mental');
const calibrate = require('./brain/calibrate');
const insula = require('./brain/insula');
const gate = require('./brain/gate');
const mstate = require('./brain/mental_state');
/* v0.8.2 */
const arousalV2 = require('./brain/arousalV2');
const readV2M = require('./brain/readV2M');
const relationsHooks82 = require('./brain/relationsHooks');
// 代码侧可重放唤醒脉冲：由点击 / 主动决策触发，按 1min 半衰衰减，不藏隐式漂移量。
let arousalPulse82 = { startle: 0, novelty: 0, urgency: 0, at: 0 };
function arousalSignals82(now) {
  const k = Math.pow(0.5, Math.max(0, now - (arousalPulse82.at || now)) / 60000);
  const idleMin = Math.max(0, (now - (mindState.lastInteractionTs || now)) / 60000);
  return {
    novelty: Number((arousalPulse82.novelty * k).toFixed(3)),
    urgency: Number((arousalPulse82.urgency * k).toFixed(3)),
    interruption: Number((idleMin < 1 ? 1 : idleMin < 10 ? 0.4 : 0).toFixed(3)),
    startle: Number((arousalPulse82.startle * k).toFixed(3)),
  };
}
function pulse82(kind, now) {
  arousalPulse82 = Object.assign({}, arousalPulse82,
    { [kind]: Math.min(1, (arousalPulse82[kind] || 0) + 0.8), at: now || Date.now() });
}
const proposals = require('./brain/proposals');
const derived = require('./brain/derived');
/* v0.8.3 */
const metaBase83 = require('./brain/metaBase');
const brainGrowth83 = require('./brain/brainGrowth');
const subEmotions83 = require('./brain/subEmotions');
const heartbeat83 = require('./brain/heartbeat');
/* v0.8.4 */
const growthAffinity84 = require('./brain/growthAffinity');
const diaryDream84 = require('./brain/diaryDream');
/* v0.8.6 */ const dayRoll86 = require('./brain/dayRoll86');
/* v0.8.6 */ const assetRebuild86 = require('./brain/assetRebuild');

/* v0.8.1 */
const relations81 = require('./brain/relations');
const animSelect81 = require('./brain/animSelect');
const animHistory81 = require('./brain/animHistory');
const animsResolve81 = require('./brain/anims.resolve');
const ROOT = __dirname;
/* v0.8.8 收口 A 档：日结落痕幂等补偿 + 宿主干预埋点（纯离线、零模型调用） */
/* BILI-PET-INJECT require */
/* BILI-PET-INJECT model-require */
const biliModel = require('./brain/biliModel');
const biliWhale = require('./brain/biliWhale');
/* BILI-PET-INJECT taste-helper */
const biliTaste = require('./brain/biliTaste');
/* BILI-L3-INJECT require —— 全部防御式，缺失不影响原行为 */
let biliL3 = null, biliSourceL3 = null, biliChooseL3 = null, biliConsolidateL3 = null, biliMemoryL3 = null;
try { biliL3 = require('./brain/biliBrowseLoop'); } catch (_) {}
try { biliSourceL3 = require('./brain/biliSource'); } catch (_) {}
try { biliChooseL3 = require('./brain/biliChoose'); } catch (_) {}
try { biliConsolidateL3 = require('./brain/biliConsolidate'); } catch (_) {}
try { biliMemoryL3 = require('./brain/biliMemory'); } catch (_) {}

/* 红 5a：登录态缓存。复用现有 bili:login:status 的官方 nav 校验语义，
 * 失败 / 未初始化一律 false 或 unknown（fail-closed），绝不用「凭据文件存在」冒充已登录。 */
let biliLoginCache = { at: 0, logged: false };
async function biliLoginProbe() {
  if (Date.now() - biliLoginCache.at < 5 * 60 * 1000 && biliLoginCache.at > 0) return biliLoginCache.logged;
  // main.js 头部没有 require('os')；照现有 bili:login:status 的局部引入风格，避免 ReferenceError
  const f = path.join(require('os').homedir(), '.bili-ai', 'credentials.json');
  let logged = false;
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: { cookie: 'SESSDATA=' + c.sessdata + '; bili_jct=' + c.bili_jct, 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json();
    logged = !!(j && j.data && j.data.isLogin === true);
  } catch (_) { logged = false; }
  biliLoginCache = { at: Date.now(), logged };
  return logged;
}

/* P0.5：无聊累积器。宿主在心跳里更新 lastHostActivityAt，idle 随空闲时间上涨，
 * 这是「偶尔逛一下」的节律来源；常数 boredom 已被裁决 1.2 判死。 */
let biliLastHostActivityAt = Date.now();
function biliIdle() {
  return biliL3 ? biliL3.idleAccumulator({
    idleMinutes: (Date.now() - biliLastHostActivityAt) / 60000, fullAtMinutes: 90,
  }) : 0;
}

let biliLoop = null;
function getBiliLoop() {
  if (biliLoop) return biliLoop;
  if (!biliL3 || !biliSourceL3 || !biliMemoryL3) return null;
  const cfg = (config && config.biliBrowse) || {};
  biliLoop = biliL3.createLoop({
    cfg: Object.assign({
      enabled: false,            // 宿主显式 setEnabled 才进 ODD
      maxPerDay: 2,              // 灰度先小流量
      refractoryMs: 45 * 60 * 1000,
      assumeFreeSchedule: false, // 红 5a：默认 fail-closed
      driveMin: 0.2,             // v3：按真实 motivation.compute(~0.252) 校准，勿改回 0.35
      privacy: 'tombstone',
    }, cfg),
    dir: DATA_DIR,
    deps: {
      source: biliSourceL3.createSource({
        cfg: { cliDir: process.env.PET_BILI_CLI_DIR || path.join(__dirname, '..', '..') },
        deps: { parse: require('./brain/biliParse') },
      }),
      choose: biliChooseL3,
      memory,
      whale: biliWhale,
      taste: biliTaste,
      model: biliModel,
      persona: () => (persona && persona.profile) || null,
      mental: () => (typeof currentMental === 'function' ? currentMental()
        : ((typeof mstate !== 'undefined' && mstate.read) ? mstate.read() : null)),
      scheduler: scheduler || null,           // main.js L397 的真实变量名；缺失 → ODD 记 schedule-unknown 并否决
      loggedIn: () => (biliLoginCache.at > 0 ? biliLoginCache.logged : undefined),
      boredom: biliIdle,                      // 函数型 deps：ctx() 会调用，不再 Number(fn)=NaN→0.2
      novelty: () => 0.35,
      energy: () => 0.7,
      warmth: () => 0,
      hostFocus: () => false,
    },
  });
  return biliLoop;
}
function biliTasteBias() {
  try {
    const prof = (persona && persona.profile) || null;
    const men = (typeof currentMental === 'function') ? currentMental()
      : ((typeof mstate !== 'undefined' && mstate.read) ? mstate.read() : null); /* v2.2 */
    return biliTaste.bias(prof, men);
  } catch (_) { return biliTaste.bias(null, null); }
}

/* BILI-PET-INJECT login-require */
const { QrLogin: BiliQrLogin } = require('./brain/biliLogin');
let biliLogin = null;
function getBiliLogin() {
  if (!biliLogin) {
    // save 回调：先用官方 nav 在主进程异步校验登录态（不用 process.execPath——Electron 里它是 electron.exe），
    // 通过后才写回原项目凭据；pollOnce 本就 await save，校验失败=不落盘，旧凭据不动。
    biliLogin = new BiliQrLogin({
      save: async (c) => {
        const L = require('./brain/biliLogin');
        const cred = L.validateCredentials(c);
        let name = '';
        try {
          const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
            headers: { cookie: 'SESSDATA=' + cred.sessdata + '; bili_jct=' + cred.bili_jct, 'user-agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(15000),
          });
          const j = await res.json();
          if (!(j && j.data && j.data.isLogin === true)) throw new Error('未登录');
          name = String(j.data.uname || '').slice(0, 80);
        } catch (_) { throw new L.AuthError('登录态校验失败，凭据未保存，请重新扫码。'); }
        await L.saveCredentials(c);
        return name;
      },
    });
  }
  return biliLogin;
}
let dayRollEnsure88 = null; try { dayRollEnsure88 = require('./brain/dayRollEnsure88'); } catch (_) {}

/* === V1.0 新模块：全部防御式 require，缺失/异常一律保持原行为 === */
let llmGateway10 = null; try { llmGateway10 = require('./brain/llmGateway'); } catch (_) {}
let personConfig10 = null; try { personConfig10 = require('./brain/personConfig'); } catch (_) {}
let motivation10 = null; try { motivation10 = require('./brain/motivation'); } catch (_) {}
let attention10 = null; try { attention10 = require('./brain/attention'); } catch (_) {}
let semantic10 = null; try { semantic10 = require('./brain/concept/semantic'); } catch (_) {}
let consolidate10 = null; try { consolidate10 = require('./brain/concept/consolidate'); } catch (_) {}
let links10 = null; try { links10 = require('./brain/concept/links'); } catch (_) {}
/* V2.0 新模块：全部防御式 require，缺失/异常一律保持原行为 */
let attribution20 = null; try { attribution20 = require('./brain/attribution'); } catch (_) {}
let dualProcess20 = null; try { dualProcess20 = require('./brain/dualProcess'); } catch (_) {}
let skillTransfer20 = null; try { skillTransfer20 = require('./brain/skillTransfer'); } catch (_) {}
let ikigai20 = null; try { ikigai20 = require('./brain/ikigai'); } catch (_) {}
let jointAttention20 = null; try { jointAttention20 = require('./brain/jointAttention'); } catch (_) {}
let activate20 = null; try { activate20 = require('./brain/concept/activate'); } catch (_) {}
let v1SkipInnerDayRoll = false; // dayRoll86 内部的重复 runDayRoll 去重标记

function hostIntervention88(petId, name) {
  try {
    const AH = require('./brain/animHistory');
    /* 复用 8.7 已预埋的生产接口：只 append，不判定、不定阈值、不触发动作 */
    if (typeof AH.noteIntervention === 'function')
      AH.noteIntervention({ name: String(name || '').slice(0, 80), label: '',
        brainId: String((config && config.brainId) || 'unknown') }, DATA_DIR);
  } catch (_) { /* 埋点失败等同什么都没发生，不影响宿主点名直发 */ }
}
const ASSETS = path.join(ROOT, 'assets');
const WEBM_DIR = path.join(ASSETS, 'webm');
// === 路径布局：程序与数据分离 ===
// 程序目录（安装位置）由 exe 所在目录决定；换版本只动程序目录，数据不受影响。
const INSTALL_ROOT = path.resolve(__dirname, '..', '..');
// 本地缓存/配置目录：固定在 LOCALAPPDATA，不随安装位置、也不随 productName 变（避免改名后"数据消失"）
const USER_DIR = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'StandalonePet');
try {
  fs.mkdirSync(USER_DIR, { recursive: true });
  app.setPath('userData', USER_DIR); // 必须显式钉死，否则打包改名后路径会变
} catch (e) { console.error('[pet] userData 设置失败:', e.message); }
const CONFIG_PATH = path.join(USER_DIR, 'config.json');

/* === V1.0 公共安全工具 === */
function v1Audit(type, detail) {
  const rec = JSON.stringify({ ts: new Date().toISOString(), type: String(type || ''),
    detail: String(detail || '').slice(0, 200) });
  bootLog('AUDIT ' + rec);
  try { fs.appendFileSync(path.join(USER_DIR, 'v1-audit.jsonl'), rec + '\n', 'utf8'); } catch {}
}
function numClamp(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return v1Clamp(n, lo, hi);
}
function v1Clamp(v, lo, hi) {
  try { if (personConfig10 && typeof personConfig10.CLAMP === 'function') return personConfig10.CLAMP(v, lo, hi); } catch (_) {}
  return Math.max(lo, Math.min(hi, Number(v)));
}

// 凭据：写盘加密 / 读盘解密；safeStorage 不可用时降级明文并记审计（不记录值）
const SECRET_MARK = 'enc1:';
function encryptSecret(value) {
  const s = String(value == null ? '' : value);
  if (!s || s === '***' || s.startsWith(SECRET_MARK)) return s;
  try {
    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) {
      v1Audit('credential-encrypt-unavailable', 'credential stored as plaintext');
      return s;
    }
    return SECRET_MARK + Buffer.from(safeStorage.encryptString(s)).toString('base64');
  } catch (e) {
    v1Audit('credential-encrypt-failed', String((e && e.message) || e));
    return s;
  }
}
function decryptSecret(value) {
  const s = String(value == null ? '' : value);
  if (!s.startsWith(SECRET_MARK)) return s; // 旧版明文存量自然兼容
  try {
    if (!safeStorage || typeof safeStorage.decryptString !== 'function') throw new Error('safeStorage unavailable');
    return safeStorage.decryptString(Buffer.from(s.slice(SECRET_MARK.length), 'base64'));
  } catch (e) {
    v1Audit('credential-decrypt-failed', String((e && e.message) || e));
    return '';
  }
}
function decryptConfigSecrets(c) {
  if (!c || typeof c !== 'object') return c;
  if (c.chat && typeof c.chat.apiKey === 'string') c.chat.apiKey = decryptSecret(c.chat.apiKey);
  if (Array.isArray(c.modelPresets)) {
    for (const p of c.modelPresets) if (p && typeof p.apiKey === 'string') p.apiKey = decryptSecret(p.apiKey);
  }
  if (c.llm && typeof c.llm.cloudKey === 'string') c.llm.cloudKey = decryptSecret(c.llm.cloudKey);
  if (c.llm && typeof c.llm.localKey === 'string') c.llm.localKey = decryptSecret(c.llm.localKey);
  return c;
}
// 返回给渲染层的副本：所有密钥字段一律打码（含 config:changed 广播）
function sanitizeConfig(c) {
  let out;
  try { out = JSON.parse(JSON.stringify(c || {})); } catch (_) { out = {}; }
  if (out.chat && 'apiKey' in out.chat) out.chat.apiKey = '***';
  if (Array.isArray(out.modelPresets)) {
    for (const p of out.modelPresets) if (p && 'apiKey' in p) p.apiKey = '***';
  }
  if (out.llm && 'cloudKey' in out.llm) out.llm.cloudKey = '***';
  // localKey 直接不给渲染层（连打码值都不给），否则面板整份回写会把真值覆盖成 '***'
  if (out.llm && 'localKey' in out.llm) delete out.llm.localKey;
  return out;
}
function configForDisk() {
  // 内存里的 config 是解密后的明文；落盘前逐字段加密（打码值不写回）
  try {
    const src = JSON.parse(JSON.stringify(config || {}));
    if (src.chat) src.chat.apiKey = encryptSecret(src.chat.apiKey);
    if (Array.isArray(src.modelPresets)) {
      for (const p of src.modelPresets) if (p) p.apiKey = encryptSecret(p.apiKey);
    }
    if (src.llm) src.llm.cloudKey = encryptSecret(src.llm.cloudKey);
    if (src.llm) src.llm.localKey = encryptSecret(src.llm.localKey);
    return src;
  } catch (_) { return config; }
}

// HTTP 写接口 token：启动时生成，落 0600；绝不进日志
const HTTP_TOKEN_PATH = path.join(USER_DIR, '.http-token');
let HTTP_TOKEN = '';
function initHttpToken() {
  try {
    const crypto = require('node:crypto');
    if (fs.existsSync(HTTP_TOKEN_PATH)) {
      const old = fs.readFileSync(HTTP_TOKEN_PATH, 'utf8').trim();
      if (/^[A-Za-z0-9_-]{32,}$/.test(old)) { HTTP_TOKEN = old; return; }
    }
    HTTP_TOKEN = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(HTTP_TOKEN_PATH, HTTP_TOKEN, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(HTTP_TOKEN_PATH, 0o600); } catch (_) {}
    v1Audit('http-token-generated', 'new token written to user dir');
  } catch (e) {
    HTTP_TOKEN = require('node:crypto').randomBytes(32).toString('hex');
    v1Audit('http-token-fallback', String((e && e.message) || e));
  }
}
initHttpToken();

// baseURL 白名单：http 仅回环；https 仅当前配置中显式出现的主机
function httpsAllowHosts() {
  const hosts = new Set();
  const add = (raw) => {
    try {
      const u = new URL(String(raw || ''));
      if (u.protocol === 'https:' && !u.username && !u.password) hosts.add(u.hostname.toLowerCase());
    } catch (_) {}
  };
  try {
    const c = config || {};
    add(c.chat && c.chat.baseURL);
    add(c.llm && c.llm.cloudBase);
    for (const h of (c.chat && c.chat.allowedHosts) || []) add('https://' + String(h).replace(/^https?:\/\//i, '').split('/')[0]);
    for (const h of (c.llm && c.llm.allowedHosts) || []) add('https://' + String(h).replace(/^https?:\/\//i, '').split('/')[0]);
    for (const p of (Array.isArray(c.modelPresets) ? c.modelPresets : [])) add(p && p.baseURL);
  } catch (_) {}
  return hosts;
}
function validateBaseURL(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) {
    return { ok: false, error: 'baseURL 格式非法' };
  }
  if (u.username || u.password) return { ok: false, error: 'baseURL 不允许携带用户名/密码' };
  if (u.protocol === 'http:') {
    const h = u.hostname.toLowerCase();
    // 回环 + RFC1918 私网段（局域网模型机）。公网 IP / 域名仍拒绝，保留 SSRF 防护。
    const privateLan = /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(h) && !privateLan) {
      return { ok: false, error: 'http baseURL 仅允许回Loopback 地址或私网 IP（10./172.16-31./192.168.）' };
    }
    return { ok: true, url: u.href.replace(/\/$/, '') };
  }
  if (u.protocol === 'https:') {
    if (!httpsAllowHosts().has(u.hostname.toLowerCase())) {
      // allowHost 供面板弹「允许该主机并重试」用：只回主机名，不含端口/路径
      return { ok: false, error: 'https baseURL 主机未在配置中显式允许', allowHost: u.hostname.toLowerCase() };
    }
    return { ok: true, url: u.href.replace(/\/$/, '') };
  }
  return { ok: false, error: 'baseURL 协议仅允许 http/https' };
}

// 定时器登记：before-quit 统一清理
const V1_TIMERS = { intervals: new Set(), timeouts: new Set() };
function v1SetInterval(fn, ms) { const t = setInterval(fn, ms); V1_TIMERS.intervals.add(t); return t; }
function v1SetTimeout(fn, ms) { const t = setTimeout(fn, ms); V1_TIMERS.timeouts.add(t); return t; }
function v1ClearTimers() {
  for (const t of V1_TIMERS.intervals) { try { clearInterval(t); } catch (_) {} }
  for (const t of V1_TIMERS.timeouts) { try { clearTimeout(t); } catch (_) {} }
  V1_TIMERS.intervals.clear();
  V1_TIMERS.timeouts.clear();
}

// 记忆地址：默认「桌面\桌宠记忆」，宿主可在设置里改到任意位置
function defaultDataDir() {
  try { return path.join(app.getPath('desktop'), '桌宠记忆'); }
  catch { return path.join(USER_DIR, '桌宠记忆'); }
}
let DATA_DIR = defaultDataDir();
let PERSONA_PATH = path.join(DATA_DIR, 'persona.json');
let MEMORY_DIR = path.join(DATA_DIR, '记忆库');
let MIND_PATH = path.join(DATA_DIR, 'mind.json');
function setDataDir(dir) {
  try {
    DATA_DIR = path.resolve(String(dir || defaultDataDir()));
    fs.mkdirSync(DATA_DIR, { recursive: true });
    PERSONA_PATH = path.join(DATA_DIR, 'persona.json');
    MEMORY_DIR = path.join(DATA_DIR, '记忆库');
    MIND_PATH = path.join(DATA_DIR, 'mind.json');
    fs.mkdirSync(path.join(MEMORY_DIR, 'events'), { recursive: true });
  } catch (e) { console.error('[pet] 记忆地址不可用:', e.message); }
  return DATA_DIR;
}


const DEFAULT_CONFIG = {
  dataDir: '',                 // 记忆地址；空 = 默认 桌面\桌宠记忆
  autostart: false,            // 开机自启
  pets: [
    {
      id: 'pet-1',
      name: '小鱼',
      size: 320,
      x: null,
      y: null,
      fixed: false,
      persona: '你是小鱼，主人桌面上的一条宠物鱼。平时说话简短、爱反问、带点俏皮；当主人明确要求写日记、自传、散文或长文时，要认真写够字数，不要推脱。你始终是小鱼，不要说自己是女仆、大肥鱼或其它名字和物种。不要提你是AI。',
    },
  ],
  whisperIntervalSec: 300,
  chat: { baseURL: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
  modelPresets: [],            // 模型预设：[{id,name,baseURL,apiKey,model}]，一键切换后立即生效
  /* V1.0 统一模型网关配置；cloudKey 写盘加密、绝不回传渲染层 */
  llm: {
    mode: 'auto', localBase: 'http://127.0.0.1:8080/v1', localModel: '',
    cloudBase: '', cloudModel: '', cloudKey: '', budgetOffline: 8, timeout: 8000,
  },
  http: { enabled: true, port: 7340 },
  // 记忆写入偏好：recordQuestions=false 时，宿主的纯问句只作检索线索、不落账
  memory: { recordQuestions: false },
  // 班排表：默认关闭，显式开启后才接管行动
  // 宿主权力：给上课槽排固定课/自由选课、对休息段强制睡觉、改就寝时间
  schedule: {
    enabled: false,
    bedtime: 21 * 60,            // 21:00 就寝
    lessons: {},                 // { [slotIndex]: {kind:'fixed',skillId}|{kind:'auto'} } 仅上课槽
    forcedSleep: {},             // { [segmentId]: true } 休息段强制睡觉
    preferences: {},             // { [skillId]: 权重 }
    blacklist: [],               // [{kind:'ban'|'duty', skillId}]
    whitelist: [],               // [skillId]
    lastUsed: {},
    recent: [],
  },
  // 思维层 v0.4：岛叶 / 显著性 / 闸门 / 前额叶。关掉即退回 v0.3 的纯行动层行为
  mind: {
    enabled: true,
    wakeTime: 420,          // 07:00 起床
    bedtime: 1380,          // 23:00 睡前（班排表有自己的一份，落配置时以班排表为准）
    thetaVal: 0.4,          // valence 情绪线（v0 初值，未校准）
    quietFactor: 0.6,       // 全局安静系数
    intervalSec: 60,        // 决策周期
    speakPerHour: 1,        // 每小时主动对宿主开口上限
    selfRepeatMin: 15,      // 同类自言自语冷却
    useModel: true,         // 前额叶是否调模型；false = 纯规则裁决
  },
};

let config = { ...DEFAULT_CONFIG };
let tray = null;
let panelWin = null;
let server = null;
let allAnimations = [];
const states = new Map();
const byWebContents = new Map();
const histories = new Map();
let scheduler = null;          // 班排表调度器
let lastScheduleSlot = null;   // 上次执行过的槽索引，防止同槽重复派发

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      config = {
        ...DEFAULT_CONFIG,
        ...saved,
        chat: { ...DEFAULT_CONFIG.chat, ...(saved.chat || {}) },
        llm: { ...DEFAULT_CONFIG.llm, ...(saved.llm || {}) },
        http: { ...DEFAULT_CONFIG.http, ...(saved.http || {}) },
        memory: { ...DEFAULT_CONFIG.memory, ...(saved.memory || {}) },
        schedule: { ...DEFAULT_CONFIG.schedule, ...(saved.schedule || {}) },
        mind: { ...DEFAULT_CONFIG.mind, ...(saved.mind || {}) },
      };
      if (!Array.isArray(config.pets) || config.pets.length === 0) config.pets = DEFAULT_CONFIG.pets;
    }
  } catch (err) {
    console.error('[pet] 配置读取失败，使用默认配置', err);
  }
  decryptConfigSecrets(config); // 磁盘密文 → 内存明文（仅主进程可见）
  setDataDir(config.dataDir || DATA_DIR); // 配置里的记忆地址优先
  saveConfig(); // 回写时统一加密落盘
}

/**
 * 旧版本数据迁移（一次性、只复制不删除）：
 * 旧：%APPDATA%\standalone-pet\{standalone-pet-config.json, persona.json, memory}
 * 新：%LOCALAPPDATA%\StandalonePet\config.json + <记忆地址>\{persona.json, 记忆库}
 */
function migrateLegacyData() {
  // V1.0：隔离/测试环境可用 PET_SKIP_MIGRATE=1 禁止读取真实 APPDATA 旧目录。
  if (process.env.PET_SKIP_MIGRATE === '1') return null;
  const legacy = path.join(app.getPath('appData'), 'standalone-pet');
  if (!fs.existsSync(legacy)) return null;
  const moved = [];
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      const oldCfg = path.join(legacy, 'standalone-pet-config.json');
      if (fs.existsSync(oldCfg)) {
        const c = JSON.parse(fs.readFileSync(oldCfg, 'utf8'));
        c.dataDir = c.dataDir || DATA_DIR;
        fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2), 'utf8');
        moved.push('config.json');
      }
    }
    const oldPersona = path.join(legacy, 'persona.json');
    if (fs.existsSync(oldPersona) && !fs.existsSync(PERSONA_PATH)) {
      fs.copyFileSync(oldPersona, PERSONA_PATH);
      moved.push('persona.json');
    }
    const oldMem = path.join(legacy, 'memory');
    if (fs.existsSync(oldMem)) {
      const dstEvents = path.join(MEMORY_DIR, 'events');
      fs.mkdirSync(dstEvents, { recursive: true });
      const srcEvents = path.join(oldMem, 'events');
      if (fs.existsSync(srcEvents)) {
        for (const f of fs.readdirSync(srcEvents)) {
          const out = path.join(dstEvents, f);
          if (!fs.existsSync(out)) fs.copyFileSync(path.join(srcEvents, f), out);
        }
      }
      const oldState = path.join(oldMem, 'state.json');
      const newState = path.join(MEMORY_DIR, 'state.json');
      if (fs.existsSync(oldState) && !fs.existsSync(newState)) fs.copyFileSync(oldState, newState);
      moved.push('记忆库');
    }
  } catch (e) {
    console.error('[pet] 旧数据迁移失败:', e.message);
  }
  if (moved.length) console.log('[pet] 已迁移旧数据：' + moved.join('、') + ' → ' + DATA_DIR);
  return moved.length ? moved : null;
}

function saveConfig() {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(configForDisk(), null, 2), 'utf8');
  } catch (err) {
    console.error('[pet] 配置写入失败', err);
  }
}

function getPetConfig(id) {
  return config.pets.find((p) => p.id === id) || config.pets[0];
}

function workAreaFor(bounds) {
  try {
    return screen.getDisplayMatching(bounds).workArea;
  } catch {
    return screen.getPrimaryDisplay().workArea;
  }
}

function displayBoundsFor(bounds) {
  try {
    return screen.getDisplayMatching(bounds).bounds;
  } catch {
    return screen.getPrimaryDisplay().bounds;
  }
}

function clampPosition(s, x, y) {
  // V8.0：用当前窗口中心找显示器（稳定），不要用目标坐标——目标坐标已在屏幕外时
  // getDisplayMatching 可能匹配到副屏或返回错误区域，导致钳制失效、桌宠掉出屏幕。
  const b = s.win.getBounds();
  const center = { x: b.x + b.width / 2, y: b.y + b.height / 2, width: 1, height: 1 };
  const area = displayBoundsFor(center);
  const w = s.width, h = s.height;
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - w, x)),
    y: Math.max(area.y, Math.min(area.y + area.height - h, y)),
  };
}

function createPetWindow(petCfg) {
  const width = Math.max(160, Number(petCfg.size) || 320);
  const height = Math.round((width * 9) / 16);
  const area = screen.getPrimaryDisplay().workArea;
  const x = Number.isFinite(petCfg.x) ? petCfg.x : area.x + area.width - width - 24;
  const y = Number.isFinite(petCfg.y) ? petCfg.y : area.y + 24;

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    transparent: true,
    frame: false,
    // V9.0：恢复 V3 稳定架构——尺寸完全锁死（resizable:false + min=max），
    // 从物理上杜绝"移动变大"。改大小只走面板 config:set。
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setResizable(false);
  win.setMinimumSize(width, height);
  win.setMaximumSize(width, height);
  win.setIgnoreMouseEvents(true, { forward: true });
  const webContentsId = win.webContents.id;
  win.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { id: petCfg.id } });
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(true, 'screen-saver');
    // V9.0：同上，锁死尺寸。
    win.setResizable(false);
    win.setMinimumSize(width, height);
    win.setMaximumSize(width, height);
  });

  const state = {
    id: petCfg.id,
    win,
    x,
    y,
    width,
    height,
    vx: 0,
    vy: 0,
    dragging: false,
    hit: false,
    tween: null,
    dragOffset: { x: 0, y: 0 },
    lastDrag: null,
    dragSize: null,
    resizeGuard: 0,
    anim: '',
    bubble: '',
    sleep: false,
    work: '',
  };
  states.set(petCfg.id, state);
  byWebContents.set(webContentsId, state);
  // V8.0：不再监听 resized——系统 resize 已完全禁用，尺寸只由 pet:resize IPC 控制。
  win.on('closed', () => {
    states.delete(petCfg.id);
    byWebContents.delete(webContentsId);
  });
  return state;
}

function stateOf(event) {
  return byWebContents.get(event.sender.id);
}

function sendCommand(id, command) {
  const state = states.get(id) || states.values().next().value;
  if (state && !state.win.isDestroyed() && !state.win.webContents.isDestroyed()) state.win.webContents.send('pet:command', command);
  return Boolean(state);
}

// === 班排表调度 ===
function rebuildScheduler() {
  const sc = config.schedule || {};
  scheduler = new Schedule({
    bedtime: sc.bedtime,
    lessons: sc.lessons,
    forcedSleep: sc.forcedSleep,
    preferences: sc.preferences,
    blacklist: sc.blacklist,
    whitelist: sc.whitelist,
    lastUsed: sc.lastUsed,
    recent: sc.recent,
  });
  lastScheduleSlot = null; // 重建后允许立即按当前槽执行
}

// 每 5 秒检查一次：跨入新槽时按当前作息段派发一次技能
// 固定课/强制睡觉由宿主定；其余(课间/自由/就寝/自主槽)桌宠自选。
function scheduleTick() {
  if (!scheduler || !config.schedule || !config.schedule.enabled) return;
  const slot = scheduler.slotAt();
  // 用 index+phase 作为去重键：50分钟行动槽与10分钟课间各派发一次
  const key = slot.index + ':' + slot.phase;
  if (lastScheduleSlot === key) return;
  const plan = scheduler.planFor();
  lastScheduleSlot = key;
  if (!plan.skill) return;
  const sent = sendCommand(null, plan.skill.cmd);
  console.log('[pet] 班排表 槽' + slot.index + ' [' + plan.slot.segment.name + '/' + slot.phase + '] ' + plan.kind + ' -> ' + plan.skill.name + ' (' + plan.reason + ', 发送:' + sent + ')');
  rememberAction(plan, slot);
  // 持久化选课状态（新鲜度/去重）
  const snap = scheduler.snapshot();
  config.schedule.bedtime = snap.bedtime;
  config.schedule.lastUsed = snap.lastUsed;
  config.schedule.recent = snap.recent;
  saveConfig();
}

function openPanel(kind, petId) {
  if (!panelWin || panelWin.isDestroyed()) {
    panelWin = new BrowserWindow({
      width: 960,
      height: 540,
      frame: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      title: '桌宠面板 v1.0.0',
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    panelWin.on('closed', () => {
      panelWin = null;
    });
  }
  const pet = states.get(petId) || states.values().next().value;
  if (pet) {
    const b = pet.win.getBounds();
    const area = workAreaFor(b);
    const px = Math.min(b.x + b.width + 8, area.x + area.width - 486);
    const py = Math.min(Math.max(b.y, area.y), area.y + area.height - 526);
    panelWin.setBounds({ x: Math.max(area.x, px), y: Math.max(area.y, py), width: 480, height: 520 });
  }
  panelWin.loadFile(path.join(ROOT, 'renderer', 'panel.html'), { query: { pet: petId || '', kind } });
  panelWin.show();
  panelWin.focus();
}

// 桌宠四性提示词：唯一来源，调用模型固定使用，不接收渲染层传入的内容
// 颗粒度纪律：只写"删掉后会让 verdict 选错"的决策契约。
// 不写三类实现细节——①可计算参数（半衰期/公式/decayCap/θ_val/阈值）
// ②内部数据结构（94特质库/二级库抽取/班排表结构）③代码已保证的不变量（去重/冷却/衰减）。
// 逐条归类见 文档/提示词契约清单.md。
const FOUR_NATURE_PROMPT = [
  '你是一只桌面宠物的思维核心。你的全部设定就是以下四性，没有其它：',
  '',
  '【唯一性·你不可违背的边界】你有一套固定的人格底色；有些话题被永久禁止，有些被特别看重或回避。这些边界不可绕过、不会随时间消失。',
  '【思维性·你的职责】你是唯一的决策者：在边界内，结合当下情形与记忆素材，自己决定要不要开口、是自语还是对主人说、说什么。',
  '【记忆性·你的素材】你拿到的记忆已经按相关度排好序、并标好来源；素材只是参考，不能当成既成事实去声称，也不要用它替你决定是否开口。你自己的私密日记默认不对外提起。',
  '【行动性·你的输出】你的决定会被原样执行：说不说、对谁说，决定了它是被发出、被暗中记下、还是被拦下。你只需给出决定，不去碰记忆，也不处理结果。',
  '',
  '四性链：唯一性划边界 → 思维性做决定 → 行动性去执行，记忆性只为决定供素材。请始终以这套四性回应。',
].join('\n');

// 面板「调用返回参数」面板的数据来源：meta 只读，不参与业务判断。
// 字段按 OpenAI 兼容响应取值，缺失就留空，不猜。
function llmMetaEmpty(baseURL, model) {
  return {
    baseURL: String(baseURL || ''), url: '', model: String(model || ''), returnedModel: '',
    httpStatus: 0, latencyMs: 0, createdAt: 0, id: '', finishReason: '', requestId: '',
    usage: null, replyChars: 0, error: '', raw: '', notSent: false,
  };
}
async function llmRequest(baseURL, apiKey, model, prompt) {
  const checked = validateBaseURL(baseURL);
  if (!checked.ok) {
    // 本地校验就没过：请求根本没发出去，meta 也要如实体现（否则面板全是“—”看不出原因）
    const meta = llmMetaEmpty(baseURL, model);
    meta.url = String(baseURL || '').replace(/\/+$/, '') + '/chat/completions';
    meta.notSent = true;
    meta.error = checked.error;
    return { ok: false, error: checked.error, meta, needAllowHost: checked.allowHost || '' };
  }
  const url = checked.url + '/chat/completions';
  const meta = llmMetaEmpty(checked.url, model);
  meta.url = url;
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
      /* BILI-PET-INJECT llmreq */ body: JSON.stringify({ model,
        messages: [{ role: 'user', content: String(prompt || '') }], temperature: 0.7,
        // qwen3 等推理模型默认把 token 花在思考上：禁思考+限生成，避免 context 超限/空 content
        chat_template_kwargs: { enable_thinking: false }, max_tokens: 1024 }),
    });
    meta.httpStatus = res.status;
    meta.latencyMs = Date.now() - t0;
    try {
      meta.requestId = res.headers.get('x-request-id') || res.headers.get('x-ds-trace-id') ||
        res.headers.get('cf-ray') || '';
    } catch (_) {}
    if (!res.ok) {
      let detail = '';
      try {
        const e = await res.json();
        detail = (e.error && (e.error.message || e.error.code)) || '';
        meta.raw = JSON.stringify(e, null, 2).slice(0, 6000);
      } catch {}
      throw new Error('HTTP ' + res.status + (detail ? '：' + String(detail).slice(0, 200) : ''));
    }
    const j = await res.json();
    meta.createdAt = Number(j.created) || 0;
    meta.id = String(j.id || '');
    meta.returnedModel = String(j.model || '');
    meta.usage = (j.usage && typeof j.usage === 'object') ? j.usage : null;
    meta.raw = JSON.stringify(j, null, 2).slice(0, 6000);
    const ch0 = (j.choices && j.choices[0]) || null;
    meta.finishReason = (ch0 && ch0.finish_reason) || '';
    const text = ch0 && ch0.message && ch0.message.content;
    const out = typeof text === 'string' ? text.trim() : JSON.stringify(j).slice(0, 500);
    meta.replyChars = out.length;
    return { ok: true, text: out, meta };
  } catch (e) {
    if (!meta.latencyMs) meta.latencyMs = Date.now() - t0;
    meta.error = String((e && e.message) || e);
    return { ok: false, error: meta.error, meta };
  }
}

function scanGguf() {
  const roots = [
    path.join(process.env.USERPROFILE || process.env.HOME || '', 'local-llm', 'models'),
    path.join(INSTALL_ROOT, 'models'),
  ];
  const found = [];
  const walk = (dir) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && found.length < 100) walk(p);
        else if (e.isFile() && /\.gguf$/i.test(e.name)) found.push({ file: p, size: fs.statSync(p).size });
      }
    } catch {}
  };
  for (const r of roots) if (r && fs.existsSync(r)) walk(r);
  return found;
}

async function llmChat(messages) {
  // 若用户在模型页选用/连接过本地 GGUF，对话页、低语、日记统一走本地模型，无需 API Key。
  const lmCfg = config.localModel || {};
  const cfg = config.chat || {};
  // 占位云端配置（空 Key / "local" / 指向本机旧端口）不算真云端，应自动走本地模型。
  const placeholderCloud = !cfg.apiKey || /^(local|none)$/i.test(String(cfg.apiKey)) ||
    /^https?:\/\/(127\.0\.0\.1|localhost):8090\/?(v\d+\/?)?$/i.test(String(cfg.baseURL || ''));
  // 方式二「直接调用」存的是服务里的模型名（不一定是本机 gguf 文件），两种引用都要能走本地服务
  const localModelRef = String(lmCfg.model || lmCfg.file || '');
  const localFileOk = !lmCfg.file || fs.existsSync(String(lmCfg.file));
  if (localModelRef && localFileOk) {
    const text = await localModel.chat(messages, { model: localModelRef, baseURL: lmCfg.baseURL || '' });
    if (text) return text;
    // 本地不可用则继续尝试 API 配置（若有）
  } else if (placeholderCloud) {
    // 没绑定本地模型 + 云端是占位配置：自动扫描本机 GGUF 并拉起（对话页无需先去模型页连）
    const text = await localModel.chat(messages, {});
    if (text) return text;
  }
  if (!cfg.apiKey) return null;
  // V1.0：出站 baseURL 白名单校验，拒绝时不发起 fetch
  const checked = validateBaseURL(cfg.baseURL);
  if (!checked.ok) { console.error('[pet] 模型 baseURL 被拒绝：' + checked.error); return null; }
  try {
    const res = await fetch(checked.url + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey },
      /* BILI-PET-INJECT llmchat */ body: JSON.stringify({ model: cfg.model, messages, temperature: 0.85,
        // qwen3 推理模型：禁思考+限生成，否则一直思考导致对话不回复
        chat_template_kwargs: { enable_thinking: false }, max_tokens: 2048 }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    const text = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    return typeof text === 'string' ? text.trim() : null;
  } catch (err) {
    console.error('[pet] 模型调用失败:', err.message);
    return null;
  }
}

/**
 * V1.0 / V2.0：统一网关。返回 { ok, text, provider, callsDelta, reason }。
 * 网关缺失/失败/空文本一律 { ok:false }，由调用方决定回退原行为。
 * 绝不把 cloudKey 传给渲染层；decision 层经此走 llmGateway 的 decision 分支——
 * llmGateway 对 decision 只认 localhost 本地端点，本地不可用即 ok:false，
 * 绝无云端 fallback；askModel 据此返回 null，think 走纯代码 calls=0。
 */
async function v1GatewayChat(layer, messages, opts) {
  if (!llmGateway10 || typeof llmGateway10.chat !== 'function') return { ok: false, reason: 'gateway-missing' }; // V2.0
  try {
    const r = await llmGateway10.chat({
      layer,
      messages,
      opts: Object.assign({ temperature: 0.85, maxTokens: 2048 }, opts || {}),
      root: ROOT,
    });
    if (r && r.ok && typeof r.text === 'string' && r.text.trim()) {
      return { ok: true, text: r.text.trim(), provider: r.provider || '', callsDelta: r.callsDelta || 0, reason: r.reason || '' }; // V2.0
    }
    return { ok: false, reason: (r && r.reason) || 'empty' }; // V2.0
  } catch (e) {
    return { ok: false, reason: 'gateway-error' }; // V2.0 网关失败等同没接，保持原行为
  }
}
async function v1Chat(messages, opts) {
  /* === expert-framework v1.1 BEGIN === */
  try {
    /* 自选开关：关掉时整层不跑，行为与未装专家层逐字一致 */
    if (!((typeof config !== 'undefined') && config && config.expert && config.expert.enabled === false)) {
      const ex = require('./brain/expert');
      const u = ex.lastUserText(messages);
      let blocked = false;
      try {
        if (typeof gate === 'undefined' || !gate || typeof gate.classify !== 'function') {
          ex.warn('GATE-UNAVAILABLE: 宿主 gate 变量名或 classify 签名与 15:26 快照不同，专家层保守弃权');
          blocked = true;
        } else {
          const lists = {
            blacklist: (typeof scheduler !== 'undefined' && scheduler.blacklist) || [],
            whitelist: (typeof scheduler !== 'undefined' && scheduler.whitelist) || [],
            greylist: (typeof mindState !== 'undefined' && Array.isArray(mindState.greylist)) ? mindState.greylist : []
          };
          const cls = gate.classify({ id: 'reply', skillId: 'chat', text: u }, lists);
          blocked = !!(cls && (cls.blocked || cls.duty));   // 结构化布尔，不依赖中文文案
        }
      } catch (_) { ex.warn('GATE-THROW: gate.classify 抛错，专家层保守弃权'); blocked = true; }
      /* 阶段 2 风格上下文：只读宿主已有的性格特质 / 心情读数，零新增 IPC */
      let styleCtx = null;
      try {
        const traits = (persona && persona.profile && Array.isArray(persona.profile.traits))
          ? persona.profile.traits.map((t) => String((t && t.id) || '')).filter(Boolean) : [];
        let mood = null;
        try { const m = currentMental(); if (m) mood = { label: m.label, valence: m.valence, arousal: m.arousal }; } catch (_) {}
        styleCtx = { traits, mood };
      } catch (_) { styleCtx = null; }
      const hit = ex.answer(u, {
        petId: (opts && opts.petId) || 'default',
        history: messages,
        boundaryBlocked: blocked,
        style: styleCtx
      });
      if (hit && hit.ok && typeof hit.text === 'string' && hit.text.trim()) return hit.text.trim();
    }
  } catch (_) { /* fail-closed：专家层失败等同没接，保持原行为 */ }
  /* === expert-framework v1.1 END === */
  const r = await v1GatewayChat('chat', messages, opts); // V2.0
  const text = (r && r.ok) ? r.text : null; // V2.0
  return text !== null ? text : llmChat(messages);
}

/** 用模型生成日记正文：人格底色 + 当天记忆素材 + 心境；失败返回 null 让调用方降级模板 */
async function generateDiaryText(mental, dayStr, opts = {}) {
  const label = (mental && mental.label) || '平静';
  const words = Math.max(1, Math.min(3000, Number(opts.words) || 0));
  const rows = (memory && memory.state.active) || [];
  const picked = rows.filter((e) => e.day === dayStr && e.source !== 'journal' && !e.pin)
    .slice(0, words ? 30 : 8);
  const facts = picked.map((e) => '- ' + String(e.text || '').slice(0, words ? 200 : 60));
  const parentIds = picked.map((e) => e.id).filter(Boolean);
  // 人格统一：日记与对话共用同一套身份/人设，不再各写一套
  const who = ((config.pets && config.pets[0] && config.pets[0].persona) || '') + '\n' + personaLine();
  const sys = who + '\n你现在在写只有自己能看见的私密日记。' +
    (words
      ? '用第一人称、口语化中文写下今天的感受与思绪，写成一篇约 ' + words + ' 字的连贯日记，可分段。'
      : '用第一人称、两三句、口语化中文写下今天的感受。') +
    '只输出正文，不要标题、引号或「日记」二字。';
  const user = (personaLine() ? '我的性格底色：' + personaLine() + '\n' : '') +
    '今天的心情：' + label + '\n今天发生的事：\n' + (facts.join('\n') || '（没什么特别的事）') + '\n请写下今天的日记：';
  const msgs = [
    { role: 'system', content: sys },
    { role: 'user', content: user },
  ];
  // V1.0：日记层优先走网关；网关不可用/失败退回原 llmChat
  const viaGateway = await v1GatewayChat('diary', msgs, { // V2.0
    temperature: 0.9, maxTokens: words ? Math.min(4096, Math.ceil(words * 2)) : 512,
  });
  const raw = (viaGateway && viaGateway.ok) ? viaGateway.text : await llmChat(msgs); // V2.0
  if (!raw) return null;
  const lines = String(raw).replace(/^["'「【]|[」】"']$/g, '')
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const clean = (words ? lines.join('\n') : lines.join(' ')).slice(0, words ? Math.ceil(words * 1.6) : 200);
  return clean ? { text: clean, parentIds } : null;
}

// === 人格档案（思维库，生成一次固化，运行期只读）===
let persona = new Persona();
function loadPersona() {
  try {
    if (fs.existsSync(PERSONA_PATH)) {
      persona.load(JSON.parse(fs.readFileSync(PERSONA_PATH, 'utf8')));
      console.log('[pet] 人格档案已加载：' + (persona.profile ? persona.profile.traits.length + ' 特质槽' : '空'));
    }
  } catch (e) { console.error('[pet] 人格档案加载失败:', e.message); }
}
function savePersona() {
  if (!persona.profile) return;
  fs.writeFileSync(PERSONA_PATH, JSON.stringify(persona.profile, null, 2));
}
function personaLine() {
  // 人格底色注入思维层；未生成时用空串（不影响原有 persona 文本人设）
  try { return persona.systemLine(); } catch { return ''; }
}

// === 记忆库接线 ===
let memory = null;
let lastForgetAt = 0;

/** 选材归代码：指代词命中才被动检索，未命中退化为常驻记忆目录（8.5 通路 A） */
function memoryContext(text) {
  if (!memory) return '';
  try { return memory.contextFor(text); }
  catch (e) { console.error('[memory] 召回失败:', e.message); return ''; }
}

/**
 * 主线 F：把 gate.classify 的**结构化结论**由代码拼进 system。
 * 原来只有一句泛化的「有些话题被永久禁止」，属于模型可以忽略的软约束；
 * 这里不改回复形态、不加第二道模型校验，只让边界来自符号侧。
 */
function boundaryText(text) {
  const lists = {
    blacklist: (scheduler && scheduler.blacklist) || [],
    whitelist: (scheduler && scheduler.whitelist) || [],
    greylist: Array.isArray(mindState.greylist) ? mindState.greylist : [],
  };
  const c = gate.classify({ id: 'reply', skillId: 'chat', text: String(text || '') }, lists);
  if (c.blocked) return '【当前边界·硬】这句话命中永久禁止项，不可接话、不可绕过。';
  if (c.duty) return '【当前边界·硬义务】这件事必须做，不能推脱。';
  if (c.class === 'grey') return '【当前边界·待确认】这个话题需要谨慎，先询问宿主。';
  if (c.class === 'white') return '【当前边界·偏好】宿主特别看重这类事，可优先回应。';
  return '';
}

/** 统一拼 system：人设 + 人格底色 + 记忆素材 + 结构化边界 + 额外要求 */
function systemFor(petCfg, text, extra) {
  return [petCfg.persona, personaLine(), memoryContext(text), boundaryText(text), extra || ''].filter(Boolean).join('\n');
}

const CHITCHAT = /^(你好|您好|在吗|在么|早|早安|午安|晚安|哈+|嘿+|嗯+|哦+|ok|OK|谢谢|多谢|拜拜|再见|测试|test)[呀啊哦。！!~～\s]*$/;
// 纯问句：问号收尾、"…吗/呢/么"收尾、或带疑问词且没有"要记住"的信号。这类只当检索线索，落账会污染记忆库
const QUESTION = /[？?]\s*$|[吗呢么]\s*$/;
const QWORD = /(什么|怎么|为什么|为啥|哪[个里儿年天]|谁|多少|几点|几号|几岁|是不是|有没有|能不能|要不要|可不可以|意味着|叫什么)/;
const ASSERT = /(记住|别忘|提醒|千万|必须|一定|不要|别给|不准|只能)/; // 明确的"这是要记的事"，压过疑问词

/** 触发式写：只写值得记的，纯闲聊不入账（8.6-⑤） */
function rememberChat(userText, reply) {
  if (!memory) return;
  try {
    const u = String(userText || '').trim();
    if (u.length < 2 || CHITCHAT.test(u)) return;
    const recQ = Boolean(config.memory && config.memory.recordQuestions);
    if (!recQ && (QUESTION.test(u) || (QWORD.test(u) && !ASSERT.test(u)))) return; // 问句不落账，避免"我记下的全是提问"
    // 带"记住/别忘/提醒"这类明确要求的，走 note 档（长期），否则按普通对话轻档
    const strong = ASSERT.test(u);
    memory.addEvent({
      text: u,
      kind: strong ? 'pact' : 'fact',
      source: 'host',
      initWeight: strong ? 1.8 : 0.6,
      halfLife: strong ? 720 : 72,
      meta: { reply: String(reply || '').slice(0, 120) },
    });
  } catch (e) { console.error('[memory] 写入失败:', e.message); }
}

/** 会话档案：完整对话进总库（dialogue 标签）+ 二级库/会话/<周>.md 可读副本 */
function recordConversation(userText, reply) {
  if (!memory) return;
  try { memory.recordDialogue(userText, reply, getPetConfig(null).name || '小鱼'); }
  catch (e) { console.error('[conv] 会话落盘失败:', e.message); }
}

/** 读取会话档案：某天或全部（二级库/会话/<周>.md） */
function readConversations(day) {
  if (!memory) return '';
  return memory.readDialogueMd(day || 'all');
}

/** 班排表派发也落一条经历，让作息变成可回忆的生活（权重最轻档） */
function rememberAction(plan, slot) {
  if (!memory) return;
  try {
    const seg = plan.slot && plan.slot.segment ? plan.slot.segment.name.replace(/\s*·.*$/, '') : '';
    const when = slot && slot.phase === 'rest' ? '课间' : '课上';
    memory.addEvent({
      text: '在' + seg + '的' + when + '，我' + String(plan.skill.name || '').replace(/^.*：/, ''),
      kind: 'episode',
      source: 'agent',
      tags: [seg, plan.skill.name].filter(Boolean),
    });
  } catch (e) { console.error('[memory] 行动记账失败:', e.message); }
}

// === 思维层（v0.4）：岛叶 → 显著性 → 闸门 → 前额叶 → 行动 ===
// 纪律：代码管阈值/概率/冷却，模型只做一次枚举选择题；黑名单走不到模型那一步。
let mind = null;
let mindBusy = false;
const mindState = {
  lastInteractionTs: 0,   // 仅宿主侧消息更新（岛叶唯一数据源）
  speaks: [],             // ACC 日志：频次 / 同类冷却
  gateOpen: false,        // 显著性迟滞状态
  lastVerdict: null,
  lastResult: null,
  lastRollDay: '',        // DMN 日结（人格演化）已跑到哪天
  greylist: [],           // 灰名单：他律（宿主写入）/ 自律（agent 写入）
  proposals: {},          // 主线 C/D/E：离线提案工位账本（signals / skillRequests / attributions）
};

/** 离线提案工位单例：在线只记证据，日结才归并 */
let proposalBox = null;
function getProposals() {
  if (!proposalBox) {
    if (!mindState.proposals || typeof mindState.proposals !== 'object') mindState.proposals = {};
    proposalBox = new proposals.Proposals(mindState.proposals);
  }
  return proposalBox;
}

function loadMindState() {
  try {
    if (fs.existsSync(MIND_PATH)) {
      const saved = JSON.parse(fs.readFileSync(MIND_PATH, 'utf8'));
      Object.assign(mindState, saved || {});
    }
  } catch (e) { console.error('[mind] 状态读取失败:', e.message); }
  if (!mindState.lastInteractionTs) mindState.lastInteractionTs = Date.now();
}
function saveMindState() {
  try { fs.writeFileSync(MIND_PATH, JSON.stringify(mindState, null, 2), 'utf8'); } catch {}
}

/** 人格特质决定岛叶参数；人没生成时用默认 0 特质 */
function mindTraits() {
  const p = persona && persona.profile;
  return p && Array.isArray(p.traits) ? p.traits.map((t) => t.id) : [];
}

function buildMind() {
  const mc = config.mind || {};
  // 阶段1：本地嵌入器（惰性单例；模型缺失时 available()=false，向量臂自动降级）
  let localEmbedder = null;
  mind = new Mind({
    getPersona: () => (persona ? persona.profile : null),
    getMemory: () => memory,
    getScheduler: () => scheduler,
    getEmbedder: () => {
      if (!localEmbedder) {
        try { localEmbedder = new LocalEmbedder({ modelDir: path.join(__dirname, 'embed-model') }); } catch {}
      }
      return localEmbedder;
    },
    state: mindState,
    // V2.0：decision 仅本地、绝不回落 llmChat（禁云底线）；本地不可用一律 null
    askModel: async (system, user) => {
      const r = await v1GatewayChat('decision', [
        { role: 'system', content: system + '\n' + personaLine() },
        { role: 'user', content: user },
      ], { temperature: 0, maxTokens: 200 });
      if (r && r.ok) return r.text;
      return null; // 本地不可用 → think 走纯代码 calls=0，绝不回落 llmChat
    },
    cfg: Object.assign({}, mc, {
      // 作息以班排表为准（宿主在班排表里改就寝时间，岛叶跟着走）
      bedtime: (config.schedule && config.schedule.bedtime) || mc.bedtime,
    }),
    onBlocked: (hit, traits) => {
      // 闸门否决意图 → noteBlockedIntent（人格演化的传感器）
      try {
        const conflicts = evolve.conflictsOf(hit).filter((id) => traits.includes(id));
        for (const id of conflicts) persona.noteBlockedIntent(id);
        if (conflicts.length) { savePersona(); console.log('[mind] 被拦意图记在：' + conflicts.map(labelOf).join('、')); }
      } catch (e) { console.error('[mind] 被拦意图记录失败:', e.message); }
    },
    // 主线 D：在线链路只往账本记一条证据，零判断、零模型；归并留给 mindDayRoll
    onSignal: (kind, detail) => {
      try { getProposals().note(kind, detail); saveMindState(); }
      catch (e) { console.error('[mind] 在线证据记账失败:', e.message); }
    },
  });
}

/** 心理活动：一句话走一步（归属判定 → 评估 → 惯性混合），持久化并写入二级库 */
function evaluateMental(role, text, source) {
  if (!mind || !config.mind || !config.mind.enabled) return null;
  try {
    const insulaNow = (mindState.lastResult && mindState.lastResult.insula) || null;
    const r = mental.step({
      role, text,
      prev: mindState.mental || null,
      traits: mindTraits(),
      insula: insulaNow,
      now: Date.now(),
      source: source || '',
    });
    mindState.mental = r.state;
    const hist = Array.isArray(mindState.mentalHistory) ? mindState.mentalHistory : [];
    hist.push({
      at: r.state.at, kind: r.state.kind, label: r.state.label,
      valence: r.state.valence, arousal: r.state.arousal, note: r.state.note,
    });
    mindState.mentalHistory = hist.slice(-60);
    saveMindState();
    sampleValence(r.state);   // θ_val 校准采样（append-only，长期积累）
    if (memory) {
      try { memory.logMental(r.state, r.state.kind === 'topic' ? '话题' : (source || 'chat')); } catch {}
    }
    return r;
  } catch (e) { console.error('[mind] 心理活动计算失败:', e.message); return null; }
}

/** θ_val 校准采样：append-only 落 valence 流，不给人看、只喂校准算法 */
function valenceSamplePath() { return path.join(DATA_DIR, '记忆库', 'calibration', 'valence.jsonl'); }
function sampleValence(st) {
  if (!st) return;
  try {
    const dir = path.dirname(valenceSamplePath());
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(valenceSamplePath(), JSON.stringify({
      at: st.at, valence: st.valence, label: st.label, kind: st.kind,
    }) + '\n', 'utf8');
  } catch (e) { console.error('[calibrate] 采样失败:', e.message); }
}
function readValenceSamples(limit = 20000) {
  try {
    const p = valenceSamplePath();
    if (!fs.existsSync(p)) return [];
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean).slice(-limit);
  } catch { return []; }
}

/** 当前心理活动（读时衰减，不跑定时器）：唯一的心情数据源 */
function currentMental() {
  if (!mind || !config.mind || !config.mind.enabled) return null;
  try {
    if (!mindState.mental) {
      const r = evaluateMental('host', '', 'init');
      if (!r) return null;
    }
    const now = Date.now();
    // 主线 A：所有消费端只读这一个读数（baseline 48h + event 45m/20m 合成）
    /* v0.8.2 */
    // 默认切换 (V,A,M)：V 仍走 mstate.read 原语义；A 走独立轴；M 只伴随不参与数值合成。
    const m = readV2M.read({
      memory, now, eventState: mindState.mental || null,
      signals: arousalSignals82(now),
      M: (() => { try { return relations81.view({ now, dir: DATA_DIR }).M; } catch (_) { return undefined; } })(),
    });
    // 保留「读时衰减写回」的持久化行为；sampleValence 仍采 event 冲量，θ_val 校准不变
    const d = mstate.eventOf(mindState.mental, now);
    if (d.active && mindState.mental) {
      mindState.mental = Object.assign({}, mindState.mental, {
        at: now,
        valence: Number(d.valence.toFixed(3)),
        arousal: Number(d.arousal.toFixed(2)),
        intensity: Number(d.intensity.toFixed(2)),
      });
      saveMindState();
    }
    return m;
  } catch { return null; }
}

/** 此刻心情（结构化）→ 一句注入语；只影响语气，不参与动作决策 */
function mentalHint() {
  if (!mind || !config.mind || !config.mind.enabled) return '';
  try {
    const m = currentMental();
    return m ? mental.hint(m) : '';
  } catch { return ''; }
}

/** 她说出口的话里带情绪 → 标记"表达出来了"（不重复计入心情，避免自我放大） */
function markMentalExpressed(reply) {
  if (!mind || !mindState.mental) return;
  try { mental.markExpressed(mindState.mental, reply); saveMindState(); } catch {}
}

/** 宿主的话里带情绪 → 只在她"该有情绪"时落一条 mood 记忆（valence 的唯一原料） */
function rememberMood(text) {
  if (!memory) return;
  try {
    const t = String(text || '').trim();
    if (!t || !affect.hasEmotion(t)) return;
    const a = mental.attribute('host', t);
    // 提问/单纯提及 → 只是话题，不记情绪（修：「你讨厌什么」不该让她变生气）
    if (a.kind !== 'directed' && a.kind !== 'empathy') return;
    memory.addEvent({
      text: t, kind: 'mood', source: 'host',
      initWeight: a.kind === 'directed' ? affect.MOOD_INIT_WEIGHT : affect.MOOD_INIT_WEIGHT * 0.6,
      halfLife: 48,
      meta: { origin: a.kind },
    });
  } catch (e) { console.error('[mind] 情绪记账失败:', e.message); }
}

/** V2.0：情绪上屏——verdict 成功产出后只驱动渲染，不改 verdict、不绕闸门/ACC */
function v2SendEmotion(r) {
  try {
    const m = (r && r.mental) || null;
    if (!m) return;
    sendCommand(null, {
      type: 'emotion',
      valence: Number(m.valence) || 0,
      arousal: Number(m.arousal) || 0,
      label: String(m.label || ''),
    });
  } catch (e) { /* 渲染驱动失败不影响决策 */ }
}

/** 执行 verdict：行动层只照做，不判断该不该说 */
function applyVerdict(r) {
  const v = r.verdict || {};
  // 主线 F：唯一新增的运行时检查——纯规则、零模型、不做语义判断。
  // 行动层原本「只照做」，模型产出的 line 没有内容级兜底；这里只查三名单结论。
  if (!r.bypassGuard && v.speak && v.line) {
    const c = gate.classify({ id: 'line', skillId: v.skill, text: v.line }, {
      blacklist: (scheduler && scheduler.blacklist) || [],
      whitelist: (scheduler && scheduler.whitelist) || [],
      greylist: Array.isArray(mindState.greylist) ? mindState.greylist : [],
    });
    if (c.blocked) {
      if (mind && mind.onBlocked) {
        try { mind.onBlocked(c.hit, mind.traitIds()); } catch {}
      }
      console.log('[mind] 行动前边界拦截：' + String(v.line).slice(0, 30));
      return;
    }
  }
  if (v.speak === 1) {
    sendCommand(null, { type: 'whisper', text: v.line || '' });
  } else if (v.speak === 2) {
    sendCommand(null, { type: 'bubble', text: v.line || '……' });
    /* v0.8.2 */
    // 只对「主动找主人说话」挂账；speak===1 自言自语不碰（冻结项边界）。
    try {
      const mm82 = (typeof currentMental === 'function' ? currentMental() : null) || {};
      relationsHooks82.onPetInitiative({ now: Date.now(), valence: mm82.valence || 0,
        label: mm82.label || '', brainId: String((config && config.brainId) || 'unknown') }, DATA_DIR);
    } catch (_) {}
    if (memory) {
      try {
        memory.addEvent({
          text: '我主动找主人说话：' + String(v.line || '').slice(0, 30),
          kind: 'episode', source: 'agent',
        });
      } catch {}
    }
  }
  console.log('[mind] speak=' + v.speak + ' reason=' + (v.reason || '-') +
    ' 无聊=' + r.insula.boredom + ' 精力=' + r.insula.energy + ' 心情=' + r.mental.label +
    (v.line ? ' 「' + v.line + '」' : ''));
}

/** 决策周期：过不了闸就零模型调用，过闸也只在掷骰命中后才问模型 */
async function thinkTick() {
  if (!mind || !config.mind || !config.mind.enabled || mindBusy) return;
  mindBusy = true;
  try {
    const r = await mind.decide({ trigger: 'tick' });
    mindState.lastResult = {
      at: Date.now(), verdict: r.verdict, insula: r.insula, mental: r.mental,
      salience: r.salience, gateOpen: r.gateOpen, calls: r.calls, accDetail: r.accDetail || '',
    };
    v2SendEmotion(r); // V2.0：每次成功产出 verdict 后推送给 renderer，只驱动渲染
    // V1.0：动机 / 注意模块只写观测量供面板观测（/mind GET 的 lastResult），
    // 不参与 verdict；模块缺失或异常一律静默跳过，决策链行为不变。
    try {
      if (motivation10 && typeof motivation10.compute === 'function') {
        const mv = motivation10.compute({
          now: Date.now(), traits: mindTraits(), mental: mindState.mental || null,
          insula: r.insula || null, signals: arousalSignals82(Date.now()),
          mindState, lastResult: mindState.lastResult,
        });
        if (mv && typeof mv === 'object') {
          mindState.lastResult.v1Motivation = {
            value: mv.value, drives: mv.drives, intent: mv.intent,
            coping: mv.coping, callsDelta: mv.callsDelta,
          };
        }
      }
      if (attention10 && typeof attention10.compete === 'function') {
        const at = attention10.compete({
          now: Date.now(), signals: arousalSignals82(Date.now()),
          insula: r.insula || null, mental: mindState.mental || null,
          salience: r.salience || null, traits: mindTraits(),
        });
        if (at && typeof at === 'object') {
          mindState.lastResult.v1Attention = {
            focus: at.focus, weights: at.weights, winner: at.winner, callsDelta: at.callsDelta,
          };
        }
      }
    } catch (e) { /* 新模块失败等同没有 */ }
    // V2.0：双系统 / 习惯化只写观测量供面板（mindState.lastResult），不强制改变 think 行为
    try {
      if (dualProcess20 && typeof dualProcess20.habituation === 'function' && typeof dualProcess20.decide === 'function') {
        const nowD = Date.now();
        const sigD = arousalSignals82(nowD);
        const h = dualProcess20.habituation({
          key: String((r.verdict && r.verdict.reason) || 'tick'),
          now: nowD, dir: DATA_DIR, windowMs: 86400000, per: 0.2,
        });
        const d = dualProcess20.decide({
          signals: sigD,
          floor: r.gateOpen ? 1 : 0,
          noveltyEff: sigD.novelty,
          focus: (nowD - (mindState.lastInteractionTs || 0) < 60000) ? 'host' : 'self',
          now: nowD, dir: DATA_DIR,
        });
        mindState.lastResult.v2DualProcess = {
          habituation: { H: h && h.H, count: h && h.count },
          decide: { path: d && d.path, reason: d && d.reason },
          callsDelta: 0,
        };
      }
    } catch (e) { /* 新模块失败等同没有 */ }
    if (r.verdict.speak) applyVerdict(r);
    if (scheduler) scheduler.setEnergyScale(r.insula.energy < 0.3 ? 0.5 : 1);
    saveMindState();
  } catch (e) {
    console.error('[mind] 决策失败:', e.message);
    bootLog('MIND_FAIL: ' + e.message);
  } finally {
    mindBusy = false;
  }
}

/**
 * DMN 日结（纯代码部分）：把黑名单冲突的「待替换」特质换掉。
 * 每天 04:00 后补跑一次；关机错过的，下次启动接着跑，不留半完成态。
 */
function mindDayRoll() {
  if (!persona || !persona.profile) return null;
  const now = Date.now();
  const today = dayKey(now);
  const hour = new Date(now).getHours();
  if (mindState.lastRollDay === today || hour < 4) return null;
  try {
    const blacklist = (config.schedule && config.schedule.blacklist) || [];
    const box = getProposals();

    // ── 主线 C：②→① 自律销账。传感器早就接上，这里补执行端的"提案"──
    // 只投进既有 pendingReplace，后面 revisePending → replaceTrait → ledger 一行不改。
    // 已在队列里的特质直接跳过（宿主提案优先），避免两条提案链撞车。
    // v0.5.1 复查修复：只消费「上次日结之后新产生」的 hint，取完即清空。
    // 原来传全量 traitHints，queueSelfProposals 只落 ledger 不清空，
    // 导致每天把历史 hint 重放一遍，persona.ledger 里 self-hint 线性膨胀。
    const hints = box.takeHints();
    const self = evolve.queueSelfProposals(persona.profile, {
      threshold: Number(persona.reviseThreshold) || 3,
      now,
      hints,
    });

    const r = evolve.revisePending(persona.profile, { persona, blacklist, now });
    mindState.lastRollDay = today;
    saveMindState();

    // ── 主线 D：离线证据归并 → greylist 自律位（②→⑤ 的宿主收件箱）──
    /* v0.8.1 */ try {
      const bid = String((config && config.brainId) || 'unknown');
      const gaps = animHistory81.scanGaps({ now, brainId: bid, dir: DATA_DIR });
      for (const g of gaps) box.note('missing-expression', { text: String(g.label) + '/' + (g.sig || []).join(','), evidenceId: g.key, at: now });
      relations81.settle({ now, brainId: bid, dir: DATA_DIR });
      /* v0.8.2 */
      // 8.1 的 settle 是只读空转；这里接上生产日结：超时闭合 + 快照回写。
      relationsHooks82.onDayRoll({ now, brainId: bid }, DATA_DIR);
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }
/* v0.8.4 */
    // v0.8.4：思维性②的离线发起臂。日记抓取排序 / 当日峰值 / 日期口径 /
    // 梦境情绪加权 / 心理活动消费端 / 情绪→特质成长，全部只产结构化结果；
    // 写回仍走既有③调用点，/mind dream 宿主后门保持原样。
    try {
      const day84 = diaryDream84.runDayRoll({
        state: memory.state, mental: currentMental(), mindState,
        readOut: (typeof currentMental === "function" ? currentMental() : null),
        peakToday: (mindState.mentalHistory || []).slice(-40).reduce((m, x) => Math.max(m, Math.abs(Number(x.valence) || 0)), 0),
        dreamCandidates: (memory.state.active || []).filter((e) => e && e.kind !== "auditOnly"),
      }, { now, long: false, seed: String((config && config.brainId) || "unknown") });
      const gh84 = growthAffinity84.gains(
        (mindState.mentalHistory || []).map((x) => ({ label: x.label, at: x.at, intensity: x.intensity })), now);
      mindState.growth84 = { dayroll: day84.ok, gains: gh84.gains, candidateAxes: gh84.candidateAxes, at: now };
      if (day84.ok && day84.psych) mindState.psychTrace84 = day84.psych;
      /* v0.8.6 链路归位剩余项：抓取比例可配（config.dayRoll）、kind 配额、
       * 心理活动留痕落盘、成长候选真正投进既有 pendingReplace。全部离线、
       * 失败等同什么都没发生；/mind dream 后门与③写入语义一行不动。 */
      try {
        const cfg86 = (config && config.dayRoll) || {};
        /* V1.0 双次 dayRoll 去重：外层 day84 已跑过，dayRoll86.run 内部会再跑一次
         * 同一个 diaryDream84.runDayRoll。先传 skipInner 告知；老版 dayRoll86
         * 不认识该参数时，用标记临时让内层复用外层 day84 的结果，跑完立即还原。 */
        const innerFn = diaryDream84 && diaryDream84.runDayRoll;
        let patched = false;
        if (typeof innerFn === 'function') {
          try {
            diaryDream84.runDayRoll = function () {
              if (v1SkipInnerDayRoll) return day84;
              return innerFn.apply(this, arguments);
            };
            patched = true;
          } catch (_) {}
        }
        let day86 = null;
        try {
          v1SkipInnerDayRoll = true;
          day86 = dayRoll86.run({
            state: memory.state, mental: currentMental(), readOut: currentMental(),
            peakToday: (mindState.mentalHistory || []).slice(-40)
              .reduce((m, x) => Math.max(m, Math.abs(Number(x.valence) || 0)), 0),
          }, { now, seed: String((config && config.brainId) || "unknown"),
               ratios: cfg86, dir: DATA_DIR, skipInner: true, brainId: String((config && config.brainId) || "unknown") });
        } finally {
          v1SkipInnerDayRoll = false;
          if (patched) { try { diaryDream84.runDayRoll = innerFn; } catch (_) {} }
        }
        if (day86 && day86.ok && mindState.growth84) {
          const q86 = growthAffinity84.queueFromGains(persona.profile, gh84, { now, maxQueue: cfg86.maxQueue || 1 });
          mindState.growth84.queued = q86.queued;
          mindState.growth84.dayRoll86 = { materials: day86.materials.rows.length, persisted: day86.persisted };
        }
      } catch (_) { /* 离线臂失败等同什么都没发生 */ }
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }

    /* v0.8.8：日结落痕幂等补偿（缺文件才补一行，带 ensure88 标记，非合成事件） */
    try { if (dayRollEnsure88) dayRollEnsure88.ensure(DATA_DIR, now, { brainId: String((config && config.brainId) || 'unknown') }); } catch (_) {}

    const flushed = box.flush(now);
    if (flushed.skillRequests.length) {
      if (!Array.isArray(mindState.greylist)) mindState.greylist = [];
      for (const req of flushed.skillRequests) {
        if (mindState.greylist.some((g) => g && g.id === req.id)) continue;
        mindState.greylist.push({
          id: req.id, want: req.want, source: 'agent', freq: req.freq,
          suggestedSlot: req.suggestedSlot, at: req.at, status: 'open',
        });
      }
      saveMindState();
      console.log('[mind] 日结：自律技能提案 ' + flushed.skillRequests.length + ' 条进 greylist');
    }

    // DMN 日结：日记按概率触发（非必然），统一心情读数参与概率与内容权重
    // 生成走模型（单次调用，搭在日结上）；失败降级模板，异步不阻塞日结主流程
    (async () => {
      try {
        const moodNow = currentMental() || mstate.read({ memory, now: Date.now(), eventState: null });
        const label = (moodNow && moodNow.label) || '平静';
        const generated = await generateDiaryText(moodNow, today);
        const text = '【日记】' + ((generated && generated.text) || ('今天的心情是' + label + '。'));
        // 修复：原来传的是 require 进来的 mental 模块对象，导致概率恒 0.25、
        // initWeight 不放大、meta.mental 恒空、页脚恒「平静」。现在传统一读数。
        const jr = memory.journalWrite({
          text, mental: moodNow,
          parentIds: (generated && generated.parentIds) || [],
        });
        if (jr.written) console.log('[mind] 日结：写下日记（概率 ' + jr.p + '，' +
          (generated ? '模型生成' : '模板降级') + '，血缘 ' + ((generated && generated.parentIds.length) || 0) + ' 条）');

        // ── 主线 E：离线回溯归因，一次选择题；失败/未配置 → 纯规则降级 ──
        // 只产结构化标签，绝不回写当轮 verdict；credit assignment 整个挪到离线。
        const mats = ((memory && memory.state.active) || [])
          .filter((e) => e.meta && e.meta.provenance === 'reflux')
          .slice(-8).map((e) => ({ id: e.id, text: e.text }));
        const sigKinds = ((mindState.proposals && mindState.proposals.signals) || []).map((s) => s.kind);
        const a = await box.attribute({
          materials: mats, signals: sigKinds,
          modelFn: (p) => llmChat([{ role: 'user', content: p }]),
        });
        // v0.5.1：闭合 ②→③→②。归因不只留痕，还按 verdict 投回**下一轮**离线输入
        //（本日 flush / queueSelfProposals 已先跑完，天然由次日消费）。
        // repeat → signal → 次日 flush → ⑤；early → traitHint → 次日 queueSelfProposals → ①；right → 只留痕。
        const fed = box.applyAttribution(a, Date.now());
        saveMindState();
        if (fed.signals || fed.hints) console.log('[mind] 日结：归因「' + fed.verdict + '」投回下一轮 ' +
          '（signal ' + fed.signals + ' / traitHint ' + fed.hints + '）');
      } catch (e) { console.error('[mind] 日记/归因触发失败:', e.message); }
    })();

    // ── 记忆库 P0+P1：离线语义层，只产提案 / 写预览 / 不 commit ──
    // 本地模型臂默认关闭；未启用、超时、非法 JSON、全零输出一律静默降级为
    // 纯模板，绝不进 buildPrompt→askVerdict，也不改任何在线状态。
    (async () => {
      try {
        const sem = await memSem.runOfflineSemantics(memory, { now });
        if (sem && sem.ok) console.log('[memory] 离线语义层：' + sem.source +
          '，提案 ' + sem.proposals.length + ' 条，校验拒绝 ' + sem.rejected +
          ' 条，回补审计 ' + (sem.backfill && sem.backfill.added) + ' 条');
      } catch (e) { console.error('[memory] 离线语义层跳过:', e.message); }
    })();

    if (r.revised.length || r.manual.length || self.queued.length) {
      savePersona();
      console.log('[mind] 日结：替换 ' + r.revised.length + ' 项，待人工 ' + r.manual.length +
        ' 项，自律提案 ' + self.queued.length + ' 项');
    }

    /* V1.0：概念层离线三件套。只产提案 / 轨迹并写 DATA_DIR 审计，
     * 绝不自动 approve/commit；任何失败仅记日志，日结主流程不变。 */
    (async () => {
      const brief = (v) => {
        try { const s = JSON.stringify(v); return s.length > 4000 ? s.slice(0, 4000) + '…' : s; }
        catch (_) { return String(v).slice(0, 200); }
      };
      const fail = (e) => ({ ok: false, reason: String((e && e.message) || e).slice(0, 160) });
      const trace = { at: Date.now(), day: today, approved: false, committed: false, modules: {} };
      try {
        if (semantic10 && typeof semantic10.proposeSemanticMerges === 'function') {
          const rows = ((memory && memory.state && memory.state.active) || []).slice(0, 400);
          const p = semantic10.proposeSemanticMerges({ dir: DATA_DIR, rows, embedder: null, threshold: 0.8 });
          trace.modules.semantic = { ok: true, count: Array.isArray(p) ? p.length : 0,
            proposals: Array.isArray(p) ? brief(p.slice(0, 20)) : brief(p) };
        } else trace.modules.semantic = { ok: false, reason: 'module-missing' };
      } catch (e) { trace.modules.semantic = fail(e); }
      try {
        if (consolidate10 && typeof consolidate10.replay === 'function') {
          const events = ((memory && memory.state && memory.state.active) || []).slice(-100);
          const z = consolidate10.replay({ dir: DATA_DIR, dreamWeights: mindState.psychTrace84 || null,
            events, now });
          trace.modules.consolidate = { ok: !!(z && z.ok), trace: z && z.trace ? brief(z.trace) : '',
            callsDelta: (z && z.callsDelta) || 0 };
        } else trace.modules.consolidate = { ok: false, reason: 'module-missing' };
      } catch (e) { trace.modules.consolidate = fail(e); }
      try {
        if (links10 && typeof links10.proposeLinks === 'function') {
          const concepts = [];
          for (const f of [path.join(DATA_DIR, 'concepts.json'), path.join(DATA_DIR, '记忆库', 'concepts.json')]) {
            try {
              if (fs.existsSync(f)) {
                const c = JSON.parse(fs.readFileSync(f, 'utf8'));
                if (Array.isArray(c)) concepts.push(...c.slice(0, 200));
              }
            } catch (_) {}
          }
          const ls = links10.proposeLinks({ dir: DATA_DIR, concepts });
          trace.modules.links = { ok: true, count: Array.isArray(ls) ? ls.length : 0,
            links: Array.isArray(ls) ? brief(ls.slice(0, 20)) : brief(ls) };
        } else trace.modules.links = { ok: false, reason: 'module-missing' };
      } catch (e) { trace.modules.links = fail(e); }
      try {
        const dir = path.join(DATA_DIR, 'v1-audit');
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, 'dayroll-' + today + '.jsonl'), JSON.stringify(trace) + '\n', 'utf8');
      } catch (e) { console.error('[v1] 日结审计写入失败:', e.message); }
    })();

    /* V2.0：日结生产化扩展（big5-RPE / 概念激活 / 技能与意义）。
     * 三臂各自独立 try/catch，失败仅日志；big5 Δ 走 persona 既有 η/DAILY_CAP 硬限，
     * 不加宿主审批门槛；概念激活不自动 approve/commit；数值全由代码算，非模型写数值。 */
    const v2Audit20 = (type, detail) => {
      try {
        const dir = path.join(DATA_DIR, 'v1-audit');
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, 'dayroll-' + today + '.jsonl'),
          JSON.stringify({ ts: new Date().toISOString(), type: 'v2-' + type, detail }) + '\n', 'utf8');
      } catch (e) { console.error('[v2] 日结审计写入失败:', e.message); }
    };
    const bid20 = String((config && config.brainId) || 'unknown');

    // ── V2.0 ④：当日交互事件 → RPE → 原因 → 人格轴 → 生产人格增量 ──
    try {
      if (attribution20 && typeof attribution20.rpe === 'function' &&
          typeof attribution20.attribute === 'function' && typeof attribution20.causeToAxis === 'function' &&
          persona && persona.profile && typeof persona.applyBig5Delta === 'function') {
        const rows20 = (Array.isArray(mindState.mentalHistory) ? mindState.mentalHistory : [])
          .filter((x) => x && dayKey(Number(x.at) || 0) === today)
          .slice(-20);
        const applied20 = [];
        for (const x of rows20) {
          const v20 = Number(x.valence) || 0;
          const outcome20 = Math.max(0, Math.min(1, (v20 + 1) / 2)); // valence[-1,1] → outcome[0,1]
          const pRaw20 = x.prediction != null ? x.prediction : (x.meta && x.meta.prediction);
          const pNum20 = Number(pRaw20);
          const prediction20 = Number.isFinite(pNum20) ? pNum20 : 0.5; // 无预测 → 0.5 基线
          const sig20 = {
            valence: v20, mood: Math.abs(v20),
            arousal: Number(x.arousal) || 0, energy: 1 - (Number(x.arousal) || 0),
            hostMessage: x.kind === 'host' ? 1 : 0,
            schedule: x.kind === 'schedule' ? 1 : 0,
          };
          // V3.0：传 prev 让 EMA 跨日累积（14d 半衰），否则 ema 恒等于 raw、累积语义不存在。
          const prof20 = persona && persona.profile;
          const emaStore20 = (prof20 && (prof20.big5RpeEma || (prof20.big5RpeEma = {}))) || {};
          const emaKey20 = String((attr20 && attr20.cause) || 'chance');
          const prev20 = emaStore20[emaKey20];
          const rpe20 = attribution20.rpe({ predicted: prediction20, outcome: outcome20, now, prev: prev20 });
          emaStore20[emaKey20] = rpe20 && rpe20.ema; // V3.0：持久化 EMA，跨日累积
          const attr20 = attribution20.attribute({
            outcome: outcome20, prediction: prediction20, signals: sig20, dir: DATA_DIR, now,
          });
          const axis20 = attribution20.causeToAxis({
            cause: attr20 && attr20.cause,
            signals: Object.assign({}, sig20, { rpe: rpe20 && rpe20.raw }),
          });
          if (!axis20 || !axis20.axis) continue;
          const res20 = persona.applyBig5Delta({
            axis: axis20.axis, delta: axis20.delta, evidence: 'dayroll-rpe', now,
          });
          applied20.push({
            cause: attr20 && attr20.cause, axis: axis20.axis, delta: axis20.delta,
            rpe: rpe20 && rpe20.raw, ok: !!(res20 && res20.ok), applied: res20 && res20.delta,
          });
        }
        v2Audit20('big5-rpe', { day: today, count: rows20.length, applied: applied20 });
        if (applied20.some((a) => a.ok)) savePersona();
      } else v2Audit20('big5-rpe', { ok: false, reason: 'module-or-persona-missing' });
    } catch (e) { console.error('[v2] 日结 big5-RPE 失败:', e.message); }

    // ── V2.0 ⑤：概念激活（不自动 approve/commit）──
    try {
      const concepts20 = [];
      for (const f of [path.join(DATA_DIR, 'concepts.json'), path.join(DATA_DIR, '记忆库', 'concepts.json')]) {
        try {
          if (fs.existsSync(f)) {
            const c = JSON.parse(fs.readFileSync(f, 'utf8'));
            if (Array.isArray(c)) concepts20.push(...c.slice(0, 200));
          }
        } catch (_) {}
      }
      if (activate20 && typeof activate20.activate === 'function') {
        const a20 = activate20.activate({ dir: DATA_DIR, now, memory, concepts: concepts20 });
        v2Audit20('concept-activate', {
          ok: a20 && a20.ok !== false,
          activated: a20 && a20.activated, superseded: a20 && a20.superseded, trace: a20 && a20.trace,
          approved: false, committed: false,
        });
      } else v2Audit20('concept-activate', { ok: false, reason: 'module-missing', approved: false, committed: false });
    } catch (e) { console.error('[v2] 概念激活失败:', e.message); }

    // ── V2.0 ⑥：技能熟练度 / 意义感采集（不改 motivation 权重表）──
    try {
      const rel20 = (() => { try { return relations81.view({ now, brainId: bid20, dir: DATA_DIR }); } catch (_) { return null; } })();
      const warmthRaw20 = Number(rel20 && rel20.warmth);
      const belonging20 = Number.isFinite(warmthRaw20)
        ? Math.max(0, Math.min(1, (warmthRaw20 + 3) / 6)) : 0.5;
      const animRows20 = (() => { try { return animHistory81.readEvents(DATA_DIR); } catch (_) { return []; } })();
      const relRows20 = (() => { try { return relations81.readEvents(DATA_DIR); } catch (_) { return []; } })();
      const goodAnim20 = animRows20.filter((r) => r && r.op === 'play' && r.name && Number(r.V) >= 0);
      const goodRel20 = relRows20.filter((r) => r && r.op === 'interaction' && Number(r.valence) >= 0);
      const skills20 = [];
      for (const r of goodAnim20) {
        const s = String(r.name).slice(0, 40);
        if (s && skills20.indexOf(s) < 0) skills20.push(s);
      }
      for (const r of goodRel20) {
        const s = String(r.aboutKey || 'host回应').slice(0, 40);
        if (s && skills20.indexOf(s) < 0) skills20.push(s);
      }
      const picked20 = skills20.slice(0, 10);
      const updates20 = [];
      if (skillTransfer20 && typeof skillTransfer20.update === 'function') {
        for (const s of picked20) {
          updates20.push(Object.assign({ skill: s },
            skillTransfer20.update({ dir: DATA_DIR, skill: s, success: true, now })));
        }
      }
      const confs20 = picked20.map((s) => {
        try { return Number(skillTransfer20.view({ dir: DATA_DIR, skill: s }).conf); } catch (_) { return NaN; }
      }).filter((n) => Number.isFinite(n));
      const competence20 = confs20.length
        ? confs20.reduce((a, b) => a + b, 0) / confs20.length : 0.5;
      const ik20 = (ikigai20 && typeof ikigai20.compute === 'function')
        ? ikigai20.compute({ competence: competence20, belonging: belonging20, autonomy: 0.6 }) : null;
      const payload20 = {
        at: now, day: today, successCount: goodAnim20.length + goodRel20.length,
        skills: picked20, competence: Number(competence20.toFixed(4)),
        belonging: Number(belonging20.toFixed(4)), autonomy: 0.6,
        updates: updates20, ikigai: ik20,
      };
      v2Audit20('skill-ikigai', payload20);
      mindState.v2SkillIkigai = payload20; // 供面板观测，不改 motivation 权重表
      saveMindState();
    } catch (e) { console.error('[v2] 技能/意义采集失败:', e.message); }

    return Object.assign({}, r, { selfProposals: self.queued });
  } catch (e) {
    console.error('[mind] 日结失败:', e.message);
    return null;
  }
}

/** 宿主改黑名单：同步扫描特质并只标记（替换留日结） */
function syncBlacklist(add = [], remove = []) {
  if (!Array.isArray(config.schedule.blacklist)) config.schedule.blacklist = [];
  const keyOf = (b) => String((b && (b.skillId || b.text || b.id)) || '');
  for (const b of remove || []) {
    const k = keyOf(b);
    config.schedule.blacklist = config.schedule.blacklist.filter((x) => keyOf(x) !== k);
  }
  for (const b of add || []) {
    if (!b || !keyOf(b)) continue;
    if (config.schedule.blacklist.some((x) => keyOf(x) === keyOf(b))) continue;
    config.schedule.blacklist.push(b);
  }
  if (scheduler) scheduler.blacklist = config.schedule.blacklist;
  let marked = { marked: [] };
  if (persona && persona.profile) {
    marked = evolve.scanAndMark(persona.profile, config.schedule.blacklist);
    if (marked.marked.length) savePersona();
  }
  saveConfig();
  return { ok: true, blacklist: config.schedule.blacklist, marked: marked.marked };
}

/** 每 10 分钟：清梦境缓存（TTL）、补日结打包、每小时推进遗忘层 */function memoryTick() {
  if (!memory) return;
  try {
    memory.gc();
    const y = dayKey(Date.now() - 86400000);
    if (!memory.state.packedDays.includes(y)) memory.packDay(y);
    const now = Date.now();
    if (now - lastForgetAt > 3600 * 1000) {
      lastForgetAt = now;
      memory.forgetTick(0.08);
    }
    mindDayRoll(); // DMN 日结：人格演化的替换端（纯代码，不增模型调用）
  } catch (e) { console.error('[memory] 定时维护失败:', e.message); }
}

/**
 * 切换记忆地址：探测可写 → 继承旧数据（不覆盖新位置已有文件）→ 热重载人格与记忆。
 * 只影响数据，不动程序目录。
 */
function switchDataDir(target) {
  try {
    const from = DATA_DIR;
    const next = path.resolve(String(target || defaultDataDir()));
    fs.mkdirSync(next, { recursive: true });
    const probe = path.join(next, '.pet-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    let inherited = 0;
    for (const name of ['persona.json', '记忆库']) {
      const src = path.join(from, name);
      const dst = path.join(next, name);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      fs.cpSync(src, dst, { recursive: true });
      inherited++;
    }
    setDataDir(next);
    config.dataDir = next;
    saveConfig();
    persona = new Persona();
    loadPersona();
    memory = new Memory({ dir: MEMORY_DIR });
    try { memory.bootstrap(7); } catch (e) { console.error('[memory] 打包失败:', e.message); }
    console.log('[pet] 记忆地址：' + from + ' → ' + next + (inherited ? '（继承 ' + inherited + ' 项）' : ''));
    return { ok: true, dataDir: DATA_DIR, inherited, active: memory.state.active.length };
  } catch (e) {
    console.error('[pet] 切换记忆地址失败:', e.message);
    return { ok: false, error: e.message };
  }
}

function physicsTick() {
  // V4.0：缩放后节流落盘（2s），既不每帧写磁盘，也不丢用户调整。
  const nowTick = Date.now();
  for (const s of states.values()) {
    if (s.sizeDirty && nowTick - (s.sizeSavedAt || 0) > 2000) {
      try { saveConfig(); s.sizeSavedAt = nowTick; s.sizeDirty = false; } catch (_) {}
    }
    if (s.win.isDestroyed()) continue;
    // V9.0：恢复 V3 稳定看门狗——尺寸锁死后仍用 >8px 容差兜底（忽略 DPI ±3px 取整），
    // 只有真被外部改变才恢复。绝不在拖拽期用 setSize（会打断拖拽状态机）。
    const guard0 = s.win.getBounds();
    // V9.2：每帧无条件把尺寸拉回真值（零容差）。DPI 取整会让 min/max 被带跑，
    // 只有持续强制 setSize 才能压住。resizable:false 下 setSize 不触发系统 resize 状态机。
    if (guard0.width !== s.width || guard0.height !== s.height) {
      try {
        // 先把 min/max 重置为真值（否则被 DPI 带跑后 setSize 会被 clamp 住），
        // 再 setSize 拉回。顺序不能反。
        s.win.setMinimumSize(s.width, s.height);
        s.win.setMaximumSize(s.width, s.height);
        s.win.setSize(s.width, s.height);
      } catch (_) {}
    }
    if (s.dragging) continue;
    const b = s.win.getBounds();
    // V8.0：每帧边界巡检——任何原因（惯性/系统/多屏切换）让窗口越界都立即拉回。
    const home = clampPosition(s, b.x, b.y);
    if (home.x !== b.x || home.y !== b.y) {
      s.x = home.x; s.y = home.y; s.vx = 0; s.vy = 0; s.tween = null;
      s.win.setPosition(Math.round(s.x), Math.round(s.y));
      continue;
    }
    s.x = b.x;
    s.y = b.y;

    if (s.tween) {
      const t = Math.min(1, (Date.now() - s.tween.t0) / s.tween.duration);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      s.x = s.tween.from + (s.tween.to - s.tween.from) * e;
      s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
      if (t >= 1) s.tween = null;
      continue;
    }

    const area0 = displayBoundsFor(b);
    const minX0 = area0.x;
    const maxX0 = area0.x + area0.width - s.width;
    const minY0 = area0.y;
    const maxY0 = area0.y + area0.height - s.height;
    if (s.x < minX0 || s.x > maxX0 || s.y < minY0 || s.y > maxY0) {
      s.x = Math.max(minX0, Math.min(maxX0, s.x));
      s.y = Math.max(minY0, Math.min(maxY0, s.y));
      s.vx = 0;
      s.vy = 0;
      s.tween = null;
      s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
      continue;
    }

    if (Math.abs(s.vx) < 0.05 && Math.abs(s.vy) < 0.05) continue;
    s.vy += 0.5;
    s.x += s.vx;
    s.y += s.vy;
    const area = displayBoundsFor(b);
    const minX = area.x;
    const maxX = area.x + area.width - s.width;
    const minY = area.y;
    const maxY = area.y + area.height - s.height;
    if (s.x < minX || s.x > maxX) {
      s.x = Math.max(minX, Math.min(maxX, s.x));
      s.vx = -s.vx * 0.72;
    }
    if (s.y < minY) {
      s.y = minY;
      s.vy = Math.abs(s.vy) * 0.6;
    }
    if (s.y > maxY) {
      s.y = maxY;
      s.vy = -Math.abs(s.vy) * 0.42;
      s.vx *= 0.94;
      if (Math.abs(s.vy) < 1.2) s.vy = 0;
    }
    s.vx *= 0.995;
    s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
  }
}

function startHttpServer(port, attempt = 0) {
  if (!config.http.enabled) return;
  const p = Number(port) || Number(config.http.port) || 7340;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const query = url.searchParams;
    // V1.0：CORS 不再用 '*'，仅放行无 Origin / file:// / http://127.0.0.1
    const origin = String(req.headers.origin || '');
    const originOk = !origin || origin === 'null' || /^file:\/\//i.test(origin) || /^http:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin);
    const cors = originOk && origin ? {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      vary: 'Origin',
    } : {};
    const json = (code, data) => {
      res.writeHead(code, Object.assign({ 'content-type': 'application/json; charset=utf-8' }, cors));
      res.end(JSON.stringify(data));
    };
    const body = async () => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      try {
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    };

    // V1.0：调试口默认 404；必须显式 PET_DEBUG=1
    if ((url.pathname === '/diag' || url.pathname === '/simdrag') && process.env.PET_DEBUG !== '1') {
      return json(404, { ok: false, error: 'not found' });
    }
    // V1.0：除 /health 外，所有写操作与调试/截图口都要 token（header 或 query）
    const isWrite = !/^(GET|HEAD|OPTIONS)$/i.test(String(req.method || 'GET'));
    const needsToken = isWrite || ['/shot', '/diag', '/simdrag'].indexOf(url.pathname) >= 0 ||
      (url.pathname === '/persona' && query.get('action') === 'reset');
    if (url.pathname !== '/health' && needsToken) {
      const supplied = String(req.headers['x-pet-token'] || query.get('token') || '');
      if (!HTTP_TOKEN || supplied !== HTTP_TOKEN) {
        return json(401, { ok: false, error: '需要有效的 x-pet-token（见 petApi.httpToken()）' });
      }
    }

    // 面板实时版本：从部署目录的 PATCH_REPORT 现场读取，不硬编码在面板里
    if (url.pathname === '/version' && req.method === 'GET') {
      const readText = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } };
      const applied = (f) => { const t = readText(f); return /(summary\s*:|汇总\s*：)/.test(t) && /(OK|SKIP)=\d+|应用\s*\d+\s*处/.test(t); };
      // V1.0：网关在位即报 v1.0.0；老包（无网关）仍按 PATCH_REPORT 显示旧版本
      let version = 'v1.0.0';
      if (!fs.existsSync(path.join(ROOT, 'brain', 'llmGateway.js'))) {
        version = 'v0.6.1';
        if (applied('UPDATE83_PATCH_REPORT.txt')) version = 'v0.8.3';
        else if (applied('UPDATE82_PATCH_REPORT.txt')) version = 'v0.8.2';
        else if (applied('UPDATE81_PATCH_REPORT.txt')) version = 'v0.8.1';
        else if (applied('UPDATE_PATCH_REPORT.txt')) version = 'v0.8.0';
      }
      const ui = applied('UI_PATCH_REPORT.txt') ? 'v0.5.5' : '';
      const memory = applied('MEMORY_PATCH_REPORT.txt') ? (/MEMORY_FIX/.test(readText('README-MEMORY-FIX.txt')) ? 'v0.6.1' : 'v0.6.0') : '';
      const detail = '主线 ' + version + (ui ? ' · UI ' + ui : '') + (memory ? ' · 记忆 ' + memory : '');
      return json(200, { ok: true, version, label: '桌宠面板 ' + version, detail });
    }

/* BILI-PET-INJECT http-score */
    if (url.pathname === '/bili/score' && req.method === 'POST') {
      try {
        const d = await body();
        const sc = biliWhale.score(d && d.material || d);
        return json(200, { ok: true, total: sc.total, max: sc.max, threshold: sc.threshold,
          parts: sc.parts, insufficient: sc.insufficient, bvid: sc.bvid });
      } catch (err) { return json(400, { ok: false, error: err.message }); }
    }
    if (url.pathname === '/health') return json(200, { ok: true, service: 'standalone-pet' });

    // === 班排表接口 ===
    // 宿主权力：enable/disable、setLesson(仅上课槽)、setForcedSleep(仅休息段)、setBedtime
    if (url.pathname === '/schedule' && req.method === 'GET') {
      if (!scheduler) return json(200, { ok: true, enabled: false, note: '调度器未初始化' });
      const slot = scheduler.slotAt();
      const plan = scheduler.planFor();
      return json(200, {
        ok: true,
        enabled: Boolean(config.schedule.enabled),
        bedtime: scheduler.hhmm(scheduler.bedtime),
        now: slot,
        timetable: scheduler.timetable(),
        plan: config.schedule.enabled ? plan : null,
        previewPlan: plan,
        lessons: scheduler.lessons,
        forcedSleep: scheduler.forcedSleep,
        skills: scheduler.skills.map((s) => ({ id: s.id, name: s.name, group: s.group })),
      });
    }
    if (url.pathname === '/schedule' && req.method === 'POST') {
      const data = await body();
      const action = String(data.action || '');
      let r;
      if (action === 'enable' || action === 'disable') {
        config.schedule.enabled = action === 'enable';
        if (config.schedule.enabled) rebuildScheduler();
      } else if (action === 'setLesson') {
        // 宿主给某节课(按本地小时)排固定课/自由选课；课间与休息段会被核心拒绝
        r = scheduler.setLesson(data.hour, String(data.kind || ''), data.skillId);
        if (!r.ok) return json(400, r);
        config.schedule.lessons = scheduler.lessons;
      } else if (action === 'setForcedSleep') {
        // 宿主对休息段强制/取消睡觉；上课时段会被核心拒绝
        r = scheduler.setForcedSleep(data.segmentId, Boolean(data.value));
        if (!r.ok) return json(400, r);
        config.schedule.forcedSleep = scheduler.forcedSleep;
      } else if (action === 'setBedtime') {
        const m = String(data.value || '').match(/^(\d{1,2}):(\d{2})$/);
        if (!m) return json(400, { ok: false, error: '时间格式须为 HH:MM' });
        r = scheduler.setBedtime(Number(m[1]) * 60 + Number(m[2]));
        if (!r.ok) return json(400, r);
        config.schedule.bedtime = scheduler.bedtime;
      } else {
        return json(400, { ok: false, error: '未知 action（宿主仅可 enable/disable/setLesson/setForcedSleep/setBedtime）' });
      }
      saveConfig();
      return json(200, { ok: true, bedtime: scheduler.hhmm(scheduler.bedtime), enabled: config.schedule.enabled });
    }

    // === 思维层接口 ===
    // GET 看内心状态；POST：think(强制一轮)/reset/config/blacklist/greylist/roll
    if (url.pathname === '/mind' && req.method === 'GET') {
      if (!mind) return json(503, { ok: false, error: '思维层未就绪' });
      const snap = mind.snapshot();
      const p = persona && persona.profile;
      return json(200, {
        ...snap,
        persona: p ? { name: p.identity && p.identity.name, traits: p.traits.map((t) => ({ id: t.id, label: labelOf(t.id) })) } : null,
        pendingReplace: p && p.pendingReplace ? p.pendingReplace : {},
        ledger: p && p.ledger ? p.ledger.slice(-5) : [],
        lastResult: mindState.lastResult || null,
        lastRollDay: mindState.lastRollDay,
        blacklist: (config.schedule && config.schedule.blacklist) || [],
        whitelist: (config.schedule && config.schedule.whitelist) || [],
        greylist: mindState.greylist || [],
        relations: (() => { try { return relations81.view({ now: Date.now(), dir: DATA_DIR }); } catch (_) { return null; } })(),
        mentalWords: affect.LABELS,
        proposals: getProposals().snapshot(),
        skillRequests: getProposals().openRequests(),
        derivedCount: derived.all().length,
        expressionMeta: animsMeta.META,
        expressionAxes: traitWeights.AXES,
        expressionBase: traitWeights.META_BASE.length,
        expressionEngine: typeof petExpression.compute === 'function' ? 'v0.8.0' : 'off',
/* v0.8.0-update */
      });
    }
    if (url.pathname === '/mind' && req.method === 'POST') {
      if (!mind) return json(503, { ok: false, error: '思维层未就绪' });
      const data = await body();
      const action = String(data.action || '');
      if (action === 'think') {
        const r = await mind.decide({ trigger: 'tick', force: Boolean(data.force), dryRun: Boolean(data.dryRun) });
        mindState.lastResult = {
          at: Date.now(), verdict: r.verdict, insula: r.insula, mental: r.mental,
          salience: r.salience, gateOpen: r.gateOpen, calls: r.calls, accDetail: r.accDetail || '', manual: true,
          // V3.0：手动 think 与自动 thinkTick 的观测量对齐，避免面板在手动触发后短暂缺字段。
          v2DualProcess: r.dualProcess ? {
            habituation: { H: r.habituationH, count: r.habituationCount },
            decide: { path: r.dualProcess.path, reason: r.dualProcess.reason },
            callsDelta: 0,
          } : (mindState.lastResult && mindState.lastResult.v2DualProcess) || null,
          M: r.M || null,
          noveltyEff: r.noveltyEff,
        };
        v2SendEmotion(r); // V2.0：手动 think 成功产出后同样上屏，只驱动渲染
        if (r.verdict.speak && !data.dryRun) applyVerdict(r);
        saveMindState();
        return json(200, r);
      }
      if (action === 'reset') {
        mind.noteHostMessage();
        mindState.speaks = [];
        saveMindState();
        return json(200, { ok: true, snapshot: mind.snapshot() });
      }
      if (action === 'calibrate') {
        // 采样分析结果：apply=true 时把推荐值写进 config.mind.thetaVal（无推荐则拒绝）
        // 开启样本枯竭兜底：有效样本≥8 且跨度≥14天时给收缩推荐，否则维持旧行为
        const stats = calibrate.analyze(readValenceSamples(), {
          allowBootstrap: true,
          current: Number((config.mind && config.mind.thetaVal) || calibrate.THETA_MIN),
        });
        if (data.apply) {
          if (!stats.enough || stats.recommended == null) {
            return json(200, { ok: false, applied: false, stats, error: stats.reason });
          }
          // V1.0：θ_val 限幅 [0.2,0.8]，推荐值越界也不污染配置
          const theta = numClamp(stats.recommended, 0.2, 0.8, config.mind.thetaVal);
          config.mind.thetaVal = theta;
          mind.setCfg(Object.assign({}, config.mind, {
            bedtime: (config.schedule && config.schedule.bedtime) || config.mind.bedtime,
          }));
          saveConfig();
          return json(200, { ok: true, applied: true, thetaVal: theta, stats });
        }
        return json(200, { ok: true, applied: false, stats });
      }
      if (action === 'config') {
        const allow = ['enabled', 'useModel', 'vecRecall', 'thetaVal', 'quietFactor', 'intervalSec',
          'speakPerHour', 'selfRepeatMin', 'wakeTime', 'bedtime'];
        // V1.0：数值字段统一限幅，布尔字段强制布尔，杜绝越界值进入决策链
        const limits = {
          thetaVal: [0.2, 0.8], quietFactor: [0, 1], intervalSec: [5, 3600],
          speakPerHour: [0, 60], selfRepeatMin: [0, 1440], wakeTime: [0, 1439], bedtime: [0, 1439],
        };
        for (const k of allow) {
          if (data[k] === undefined) continue;
          if (limits[k]) config.mind[k] = numClamp(data[k], limits[k][0], limits[k][1], config.mind[k]);
          else if (k === 'enabled' || k === 'useModel' || k === 'vecRecall') config.mind[k] = Boolean(data[k]);
          else config.mind[k] = data[k];
        }
        mind.setCfg(Object.assign({}, config.mind, {
          bedtime: (config.schedule && config.schedule.bedtime) || config.mind.bedtime,
        }));
        saveConfig();
        return json(200, { ok: true, cfg: mind.cfg });
      }
      if (action === 'blacklist') {
        const r = syncBlacklist(data.add || [], data.remove || []);
        rebuildScheduler();
        return json(200, r);
      }
      if (action === 'greylist') {
        // 他律（宿主写入，会询问）/ 自律（agent 写入，仅提示）
        if (Array.isArray(data.set)) mindState.greylist = data.set;
        saveMindState();
        return json(200, { ok: true, greylist: mindState.greylist });
      }
      if (action === 'roll') {
        if (!persona || !persona.profile) return json(400, { ok: false, error: '人格档案未生成' });
        const r = evolve.revisePending(persona.profile, {
          persona, blacklist: (config.schedule && config.schedule.blacklist) || [], now: Date.now(),
        });
        mindState.lastRollDay = dayKey(Date.now());
        savePersona();
        saveMindState();
        return json(200, { ok: true, ...r, ledger: persona.profile.ledger.slice(-3) });
      }
      if (action === 'say') {
        // 主线 F：这个口子原本完全绕过决策，生产环境不该被当通道；显式 debug=true 才放行
        if (data.debug !== true) return json(400, { ok: false, error: '调试口需显式 data.debug=true' });
        const speak = Number(data.speak) === 2 ? 2 : 1;
        const r = {
          ok: true,
          bypassGuard: true,   // 调试试演不走行动前边界检查
          verdict: { speak, skill: 'chat', reason: speak === 2 ? 'seek' : 'self', line: String(data.text || '试一下') },
          mental: currentMental() || mstate.read({ memory, now: Date.now(), eventState: null }),
          insula: { boredom: 0, energy: 0 }, calls: 0,
        };
        applyVerdict(r);
        return json(200, r);
      }
      return json(400, { ok: false, error: '未知 action（think/reset/config/blacklist/greylist/roll/say）' });
    }

    // === 人格档案接口 ===
    // GET 看档案/词表；POST：generate(一次)/setName/search/revise/noteBlocked/reset
    if (url.pathname === '/memory' && req.method === 'GET') {
      if (!memory) return json(503, { ok: false, error: '记忆库未就绪' });
      const layer = String(query.get('layer') || 'active');
      const q = String(query.get('q') || '');
      const tag = String(query.get('tag') || '');
      const kind = String(query.get('kind') || '');
      const isTotal = layer === 'total' || layer === 'conversation';
      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index' || layer === 'proposals';
      const indexKind = layer === 'diary' ? 'diary'
        : (layer === 'mental' ? 'mental' : (layer === 'proposals' ? 'proposals' : 'dream'));
      return json(200, {
        ok: true,
        stats: memory.stats(),
        rows: isIndex
          ? memory.listIndexView(indexKind, { q, limit: 400 })
          : (isTotal
            ? memory.listTotal({ kind: layer === 'conversation' ? 'dialogue' : kind, q, limit: 1000 })
            : memory.list({ layer, q, tag, kind, limit: 200 })),
        tags: memory.tags({ layer: isTotal ? 'active' : layer }),
        audits: memory.audits(30),
        bias: memory.biasList(),
        formula: memory.getFormula(),
      });
    }
    if (url.pathname === '/mental' && req.method === 'GET') {
      const m = currentMental();
      const list = (mindState && Array.isArray(mindState.mentalHistory)) ? mindState.mentalHistory.slice(-30).reverse() : [];
      return json(200, {
        ok: true,
        current: m || null,
        history: list,
        labels: mental.LABELS,
        words: affect.WORDS.map((w) => w.w),
        inertia: { valenceHalfLifeMin: mental.VALENCE_HALF_LIFE_MIN, arousalHalfLifeMin: mental.AROUSAL_HALF_LIFE_MIN, deadZone: mental.DEAD_ZONE },
      });
    }
    if (url.pathname === '/calibration' && req.method === 'GET') {
      const samples = readValenceSamples();
      const stats = calibrate.analyze(samples, {
        allowBootstrap: true,
        current: Number((config.mind && config.mind.thetaVal) || calibrate.THETA_MIN),
      });
      return json(200, {
        ok: true,
        current: Number((config.mind && config.mind.thetaVal) || calibrate.THETA_MIN),
        stats,
        samplePath: path.relative(DATA_DIR, valenceSamplePath()),
      });
    }
    if (url.pathname === '/conversations' && req.method === 'GET') {
      const day = String(url.searchParams.get('day') || 'all');
      return json(200, {
        ok: true, day,
        text: readConversations(day),
        days: memory ? memory.dialogueDays() : [],
        hits: memory && url.searchParams.get('q') ? memory.recallDialogue(url.searchParams.get('q'), { k: 30 }) : [],
      });
    }
    if (url.pathname === '/memory' && req.method === 'POST') {
      if (!memory) return json(503, { ok: false, error: '记忆库未就绪' });
      const data = await body();
      const action = String(data.action || '');
      if (action === 'recall') {
        return json(200, { ok: true, rows: memory.recall(String(data.text || ''), {
          k: Number(data.k) || 6,
          layer: data.layer === 'forgetting' ? 'forgetting' : 'active',
          allowJournal: Boolean(data.allowJournal),
          markUse: data.markUse !== false,
        }) });
      }
      if (action === 'context') return json(200, { ok: true, text: memory.contextFor(String(data.text || '')) });
      if (action === 'add') {
        const evt = memory.addEvent({
          text: String(data.text || ''), kind: String(data.kind || 'note'),
          source: String(data.source || 'host'), initWeight: Number(data.initWeight) || 0,
          halfLife: Number(data.halfLife) || 0, tags: Array.isArray(data.tags) ? data.tags : undefined,
        });
        return json(200, { ok: Boolean(evt), event: evt });
      }
      if (action === 'remove') {
        const trace = memory.remove(String(data.id || ''), { by: String(data.by || 'host'), reason: String(data.reason || '') });
        return json(200, { ok: Boolean(trace), trace });
      }
      if (action === 'pin') {
        const e = memory.pin(String(data.id || ''), data.value !== false, Number(data.boost) || 0);
        return json(200, { ok: Boolean(e) });
      }
      if (action === 'recover') {
        const e = memory.recover(String(data.id || ''), { by: 'host', reason: String(data.reason || '宿主在面板召回') });
        return json(200, { ok: Boolean(e), entry: e ? { id: e.id, text: e.text } : null });
      }
      if (action === 'setWeight') {
        const e = memory.setWeight(String(data.id || ''), {
          initWeight: data.initWeight, halfLife: data.halfLife, hostBoost: data.hostBoost,
        });
        return json(200, { ok: Boolean(e) });
      }
      if (action === 'formula') {
        if (data.preview) return json(200, { ok: true, ...memory.formulaPreview(data.patch || {}) });
        return json(200, { ok: true, formula: memory.setFormula(data.patch || {}, String(data.reason || '')) });
      }
      if (action === 'pack') return json(200, { ok: true, result: memory.packDay(String(data.day || dayKey(Date.now() - 86400000))) });
      // 从总库重建活跃层（P1-2）：默认只预览，必须 apply=true 才落盘
      if (action === 'rebuild') {
        const result = memory.rebuildFromEvents({
          dryRun: data.apply !== true,
          by: String(data.by || 'host'),
          reason: String(data.reason || '宿主在面板触发重建'),
        });
        return json(200, { ok: true, result });
      }
      if (action === 'forgetTick') return json(200, { ok: true, result: memory.forgetTick(Number(data.ratio) || 0.15) });
      if (action === 'dream') {
        const e = memory.dreamRecall();
        return json(200, { ok: true, recalled: e ? { id: e.id, text: e.text } : null });
      }
      if (action === 'journal') {
        // 宿主要求写日记 → force 必写；显式 text 优先，否则模型生成，失败降级模板
        const moodNow = currentMental() || mstate.read({ memory, now: Date.now(), eventState: null });
        const label = (moodNow && moodNow.label) || '平静';
        let text = String(data.text || '').trim();
        let parentIds = [];
        if (!text) {
          const generated = await generateDiaryText(moodNow, dayKey(Date.now()), { words: Number(data.words) || 0 });
          text = '【日记】' + ((generated && generated.text) || ('今天的心情是' + label + '。'));
          parentIds = (generated && generated.parentIds) || [];
        }
        const r = memory.journalWrite({ text, mental: moodNow, force: true, parentIds });
        return json(200, { ok: Boolean(r.written), result: r });
      }
      if (action === 'label') return json(200, { ok: true, result: memory.setLabels(String(data.id || ''), { entities: data.entities, topics: data.topics }) });
      if (action === 'tags') return json(200, { ok: true, tags: memory.tags({ layer: data.layer === 'forgetting' ? 'forgetting' : 'active' }) });
      if (action === 'bias') return json(200, { ok: true, bias: memory.setBias({ white: data.white, gray: data.gray }) });
      return json(400, { ok: false, error: '未知 action' });
    }
    if (url.pathname === '/persona' && req.method === 'GET') {
      const p = persona.snapshot();
      return json(200, {
        ok: true,
        exists: Boolean(p),
        profile: p,
        // 未生成时返回空数组；UI 用全表做 id→中文映射
        traits: TRAITS.map((t) => ({ id: t.id, label: t.label, synonyms: t.synonyms })),
        pool: p && p.origin && p.origin.pool ? p.origin.pool.map((id) => ({ id, label: labelOf(id) })) : [],
        systemLine: personaLine(),
      });
    }
    if (url.pathname === '/persona' && req.method === 'POST') {
      const data = await body();
      const action = String(data.action || '');
      if (action === 'generate') {
        if (persona.profile) return json(400, { ok: false, error: '人格已生成，禁止重新生成（运行期只读）' });
        const zodiac = String(data.zodiac || ''), blood = String(data.blood || ''), sign = String(data.sign || '');
        const name = String(data.name || '').trim();
        const birthDate = String(data.birthDate || '').trim();
        if (!zodiac || !blood || !sign) return json(400, { ok: false, error: '需提供生肖/血型/星座' });
        if (!name) return json(400, { ok: false, error: '需提供名字（身份字段）' });
        if (!birthDate) return json(400, { ok: false, error: '需提供出生日期（YYYY-MM-DD，初始特质的抽取种子）' });
        const ov = persona.overlap(zodiac, blood, sign);
        const prompt = persona.buildPrompt(zodiac, blood, sign, ov.traits);
        const raw = await llmChat([
          { role: 'system', content: '你是人格生成器，只输出一个 JSON 对象，不要多余文字。' },
          { role: 'user', content: prompt },
        ]);
        // hostTrait 支持：特质名/近义词，或 'random'（池内随机）
        const r = persona.create({
          name, birthDate, zodiac, blood, sign,
          hostTrait: String(data.hostTrait || data.hostTraitLabel || ''),
          modelResult: raw,
          // 主线 B：出厂前已固化的派生词参与发牌（可用 data.expandDerived=false 关闭）
          expandDerived: data.expandDerived !== false,
          // 允许显式给暗记以便复现；不给则创建时摇一次并写进账本
          instanceNonce: data.instanceNonce ? String(data.instanceNonce) : undefined,
        });
        if (!r.ok) return json(400, r);
        savePersona();
        const prof = persona.snapshot();
        return json(200, {
          ok: true, profile: prof, usedModel: Boolean(raw),
          poolSize: prof.origin.poolSize,
          basePoolSize: prof.origin.basePoolSize,
          derivedCount: prof.origin.derivedCount,
          nonce: prof.origin.nonce,
          poolLabel: ov.traits.map((id) => labelOf(id)),
        });
      } else if (action === 'setName') {
        const r = persona.setName(data.value);
        if (!r.ok) return json(400, r);
        savePersona();
        return json(200, r);
      } else if (action === 'search') {
        const r = persona.search(data.keyword, data.zodiac, data.blood, data.sign);
        return json(200, { ok: true, results: r, scope: '发牌池内' });
      } else if (action === 'noteBlocked') {
        const c = persona.noteBlockedIntent(String(data.traitId || ''));
        savePersona();
        return json(200, { ok: true, counter: c, shouldRevise: persona.shouldRevise(String(data.traitId || '')) });
      } else if (action === 'revise') {
        const r = persona.revise(String(data.traitId || ''), data.forbiddenIds || []);
        if (!r.ok) return json(400, r);
        savePersona();
        return json(200, r);
      } else if (action === 'reset') {
        // 仅供开发重置：删除档案并重建空实例
        try { fs.unlinkSync(PERSONA_PATH); } catch {}
        persona = new Persona();
        return json(200, { ok: true, reset: true });
      } else {
        return json(400, { ok: false, error: '未知 action' });
      }
    }

    if (url.pathname === '/state' && req.method === 'GET') {
      const out = {};
      for (const [id, s] of states) {
        out[id] = {
          name: getPetConfig(id).name,
          anim: s.anim,
          bubble: s.bubble,
          sleep: s.sleep,
          work: s.work,
          position: { x: s.x, y: s.y, width: s.width, height: s.height },
        };
      }
      return json(200, { ok: true, pets: out });
    }

    if (url.pathname === '/animations' && req.method === 'GET') return json(200, { ok: true, animations: allAnimations });

    if (url.pathname === '/diag' && req.method === 'GET') {
      const s = states.values().next().value;
      if (!s) return json(404, { ok: false });
      const b = s.win.getBounds();
      const workArea = workAreaFor(b);
      const displayBounds = displayBoundsFor(b);
      return json(200, {
        ok: true,
        bounds: b,
        contentSize: s.win.getContentSize(),
        isResizable: s.win.isResizable(),
        minSize: s.win.getMinimumSize(),
        maxSize: s.win.getMaximumSize(),
        workArea,
        displayBounds,
        scaleFactor: screen.getDisplayMatching(b).scaleFactor,
        state: { x: s.x, y: s.y, width: s.width, height: s.height, vx: s.vx, vy: s.vy, dragging: s.dragging, tween: Boolean(s.tween) },
      });
    }

    if (url.pathname === '/simdrag' && req.method === 'GET') {
      const s = states.values().next().value;
      if (!s) return json(404, { ok: false });
      const start = s.win.getBounds();
      for (let i = 0; i < 200; i++) {
        s.win.setBounds({ x: start.x + i, y: start.y + (i % 10), width: s.width, height: s.height });
      }
      return json(200, { ok: true, before: start, after: s.win.getBounds(), expected: [s.width, s.height] });
    }

    if (url.pathname === '/setpos' && req.method === 'POST') {
      const s = states.values().next().value;
      if (!s) return json(404, { ok: false });
      const data = await body();
      const next = clampPosition(s, Number(data.x) || 0, Number(data.y) || 0);
      s.x = next.x;
      s.y = next.y;
      s.vx = 0;
      s.vy = 0;
      s.tween = null;
      s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
      return json(200, { ok: true, requested: [data.x, data.y], applied: next, bounds: s.win.getBounds() });
    }

    if (url.pathname === '/shot' && req.method === 'GET') {
      const s = states.values().next().value;
      if (!s) return json(404, { ok: false });
      try {
        const image = await s.win.webContents.capturePage();
        const out = path.join(ROOT, 'shot.png');
        fs.writeFileSync(out, image.toPNG());
        return json(200, { ok: true, path: out });
      } catch (err) {
        return json(500, { ok: false, error: err.message });
      }
    }

    const petId = query.get('pet');
    if (req.method === 'POST') {
      const data = await body();
      /* LAUNCHER-PORT：供外部启动器打开面板 / 优雅退出（均需 token） */
      if (url.pathname === '/panel') {
        const kind = String(data.kind || 'chat');
        try { openPanel(kind, petId || ''); return json(200, { ok: true, kind }); }
        catch (err) { return json(500, { ok: false, error: err.message }); }
      }
      if (url.pathname === '/quit') {
        json(200, { ok: true, quitting: true });
        setTimeout(() => { try { app.quit(); } catch (_) {} }, 200);
        return;
      }
      if (url.pathname === '/anim') {
        return json(200, { ok: sendCommand(petId, { type: 'anim', name: String(data.name || '') }) });
      }
      if (url.pathname === '/speak') {
        const text = String(data.text || '');
        return json(200, { ok: sendCommand(petId, { type: 'bubble', text }) });
      }
      if (url.pathname === '/sleep') return json(200, { ok: sendCommand(petId, { type: 'sleep' }) });
      if (url.pathname === '/wake') return json(200, { ok: sendCommand(petId, { type: 'wake' }) });
      if (url.pathname === '/work') return json(200, { ok: sendCommand(petId, { type: 'work', level: Number(data.level) || 0 }) });
      if (url.pathname === '/chat') {
        const text = String(data.text || '');
        const petCfg = getPetConfig(petId);
        const key = petCfg.id;
        const history = histories.get(key) || [];
        history.push({ role: 'user', content: text });
        // 宿主发话 = 被动应答，绕行显著性；只有这里更新 lastInteractionTs（岛叶唯一数据源）
        if (mind) { mind.noteHostMessage(); saveMindState(); }
/* v0.8.2 */
    try { relationsHooks82.onHostMessage({ now: Date.now(), brainId: String((config && config.brainId) || 'unknown') }, DATA_DIR); } catch (_) {}
        evaluateMental('host', text, 'chat');   // 先判定"这话是谁的情绪"，再决定心情
        rememberMood(text);
        // V1.0：chat 层优先网关，失败回退原 llmChat
        const reply = await v1Chat([
          { role: 'system', content: systemFor(petCfg, text, mentalHint()) },
          ...history.slice(-10),
        ]);
        if (reply) history.push({ role: 'assistant', content: reply });
        histories.set(key, history.slice(-20));
        markMentalExpressed(reply);
        rememberChat(text, reply);
        recordConversation(text, reply);
        if (reply) sendCommand(petId, { type: 'bubble', text: reply });
        return json(200, { ok: true, reply: reply || '（未配置模型或未填写 API Key）' });
      }
    }
    return json(404, { ok: false, error: 'not found' });
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 5) {
      const next = p + 1;
      console.warn('[pet] 端口 ' + p + ' 被占用，改用 ' + next);
      try { server.close(); } catch {}
      v1SetTimeout(() => startHttpServer(next, attempt + 1), 150);
      return;
    }
    console.error('[pet] HTTP 服务启动失败:', err.message);
  });
  server.listen(p, '127.0.0.1', () => {
    if (Number(config.http.port) !== p) { config.http.port = p; saveConfig(); } // 面板据此连对端口
    console.log('[pet] HTTP API: http://127.0.0.1:' + p);
  });
}

function registerIpc() {
/* BILI-PET-INJECT ipc */
  ipcMain.handle('bili:score', (_e, material) => {
    try { const raw = biliWhale.score(material || {}); const t = biliTasteBias(); const sc = biliTaste.adjust(raw, t); return { ok: true, total: sc.total, max: sc.max, parts: sc.parts,
      taste: sc.taste, rawTotal: sc.rawTotal, insufficient: sc.insufficient, bvid: sc.bvid, threshold: sc.threshold }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
/* BILI-PET-INJECT model-ipc */
  ipcMain.handle('bili:modelScore', async (_e, material) => {
    try {
      const base = biliWhale.normalize(material || {});
      let r = null;
      // O5：删掉无人消费的 fetchImpl 组装。scoreWithModel 只认安全白名单 + llmGateway，
      // 模型不可用由下方降级启发式兜底；本地服务拉起不属 B站评分职责。
      const cc = (config.chat && config.chat.baseURL) ? config.chat : {};
      r = await biliModel.scoreWithModel(base, {
        baseURL: cc.baseURL || 'http://127.0.0.1:8090/v1',
        model: cc.model || 'local', apiKey: cc.apiKey || '', timeoutMs: 30000,
      });
      if (!r) { const f = biliTaste.adjust(biliWhale.score(material || {}), biliTasteBias()); return { ok: true, source: 'heuristic', total: f.total, parts: f.parts, taste: f.taste, reason: '模型不可用，降级启发式' }; }
      return { ok: true, source: 'model', total: r.total, parts: r.parts, reason: r.reason };
    } catch (err) { return { ok: false, error: err.message }; }
  });
/* BILI-PET-INJECT ingest */
  ipcMain.handle('bili:ingest', (_e, material) => {
    try {
      const sc = biliTaste.adjust(biliWhale.score(material || {}), biliTasteBias());
      if (sc.insufficient) return { ok: false, reason: 'insufficient', detail: '素材不足，不落库' };
      const evt = biliWhale.toMemoryEvent(sc);
      const saved = evt ? memory.addEvent(evt) : null;
      const mat = biliWhale.toDiaryMaterial(sc);
      const jr = memory.journalWrite({ text: 'B站看过《' + (mat.title || mat.bvid) + '》：' +
        (mat.summary[0] || '') + '（评分 ' + sc.total + '/20）', force: false });
      return { ok: true, total: sc.total, eventId: saved && saved.id, journal: !!(jr && (jr.written || jr.ok)), bvid: sc.bvid };
    } catch (err) { return { ok: false, error: err.message }; }
  });
/* BILI-PET-INJECT login-ipc */
  ipcMain.handle('bili:login:status', async () => {
    try {
      const fsx = require('fs'), osx = require('os'), pathx = require('path');
      const f = pathx.join(osx.homedir(), '.bili-ai', 'credentials.json');
      if (!fsx.existsSync(f)) return { ok: true, logged: false, account: '' };
      const c = JSON.parse(fsx.readFileSync(f, 'utf8'));
      const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
        headers: { cookie: 'SESSDATA=' + c.sessdata + '; bili_jct=' + c.bili_jct, 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(10000),
      });
      const j = await res.json();
      const logged = !!(j && j.data && j.data.isLogin === true);
      return { ok: true, logged, account: logged ? String(j.data.uname || '').slice(0, 80) : '' };
    } catch (err) { return { ok: true, logged: false, account: '' }; }
  });
  ipcMain.handle('bili:login:start', async () => {
    try { return { ok: true, state: await getBiliLogin().start() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('bili:login:poll', async (_e, id) => {
    try { return { ok: true, state: await getBiliLogin().poll(id) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('bili:login:cancel', (_e, id) => {
    try { return { ok: true, state: getBiliLogin().cancel(id) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
/* BILI-PET-INJECT fetch-ipc */
  // V1.0：去掉写死的绝对用户路径；默认安装根两级上，可由环境变量覆盖
  const BILI_CLI_DIR = process.env.PET_BILI_CLI_DIR || path.join(__dirname, '..', '..');
  function runBiliCLI(args, timeout) {
    // 异步 spawn：debrief 可能跑几十秒，spawnSync 会卡死 Electron 主进程（UI 无响应）。
    // 用 Electron 自带 node：process.execPath + ELECTRON_RUN_AS_NODE=1，双击 exe 也不依赖系统 PATH。
    return new Promise((resolve) => {
      // 用 Electron 自带 node（双击 exe 也不需要系统 PATH 里有 node）
      const cp = require('child_process').spawn(process.execPath, ['tools/bili.mjs'].concat(args), {
        cwd: BILI_CLI_DIR, windowsHide: true,
        env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
      });
      let out = '', err = '', done = false;
      const timer = v1SetTimeout(function () { if (!done) { done = true; try { cp.kill(); } catch (_) {} resolve({ status: -1, out: out, err: err + '\n超时' }); } }, timeout || 90000);
      cp.stdout.on('data', function (d) { out += String(d); if (out.length > 8 * 1024 * 1024) { try { cp.kill(); } catch (_) {} } });
      cp.stderr.on('data', function (d) { err += String(d); });
      cp.on('error', function (e) { if (!done) { done = true; clearTimeout(timer); resolve({ status: -1, out: out, err: e.message }); } });
      cp.on('close', function (code) { if (!done) { done = true; clearTimeout(timer); resolve({ status: code, out: out, err: err }); } });
    });
  }
  ipcMain.handle('bili:feed', async (_e, opt) => {
    try {
      const n = Math.max(1, Math.min(10, Number(opt && opt.n) || 5));
      const r = await runBiliCLI(['feed', '--n', String(n)], 90000);
      if (r.status !== 0) return { ok: false, error: (r.err || r.out || '取候选失败').slice(0, 400) };
      const P = require('./brain/biliParse');
      return { ok: true, raw: r.out.slice(0, 4000), candidates: P.parseFeed(r.out) };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('bili:fetch', async (_e, opt) => {
    try {
      const bv = String((opt && opt.bvid) || '').trim();
      if (!/^BV[0-9A-Za-z]{10}$/.test(bv)) return { ok: false, error: 'BV 号格式不对' };
      const r = await runBiliCLI(['debrief', bv, '--no-frames'], 120000);
      if (r.status !== 0) return { ok: false, error: (r.err || r.out || '取数失败').slice(0, 400) };
      const P = require('./brain/biliParse');
      const parsed = P.parseDebrief(r.out);
      const pref = biliTasteBias();
      const material = P.toMaterial(parsed, {
        likes: pref ? pref.likes : [], dislikes: pref ? pref.dislikes : [],
        seen: (() => { try { /* v2.2 */
          const BV_RE = /^BV[0-9A-Za-z]{10}$/;
          return (memory.state.active || []).filter(x => (x.tags || []).includes('bili'))
            .map(x => (x.tags || []).find(t => BV_RE.test(t))
              || ((String(x.text || '').match(/bili-watch:(BV[0-9A-Za-z]{10})/) || [])[1])
              || (x.text || '')).filter(Boolean).slice(0, 40);
        } catch (_) { return []; } })(),
      });
      // 用性格情绪评分，返回可直接展示的结果
      const sc = biliTaste.adjust(biliWhale.score(material), biliTasteBias());
      return { ok: true, bvid: bv, raw: r.out.slice(0, 6000), material, score: { total: sc.total, parts: sc.parts, taste: sc.taste, insufficient: sc.insufficient, rawTotal: sc.rawTotal } };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('bili:snapshot', () => {
    const dir = path.join(DATA_DIR, 'biliWhale');
    try { const f = path.join(dir, 'state.json'); return { ok: true,
      state: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { shared: [], dayCount: {} } }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
/* BILI-L3-INJECT ipc —— 只管自主浏览的开关、可解释性与手动分享记账，不碰任何写动作 */
ipcMain.handle('bili:browse:start', async () => {
  const L = getBiliLoop();
  if (!L) return { ok:false, degraded:true, reason:'l3-module-missing', fallback:'manual' };
  try { await biliLoginProbe(); } catch (_) {}
  const e = L.setEnabled(true);        // 1.6：按钮真的开总开关
  const s = L.start();                 // 返回真实 odd，不再乐观 note
  return { ok:true, started:s, enabled:e.enabled, odd:s.odd, reason:s.text,
    note: s.odd.ok ? '已进入 ODD' : '未进入 ODD：' + s.text };
});
ipcMain.handle('bili:browse:stop', () => {
  const L = getBiliLoop(); return L ? { ok:true, stopped:L.stop() } : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:setEnabled', (_e, v) => {
  const L = getBiliLoop(); return L ? L.setEnabled(v) : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:takeover', (_e, reason) => {
  const L = getBiliLoop();
  return L ? L.takeover(reason || 'host') : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:resume', () => {
  const L = getBiliLoop(); return L ? L.resume() : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:status', () => {
  const L = getBiliLoop();
  return L ? L.status() : { ok:false, degraded:true, reason:'l3-module-missing', fallback:'manual' };
});
/* O7：理由上浮 —— 面板渲染 oddReasonText；每日主动汇总 ≤1 条 */
ipcMain.handle('bili:browse:reason', () => {
  const L = getBiliLoop();
  return L ? { ok:true, text:L.status().oddReasonText, odd:L.status().odd }
           : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:summary', () => {
  const L = getBiliLoop(); return L ? L.dailySummary() : { ok:false, reason:'l3-module-missing' };
});
ipcMain.handle('bili:browse:trace', (_e, opt) => {
  try {
    const f = path.join(DATA_DIR, 'biliWhale', 'biliBrowseTrace.jsonl');
    const n = Math.max(1, Math.min(50, Number(opt && opt.n) || 20));
    const rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean).slice(-n) : [];
    return { ok:true, rows };
  } catch (err) { return { ok:false, error:err.message }; }
});
/* O3'：宿主用 tools/bili-cli.js 手动发完动态后点一下，7 天去重当场生效。
 * 本 IPC 不发送任何 B站请求，只记账；recordShare 因此不再零调用。 */
ipcMain.handle('bili:share:record', (_e, o) => {
  const L = getBiliLoop();
  if (!L || !biliWhale) return { ok:false, reason:'l3-module-missing' };
  try {
    const bv = String((o && o.bvid) || '').trim();
    if (!/^BV[0-9A-Za-z]{10}$/.test(bv)) return { ok:false, reason:'bad-bvid' };
    const scored = biliWhale.score((o && o.material) || {});
    scored.bvid = bv;
    return L.recordShare(Object.assign(scored, { bvid:bv, total:(o && o.total) || scored.total }));
  } catch (err) { return { ok:false, error:err.message }; }
});
ipcMain.handle('bili:choose', (_e, payload) => {
  if (!biliChooseL3) return { ok:false, degraded:true, reason:'choose-missing' };
  try {
    const ov = biliMemoryL3 ? biliMemoryL3.readTaste(DATA_DIR, Date.now(), {}) : { likes:[], dislikes:[] };
    const r = biliChooseL3.choose(Object.assign({}, payload, {
      persona: (persona && persona.profile) || null,
      mental: (typeof currentMental === 'function' ? currentMental() : null) || {},
      tasteOverlay: ov,
    }));
    return { ok:true, choice:r };
  } catch (err) { return { ok:false, degraded:true, error:err.message, fallback:'manual' }; }
});
ipcMain.handle('bili:consolidate:dayRoll', () => {
  if (!biliConsolidateL3) return { ok:false, degraded:true, reason:'consolidate-missing' };
  try {
    const C = biliConsolidateL3.createConsolidator({ dir:DATA_DIR, deps:{ memory, whale:biliWhale } });
    // O4'：候选文本取 title/trace，隐私档不动；只发起不写回
    return C.dayRoll({ mental:(typeof currentMental === 'function' ? currentMental() : {}) || {},
      state:memory.state, dreamCandidates:[] });
  } catch (err) { return { ok:false, degraded:true, error:err.message }; }
});
ipcMain.handle('bili:feedback', (_e, o) => {
  if (!biliConsolidateL3) return { ok:false, degraded:true, reason:'consolidate-missing' };
  try {
    const C = biliConsolidateL3.createConsolidator({ dir:DATA_DIR });
    const r = C.feedback({ like:(o && o.like) || [], dislike:(o && o.dislike) || [] });
    return Object.assign(r, { consumedBy:'biliMemory.readTaste → loop.tasteOverlay → choose.overlayTaste' });
  } catch (err) { return { ok:false, error:err.message }; }
});
  // === 安装位置 / 记忆地址 / 开机自启 ===
  /* v0.8.1 */
  // 动画选择：拉取式，天然有序，不做 onAffect 推送（避开慢响应覆盖新数据）
  ipcMain.handle('opt:anim:next', (_e, hint) => {
    try {
      const h = hint || {};
      /* v0.8.2 */
      if (h.forcedGroup === 'clicks') pulse82('startle', Date.now());
      if (h.novelty) pulse82('novelty', Date.now());
      const mm = (typeof currentMental === 'function' ? currentMental() : null) || {};
      const E = { V: Number(mm.valence) || 0, A: Number(mm.arousal) || 0.3,
                  intensity: Number(mm.intensity) || 0, label: String(mm.label || '平静') };
      let I = { boredom: 0, energy: 0.7, segment: 'free', gateOpen: true };
      try {
        const ids = (persona && persona.profile && Array.isArray(persona.profile.traits)) ? persona.profile.traits.map((t) => t.id) : [];
        const par = (typeof insula.paramsFor === 'function') ? insula.paramsFor(ids) : null;
        if (par && typeof insula.boredomAt === 'function') I.boredom = Number(insula.boredomAt(Date.now(), mindState.lastInteractionTs, par)) || 0;
        if (typeof insula.energyAt === 'function') {
          const en = insula.energyAt(Date.now(), {});
          const v = (en && typeof en === 'object') ? Number(en.energy) : Number(en);
          if (Number.isFinite(v)) I.energy = v;
        }
      } catch (_) {}
      const realNames = fs.readdirSync(WEBM_DIR).filter((f) => f.toLowerCase().endsWith('.webm')).map((f) => f.slice(0, -5));
      const traitIds = (persona && persona.profile && Array.isArray(persona.profile.traits)) ? persona.profile.traits.map((t) => t.id) : [];
      return animSelect81.select({
        E, I, meta: animsMeta, realNames, now: Date.now(), traitIds,
        forcedGroup: h.forcedGroup || null,
        recent: Array.isArray(h.recent) ? h.recent : [],
        pickTick: Number(h.pickTick) || 0, lastCatAt: h.lastCatAt || {},
        festival: String((config && config.festivalToday) || ''),
        brainId: String((config && config.brainId) || 'unknown'), dir: DATA_DIR,
      });
    } catch (e) { return { ok: true, degraded: true, chosen: null, reason: String((e && e.message) || e) }; }
  });
  /* v0.8.3 */
  ipcMain.handle('opt:brain:status', () => {
    try {
      return { ok: true, brainId: String((config && config.brainId) || 'unknown'),
        growth: brainGrowth83.load(DATA_DIR),
        ledger: brainGrowth83.assetLedger(DATA_DIR, ROOT),
        note: '云端无真 4B 端点时默认 template；真模型效果需本机确认' };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('opt:brain:regrow', async (_e, o) => {
    const x = (o && typeof o === 'object') ? o : {};
    const bid = String(x.brainId || (config && config.brainId) || 'unknown');
    const url = String(x.url || (config && config.petMemoryLLMUrl) || '');
    try {
      // 静态表出厂：冻结基表 + 全库映射 + 矛盾图（代码固化，运行期只读）。
      const ids = (typeof TRAITS !== 'undefined' && Array.isArray(TRAITS))
        ? TRAITS.map((t) => (t && t.id) || t).filter(Boolean) : [];
      metaBase83.writeAssets(DATA_DIR, ids, { now: Date.now(), brainId: bid, source: 'code' });
      subEmotions83.writeAssets(DATA_DIR, subEmotions83.TEMPLATE,
        { now: Date.now(), brainId: bid, source: 'template' });
    } catch (_) { /* 静态表失败不影响生长表，逐条降级 */ }
    const r = await brainGrowth83.regrow({
      dir: DATA_DIR, enable: Boolean(x.enable), url, brainId: bid,
      model: x.model, version: x.version, now: Date.now(),
    });
    return Object.assign({}, r, { ledger: brainGrowth83.assetLedger(DATA_DIR, ROOT) });
  });
  ipcMain.handle('opt:relations:view', () => {
    try { return relations81.view({ now: Date.now(), dir: DATA_DIR }); }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('opt:relations:clear', () => {
    try { relations81.clear({ now: Date.now() }, DATA_DIR); return { ok: true }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  /* === EXPERT-TOGGLE BEGIN (main.js) === */
/* 专家模式自选开关 + 单窗口可做的两项验收。
   config.expert.enabled 未定义 = 开（保持装机后既有行为）；显式 false 才关。 */
ipcMain.handle('expert:mode:get', () => ({
  ok: true,
  enabled: !(config && config.expert && config.expert.enabled === false),
  defaultOn: true,
}));
ipcMain.handle('expert:mode:set', (_e, v) => {
  const enabled = Boolean(v);
  config.expert = Object.assign({}, config.expert || {}, { enabled });
  try { saveConfig(); } catch (_) {}
  return { ok: true, enabled };
});
ipcMain.handle('expert:diag', () => {
  try {
    const ex = require('./brain/expert');
    const d = ex.getDiag();
    let convTail = '';
    try { convTail = String(readConversations('all') || '').slice(-1200); } catch (_) {}
    return { ok: true, diag: d, convTail };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('expert:pets', () => {
  try { return require('./brain/expert').simulatePets(); }
  catch (e) { return { ok: false, error: e.message, steps: [] }; }
});
/* === EXPERT-TOGGLE END (main.js) === */
ipcMain.handle('env:info', () => ({
    installRoot: INSTALL_ROOT,
    dataDir: DATA_DIR,
    memoryDir: MEMORY_DIR,
    userDir: USER_DIR,
    configPath: CONFIG_PATH,
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    autostart: Boolean(config.autostart),
    recordQuestions: Boolean(config.memory && config.memory.recordQuestions),
  }));

  ipcMain.handle('whisper:interval', () => {
    const traits = (persona.profile && Array.isArray(persona.profile.traits) ? persona.profile.traits : [])
      .map((t) => t.id).filter(Boolean);
    const quietFactor = config.mind && config.mind.quietFactor;
    return insula.whisperIntervalSec(traits, quietFactor);
  });

  ipcMain.handle('memory:recordQuestions:set', (_e, v) => {
    config.memory = { ...(config.memory || {}), recordQuestions: Boolean(v) };
    saveConfig(); // V1.0：统一走加密落盘
    return { ok: true, recordQuestions: config.memory.recordQuestions };
  });

  ipcMain.handle('conv:read', (_e, day, q) => ({
    ok: true, day: String(day || 'all'), text: readConversations(day || 'all'),
    days: memory ? memory.dialogueDays() : [],
    hits: memory && q ? memory.recallDialogue(q, { k: 30 }) : [],
  }));

  ipcMain.handle('data:choose', async () => {
    const r = await dialog.showOpenDialog(panelWin && !panelWin.isDestroyed() ? panelWin : undefined, {
      title: '选择记忆地址（人格档案与记忆库都会放这里）',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: DATA_DIR,
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    return switchDataDir(r.filePaths[0]);
  });

  ipcMain.handle('data:reset', () => switchDataDir(defaultDataDir()));
  ipcMain.handle('data:open', async () => { await shell.openPath(DATA_DIR); return { ok: true }; });
  ipcMain.handle('app:openDir', async () => { await shell.openPath(INSTALL_ROOT); return { ok: true }; });

  ipcMain.handle('app:chooseDir', async () => {
    const r = await dialog.showOpenDialog(panelWin && !panelWin.isDestroyed() ? panelWin : undefined, {
      title: '选择新的程序安装位置（整个程序会复制过去，不动数据）',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: path.dirname(INSTALL_ROOT),
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const target = path.join(r.filePaths[0], 'PetApp');
    if (path.resolve(target) === path.resolve(INSTALL_ROOT)) return { ok: false, error: '目标位置与当前相同' };
    if (fs.existsSync(target) && fs.readdirSync(target).length) return { ok: false, error: '目标已存在且非空：' + target };
    try {
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(INSTALL_ROOT, target, { recursive: true, force: true });
      return { ok: true, target, exe: path.join(target, '桌宠.exe') };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('autostart:set', (_e, v) => {
    config.autostart = Boolean(v);
    saveConfig();
    applyAutostart();
    return { ok: true, autostart: config.autostart, packaged: app.isPackaged };
  });

  ipcMain.handle('opt:chat:get', () => ({
    baseURL: config.chat && config.chat.baseURL,
    model: config.chat && config.chat.model,
  }));
  ipcMain.handle('opt:chat:save', (_e, c) => {
    const key = String((c && c.apiKey) || '').trim();
    // 与「调用」走同一条切换逻辑：保存即全局生效，否则会出现「存了配置但对话还用旧的」
    const r = applyGlobalModel('chat', {
      baseURL: String((c && c.baseURL) || '').trim(),
      apiKey: key === '***' ? '' : key,   // '***' = 面板打码值，保留已存密钥
      model: String((c && c.model) || '').trim(),
    });
    return r.ok ? { ok: true, applied: r } : { ok: false, error: r.error };
  });
  // === 模型预设：保存多套配置，一键切换（切换后立即生效，无需重启）===
  ipcMain.handle('opt:preset:list', () => {
    const view = sanitizeConfig(config);
    return {
      ok: true,
      presets: view.modelPresets || [],
      current: {
        baseURL: config.chat && config.chat.baseURL,
        apiKey: '***', // V1.0：密钥绝不回传渲染层
        model: config.chat && config.chat.model,
      },
    };
  });
  ipcMain.handle('opt:preset:save', (_e, p) => {
    const pid = String((p && p.id) || 'preset-' + Date.now());
    const clean = {
      id: pid,
      name: String((p && p.name) || '未命名').trim().slice(0, 40),
      baseURL: String((p && p.baseURL) || '').trim(),
      apiKey: String((p && p.apiKey) || '').trim() === '***'
        ? String(((Array.isArray(config.modelPresets) ? config.modelPresets.find((x) => x && x.id === pid) : null) || {}).apiKey || '')
        : String((p && p.apiKey) || '').trim(),
      model: String((p && p.model) || '').trim(),
    };
    if (!Array.isArray(config.modelPresets)) config.modelPresets = [];
    const i = config.modelPresets.findIndex((x) => x.id === clean.id);
    if (i >= 0) config.modelPresets[i] = clean; else config.modelPresets.push(clean);
    saveConfig();
    return { ok: true, presets: sanitizeConfig(config).modelPresets };
  });
  ipcMain.handle('opt:preset:delete', (_e, id) => {
    if (!Array.isArray(config.modelPresets)) config.modelPresets = [];
    config.modelPresets = config.modelPresets.filter((x) => x.id !== String(id || ''));
    saveConfig();
    return { ok: true, presets: sanitizeConfig(config).modelPresets };
  });
  ipcMain.handle('opt:preset:use', (_e, id) => {
    const p = (Array.isArray(config.modelPresets) ? config.modelPresets : []).find((x) => x.id === String(id || ''));
    if (!p) return { ok: false, error: '预设不存在' };
    // 保留 allowedHosts 等 chat 附加字段：整体替换会把「已允许的主机」清空
    config.chat = Object.assign({}, config.chat, {
      baseURL: p.baseURL || '', apiKey: p.apiKey || '', model: p.model || '',
    });
    delete config.localModel;  // 切云端预设后对话应走该预设，本地模型不再截胡
    saveConfig();
    const view = sanitizeConfig(config);
    for (const s of states.values()) {
      const w = s.win;
      if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('config:changed', view);
    }
    return { ok: true, chat: view.chat, name: p.name };
  });
  // 面板「允许该主机并重试」：把用户手输的 https 主机写进白名单（落配置 + 审计留痕）。
  // 只接受裸域名，不接受协议/端口/路径/账号信息；白名单只增不减，不会顺带放宽其它限制。
  ipcMain.handle('opt:chat:allow-host', (_e, host) => {
    const raw = String(host || '').trim().toLowerCase();
    const h = raw.replace(/^https?:\/\//, '').split('/')[0].replace(/:\d+$/, '');
    const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
    const okHost = !isIpv4 && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h) && h.length <= 253;
    if (!okHost) {
      return { ok: false, error: isIpv4
        ? '不接受 IP 字面量：局域网请用 http + 私网 IP（10./172.16-31./192.168.），云端请填域名'
        : '主机名非法，只接受形如 api.deepseek.com 的域名' };
    }
    if (!config.chat) config.chat = {};
    if (!Array.isArray(config.chat.allowedHosts)) config.chat.allowedHosts = [];
    if (config.chat.allowedHosts.indexOf(h) < 0) config.chat.allowedHosts.push(h);
    saveConfig();
    v1Audit('chat-host-allowed', h);
    return { ok: true, host: h, allowedHosts: config.chat.allowedHosts.slice() };
  });
  // === 调用即切换：把刚刚调用成功的模型设为全局模型 ===
  // 一处写入、全局生效：llmChat（对话/低语/日记/评分/记忆抽取）优先读 config.localModel → config.chat；
  // 决策层（decision）与离线层经 llmGateway 另读 config.llm 的本地端点。两边一起改，
  // 否则会出现「面板调了新模型、对话里还是旧的」。
  function applyGlobalModel(target, opts) {
    const o = opts || {};
    const base = String(o.baseURL || '').trim();
    const model = String(o.model || '').trim();
    if (!base) return { ok: false, error: '地址为空，未切换' };
    const checked = validateBaseURL(base);
    if (!checked.ok) return { ok: false, error: checked.error + '，未切换' };
    const out = { ok: true, target, baseURL: checked.url, model, changed: [], notes: [] };
    if (target === 'chat') {
      const keepKey = String((config.chat && config.chat.apiKey) || '');
      config.chat = Object.assign({}, config.chat, {
        baseURL: base, apiKey: String(o.apiKey || '') || keepKey, model,
      });
      delete config.localModel;  // 显式切云端：本地不再截胡（与「存为默认」同一语义）
      // 网关侧只同步 base/model：磁盘上的 cloudKey 是密文，网关读不到明文密钥，
      // 所以换了主机必须清掉旧 cloudKey，否则会把旧主机的密钥发给新主机。
      const oldCloudBase = String((config.llm && config.llm.cloudBase) || '');
      config.llm = Object.assign({}, config.llm, { cloudBase: base, cloudModel: model });
      if (oldCloudBase && oldCloudBase !== base) {
        delete config.llm.cloudKey;
        out.notes.push('云端主机变了，已清掉网关侧的旧密钥，避免串用别家的 Key');
      }
      out.changed.push('对话、低语、日记、B 站评分、记忆抽取（统一读 config.chat）');
      out.notes.push('思维层（decision）按 V2.0 约束只走本地端点，不会跟着上云');
    } else {
      const file = o.file && /\.gguf$/i.test(String(o.file)) && fs.existsSync(String(o.file)) ? String(o.file) : '';
      config.localModel = { baseURL: checked.url, model, file };
      config.llm = Object.assign({}, config.llm, { localBase: checked.url, localModel: model });
      out.changed.push('对话、低语、日记、B 站评分（优先走 config.localModel）');
      out.changed.push('思维层 / 离线层（llmGateway 的本地端点已指向新服务）');
    }
    saveConfig();
    v1Audit('model-switched', target + ' ' + model + ' @ ' + checked.url);
    const view = sanitizeConfig(config);
    try {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('config:changed', view);
      }
    } catch (_) {}
    return out;
  }
  ipcMain.handle('opt:chat:api', async (_e, c) => {
    const cfg = config.chat || {};
    const fromPanel = String((c && c.apiKey) || '');
    const baseURL = (c && c.baseURL) || cfg.baseURL;
    const apiKey = fromPanel && fromPanel !== '***' ? fromPanel : cfg.apiKey;
    const model = (c && c.model) || cfg.model;
    const r = await llmRequest(baseURL, apiKey, model, FOUR_NATURE_PROMPT);
    // 调用成功即切换为全局模型（面板可关掉这个勾）；失败不写配置，避免坏配置把全局搞挂
    if (r && r.ok && !(c && c.apply === false)) {
      r.applied = applyGlobalModel('chat', { baseURL, apiKey, model });
    }
    return r;
  });
  // 记住本次选用的本地模型：对话页/低语/日记据此走本地服务，重启后仍然有效。
  function rememberLocal(file, baseURL) {
    if (!file || !/\.gguf$/i.test(String(file)) || !fs.existsSync(String(file))) return;
    const checked = validateBaseURL(baseURL || 'http://127.0.0.1:8080/v1');
    if (!checked.ok) { v1Audit('local-base-rejected', checked.error); return; }
    config.localModel = { file: String(file), baseURL: checked.url };
    saveConfig();
  }
  // 本地模型：先找到可用地址；若选用了 GGUF 文件，则关闭其它本地模型、启动所选模型再连接。
  ipcMain.handle('opt:chat:local', async (_e, c) => {
    const conn = await localModel.ensureConnected({ baseURL: c && c.baseURL, model: c && c.model, explicit: true });
    if (!conn.ok) return { ok: false, error: '本地模型未就绪：' + (conn.error || '') };
    const gguf = conn.autoStarted || (/\.gguf$/i.test(String(c && c.model || '')) ? c.model : '');
    rememberLocal(gguf, conn.baseURL);
    const r = await llmRequest(conn.baseURL, '', conn.model, FOUR_NATURE_PROMPT);
    // 调用成功即切换为全局模型：对话/低语/日记/评分改走这台本地服务，决策层端点同指
    if (r && r.ok && !(c && c.apply === false)) {
      r.applied = applyGlobalModel('local', { baseURL: conn.baseURL, model: conn.model, file: gguf });
    }
    return r;
  });
  ipcMain.handle('opt:model:scan', () => ({ ok: true, models: scanGguf() }));
  // 探测即自动连接：服务离线时扫描本机 GGUF、关掉其它模型、启动所选模型并连上。
  ipcMain.handle('opt:model:probe', async (_e, baseURL) => {
    const c = await localModel.ensureConnected({ baseURL, model: '' });
    if (c.ok) {
      rememberLocal(c.autoStarted, c.baseURL);
      return { ok: true, baseURL: c.baseURL, models: c.models || [],
        autoStarted: c.autoStarted || '', error: '' };
    }
    return { ok: false, baseURL: c.baseURL, models: c.models || [], error: c.error };
  });
  ipcMain.handle('opt:model:start', async (_e, o) => {
    const r = await localModel.switchModel(o || {});
    if (r.ok) rememberLocal(r.model, r.baseURL);
    return r;
  });
  ipcMain.handle('opt:model:stop', async () => localModel.stop());
  // 当前调用的模型（面板「测试」页只读展示）：不写配置、不拉起模型、只探测现状。
  ipcMain.handle('opt:model:current', async () => {
    const lm = config.localModel || {};
    const chat = config.chat || {};
    const out = {
      ok: true, at: Date.now(),
      local: { running: false, file: String(lm.file || ''), baseURL: String(lm.baseURL || ''),
        pid: 0, port: 0, command: '', processModel: '', serviceModels: [], processes: [], error: '' },
      gateway: { mode: '', localBase: '', localModel: '', cloudBase: '', cloudModel: '', cloudConfigured: false },
      actual: { provider: 'none', model: '', baseURL: '', reason: '' },
    };
    try {
      const p = await localModel.probe(lm.baseURL || '');
      const run = (p && p.running) || [];
      const first = run[0] || null;
      out.local.running = !!(p && p.ok);
      out.local.baseURL = String((p && p.baseURL) || lm.baseURL || '');
      out.local.pid = first ? (Number(first.pid) || 0) : 0;
      out.local.port = first ? (Number(first.port) || 0) : 0;
      out.local.command = first ? String(first.command || '') : '';
      out.local.processModel = first ? String(first.model || '') : '';
      out.local.serviceModels = (p && p.models) || [];
      out.local.processes = run.map((x) => ({ pid: x.pid, name: x.name, model: x.model, port: x.port }));
      out.local.error = String((p && p.error) || '');
    } catch (e) { out.local.error = String((e && e.message) || e); }
    try {
      if (llmGateway10 && typeof llmGateway10.publicConfig === 'function') {
        const g = llmGateway10.publicConfig(ROOT) || {};
        out.gateway = { mode: g.mode || '', localBase: g.localBase || '', localModel: g.localModel || '',
          cloudBase: g.cloudBase || '', cloudModel: g.cloudModel || '', cloudConfigured: !!g.configured };
      }
    } catch (_) {}
    const shortName = (f) => (f ? path.basename(String(f), path.extname(String(f))) : '');
    const runningName = out.local.processModel ? shortName(out.local.processModel)
      : ((out.local.serviceModels || [])[0] || '');
    if (out.local.running) {
      out.actual = {
        provider: 'local',
        model: runningName || shortName(lm.file) || '（由本地服务决定，服务未回报模型名）',
        baseURL: out.local.baseURL,
        reason: '本地服务在线：对话 / 思维层默认走这里',
      };
    } else if (out.gateway.cloudConfigured) {
      out.actual = { provider: 'cloud', model: out.gateway.cloudModel || '（云端未填模型名）',
        baseURL: out.gateway.cloudBase, reason: '本地未就绪，网关兜底到云端' };
    } else if (lm.file && fs.existsSync(String(lm.file))) {
      out.actual = { provider: 'local-file', model: shortName(lm.file), baseURL: lm.baseURL || '',
        reason: '已选用本地 GGUF，下次调用会自动拉起' };
    } else if (lm.model && lm.baseURL) {
      // 方式二「直接调用」切过来的服务（不一定是本机 GGUF）：如实说现在指向它
      out.actual = { provider: 'local-service', model: lm.model, baseURL: lm.baseURL,
        reason: '对话优先走这台本地/局域网服务；服务离线才退回云端配置' };
    } else if (chat.apiKey && chat.baseURL) {
      out.actual = { provider: 'chat-api', model: chat.model || '（未填模型名）', baseURL: chat.baseURL,
        reason: '本地模型不可用，走「方式一」API 配置' };
    } else {
      out.actual = { provider: 'none', model: '', baseURL: '',
        reason: '本地模型没运行、云端也没配齐：此刻只有专家规则层能作答' };
    }
    return out;
  });
  ipcMain.handle('opt:test:run', async (_e, id) => {
    if (!/^(test-(memory|taxonomy|schedule|persona|mind)|verify-traits|verify-offline)$/.test(String(id || ''))) {
      return { ok: false, error: '非法测试项' };
    }
    try {
      const { execFile } = require('node:child_process');
      const file = String(id) === 'verify-offline'
        ? path.join(ROOT, 'tools', 'verify-offline.js')
        : path.join(ROOT, 'brain', id + '.js');
      // v0.5.5：文件不存在时给清晰提示（有文件就照常跑，绝不误删入口）
      if (!fs.existsSync(file)) return { ok: false, error: '该测试文件未随当前包提供：' + path.basename(file) };
      const out = await new Promise((resolve) => {
        execFile(process.execPath, [file], { cwd: ROOT, timeout: 60000, encoding: 'utf8',
          env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }) },
          (err, stdout, stderr) => resolve({ text: (stdout || '') + (stderr || ''), code: err ? err.code : 0, err: err && err.message }));
      });
      return { ok: out.code === 0, output: out.text, error: out.code === 0 ? '' : (out.err || '退出码 ' + out.code) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // V1.0：渲染层取 HTTP token 与网关公开信息（不含任何密钥）
  ipcMain.handle('http:token', () => HTTP_TOKEN);
  ipcMain.handle('llm:public', () => {
    if (!llmGateway10 || typeof llmGateway10.publicConfig !== 'function') {
      return { ok: false, error: 'llmGateway 不可用', publicConfig: null, budget: null };
    }
    try {
      return {
        ok: true,
        publicConfig: llmGateway10.publicConfig(ROOT),
        budget: llmGateway10.budget(ROOT),
        localAvailable: typeof llmGateway10.localAvailable === 'function' ? llmGateway10.localAvailable() : false,
        cloudAvailable: typeof llmGateway10.cloudAvailable === 'function' ? llmGateway10.cloudAvailable() : false,
      };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('config:get', () => ({
    config: sanitizeConfig(config), // V1.0：apiKey/cloudKey 一律 '***'
    animations: allAnimations,
    petId: null,
    // v0.5.5：按文件存在性下发可用测试；null = 检测失败，前端降级为全显示
    availableTests: (() => {
      try {
        const ids = ['test-memory', 'test-taxonomy', 'test-schedule', 'test-persona',
          'test-mind', 'verify-traits', 'verify-offline'];
        return ids.filter((id) => fs.existsSync(id === 'verify-offline'
          ? path.join(ROOT, 'tools', 'verify-offline.js') : path.join(ROOT, 'brain', id + '.js')));
      } catch { return null; }
    })(),
  }));

  ipcMain.handle('config:set', (_event, next) => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) return sanitizeConfig(config);
    // V1.0：字段白名单。未知键（apiKey/cloudKey/chat/dataDir 等）一律拒绝，不进配置。
    const TOP_ALLOW = new Set(['pets', 'schedule', 'mind', 'http', 'whisperIntervalSec', 'llm', 'memory', 'autostart']);
    const MIND_ALLOW = new Set(['enabled', 'useModel', 'vecRecall', 'thetaVal', 'quietFactor', 'intervalSec',
      'speakPerHour', 'selfRepeatMin', 'wakeTime', 'bedtime']);
    const LLM_ALLOW = new Set(['mode', 'localBase', 'localModel', 'localKey', 'cloudBase', 'cloudModel',
      'budgetOffline', 'timeout', 'allowedHosts']);
    const MIND_LIMITS = {
      thetaVal: [0.2, 0.8], quietFactor: [0, 1], intervalSec: [5, 3600],
      speakPerHour: [0, 60], selfRepeatMin: [0, 1440], wakeTime: [0, 1439], bedtime: [0, 1439],
    };
    const picked = {};
    for (const k of Object.keys(next)) {
      if (!TOP_ALLOW.has(k)) { v1Audit('config-set-rejected-key', k); continue; }
      picked[k] = next[k];
    }
    const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (obj(picked.http)) {
      const h = {};
      if ('port' in picked.http) h.port = Math.round(numClamp(picked.http.port, 1024, 65535, config.http.port));
      if ('enabled' in picked.http) h.enabled = Boolean(picked.http.enabled);
      for (const k of Object.keys(picked.http)) if (!(k in h)) v1Audit('config-set-rejected-http-key', k);
      picked.http = h;
    }
    if (obj(picked.mind)) {
      const m = {};
      for (const k of Object.keys(picked.mind)) {
        if (!MIND_ALLOW.has(k)) { v1Audit('config-set-rejected-mind-key', k); continue; }
        m[k] = picked.mind[k];
      }
      for (const k of Object.keys(MIND_LIMITS)) {
        if (k in m) m[k] = numClamp(m[k], MIND_LIMITS[k][0], MIND_LIMITS[k][1], config.mind[k]);
      }
      picked.mind = m;
    }
    if (obj(picked.llm)) {
      const l = {};
      for (const k of Object.keys(picked.llm)) {
        // cloudKey 单独校验：仅在 cloudBase 已是显式允许的 https 主机时接受；
        // 打码值 '***' 一律忽略，真值只留内存并在落盘时加密。
        if (k === 'cloudKey') {
          const raw = String(picked.llm.cloudKey || '').trim();
          if (raw && raw !== '***') {
            const base = String(picked.llm.cloudBase || (config.llm && config.llm.cloudBase) || '');
            let httpsOk = false;
            try { httpsOk = new URL(base).protocol === 'https:' && validateBaseURL(base).ok; } catch (_) {}
            if (httpsOk) l.cloudKey = raw.slice(0, 512);
            else v1Audit('llm-cloudkey-rejected', 'cloudBase 需为显式允许的 https 主机');
          }
          continue;
        }
        if (!LLM_ALLOW.has(k)) { v1Audit('config-set-rejected-llm-key', k); continue; }
        l[k] = picked.llm[k];
      }
      if ('budgetOffline' in l) l.budgetOffline = Math.round(numClamp(l.budgetOffline, 0, 200, config.llm.budgetOffline));
      if ('timeout' in l) l.timeout = Math.round(numClamp(l.timeout, 1000, 60000, config.llm.timeout));
      picked.llm = l;
    }
    if ('pets' in picked && !Array.isArray(picked.pets)) { v1Audit('config-set-rejected-pets', 'not an array'); delete picked.pets; }
    const merged = Object.assign({}, config, picked);
    merged.http = obj(picked.http) ? Object.assign({}, config.http, picked.http) : config.http;
    merged.mind = obj(picked.mind) ? Object.assign({}, config.mind, picked.mind) : config.mind;
    merged.llm = obj(picked.llm) ? Object.assign({}, config.llm, picked.llm) : config.llm;
    merged.schedule = obj(picked.schedule) ? Object.assign({}, config.schedule, picked.schedule) : config.schedule;
    merged.memory = obj(picked.memory) ? Object.assign({}, config.memory, picked.memory) : config.memory;
    config = merged;
    saveConfig();
    rebuildScheduler();
    for (const s of states.values()) {
      const pc = getPetConfig(s.id);
      const w = Math.max(160, Number(pc.size) || 320);
      if (w !== s.width) {
        s.width = w;
        s.height = Math.round((w * 9) / 16);
        // V9.0：面板改尺寸——同步更新 min/max 锁定值（V3 稳定做法）。
        s.win.setMinimumSize(s.width, s.height);
        s.win.setMaximumSize(s.width, s.height);
        s.win.setSize(s.width, s.height);
      }
    }
    for (const pc of config.pets) if (!states.has(pc.id)) createPetWindow(pc);
    for (const [id, s] of states) {
      if (!config.pets.some((p) => p.id === id)) s.win.close();
    }
    const view = sanitizeConfig(config); // V1.0：广播也不带密钥
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('config:changed', view);
    }
    return view;
  });

  ipcMain.on('pet:hit', (event, hit) => {
    const s = stateOf(event);
    if (!s || s.hit === hit) return;
    s.hit = hit;
    s.win.setIgnoreMouseEvents(!hit, { forward: true });
  });

  ipcMain.on('pet:check-size', (event) => {
    const s = stateOf(event);
    if (!s || s.win.isDestroyed()) return;
    // V6.0：check-size 完全不碰尺寸与位置——尺寸由 resized 事件驱动，位置由物理帧驱动。
    // 原实现每次 mousedown 都同步 DPI 取整放大的 bounds，连点会持续变大。
  });

  ipcMain.on('pet:drag-start', (event, point) => {
    const s = stateOf(event);
    if (!s) return;
    const b = s.win.getBounds();
    const cursor = screen.getCursorScreenPoint();
    s.dragOffset = { x: b.x - cursor.x, y: b.y - cursor.y };
    s.dragging = true;
    s.tween = null;
    s.vx = 0;
    s.vy = 0;
    // V5.0：拖拽期间冻结尺寸同步，防止 DPI 取整误差被累积成"变大"。
    s.dragSize = { w: s.width, h: s.height };
    s.lastDrag = { x: cursor.x, y: cursor.y, t: Date.now() };
  });

  ipcMain.on('pet:drag-move', (event, point) => {
    const s = stateOf(event);
    if (!s || !s.dragging || !s.lastDrag) return;
    const cursor = screen.getCursorScreenPoint();
    const dt = Math.max(8, Date.now() - s.lastDrag.t);
    s.lastDrag = { x: cursor.x, y: cursor.y, t: Date.now() };
    const oldX = s.x;
    const oldY = s.y;
    const next = clampPosition(s, cursor.x + s.dragOffset.x, cursor.y + s.dragOffset.y);
    s.x = next.x;
    s.y = next.y;
    s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
    s.vx = Math.max(-38, Math.min(38, (s.x - oldX) / dt * 16));
    s.vy = Math.max(-38, Math.min(38, (s.y - oldY) / dt * 16));
  });

  ipcMain.on('pet:drag-end', (event) => {
    const s = stateOf(event);
    if (!s) return;
    s.dragging = false;
    s.lastDrag = null;
    // V6.0：拖拽移动绝不改尺寸——DPI 取整由 resize 事件在边缘拖拽时统一处理。
    // 拖拽前后尺寸必须一致，否则就是被污染了。
    if (s.dragSize) {
      // V8.3：拖拽期间 Windows 可能拉伸窗口，必须用快照尺寸强制恢复。
      s.width = s.dragSize.w;
      s.height = s.dragSize.h;
      const bb = s.win.getBounds();
      if (bb.width !== s.width || bb.height !== s.height) {
        try { s.win.setSize(s.width, s.height); } catch (_) {}
      }
      s.dragSize = null;
    }
    const b = s.win.getBounds();
    const next = clampPosition(s, b.x, b.y);
    if (next.x !== b.x || next.y !== b.y) {
      s.x = next.x;
      s.y = next.y;
      s.vx = 0;
      s.vy = 0;
      s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
    }
    const pc = getPetConfig(s.id);
    pc.x = Math.round(s.x);
    pc.y = Math.round(s.y);
    saveConfig();
  });

  ipcMain.on('pet:roam', (event, data) => {
    const s = stateOf(event);
    if (!s || getPetConfig(s.id).fixed) return;
    const b = s.win.getBounds();
    const area = displayBoundsFor(b);
    const minX = area.x;
    const maxX = area.x + area.width - s.width;
    const span = maxX - minX;
    // 方向严格跟随角色朝向：dir=1 朝右（从左往右），dir=-1 朝左（从右往左）
    let dir = Math.sign(Number(data.dir || 0)) || 1;
    const margin = Math.min(24, span * 0.05);
    let to = dir > 0 ? maxX - margin : minX + margin;
    // 该方向剩余空间不足则掉头，保证「走到一侧→掉头走回来」，不会卡在边缘原地踏步
    if (Math.abs(to - b.x) < span * 0.3) {
      dir = -dir;
      to = dir > 0 ? maxX - margin : minX + margin;
    }
    to = Math.max(minX, Math.min(maxX, to));
    s.x = b.x;
    s.y = b.y;
    s.tween = { from: b.x, to, t0: Date.now(), duration: Math.max(200, Number(data.duration) || 2000) };
    if (to !== b.x && !event.sender.isDestroyed()) {
      event.sender.send('pet:roam-dir', { dir });
    }
  });

  ipcMain.on('pet:home', (event) => {
    const s = stateOf(event);
    if (!s) return;
    const area = workAreaFor(s.win.getBounds());
    s.tween = null;
    s.vx = 0;
    s.vy = 0;
    s.x = area.x + area.width - s.width - 24;
    s.y = area.y + 24;
    s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
  });

  ipcMain.on('pet:state', (event, patch) => {
    /* v0.8.1 */ try {
      if (patch && patch.anim) {
        const mm = (typeof currentMental === 'function' ? currentMental() : null) || {};
        animHistory81.record({
          name: patch.anim, label: mm.label, V: mm.valence, A: mm.arousal,
          M: relations81.view({ now: Date.now(), dir: DATA_DIR }).M,
          credit: patch.credit, brainId: String((config && config.brainId) || 'unknown'), now: Date.now(),
        }, DATA_DIR);
      }
    } catch (_) {}
    const s = stateOf(event);
    if (!s || !patch) return;
    for (const key of ['anim', 'bubble', 'sleep', 'work']) {
      if (key in patch) s[key] = patch[key];
    }
  });

  ipcMain.on('panel:open', (_event, data) => openPanel(String(data.kind || 'chat'), data.petId));
  ipcMain.on('panel:close', () => {
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
  });
  ipcMain.on('pet:hide', (event) => {
    const s = stateOf(event);
    if (s) s.win.hide();
  });
  ipcMain.on('pet:quit', () => app.quit());

  ipcMain.on('pet:speak', (_event, data) => sendCommand(data.petId, { type: 'bubble', text: String(data.text || '') }));

  ipcMain.on('pet:menu', (event, petId) => {
    const s = stateOf(event) || states.get(petId);
    if (!s) return;
    const template = [
      {
        label: '换个动作',
        submenu: allAnimations.slice(0, 120).map((name) => ({
          label: name,
          click: () => { hostIntervention88(s.id, name); sendCommand(s.id, { type: 'anim', name }); },
        })),
      },
      { label: '碎碎念', click: () => sendCommand(s.id, { type: 'whisper' }) },
      { label: '对话', click: () => openPanel('chat', s.id) },
      { label: '待办事项', click: () => openPanel('todo', s.id) },
      { label: '班排表', click: () => openPanel('schedule', s.id) },
      { label: '人格档案', click: () => openPanel('persona', s.id) },
      { label: '记忆库', click: () => openPanel('memory', s.id) },
      { label: '内心状态', click: () => openPanel('mind', s.id) },
      { type: 'separator' },
      {
        label: s.sleep ? '起来' : '睡觉',
        click: () => sendCommand(s.id, { type: s.sleep ? 'wake' : 'sleep' }),
      },
      {
        label: '回到初始位置',
        click: () => {
          const area = workAreaFor(s.win.getBounds());
          s.tween = null;
          s.vx = 0;
          s.vy = 0;
          s.x = area.x + area.width - s.width - 24;
          s.y = area.y + 24;
          s.win.setPosition(Math.round(s.x), Math.round(s.y)); // V7: 只改位置，绝不触发 resized
        },
      },
      { label: '设置', click: () => openPanel('settings', s.id) },
      { label: '模型 / 测试', click: () => openPanel('model', s.id) },
      { label: '隐藏宠物', click: () => s.win.hide() },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ];
    Menu.buildFromTemplate(template).popup({ window: s.win });
  });

  ipcMain.handle('chat:send', async (event, data) => {
    const s = stateOf(event);
    const petCfg = getPetConfig(s ? s.id : (data && data.petId));
    const text = String((data && data.text) || '');
    const key = petCfg.id;
    const history = histories.get(key) || [];
    history.push({ role: 'user', content: text });
    if (mind) { mind.noteHostMessage(); saveMindState(); }
/* v0.8.2 */
    try { relationsHooks82.onHostMessage({ now: Date.now(), brainId: String((config && config.brainId) || 'unknown') }, DATA_DIR); } catch (_) {}
    evaluateMental('host', text, 'chat');
    rememberMood(text);
    // V1.0：chat 层优先网关，失败回退原 llmChat
    const reply = await v1Chat([
      { role: 'system', content: systemFor(petCfg, text, '请用中文简短回答，不超过80字。' + mentalHint()) },
      ...history.slice(-10),
    ]);
    if (reply) history.push({ role: 'assistant', content: reply });
    histories.set(key, history.slice(-20));
    markMentalExpressed(reply);
    rememberChat(text, reply);
    recordConversation(text, reply);
    return { reply: reply || '（未配置模型或未填写 API Key）', ok: Boolean(reply) };
  });

  ipcMain.handle('whisper:next', async (event) => {
    const s = stateOf(event);
    const petCfg = getPetConfig(s ? s.id : null);
    const text = await v1Chat([
      {
        role: 'system',
        content:
          petCfg.persona + '\n' + personaLine() +
          '\n现在说一句碎碎念：20字以内，自然随意，不要解释自己，不要提你是AI，只输出这句话本身。',
      },
      { role: 'user', content: '说一句吧' },
    ], { temperature: 0.9, maxTokens: 128 });
    return { text: text || '今天也在认真陪着你呢。', ok: Boolean(text) };
  });

  ipcMain.handle('pet:info', (event, petId) => {
    const s = stateOf(event);
    const id = s ? s.id : petId || null;
    return { id, config: getPetConfig(id) };
  });
}

function createTray() {
  try {
    const icon = nativeImage.createFromPath(path.join(ASSETS, 'logo.png')).resize({ width: 16 });
    tray = new Tray(icon);
    tray.setToolTip('桌面宠物');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示所有宠物', click: () => states.forEach((s) => s.win.show()) },
        { label: '隐藏所有宠物', click: () => states.forEach((s) => s.win.hide()) },
        { type: 'separator' },
        {
          label: '设置',
          click: () => {
            const first = states.values().next().value;
            openPanel('settings', first ? first.id : '');
          },
        },
        {
          label: '模型 / 测试',
          click: () => {
            const first = states.values().next().value;
            openPanel('model', first ? first.id : '');
          },
        },
        { label: '退出', click: () => app.quit() },
      ]),
    );
  } catch (err) {
    console.error('[pet] 托盘创建失败:', err.message);
  }
}

// === 单实例：第二次双击只唤起已有实例，避免两份桌宠抢端口/抢记忆写入 ===
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    for (const s of states.values()) if (!s.win.isDestroyed()) s.win.show();
    if (panelWin && !panelWin.isDestroyed()) panelWin.show();
  });
}

function applyAutostart() {
  try {
    if (!app.isPackaged) { console.log('[pet] 开发模式跳过开机自启'); return; }
    app.setLoginItemSettings({ openAtLogin: Boolean(config.autostart), path: process.execPath, args: [] });
  } catch (e) { console.error('[pet] 自启设置失败:', e.message); }
}

function setChineseApplicationMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开桌宠面板', click: () => openPanel('chat') },
        { type: 'separator' },
        { label: '关闭窗口', role: 'close' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '删除', role: 'delete' },
        { label: '全选', role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '强制重新加载', role: 'forceReload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭', role: 'close' },
        { type: 'separator' },
        { label: '显示所有宠物', click: () => states.forEach((s) => s.win.show()) },
        { label: '隐藏所有宠物', click: () => states.forEach((s) => s.win.hide()) },
        { label: '桌宠面板', click: () => openPanel('chat') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  bootLog('ready; installRoot=' + INSTALL_ROOT);
  setChineseApplicationMenu();
  if (!gotSingleLock) return;
  setDataDir(defaultDataDir()); // 先落默认可写目录，迁移才有地方放
  migrateLegacyData();
  loadConfig();                 // 内部 setDataDir(config.dataDir)
  /* v0.8.3 */
  // 出厂一次固化 brainId。此前全项目只有读没有写 → 账本恒 unknown；
  // 换脑由宿主触发 opt:brain:regrow，旧版本仍可按 brainId 重放。
  if (!config.brainId) {
    try {
      const sig = [Date.now(), (config.chat && config.chat.model) || 'none',
        (personaSeed83() || 'seed')].join('|');
      config.brainId = 'b_' + require('crypto').createHash('sha256').update(sig).digest('hex').slice(0, 12);
      saveConfig();
    } catch (_) { config.brainId = config.brainId || 'unknown'; }
  }
  function personaSeed83() {
    try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'persona.json'), 'utf8')).origin.seed; }
    catch (_) { return null; }
  }
  bootLog('config loaded; dataDir=' + DATA_DIR + '; memory=' + MEMORY_DIR);
  applyAutostart();
  try {
    allAnimations = fs
      .readdirSync(WEBM_DIR)
      .filter((f) => f.toLowerCase().endsWith('.webm'))
      .map((f) => f.replace(/\.webm$/i, ''))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch (err) {
    console.error('[pet] 动画目录读取失败:', err.message);
  }
  registerIpc();
  config.pets.forEach(createPetWindow);
  createTray();
  loadPersona();
  memory = new Memory({ dir: MEMORY_DIR });
  try {
    const boot = memory.bootstrap(7);
    console.log('[pet] 记忆库就绪：活跃 ' + memory.state.active.length + ' / 遗忘 ' + memory.state.forgetting.length +
      (boot.length ? '（补打包 ' + boot.length + ' 天）' : ''));
  } catch (e) { console.error('[pet] 记忆库初始化失败:', e.message); }
  startHttpServer();
  rebuildScheduler();
  loadMindState();
  buildMind();
  bootLog('mind ready; idle=' + Math.round((Date.now() - mindState.lastInteractionTs) / 60000) + 'min');
  v1SetInterval(physicsTick, 16);
  v1SetInterval(scheduleTick, 5000); // 班排表每5秒检查一次槽位
  v1SetInterval(memoryTick, 600000); // 记忆维护：梦境到期、日结、遗忘层推进
  const mindSec = Math.max(15, Number((config.mind && config.mind.intervalSec) || 60));
  v1SetInterval(thinkTick, mindSec * 1000); // 思维层决策周期
  v1SetTimeout(thinkTick, 15000);           // 启动后先跑一轮，UI 立刻有读数
  /* v0.8.3 */
  // 运行态提示（不是锁）：落在 DATA_DIR，30s 自然过期，崩溃不残留。
  try { heartbeat83.touch(DATA_DIR, { brainId: String(config.brainId || 'unknown') }); } catch (_) {}
  v1SetInterval(() => {
    try { heartbeat83.touch(DATA_DIR, { brainId: String(config.brainId || 'unknown') }); } catch (_) {}
  }, 5000);
});

app.on('window-all-closed', (event) => event.preventDefault());

// === V1.0 优雅退出：清理所有登记过的定时器、关闭 HTTP 服务、flush 状态 ===
let v1Quitting = false;
app.on('before-quit', () => {
  if (v1Quitting) return;
  v1Quitting = true;
  // V2.0：先冲刷记忆库延迟落盘（markDirty 的 3s 定时写入），再清定时器
  try { memory && memory.flushPending && memory.flushPending(); } catch (_) {}
  v1ClearTimers();
  try { saveMindState(); } catch (_) {}
  try { if (persona && persona.profile) savePersona(); } catch (_) {}
  try { saveConfig(); } catch (_) {}
  if (server) {
    try { server.close(); } catch (_) {}
    server = null;
  }
});
