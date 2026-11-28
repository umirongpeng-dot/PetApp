'use strict';
/**
 * V1.0 全场景功能测试（真调用链，不 grep 源码代替功能验证）
 * ------------------------------------------------------------
 * 纪律：
 *  - 只新建本文件，不改生产代码；所有数据写入 os.tmpdir() 的隔离目录。
 *  - 每个场景真实 require 模块并调用函数；静态契约仅在"渲染层/配置白名单"
 *    这类无法在 Node 里加载的浏览器/主进程代码上使用。
 *  - 断言全部基于 node 原生 assert；FAIL 输出模块/复现步骤/实际值/期望值。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const req = (rel) => require(path.join(ROOT, rel));
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const failures = [];
const TMP = [];
function tmp(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v1-scen-' + tag + '-'));
  TMP.push(d);
  return d;
}
const fmt = (v) => {
  let s;
  try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (_) { s = String(v); }
  if (s == null) s = String(v);
  return s.length > 300 ? s.slice(0, 300) + '…' : s;
};

// 原生 assert 包装：补 actual/expected，保证每条 FAIL 都能打印四要素。
function eq(actual, expected, msg) {
  try { assert.deepStrictEqual(actual, expected, msg); }
  catch (e) { e.actual = actual; e.expected = expected; throw e; }
}
function okv(actual, msg, expected = '真值 / 符合条件') {
  try { assert.ok(actual, msg); }
  catch (e) { e.actual = actual; e.expected = expected; throw e; }
}
function gt(actual, base, msg) {
  try { assert.ok(actual > base, msg); }
  catch (e) { e.actual = actual; e.expected = '> ' + base; throw e; }
}
function lt(actual, base, msg) {
  try { assert.ok(actual < base, msg); }
  catch (e) { e.actual = actual; e.expected = '< ' + base; throw e; }
}
function near(actual, target, tol, msg) {
  try { assert.ok(Math.abs(actual - target) <= tol, msg); }
  catch (e) { e.actual = actual; e.expected = target + ' ±' + tol; throw e; }
}

function report(group, mod, name, steps, e) {
  fail++;
  const hasA = e && Object.prototype.hasOwnProperty.call(e, 'actual');
  const hasE = e && Object.prototype.hasOwnProperty.call(e, 'expected');
  const line = `[${group}] ${name}`;
  failures.push(line);
  console.log('FAIL ' + line);
  console.log('  模块: ' + mod);
  console.log('  复现步骤: ' + steps);
  console.log('  实际值: ' + fmt(hasA ? e.actual : (e && e.message)));
  console.log('  期望值: ' + fmt(hasE ? e.expected : '断言通过（无异常）'));
  console.log('  错误: ' + fmt(e && e.message || e));
}
function t(group, mod, name, steps, fn) {
  try { fn(); pass++; console.log('PASS [' + group + '] ' + name); }
  catch (e) { report(group, mod, name, steps, e); }
}
async function ta(group, mod, name, steps, fn) {
  try { await fn(); pass++; console.log('PASS [' + group + '] ' + name); }
  catch (e) { report(group, mod, name, steps, e); }
}

(async () => {
  // =====================================================================
  console.log('\n=== 1. Memory 生命周期 ===');
  {
    const M = req('brain/memory');
    const mk = (dir) => new M.Memory({ dir });

    t('1 Memory', 'brain/memory.js', 'weekKey 同周一致 / 跨周不同',
      'weekKey(2026-11-23 周一) 与 weekKey(2026-11-29 周日) 同档；与下周一(11-30) 不同档',
      () => {
        const a = M.weekKey(Date.parse('2026-11-23T10:00:00'));
        const b = M.weekKey(Date.parse('2026-11-29T10:00:00'));
        const c = M.weekKey(Date.parse('2026-11-30T10:00:00'));
        eq(a, b, '同一 ISO 周应同档');
        okv(a !== c, '相邻周不应同档，实际 ' + a + '/' + c, '不同档');
      });

    const d1 = tmp('mem-basic');
    const m = mk(d1);
    const ev = m.addEvent({ text: '摩卡咖啡很好喝', kind: 'fact', source: 'host', tags: ['咖啡', '摩卡'] });
    t('1 Memory', 'brain/memory.js', 'addEvent→recall 真实命中',
      'addEvent({text:"摩卡咖啡很好喝"}) 后 recall("摩卡咖啡") 应命中该条',
      () => {
        okv(ev && ev.id, 'addEvent 应返回带 id 的事件', '返回事件对象');
        const hits = m.recall('摩卡咖啡', { k: 3 });
        gt(hits.length, 0, 'recall 应非空');
        eq(hits[0].text, ev.text, '首位应是刚写入的事件');
      });

    const d2 = tmp('mem-neg');
    const mn = mk(d2);
    t('1 Memory', 'brain/memory.js', '负权重不召回',
      '写入半衰期 0.01h 的 90 天前事件 → 直接落遗忘层，weightOf.forgotten=true 且 recall 返回 0 条',
      () => {
        const old = Date.now() - 90 * 24 * 3600 * 1000;
        mn.addEvent({ text: '量子香蕉实验记录', kind: 'fact', source: 'host', at: old, initWeight: 1, halfLife: 0.01 });
        const ent = mn.state.forgetting.find((x) => x.text.includes('量子香蕉'));
        okv(ent, '事件应直接落入遗忘层', '找到该条');
        const w = mn.weightOf(ent, Date.now());
        eq(w.forgotten, true, '应判定为已遗忘');
        eq(mn.recall('量子香蕉', { k: 3 }).length, 0, '负权重不应进入召回结果');
      });

    const d3 = tmp('mem-pack');
    const mp = mk(d3);
    const t0 = Date.now() - 5 * 24 * 3600 * 1000;
    mp.addEvent({ text: '远古约定的石头甲', kind: 'pact', source: 'host', at: t0, halfLife: 0.5 });
    mp.addEvent({ text: '远古约定的石头乙', kind: 'pact', source: 'host', at: t0 + 1000, halfLife: 0.5 });
    const day = M.dayKey(t0);
    const packed = mp.packDay(day);
    t('1 Memory', 'brain/memory.js', 'packDay → 遗忘层',
      'packDay(5 天前的 dayKey) 后低权重条目应落入 forgetting 层',
      () => {
        eq(packed.day, day);
        gt(mp.state.forgetting.length, 0, '遗忘层应非空');
      });
    t('1 Memory', 'brain/memory.js', 'dreamRecall 唯一复活通道',
      'dreamRecall({rng:()=>0}) 应从遗忘层抽中并移回活跃层，recoverCount +1',
      () => {
        const before = mp.state.forgetting.length;
        const picked = mp.dreamRecall({ rng: () => 0 });
        okv(picked && picked.text.includes('远古约定'), '应抽中遗忘层条目', '命中远古约定');
        lt(mp.state.forgetting.length, before, '遗忘层应减少');
        eq(picked.recoverCount, 1, 'recoverCount 应加 1');
        okv(mp.state.active.some((x) => x.id === picked.id), '应回到活跃层', '在活跃层');
      });
    t('1 Memory', 'brain/memory.js', 'forgetTick 按比例删除',
      'forgetTick(1) 应删除遗忘层剩余条目并返回 removed>0',
      () => {
        const r = mp.forgetTick(1);
        gt(r.removed, 0, '应删掉至少一条');
        eq(r.left, mp.state.forgetting.length, 'left 应等于剩余条数');
      });

    const d4 = tmp('mem-journal');
    const mj = mk(d4);
    const jr = mj.journalWrite({
      text: '今天心情不错，写进了私人日记',
      mental: { valence: 0.8, label: '开心', sign: 1 }, force: true, rng: () => 0.99,
    });
    t('1 Memory', 'brain/memory.js', 'journalWrite 隐私隔离',
      'force 写日记 → written=true；普通 recall 查不到，allowJournal:true 才查得到',
      () => {
        eq(jr.written, true, 'force 必写');
        eq(jr.event.source, 'journal', 'source 应为 journal');
        eq(mj.recall('私人日记', { k: 3 }).length, 0, '默认不召回日记');
        gt(mj.recall('私人日记', { k: 3, allowJournal: true }).length, 0, '显式允许后应召回');
      });

    const d5 = tmp('mem-bias');
    const mb = mk(d5);
    mb.addEvent({ text: '白名单测试条目', kind: 'fact', source: 'host', tags: ['白名单测试'] });
    mb.addEvent({ text: '灰名单测试条目', kind: 'fact', source: 'host', tags: ['灰名单测试'] });
    mb.setBias({ white: [{ tag: '白名单测试' }], gray: [{ tag: '灰名单测试' }] });
    t('1 Memory', 'brain/memory.js', 'bias white / grey 双向加权',
      'setBias 后 biasOf(含白名单 tag)>0、biasOf(含灰名单 tag)<0',
      () => {
        const w = mb.state.active.find((x) => x.text.includes('白名单测试'));
        const g = mb.state.active.find((x) => x.text.includes('灰名单测试'));
        gt(mb.biasOf(w), 0, '白名单应为正偏置');
        lt(mb.biasOf(g), 0, '灰名单应为负偏置');
      });

    const d6 = tmp('mem-flush');
    const mf = mk(d6);
    mf.addEvent({ text: '节流测试关键词', kind: 'fact', source: 'host', at: Date.now() - 60000 });
    const statePath = path.join(d6, 'state.json');
    const beforeRaw = fs.readFileSync(statePath, 'utf8');
    mf.recall('节流测试', { k: 1 });
    const midRaw = fs.readFileSync(statePath, 'utf8');
    const flushed = mf.flushPending();
    const afterRaw = fs.readFileSync(statePath, 'utf8');
    t('1 Memory', 'brain/memory.js', 'markUse 节流 → flushPending 落盘',
      '首次 recall 只改内存并标脏（磁盘不变）；flushPending 后磁盘变化且 _dirty 复位',
      () => {
        eq(midRaw, beforeRaw, '节流期内不应写盘');
        eq(flushed, true, 'flushPending 应返回 true');
        okv(afterRaw !== beforeRaw, 'flush 后磁盘内容应变化', '内容已更新');
        eq(mf._dirty, false, 'flush 后应清脏');
      });
  }

  // =====================================================================
  console.log('\n=== 2. Affect / Mental ===');
  {
    const A = req('brain/affect');
    t('2 Affect', 'brain/affect.js', '否定词 valence 翻转 + 最长匹配',
      'matchWords("我不喜欢这个") 含 sign=-1 且不再命中子串"喜欢"；肯定句 sign=+1',
      () => {
        const neg = A.matchWords('我不喜欢这个');
        const pos = A.matchWords('我喜欢这个');
        okv(neg.some((h) => h.sign < 0), '否定句应有负号命中', '存在 sign<0');
        okv(neg.every((h) => h.word !== '喜欢'), '"不喜欢"应屏蔽子串"喜欢"', '无独立"喜欢"命中');
        okv(pos.length > 0 && pos.every((h) => h.sign > 0), '肯定句应全为正', '全 sign>0');
      });

    t('2 Affect', 'brain/affect.js', 'valenceFromRows 加权与零分母',
      '正/负 mood 行加权平均；weight<=0 忽略；空数组返回 0',
      () => {
        const pos = A.valenceFromRows([{ text: '我很开心', weight: 1 }]);
        const neg = A.valenceFromRows([{ text: '我很难过', weight: 1 }]);
        gt(pos, 0, '正情绪 valence>0');
        lt(neg, 0, '负情绪 valence<0');
        eq(A.valenceFromRows([]), 0, '空输入应为 0');
        eq(A.valenceFromRows([{ text: '我很开心', weight: -1 }, { text: '我很难过', weight: 0 }]), 0, '非正权重不参与');
      });

    const ME = req('brain/mental');
    const t0 = Date.now();
    const r1 = ME.step({ role: 'host', text: '你真棒，我好喜欢你', now: t0 });
    t('2 Mental', 'brain/mental.js', 'mental.step 归属判定 + 标签封闭',
      '夸奖句 → directed 且 valence>0；label 必须在封闭枚举内',
      () => {
        eq(r1.appraisal.kind, 'directed', '夸奖应判 directed');
        gt(r1.state.valence, 0, 'valence 应为正');
        okv(ME.LABELS.includes(r1.state.label), '标签应封闭', 'LABELS 之一');
      });
    t('2 Mental', 'brain/mental.js', 'topic 句不改心情 + 衰减回归',
      '疑问句 "你讨厌什么？" → kind=topic 且 valence 基本不变；6h 后衰减过半',
      () => {
        const r2 = ME.step({ role: 'host', text: '你讨厌什么？', prev: r1.state, now: t0 + 1000 });
        eq(r2.appraisal.kind, 'topic', '疑问句应为 topic');
        lt(Math.abs(r2.state.valence - r1.state.valence), 0.01, '话题不应翻动 valence');
        const r3 = ME.step({ role: 'host', text: '', prev: r1.state, now: t0 + 6 * 3600 * 1000 });
        lt(Math.abs(r3.state.valence), Math.abs(r1.state.valence) / 2, '6h 后应衰减过半');
      });

    const AV = req('brain/arousalV2');
    t('2 Arousal', 'brain/arousalV2.js', 'decay 收敛到静息唤醒',
      '高唤醒 A=0.95 经 24h 衰减应回到 AROUSAL_BASE；正交探针为真',
      () => {
        const base = AV.AROUSAL_BASE;
        const hi = AV.fromSignals({ novelty: 1, urgency: 1, startle: 1 });
        gt(hi, base, '多信号应抬高唤醒');
        lt(hi, 1.0001, '唤醒应不超过 1');
        const dec = AV.decay({ arousal: 0.95, at: t0 }, t0 + 24 * 3600 * 1000);
        near(dec, base, 0.01, '24h 后应收敛到静息值');
        eq(AV.independenceProbe(0.2).orthogonal, true, '同 V 不同信号 A 应不同');
      });

    const SA = req('brain/salience');
    t('2 Salience', 'brain/salience.js', 'novelty 通道 + nextOpen 迟滞',
      'novelty=1 的 salience 大于 novelty=0；进入阈值 1.0、退出阈值 0.9',
      () => {
        const a = SA.computeSalience({ boredom: 0, valence: 0, novelty: 0 });
        const b = SA.computeSalience({ boredom: 0, valence: 0, novelty: 1 });
        gt(b.value, a.value, '新奇通道应抬分');
        eq(b.parts.novel, SA.NOVELTY_WEIGHT, 'novel 分量应等于权重');
        eq(SA.nextOpen(false, 0.99), false, '未开时 0.99 不开');
        eq(SA.nextOpen(false, 1.0), true, '未开时 1.0 开');
        eq(SA.nextOpen(true, 0.91), true, '已开时 0.91 保持');
        eq(SA.nextOpen(true, 0.89), false, '已开时 0.89 关闭');
      });

    const IN = req('brain/insula');
    t('2 Insula', 'brain/insula.js', 'boredom / energy / whisperIntervalSec',
      '死区内 boredom 不涨、3h 后上涨；清醒精力随下降；话多特质缩短碎碎念周期',
      () => {
        const p = IN.paramsFor([]);
        const b0 = IN.boredomAt(t0, t0, p);
        const b3 = IN.boredomAt(t0 + 3 * 3600 * 1000, t0, p);
        eq(b0.inDeadzone, true, '刚互动应处于死区');
        eq(b3.inDeadzone, false, '3h 后应离开死区');
        gt(b3.value, b0.value, ' boredom 应上涨');
        const w0 = IN.energyAt(Date.parse('2026-11-26T07:00:00'));
        const w12 = IN.energyAt(Date.parse('2026-11-26T12:00:00'));
        const w23 = IN.energyAt(Date.parse('2026-11-26T23:30:00'));
        gt(w0.value, w12.value, '起床时精力更高');
        lt(w23.value, w12.value, '入睡后精力更低');
        const q0 = IN.whisperIntervalSec([]);
        const qt = IN.whisperIntervalSec(['talkative', 'humorous']);
        lt(qt, q0, '话多特质应缩短周期');
        okv(q0 >= 60 && q0 <= 1800, '周期应钳在 [60,1800]', '范围内');
      });
  }

  // =====================================================================
  console.log('\n=== 3. Persona / Growth ===');
  {
    const P = req('brain/persona');
    const GA = req('brain/growthAffinity');
    const EV = req('brain/evolve');
    const PC = req('brain/personConfig');
    const birth = { birthDate: '2000-01-01', zodiac: '鼠', blood: 'AB', sign: '水瓶' };
    const mk = () => new P.Persona({ now: () => Date.now(), rand: () => 0.5, reviseThreshold: 2 });
    const p = mk();
    const cr = p.create(Object.assign({ name: '小雨', instanceNonce: 'v1sc-1', expandDerived: false }, birth));
    t('3 Persona', 'brain/persona.js', 'create → setName → noteBlockedIntent → shouldRevise',
      'create 成功 → 改名不重抽 → 两次 noteBlockedIntent 后达到 reviseThreshold',
      () => {
        eq(cr.ok, true, 'create 应成功');
        const before = p.profile.traits.map((x) => x.id).join(',');
        eq(p.setName('小满').name, '小满', '改名生效');
        eq(p.profile.traits.map((x) => x.id).join(','), before, '改名不重抽特质');
        const tid = p.profile.traits[0].id;
        p.noteBlockedIntent(tid);
        eq(p.shouldRevise(tid), false, '一次未达阈值');
        p.noteBlockedIntent(tid);
        eq(p.shouldRevise(tid), true, '两次达到阈值');
      });
    t('3 Persona', 'brain/persona.js', 'replaceTrait 从池内补位',
      '对槽内特质 replaceTrait → ok=true 且旧 id 不在槽内',
      () => {
        const tid = p.profile.traits[0].id;
        const r = p.replaceTrait(tid);
        eq(r.ok, true, '替换应成功');
        okv(!p.profile.traits.some((x) => x.id === tid), '旧特质应离槽', '已移除');
      });

    const p2 = mk();
    p2.create(Object.assign({ name: '小雪', instanceNonce: 'v1sc-2', expandDerived: false }, birth));
    t('3 Persona', 'brain/persona.js', 'applyBig5Delta 日上限 + 稳态',
      '同一轴连续申请大 Δ：前几次 ok，超过 DAILY_CAP 后 ok=false 且 reason 含"当日"',
      () => {
        eq(p2.profile.big5.O, PC.DEFAULT_BIG5.O, '初值应为默认');
        const res = [];
        for (let i = 0; i < 6; i++) res.push(p2.applyBig5Delta({ axis: 'O', delta: 1, salience: 1, evidence: 'v1sc' }));
        eq(res[0].ok, true, '首次应成功');
        gt(res[0].after, res[0].before, '应产生正向增量');
        const rejected = res.find((x) => x.ok === false);
        okv(rejected, '应触发日上限拒绝', '存在 ok:false');
        okv(/当日/.test(rejected.reason), 'reason 应说明日上限', '含"当日"');
        const big5 = p2.profile.big5.O;
        okv(big5 >= PC.W_MIN && big5 <= PC.W_MAX, '应钳在 [0,1]', '范围内');
      });

    const g = GA.gains([{ label: '开心', at: Date.now(), intensity: 1 }], Date.now());
    t('3 Growth', 'brain/growthAffinity.js', 'gains → queueFromGains 只投对立极',
      '开心行产生 sociability 正增益 → pendingReplace 只含对立极 taciturn，不含正极 talkative',
      () => {
        eq(g.ok, true, 'gains 应成功');
        gt(g.gains.sociability, 0, 'sociability 增益应为正');
        const pg = mk();
        pg.create(Object.assign({ name: '小冰', instanceNonce: 'v1sc-3', expandDerived: false }, birth));
        const prof = pg.profile;
        prof.traits = [{ id: 'taciturn', source: 'host', addedAt: Date.now() }];
        prof.origin.pool = ['taciturn', 'talkative', 'calm', 'restless'];
        const q = GA.queueFromGains(prof, { ok: true, gains: { sociability: 0.5 } }, { now: Date.now() });
        eq(q.queued, ['taciturn'], '只应投对立极');
        eq(prof.pendingReplace.talkative, undefined, '不应投正极');
        eq(GA.AXIS_OPPOSITE.sociability, 'taciturn', '对立极映射固定');
      });

    t('3 Growth', 'brain/evolve.js', 'conflictsOf → revisePending',
      'conflictsOf(chat 技能) 含 talkative；duty 不触发；revisePending 真替换待换特质',
      () => {
        const c = EV.conflictsOf({ skillId: 'chat' });
        okv(c.includes('talkative'), 'chat 技能冲突应含 talkative', '包含');
        eq(EV.conflictsOf({ kind: 'duty', skillId: 'chat' }).length, 0, '硬义务不触发');
        const pe = mk();
        pe.create(Object.assign({ name: '小雷', instanceNonce: 'v1sc-4', expandDerived: false }, birth));
        const tid = pe.profile.traits[0].id;
        pe.profile.pendingReplace = { [tid]: { status: 'pending', reason: 'v1sc' } };
        const out = EV.revisePending(pe.profile, { persona: pe });
        eq(out.revised.length, 1, '应完成一次替换');
        okv(!pe.profile.traits.some((x) => x.id === tid), '旧特质应离槽', '已移除');
      });
  }

  // =====================================================================
  console.log('\n=== 4. Relations / Anim ===');
  {
    const dr = tmp('relations');
    const R = req('brain/relations');
    const now = Date.now();
    R.open({ aboutKey: 'topic:咖啡', who: 'host', valence: 0.6, brainId: 'b1', at: now }, dr);
    const v1 = R.view({ dir: dr, now, brainId: 'b1' });
    t('4 Relations', 'brain/relations.js', 'open → unresponded +1',
      'open 带 aboutKey 后 view.unresponded=1、pendingCount=1',
      () => {
        eq(v1.unresponded, 1, '未接住计数应为 1');
        eq(v1.pendingCount, 1, '待办应为 1');
      });
    R.interaction({ aboutKey: 'topic:咖啡', who: 'host', valence: 0.6, brainId: 'b1', at: now + 1000 }, dr);
    const v2 = R.view({ dir: dr, now: now + 1000, brainId: 'b1' });
    t('4 Relations', 'brain/relations.js', 'interaction(aboutKey) → unresponded -1',
      '带 aboutKey 的 interaction 应把 unresponded 降为 0',
      () => { eq(v2.unresponded, 0, '应归零'); });
    R.close({ aboutKey: 'topic:咖啡', brainId: 'b1', at: now + 2000 }, dr);
    const v3 = R.view({ dir: dr, now: now + 2000, brainId: 'b1' });
    t('4 Relations', 'brain/relations.js', 'close → view 清挂账',
      'closure 后 pendingCount=0，M.about=null',
      () => {
        eq(v3.pendingCount, 0, '挂账应清空');
        eq(v3.M.about, null, 'about 应为空');
      });

    const webm = fs.readdirSync(path.join(ROOT, 'assets', 'webm'))
      .filter((f) => f.endsWith('.webm')).map((f) => f.replace(/\.webm$/, ''));
    okv(webm.length > 0, 'assets/webm 应有真实 webm 文件', '非空');

    const AH = req('brain/animHistory');
    AH.record({ name: webm[0], label: '开心', V: 0.8, A: 0.6, brainId: 'b1', at: now }, dr);
    const H = AH.histogram({ dir: dr, brainId: 'b1', now });
    AH.clear({ brainId: 'b1', at: now + 100 }, dr);
    t('4 AnimHistory', 'brain/animHistory.js', 'record → histogram → reset 墓碑',
      'record 后 histogram[开心][name]>0；clear 只追加 reset 墓碑，旧行仍在（append-only）',
      () => {
        gt(H['开心'][webm[0]], 0, '直方图应有计数');
        const rows = AH.readEvents(dr);
        okv(rows.some((x) => x.op === 'reset'), '应存在 reset 墓碑', '存在');
        okv(rows.some((x) => x.op === 'play'), '旧 play 行不应物理删除', '仍存在');
      });

    const EX = req('brain/expression');
    const er = EX.compute({
      animations: webm.slice(0, 8).map((n) => ({ name: n, cat: 'misc', base: 1, vCenter: 0.3, aCenter: 0.6 })),
      E: { V: 0.6, A: 0.6, label: '开心', intensity: 0.8 },
      S_in: {}, S_out: {}, T: {}, I: {}, H: {}, recent: [], pickTick: 10, lastCatAt: {},
      now, seed: 'v1sc-expr',
    });
    t('4 Expression', 'brain/expression.js', 'expression.compute 概率归一 + 降级五态',
      'compute 非降级、probs 和≈1、chosen 在 probs 中；degradeCases 全真',
      () => {
        eq(er.degraded, false, '不应降级');
        const sum = Object.values(er.probs).reduce((a, b) => a + b, 0);
        near(sum, 1, 1e-6, '概率和应为 1');
        okv(Object.prototype.hasOwnProperty.call(er.probs, er.chosen), 'chosen 应在 probs 中', '存在');
        eq(EX.degradeCases(), true, '五态降级应全部成立');
      });

    const POL = req('brain/expressionPolicy87');
    const pr = POL.refine({ probs: er.probs, chosen: er.chosen, recent: [], catalog: { meta: {} }, seed: 'v1sc-pol', now });
    t('4 Policy87', 'brain/expressionPolicy87.js', 'refine 默认不改 chosen 且归一',
      '默认 enableTransition=false → chosen87=chosen；probs87 总和≈1',
      () => {
        eq(pr.ok, true, 'refine 应成功');
        eq(pr.chosen87, er.chosen, '默认不改选择');
        const sum = Object.values(pr.probs87).reduce((a, b) => a + b, 0);
        near(sum, 1, 0.005, 'probs87 总和应≈1');
      });

    const SEL = req('brain/animSelect');
    const meta = req('brain/anims.meta');
    const s1 = SEL.select({
      realNames: webm, meta, brainId: 'b1', dir: dr, now, seed: 'v1sc-sel-ok',
      E: { V: 0.8, A: 0.6, label: '开心', intensity: 0.8 },
      I: { boredom: 0.5, energy: 0.8, gateOpen: true }, H: {},
    });
    t('4 AnimSelect', 'brain/animSelect.js', 'select 用真实 webm 文件名成功',
      'select({realNames: assets/webm 实存名}) → mode=active 且 chosen ∈ realNames',
      () => {
        eq(s1.degraded, false, '不应降级');
        okv(webm.includes(s1.chosen), 'chosen 必须是真实文件名', '在 realNames 中');
      });
    const s2 = SEL.select({ realNames: [], meta, E: { V: 0, A: 0.3 }, dir: dr });
    t('4 AnimSelect', 'brain/animSelect.js', 'select 无实存动画 degraded 回退',
      'realNames=[] → degraded=true、chosen=null',
      () => {
        eq(s2.degraded, true, '应降级');
        eq(s2.chosen, null, 'chosen 应为空');
      });
  }

  // =====================================================================
  console.log('\n=== 5. Concept 全链 ===');
  {
    const LED = req('brain/concept/ledger');
    const SET = req('brain/concept/settle');
    const REV = req('brain/concept/revision');
    const RV = req('brain/concept/review');
    const S = req('brain/concept/safety');
    const MC = req('brain/concept/modelChannel');
    const d = tmp('concept');
    const now = Date.now();
    const a = LED.append(d, 'answer', { qId: 'q1', decision: 'approved' });
    const c = LED.append(d, 'cluster', { decision: 'approved' });
    const m = LED.append(d, 'adopt', { decision: 'approved' });
    t('5 Concept', 'brain/concept/ledger.js', 'ledger 跨账全局单调',
      'answer/cluster/adopt 三次 append 的 baseVersion 应为 1,2,3',
      () => { eq([a.baseVersion, c.baseVersion, m.baseVersion], [1, 2, 3], '应全局单调'); });

    const s0 = SET.settle(d, { now });
    t('5 Concept', 'brain/concept/settle.js', 'settle 默认 ENABLED-REQUIRED',
      '无 enabledAt 且无 conceptEnabledAt.txt → reason=ENABLED-REQUIRED、proposals=[]',
      () => {
        eq(s0.reason, 'ENABLED-REQUIRED', '应显式退出');
        eq(s0.proposals, [], '不应产出提案');
      });
    fs.writeFileSync(path.join(d, 'conceptEnabledAt.txt'), String(now - 1000) + '\n');
    const s1 = SET.settle(d, { now });
    t('5 Concept', 'brain/concept/settle.js', 'settle 手动 enabledAt 生效',
      '写入合法 conceptEnabledAt.txt 后 settle → ok=true',
      () => { eq(s1.ok, true, '应放行'); });

    const pf = path.join(d, 'conceptProposals.jsonl');
    const baseProp = (id, concept) => ({
      id, concept, conceptKey: 'K1', positive: ['红', '圆'], negative: [], confidence: 0.8,
      evidenceIds: ['e1'], enabledAt: 1, namedBy: 'system', answerCount: 0,
      contradictionCount: 0, schemaVersion: 3,
    });
    fs.appendFileSync(pf, JSON.stringify(baseProp('p1', '红圆类')) + '\n');
    const rv1 = RV.review(d, 'p1', 'approved', 'host');
    fs.appendFileSync(pf, JSON.stringify(baseProp('p2', '红圆类·新')) + '\n');
    const rv2 = RV.review(d, 'p2', 'approved', 'host');
    t('5 Concept', 'brain/concept/review.js', 'review approved → 旧版自动 supersede',
      '连续 approve 同 conceptKey 的两个版本 → p1 被 supersede，approved() 只返回 p2',
      () => {
        eq(rv1.ok, true, 'p1 审阅应成功');
        eq(rv2.ok, true, 'p2 审阅应成功');
        eq(REV.isSuperseded(d, 'p1'), true, '旧版应被标 supersededBy');
        eq(RV.approved(d).map((x) => x.id), ['p2'], 'approved 应过滤旧版');
      });
    t('5 Concept', 'brain/concept/revision.js', 'revision supersede → current 过滤旧版',
      'REV.supersede(p2) 后 current(K1) 应返回 null；includeSuperseded 仍可读',
      () => {
        eq(REV.current(d, 'K1').id, 'p2', '当前版本应为 p2');
        REV.supersede(d, 'p2', 'p3', 'v1sc replace');
        eq(REV.current(d, 'K1'), null, '全部被 supersede 后应无当前版本');
        const all = REV.current(d, 'K1', { includeSuperseded: true });
        okv(all && all.id === 'p2', '审计视图应仍可见旧行', 'includeSuperseded 返回旧行');
      });

    t('5 Concept', 'brain/concept/safety.js', '出站白名单拒原文 / 额外键',
      'proposal 带 text 额外键 → payload-contract-violation；长原文 cues → hasRawText=true',
      () => {
        eq(S.assertOutboundPayload({ positive: ['a'], negative: [], confidence: 0.6, text: '原文' }, 'proposal').reason,
          'payload-contract-violation', '额外键应拒绝');
        eq(S.hasRawText({ cues: ['用户说了一段很长的原始对话内容文字用于出站测试'] }), true, '原文应识别');
        eq(S.proposalToModel({ positive: ['a'], confidence: 0.8, evidenceIds: ['e1'], days: 2 }).ok, false, '缺 negative 应拒绝');
      });

    const dm = tmp('modelchan');
    const day = MC.dayKey(now);
    const cfg = { enabled: true, callsBudget: 2, timeoutMs: 200, minConfidence: 0.5 };
    const tp = path.join(dm, 'modelTrace.jsonl');
    fs.writeFileSync(tp, [0, 1].map((i) => JSON.stringify({ traceId: 't' + i, day, outbound: true })).join('\n') + '\n');
    const allowed = MC.outboundAllowed(cfg, dm, now);
    fs.appendFileSync(tp, '{"broken"\n');
    const corrupt = MC.outboundAllowed(cfg, dm, now);
    t('5 ModelChannel', 'brain/concept/modelChannel.js', '预算耗尽 + 坏行阻断',
      '2 条 outbound trace + budget=2 → budget-exhausted；追加坏行 → trace-corrupt',
      () => {
        eq(allowed.reason, 'budget-exhausted', '预算应耗尽');
        eq(corrupt.reason, 'trace-corrupt', '坏行应阻断');
      });
    let providerCalls = 0;
    await ta('5 ModelChannel', 'brain/concept/modelChannel.js', '坏行阻断不调用 provider',
      'trace 损坏时 resolve() 应在 outboundAllowed 处阻断，localProvider 调用数=0',
      async () => {
        const r = await MC.resolve(
          { positive: ['a'], negative: [], confidence: 0.6 },
          { dir: dm, cfg, now, providers: { localProvider: () => { providerCalls++; return { insufficient: true }; } } }
        );
        eq(providerCalls, 0, 'provider 不应被调用');
        eq(r.reason, 'trace-corrupt', '应返回坏行阻断原因');
      });

    const SEM = req('brain/concept/semantic');
    const CONS = req('brain/concept/consolidate');
    const LK = req('brain/concept/links');
    const rows = [
      { id: 'c1', conceptKey: 'K1', concept: '苹果', positive: ['红', '圆'], negative: [], evidenceIds: ['e1'] },
      { id: 'c2', conceptKey: 'K2', concept: '苹果二', positive: ['红', '圆'], negative: [], evidenceIds: ['e2'] },
    ];
    const emb = { embed: async (list) => list.map(() => [1, 0, 0]) };
    const ds = tmp('semantic');
    const semProps = await SEM.proposeSemanticMerges({ rows, embedder: emb, dir: ds, enabledAt: 1, now });
    await ta('5 Concept', 'brain/concept/semantic.js', 'semantic 仅产提案不自动 commit',
      '高相似两行 → 提案 state=proposed/autoApprove=false；未开 persist 不写盘',
      async () => {
        gt(semProps.length, 0, '应产生提案');
        eq(semProps[0].state, 'proposed', '状态应为 proposed');
        eq(semProps[0].autoApprove, false, '不得自动批准');
        eq(semProps[0].directWrite, false, '不得直写概念库');
        // V2.0：产物默认落 proposal 队列（供宿主审阅），但不能自动 commit / 写 concepts。
        const pf = path.join(ds, 'conceptProposals.jsonl');
        if (fs.existsSync(pf)) {
          const rows = fs.readFileSync(pf, 'utf8').split(/\r?\n/).filter(Boolean).map((x) => { try { return JSON.parse(x); } catch (_) { return null; } }).filter(Boolean);
          okv(rows.every((r) => r.state === 'proposed' && r.autoApprove === false && r.directWrite === false), '落盘提案必须全部是 proposed/未自动批准/未直写');
        }
        eq(fs.existsSync(path.join(ds, 'concepts.jsonl')), false, '绝不自动写 concepts 库');
      });
    const dc = tmp('consolidate');
    const replay = CONS.replay({ dir: dc, events: [{ id: 'e1', text: '红', at: now }], dreamWeights: { e1: 0.9 }, now, seed: 'v1sc' });
    t('5 Concept', 'brain/concept/consolidate.js', 'consolidate 只写重放审计',
      'replay → conceptReplay.jsonl 有行、directWrite=false、不写 concepts.jsonl',
      () => {
        gt(replay.trace.length, 0, '应有重放行');
        eq(replay.trace[0].directWrite, false, '不得直写');
        eq(replay.trace[0].autoApprove, false, '不得自动批准');
        eq(fs.existsSync(path.join(dc, 'concepts.jsonl')), false, '不应写 concepts');
      });
    const dl = tmp('links');
    const links = await LK.proposeLinks({ concepts: rows, embedder: emb, dir: dl, now });
    await ta('5 Concept', 'brain/concept/links.js', 'links 提案不自动 commit',
      '共现两概念 → state=proposed/writeVia=host-approval；未开 persist 不写 conceptLinks.jsonl',
      async () => {
        gt(links.length, 0, '应产生链接提案');
        eq(links[0].state, 'proposed', '状态应为 proposed');
        eq(links[0].autoApprove, false, '不得自动批准');
        eq(fs.existsSync(path.join(dl, 'conceptLinks.jsonl')), false, '未开 persist 不应落盘');
      });
  }

  // =====================================================================
  console.log('\n=== 6. Bili ===');
  {
    const TASTE = req('brain/biliTaste');
    const WHALE = req('brain/biliWhale');
    const ACT = req('brain/biliActions');
    const LOGIN = req('brain/biliLogin');
    const b = TASTE.bias(
      { traits: [{ id: 'adventurous' }, { id: 'curious' }] },
      { valence: 0.5, arousal: 0.6, label: '开心' }
    );
    t('6 Bili', 'brain/biliTaste.js', 'taste.bias 性格+情绪加权',
      'adventurous/curious + 高唤醒好心情 → weights.novelty>0 且 likes 含旅行/科普',
      () => {
        gt(b.weights.novelty, 0, 'novelty 权重应为正');
        okv(b.likes.includes('旅行') && b.likes.includes('科普'), '应带出喜欢词', '含旅行/科普');
      });

    const material = {
      bvid: 'BV1v1sc',
      title: '旅行挑战与科普纪录',
      desc: '这是一段关于旅行和户外的挑战视频，包含很多细节和知识讲解，信息密度非常高。',
      subtitles: Array.from({ length: 12 }, (_, i) => '字幕行 ' + i + '：讲述旅行中的知识与挑战细节'),
      hotComments: [500, 480, 420].map((like, i) => ({ text: '热评' + i, like })),
      danmaku: Array.from({ length: 10 }, (_, i) => '弹幕' + i),
      frames: Array.from({ length: 6 }, (_, i) => '画面 ' + i),
      likes: ['旅行', '挑战', '科普'],
      seen: [],
    };
    const scored = WHALE.score(material);
    const adjusted = TASTE.adjust(scored, b);
    const gate = WHALE.shouldShare(scored, { now: Date.now(), shared: [], dayCount: {} });
    t('6 Bili', 'brain/biliWhale.js', 'whale.score → taste.adjust → shouldShare',
      '富素材评分 total≥13 且 insufficient=false；shouldShare.ok=true',
      () => {
        eq(scored.insufficient, false, '素材应充分');
        gt(scored.total, WHALE.THRESHOLD - 1, '总分应达到门槛');
        okv(Number.isFinite(adjusted.total), 'adjust 应返回数值总分', '数值');
        eq(gate.ok, true, '闸门应通过：' + gate.reason);
      });

    const pv = ACT.preview('comment', { target: scored.bvid, message: '测试留言', via: 'local-executor' });
    t('6 Bili', 'brain/biliActions.js', 'preview 含 nonce 的一次性 token',
      'preview → ok=true、confirmToken 三段式且 nonce 为 24 位十六进制',
      () => {
        eq(pv.ok, true, 'preview 应成功');
        const parts = String(pv.confirmToken).split('.');
        eq(parts.length, 3, 'token 应为三段');
        eq(/^[0-9a-f]{24}$/i.test(parts[1]), true, 'nonce 应为 24 位十六进制');
      });

    await ta('6 Bili', 'brain/biliActions.js', 'execute 拒绝错误 token',
      'execute(confirm="a.b.c") → reason=no-confirm，未执行',
      async () => {
        const r = await ACT.execute('comment', { target: scored.bvid, message: '测试留言', via: 'local-executor' }, { confirm: 'a.b.c' });
        eq(r.reason, 'no-confirm', '错误 token 应拒绝');
      });

    const params = { target: scored.bvid, message: '测试留言', via: 'local-executor', material };
    const pvNoExec = ACT.preview('comment', params);
    const noExec = await ACT.execute('comment', params, { confirm: pvNoExec.confirmToken });
    t('6 Bili', 'brain/biliActions.js', 'execute 无 executor 拒绝',
      '合法 token 但未注入 executor → reason=no-executor（本模块零网络）',
      () => { eq(noExec.reason, 'no-executor', '应拒绝执行'); });

    let execCount = 0;
    const pvOK = ACT.preview('comment', params);
    const ctx = {
      confirm: pvOK.confirmToken,
      executor: () => { execCount++; return { ok: true, code: 0, rpid: 'r1', receipt: 'ok' }; },
      now: Date.now(), shared: [], dayCount: {},
    };
    const exec1 = await ACT.execute('comment', params, ctx);
    const exec2 = await ACT.execute('comment', params, ctx);
    t('6 Bili', 'brain/biliActions.js', 'execute 正确 token 成功 + 重复 token 拒绝',
      '合法 token+executor → ok=true 且 executor 仅 1 次；重复 token → token-used',
      () => {
        eq(exec1.ok, true, '首次应成功：' + exec1.reason);
        eq(execCount, 1, 'executor 只应执行一次');
        eq(exec2.reason, 'token-used', '重复 token 应拒绝');
      });

    t('6 Bili', 'brain/biliLogin.js', 'validateCredentials 拒绝非法 SESSDATA',
      '合法 40 位 SESSDATA + 32 位 bili_jct 通过；短 SESSDATA 抛 AuthError',
      () => {
        const good = LOGIN.validateCredentials({
          SESSDATA: 'a'.repeat(40), bili_jct: 'b'.repeat(32), buvid3: 'c'.repeat(8),
        });
        eq(good.sessdata.length, 40, '应返回规范化凭据');
        let err = null;
        try {
          LOGIN.validateCredentials({ SESSDATA: 'short', bili_jct: 'b'.repeat(32), buvid3: 'c' });
        } catch (e) { err = e; }
        okv(err instanceof LOGIN.AuthError, '应抛 AuthError', 'AuthError');
        eq(err.message, 'SESSDATA 格式无效', '错误信息应指明格式');
      });
  }

  // =====================================================================
  console.log('\n=== 7. Gateway / 配置安全 ===');
  {
    const GW = req('brain/llmGateway');
    t('7 Gateway', 'brain/llmGateway.js', 'decision 拒云端 + localAllowed 白名单',
      'cloudAllowed(http) = false；localAllowed(127.0.0.1)=true、remote=false',
      () => {
        eq(GW._internal.cloudAllowed({ cloudBase: 'http://evil.test/v1', cloudKey: 'k' }), false, 'http 云端不许');
        eq(GW._internal.localAllowed('http://127.0.0.1:8080/v1'), true, '本地回环应允许');
        eq(GW._internal.localAllowed('https://example.com/v1'), false, '远端应禁止');
      });

    const dgw = tmp('gateway');
    fs.writeFileSync(path.join(dgw, 'config.json'), JSON.stringify({
      llm: {
        mode: 'cloud', localBase: 'http://127.0.0.1:8080/v1',
        cloudBase: 'https://api.example.com/v1', cloudModel: 'm',
        cloudKey: 'SECRET-CLOUD-KEY', budgetOffline: 2,
      },
      dataDir: dgw,
    }));
    const pub = GW.publicConfig(dgw);
    t('7 Gateway', 'brain/llmGateway.js', 'publicConfig 不含密钥',
      'publicConfig(root) 的 JSON 不含 cloudKey/apiKey 字段与密钥值',
      () => {
        const s = JSON.stringify(pub);
        okv(!s.includes('SECRET-CLOUD-KEY'), '不得含密钥值', '已脱敏');
        okv(!s.includes('apiKey') && !s.includes('cloudKey'), '不得含密钥字段', '无密钥字段');
      });
    const budgetDay = GW._internal.dayKey(Date.now());
    fs.writeFileSync(path.join(dgw, 'llmBudget.jsonl'),
      [0, 1].map(() => JSON.stringify({ day: budgetDay, provider: 'cloud', at: Date.now() })).join('\n') + '\n');
    const savedPetDataDir = process.env.PET_DATA_DIR;
    delete process.env.PET_DATA_DIR; // 让 cfg.dataDir 指向 dgw，避免宿主环境覆盖隔离目录
    let budgetResult;
    try {
      budgetResult = await GW.chat({ layer: 'offline', messages: [{ role: 'user', content: 'hi' }], root: dgw });
    } finally {
      if (savedPetDataDir === undefined) delete process.env.PET_DATA_DIR;
      else process.env.PET_DATA_DIR = savedPetDataDir;
    }
    await ta('7 Gateway', 'brain/llmGateway.js', 'budget 计数真实生效',
      '写入 2 条当日 cloud 记录 → budget(root).used=2，chat 返回 budget-exceeded 且 callsDelta=0',
      async () => {
        eq(GW.budget(dgw).used, 2, 'used 应为 2');
        eq(budgetResult.reason, 'budget-exceeded', '超预算应拒绝');
        eq(budgetResult.callsDelta, 0, '不应产生调用');
      });

    const dgw2 = tmp('gateway-decision');
    fs.writeFileSync(path.join(dgw2, 'config.json'), JSON.stringify({
      llm: { mode: 'auto', localBase: 'http://evil.test/v1', cloudBase: 'https://api.example.com/v1', cloudKey: 'k' },
    }));
    const dec = await GW.chat({ layer: 'decision', messages: [{ role: 'user', content: 'hi' }], root: dgw2 });
    t('7 Gateway', 'brain/llmGateway.js', 'chat(decision) 拒非本地端点',
      'layer=decision 且 localBase 非白名单 → reason=decision-local-only，不触网',
      () => { eq(dec.reason, 'decision-local-only', '应拒绝云端决策'); });

    const main = src('main.js');
    t('7 配置安全', 'main.js (静态契约)', 'config:set 白名单阻断渲染层注入密钥',
      '静态断言：TOP_ALLOW 无 apiKey/chat/dataDir；LLM_ALLOW 无 apiKey；cloudKey 仅 https 校验分支',
      () => {
        const top = main.match(/const TOP_ALLOW = new Set\(\[([^\]]*)\]\)/);
        const llm = main.match(/const LLM_ALLOW = new Set\(\[([^\]]*)\]\)/);
        okv(top, '应存在 TOP_ALLOW 白名单', '存在');
        okv(llm, '应存在 LLM_ALLOW 白名单', '存在');
        okv(!/apiKey|['"]chat['"]|dataDir/.test(top[1]), '顶层白名单不得含密钥/聊天/数据目录', '已排除');
        okv(!/apiKey/.test(llm[1]), 'LLM 白名单不得含 apiKey', '已排除');
        okv(/k === 'cloudKey'/.test(main) && /httpsOk/.test(main), 'cloudKey 应走 https 显式校验', '存在校验分支');
        okv(/config-set-rejected-key/.test(main), '非法键应留审计', '有拒绝审计');
      });
  }

  // =====================================================================
  console.log('\n=== 8. 渲染层静态契约 ===');
  {
    const html = src('renderer/panel.html') + src('renderer/index.html');
    const panel = src('renderer/panel.js');
    const renderer = src('renderer/renderer.js');
    const css = src('renderer/style.css');

    t('8 Renderer', 'renderer/panel.html', 'CSP 已安装',
      'panel.html/index.html 含 Content-Security-Policy meta',
      () => { okv(/Content-Security-Policy/.test(html), '应含 CSP', '存在'); });

    t('8 Renderer', 'renderer/panel.js', 'petFetch token 注入与递归防护',
      'petFetch 从 IPC 取 httpToken 注入 x-pet-token；不存在 return await petFetch(url,o) 自递归',
      () => {
        okv(/petApi\.httpToken/.test(panel) && /x-pet-token/.test(panel), '应注入 token', '存在');
        okv(!/return await petFetch\(url, o\)/.test(panel), '不得自递归调用 petFetch', '无递归');
      });

    t('8 Renderer', 'renderer/panel.js', 'innerHTML 关键字段转义覆盖',
      'esc 全局转义函数存在，且记忆正文/排班名/账本 detail/标签 label 均经 esc() 后才进 innerHTML',
      () => {
        okv(/const esc = window\.__esc/.test(panel), '应导出全局 esc', '存在');
        okv(/&amp;/.test(panel) && /&lt;/.test(panel) && /&gt;/.test(panel) && /&quot;/.test(panel),
          '转义表应覆盖 & < > " \'', '覆盖');
        okv(/esc\(a\.text\)/.test(panel), '记忆正文应转义', '已转义');
        okv(/esc\(s\.name\)/.test(panel), '排班名称应转义', '已转义');
        okv(/esc\(l\.detail\)/.test(panel), '账本 detail 应转义', '已转义');
        okv(/esc\(x\.label\)/.test(panel), '标签 label 应转义', '已转义');
      });

    t('8 Renderer', 'renderer/index.html + renderer.js + style.css', 'gazeLayer 与样式存在',
      'index.html 含 #gazeLayer 容器；renderer.js 操作它；style.css 定义 #gazeLayer 规则',
      () => {
        okv(/id="gazeLayer"/.test(html), 'HTML 应含 gazeLayer 容器', '存在');
        okv(/getElementById\('gazeLayer'\)/.test(renderer), 'renderer.js 应引用 gazeLayer', '存在');
        okv(/#gazeLayer/.test(css), 'CSS 应定义 gazeLayer', '存在');
      });
  }

  // 清理隔离目录
  for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }

  console.log('\n==== V1 SCENARIOS: ' + pass + ' PASS / ' + fail + ' FAIL ====');
  if (fail) {
    console.log('失败清单:');
    for (const f of failures) console.log(' - ' + f);
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('V1-SCENARIOS CRASH:', e && e.stack || e);
  process.exit(2);
});
