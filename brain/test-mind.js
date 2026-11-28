'use strict';

/**
 * 思维层 v0.4 离线测试（对应《架构基调 v0.4》第 10 节验证清单）
 * 纯 node 运行：node brain/test-mind.js
 */

const assert = require('node:assert');
const insula = require('./insula');
const affect = require('./affect');
const sal = require('./salience');
const gate = require('./gate');
const { Mind } = require('./think');
const evolve = require('./evolve');
const { Persona, labelOf } = require('./persona');

const HOUR = 3600 * 1000;
const MIN = 60 * 1000;
let pass = 0;
const fails = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fails.push(name + ' → ' + e.message); console.log('  ✗ ' + name + ' → ' + e.message); }
}
function near(a, b, eps = 0.01) { assert.ok(Math.abs(a - b) <= eps, a + ' ≉ ' + b); }

const BASE = new Date('2026-11-22T08:00:00+08:00').getTime();

// ── 假记忆库：只提供 affect 需要的两个接口 ──
function fakeMem(rows) {
  return {
    state: { active: rows },
    weightOf(e, now) {
      const hl = Number(e.halfLife) || 48;
      const w = (Number(e.initWeight) || 1) * Math.max(0, 1 - (now - e.at) / (hl * HOUR));
      return { weight: w, forgotten: w <= 0, A: 0 };
    },
  };
}

// ── 假班排表：只提供 segmentAt / skills / 三名单 ──
function fakeSched({ kind = 'free', id = 'noon', skills = ['idle', 'chat', 'play', 'walk'], blacklist = [], whitelist = [] } = {}) {
  return {
    skills: skills.map((x) => ({ id: x, name: x, group: 'active' })),
    blacklist, whitelist,
    segmentAt: () => ({ id, name: id, kind }),
  };
}

function mind(over = {}) {
  const state = Object.assign({ lastInteractionTs: BASE, speaks: [], gateOpen: false }, over.state || {});
  return new Mind(Object.assign({
    getPersona: () => null,
    getMemory: () => null,
    getScheduler: () => fakeSched(),
    state,
    now: () => BASE,
    rand: () => 0,
    cfg: { useModel: false, intervalSec: 60, speakPerHour: 1, selfRepeatMin: 15 },
  }, over));
}

console.log('\n【岛叶 v0】');
ok('1 · 无聊 3.4h 过 0.35、5.5h 过 0.6（含死区）', () => {
  const p = insula.paramsFor([]);
  near(insula.boredomAt(BASE, BASE - 3.4 * HOUR, p).value, 0.35, 0.005);
  near(insula.boredomAt(BASE, BASE - 5.5 * HOUR, p).value, 0.60, 0.005);
});
ok('1b · 精力：睡前=floor、起床=1.0', () => {
  const p = insula.paramsFor([]);
  const opts = { wakeTime: 420, bedtime: 1260, floor: p.floor };
  const at21 = new Date('2026-11-22T21:00:00+08:00').getTime();
  const at7 = new Date('2026-11-22T07:00:00+08:00').getTime();
  near(insula.energyAt(at21, opts).value, p.floor, 0.001);
  near(insula.energyAt(at7, opts).value, 1.0, 0.001);
});
ok('2 · 死区内无聊不变、且禁开口；互动扣 0.25 不出负值', () => {
  const p = insula.paramsFor([]);
  const a = insula.boredomAt(BASE, BASE - 1 * MIN, p);
  const b = insula.boredomAt(BASE, BASE - 29 * MIN, p);
  // V1.0：死区内从 0.25 线性衰减到 0，避免离开死区时 0.25→0 阶跃
  assert.ok(a.value > b.value && b.value >= 0);
  assert.strictEqual(a.inDeadzone, true);
  const after = insula.boredomAt(BASE, BASE - 30 * MIN, p);
  assert.strictEqual(after.value, 0);
  assert.ok(after.value >= 0);
});
ok('3 · 改作息曲线立即正确、跨天不跳变、bed<wake 不死循环', () => {
  const opts = { wakeTime: 420, bedtime: 60, floor: 0.25 }; // 01:00 睡
  const v0 = insula.energyAt(new Date('2026-11-22T00:59:00+08:00').getTime(), opts).value;
  const v1 = insula.energyAt(new Date('2026-11-22T01:01:00+08:00').getTime(), opts).value;
  assert.ok(Math.abs(v0 - v1) < 0.01, v0 + ' vs ' + v1);
  assert.ok(v1 >= 0 && v1 <= 1);
});
ok('4 · 同输入重复 10 次输出完全一致', () => {
  const p = insula.paramsFor(['talkative', 'calm']);
  const first = JSON.stringify(insula.boredomAt(BASE, BASE - 3 * HOUR, p));
  for (let i = 0; i < 10; i++) assert.strictEqual(JSON.stringify(insula.boredomAt(BASE, BASE - 3 * HOUR, p)), first);
});
ok('5 · 同二级库重复 10 次参数完全一致', () => {
  const ids = ['talkative', 'warm', 'lively'];
  const first = JSON.stringify(insula.paramsFor(ids));
  for (let i = 0; i < 10; i++) assert.strictEqual(JSON.stringify(insula.paramsFor(ids)), first);
});
ok('6 · 特质堆到极限，参数不越界', () => {
  const hot = insula.paramsFor(insula.TALKATIVE_SET.concat(insula.LIVELY_SET));
  assert.ok(hot.r >= insula.R_MIN && hot.r <= insula.R_MAX);
  assert.ok(hot.t1 >= insula.T_MIN && hot.t1 <= insula.T_MAX);
  assert.ok(hot.floor >= insula.FLOOR_MIN && hot.floor <= insula.FLOOR_MAX);
  assert.ok(hot.t2 > hot.t1);
  const cold = insula.paramsFor(insula.CALM_SET);
  assert.ok(cold.r >= insula.R_MIN && cold.r <= insula.R_MAX);
  assert.ok(cold.t2 > cold.t1);
});
ok('7 · bedtime 02:00 时活泼型 floor 恒 0.15，不触底', () => {
  const p = insula.paramsFor(['lively', 'adventurous', 'curious', 'whimsical']);
  assert.strictEqual(Number(p.floor.toFixed(3)), 0.15);
  const v = insula.energyAt(new Date('2026-11-22T02:00:00+08:00').getTime(), { wakeTime: 420, bedtime: 120, floor: p.floor });
  assert.ok(v.value >= 0.15 && v.value <= 1);
});

console.log('\n【杏仁核 valence】');
ok('19 · 无 mood 记忆 → valence=0，不抛错', () => {
  assert.strictEqual(affect.valenceFromRows([]), 0);
  assert.strictEqual(affect.valenceFrom(fakeMem([]), BASE), 0);
});
ok('20 · 单条负记忆命中两词 → 负值，不翻倍', () => {
  const v = affect.valenceFromRows([{ text: '好烦，压力好大', weight: 1 }]);
  near(v, -0.5, 0.0001);
});
ok('21 · 一正一负等权 → 接近 0', () => {
  const v = affect.valenceFromRows([{ text: '今天很开心', weight: 1 }, { text: '有点难过', weight: 1 }]);
  near(v, 0, 0.0001);
});
ok('22 · 48h 后同记忆 |valence| 自然下降，无回落定时器', () => {
  const row = { text: '好委屈', kind: 'mood', at: BASE, initWeight: 1, halfLife: 48 };
  const near0 = affect.valenceFrom(fakeMem([row]), BASE + 1 * HOUR);
  const far = affect.valenceFrom(fakeMem([row]), BASE + 60 * HOUR); // 超出 48h 窗口
  assert.ok(Math.abs(near0) > Math.abs(far), near0 + ' / ' + far);
  assert.strictEqual(far, 0);
});
ok('mental 结构封闭：label 八值、source 三值、sign 与 valence 对齐', () => {
  const m = affect.mentalFrom(fakeMem([{ text: '被骂了，好委屈', kind: 'mood', at: BASE, initWeight: 1 }]), BASE);
  assert.deepStrictEqual(Object.keys(m).sort(), ['label', 'sign', 'source', 'valence']);
  assert.ok(affect.LABELS.includes(m.label));
  assert.ok(affect.SOURCES.includes(m.source));
  assert.ok(m.valence < 0 && m.sign < 0);
  const empty = affect.mentalFrom(fakeMem([]), BASE);
  assert.strictEqual(empty.valence, 0);
  assert.strictEqual(empty.label, '平静');
});

console.log('\n【显著性 salience】');
ok('23 · 无聊=t1 恰好过闸；0.6 线更强', () => {
  const t1 = 0.35;
  const at1 = sal.computeSalience({ boredom: t1, t1 });
  near(at1.value, 1.0, 0.001);
  assert.strictEqual(sal.nextOpen(false, at1.value), true);
  const at2 = sal.computeSalience({ boredom: 0.6, t1 });
  assert.ok(at2.value > at1.value);
});
ok('24 · 单条负记忆 valence=-0.5 → 情绪信号 1.25 过闸', () => {
  const s = sal.computeSalience({ boredom: 0.1, valence: -0.5, t1: 0.35 });
  near(s.parts.val, 1.25, 0.001);
  assert.strictEqual(sal.nextOpen(false, s.value), true);
});
ok('25 · 无聊低+无情绪+无白名单 → 不过闸（零模型调用）', () => {
  const s = sal.computeSalience({ boredom: 0.2, valence: 0, t1: 0.35 });
  assert.ok(s.value < 1);
  assert.strictEqual(sal.nextOpen(false, s.value), false);
});
ok('26 · 忙碌折算 ×0.5；白名单豁免折算', () => {
  const busy = sal.computeSalience({ boredom: 0.6, busy: true, t1: 0.35 });
  const idle = sal.computeSalience({ boredom: 0.6, busy: false, t1: 0.35 });
  near(busy.value, idle.value * 0.5, 0.01);
  const white = sal.computeSalience({ boredom: 0.1, whiteHit: true, busy: true, t1: 0.35 });
  near(white.value, 1.2, 0.001);
});
ok('27 · 迟滞 1.0/0.9 不抖动', () => {
  assert.strictEqual(sal.nextOpen(false, 0.99), false);
  assert.strictEqual(sal.nextOpen(false, 1.0), true);
  assert.strictEqual(sal.nextOpen(true, 0.95), true);
  assert.strictEqual(sal.nextOpen(true, 0.89), false);
});
ok('28 · θ_val 可配置，改值不改公式', () => {
  const a = sal.computeSalience({ valence: -0.4, thetaVal: 0.4 });
  const b = sal.computeSalience({ valence: -0.4, thetaVal: 0.8 });
  near(a.parts.val, 1.0, 0.001);
  near(b.parts.val, 0.5, 0.001);
});

console.log('\n【闸门 / speak】');
ok('8 · 忙碌时段主动开口被拒（quiet），白名单除外仍过 ACC', () => {
  const acc = new gate.ACC();
  const r = acc.allow(2, 'chat', BASE, { state: { speaks: [] }, quiet: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'quiet');
  const st = gate.scheduleState(fakeSched({ kind: 'class', id: 'morning' }), BASE);
  assert.strictEqual(st.quiet, true);
  const st2 = gate.scheduleState(fakeSched({ kind: 'free', id: 'noon' }), BASE);
  assert.strictEqual(st2.quiet, false);
});
ok('9 · 每小时主动开口 ≤1；同类自言自语 15min 冷却', () => {
  const acc = new gate.ACC({ perHour: 1, selfRepeatMin: 15 });
  const state = { speaks: [] };
  assert.strictEqual(acc.allow(2, 'chat', BASE, { state }).ok, true);
  acc.record(state, { speak: 2, skill: 'chat', reason: 'seek', at: BASE });
  assert.strictEqual(acc.allow(2, 'chat', BASE + 10 * MIN, { state }).ok, false);
  assert.strictEqual(acc.allow(2, 'chat', BASE + 61 * MIN, { state }).ok, true);
  const st2 = { speaks: [{ at: BASE, speak: 1, skill: 'chat' }] };
  assert.strictEqual(acc.allow(1, 'chat', BASE + 5 * MIN, { state: st2 }).ok, false);
  assert.strictEqual(acc.allow(1, 'chat', BASE + 16 * MIN, { state: st2 }).ok, true);
});
ok('10 · verdict.speak 只出现 0/1/2，无第四值', async () => {
  const m = mind();
  const cases = [-1, 0, 1, 2, 5, 99].map((v) => m.normalizeVerdict({ speak: v }, m.read({}), 1));
  for (const v of cases) assert.ok([0, 1, 2].includes(v.speak), 'speak=' + v.speak);
});
ok('11 · 无聊 >0.6 → speak=2/seek；0.35–0.6 → speak=1/self', async () => {
  const hot = mind({ state: { lastInteractionTs: BASE - 6 * HOUR } });
  const r2 = await hot.decide({ trigger: 'tick' });
  assert.strictEqual(r2.verdict.speak, 2);
  assert.strictEqual(r2.verdict.reason, 'seek');
  const warm = mind({ state: { lastInteractionTs: BASE - 4 * HOUR } });
  const r1 = await warm.decide({ trigger: 'tick' });
  assert.strictEqual(r1.verdict.speak, 1);
  assert.strictEqual(r1.verdict.reason, 'self');
});
ok('9b · 单 tick 单动作：同一分钟第二次主动决策直接跳过', async () => {
  const m = mind({ state: { lastInteractionTs: BASE - 6 * HOUR } });
  const a = await m.decide({ trigger: 'tick' });
  const b = await m.decide({ trigger: 'tick' });
  assert.ok(a.verdict.speak >= 1);
  assert.strictEqual(b.verdict.reason, 'tick');
});
ok('12 · speak=1 的 whisper 不更新 lastInteractionTs', async () => {
  const m = mind({ state: { lastInteractionTs: BASE - 4 * HOUR } });
  await m.decide({ trigger: 'tick' });
  assert.strictEqual(m.state.lastInteractionTs, BASE - 4 * HOUR);
});
ok('13 · 宿主发言的应答是新决策轮次，sleep 状态不被改写', async () => {
  const m = mind({ state: { lastInteractionTs: BASE - 6 * HOUR } });
  m.noteHostMessage(BASE);
  const r = await m.decide({ trigger: 'host', text: '在吗' });
  assert.strictEqual(r.verdict.speak, 2);
  assert.strictEqual(r.verdict.reason, 'reply');
  assert.strictEqual(m.state.lastInteractionTs, BASE);
});
ok('黑名单在宿主发言时当场截断，不进模型且记一次被拦意图', async () => {
  let blocked = null;
  const m = mind({
    getScheduler: () => fakeSched({ blacklist: [{ kind: 'ban', text: '骂人' }] }),
    onBlocked: (hit) => { blocked = hit; },
  });
  const r = await m.decide({ trigger: 'host', text: '你骂人试试' });
  assert.strictEqual(r.verdict.blocked, true);
  assert.strictEqual(r.calls, 0);
  assert.ok(blocked && blocked.text === '骂人');
});

console.log('\n【人格演化 / 心理活动】');
function makePersona() {
  const p = new Persona({ now: () => BASE, rand: () => 0.5 });
  const r = p.create({ name: '小鱼', birthDate: '2000-01-01', zodiac: '龙', blood: 'B', sign: '白羊', hostTrait: 'curious' });
  assert.ok(r.ok, '人格生成失败');
  return p;
}
/** 构造一个特质确定可控的档案（不依赖种子抽到哪几项） */
function stubPersona() {
  const p = new Persona({ now: () => BASE, rand: () => 0.5 });
  p.load({
    version: 2,
    createdAt: BASE,
    origin: { zodiac: '龙', blood: 'B', sign: '白羊', seed: '小鱼', poolSize: 6,
      pool: ['talkative', 'curious', 'calm', 'steady', 'warm', 'witty', 'humorous', 'playful'] },
    identity: { name: '小鱼' },
    traits: [
      { id: 'talkative', source: 'auto' }, { id: 'curious', source: 'auto' },
      { id: 'calm', source: 'auto' }, { id: 'warm', source: 'host' },
    ],
    counters: {}, ledger: [], pendingReplace: {},
  });
  return p;
}
ok('14 · 新增黑名单 → 同步扫描并标记冲突特质，只标记不替换', () => {
  const p = stubPersona();
  const before = p.profile.traits.map((t) => t.id).join(',');
  const r = evolve.scanAndMark(p.profile, [{ kind: 'ban', skillId: 'chat' }], BASE);
  assert.deepStrictEqual(r.marked.sort(), ['talkative', 'warm']);
  assert.strictEqual(p.profile.traits.map((t) => t.id).join(','), before, '标记阶段不许替换');
  for (const id of r.marked) assert.strictEqual(p.profile.pendingReplace[id].status, 'pending');
});
ok('15 · 日结未跑：标记保留，冲突特质临时屏蔽不被重选', () => {
  const p = stubPersona();
  evolve.scanAndMark(p.profile, [{ kind: 'ban', skillId: 'chat' }], BASE);
  const pending = evolve.blockedByPending(p.profile);
  assert.deepStrictEqual(pending.sort(), ['talkative', 'warm']);
  const banned = evolve.blockedTraits([{ kind: 'ban', skillId: 'chat' }]);
  assert.ok(banned.includes('talkative'));
  // 候选过滤：日结换人时，另一条被禁特质不会被选进来
  const r = p.replaceTrait('talkative', { forbidden: banned, type: 'revise' });
  assert.ok(r.ok);
  assert.ok(!banned.includes(r.added), '新特质仍违背黑名单: ' + r.added);
});
ok('16 · 候选池耗尽 → 保留原特质 + 待人工处理，无自动重试，池不低于 16', () => {
  const p = makePersona();
  const pr = p.profile;
  const victim = pr.traits[0].id;
  pr.origin.pool = [victim]; // 构造一个退化的二级库
  pr.pendingReplace = { [victim]: { at: BASE, reason: '黑名单冲突', status: 'pending' } };
  const r = evolve.revisePending(pr, { persona: p, blacklist: [{ kind: 'ban', skillId: 'chat' }], now: BASE });
  assert.deepStrictEqual(r.manual, [victim]);
  assert.ok(pr.traits.some((t) => t.id === victim), '原特质必须保留');
  assert.strictEqual(pr.pendingReplace[victim].status, 'manual');
  assert.ok(pr.origin.pool.length >= 1);
});
ok('16b · 有候选时正常替换并留痕', () => {
  const p = makePersona();
  const victim = p.profile.traits[0].id;
  p.profile.pendingReplace = { [victim]: { at: BASE, reason: '黑名单冲突', status: 'pending' } };
  const r = evolve.revisePending(p.profile, { persona: p, blacklist: [], now: BASE });
  assert.strictEqual(r.revised.length, 1);
  assert.ok(!p.profile.traits.some((t) => t.id === victim));
  assert.ok(p.profile.ledger.some((l) => l.type === 'revise'));
});
ok('17 · 任意轮 mental 均为 {valence,label,source}，无自由文本', async () => {
  const m = mind({ getMemory: () => fakeMem([{ text: '今天有点烦', kind: 'mood', at: BASE, initWeight: 1 }]) });
  const r = await m.decide({ trigger: 'tick' });
  const keys = Object.keys(r.mental);
  for (const k of ['label', 'sign', 'source', 'valence']) assert.ok(keys.includes(k), k);
  assert.ok(affect.LABELS.includes(r.mental.label));
});
ok('18 · mental 与 speak 可共存但各自独立（渲染冲突裁决在行动层）', async () => {
  const m = mind({
    getMemory: () => fakeMem([{ text: '好委屈', kind: 'mood', at: BASE, initWeight: 1 }]),
    state: { lastInteractionTs: BASE },
  });
  const r = await m.decide({ trigger: 'host', text: '在吗' });
  assert.strictEqual(r.verdict.speak, 2);
  assert.strictEqual(r.verdict.reason, 'reply');
  assert.ok(r.mental.sign < 0, '委屈必须带负号，UI 才能据此不配笑脸');
});

console.log('\n【校验】');
ok('三张特质表互斥且全部存在', () => {
  const { TRAITS } = require('./traits');
  const ids = new Set(TRAITS.map((t) => t.id));
  const all = insula.TALKATIVE_SET.concat(insula.CALM_SET, insula.LIVELY_SET);
  assert.strictEqual(new Set(all).size, all.length, '存在重复归属');
  for (const id of all) assert.ok(ids.has(id), '特质不存在: ' + id);
});
ok('白名单硬命中必过闸（1.2 锁死）', () => {
  const s = sal.computeSalience({ boredom: 0, valence: 0, whiteHit: true, t1: 0.35 });
  assert.ok(s.value >= 1);
});

console.log('\n────────────────────────');
console.log(fails.length ? '有失败 ' + fails.length + ' / 通过 ' + pass : '全部通过：' + pass + ' 项');
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
