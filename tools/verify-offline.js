'use strict';

/**
 * 离线回归套件（可带走：node tools/verify-offline.js）
 * ------------------------------------------------------------
 * 不依赖 electron / 本地 LLM / onnxruntime；所有外部依赖用假时钟与假实例注入。
 * 覆盖：
 *   原有 31 项不变量（岛叶 / 心理活动 / 闸门 / 决策中枢 / 人格 / 演化 / 记忆 / 校准 / 调度 / 降级）
 *   + 主线 A 统一心情读数
 *   + 主线 B 实例暗记与派生扩池（四本册子登记）
 *   + 主线 C 自律销账与撞车防护
 *   + 主线 D skillRequest / 离线归因降级
 *   + 主线 E 回流血缘 / 既有 journal-dream 隔离 / 离线归因投回下一轮（v0.5.1）
 *   + 主线 F 边界注入 / lineGuard / 调试口 / accDetail 修复
 *   + main.js 传参 bug 的静态回归断言
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const B = (n) => require(path.join(ROOT, 'brain', n));
const SRC = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const NOW = 1700000000000;

const tests = [];
const add = (group, name, fn) => tests.push({ group, name, fn });

// ══════════════════ 原有不变量 ══════════════════
const insula = B('insula');
const ids = ['talkative', 'humorous', 'calm', 'curious'];
add('岛叶', 'paramsFor 同库同结果', () => assert.deepStrictEqual(insula.paramsFor(ids), insula.paramsFor(ids)));
add('岛叶', 't2>=t1+0.05 且参数全钳制', () => {
  for (const a of [[], Array(30).fill('talkative'), Array(30).fill('calm'), Array(30).fill('lively')]) {
    const p = insula.paramsFor(a);
    assert.ok(p.t2 >= p.t1 + 0.05 - 1e-9 && p.r >= 0.06 && p.r <= 0.20 && p.floor >= 0.15 && p.floor <= 0.35);
  }
});
add('岛叶', 'boredom 纯函数 + 30min 死区', () => {
  const p = insula.paramsFor(ids);
  assert.deepStrictEqual(insula.boredomAt(NOW, NOW - 10 * 3600000, p), insula.boredomAt(NOW, NOW - 10 * 3600000, p));
  assert.ok(insula.boredomAt(NOW, NOW - 10 * 60000, p).inDeadzone);
});

const mental = B('mental');
add('心理活动', '疑问句「你讨厌什么」= topic 冲量 0', () => {
  const r = mental.step({ role: 'host', text: '你讨厌什么？', now: NOW, prev: null });
  assert.equal(r.appraisal.kind, 'topic'); assert.equal(r.state.valence, 0);
});
add('心理活动', 'directed 责备产生负效价', () => {
  assert.ok(mental.step({ role: 'host', text: '讨厌你！滚开', now: NOW, prev: null }).state.valence < 0);
});
add('心理活动', 'self 自我表达冲量 0', () => {
  assert.equal(mental.step({ role: 'pet', text: '我好开心', now: NOW, prev: null }).appraisal.valence, 0);
});
add('心理活动', 'valence 45min 半衰精确归半', () => {
  const s = { at: NOW, valence: 0.8, arousal: 0.9, intensity: 0.8, label: '开心' };
  assert.ok(Math.abs(mental.decay(s, NOW + 45 * 60000).valence - 0.4) < 1e-6);
  assert.ok(mental.decay(s, NOW + 450 * 60000).valence < 0.01);
});

const gate = B('gate');
add('闸门', '黑名单当场截断', () => {
  const c = gate.classify({ id: 'chat', skillId: 'chat', text: '骂人' }, { blacklist: [{ kind: 'ban', text: '骂人' }] });
  assert.equal(c.blocked, true); assert.equal(c.weight, 0);
});
add('闸门', 'duty 不阻断且权重 1.3', () => {
  const c = gate.classify({ id: 'work', skillId: 'work' }, { blacklist: [{ kind: 'duty', skillId: 'work' }] });
  assert.equal(c.blocked, false); assert.equal(c.duty, true); assert.equal(c.weight, 1.3);
});
add('闸门', 'ACC 频次 / 冷却 / 免打扰', () => {
  const acc = new gate.ACC({ perHour: 1, selfRepeatMin: 15 });
  const st = { speaks: [{ at: NOW, speak: 2, skill: 'chat' }] };
  assert.equal(acc.allow(2, 'chat', NOW + 1000, { state: st }).ok, false);
  assert.equal(acc.allow(1, 'chat', NOW + 1000, { state: st }).ok, true);
  assert.equal(acc.allow(2, 'chat', NOW + 1000, { state: st, quiet: true }).ok, false);
});

const { Mind } = B('think');
const { Schedule } = B('schedule');
function mk(segKind, segId, opts = {}) {
  const sched = new Schedule({ bedtime: 21 * 60 });
  sched.segmentAt = () => ({ kind: segKind, id: segId, name: '测试段', start: 0, end: 1440 });
  sched.segmentAtMinute = () => ({ kind: segKind, id: segId, name: '测试段', start: 0, end: 1440 });
  sched.blacklist = opts.blacklist || [];
  sched.whitelist = [];
  let calls = 0, blocked = 0;
  const signals = [];
  const fakeMem = { state: { active: [] }, recall: () => [], weightOf: () => ({ weight: 1, forgotten: false }) };
  const mind = new Mind({
    getPersona: () => null, getMemory: () => fakeMem, getScheduler: () => sched,
    state: {}, now: () => NOW, rand: () => 0,
    cfg: { useModel: true, intervalSec: 60, vecRecall: false, thetaVal: 0.4 },
    askModel: async () => { calls++; return JSON.stringify(opts.modelVerdict || { speak: 2, skill: 'chat', reason: 'seek', line: '要不要跟我玩？' }); },
    onBlocked: () => { blocked++; },
    onSignal: (k, d) => signals.push({ k, d }),
  });
  mind.state.lastInteractionTs = NOW - 10 * 3600000;
  return { mind, getCalls: () => calls, getBlocked: () => blocked, signals };
}
add('决策中枢', '就寝段 calls=0（模型前截断）', async () => {
  const x = mk('rest', 'sleep'); const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.calls, 0); assert.equal(x.getCalls(), 0); assert.equal(r.verdict.reason, 'quiet');
});
add('决策中枢', '过闸恰好 1 次模型调用', async () => {
  const x = mk('free', 'noon'); const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.calls, 1); assert.equal(x.getCalls(), 1); assert.equal(r.verdict.speak, 2);
});
add('决策中枢', '硬底线：模型 speak=0 被抬回 floor=2', async () => {
  const x = mk('free', 'noon', { modelVerdict: { speak: 0, skill: 'chat', reason: 'self', line: '' } });
  const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.verdict.speak, 2); assert.equal(r.verdict.reason, 'seek');
});
add('决策中枢', 'line<4 字回退 LINE_FALLBACK 并记一条证据', async () => {
  const x = mk('free', 'noon', { modelVerdict: { speak: 2, skill: 'chat', reason: 'seek', line: '嗯' } });
  const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.verdict.line, '在的。');
  assert.ok(x.signals.some((s) => s.k === 'fallback'));
});
add('决策中枢', 'host 黑名单零调用 + onBlocked 传感器', async () => {
  const x = mk('free', 'noon', { blacklist: [{ kind: 'ban', text: '骂人' }] });
  const r = await x.mind.decide({ trigger: 'host', text: '骂人' });
  assert.equal(r.calls, 0); assert.equal(r.verdict.blocked, true); assert.equal(x.getBlocked(), 1);
});
add('决策中枢', 'host 未知意图只记证据不阻断', async () => {
  const x = mk('free', 'noon');
  const r = await x.mind.decide({ trigger: 'host', text: '随便聊点什么吧' });
  assert.equal(r.verdict.blocked, false);
  assert.ok(x.signals.some((s) => s.k === 'unknown'));
});

const { Persona, labelOf } = B('persona');
const T = B('traits');
const mkP = () => new Persona({ now: () => NOW, rand: () => 0.5 });
const par = (extra = {}) => Object.assign({
  name: '小鱼', birthDate: '2006-3-5', sign: T.SIGNS[0], zodiac: T.ZODIACS[0], blood: T.BLOODS[0],
}, extra);
add('唯一性', '同出生种子 + 同暗记 → 同特质（模型只补风格）', () => {
  const a = mkP(), b = mkP();
  a.create(par({ instanceNonce: 'abc12345', modelResult: '{"style":"短句","tone":"平静"}' }));
  b.create(par({ instanceNonce: 'abc12345', modelResult: '{"style":"完全不同","tone":"活泼"}', name: '完全不同的名字' }));
  assert.deepStrictEqual(a.profile.traits.map((x) => x.id), b.profile.traits.map((x) => x.id));
  assert.equal(a.profile.origin.seed, '2006-03-05:abc12345');
});
add('唯一性', '改名不重抽', () => {
  const p = mkP(); p.create(par({ instanceNonce: 'fixed' }));
  const before = JSON.stringify(p.profile.traits);
  p.setName('阿黄');
  assert.equal(JSON.stringify(p.profile.traits), before); assert.equal(p.profile.identity.name, '阿黄');
});
add('唯一性', '被拦意图累计 3 次 → shouldRevise', () => {
  const p = mkP(); p.create(par({ instanceNonce: 'fixed' }));
  const id = p.profile.traits[0].id;
  assert.equal(p.shouldRevise(id), false);
  for (let i = 0; i < 3; i++) p.noteBlockedIntent(id);
  assert.equal(p.shouldRevise(id), true);
});

const evolve = B('evolve');
add('演化', 'scanAndMark 只标记 + ledger', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [] };
  const r = evolve.scanAndMark(p, [{ kind: 'ban', skillId: 'chat' }], NOW);
  assert.ok(r.marked.includes('talkative')); assert.equal(p.pendingReplace.talkative.status, 'pending');
  assert.equal(p.traits[0].id, 'talkative'); assert.equal(p.ledger.length, 1);
});
add('演化', 'revisePending 销账', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [] };
  evolve.scanAndMark(p, [{ kind: 'ban', skillId: 'chat' }], NOW);
  const o = evolve.revisePending(p, { persona: { replaceTrait: () => ({ ok: true, added: 'calm' }) }, blacklist: [{ kind: 'ban', skillId: 'chat' }], now: NOW });
  assert.equal(o.revised.length, 1); assert.equal(Object.keys(p.pendingReplace).length, 0);
});
add('演化', '候选耗尽标 manual 停止重试', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: { talkative: { status: 'pending', reason: 'x' } }, ledger: [] };
  const o = evolve.revisePending(p, { persona: { replaceTrait: () => ({ ok: false, exhausted: true }) }, blacklist: [], now: NOW });
  assert.equal(o.manual.length, 1); assert.equal(p.pendingReplace.talkative.status, 'manual');
});

const { Memory } = B('memory');
const root = path.join(ROOT, '..', 'petapp_verify_data');
fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root, { recursive: true });
const mem = new Memory({
  dir: path.join(root, 'mem'), diaryDir: path.join(root, 'diary'),
  indexDir: path.join(root, '二级库'), vecPath: path.join(root, 'none.json'), now: () => NOW,
});
const e1 = mem.addEvent({ text: '宿主喜欢听歌', kind: 'fact', source: 'host' });
const e2 = mem.addEvent({ text: '我今天的私密日记', kind: 'fact', source: 'journal' });
add('记忆性', 'addEvent 落总库 + 即时活跃层 + embeddingPending', () => {
  assert.ok(e1.id); assert.equal(mem.state.active.filter((x) => x.id === e1.id).length, 1);
  assert.equal(e1.meta.embeddingPending, true);
});
add('记忆性', 'recall 默认隔离 journal', () => {
  const h = mem.recall('听歌', { k: 5, markUse: false });
  assert.ok(h.length >= 1); assert.ok(!h.some((x) => x.source === 'journal'));
});
add('记忆性', 'contextFor 日记带「仅你自己知道」', () => assert.ok(mem.contextFor('日记').includes('【日记·仅你自己知道】')));
add('记忆性', 'dreamRecall 排除 journal/dream', () => { const d = mem.dreamRecall(); assert.ok(d && d.id !== e2.id); });
add('记忆性', '全零 queryVec 逐条等同纯词表', () => assert.deepStrictEqual(
  mem.recall('听歌', { k: 5, markUse: false }),
  mem.recall('听歌', { k: 5, markUse: false, queryVec: new Array(512).fill(0) }),
));
add('记忆性', 'remove 墓碑（Map）防复活', () => {
  mem.remove(e1.id, { by: 'test', reason: '离线验证' });
  assert.equal(mem.tombstones().has(e1.id), true);
});

const cal = B('calibrate');
add('校准', '样本不足拒绝推荐', () => {
  const s = cal.analyze([{ at: NOW, valence: 0.5, kind: 'directed' }]);
  assert.equal(s.recommended, null); assert.equal(s.enough, false);
});
add('校准', '40 条有效样本 → P75 落在 [0.2,0.8]', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ at: NOW + i * 86400000, valence: 0.5, kind: 'directed' }));
  const s = cal.analyze(rows); assert.equal(s.enough, true); assert.ok(s.recommended >= 0.2 && s.recommended <= 0.8);
});
add('班排表', 'ban 生效 + 强制睡觉段', () => {
  const s = new Schedule({ bedtime: 21 * 60, rand: () => 0.999 });
  s.blacklist = [{ kind: 'ban', skillId: 'play' }];
  for (let i = 0; i < 30; i++) assert.notEqual(s.pickSkill(i).id, 'play');
  s.forcedSleep = { noon: true };
  s.segmentAtMinute = () => ({ kind: 'free', id: 'noon', name: '午休', start: 720, end: 840 });
  assert.equal(s.planFor(NOW).kind, 'sleep');
});
add('嵌入器', 'onnx 缺失 → available()=false 降级', () => {
  const { LocalEmbedder } = B('embed');
  // 指向确定不存在的目录，使“模型缺失”断言与部署环境无关
  // （完整包自带 onnx 模型，若复用真实 embed-model 目录此断言会误报失败）
  assert.equal(new LocalEmbedder({ modelDir: path.join(ROOT, '__no_such_model_dir__') }).available(), false);
});

// ══════════════════ A 统一心情读数 ══════════════════
const mstate = B('mental_state');
add('A 统一读数', '静息时与旧 affect.mentalFrom 等价（兼容不破坏）', () => {
  const affect = B('affect');
  const old = affect.mentalFrom(mem, NOW);
  const m = mstate.read({ memory: mem, now: NOW, eventState: null });
  assert.equal(m.valence, old.valence);
  assert.equal(m.label, old.label);
  assert.equal(m.origin, 'baseline');
});
add('A 统一读数', 'baseline + event 合成：弱事件被平方压低，强事件全额叠加', () => {
  const affect = B('affect');
  const fake = {
    state: { active: [{ id: 'm1', kind: 'mood', source: 'host', text: '我很开心', at: NOW, initWeight: 1, halfLife: 48 }] },
    weightOf: () => ({ weight: 1, forgotten: false }),
  };
  const base = affect.valenceFrom(fake, NOW);
  const weak = mstate.read({ memory: fake, now: NOW, eventState: { at: NOW, valence: 0.2, arousal: 0.5, intensity: 0.2, kind: 'directed', label: '开心' } });
  const strong = mstate.read({ memory: fake, now: NOW, eventState: { at: NOW, valence: -0.8, arousal: 0.9, intensity: 0.8, kind: 'directed', label: '生气' } });
  assert.ok(Math.abs(weak.valence - (base + 0.2 * 0.2)) < 1e-3, '弱事件应只贡献 0.04');
  assert.ok(Math.abs(strong.valence - (base - 0.8 * 0.8)) < 1e-3, '强事件应贡献 -0.64');
  assert.equal(weak.origin, 'mixed'); assert.equal(strong.origin, 'event');
});
add('A 统一读数', 'event 45min 半衰在合成读数里生效', () => {
  const s = { at: NOW - 45 * 60000, valence: 0.8, arousal: 0.9, intensity: 0.8, kind: 'directed', label: '开心' };
  const a = mstate.read({ memory: null, now: NOW, eventState: s });
  const b = mstate.read({ memory: null, now: NOW + 45 * 60000, eventState: s });
  assert.ok(Math.abs(a.valence) > Math.abs(b.valence));
  assert.ok(Math.abs(b.baseline.valence) < 1e-9, 'baseline 不独立存储、不累积');
});
add('A 统一读数', '只有一个 label / 一个 valence，且带 baseline+event 两行留痕', () => {
  const m = mstate.read({ memory: null, now: NOW, eventState: null });
  assert.equal(typeof m.label, 'string');
  assert.equal(typeof m.valence, 'number');
  assert.ok(m.baseline && m.event);
  assert.equal(mstate.traceLines(m).length, 3);
});
add('A 统一读数', 'main.js 里 sampleValence 仍采 mental.step 原始 state，不采合成读数', () => {
  const s = SRC('main.js');
  assert.ok(/sampleValence\(r\.state\)/.test(s), 'evaluateMental 必须仍采 step 的原始 state');
  assert.ok(!/sampleValence\(\s*(mstate\.read|currentMental|moodNow)/.test(s), '校准不得混入 baseline');
});
add('A 统一读数', 'sampleValence 仍采 event 冲量（校准语义不变）', () => {
  // evaluateMental 把 mental.step 的 state 落进 mindState.mental；mstate.read 只读它、不改写它
  const st = mental.step({ role: 'host', text: '讨厌你！滚开', now: NOW, prev: null }).state;
  const before = JSON.stringify(st);
  mstate.read({ memory: null, now: NOW, eventState: st });
  assert.equal(JSON.stringify(st), before, 'read 不得污染 event 快照');
});

// ══════════════════ B 实例暗记与派生扩池 ══════════════════
const derived = B('derived');
add('B 派生登记', '静态表加载且全部条目带完整登记', () => {
  const rows = derived.all();
  assert.ok(rows.length >= 8);
  for (const r of rows) {
    assert.ok(r.label && r.parent && derived.AXES.includes(r.axis));
    assert.ok(derived.GRADES[r.grade]);
    assert.ok(r.conflicts.length && r.synonyms.length);
  }
});
add('B 派生登记', '非法条目被 validate 拦截', () => {
  const tids = new Set(T.TRAITS.map((t) => t.id));
  const bad = derived.validate({ label: '', parent: 'nope', axis: '???', grade: 'huge', conflicts: ['x'], synonyms: [] }, tids, new Set());
  assert.equal(bad.ok, false); assert.ok(bad.errors.length >= 5);
});
add('B 派生登记', '未登记 id 对量化轨零影响（旧行为逐字节不变）', () => {
  const base = ['talkative', 'calm'];
  const both = base.concat(['talkative_ai_near', 'ai_chatty_v2']);
  assert.deepStrictEqual(insula.paramsFor(base), insula.paramsFor(both));
  assert.deepStrictEqual(mental.traitMod(base), mental.traitMod(both));
});
add('B 派生登记', '已登记派生词进四本册子：岛叶 / 情绪 / 冲突 / 中文 label', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  assert.ok(d);
  const p0 = insula.paramsFor([]), p1 = insula.paramsFor([d.id]);
  assert.notDeepStrictEqual(p0, p1, '岛叶应认这个新词');
  const e = derived.all().find((r) => r.axis === 'emotion');
  if (e) assert.notDeepStrictEqual(mental.traitMod([]), mental.traitMod([e.id]));
  assert.equal(labelOf(d.id), d.label, 'systemLine 不该念英文 id');
  assert.ok(evolve.conflictsOf({ text: d.label }).length > 0, '宿主黑名单应扫得到新词');
});
add('B 实例暗记', '不传 nonce → 同生日同花色也拆开 100% 撞车', () => {
  const a = mkP(), b = mkP();
  a.create(par()); b.create(par());
  assert.notDeepStrictEqual(a.profile.traits.map((x) => x.id), b.profile.traits.map((x) => x.id));
  assert.notEqual(a.profile.origin.nonce, b.profile.origin.nonce);
});
add('B 实例暗记', '暗记写进 seed / ledger，重放账本即可复现', () => {
  const a = mkP(), b = mkP();
  a.create(par({ instanceNonce: '8f3a' }));
  b.create(par({ instanceNonce: '8f3a' }));
  assert.equal(a.profile.origin.seed, b.profile.origin.seed);
  assert.deepStrictEqual(a.profile.traits, b.profile.traits);
  assert.ok(a.profile.ledger.some((x) => x.type === 'nonce'));
});
add('B 派生扩池', 'expandDerived 扩池但冻结根 basePool 原样保留', () => {
  const p = mkP();
  p.create(par({ instanceNonce: 'fixed', expandDerived: true }));
  const o = p.profile.origin;
  assert.ok(o.poolSize > o.basePoolSize, '发牌池应更大');
  assert.ok(o.derivedCount > 0);
  assert.ok(o.basePool.every((id) => o.pool.includes(id)), '冻结根必须全在发牌池里');
  assert.ok(o.pool.some((id) => id.startsWith('d_')), '派生词应参与发牌');
});
add('B 派生扩池', 'expandDerived=false 时行为与旧版一致', () => {
  const p = mkP();
  p.create(par({ instanceNonce: 'fixed', expandDerived: false }));
  assert.equal(p.profile.origin.derivedCount, 0);
  assert.equal(p.profile.origin.poolSize, p.profile.origin.basePoolSize);
});

// ══════════════════ B 边界闭合（v0.5.1 复查新增）══════════════════
// 冲突面原来只回填父 trait id；派生词真进了槽位时 scanAndMark / onBlocked 都扫不到它。
add('B 边界闭合', 'conflictsOf 同时返回父 trait 与派生词自身 id', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  const c = evolve.conflictsOf({ kind: 'ban', text: '别' + d.label });
  assert.ok(c.includes(d.id), '必须含派生词自身 id');
  assert.ok(c.some((x) => d.conflicts.includes(x)), '等价父 trait 仍要保留（候选过滤用）');
});
add('B 边界闭合', '派生词在槽位时，中文黑名单能标记它（原来 leak）', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  const p = { traits: [{ id: d.id }], pendingReplace: {}, ledger: [] };
  const r = evolve.scanAndMark(p, [{ kind: 'ban', text: '别' + d.label }], NOW);
  assert.ok(r.marked.includes(d.id), '槽位里的派生词必须被标记');
  assert.equal(p.pendingReplace[d.id].status, 'pending');
});
add('B 边界闭合', '按 synonym 命中同样生效，未命中文本不误伤', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  assert.ok(evolve.conflictsOf({ kind: 'ban', text: d.synonyms[0] }).includes(d.id));
  assert.ok(!evolve.conflictsOf({ kind: 'ban', text: '完全无关的一句话' }).includes(d.id));
});
add('B 边界闭合', '被标记的派生词能走既有 revisePending 完成销账', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  const p = mkP();
  p.create(par({ instanceNonce: 'boundary', expandDerived: true }));
  p.profile.traits[0] = { id: d.id, source: 'auto', addedAt: NOW };
  evolve.scanAndMark(p.profile, [{ kind: 'ban', text: '别' + d.label }], NOW);
  const o = evolve.revisePending(p.profile, { persona: p, blacklist: [], now: NOW });
  assert.equal(o.revised.length, 1);
  assert.ok(!p.profile.traits.some((x) => x.id === d.id), '派生词应被换出槽位');
  assert.equal(labelOf(d.id), d.label, '销账留痕仍要能念出中文 label');
});
add('B 边界闭合', 'onBlocked 能把中文黑名单映射回派生词槽位（传感器不再静默失效）', () => {
  const d = derived.all().find((r) => r.axis === 'talk');
  const traits = [d.id];
  const mapped = evolve.conflictsOf({ kind: 'ban', text: '别' + d.label }).filter((id) => traits.includes(id));
  assert.deepStrictEqual(mapped, [d.id]);
});

// ══════════════════ C 自律销账 ══════════════════
add('C 自律销账', '达阈值 → 投进既有 pendingReplace，reason 标 agent', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: { talkative: { blocked: 3, total: 3 } } };
  const o = evolve.queueSelfProposals(p, { threshold: 3, now: NOW });
  assert.deepStrictEqual(o.queued, ['talkative']);
  assert.equal(p.pendingReplace.talkative.status, 'pending');
  assert.equal(p.pendingReplace.talkative.source, 'agent');
});
add('C 自律销账', '幂等：投完计数清零，不会每天重复提案', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: { talkative: { blocked: 3, total: 3 } } };
  evolve.queueSelfProposals(p, { threshold: 3, now: NOW });
  const o2 = evolve.queueSelfProposals(p, { threshold: 3, now: NOW + 86400000 });
  assert.equal(o2.queued.length, 0);
  assert.equal(Object.keys(p.pendingReplace).length, 1);
});
add('C 自律销账', '撞车防护：宿主已在 pending 的特质直接跳过', () => {
  const p = {
    traits: [{ id: 'talkative' }],
    pendingReplace: { talkative: { status: 'pending', reason: '宿主黑名单冲突' } },
    ledger: [], counters: { talkative: { blocked: 5, total: 5 } },
  };
  const o = evolve.queueSelfProposals(p, { threshold: 3, now: NOW });
  assert.equal(o.queued.length, 0);
  assert.equal(p.pendingReplace.talkative.reason, '宿主黑名单冲突', '宿主提案不被覆盖');
});
add('C 自律销账', '自律提案与宿主提案共用同一执行端完成销账', () => {
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: { talkative: { blocked: 3, total: 3 } } };
  evolve.queueSelfProposals(p, { threshold: 3, now: NOW });
  const o = evolve.revisePending(p, { persona: { replaceTrait: () => ({ ok: true, added: 'calm' }) }, blacklist: [], now: NOW });
  assert.equal(o.revised.length, 1);
  assert.equal(Object.keys(p.pendingReplace).length, 0);
});

// ══════════════════ D 离线提案工位 ══════════════════
const proposals = B('proposals');
const { Proposals } = proposals;
add('D 技能提案', '证据达频次才归并，未达不提案', () => {
  const st = {}; const box = new Proposals(st);
  box.note('fallback', { at: NOW, evidenceId: 'a' });
  box.note('fallback', { at: NOW, evidenceId: 'b' });
  assert.equal(box.flush(NOW).skillRequests.length, 0);
  box.note('fallback', { at: NOW, evidenceId: 'c' });
  const o = box.flush(NOW);
  assert.equal(o.skillRequests.length, 1);
  assert.equal(o.skillRequests[0].source, 'agent');
  assert.equal(o.skillRequests[0].freq, 3);
});
add('D 技能提案', '同 want 去重 + 证据消费，不重复刷屏', () => {
  const st = {}; const box = new Proposals(st);
  for (let i = 0; i < 3; i++) box.note('unknown', { at: NOW, evidenceId: 'x' + i });
  assert.equal(box.flush(NOW).skillRequests.length, 1);
  for (let i = 0; i < 3; i++) box.note('unknown', { at: NOW, evidenceId: 'y' + i });
  assert.equal(box.flush(NOW).skillRequests.length, 0, '同 want 已在收件箱');
  assert.equal(box.openRequests().length, 1);
});
add('D 离线归因', '无模型 → 纯规则降级', async () => {
  const box = new Proposals({});
  const a = await box.attribute({ materials: [{ id: 'e1', text: 'x' }], signals: ['fallback', 'fallback'], modelFn: null });
  assert.equal(a.mode, 'rule'); assert.equal(a.verdict, 'repeat');
});
add('D 离线归因', '模型输出非法 → 自动降级，枚举仍封闭', async () => {
  const box = new Proposals({});
  const a = await box.attribute({ materials: [], signals: [], modelFn: async () => '不是 JSON' });
  assert.equal(a.mode, 'rule-fallback');
  assert.ok(['right', 'early', 'repeat'].includes(a.verdict));
});
add('D 离线归因', '模型给合法枚举时采信，且只产结构化标签', async () => {
  const box = new Proposals({});
  const a = await box.attribute({ materials: [{ id: 'e1', text: 'x' }], signals: [], modelFn: async () => '{"verdict":"early"}' });
  assert.equal(a.mode, 'model'); assert.equal(a.verdict, 'early');
  assert.ok(Array.isArray(a.evidenceIds));
});

// ══════════════════ E 回流血缘 ══════════════════
add('E 血缘', 'journalWrite 写 parentIds / provenance / 统一心情快照', () => {
  const m = mstate.read({ memory: mem, now: NOW, eventState: { at: NOW, valence: 0.6, arousal: 0.8, intensity: 0.6, kind: 'directed', label: '开心' } });
  const r = mem.journalWrite({ text: '今天很开心', mental: m, force: true, parentIds: ['e1', 'e2'] });
  assert.equal(r.written, true);
  const e = r.event;
  assert.deepStrictEqual(e.meta.parentIds, ['e1', 'e2']);
  assert.equal(e.meta.provenance, 'reflux');
  assert.equal(e.meta.mental.origin, m.origin);
  assert.ok(e.meta.mental.arousal > 0);
});
add('E 血缘', '日记概率/权重真的受 |valence| 影响（旧 bug 修复）', () => {
  const weak = mem.journalShouldWrite({ mental: { valence: 0 }, rng: () => 0.99 });
  const strong = mem.journalShouldWrite({ mental: { valence: 0.9 }, rng: () => 0.99 });
  assert.ok(strong.p > weak.p, '情绪越强越想写');
  assert.equal(weak.p, 0.25);
});
// v0.5.1：撤掉配额。防回声由既有 journal/dream 隐私隔离完成；
// 这里用**真实回流件**（journalWrite 产出的 source:'journal'）验证，不再用 source:'agent' 合成件冒充。
add('E 真实回流件', 'journalWrite 产出的是 source:journal + 血缘齐全的回流件', () => {
  const m2 = new Memory({
    dir: path.join(root, 'mem2'), diaryDir: path.join(root, 'd2'),
    indexDir: path.join(root, 'i2'), vecPath: path.join(root, 'v2.json'), now: () => NOW,
  });
  const j = m2.journalWrite({ text: '今天的一条念头', mental: mstate.read({ memory: m2, now: NOW, eventState: null }),
    force: true, parentIds: ['e1', 'e2'] });
  assert.equal(j.written, true);
  const e = j.event;
  assert.equal(e.source, 'journal', '真实回流件的 source 必须是 journal');
  assert.equal(e.meta.provenance, 'reflux');
  assert.deepStrictEqual(e.meta.parentIds, ['e1', 'e2']);
  assert.ok(m2.state.active.some((x) => x.id === e.id), '回流件应进活跃层（隔离只作用于检索/选材）');
});
add('E 真实回流件', 'dreamRecall 的 usable 隔离排除 journal，防回声由既有规则完成', () => {
  const m3 = new Memory({
    dir: path.join(root, 'mem3'), diaryDir: path.join(root, 'd3'),
    indexDir: path.join(root, 'i3'), vecPath: path.join(root, 'v3.json'), now: () => NOW,
  });
  m3.addEvent({ text: '宿主喜欢听歌', kind: 'fact', source: 'host', entities: ['a'] });
  m3.addEvent({ text: '宿主爱看海', kind: 'fact', source: 'host', entities: ['b'] });
  m3.journalWrite({ text: '关于海的私密念头', mental: mstate.read({ memory: m3, now: NOW, eventState: null }),
    force: true, parentIds: ['e1'] });
  let journalHits = 0, rawHits = 0;
  for (let i = 0; i < 40; i++) {
    const d = m3.dreamRecall({ rng: () => ((i * 7) % 40 + 0.5) / 40 });
    if (!d) continue;
    if (d.source === 'journal') journalHits += 1;
    if (['宿主喜欢听歌', '宿主爱看海'].includes(d.text)) rawHits += 1;
  }
  assert.equal(journalHits, 0, 'journal 件不应进梦境选材（配额已撤，靠隔离保证）');
  assert.ok(rawHits > 0, '原始记忆仍应可被抽中，隔离不是一刀切禁选材');
});
add('E 真实回流件', 'memory.js 已无 REFLUX_QUOTA / isReflux 配额分支', () => {
  const s = SRC('brain/memory.js');
  assert.ok(!s.includes('REFLUX_QUOTA'), '配额常量应已删除');
  assert.ok(!s.includes('isReflux('), '配额判断应已删除');
  assert.ok(s.includes("e.source !== 'journal'"), '隐私隔离必须保留');
});

// v0.5.1：E 的 →② 回程。归因结果不再只留痕，而是投回下一轮离线输入。
add('E 归因回程', 'repeat → signal，次日 flush 归并成 skillRequest → ⑤', () => {
  const st = {}; const box = new Proposals(st);
  const fed = box.applyAttribution({ verdict: 'repeat', evidenceIds: ['e1'], mode: 'model' }, NOW);
  assert.equal(fed.signals, 1); assert.equal(fed.hints, 0);
  assert.equal(st.attributions.length, 1);
  assert.ok(st.signals.some((s) => s.kind === 'repeat'));
  // 再攒两条 → 达频次，flush 真的产出提案（不是死账本）
  box.note('repeat', { at: NOW, evidenceId: 'e2' });
  box.note('repeat', { at: NOW, evidenceId: 'e3' });
  const o = box.flush(NOW);
  assert.equal(o.skillRequests.length, 1);
  assert.equal(o.skillRequests[0].want, '话术去重与重复开口抑制');
  assert.equal(o.skillRequests[0].source, 'agent');
});
add('E 归因回程', 'early → traitHint，次日 queueSelfProposals 当补充证据消费 → ①', () => {
  const st = {}; const box = new Proposals(st);
  const fed = box.applyAttribution({ verdict: 'early', evidenceIds: ['e1', 'e2'], mode: 'rule' }, NOW);
  assert.equal(fed.hints, 1); assert.equal(fed.signals, 0);
  assert.equal(st.traitHints.length, 1);
  assert.equal(st.traitHints[0].want, '开口时机');
  assert.deepStrictEqual(st.traitHints[0].evidenceIds, ['e1', 'e2']);
  const p = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: {} };
  const o = evolve.queueSelfProposals(p, { threshold: 3, now: NOW, hints: st.traitHints });
  assert.equal(o.hints, 1, '① 侧应真的消费这条 hint（落 ledger 留痕）');
  assert.ok(p.ledger.some((x) => x.type === 'self-hint'));
  assert.equal(o.queued.length, 0, 'hint 只是补充证据，不直接改特质槽');
});
add('E 归因回程', 'right → 只留痕，不制造任何行为变更', () => {
  const st = {}; const box = new Proposals(st);
  const fed = box.applyAttribution({ verdict: 'right', evidenceIds: ['e1'], mode: 'model' }, NOW);
  assert.equal(fed.signals, 0); assert.equal(fed.hints, 0);
  assert.equal(st.attributions.length, 1);
  assert.equal(st.signals.length, 0);
  assert.equal(st.traitHints.length, 0);
});
add('E 归因回程', 'main.js 日结走 applyAttribution，归因后仍不回写当轮 verdict', () => {
  const s = SRC('main.js');
  assert.ok(s.includes('box.applyAttribution(a, Date.now())'));
  assert.ok(!/applyAttribution[\s\S]{0,400}verdict\.\w+\s*=/.test(s), '不得改写 verdict');
  assert.ok(!/applyAttribution[\s\S]{0,400}pendingReplace/.test(s), '不得直接写 pendingReplace');
});
add('E 血缘', 'main.js 已不再把 mental 模块对象传给 journalWrite', () => {
  const s = SRC('main.js');
  assert.ok(!/journalWrite\(\{\s*text,\s*mental\s*\}/.test(s), '日结分支仍传模块对象');
  assert.ok(!/journalWrite\(\{\s*text,\s*mental,\s*force:\s*true\s*\}/.test(s), '手动日记分支仍传模块对象');
  assert.ok(/journalWrite\(\{[\s\S]{0,240}text, mental: moodNow/.test(s) || /text, mental: moodNow/.test(s));
});

// ══════════════════ F 边界注入 / 行动护栏 / 顺手修 ══════════════════
add('F 边界注入', 'systemFor 拼入结构化边界，回复形态不变', () => {
  const s = SRC('main.js');
  assert.ok(s.includes('function boundaryText('));
  assert.ok(/systemFor[\s\S]{0,320}boundaryText\(text\)/.test(s));
  assert.ok(!/llmChat[\s\S]{0,80}normalizeVerdict/.test(s), '不得给对话链加第二道模型校验');
});
add('F 行动护栏', 'applyVerdict 与 think.decide 都有纯规则 lineGuard', () => {
  const s = SRC('main.js'), t = SRC('brain/think.js');
  assert.ok(s.includes("reason: 'line-guard'") || t.includes("reason: 'line-guard'"));
  assert.ok(t.includes("reason: 'line-guard'"));
  assert.ok(s.includes('行动前边界拦截'));
});
add('F 行动护栏', 'tick 模型产出命中黑名单时零放行并触发传感器', async () => {
  const x = mk('free', 'noon', {
    blacklist: [{ kind: 'ban', text: '骂人' }],
    modelVerdict: { speak: 2, skill: 'chat', reason: 'seek', line: '我要骂人了' },
  });
  const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.verdict.speak, 0);
  assert.equal(r.verdict.reason, 'line-guard');
  assert.ok(x.getBlocked() >= 1);
  assert.ok(x.signals.some((s) => s.k === 'blocked'));
});
add('F 调试口', 'say 需显式 debug=true', () => {
  const s = SRC('main.js');
  assert.ok(s.includes('data.debug !== true'));
  assert.ok(s.includes('bypassGuard: true'));
});
add('顺手修', 'accDetail 改走 extra，面板拿得到截断原因', async () => {
  const x = mk('rest', 'sleep');
  const r = await x.mind.decide({ trigger: 'tick' });
  assert.equal(r.accDetail, '免打扰时段');
  const t = SRC('brain/think.js');
  assert.ok(!/verdict:[\s\S]{0,20}accDetail/.test(t));
});
add('全局不变量', '自言自语 / chat 状态对齐保持冻结（无持续意图位）', () => {
  const s = SRC('main.js'), t = SRC('brain/think.js');
  assert.ok(!/currentTopic|persistentIntent|持续意图/.test(s + t), '不得偷偷加持续意图位');
  assert.ok(!/chat:send[\s\S]{0,600}normalizeVerdict/.test(s), 'chat 链不得被压成 verdict');
});
add('全局不变量', '在线开口周期仍只有一次模型调用', async () => {
  const x = mk('free', 'noon');
  await x.mind.decide({ trigger: 'tick' });
  assert.equal(x.getCalls(), 1);
});

// ══════════════════ 降级 / 韧性 / 集成 ══════════════════
add('降级', '派生静态表缺失 → 空表降级，默认人格行为完全不变', () => {
  const f = derived.DATA_FILE, bak = f + '.bak';
  fs.renameSync(f, bak);
  try {
    derived.resetCache();
    assert.equal(derived.all().length, 0);
    assert.deepStrictEqual(derived.forPool(['talkative']), []);
    const p = mkP(); p.create(par({ instanceNonce: 'fixed', expandDerived: true }));
    assert.equal(p.profile.origin.poolSize, p.profile.origin.basePoolSize);
    assert.equal(p.profile.origin.derivedCount, 0);
  } finally { fs.renameSync(bak, f); derived.resetCache(); }
});
add('韧性', '畸形模型输出不击穿 verdict 契约', async () => {
  const raws = [null, '', 'not json', '{"speak":9}', '{"speak":2,"line":""}',
    '```json\n{"speak":2,"skill":"xxx","reason":"??","line":"短"}\n```'];
  for (const raw of raws) {
    const x = mk('free', 'noon');
    x.mind.askModel = async () => raw;
    const r = await x.mind.decide({ trigger: 'tick' });
    assert.ok([0, 1, 2].includes(r.verdict.speak), 'speak 必须落在枚举内');
    assert.ok(typeof r.verdict.line === 'string');
    assert.ok(['reply', 'seek', 'self', ''].includes(r.verdict.reason));
  }
});
add('集成装配', '真实 Memory + Persona + Mind + Schedule + Proposals 跑多轮决策与完整日结', async () => {
  const dir = path.join(root, 'integ');
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const memI = new Memory({
    dir: path.join(dir, 'mem'), diaryDir: path.join(dir, 'diary'),
    indexDir: path.join(dir, 'idx'), vecPath: path.join(dir, 'v.json'), now: () => NOW,
  });
  memI.addEvent({ text: '主人今天夸我乖', kind: 'mood', source: 'host' });
  memI.addEvent({ text: '主人喜欢听歌', kind: 'fact', source: 'host' });
  const pI = new Persona({ now: () => NOW, rand: () => 0.5 });
  pI.create(par({ instanceNonce: 'integ', expandDerived: true }));
  const sched = new Schedule({ bedtime: 21 * 60 });
  sched.segmentAt = () => ({ kind: 'free', id: 'noon', name: '午休', start: 720, end: 840 });
  const state = { lastInteractionTs: NOW - 10 * 3600000, greylist: [], proposals: {}, mental: null };
  const box = new Proposals(state.proposals);
  let calls = 0;
  const mindI = new Mind({
    getPersona: () => pI.profile, getMemory: () => memI, getScheduler: () => sched,
    state, now: () => NOW, rand: () => 0,
    cfg: { useModel: true, intervalSec: 60, vecRecall: false, thetaVal: 0.4 },
    askModel: async () => { calls++; return '{"speak":2,"skill":"chat","reason":"seek","line":"嗯"}'; },
    onBlocked: (hit, traits) => {
      for (const id of evolve.conflictsOf(hit).filter((x) => traits.includes(x))) pI.noteBlockedIntent(id);
    },
    onSignal: (k, d) => box.note(k, d),
  });

  // 多轮：tick / host / 黑名单命中的 line
  const r1 = await mindI.decide({ trigger: 'tick' });
  assert.equal(r1.calls, 1);
  assert.equal(r1.verdict.line, '在的。', 'line 回退应生效');
  const r2 = await mindI.decide({ trigger: 'host', text: '随便聊聊' });
  assert.equal(r2.calls, 0);
  sched.blacklist = [{ kind: 'ban', text: '骂人' }];
  mindI.askModel = async () => { calls++; return '{"speak":2,"skill":"chat","reason":"seek","line":"我要骂人了"}'; };
  // ACC 前置在模型之前（零调用优先），r1 已记一次 speak=2，会先被频次挡；
  // 清空 speaks 才能走到 lineGuard，这是设计次序而非缺陷。
  const rPre = await mindI.decide({ trigger: 'tick', force: true });
  assert.equal(rPre.verdict.reason, 'freq');
  assert.equal(rPre.calls, 0, '频次挡下时连模型都不该调');
  state.speaks = [];
  const r3 = await mindI.decide({ trigger: 'tick', force: true });
  assert.equal(r3.verdict.reason, 'line-guard');
  sched.blacklist = [];

  // 造被拦意图，走自律提案 → 日结销账
  const tid = pI.profile.traits[0].id;
  for (let i = 0; i < 4; i++) pI.noteBlockedIntent(tid);
  const self = evolve.queueSelfProposals(pI.profile, { threshold: 3, now: NOW, hints: state.proposals.traitHints || [] });
  assert.ok(self.queued.includes(tid));
  const revised = evolve.revisePending(pI.profile, { persona: pI, blacklist: [], now: NOW });
  assert.ok(revised.revised.length >= 1);

  // 技能提案归并进 greylist 自律位
  for (let i = 0; i < 3; i++) box.note('unknown', { at: NOW, evidenceId: 'u' + i });
  const flushed = box.flush(NOW);
  assert.equal(flushed.skillRequests.length, 1);
  for (const req of flushed.skillRequests) state.greylist.push({ id: req.id, want: req.want, source: 'agent' });
  assert.ok(state.greylist.some((g) => g.source === 'agent'));

  // 统一读数 → 日记（force）→ 血缘 → 离线归因（模型不可用降级）
  const mood = mstate.read({ memory: memI, now: NOW, eventState: null });
  const jr = memI.journalWrite({ text: '今天挺好', mental: mood, force: true, parentIds: ['e1'] });
  assert.equal(jr.written, true);
  assert.equal(jr.event.meta.provenance, 'reflux');
  const a = await box.attribute({ materials: [{ id: jr.event.id, text: '今天挺好' }], signals: [], modelFn: async () => '{"verdict":"repeat"}' });
  assert.equal(a.mode, 'model');
  const fed = box.applyAttribution(a, NOW);
  assert.equal(fed.signals, 1, 'v0.5.1：归因应投回下一轮 signal，链路到 ② 闭合');
  assert.ok(state.proposals.signals.some((x) => x.kind === 'repeat'));

  // 账本结构完整、无 NaN、无重复提案
  assert.ok(Array.isArray(pI.profile.ledger) && pI.profile.ledger.length >= 3);
  assert.ok(state.proposals.attributions.length === 1);
  assert.ok(Number.isFinite(mood.valence) && Number.isFinite(mood.arousal));
  assert.equal(calls, 2, '只有两次真正过闸（r1 与 line-guard 那轮）调了模型；host 与 freq 前置都零调用');
});

// ══════════════════ 长周期序列（v0.5.1 复查新增）══════════════════
// 单日测试看不出账本累积；这里用假时钟连跑 5 天日结，
// 照 main.js 的真实调用顺序：takeHints → queueSelfProposals → flush → applyAttribution。
add('长周期', '5 天日结：traitHints 每次只消费新增，不再重放历史', () => {
  const st = { signals: [], skillRequests: [], traitHints: [], attributions: [], seq: 0 };
  const box = new Proposals(st);
  const profile = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: {} };
  const DAY = 86400000;
  let produced = 0;

  for (let day = 0; day < 5; day++) {
    const now = NOW + day * DAY;
    const hints = box.takeHints();                       // ← 修复点：取出即清空
    evolve.queueSelfProposals(profile, { threshold: 3, now, hints });
    box.flush(now);                                     // 可能 push 1 条 hint
    box.applyAttribution({ verdict: 'early', evidenceIds: ['e' + day], mode: 'rule' }, now); // 再 push 1 条
    produced += 2;
    box.note('fallback', { at: now, evidenceId: 'f' + day });
  }

  const selfHints = profile.ledger.filter((x) => x.type === 'self-hint').length;
  // 5 天里每天 2 条新 hint，但最后一天产生的留到次日消费 → 最多 8 条，且内容不重复重放
  assert.ok(selfHints <= 8, 'ledger 不应出现 O(n²) 重放，实测 ' + selfHints + ' 条');
  assert.ok(selfHints > 0, 'hint 应真的被 ① 侧消费落痕');
  assert.ok(st.traitHints.length <= 2, '未消费的 hint 应只剩当天新产生的，实测 ' + st.traitHints.length);
  assert.ok(st.signals.length <= 3, 'signals 不应虚胖到上限');
  assert.ok(st.attributions.length <= 5, 'attributions 应逐日留痕且不重复');
});
add('长周期', '同一 hint 不会跨天重复写进 persona.ledger', () => {
  const st = {}; const box = new Proposals(st);
  const profile = { traits: [{ id: 'talkative' }], pendingReplace: {}, ledger: [], counters: {} };
  const one = { at: NOW, proposal: 'review', evidenceIds: ['唯一证据'], want: '开口时机', fromKind: 'attribution-early' };
  box.pushHint(one);
  for (let day = 0; day < 4; day++) {
    const hints = box.takeHints();
    evolve.queueSelfProposals(profile, { threshold: 3, now: NOW + day * 86400000, hints });
  }
  const n = profile.ledger.filter((x) => x.type === 'self-hint').length;
  assert.equal(n, 1, '只应在第一天落一次痕，实测 ' + n + ' 次');
  assert.equal(box.takeHints().length, 0, '取完即清空');
});
add('长周期', 'skillRequest 已 open 时，同类证据被消费而不堆到 MAX_SIGNALS', () => {
  const st = {}; const box = new Proposals(st);
  for (let i = 0; i < 3; i++) box.note('fallback', { at: NOW, evidenceId: 'a' + i });
  assert.equal(box.flush(NOW).skillRequests.length, 1);
  // 之后每天继续来同类证据，但收件箱已有同款提案
  for (let d = 0; d < 30; d++) {
    for (let i = 0; i < 3; i++) box.note('fallback', { at: NOW + d * 86400000, evidenceId: 'b' + d + i });
    box.flush(NOW + d * 86400000);
  }
  assert.equal(box.openRequests().length, 1, '不能重复提案');
  assert.ok(st.signals.length <= 3, '证据应被消费，实测残留 ' + st.signals.length);
});
add('长周期', 'takeHints / pushHint 有上限且 main.js 已改走 takeHints', () => {
  const st = {}; const box = new Proposals(st);
  for (let i = 0; i < 200; i++) box.pushHint({ at: NOW, want: 'h' + i });
  assert.ok(st.traitHints.length <= proposals.MAX_HINTS, 'hint 应有上限');
  const s = SRC('main.js');
  assert.ok(s.includes('const hints = box.takeHints()'), '日结必须消费而非全量传参');
  assert.ok(!/hints:\s*\(mindState\.proposals[\s\S]{0,60}traitHints/.test(s), '不得再传全量 traitHints');
});
add('长周期', 'nonce 账本重放 20 次仍是同一个她（确定性未因新字段漂移）', () => {
  const baseline = mkP();
  baseline.create(par({ instanceNonce: 'replay', expandDerived: true }));
  const want = JSON.stringify(baseline.profile.traits.map((x) => x.id));
  for (let i = 0; i < 20; i++) {
    const p = mkP(); p.create(par({ instanceNonce: 'replay', expandDerived: true }));
    assert.equal(JSON.stringify(p.profile.traits.map((x) => x.id)), want);
    assert.equal(p.profile.origin.seed, baseline.profile.origin.seed);
  }
});

// 记忆库 P0+P1 追加回归：双环境 / fuzz / 审计 / 血缘 / 防回声
require('./verify-memory-addon')(add, B, SRC, ROOT, assert, fs, path);

// ══════════════════ 执行 ══════════════════
// 记忆库修订 v0.6.1 追加回归：真一致性 / 白名单双保险 / 时序 fuzz / 备份
// 刻意放在注释**之后**：三档位 v0.7.0 的补丁新串以这行注释结尾，
// 若插在它前面会让 check-tiers 的反向 UNPATCH 失配、反证假红。
require('./verify-memory-fix-addon')(add, B, SRC, ROOT, assert, fs, path);
(async () => {
  let pass = 0, fail = 0, lastG = '';
  for (const x of tests) {
    if (x.group !== lastG) { console.log('\n== ' + x.group + ' =='); lastG = x.group; }
    try { await x.fn(); pass++; }
    catch (e) { fail++; console.log('  FAIL  ' + x.name + '  -> ' + e.message); }
  }
  console.log('\n========================================');
  console.log('  合计: ' + pass + ' PASS / ' + fail + ' FAIL   （共 ' + tests.length + ' 项）');
  console.log('========================================');
  if (fail) process.exit(1);
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(1); });
