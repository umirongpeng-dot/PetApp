'use strict';
/**
 * 第三层「分类（标签 + 加权）」测试：
 * 标签生成 / 标签召回（词面不重合也能命中）/ 冲突覆盖 / kind 迁移 / 标签统计
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { Memory } = require('./memory');
const { tagOf, sameAbout } = require('./taxonomy');

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
};

const clock = new Date('2026-11-21T12:00:00+08:00').getTime();
let tmpDirs = [];
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tax-'));
  tmpDirs.push(dir);
  const mem = new Memory({ dir, now: () => clock });
  return { mem, dir };
}

console.log('=== 标签生成 ===');
ok('实体 + 主题都打上', () => {
  const t = tagOf('我对花生过敏，千万别给我吃花生');
  assert.ok(t.entities.includes('花生'), JSON.stringify(t.entities));
  assert.ok(t.topics.includes('过敏'), JSON.stringify(t.topics));
  assert.ok(t.topics.includes('饮食'));
  assert.strictEqual(t.labels.length, t.entities.length + t.topics.length);
});
ok('纯经历不打无关标签', () => {
  const t = tagOf('在下午课程的课上，我散步');
  assert.ok(!t.entities.includes('猫'));
});
ok('空文本不炸', () => {
  const t = tagOf('');
  assert.deepStrictEqual(t.entities, []);
  assert.deepStrictEqual(t.topics, []);
});
ok('同义写法归一', () => {
  const a = tagOf('喝拿铁睡不着');
  assert.ok(a.entities.includes('咖啡'), JSON.stringify(a.entities));
});
ok('sameAbout：同实体同主题 = 同一件事', () => {
  const a = tagOf('我喝咖啡会失眠');
  const b = tagOf('我喝咖啡不会失眠');
  assert.ok(sameAbout(a, b) >= 0.7, String(sameAbout(a, b)));
});

console.log('\n=== 标签召回 ===');
ok('词面不重合也能靠实体命中', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '我吃花生会起疹子', kind: 'fact', initWeight: 1.2, at: clock - 3600e3 });
  const r = mem.recall('花生能不能吃', { k: 3, now: clock, markUse: false });
  assert.ok(r.length >= 1, 'recall 为空');
  assert.ok(r[0].entities.includes('花生'));
});
ok('实体命中排在词面命中之前', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '听说花生挺好吃的', kind: 'fact', initWeight: 0.6, at: clock - 7200e3 });
  mem.addEvent({ text: '我吃花生会起疹子', kind: 'fact', initWeight: 0.6, at: clock - 7200e3 });
  const r = mem.recall('花生', { k: 2, now: clock, markUse: false });
  assert.ok(r[0].text.includes('疹子'), r[0].text);
});
ok('按标签定向检索', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '猫今天吐毛球了', kind: 'fact', at: clock - 3600e3 });
  mem.addEvent({ text: '今天下雨了', kind: 'fact', at: clock - 3600e3 });
  const r = mem.recall('随便问点什么', { k: 5, tags: ['猫'], now: clock, markUse: false });
  assert.strictEqual(r.length, 1);
  assert.ok(r[0].text.includes('猫'));
});
ok('无任何命中不进候选', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '猫今天吐毛球了', kind: 'fact', now: clock, at: clock - 3600e3 });
  assert.strictEqual(mem.recall('量子力学', { now: clock, markUse: false }).length, 0);
});

console.log('\n=== 冲突覆盖 ===');
ok('同一实体同一件事：新条接管，旧条降级留痕', () => {
  const { mem } = fresh();
  const a = mem.addEvent({ text: '记住，我对花生过敏', kind: 'pact', initWeight: 1.8, halfLife: 720, at: clock - 7200e3 });
  const b = mem.addEvent({ text: '记住，我不过敏了，可以吃花生', kind: 'pact', initWeight: 1.8, halfLife: 720, at: clock });
  assert.ok(!mem.state.active.some((e) => e.id === a.id), '旧条仍在活跃层');
  assert.ok(mem.state.forgetting.some((e) => e.id === a.id), '旧条未进遗忘层');
  const tr = mem.state.audit.find((x) => x.type === 'supersede');
  assert.ok(tr && tr.id === a.id && tr.reason.includes(b.id), JSON.stringify(tr));
});
ok('经历（episode）不做覆盖', () => {
  const { mem } = fresh();
  const a = mem.addEvent({ text: '在课上，我听歌', kind: 'episode', at: clock - 7200e3 });
  mem.addEvent({ text: '在课上，我听歌', kind: 'episode', at: clock });
  assert.ok(mem.state.active.some((e) => e.id === a.id));
});
ok('无实体不覆盖（不猜）', () => {
  const { mem } = fresh();
  const a = mem.addEvent({ text: '今天心情不错', kind: 'fact', at: clock - 7200e3 });
  mem.addEvent({ text: '今天心情很差', kind: 'fact', at: clock });
  assert.ok(mem.state.active.some((e) => e.id === a.id));
});

console.log('\n=== kind 迁移 v1 → v2 ===');
ok('旧 kind 映射到新类型，权重不丢', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-mig-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    version: 1, seq: 4, packedDays: [], audit: [], bias: { white: [], gray: [] },
    forgetting: [],
    active: [
      { id: 'e1', at: clock, day: '2026-11-21', kind: 'chat', source: 'host', text: '我喝咖啡睡不着', tags: [], initWeight: 0.6, halfLife: 72, uses: [], lastUse: clock, count: 1, recoverCount: 0 },
      { id: 'e2', at: clock, day: '2026-11-21', kind: 'note', source: 'host', text: '记住我对花生过敏', tags: [], initWeight: 1.8, halfLife: 720, uses: [], lastUse: clock, count: 1, recoverCount: 0 },
      { id: 'e3', at: clock, day: '2026-11-21', kind: 'action', source: 'agent', text: '在课上我听歌', tags: [], initWeight: 0.35, halfLife: 24, uses: [], lastUse: clock, count: 1, recoverCount: 0 },
    ],
  }));
  const mem = new Memory({ dir, now: () => clock });
  const kinds = mem.state.active.map((e) => e.kind);
  assert.deepStrictEqual(kinds, ['fact', 'pact', 'episode']);
  assert.strictEqual(mem.state.version, 2);
  const pact = mem.state.active.find((e) => e.id === 'e2');
  assert.strictEqual(pact.initWeight, 1.8);
  assert.ok(pact.entities.includes('花生'));
  assert.ok(pact.topics.includes('过敏'));
});

console.log('\n=== 标签统计 ===');
ok('统计按出现次数排序', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '我喝咖啡会失眠', kind: 'fact', at: clock - 3600e3 });
  mem.addEvent({ text: '咖啡太苦了', kind: 'fact', at: clock - 1800e3 });
  mem.addEvent({ text: '猫在睡觉', kind: 'fact', at: clock - 900e3 });
  const t = mem.tags();
  assert.strictEqual(t.entities[0].label, '咖啡');
  assert.strictEqual(t.entities[0].n, 2);
});
ok('按标签筛选列表', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '猫今天吐毛球了', kind: 'fact', at: clock - 3600e3 });
  mem.addEvent({ text: '今天下雨了', kind: 'fact', at: clock - 1800e3 });
  const rows = mem.list({ tag: '猫' });
  assert.strictEqual(rows.length, 1);
  assert.ok(rows[0].labels.includes('猫'));
});

console.log('\n=== 规则前置扩展：标签强命中触发被动检索 ===');
ok('实体/主题命中且高权重 → 触发召回', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '我一喝咖啡就睡不着', kind: 'pact', initWeight: 1.8, halfLife: 720, at: clock - 3600e3 });
  assert.ok(mem.shouldRecallByTag('我最近总是睡不着'));
  assert.ok(mem.contextFor('我最近总是睡不着').includes('咖啡'));
});
ok('权重不足不触发（避免低价值记忆乱插话）', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '在课上我听歌', kind: 'episode', at: clock - 1800e3 });
  assert.ok(!mem.shouldRecallByTag('我最近总是睡不着'));
});
ok('无关闲聊不触发', () => {
  const { mem } = fresh();
  mem.addEvent({ text: '我一喝咖啡就睡不着', kind: 'pact', initWeight: 1.8, halfLife: 720, at: clock - 3600e3 });
  assert.ok(!mem.shouldRecallByTag('今天天气不错'));
});

for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
console.log('\n' + (fail ? ('有失败：' + pass + ' 通过 / ' + fail + ' 失败') : ('全部通过：' + pass + ' 通过 / 0 失败')));
process.exit(fail ? 1 : 0);
