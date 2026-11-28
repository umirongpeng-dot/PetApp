'use strict';
/**
 * v0.8.1 · 统一 DATA_DIR 解析（与 main.js:43-58 同源）
 * ------------------------------------------------------------
 * 修 v0.8.0 真 bug：tools/migrate-data.js 与 tools/verify-update.js 用
 * process.cwd() 拼「桌宠记忆/…」，宿主在 resources\app\ 下跑 --apply 时
 * locate() 返回 null，却仍打印 APPLIED —— 静默空操作比报错危险得多。
 *
 * 优先级：
 *   1. opts.dataDir / PET_DATA_DIR（宿主显式指定，即使目录尚未建也直接采用）
 *   2. config.json 的 dataDir（LOCALAPPDATA\StandalonePet\config.json，与 main.js 同源）
 *   3. 候选目录探测：必须含 persona.json 或 记忆库/state.json
 *   4. 全部失败 → 抛 E_DATA_DIR（带候选清单），绝不静默
 *
 * 纯函数、无副作用；relations / animHistory / 两个 tools 脚本共用这一份，
 * 避免宿主改记忆地址后出现两套路径逻辑。
 */
const fs = require('fs'), path = require('path'), os = require('os');

function configCandidates(appDir) {
  const out = [];
  const local = process.env.LOCALAPPDATA || process.env.APPDATA;
  if (local) out.push(path.join(local, 'StandalonePet', 'config.json'));
  if (process.env.USERPROFILE) out.push(path.join(process.env.USERPROFILE, 'AppData', 'Local', 'StandalonePet', 'config.json'));
  out.push(path.join(appDir, 'config.json'));
  out.push(path.join(appDir, '..', '..', 'config.json'));
  return out;
}

function readConfigured(appDir) {
  for (const p of configCandidates(appDir)) {
    try {
      const c = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (c && typeof c.dataDir === 'string' && c.dataDir.trim()) {
        return { dir: path.resolve(c.dataDir.trim()), explicit: true, from: p };
      }
    } catch (_) { /* 配置不存在/不可读 → 继续下一候选 */ }
  }
  return null;
}

function candidates(appDir, opts) {
  const out = [];
  if (opts && opts.dataDir) out.push({ dir: path.resolve(String(opts.dataDir)), explicit: true, from: 'opts' });
  if (process.env.PET_DATA_DIR) out.push({ dir: path.resolve(process.env.PET_DATA_DIR), explicit: true, from: 'env' });
  const cfg = readConfigured(appDir);
  if (cfg) out.push(cfg);
  const home = os.homedir();
  for (const d of [path.join(home, 'Desktop'), path.join(home, '桌面'), path.join(home, 'OneDrive', 'Desktop')]) {
    out.push({ dir: path.join(d, '桌宠记忆'), from: 'desktop' });
  }
  out.push({ dir: path.join(appDir, '..', '..', '桌宠记忆'), from: 'install-parent' });
  out.push({ dir: path.join(appDir, '..', '桌宠记忆'), from: 'app-parent' });
  return out;
}

function looksLikeDataDir(dir) {
  try {
    return fs.existsSync(path.join(dir, 'persona.json')) || fs.existsSync(path.join(dir, '记忆库', 'state.json'));
  } catch (_) { return false; }
}

function resolveDataDir(opts) {
  const o = opts || {};
  /* v0.8.2 */
  // noConfig：跳过一切宿主显式来源与候选探测，专供「找不到必须报错」的
  // 行为断言。与平台、LOCALAPPDATA/USERPROFILE、桌面实存彻底解耦。
  if (o.noConfig) {
    const e = new Error('未找到「桌宠记忆」目录（noConfig 隔离模式）');
    e.code = 'E_DATA_DIR'; e.tried = [];
    throw e;
  }
  const appDir = o.appDir || path.resolve(__dirname, '..');
  const tries = candidates(appDir, o);
  // V1.0：显式路径（opts / env / config）也必须过 looksLikeDataDir 检查，
  // 否则宿主指向空目录时会静默空转；全部失败则显式抛 E_DATA_DIR。
  for (const t of tries) {
    if (looksLikeDataDir(t.dir)) return t.dir;
  }
  const e = new Error('未找到「桌宠记忆」目录。候选：' + tries.map((t) => t.dir).join(' | ')
    + '。请在 config.json 设置 dataDir，或设置 PET_DATA_DIR。');
  e.code = 'E_DATA_DIR';
  e.tried = tries.map((t) => t.dir);
  e.explicitTried = tries.filter((t) => t.explicit).map((t) => t.dir);
  throw e;
}

module.exports = { resolveDataDir, candidates, looksLikeDataDir };
