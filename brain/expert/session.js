'use strict';
/*
 * 会话状态层（契约 v0.3.1 §3.4 / §5.7 / §12.9）
 * - 按 petId 分桶；进程内，重启清零；不写 i2、不写盘。
 * - 框架独占写 name / lastTopic / turns / lastSource。
 * - 规则只读 ctx.session；确需写入走 ctx.set(field, value)，field 仅限白名单。
 * - 每轮结束：有胜者 → lastTopic = 胜者.TOPIC；无胜者 → null（N-6）。
 *
 * v1.4 新增 sweep()：reload 后清掉指向已卸载包的 lastTopic / lastSource（C-1）。
 */
const buckets = new Map();
const WRITABLE_BY_RULE = new Set(['name']);

function get(petId) {
  const k = String(petId || 'default');
  if (!buckets.has(k)) {
    buckets.set(k, { name: '', lastTopic: null, turns: 0, lastSource: '' });
  }
  return buckets.get(k);
}

function peek(petId) { return Object.freeze(Object.assign({}, get(petId))); }
function snapshot(petId) { return peek(petId); }
function isWritable(field) { return WRITABLE_BY_RULE.has(field); }

function commit(petId, patch) {
  const s = get(petId);
  if (Object.prototype.hasOwnProperty.call(patch, 'name')) s.name = patch.name;
  if (Object.prototype.hasOwnProperty.call(patch, 'lastTopic')) s.lastTopic = patch.lastTopic;
  if (Object.prototype.hasOwnProperty.call(patch, 'turns')) s.turns = patch.turns;
  if (Object.prototype.hasOwnProperty.call(patch, 'lastSource')) s.lastSource = patch.lastSource;
  return Object.freeze(Object.assign({}, s));
}

/* C-1：topics/sources 是新集合的合法取值；悬空的清空，返回清理计数 */
function sweep(topics, sources) {
  let fixed = 0;
  for (const [k, s] of buckets) {
    if (s.lastTopic != null && !topics.has(s.lastTopic)) { s.lastTopic = null; fixed++; }
    if (s.lastSource && !sources.has(s.lastSource)) { s.lastSource = ''; fixed++; }
    if (fixed) buckets.set(k, s);
  }
  return fixed;
}

function clear(petId) { buckets.delete(String(petId || 'default')); }
function reset() { buckets.clear(); }

module.exports = { get, peek, snapshot, isWritable, commit, clear, reset, sweep, WRITABLE_BY_RULE };
