'use strict';
/** θ_val 校准单测：node brain/test-calibrate.js */
const assert = require('node:assert');
const C = require('./calibrate');
let pass = 0; const fails = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fails.push(name + ' → ' + e.message); console.log('  ✗ ' + name + ' → ' + e.message); }
}
console.log('θ_val 校准单测\n');

ok('分位数线性插值正确', () => {
  assert.strictEqual(C.quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.strictEqual(C.quantile([0, 1], 0.25), 0.25);
  assert.strictEqual(C.quantile([], 0.5), 0);
});
ok('死区内样本被排除（|v|<0.12 不算情绪事件）', () => {
  const s = [{ valence: 0.05, kind:'directed' }, { valence: -0.08, kind:'directed' }, { valence: 0.3, kind:'directed' }, { valence: 0.5, kind:'directed' }];
  const r = C.analyze(s);
  assert.strictEqual(r.total, 4);
  assert.strictEqual(r.effective, 2);
});
ok('topic/self 的惯性残留被排除（即使 |v| 在有效区）', () => {
  const s = [
    { valence: 0.5, kind: 'topic' }, { valence: -0.6, kind: 'self' },
    { valence: 0.4, kind: 'directed' },
  ];
  const r = C.analyze(s);
  assert.strictEqual(r.effective, 1, '只有 directed 计入');
});
ok('topic 类若已记成 0 也不计入', () => {
  const s = [{ valence: 0, kind: 'topic' }, { valence: 0.2, kind: 'directed' }];
  assert.strictEqual(C.analyze(s).effective, 1);
});
ok('样本不足(有效<30)时不给推荐', () => {
  const s = Array.from({ length: 20 }, (_, i) => ({ valence: 0.1 + i * 0.02, kind: 'directed' }));
  const r = C.analyze(s);
  assert.strictEqual(r.enough, false);
  assert.strictEqual(r.recommended, null);
  assert.ok(r.reason.includes('继续积累'));
});
ok('样本充足时按 P75 推荐，且落在 [0.2,0.8]', () => {
  const s = Array.from({ length: 100 }, (_, i) => ({ valence: 0.12 + (i % 50) * 0.01, kind: 'directed' }));
  const r = C.analyze(s);
  assert.strictEqual(r.enough, true);
  assert.ok(r.recommended >= C.THETA_MIN && r.recommended <= C.THETA_MAX);
  assert.ok(r.recommended > 0);
});
ok('推荐值被夹到上限：极端高情绪不会给出 >0.8', () => {
  const s = Array.from({ length: 60 }, () => ({ valence: -0.95, kind: 'directed' }));
  const r = C.analyze(s);
  assert.strictEqual(r.recommended, C.THETA_MAX);
});
ok('推荐值被夹到下限：极端低但有效不会给出 <0.2', () => {
  const s = Array.from({ length: 60 }, () => ({ valence: 0.13, kind: 'directed' }));
  const r = C.analyze(s);
  assert.strictEqual(r.recommended, C.THETA_MIN);
});
ok('中位数/P90 单调不减', () => {
  const s = Array.from({ length: 80 }, (_, i) => ({ valence: 0.12 + i * 0.01, kind: 'directed' }));
  const q = C.analyze(s).quantiles;
  assert.ok(q.p10 <= q.p25 && q.p25 <= q.p50 && q.p50 <= q.p75 && q.p75 <= q.p90);
});
ok('空样本不崩，返回全 0 且不可应用', () => {
  const r = C.analyze([]);
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.enough, false);
  assert.strictEqual(r.quantiles.p50, 0);
});

// ==== 样本枯竭兜底（opt-in，默认关闭行为不变）====
ok('默认关闭软启动：样本不足仍拒绝（旧行为不变）', () => {
  const s = Array.from({ length: 20 }, (_, i) => ({
    valence: 0.3 + i * 0.01, kind: 'directed', at: Date.now() - i * 86400000,
  }));
  const r = C.analyze(s);
  assert.strictEqual(r.enough, false);
  assert.strictEqual(r.recommended, null);
  assert.strictEqual(r.mode, 'insufficient');
  assert.strictEqual(r.bootstrap, undefined, '未开启时无 bootstrap 字段');
});
ok('软启动：有效样本≥8 且跨度≥14天 → 给收缩推荐', () => {
  const now = Date.now();
  const s = Array.from({ length: 10 }, (_, i) => ({
    valence: 0.6, kind: 'directed', at: now - i * 2 * 86400000, // 10 条，跨 18 天
  }));
  const r = C.analyze(s, { allowBootstrap: true, current: 0.4 });
  assert.strictEqual(r.mode, 'bootstrap');
  assert.strictEqual(r.enough, true, 'V1.0：bootstrap 收缩推荐可 apply');
  assert.strictEqual(r.bootstrap.qualified, true);
  assert.ok(r.bootstrap.spanDays >= 14);
  assert.ok(r.recommended > 0.4 && r.recommended <= C.THETA_MAX, '从 0.4 向 P75 收缩后应 >0.4');
  assert.ok(r.recommended < 0.6, '收缩后不应直接等于 P75');
});
ok('软启动拒绝：跨度不足 14 天', () => {
  const now = Date.now();
  const s = Array.from({ length: 20 }, (_, i) => ({
    valence: 0.6, kind: 'directed', at: now - i * 3600000, // 20 条但只跨 20 小时
  }));
  const r = C.analyze(s, { allowBootstrap: true, current: 0.4 });
  assert.strictEqual(r.recommended, null);
  assert.strictEqual(r.mode, 'insufficient');
  assert.strictEqual(r.bootstrap.qualified, false);
  assert.ok(r.reason.includes('跨度'));
});
ok('软启动拒绝：有效样本 <8（即使跨度够）', () => {
  const now = Date.now();
  const s = Array.from({ length: 5 }, (_, i) => ({
    valence: 0.6, kind: 'directed', at: now - i * 3 * 86400000,
  }));
  const r = C.analyze(s, { allowBootstrap: true, current: 0.4 });
  assert.strictEqual(r.recommended, null);
  assert.ok(r.reason.includes('软启动需 ≥8'));
});

console.log('\n────────────────────────');
console.log(fails.length ? '有失败 ' + fails.length + ' / 通过 ' + pass : '全部通过：' + pass + ' 项');
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
