'use strict';
const assert = require('node:assert');
const { Persona, TRAITS, labelOf, hashSeed, mulberry32, pickBySeed, nameWeight, weightedPick } = require('./persona');
const { poolFor, comb, SIGNS, ZODIACS, BLOODS } = require('./traits');

const BIRTH = '1998-08-16'; // 初始特质抽取种子（出生日期）
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass += 1; }
  catch (e) { console.log('  ✗ ' + name + '  → ' + e.message); fail += 1; }
}

console.log('\n== 一、二级库（≥2/3 命中）==');
ok('池子 = traits.poolFor 结果，顺序一致', () => {
  const p = new Persona();
  const a = p.poolOf('水瓶', '鼠', 'AB'); // (sign, zodiac, blood)
  const b = poolFor('水瓶', '鼠', 'AB');
  assert.deepStrictEqual(a, b);
});
ok('overlap() 兼容旧参数顺序 (zodiac,blood,sign)', () => {
  const p = new Persona();
  const r = p.overlap('鼠', 'AB', '水瓶');
  assert.deepStrictEqual(r.traits, poolFor('水瓶', '鼠', 'AB'));
  assert.strictEqual(r.degraded, false);
});
ok('576 组合全部 ≥16（9槽组合数>1万）', () => {
  let min = Infinity;
  for (const s of SIGNS) for (const z of ZODIACS) for (const b of BLOODS) {
    const n = poolFor(s, z, b).length;
    assert.ok(comb(n, 9) > 10000, s + '/' + z + '/' + b + ' 仅 ' + n);
    if (n < min) min = n;
  }
  assert.ok(min >= 16, '最小池 ' + min);
});
ok('池内特质都满足命中 ≥2 类', () => {
  const pool = poolFor('狮子', '虎', 'O');
  pool.forEach((id) => {
    const t = TRAITS.find((x) => x.id === id);
    let c = 0;
    if (t.tags.sign.includes('狮子')) c += 1;
    if (t.tags.zodiac.includes('虎')) c += 1;
    if (t.tags.blood.includes('O')) c += 1;
    assert.ok(c >= 2, id + ' 仅命中 ' + c);
  });
});

console.log('\n== 二、出生日期作种子抽取 ==');
ok('同生日同池必得同样 3 个特质（确定性）', () => {
  const mk = () => new Persona().create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', instanceNonce: 'test-nonce' });
  const a = mk(), b = mk();
  assert.deepStrictEqual(a.profile.traits.map((t) => t.id), b.profile.traits.map((t) => t.id));
});
ok('换名字不影响初始特质（姓名不再是初始种子）', () => {
  const ids = (n) => new Persona().create({ name: n, birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', instanceNonce: 'test-nonce' })
    .profile.traits.map((t) => t.id).join(',');
  assert.strictEqual(ids('小蟹'), ids('阿蓝'), '改名字不应改变初始抽取结果');
});
ok('同池不同生日可抽出不同组合', () => {
  const ids = (b) => new Persona().create({ name: '小蟹', birthDate: b, zodiac: '鼠', blood: 'AB', sign: '水瓶' })
    .profile.traits.map((t) => t.id).join(',');
  const set = new Set(['1998-08-16', '2000-01-01', '1990-05-20', '1988-12-03', '2005-07-09'].map(ids));
  assert.ok(set.size > 1, '5 个生日抽出同一组合，种子失效');
});
ok('抽出的 3 个互不重复且都在池内', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const r = p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const ids = r.profile.traits.map((t) => t.id);
  assert.strictEqual(ids.length, 3);
  assert.strictEqual(new Set(ids).size, 3);
  ids.forEach((id) => assert.ok(pool.includes(id), id + ' 不在池内'));
});
ok('种子抽取对池顺序稳定（换池即换结果）', () => {
  const a = pickBySeed(['a', 'b', 'c', 'd', 'e'], 'name', 3);
  const b = pickBySeed(['a', 'b', 'c', 'd', 'e'], 'name', 3);
  assert.deepStrictEqual(a, b);
});
ok('hashSeed 稳定且对不同名字区分', () => {
  assert.strictEqual(hashSeed('小蟹'), hashSeed('小蟹'));
  assert.notStrictEqual(hashSeed('小蟹'), hashSeed('阿蓝'));
});

console.log('\n== 三、槽位与宿主自选 ==');
ok('初始 3+1=4 槽，来源标记正确', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const auto = pickBySeed(pool, BIRTH + ':test-nonce', 3);
  const host = TRAITS.find((t) => pool.includes(t.id) && !auto.includes(t.id));
  const r = p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', hostTrait: host.label, instanceNonce: 'test-nonce' });
  const src = r.profile.traits.map((t) => t.source);
  assert.strictEqual(r.profile.traits.length, 4, JSON.stringify(src));
  assert.deepStrictEqual(src, ['auto', 'auto', 'auto', 'host']);
});
ok('宿主点名池内特质（近义词可解析）', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const target = TRAITS.find((t) => pool.includes(t.id) && !pickBySeed(pool, BIRTH, 3).includes(t.id));
  const syn = target.synonyms[0];
  const r = p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', hostTrait: syn });
  assert.ok(r.profile.traits.some((t) => t.id === target.id), '近义词「' + syn + '」未解析到 ' + target.id);
});
ok('宿主 random = 池内随机（不越池、不重复）', () => {
  const p = new Persona({ rand: () => 0.99 });
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const r = p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', hostTrait: 'random' });
  const host = r.profile.traits.find((t) => t.source === 'host');
  assert.ok(host && pool.includes(host.id));
  assert.strictEqual(new Set(r.profile.traits.map((t) => t.id)).size, 4);
});
ok('池外特质点名被忽略（不越出二级库）', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const outside = TRAITS.find((t) => !pool.includes(t.id));
  const r = p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', hostTrait: outside.label });
  assert.strictEqual(r.profile.traits.length, 3, '池外特质被塞进槽位');
});
ok('宿主不选则只有 3 槽', () => {
  const r = new Persona().create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  assert.strictEqual(r.profile.traits.length, 3);
});
ok('槽位上限 9（MAX_SLOTS）', () => {
  assert.strictEqual(new Persona().MAX_SLOTS, 9);
});
ok('取消潜伏池：档案里没有 latent 字段', () => {
  const r = new Persona().create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  assert.ok(!('latent' in r.profile), '仍存在 latent');
});
ok('二级库固化进档案（origin.pool 非空）', () => {
  const r = new Persona().create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  assert.ok(Array.isArray(r.profile.origin.pool) && r.profile.origin.pool.length >= 16);
  assert.strictEqual(r.profile.origin.poolSize, r.profile.origin.pool.length);
});

console.log('\n== 四、只读与改名 ==');
ok('名字必填（身份字段）', () => {
  const r = new Persona().create({ birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  assert.strictEqual(r.ok, false);
  assert.ok(/名字/.test(r.error));
});
ok('出生日期必填且格式校验（初始种子）', () => {
  const base = { name: '小蟹', zodiac: '鼠', blood: 'AB', sign: '水瓶' };
  const miss = new Persona().create(Object.assign({}, base));
  assert.strictEqual(miss.ok, false);
  assert.ok(/出生日期/.test(miss.error));
  const bad = new Persona().create(Object.assign({}, base, { birthDate: 'abc' }));
  assert.strictEqual(bad.ok, false);
  const ok1 = new Persona().create(Object.assign({}, base, { birthDate: '1998-8-6' }));
  assert.strictEqual(ok1.ok, true);
  assert.strictEqual(ok1.profile.origin.birthDate, '1998-08-06', '日期应标准化为 YYYY-MM-DD');
});
ok('重复生成被拒', () => {
  const p = new Persona();
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const r = p.create({ name: '阿蓝', birthDate: '2000-01-01', zodiac: '牛', blood: 'O', sign: '狮子' });
  assert.strictEqual(r.ok, false);
});
ok('改名只改 identity，不重抽特质', () => {
  const p = new Persona();
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', instanceNonce: 'test-nonce' });
  const before = p.profile.traits.map((t) => t.id).join(',');
  const r = p.setName('阿蓝');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.retrait, false);
  assert.strictEqual(p.profile.identity.name, '阿蓝');
  assert.strictEqual(p.profile.traits.map((t) => t.id).join(','), before);
  assert.ok(p.profile.ledger.some((l) => l.type === 'rename'));
  assert.ok(String(p.profile.origin.seed).startsWith(BIRTH), '初始种子应含出生日期，不随改名变化');
  assert.strictEqual(p.profile.origin.birthDate, BIRTH);
});
ok('空名被拒', () => {
  const p = new Persona();
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  assert.strictEqual(p.setName('  ').ok, false);
});

console.log('\n== 五、检索限定在二级库 ==');
ok('空关键词返回整个二级库', () => {
  const p = new Persona();
  const r = p.search('', '鼠', 'AB', '水瓶');
  assert.strictEqual(r.length, p.poolOf('水瓶', '鼠', 'AB').length);
});
ok('池内特质可按近义词检索到', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const t = TRAITS.find((x) => pool.includes(x.id));
  const r = p.search(t.label, '鼠', 'AB', '水瓶');
  assert.ok(r.includes(t.label), '未检索到 ' + t.label);
});
ok('池外特质检索为空（宿主不能越池）', () => {
  const p = new Persona();
  const pool = p.poolOf('水瓶', '鼠', 'AB');
  const out = TRAITS.find((x) => !pool.includes(x.id) && x.label === '享乐');
  const r = p.search(out ? out.label : '享乐', '鼠', 'AB', '水瓶');
  assert.strictEqual(r.length, 0, JSON.stringify(r));
});

console.log('\n== 六、历史修正（销账）==');
ok('低于阈值不销账', () => {
  const p = new Persona();
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const id = p.profile.traits[0].id;
  p.noteBlockedIntent(id);
  assert.strictEqual(p.shouldRevise(id), false);
  assert.strictEqual(p.revise(id).ok, false);
});
ok('达阈值销账：槽数不减、补位来自二级库、留痕', () => {
  const p = new Persona({ rand: () => 0 });
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const id = p.profile.traits[0].id;
  const pool = p.profile.origin.pool;
  for (let i = 0; i < 3; i += 1) p.noteBlockedIntent(id);
  assert.strictEqual(p.shouldRevise(id), true);
  const before = p.profile.traits.length;
  const r = p.revise(id);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(p.profile.traits.length, before);
  assert.ok(!p.profile.traits.some((t) => t.id === id), '被销特质仍在槽位');
  const added = p.profile.traits[p.profile.traits.length - 1];
  assert.strictEqual(added.source, 'revise');
  assert.ok(pool.includes(added.id), '补位特质不在二级库');
  assert.ok(p.profile.ledger.some((l) => l.type === 'revise'));
  assert.strictEqual(p.profile.counters[id], undefined);
});
ok('候选全被禁 → 保留原特质、不补位、留痕告警（v0.4 §2 兜底）', () => {
  const p = new Persona({ rand: () => 0 });
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const id = p.profile.traits[0].id;
  for (let i = 0; i < 3; i += 1) p.noteBlockedIntent(id);
  const forbidden = p.profile.origin.pool.filter((x) => x !== id);
  const before = p.profile.traits.length;
  const r = p.revise(id, forbidden);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.exhausted, true);
  assert.strictEqual(p.profile.traits.length, before);           // 不再删到半完成态
  assert.ok(p.profile.traits.some((t) => t.id === id), '原特质应保留');
  assert.ok(p.profile.ledger.some((l) => l.detail.includes('保留原特质')));
});
ok('姓名赋权：同名对同特质权重恒定、不同特质权重分化', () => {
  assert.strictEqual(nameWeight('小蟹', 'warm'), nameWeight('小蟹', 'warm'), '权重应确定性可复现');
  const ws = ['warm', 'calm', 'lively', 'curious'].map((t) => nameWeight('小蟹', t));
  assert.ok(ws.every((w) => w >= 0.4 && w <= 2.8), '权重应落在 [0.4,2.8]');
  assert.strictEqual(new Set(ws).size, ws.length, '不同特质应分到不同权重（偏重的前提）');
});
ok('姓名赋权：不同姓名改变同一特质的权重', () => {
  const t = 'optimistic';
  assert.notStrictEqual(nameWeight('小蟹', t), nameWeight('阿蓝', t), '换名应改变权重');
});
ok('成长补位按姓名加权：高亲和特质被抽中的频率显著更高', () => {
  const cand = ['warm', 'calm', 'lively', 'curious', 'patient'];
  const name = '小蟹';
  const ranked = cand.slice().sort((a, b) => nameWeight(name, b) - nameWeight(name, a));
  const rnd = mulberry32(20261122); // 固定序列，测试可复现
  const cnt = {};
  cand.forEach((c) => { cnt[c] = 0; });
  for (let i = 0; i < 6000; i += 1) cnt[weightedPick(cand, name, rnd)] += 1;
  assert.ok(cnt[ranked[0]] > cnt[ranked[ranked.length - 1]] * 1.3,
    '最高权重应明显比最低权重更常被选中：' + JSON.stringify(cnt));
});
ok('成长补位留痕含姓名与亲和权重', () => {
  const p = new Persona();
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶' });
  const id = p.profile.traits[0].id;
  for (let i = 0; i < 3; i += 1) p.noteBlockedIntent(id);
  const r = p.revise(id);
  assert.strictEqual(typeof r.weight, 'number', '应返回本次抽取的亲和权重');
  assert.ok(p.profile.ledger.some((l) => l.detail.includes('加权补入') && l.detail.includes('小蟹')));
});
ok('销账后补位不会重复占用同一特质', () => {
  const p = new Persona({ rand: () => 0.5 });
  p.create({ name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶', hostTrait: 'random' });
  const id = p.profile.traits[1].id;
  for (let i = 0; i < 3; i += 1) p.noteBlockedIntent(id);
  p.revise(id);
  const ids = p.profile.traits.map((t) => t.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});

console.log('\n== 七、人格注入 ==');
ok('systemLine 含名字/特质/风格/基调与自我保持约束', () => {
  const p = new Persona();
  p.create({
    name: '小蟹', birthDate: BIRTH, zodiac: '鼠', blood: 'AB', sign: '水瓶',
    modelResult: '{"style":"短句、爱反问","tone":"平静偏愉悦"}',
  });
  const line = p.systemLine();
  assert.ok(line.includes('小蟹'));
  assert.ok(line.includes(labelOf(p.profile.traits[0].id)));
  assert.ok(line.includes('短句、爱反问'));
  assert.ok(line.includes('平静偏愉悦'));
  assert.ok(line.includes('不要自我改写'));
});
ok('未生成档案时 systemLine 为空串', () => {
  assert.strictEqual(new Persona().systemLine(), '');
});
ok('模型输出解析容错（代码块 / 缺字段）', () => {
  const p = new Persona();
  assert.deepStrictEqual(p.parseModelResult('```json\n{"style":"短句","tone":"平和"}\n```'), { style: '短句', tone: '平和' });
  assert.strictEqual(p.parseModelResult('乱七八糟'), null);
  assert.strictEqual(p.parseModelResult('{"traits":["温和"]}'), null, '只给 traits 应视为无效');
});

console.log('\n' + (fail === 0 ? '全部通过' : '失败 ' + fail + ' 项') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exitCode = fail === 0 ? 0 : 1;
