'use strict';
/**
 * v0.8.8 收口 A 档：日结落痕幂等补偿（纯离线、零模型调用）
 *
 * 背景（8.7 盘点实证）：本机时间窗跨过 04:00，但 psychTrace.jsonl /
 * shapeTrace87.jsonl 均不存在。代码上 shape87.settle 只要 o.dir 有值就必写
 * 一行，因此「文件不存在」等价于「那次 mindDayRoll 的 86/87 段没真正执行完」
 * ——常见于部署期间反复停/启、lastRollDay 已被写成今天但离线臂被跳过。
 *
 * 本模块不改 dayRoll86 / appraiseShape87 / main.js 的既有语义，只在日结末尾
 * 做一次「缺文件则补一行」的幂等检查：
 *   - 补写行带 source:'ensure88' + replayedFrom，绝不冒充自然日结
 *   - 同一天同一文件只补一次（ensure88.stamp.json 记账，append-only 思路）
 *   - 不调模型、不重采样 δ、不改 mind.json、不动 lastRollDay
 *   - 任何异常等同什么都没发生
 */
const fs = require('fs');
const path = require('path');

const STAMP = 'ensure88.stamp.json';
const TRACES = Object.freeze(['psychTrace.jsonl', 'shapeTrace87.jsonl']);

// 与 inspect() 的 BEFORE_04 同源：本地时区，不用 UTC（否则跨零点会错一天）
function dayKey(ts) {
  try {
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return 'unknown';
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  } catch (_) { return 'unknown'; }
}
function readJson(q) {
  try { return JSON.parse(fs.readFileSync(q, 'utf8')); } catch (_) { return null; }
}
function readStamps(dir) {
  const s = readJson(path.join(dir, STAMP));
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}
function writeStamps(dir, s) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, STAMP), JSON.stringify(s, null, 2) + '\n', 'utf8');
    return true;
  } catch (_) { return false; }
}

/**
 * 检查并返回需要补偿的文件清单（只读，不写任何东西）。
 * @returns {{day:string, missing:string[], present:string[], stamps:object, reason:string}}
 */
function inspect(dir, now) {
  const ts = Number(now) || Date.now();
  const day = dayKey(ts);
  const stamps = readStamps(dir);
  const missing = [], present = [];
  for (const f of TRACES) {
    const q = path.join(dir, f);
    const exists = fs.existsSync(q) && fs.statSync(q).size > 0;
    if (exists) { present.push(f); continue; }
    const key = day + '|' + f;
    if (stamps[key]) { present.push(f + '(已补偿)'); continue; }
    missing.push(f);
  }
  let reason = 'ok';
  if (!dir || !fs.existsSync(dir)) reason = 'E_DATA_DIR';
  else if (new Date(ts).getHours() < 4) reason = 'BEFORE_04';
  return { day, missing, present, stamps, reason };
}

/**
 * 幂等补偿：对 inspect().missing 的每个文件补一行 ensure 记录。
 * 返回结构化结果；失败等同什么都没发生。
 */
function ensure(dir, now, opts) {
  const o = opts || {};
  const ts = Number(now) || Date.now();
  const brainId = String(o.brainId || 'unknown');
  const snap = inspect(dir, ts);
  if (snap.reason !== 'ok') {
    return { ok: false, reason: snap.reason, day: snap.day, written: [], note: '条件不满足，零写入' };
  }
  if (!snap.missing.length) {
    return { ok: true, reason: 'NOTHING_TO_DO', day: snap.day, written: [], note: '已有落痕或已补偿' };
  }
  const written = [];
  const stamps = Object.assign({}, snap.stamps);
  for (const f of snap.missing) {
    const key = snap.day + '|' + f;
    const stamp = { at: ts, brainId };
    // 先写 stamp 再 append：崩溃时最多漏补一次，绝不重复补
    if (!writeStamps(dir, Object.assign({}, stamps, { [key]: stamp }))) continue;
    stamps[key] = stamp;
    const rec = {
      at: ts, brainId, source: 'ensure88', replayedFrom: 'dayroll-' + snap.day,
      layer: f.indexOf('shape') === 0 ? 'shape-v0.8.7-ensure' : 'dayroll-trace-v0.8.6-ensure',
      note: '日结落痕幂等补偿；非自然日结、非合成事件、不参与 θ 标定',
      callsDelta: 0,
    };
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, f), JSON.stringify(rec) + '\n', 'utf8');
      written.push(f);
    } catch (e) { /* stamp 已落：最多漏补，不回滚、不重写，避免重复 */ }
  }
  return { ok: written.length > 0, reason: written.length ? 'ENSURED' : 'WRITE_FAILED', day: snap.day, written };
}

/** 只读自测用：判断某行是否「自然日结」产出（评测框架据此排除补偿行）。 */
function isNatural(row) {
  return !!(row && row.source !== 'ensure88' && !/ensure/i.test(String(row.layer || '')));
}

module.exports = { STAMP, TRACES, dayKey, inspect, ensure, isNatural };
