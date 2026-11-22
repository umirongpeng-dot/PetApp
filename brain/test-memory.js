'use strict';
/**
 * 记忆库核心测试（不启 electron，纯 Node）
 * 覆盖 8.4 权重公式 / 遗忘阈值 / 遗忘层 / 白灰加权 / 召回排序 / 日记隔离 / 梦境 TTL
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { Memory, tokenize, dayKey, HOUR, DAY, RECOVER_MAX } = require('./memory');

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
}
function section(t) { console.log('\n' + t); }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-mem-'));
let clock = new Date('2026-11-21T10:00:00').getTime();
const nowFn = () => clock;

function freshState() {
  const dir = path.join(TMP, 'm' + Math.random().toString(36).slice(2));
  return { mem: new Memory({ dir, now: nowFn }), dir };
}

// ============ 1. 权重公式 ============
section('1. 权重公式（8.4-①）');
ok('t=0 时不衰减：A=1, B=init', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock, lastUse: clock, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.strictEqual(w.A, 1);
  assert.strictEqual(w.B, 1);
});
ok('t=T_half/2 时衰减-1 → A=0, B=0', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock - 12 * HOUR, lastUse: clock - 12 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.ok(Math.abs(w.A) < 1e-9, 'A=' + w.A);
  assert.ok(Math.abs(w.B) < 1e-9);
});
ok('t=T_half 时衰减-2 → A=-1（半衰期语义即"归零"）', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock - 24 * HOUR, lastUse: clock - 24 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.strictEqual(w.A, -1);
});
ok('t=2T 时 A=-1（下限 -2 未触发）', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock - 48 * HOUR, lastUse: clock - 48 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.ok(Math.abs(w.A + 1) < 1e-9, 'A=' + w.A);
});
ok('t 极长时衰减封顶 -2 → A 仍为 -1，不会更低', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 1, at: clock - 500 * HOUR, lastUse: clock - 500 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.strictEqual(w.A, -1);
});
ok('初始权重只放大绝对值，符号仍由 A 决定', () => {
  const { mem } = freshState();
  const e = { initWeight: 2, halfLife: 24, at: clock - 12 * HOUR, lastUse: clock - 12 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.ok(Math.abs(w.B) < 1e-9);
});

// ============ 2. 近期使用加分 ============
section('2. 近期使用加分');
ok('窗口内 2 次 → +0.3×init', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock, lastUse: clock, uses: [clock - 2 * HOUR, clock - 1 * HOUR] };
  const w = mem.weightOf(e, clock);
  assert.ok(Math.abs(w.recent - 0.3) < 1e-9, 'recent=' + w.recent);
});
ok('窗口外的使用清零', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock, lastUse: clock, uses: [clock - 40 * HOUR, clock - 30 * HOUR] };
  assert.strictEqual(mem.weightOf(e, clock).recent, 0);
});
ok('加分封顶 0.6×init', () => {
  const { mem } = freshState();
  const uses = Array.from({ length: 20 }, (_, i) => clock - i * HOUR);
  const e = { initWeight: 1, halfLife: 24, at: clock, lastUse: clock, uses };
  assert.ok(Math.abs(mem.weightOf(e, clock).recent - 0.6) < 1e-9);
});

// ============ 3. 遗忘判定 ============
section('3. 遗忘判定（相对阈值 k×init）');
ok('init=1, T=24h, 到 24h 时 B=-1 < -0.5 → 应遗忘', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock - 24 * HOUR, lastUse: clock - 24 * HOUR, uses: [] };
  assert.strictEqual(mem.weightOf(e, clock).forgotten, true);
});
ok('半程 12h（B=0）不遗忘', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, at: clock - 12 * HOUR, lastUse: clock - 12 * HOUR, uses: [] };
  assert.strictEqual(mem.weightOf(e, clock).forgotten, false);
});
ok('低权重记忆不会一出生就被误杀（相对阈值）', () => {
  const { mem } = freshState();
  const e = { initWeight: 0.2, halfLife: 24, at: clock, lastUse: clock, uses: [] };
  assert.strictEqual(mem.weightOf(e, clock).forgotten, false);
  // 同一时刻高权重更不可能被遗忘
  const hi = { initWeight: 2, halfLife: 24, at: clock, lastUse: clock, uses: [] };
  assert.strictEqual(mem.weightOf(hi, clock).forgotten, false);
});
ok('pin 后永不忘记，硬加权不参与判定', () => {
  const { mem } = freshState();
  const e = { initWeight: 1, halfLife: 24, pin: true, hostBoost: 2, at: clock - 9999 * HOUR, lastUse: clock - 9999 * HOUR, uses: [] };
  const w = mem.weightOf(e, clock);
  assert.strictEqual(w.forgotten, false);
  assert.strictEqual(w.weight, 3);
});

// ============ 4. 分词与召回 ============
section('4. 分词与召回');
ok('bigram 过滤停用字（"我记得"命中不了无关记忆）', () => {
  const t = tokenize('我记得上次你说的');
  assert.ok(!t.includes('我记'), '不应含 我记');
  assert.ok(!t.includes('记得'), '不应含 记得');
  assert.ok(t.includes('上次'), '应含 上次');
});
ok('标签命中才进候选（无关记忆不召回）', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '主人喜欢橘猫', kind: 'chat', at: clock });
  mem.addEvent({ text: '今天天气转凉了', kind: 'chat', at: clock });
  const r = mem.recall('我上次说过喜欢猫', { now: clock });
  assert.strictEqual(r.length, 1);
  assert.ok(r[0].text.includes('橘猫'));
});
ok('无命中返回空', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '主人喜欢橘猫', kind: 'chat', at: clock });
  assert.strictEqual(mem.recall('量子色动力学', { now: clock }).length, 0);
});
ok('召回会重置衰减计时（lastUse 更新）', () => {
  const { mem } = freshState();
  const evt = mem.addEvent({ text: '主人喜欢橘猫', kind: 'chat', at: clock - 10 * HOUR });
  mem.recall('喜欢猫', { now: clock });
  const e = mem.state.active.find((x) => x.id === evt.id);
  assert.strictEqual(e.lastUse, clock);
  assert.ok(e.uses.length === 1);
});
ok('top-K 截断且按分排序', () => {
  const { mem } = freshState();
  for (let i = 0; i < 6; i++) mem.addEvent({ text: '喜欢猫的第' + i + '条记忆', kind: 'episode', at: clock - i * HOUR });
  const r = mem.recall('喜欢猫', { k: 3, now: clock });
  assert.strictEqual(r.length, 3);
  assert.ok(r[0].score >= r[1].score && r[1].score >= r[2].score);
});
ok('遗忘层里的条目不被常规检索召回', () => {
  const { mem } = freshState();
  const evt = mem.addEvent({ text: '主人喜欢橘猫', kind: 'chat', at: clock - 100 * HOUR, halfLife: 24 });
  // 模拟日结：低于阈值降级进遗忘层
  mem.state.active = mem.state.active.filter((e) => e.id !== evt.id);
  mem.state.forgetting.push(mem._entryFrom(evt));
  assert.strictEqual(mem.recall('喜欢猫', { now: clock }).length, 0);
  assert.strictEqual(mem.recall('喜欢猫', { layer: 'forgetting', now: clock }).length, 1);
});

// ============ 5. 白 / 灰加权 ============
section('5. 白/灰标签召回加权（±20% 封顶）');
ok('白名单命中 +20%，灰名单命中 -20%', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '看猫咪视频', kind: 'chat', at: clock });
  mem.addEvent({ text: '看猫咪视频', kind: 'chat', at: clock, tags: ['猫咪'] });
  mem.setBias({ white: [{ tag: '猫咪' }] });
  const r1 = mem.recall('猫咪', { k: 4, now: clock, markUse: false });
  assert.ok(r1.every((x) => Math.abs(x.bias - 0.2) < 1e-9 || x.bias === 0));
  mem.setBias({ white: [], gray: [{ tag: '猫咪' }] });
  const r2 = mem.recall('猫咪', { k: 4, now: clock, markUse: false });
  assert.ok(r2.some((x) => Math.abs(x.bias + 0.2) < 1e-9));
});
ok('白灰同时命中互相抵消', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '看猫咪视频', kind: 'chat', at: clock });
  mem.setBias({ white: [{ tag: '猫咪' }], gray: [{ tag: '猫咪' }] });
  const r = mem.recall('猫咪', { now: clock, markUse: false });
  assert.strictEqual(r[0].bias, 0);
});
ok('灰名单 TTL 到期失效', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '看猫咪视频', kind: 'chat', at: clock });
  mem.setBias({ gray: [{ tag: '猫咪', ttl: 1 }] });
  const e = mem.state.active[0];
  assert.strictEqual(mem.biasOf(e, clock), -0.2);
  assert.strictEqual(mem.biasOf(e, clock + 2 * HOUR), 0);
});
ok('加权不污染初始权重（initWeight 不变）', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '看猫咪视频', kind: 'chat', at: clock, initWeight: 0.7 });
  mem.setBias({ white: [{ tag: '猫咪' }] });
  mem.recall('猫咪', { now: clock, markUse: false });
  assert.strictEqual(mem.state.active[0].initWeight, 0.7);
});

// ============ 6. 日记 / 梦境隔离 ============
section('6. 日记与梦境隔离');
ok('日记默认不检索，宿主主动提及才允许', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '今天偷偷哭了一下，不想让主人知道', kind: 'journal', source: 'journal', at: clock });
  assert.strictEqual(mem.recall('主人知道', { now: clock }).length, 0);
  assert.strictEqual(mem.recall('主人知道', { now: clock, allowJournal: true }).length, 1);
});
ok('日记不进常驻目录', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '日记里的小秘密', kind: 'journal', source: 'journal', at: clock, initWeight: 3 });
  assert.ok(!mem.indexLine(3).some((t) => t.includes('小秘密')));
});
ok('梦境产物不参与事实检索', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '梦见主人生病了', kind: 'dream', source: 'dream', at: clock });
  assert.strictEqual(mem.recall('主人病', { now: clock }).length, 0);
});
ok('梦境缓存 TTL 到期硬删，且不进遗忘层', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '梦见主人生病了', kind: 'dream', source: 'dream', at: clock - 2 * DAY });
  const n = mem.gc();
  assert.strictEqual(n, 1);
  assert.strictEqual(mem.state.active.length, 0);
  assert.strictEqual(mem.state.forgetting.length, 0);
});

// ============ 7. 日结打包 ============
section('7. 日结打包');
ok('写入总库 → 重启后打包进活跃层', () => {
  const { mem, dir } = freshState();
  const yesterday = clock - DAY;
  mem.addEvent({ text: '昨天一起看了电影', kind: 'strong', at: yesterday });
  fs.rmSync(path.join(dir, 'state.json')); // 模拟"总库有、活跃层还没打包"
  const mem2 = new Memory({ dir, now: nowFn });
  const r = mem2.packDay(dayKey(yesterday));
  assert.ok(r.added >= 1, 'added=' + r.added);
  assert.ok(mem2.state.active.some((e) => e.text.includes('电影')));
});
ok('重复打包同一天直接跳过（幂等）', () => {
  const { mem, dir } = freshState();
  const d = dayKey(clock - DAY);
  mem.addEvent({ text: '昨天一起看了电影', kind: 'strong', at: clock - DAY });
  const mem2 = new Memory({ dir, now: nowFn });
  mem2.packDay(d);
  const again = mem2.packDay(d);
  assert.strictEqual(again.skipped, true);
});
ok('打包时低于阈值的条目直接进遗忘层', () => {
  const { mem, dir } = freshState();
  mem.addEvent({ text: '很久以前的小事', kind: 'chat', at: clock - 5 * DAY, halfLife: 24 });
  const mem2 = new Memory({ dir, now: nowFn });
  mem2.packDay(dayKey(clock - 5 * DAY));
  assert.strictEqual(mem2.state.active.length, 0);
  assert.strictEqual(mem2.state.forgetting.length, 1);
});

// ============ 8. 遗忘层 ============
section('8. 遗忘层与梦境追回');
ok('forgetTick 按比例删除，不全删', () => {
  const { mem } = freshState();
  for (let i = 0; i < 10; i++) {
    mem.state.forgetting.push({ id: 'f' + i, at: clock - (10 + i) * DAY, day: 'x', kind: 'chat', source: 'agent', text: '遗忘' + i, tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock - (10 + i) * DAY, recoverCount: 0 });
  }
  const r = mem.forgetTick(0.20);
  assert.strictEqual(r.removed, 2);
  assert.strictEqual(mem.state.forgetting.length, 8);
});
ok('梦境选材完全随机：活跃层+遗忘层合并池，无深度/次数门槛', () => {
  const { mem } = freshState();
  mem.state.forgetting.push({ id: 'f1', at: clock - 30 * DAY, day: 'x', kind: 'chat', source: 'agent', text: '很久以前的事', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock - 30 * DAY, recoverCount: RECOVER_MAX });
  mem.state.active.push({ id: 'a1', at: clock, day: 'x', kind: 'fact', source: 'agent', text: '今天的事', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock, recoverCount: 0 });
  // rng=()=>0 必取池中第一项（遗忘层，即使次数已达上限也应可被抽中）
  const got = mem.dreamRecall({ rng: () => 0 });
  assert.strictEqual(got.id, 'f1', '次数上限不应再阻挡抽取');
  assert.strictEqual(got.recoverCount, RECOVER_MAX + 1, '仅记账，不做门槛');
  assert.ok(mem.state.active.some((e) => e.id === 'f1'), '遗忘层命中应复活');
});
ok('梦境选材：抽中活跃层条目不走复活、不改层级', () => {
  const { mem } = freshState();
  mem.state.forgetting.push({ id: 'f1', at: clock, day: 'x', kind: 'chat', source: 'agent', text: '遗忘的事', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock, recoverCount: 0 });
  mem.state.active.push({ id: 'a1', at: clock, day: 'x', kind: 'fact', source: 'agent', text: '活跃的事', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock, recoverCount: 0 });
  // rng=()=>0.9999 取池中最后一项（活跃层）
  const got = mem.dreamRecall({ rng: () => 0.9999 });
  assert.strictEqual(got.id, 'a1');
  assert.strictEqual(mem.state.forgetting.length, 1, '遗忘层不应被动');
});
ok('梦境选材排除 pin 与日记（隐私隔离）', () => {
  const { mem } = freshState();
  mem.state.forgetting.push({ id: 'f1', at: clock, day: 'x', kind: 'fact', source: 'agent', text: '一条', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock, pin: true });
  mem.state.active.push({ id: 'j1', at: clock, day: 'x', kind: 'fact', source: 'journal', text: '私密日记', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock });
  assert.strictEqual(mem.dreamRecall({ rng: () => 0 }), null, 'pin 与日记都不应成为梦境素材');
});
ok('复活后重置衰减计时', () => {
  const { mem } = freshState();
  mem.state.forgetting.push({ id: 'f2', at: clock - 9 * DAY, day: 'x', kind: 'chat', source: 'agent', text: '旧事', tags: [], initWeight: 1, halfLife: 24, uses: [], lastUse: clock - 9 * DAY, recoverCount: 0 });
  mem.dreamRecall({ rng: () => 0 });
  assert.strictEqual(mem.state.active[0].lastUse, clock);
});

// ============ 8b. 日记概率触发 ============
section('8b. 日记概率触发与心理活动');
ok('日记默认靠概率，rng 不命中则不写', () => {
  const { mem } = freshState();
  const r = mem.journalWrite({ text: '随便记一句', rng: () => 0.999 });
  assert.strictEqual(r.written, false);
  assert.strictEqual(mem.state.active.length, 0);
});
ok('宿主要求（force）必写，且 p=1', () => {
  const { mem } = freshState();
  const r = mem.journalWrite({ text: '主人让我写的', force: true, rng: () => 0.999 });
  assert.strictEqual(r.written, true);
  assert.strictEqual(r.p, 1);
  assert.strictEqual(r.reason, 'host');
  assert.ok(mem.state.active.some((e) => e.source === 'journal'));
});
ok('心理活动提升触发概率：|valence| 越大 p 越高', () => {
  const { mem } = freshState();
  const calm = mem.journalShouldWrite({ mental: { valence: 0 }, rng: () => 0 });
  const sad = mem.journalShouldWrite({ mental: { valence: -0.8 }, rng: () => 0 });
  assert.ok(sad.p > calm.p, '强烈情绪应更易触发');
  assert.ok(sad.write, 'rng=0 必命中');
});
ok('心理活动赋值进日记 meta 并影响内容权重', () => {
  const { mem } = freshState();
  const mental = { valence: -0.8, label: '难过', sign: -1 };
  const r = mem.journalWrite({ text: '今天很难过', mental, force: true });
  const e = mem.state.active.find((x) => x.id === r.event.id);
  assert.deepStrictEqual(e.meta.mental, { valence: -0.8, label: '难过', sign: -1 });
  const plain = mem.journalWrite({ text: '平静的一天', force: true });
  const e2 = mem.state.active.find((x) => x.id === plain.event.id);
  assert.ok(e.initWeight > e2.initWeight, '情绪越强，日记权重越高');
});
ok('日记写入后仍受隐私隔离：普通检索不召回', () => {
  const { mem } = freshState();
  mem.journalWrite({ text: '今天偷偷哭了一下', force: true });
  const hits = mem.recall('偷偷哭');
  assert.ok(!hits.some((x) => x.source === 'journal'), '日记不该出现在普通检索');
});
ok('日记同步落一份可读文件到 diary/日期.md', () => {
  const { mem, dir } = freshState();
  mem.journalWrite({ text: '写给文件的日记', force: true, mental: { valence: 0.6, label: '满足', sign: 1 } });
  const f = path.join(path.dirname(dir), 'diary', dayKey(clock) + '.md');
  assert.ok(fs.existsSync(f), 'diary 文件应存在');
  const body = fs.readFileSync(f, 'utf8');
  assert.ok(body.includes('写给文件的日记'), '应含日记正文');
  assert.ok(body.includes('满足') && body.includes('宿主要求'), '应含心情与触发方式');
});

// ============ 9. 检索触发与上下文注入 ============
section('9. 检索触发（通路 A）');
ok('指代词触发检索，闲聊挡掉', () => {
  const { mem } = freshState();
  assert.strictEqual(mem.shouldRecall('你还记得上次那只猫吗'), true);
  assert.strictEqual(mem.shouldRecall('我之前说过什么'), true);
  assert.strictEqual(mem.shouldRecall('你好'), false);
  assert.strictEqual(mem.shouldRecall('哈哈哈哈哈'), false);
  assert.strictEqual(mem.shouldRecall('今天天气不错'), false);
});
ok('contextFor 生成注入段落，含"记得的事"', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '主人喜欢橘猫，讨厌下雨', kind: 'strong', at: clock });
  const ctx = mem.contextFor('你还记得我喜欢什么吗', { now: clock });
  assert.ok(ctx.includes('【你记得的事】'));
  assert.ok(ctx.includes('橘猫'));
});
ok('命中不到时退化为记忆目录，且不编造', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '主人喜欢橘猫', kind: 'strong', at: clock });
  const ctx = mem.contextFor('量子色动力学是什么', { now: clock });
  assert.ok(ctx.includes('【记忆目录】'));
  assert.ok(!ctx.includes('【你记得的事】'));
});
ok('固化后的梦境记忆注入时必须带"非真实事件"标注', () => {
  const { mem } = freshState();
  // 8.7 固化窗口：梦境被宿主反复提及 → 存为长期记忆，source 仍为 dream（区别于未固化的纯梦境产物）
  mem.addEvent({ text: '梦里主人中奖了，我一直在旁边蹦', kind: 'chat', source: 'dream', at: clock });
  const ctx = mem.contextFor('你还记得我中奖那次吗', { now: clock });
  assert.ok(ctx.includes('【梦境记录·非真实事件】'), ctx);
  // 未固化的纯梦境产物仍不参与事实检索
  mem.addEvent({ text: '梦见主人变成一只猫', kind: 'dream', source: 'dream', at: clock });
  const r = mem.recall('梦见主人变成一只猫', { now: clock, markUse: false });
  assert.ok(!r.some((x) => x.text.includes('变成一只猫')), '梦境产物不该被召回');
});

// ============ 10. 宿主操作 ============
section('10. 宿主操作与留痕');
ok('销账留痕（禁止静默删除）', () => {
  const { mem } = freshState();
  const evt = mem.addEvent({ text: '主人说过年要一起包饺子', kind: 'strong', at: clock });
  const trace = mem.remove(evt.id, { by: 'host', reason: '说错了' });
  assert.ok(trace);
  assert.strictEqual(trace.by, 'host');
  assert.strictEqual(trace.reason, '说错了');
  assert.strictEqual(mem.state.active.length, 0);
  assert.strictEqual(mem.audits().length, 1);
});
ok('pin 后进入永不遗忘档', () => {
  const { mem } = freshState();
  const evt = mem.addEvent({ text: '永远记住自己叫大肥鱼', kind: 'chat', at: clock });
  mem.pin(evt.id, true, 5);
  const e = mem.state.active.find((x) => x.id === evt.id);
  assert.strictEqual(mem.weightOf({ ...e, halfLife: 1 }, clock + 9999 * HOUR).forgotten, false);
});
ok('list 支持分层与关键词过滤', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '喜欢橘猫', kind: 'chat', at: clock });
  mem.addEvent({ text: '喜欢下雨天', kind: 'chat', at: clock });
  assert.strictEqual(mem.list({ layer: 'active' }).length, 2);
  assert.strictEqual(mem.list({ layer: 'active', q: '橘猫' }).length, 1);
});
ok('stats 反映各层规模', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '喜欢橘猫', kind: 'chat', at: clock });
  const s = mem.stats();
  assert.strictEqual(s.active, 1);
  assert.strictEqual(s.forgetting, 0);
  assert.ok(s.dir.includes('pet-mem-'));
});

// ============ 11. 触发式写权重档 ============
section('11. 触发式写（只写值得记的）');
ok('强记忆词命中 → 高初始权重 / 长半衰', () => {
  const { mem } = freshState();
  const e = mem.addEvent({ text: '记住，我对花生过敏', kind: 'chat', at: clock });
  assert.ok(e.initWeight >= 1.8, 'initWeight=' + e.initWeight);
  assert.ok(e.halfLife >= 720);
});
ok('普通对话 → 低权重', () => {
  const { mem } = freshState();
  const e = mem.addEvent({ text: '嗯嗯好的', kind: 'chat', at: clock });
  assert.ok(e.initWeight < 1);
});
ok('班排表行动 → 最轻档', () => {
  const { mem } = freshState();
  const e = mem.addEvent({ text: '上午课程第2节：听歌', kind: 'action', at: clock });
  assert.strictEqual(e.initWeight, 0.35);
});

// ============ 12. 墓碑机制 / 总库重建（P1-2）============
section('12. 墓碑机制与总库重建');
ok('remove 追加墓碑到总库（raw 可见，常规读取不可见）', () => {
  const { mem, dir } = freshState();
  const e = mem.addEvent({ text: '我对花生过敏', kind: 'strong', at: clock });
  mem.remove(e.id, { reason: '说错了' });
  const d = dayKey(clock);
  const raw = mem.readEvents(d, { includeTombstones: true });
  const normal = mem.readEvents(d);
  assert.ok(raw.some((x) => x.op === 'del' && x.id === e.id), 'raw 应有墓碑');
  assert.ok(!normal.some((x) => x.op === 'del'), '常规读取应过滤墓碑');
  assert.strictEqual(mem.tombstones().get(e.id), clock, 'tombstones() 收集到墓碑');
});
ok('重建时墓碑 id 不复活（核心验收）', () => {
  const { mem } = freshState();
  const keep = mem.addEvent({ text: '我喜欢橘猫', kind: 'chat', at: clock });
  const gone = mem.addEvent({ text: '我对花生过敏', kind: 'strong', at: clock });
  mem.remove(gone.id, { reason: '删掉' });
  // 模拟"活跃层被清空后从总库重建"
  mem.state.active = [];
  const dry = mem.rebuildFromEvents({ dryRun: true });
  assert.strictEqual(dry.tombstones, 1);
  assert.strictEqual(dry.skippedTomb, 1);
  assert.strictEqual(dry.active, 1, '只剩未删的 keep');
  assert.strictEqual(mem.state.active.length, 0, 'dryRun 不改状态');
  const applied = mem.rebuildFromEvents({ dryRun: false });
  assert.strictEqual(applied.applied, true);
  assert.strictEqual(mem.state.active.length, 1);
  assert.strictEqual(mem.state.active[0].id, keep.id, '复活的是 keep');
  assert.ok(!mem.state.active.some((x) => x.id === gone.id), '被删项不复活');
});
ok('重建后 dialogue 不进活跃层，且审计留痕', () => {
  const { mem } = freshState();
  const e = mem.addEvent({ text: '普通记忆', kind: 'chat', at: clock });
  mem.recordDialogue('主人', '小鱼', clock);
  mem.state.active = [];
  const before = mem.audits().length;
  const r = mem.rebuildFromEvents({ dryRun: false });
  assert.strictEqual(r.skippedDialogue, 1, '对话事件被跳过');
  assert.strictEqual(mem.state.active.length, 1);
  assert.strictEqual(mem.state.active[0].id, e.id);
  assert.strictEqual(mem.audits().length, before + 1, '重建写审计');
});
ok('重建保留 bias / formula，不误删白名单', () => {
  const { mem } = freshState();
  mem.addEvent({ text: '记住我喜欢听歌', kind: 'strong', at: clock });
  mem.setBias({ white: ['听歌'], gray: [] });
  const formula = mem.getFormula();
  mem.state.active = [];
  mem.rebuildFromEvents({ dryRun: false });
  assert.ok(mem.state.bias.white.some((x) => x.tag === '听歌'), '白名单保留');
  assert.deepStrictEqual(mem.getFormula(), formula, '公式参数保留');
});

// ============ 汇总 ============
console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(fail === 0 ? 0 : 1);
