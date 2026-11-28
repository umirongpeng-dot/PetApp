'use strict';
/**
 * v0.8.8 只读诊断：定位两个 trace 为什么不存在。
 * 纯只读：不写、不追加、不触发日结、不调模型、不改 lastRollDay、不跑验收。
 * 由 WorkBuddy 在本机跑，输出整段 JSON 贴回，由主端判定。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

let D = null;
try { D = require('../brain/dataDir').resolveDataDir(); } catch (_) {}
if (!D || !fs.existsSync(D)) {
  const c = [
    process.env.PET_DATA_DIR,
    (() => { try { return JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA || '', 'StandalonePet', 'config.json'), 'utf8')).dataDir; } catch (_) { return null; } })(),
    path.join(process.cwd(), '桌宠记忆'),
    path.join(os.homedir(), 'Desktop', '桌宠记忆'),
  ].filter(Boolean);
  D = c.find((x) => fs.existsSync(x)) || c[0];
}
const o = { dataDir: D || null, today: new Date().toISOString().slice(0, 10), localHour: new Date().getHours() };

// 1) mind.json 的日结状态（决定性）
for (const q of [path.join(D || '', 'mind.json'), path.join(process.cwd(), 'mind.json')]) {
  if (!fs.existsSync(q)) continue;
  try {
    const m = JSON.parse(fs.readFileSync(q, 'utf8'));
    o.mind = {
      file: q,
      lastRollDay: m.lastRollDay || null,
      hasGrowth84: !!m.growth84,
      growth84At: (m.growth84 && m.growth84.at) || null,
      dayRoll86: (m.growth84 && m.growth84.dayRoll86) || null,
      psychTrace84InMemory: !!m.psychTrace84,
      mentalHistoryRows: (m.mentalHistory || m.history || []).length,
      keys: Object.keys(m).filter((k) => /roll|day|psych|shape|growth/i.test(k)),
    };
  } catch (e) { o.mind = { file: q, err: String((e && e.message) || e) }; }
  break;
}

// 2) DATA_DIR 下所有 jsonl（看是不是写到了别的文件名）
try {
  o.jsonl = fs.readdirSync(D).filter((f) => /\.jsonl$/i.test(f)).map((f) => ({
    f, rows: fs.readFileSync(path.join(D, f), 'utf8').trim().split(/\r?\n/).filter(Boolean).length,
  }));
} catch (_) { o.jsonl = []; }

// 3) ensure88 的只读检查（不执行 ensure）
try {
  const E = require('../brain/dayRollEnsure88');
  o.ensure88 = E.inspect(D, Date.now());
} catch (e) { o.ensure88 = { err: String((e && e.message) || e) }; }

// 4) 模块 / 挂点静态存在性（不执行）
o.modules = {};
for (const f of ['dayRoll86.js', 'appraiseShape87.js', 'expressionPolicy87.js', 'dayRollEnsure88.js', 'eval88.js'])
  o.modules[f] = fs.existsSync(path.join(process.cwd(), 'brain', f));
try {
  const s = fs.readFileSync(path.join(process.cwd(), 'main.js'), 'utf8');
  o.hooks = {
    dayRoll86: /dayRoll86\.run\(/.test(s),
    shape87InDayRoll: /appraiseShape87/.test(s),
    dirPassed: /dir:\s*DATA_DIR/.test(s),
    ensure88Hooked: /dayRollEnsure88/.test(s),
    hostInterventionHooked: /hostIntervention88/.test(s),
    versionRouteIntact: /url\.pathname === '\/version'/.test(s),
  };
} catch (e) { o.hooks = { err: String((e && e.message) || e) }; }

console.log(JSON.stringify(o, null, 2));
