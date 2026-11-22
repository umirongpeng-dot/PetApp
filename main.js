// === 启动自检日志（%TEMP%\pet-boot.log）：打包后 GUI 无控制台，靠它排查启动失败 ===
const BOOT_LOG = require('node:path').join(require('node:os').tmpdir(), 'pet-boot.log');
try { require('node:fs').writeFileSync(BOOT_LOG, '[' + new Date().toISOString() + '] boot\n'); } catch {}
function bootLog(msg) {
  try { require('node:fs').appendFileSync(BOOT_LOG, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch {}
}
process.on('uncaughtException', (e) => bootLog('UNCAUGHT: ' + ((e && e.stack) || e)));
process.on('unhandledRejection', (e) => bootLog('REJECT: ' + ((e && e.stack) || e)));

const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, dialog, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Schedule } = require('./brain/schedule');
const { Persona, TRAITS, labelOf } = require('./brain/persona');
const { Memory, dayKey } = require('./brain/memory');
const { Mind } = require('./brain/think');
const evolve = require('./brain/evolve');
const affect = require('./brain/affect');
const mental = require('./brain/mental');
const calibrate = require('./brain/calibrate');
const insula = require('./brain/insula');

const ROOT = __dirname;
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
  setDataDir(config.dataDir || DATA_DIR); // 配置里的记忆地址优先
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8'); } catch {}
}

/**
 * 旧版本数据迁移（一次性、只复制不删除）：
 * 旧：%APPDATA%\standalone-pet\{standalone-pet-config.json, persona.json, memory}
 * 新：%LOCALAPPDATA%\StandalonePet\config.json + <记忆地址>\{persona.json, 记忆库}
 */
function migrateLegacyData() {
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
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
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
  const b = s.win.getBounds();
  const area = displayBoundsFor({ ...b, x: Math.round(x), y: Math.round(y) });
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - s.width, x)),
    y: Math.max(area.y, Math.min(area.y + area.height - s.height, y)),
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
    anim: '',
    bubble: '',
    sleep: false,
    work: '',
  };
  states.set(petCfg.id, state);
  byWebContents.set(webContentsId, state);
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
      width: 480,
      height: 520,
      frame: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      title: '桌宠面板',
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

async function llmRequest(baseURL, apiKey, model, prompt) {
  const url = String(baseURL || '').replace(/\/+$/, '') + '/chat/completions';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: String(prompt || '') }], temperature: 0.7 }),
    });
    if (!res.ok) {
      let detail = '';
      try { const e = await res.json(); detail = (e.error && (e.error.message || e.error.code)) || ''; } catch {}
      throw new Error('HTTP ' + res.status + (detail ? '：' + String(detail).slice(0, 200) : ''));
    }
    const j = await res.json();
    const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return { ok: true, text: typeof text === 'string' ? text.trim() : JSON.stringify(j).slice(0, 500) };
  } catch (e) { return { ok: false, error: e.message }; }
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
  const cfg = config.chat;
  if (!cfg.apiKey) return null;
  try {
    const res = await fetch(String(cfg.baseURL).replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({ model: cfg.model, messages, temperature: 0.85 }),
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

/** 用模型生成日记正文：人格底色 + 当天记忆素材 + 心境；失败返回 null 让调用方降级模板 */
async function generateDiaryText(mental, dayStr, opts = {}) {
  const label = (mental && mental.label) || '平静';
  const words = Math.max(1, Math.min(3000, Number(opts.words) || 0));
  const rows = (memory && memory.state.active) || [];
  const facts = rows.filter((e) => e.day === dayStr && e.source !== 'journal' && !e.pin)
    .slice(0, words ? 30 : 8).map((e) => '- ' + String(e.text || '').slice(0, words ? 200 : 60));
  // 人格统一：日记与对话共用同一套身份/人设，不再各写一套
  const who = ((config.pets && config.pets[0] && config.pets[0].persona) || '') + '\n' + personaLine();
  const sys = who + '\n你现在在写只有自己能看见的私密日记。' +
    (words
      ? '用第一人称、口语化中文写下今天的感受与思绪，写成一篇约 ' + words + ' 字的连贯日记，可分段。'
      : '用第一人称、两三句、口语化中文写下今天的感受。') +
    '只输出正文，不要标题、引号或「日记」二字。';
  const user = (personaLine() ? '我的性格底色：' + personaLine() + '\n' : '') +
    '今天的心情：' + label + '\n今天发生的事：\n' + (facts.join('\n') || '（没什么特别的事）') + '\n请写下今天的日记：';
  const raw = await llmChat([
    { role: 'system', content: sys },
    { role: 'user', content: user },
  ]);
  if (!raw) return null;
  const lines = String(raw).replace(/^["'「【]|[」】"']$/g, '')
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const clean = (words ? lines.join('\n') : lines.join(' ')).slice(0, words ? Math.ceil(words * 1.6) : 200);
  return clean || null;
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

/** 统一拼 system：人设 + 人格底色 + 记忆素材 + 额外要求 */
function systemFor(petCfg, text, extra) {
  return [petCfg.persona, personaLine(), memoryContext(text), extra || ''].filter(Boolean).join('\n');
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
};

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
  mind = new Mind({
    getPersona: () => (persona ? persona.profile : null),
    getMemory: () => memory,
    getScheduler: () => scheduler,
    state: mindState,
    askModel: (system, user) => llmChat([
      { role: 'system', content: system + '\n' + personaLine() },
      { role: 'user', content: user },
    ]),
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
    let st = mindState.mental;
    if (!st) {
      const r = evaluateMental('host', '', 'init');
      return r ? r.state : null;
    }
    const d = mental.decay(st, Date.now());
    if (Math.abs((Number(d.valence) || 0) - (Number(st.valence) || 0)) > 0.005
      || Math.abs((Number(d.arousal) || 0) - (Number(st.arousal) || 0)) > 0.005) {
      mindState.mental = Object.assign({}, st, {
        at: d.at,
        valence: Number(d.valence.toFixed(3)),
        arousal: Number(d.arousal.toFixed(2)),
        intensity: Number(d.intensity.toFixed(2)),
      });
      saveMindState();
    }
    return mindState.mental;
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

/** 执行 verdict：行动层只照做，不判断该不该说 */
function applyVerdict(r) {
  const v = r.verdict || {};
  if (v.speak === 1) {
    sendCommand(null, { type: 'whisper', text: v.line || '' });
  } else if (v.speak === 2) {
    sendCommand(null, { type: 'bubble', text: v.line || '……' });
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
      salience: r.salience, gateOpen: r.gateOpen, calls: r.calls,
    };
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
    const r = evolve.revisePending(persona.profile, {
      persona, blacklist: (config.schedule && config.schedule.blacklist) || [], now,
    });
    mindState.lastRollDay = today;
    saveMindState();
    // DMN 日结：日记按概率触发（非必然），心理活动参与概率与内容权重
    // 生成走模型（单次调用，搭在日结上）；失败降级模板，异步不阻塞日结主流程
    (async () => {
      try {
        const moodNow = currentMental() || ((mind && config.mind && config.mind.enabled)
          ? affect.mentalFrom(memory, Date.now()) : null);
        const label = (moodNow && moodNow.label) || '平静';
        const generated = await generateDiaryText(moodNow, today);
        const text = '【日记】' + (generated || ('今天的心情是' + label + '。'));
        const jr = memory.journalWrite({ text, mental });
        if (jr.written) console.log('[mind] 日结：写下日记（概率 ' + jr.p + '，' + (generated ? '模型生成' : '模板降级') + '）');
      } catch (e) { console.error('[mind] 日记触发失败:', e.message); }
    })();
    if (r.revised.length || r.manual.length) {
      savePersona();
      console.log('[mind] 日结：替换 ' + r.revised.length + ' 项，待人工 ' + r.manual.length + ' 项');
    }
    return r;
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
  for (const s of states.values()) {
    if (s.win.isDestroyed()) continue;
    const guard = s.win.getBounds();
    if (Math.abs(guard.width - s.width) > 8 || Math.abs(guard.height - s.height) > 8) {
      s.win.setSize(s.width, s.height);
    }
    if (s.dragging) continue;
    const b = s.win.getBounds();
    s.x = b.x;
    s.y = b.y;

    if (s.tween) {
      const t = Math.min(1, (Date.now() - s.tween.t0) / s.tween.duration);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      s.x = s.tween.from + (s.tween.to - s.tween.from) * e;
      s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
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
      s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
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
    s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
  }
}

function startHttpServer(port, attempt = 0) {
  if (!config.http.enabled) return;
  const p = Number(port) || Number(config.http.port) || 7340;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const query = url.searchParams;
    const json = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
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
        mentalWords: affect.LABELS,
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
          salience: r.salience, gateOpen: r.gateOpen, calls: r.calls, manual: true,
        };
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
          config.mind.thetaVal = stats.recommended;
          mind.setCfg(Object.assign({}, config.mind, {
            bedtime: (config.schedule && config.schedule.bedtime) || config.mind.bedtime,
          }));
          saveConfig();
          return json(200, { ok: true, applied: true, thetaVal: stats.recommended, stats });
        }
        return json(200, { ok: true, applied: false, stats });
      }
      if (action === 'config') {
        const allow = ['enabled', 'useModel', 'thetaVal', 'quietFactor', 'intervalSec',
          'speakPerHour', 'selfRepeatMin', 'wakeTime', 'bedtime'];
        for (const k of allow) {
          if (data[k] === undefined) continue;
          config.mind[k] = data[k];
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
        // 调试/试演：不走决策，直接按 speak 值执行一次，用来验证行动层通道
        const speak = Number(data.speak) === 2 ? 2 : 1;
        const r = {
          ok: true,
          verdict: { speak, skill: 'chat', reason: speak === 2 ? 'seek' : 'self', line: String(data.text || '试一下') },
          mental: currentMental() || affect.mentalFrom(memory, Date.now()),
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
      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index';
      const indexKind = layer === 'diary' ? 'diary' : (layer === 'mental' ? 'mental' : 'dream');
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
        const moodNow = currentMental() || ((mind && config.mind && config.mind.enabled)
          ? affect.mentalFrom(memory, Date.now()) : null);
        const label = (moodNow && moodNow.label) || '平静';
        let text = String(data.text || '').trim();
        if (!text) {
          const generated = await generateDiaryText(moodNow, dayKey(Date.now()), { words: Number(data.words) || 0 });
          text = '【日记】' + (generated || ('今天的心情是' + label + '。'));
        }
        const r = memory.journalWrite({ text, mental, force: true });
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
        });
        if (!r.ok) return json(400, r);
        savePersona();
        return json(200, {
          ok: true, profile: persona.snapshot(), usedModel: Boolean(raw),
          poolSize: ov.traits.length,
          poolLabel: ov.traits.map((id) => labelOf(id)),
        });
      } else if (action === 'setName') {
        const r = persona.setName(data.value);
        if (!r.ok) return json(400, r);
        savePersona();
        return json(200, r);
      } else if (action === 'search') {
        const r = persona.search(data.keyword, data.zodiac, data.blood, data.sign);
        return json(200, { ok: true, results: r, scope: '二级库内' });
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
      s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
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
        evaluateMental('host', text, 'chat');   // 先判定"这话是谁的情绪"，再决定心情
        rememberMood(text);
        const reply = await llmChat([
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
      setTimeout(() => startHttpServer(next, attempt + 1), 150);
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
  // === 安装位置 / 记忆地址 / 开机自启 ===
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
    try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8'); } catch {}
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
    config.chat = Object.assign({}, config.chat, {
      baseURL: String((c && c.baseURL) || '').trim(),
      apiKey: String((c && c.apiKey) || '').trim(),
      model: String((c && c.model) || '').trim(),
    });
    saveConfig();
    return { ok: true };
  });
  // === 模型预设：保存多套配置，一键切换（切换后立即生效，无需重启）===
  ipcMain.handle('opt:preset:list', () => ({
    ok: true,
    presets: Array.isArray(config.modelPresets) ? config.modelPresets : [],
    current: {
      baseURL: config.chat && config.chat.baseURL,
      apiKey: config.chat && config.chat.apiKey,
      model: config.chat && config.chat.model,
    },
  }));
  ipcMain.handle('opt:preset:save', (_e, p) => {
    const clean = {
      id: String((p && p.id) || 'preset-' + Date.now()),
      name: String((p && p.name) || '未命名').trim().slice(0, 40),
      baseURL: String((p && p.baseURL) || '').trim(),
      apiKey: String((p && p.apiKey) || '').trim(),
      model: String((p && p.model) || '').trim(),
    };
    if (!Array.isArray(config.modelPresets)) config.modelPresets = [];
    const i = config.modelPresets.findIndex((x) => x.id === clean.id);
    if (i >= 0) config.modelPresets[i] = clean; else config.modelPresets.push(clean);
    saveConfig();
    return { ok: true, presets: config.modelPresets };
  });
  ipcMain.handle('opt:preset:delete', (_e, id) => {
    if (!Array.isArray(config.modelPresets)) config.modelPresets = [];
    config.modelPresets = config.modelPresets.filter((x) => x.id !== String(id || ''));
    saveConfig();
    return { ok: true, presets: config.modelPresets };
  });
  ipcMain.handle('opt:preset:use', (_e, id) => {
    const p = (Array.isArray(config.modelPresets) ? config.modelPresets : []).find((x) => x.id === String(id || ''));
    if (!p) return { ok: false, error: '预设不存在' };
    config.chat = { baseURL: p.baseURL || '', apiKey: p.apiKey || '', model: p.model || '' };
    saveConfig();
    for (const s of states.values()) {
      const w = s.win;
      if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('config:changed', config);
    }
    return { ok: true, chat: config.chat, name: p.name };
  });
  ipcMain.handle('opt:chat:api', async (_e, c) => {
    const cfg = config.chat || {};
    return llmRequest(
      (c && c.baseURL) || cfg.baseURL,
      (c && c.apiKey) || cfg.apiKey,
      (c && c.model) || cfg.model,
      FOUR_NATURE_PROMPT
    );
  });
  ipcMain.handle('opt:chat:local', async (_e, c) =>
    llmRequest((c && c.baseURL) || 'http://127.0.0.1:11434/v1', '', (c && c.model) || '', FOUR_NATURE_PROMPT));
  ipcMain.handle('opt:model:scan', () => ({ ok: true, models: scanGguf() }));
  ipcMain.handle('opt:model:probe', async (_e, baseURL) => {
    const u = String(baseURL || '').replace(/\/+$/, '') + '/models';
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      return { ok: true, models: (j.data || []).map((m) => m.id) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('opt:test:run', async (_e, id) => {
    if (!/^(test-(memory|taxonomy|schedule|persona|mind)|verify-traits)$/.test(String(id || ''))) {
      return { ok: false, error: '非法测试项' };
    }
    try {
      const { execFile } = require('node:child_process');
      const file = path.join(ROOT, 'brain', id + '.js');
      const out = await new Promise((resolve) => {
        execFile(process.execPath, [file], { cwd: ROOT, timeout: 60000, encoding: 'utf8',
          env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }) },
          (err, stdout, stderr) => resolve({ text: (stdout || '') + (stderr || ''), code: err ? err.code : 0, err: err && err.message }));
      });
      return { ok: out.code === 0, output: out.text, error: out.code === 0 ? '' : (out.err || '退出码 ' + out.code) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('config:get', () => ({
    config,
    animations: allAnimations,
    petId: null,
  }));

  ipcMain.handle('config:set', (_event, next) => {
    if (!next || typeof next !== 'object') return config;
    config = {
      ...config,
      ...next,
      chat: { ...config.chat, ...(next.chat || {}) },
      http: { ...config.http, ...(next.http || {}) },
      schedule: { ...config.schedule, ...(next.schedule || {}) },
    };
    saveConfig();
    rebuildScheduler();
    for (const s of states.values()) {
      const pc = getPetConfig(s.id);
      const w = Math.max(160, Number(pc.size) || 320);
      if (w !== s.width) {
        s.width = w;
        s.height = Math.round((w * 9) / 16);
        s.win.setMinimumSize(s.width, s.height);
        s.win.setMaximumSize(s.width, s.height);
        s.win.setSize(s.width, s.height);
      }
    }
    for (const pc of config.pets) if (!states.has(pc.id)) createPetWindow(pc);
    for (const [id, s] of states) {
      if (!config.pets.some((p) => p.id === id)) s.win.close();
    }
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('config:changed', config);
    }
    return config;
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
    const b = s.win.getBounds();
    if (b.width !== s.width || b.height !== s.height) {
      s.win.setMinimumSize(s.width, s.height);
      s.win.setMaximumSize(s.width, s.height);
      s.win.setSize(s.width, s.height);
    }
    const next = clampPosition(s, b.x, b.y);
    if (next.x !== b.x || next.y !== b.y) {
      s.x = next.x;
      s.y = next.y;
      s.vx = 0;
      s.vy = 0;
      s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
    }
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
    s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
    s.vx = Math.max(-38, Math.min(38, (s.x - oldX) / dt * 16));
    s.vy = Math.max(-38, Math.min(38, (s.y - oldY) / dt * 16));
  });

  ipcMain.on('pet:drag-end', (event) => {
    const s = stateOf(event);
    if (!s) return;
    s.dragging = false;
    s.lastDrag = null;
    const b = s.win.getBounds();
    const next = clampPosition(s, b.x, b.y);
    if (next.x !== b.x || next.y !== b.y) {
      s.x = next.x;
      s.y = next.y;
      s.vx = 0;
      s.vy = 0;
      s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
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
    s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
  });

  ipcMain.on('pet:state', (event, patch) => {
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
          click: () => sendCommand(s.id, { type: 'anim', name }),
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
          s.win.setBounds({ x: Math.round(s.x), y: Math.round(s.y), width: s.width, height: s.height });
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
    evaluateMental('host', text, 'chat');
    rememberMood(text);
    const reply = await llmChat([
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
    const text = await llmChat([
      {
        role: 'system',
        content:
          petCfg.persona + '\n' + personaLine() +
          '\n现在说一句碎碎念：20字以内，自然随意，不要解释自己，不要提你是AI，只输出这句话本身。',
      },
      { role: 'user', content: '说一句吧' },
    ]);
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
  setInterval(physicsTick, 16);
  setInterval(scheduleTick, 5000); // 班排表每5秒检查一次槽位
  setInterval(memoryTick, 600000); // 记忆维护：梦境到期、日结、遗忘层推进
  const mindSec = Math.max(15, Number((config.mind && config.mind.intervalSec) || 60));
  setInterval(thinkTick, mindSec * 1000); // 思维层决策周期
  setTimeout(thinkTick, 15000);           // 启动后先跑一轮，UI 立刻有读数
});

app.on('window-all-closed', (event) => event.preventDefault());
