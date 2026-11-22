'use strict';

/**
 * 心理活动系统 v1 单测：node brain/test-mental.js
 * 覆盖：① self 不回流（valence 不变）② 归属判定表逐条 ③ arousal 输出端约束可执行
 */
const assert = require('node:assert');
const M = require('./mental');

let pass = 0; const fails = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fails.push(name + ' → ' + e.message); console.log('  ✗ ' + name + ' → ' + e.message); }
}
const T0 = Date.parse('2026-11-22T12:00:00+08:00');

console.log('心理活动系统 v1 单测\n');

console.log('① self 不回流（选 A：self 系数 0，只留表达标记，不塑造心情）');
ok('kindFactor self = 0：她自己说的话不进 valence 累加', () => {
  const ap = M.appraise({ role: 'pet', text: '我好讨厌你啊，气死了' });
  assert.strictEqual(ap.kind, 'self');
  assert.strictEqual(ap.valence, 0, 'self 产生的 valence 必须为 0');
});
ok('她说完气话后，下一轮 valence 不变（含衰减前同一时刻）', () => {
  const prev = M.step({ role: 'host', text: '小鱼真乖，好可爱', now: T0 }).state;
  const before = prev.valence;
  const next = M.step({ role: 'pet', text: '哼，我好生气，气死了', prev, now: T0 + 1000 }).state;
  assert.strictEqual(next.valence, prev.valence, 'self 不得改变 valence');
  assert.ok(before > 0, '前置状态应为正性');
});
ok('markExpressed 只标记表达，不改 valence / arousal', () => {
  const st = M.step({ role: 'host', text: '小鱼你笨死了，滚开', now: T0 }).state;
  const v = st.valence, a = st.arousal;
  M.markExpressed(st, '我好难过，讨厌你了');
  assert.strictEqual(st.valence, v);
  assert.strictEqual(st.arousal, a);
  assert.strictEqual(st.expressed, true);
});

console.log('\n② 归属判定表逐条单测（ATTRIBUTION_RULES 显式规则）');
const cases = [
  { text: '小鱼你笨死了，滚开', role: 'host', kind: 'directed', rule: 'R3', why: '第二人称+责备' },
  { text: '小鱼真乖，好可爱',   role: 'host', kind: 'directed', rule: 'R4', why: '第二人称+夸奖' },
  { text: '你讨厌什么？',       role: 'host', kind: 'topic',    rule: 'R5', why: '疑问句=话题' },
  { text: '我不讨厌你',         role: 'host', kind: 'topic',    rule: 'R1', why: '否定/澄清' },
  { text: '她说她讨厌这个',     role: 'host', kind: 'topic',    rule: 'R2', why: '引用/转述' },
  { text: '我今天特别烦，一堆活没干完', role: 'host', kind: 'empathy', rule: 'R6', why: '第一人称自述=感染' },
  { text: '今天天气不错',       role: 'host', kind: 'topic',    rule: 'R7', why: '兜底单纯提及' },
];
for (const c of cases) {
  ok(c.why + '：' + c.text, () => {
    const a = M.attribute(c.role, c.text);
    assert.strictEqual(a.kind, c.kind, '归属应为 ' + c.kind);
    assert.strictEqual(a.rule, c.rule, '应命中规则 ' + c.rule);
  });
}
ok('R0：pet 角色的话归属 self', () => {
  const a = M.attribute('pet', '我好开心');
  assert.strictEqual(a.kind, 'self');
  assert.strictEqual(a.rule, 'R0');
});
ok('规则表封闭且与实现条数一致', () => {
  assert.strictEqual(M.ATTRIBUTION_RULES.length, 8);
  const ids = M.ATTRIBUTION_RULES.map((r) => r.id);
  assert.deepStrictEqual(ids, ['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7']);
});

console.log('\n③ arousal 输出端约束可执行（关掉标签输出端后仍有真实消费者）');
ok('输出端清单：v0 已实现 ≥2，且列出 v1 待办', () => {
  const live = M.AROUSAL_OUTPUTS.filter((o) => o.status.startsWith('v0'));
  const todo = M.AROUSAL_OUTPUTS.filter((o) => o.status.startsWith('v1'));
  assert.ok(live.length >= 2, 'v0 真实输出端必须 ≥2，否则 arousal 该删');
  assert.ok(todo.length >= 1, '待办输出端要写明，避免误以为已实现');
});
ok('输出端2 语气：同一标签下高唤醒与低唤醒注入语不同', () => {
  const base = { label: '烦', valence: -0.3, intensity: 0.3 };
  const hot = M.hint({ ...base, arousal: 0.8 });
  const cold = M.hint({ ...base, arousal: 0.2 });
  assert.notStrictEqual(hot, cold, 'hint 必须随 arousal 变化，是第二个真实消费者');
  assert.ok(hot.includes('情绪挺冲'), '高唤醒应注入冲的语气');
  assert.ok(cold.includes('有点淡'), '低唤醒应注入淡的语气');
});
ok('移除标签输出端后，hint 仍独立消费 arousal（约束可执行）', () => {
  // 模拟"关掉标签选择"：labelOf 固定返回平静，但 hint 仍应随 arousal 变化
  const l1 = M.labelOf(-0.4, 0.8, null, 'directed'); // 高唤醒 → 生气
  const l2 = M.labelOf(-0.4, 0.3, null, 'directed'); // 低唤醒 → 非生气
  assert.strictEqual(l1, '生气', 'arousal 确实是标签输出端的输入');
  assert.notStrictEqual(l1, l2, '去掉这一端 label 会失去区分');
  // 第二个消费者独立存在
  assert.notStrictEqual(
    M.hint({ label: '平静', valence: -0.3, arousal: 0.8 }),
    M.hint({ label: '平静', valence: -0.3, arousal: 0.2 }),
    '即使不用 label，hint 仍消费 arousal → 不该删字段',
  );
});
ok('反讽局限：词表仍按字面判（记已知局限，v1 confidence 门控）', () => {
  const a = M.appraise({ role: 'host', text: '你可真行啊' });
  // 不为难 v0：只验证字段存在、状态合法，不要求反讽判对
  assert.ok(['topic', 'directed', 'empathy'].includes(a.kind));
  assert.ok(a.confidence > 0 && a.confidence <= 1, 'confidence 字段应在 (0,1]');
});

console.log('\n────────────────────────');
console.log(fails.length ? '有失败 ' + fails.length + ' / 通过 ' + pass : '全部通过：' + pass + ' 项');
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
