'use strict';
/** 单一路径解析 · P8 / 第 9 条裁定
 *  dataDir 与 configDir 只此一处；三个 tools 只 import 它，禁止各自列候选。
 *  契约：跨平台（LOCALAPPDATA / macOS / XDG / homedir）。 */
const fs = require('fs'), path = require('path'), os = require('os');

function configBase() {
  if (process.env.PET_CONCEPT_CONFIG_DIR) return process.env.PET_CONCEPT_CONFIG_DIR;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  if (process.env.XDG_CONFIG_HOME) return process.env.XDG_CONFIG_HOME;
  return path.join(os.homedir(), '.config');
}
function resolveConfigDir() { return path.join(configBase(), 'StandalonePet'); }
function resolveDataDir(explicit) {
  const c = [];
  if (explicit) c.push(explicit);
  if (process.env.PET_CONCEPT_DATA_DIR) c.push(process.env.PET_CONCEPT_DATA_DIR);
  c.push(path.join(os.homedir(), 'Desktop', '桌宠记忆'));
  c.push(path.join(process.cwd(), '桌宠记忆'));
  for (const p of c) {
    try { if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p; } catch (_) {}
  }
  // I-1：全候选都不存在时返回 null，由调用方降级；绝不返回不存在的路径。
  return null;
}
/** 宿主 config 只读；零凭据入包。三个 tools 共用本函数。 */
function readCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(resolveConfigDir(), 'config.json'), 'utf8')); }
  catch (_) { return {}; }
}
module.exports = { configBase, resolveConfigDir, resolveDataDir, readCfg };
