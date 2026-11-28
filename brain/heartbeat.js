'use strict';
/**
 * v0.8.3 · 运行态提示（heartbeat，不是锁）
 * ------------------------------------------------------------
 * 修 8.2 回执缺口：pet-running.lock 只在 migrate 里有「消费端」，
 * main.js 全项目无创建点 → 桌宠跑着 --apply 仍 APPLIED。
 *
 * 为什么不补一行「whenReady 写锁 / before-quit 删锁」：
 *   main.js 没有任何退出钩子（只有 window-all-closed + preventDefault）。
 *   崩溃 / 任务管理器强杀 / 断电 → 锁残留 → 以后永远拒绝迁移。
 *   修一个洞造一个洞。
 *
 * 改成 heartbeat：落在 DATA_DIR（migrate 本就解析了它，不用 os.tmpdir），
 *   仅当「at 在 30s 内 且 pid 仍存活」才提示；否则视为陈旧，放行并清理。
 *   崩溃后自然过期，不需要删除逻辑。
 *
 * ★ 定位是「友好提示」，不承诺拦截；数据正确性由 migrationStamp + save()
 *   合并守卫独立兜住（8.2 回执已实证：锁没生效但 state 复查仍干净）。
 */
const fs = require('fs'), path = require('path');
const FILE = '.pet-alive';
const TTL_MS = 30 * 1000;

function fileOf(dir) { return path.join(dir, FILE); }

// v1.0：保留 PID + brainId 双校验；每次 touch 都落盘，确保「单次调用即可判活」契约。
/** 主进程每 5s 刷一次（挂 scheduleTick 同级 interval，不抢它的 early return）。 */
function touch(dir, o) {
  const x = (o && typeof o === 'object') ? o : {};
  const row = {
    pid: Number(x.pid) || process.pid,
    at: Number(x.at) || Date.now(),
    brainId: String(x.brainId || 'unknown'),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(dir), JSON.stringify(row), 'utf8');
    return row;
  } catch (_) { return null; }
}

function alivePid(pid) {
  try { process.kill(Number(pid), 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

/** 返回 { alive, reason, row }。陈旧文件自动清理，不残留。 */
function inspect(dir, o) {
  const x = (o && typeof o === 'object') ? o : {};
  const now = Number(x.now) || Date.now();
  const p = fileOf(dir);
  let row;
  try { row = JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (_) { return { alive: false, reason: '无 heartbeat', row: null }; }
  const age = now - (Number(row.at) || 0);
  if (!Number.isFinite(age) || age > TTL_MS) {
    try { fs.unlinkSync(p); } catch (_) {}
    return { alive: false, reason: 'heartbeat 已过期（' + Math.round(age / 1000) + 's）', row };
  }
  // v1.0：PID 复用防护——brainId 与当前脑不一致即视为陈旧，不因 pid 存活误放行。
  const wantBrain = String(x.brainId || '');
  if (wantBrain && String(row.brainId || 'unknown') !== wantBrain) {
    try { fs.unlinkSync(p); } catch (_) {}
    return { alive: false, reason: 'brainId 不一致（陈旧心跳）', row };
  }
  if (!alivePid(row.pid)) {
    try { fs.unlinkSync(p); } catch (_) {}
    return { alive: false, reason: 'pid ' + row.pid + ' 已不存在', row };
  }
  return { alive: true, reason: 'pid ' + row.pid + ' 存活，' + Math.round(age / 1000) + 's 内心跳', row };
}

module.exports = { FILE, TTL_MS, fileOf, touch, inspect, alivePid };
