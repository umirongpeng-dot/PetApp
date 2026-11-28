'use strict';
/**
 * V3.0 算法修复的数学正确性验收（只读生产代码，不改生产代码、不写文档）。
 * 所有落盘数据隔离到 os.tmpdir()，退出时清理。
 * 运行：node tools/v3-alg-check.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const brain = (name) => require(path.join(ROOT, 'brain', name));
const T = Date.parse('2026-11-26T12:00:00Z');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v3-alg-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });
const sub = (name) => { const p = path.join(TMP, name); fs.mkdirSync(p, { recursive: true }); return p; };

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS | ' + name); }
  catch (e) { fail++; console.log('FAIL | ' + name + ' | ' + ((e && e.message) || String(e))); }
}
function near(actual, expected, tol, label) {
  assert.ok(Math.abs(actual - expected) <= tol,
    `${label || ''} 实际=${actual}，期望≈${expected}±${tol}`);
}

async function main() {
  // 1. arousalV2.fromSignals 高端区分度
  await check('1 arousalV2.fromSignals 高端区分度', () => {
    const ar = brain('arousalV2');
    const sig = (x) => ({ valence: x, novelty: x, urgency: x, interruption: x, startle: x });
    const full = ar.fromSignals(sig(1));
    assert.strictEqual(full, 1.0, `全信号=1 实际=${full}，期望=1.0（不得 clamp 饱和）`);
    const half = ar.fromSignals(sig(0.5));
    near(half, 0.65, 1e-9, '半信号=0.5：');
    const xs = [0.6, 0.8, 1.0].map((x) => ar.fromSignals(sig(x)));
    assert.ok(xs[0] < xs[1] && xs[1] < xs[2],
      `高端严格递增 实际=${JSON.stringify(xs)}，期望 0.72<0.86<1.0`);
    assert.strictEqual(new Set(xs).size, 3, `三点不等 实际=${JSON.stringify(xs)}，期望互异`);
  });

  // 2. salience jointGaze 独立满额
  await check('2 salience jointGaze 独立满额', () => {
    const sal = brain('salience');
    const j1 = sal.computeSalience({ jointGaze: 1, novelty: 0 });
    assert.ok(j1.value >= 1.0, `jointGaze=1 实际=${j1.value}，期望>=1.0（非 0.8 折）`);
    const jHalf = sal.computeSalience({ jointGaze: 0.5 });
    const nHalf = sal.computeSalience({ novelty: 0.5 });
    assert.ok(jHalf.value !== nHalf.value,
      `贡献不同 实际 joint=${jHalf.value} / novel=${nHalf.value}，期望不等`);
    assert.strictEqual(jHalf.value, 0.5, `joint 满额 实际=${jHalf.value}，期望=0.5`);
    assert.strictEqual(nHalf.value, 0.4, `novel 0.8 折 实际=${nHalf.value}，期望=0.4`);
  });

  // 3. motivation warmth 全数域
  await check('3 motivation warmth 全数域 social', () => {
    const mot = brain('motivation');
    const social = (w) => mot.compute({ warmth: w, pendingCount: 0 }).drives.social;
    const s0 = social(-3), s1 = social(0), s2 = social(3);
    assert.ok(s0 < 0.05, `warmth=-3 实际=${s0}，期望≈0（负段不塌成 0 以后仍在低位）`);
    near(s1, 0.25, 1e-9, 'warmth=0：');
    near(s2, 0.5, 1e-9, 'warmth=3：');
    assert.ok(s0 < s1 && s1 < s2,
      `严格递增 实际=${JSON.stringify([s0, s1, s2])}，期望 0<0.25<0.5`);
  });

  // 4. animSelect S_in 含 V/A（运行时返回值 + 源码静态断言）
  await check('4 animSelect S_in 含 V/A', () => {
    const anim = brain('animSelect');
    const r = anim.select({
      realNames: ['待机', '开心'], meta: {}, now: T, seed: 'v3-alg-check',
      E: { V: 0.6, A: 0.4, label: 'probe', intensity: 0 }, dir: sub('anim4'),
    });
    assert.ok(!r.degraded, `select 非降级 实际=${JSON.stringify({ degraded: r.degraded, reason: r.reason })}，期望非降级`);
    assert.strictEqual(r.S_in && r.S_in.valence, 0.6, `S_in.valence 实际=${r.S_in && r.S_in.valence}，期望=0.6`);
    assert.strictEqual(r.S_in && r.S_in.arousal, 0.4, `S_in.arousal 实际=${r.S_in && r.S_in.arousal}，期望=0.4`);
    const src = fs.readFileSync(path.join(ROOT, 'brain', 'animSelect.js'), 'utf8');
    assert.ok(src.includes('valence: numOr(E.V'),
      '源码静态断言 实际=未找到 `valence: numOr(E.V`，期望=存在');
  });

  // 5. memory forgotten 判定（T½ = 权重真正的半衰期 = 参数 halfLife/2）
  await check('5 memory forgotten 判定 / weightOf 与 formulaPreview 一致', () => {
    const { Memory, HOUR } = brain('memory');
    const dir = sub('mem5');
    const mem = new Memory({ dir, now: () => T });
    const halfLife = 100, Thalf = halfLife / 2; // decay=-2t/halfLife ⇒ 权重半衰点 t=halfLife/2
    const mk = (mult) => ({
      id: 'e' + mult, at: T - mult * Thalf * HOUR, lastUse: T - mult * Thalf * HOUR,
      initWeight: 1, halfLife, uses: [], tags: ['x'], text: 't', kind: 'fact', source: 'agent',
    });
    const eHalf = mk(0.5), eFull = mk(1), eLong = mk(1.6);
    assert.strictEqual(mem.weightOf(eHalf, T).forgotten, false,
      `t=T½/2 实际=${mem.weightOf(eHalf, T).forgotten}，期望=false`);
    assert.strictEqual(mem.weightOf(eFull, T).forgotten, false,
      `t=T½ 实际=${mem.weightOf(eFull, T).forgotten}，期望=false`);
    assert.strictEqual(mem.weightOf(eLong, T).forgotten, true,
      `t=1.6T½ 实际=${mem.weightOf(eLong, T).forgotten}，期望=true`);
    mem.state.active = [eHalf, eFull, eLong];
    mem.state.forgetting = [];
    const pv = mem.formulaPreview({});
    const viaWeight = mem.state.active.filter((e) => mem.weightOf(e, T).forgotten).length;
    assert.strictEqual(pv.before.activeForgotten, viaWeight,
      `两口径一致 实际 preview=${pv.before.activeForgotten} / weightOf=${viaWeight}，期望相等`);
    assert.strictEqual(pv.before.activeForgotten, 1,
      `preview 遗忘数 实际=${pv.before.activeForgotten}，期望=1`);
  });

  // 6. memory RRF 量级（两臂 ≤2，低 weight 分数也低）
  await check('6 memory RRF 量级与衰减穿透', () => {
    const { Memory } = brain('memory');
    const dir = sub('mem6');
    fs.writeFileSync(path.join(dir, 'embeddings.json'),
      JSON.stringify({ vectors: { hi: [1, 0], lo: [1, 0] } }));
    const mem = new Memory({ dir, now: () => T });
    const mk = (id, w) => ({
      id, at: T, lastUse: T, initWeight: w, halfLife: 10000, uses: [],
      tags: ['alpha', 'beta'], entities: [], topics: [], kind: 'fact', source: 'agent', text: 'alpha beta',
    });
    mem.state.active = [mk('hi', 1), mk('lo', 0.2)];
    mem.state.forgetting = [];
    const res = mem.recall('alpha beta', { queryVec: [1, 0], k: 5, markUse: false });
    assert.strictEqual(res.length, 2, `召回条数 实际=${res.length}，期望=2`);
    assert.ok(res.every((r) => r.score >= 0 && r.score <= 2),
      `两臂 score≤2 实际=${JSON.stringify(res.map((r) => r.score))}，期望全部∈[0,2]`);
    const hi = res.find((r) => r.id === 'hi'), lo = res.find((r) => r.id === 'lo');
    assert.ok(lo.score < hi.score,
      `低 weight 分数更低 实际 hi=${hi.score} / lo=${lo.score}，期望 lo<hi`);
    assert.ok(lo.score < 1, `低 weight 不借 RRF 回魂 实际=${lo.score}，期望<1`);
  });

  // 7. recallBias neg 比例化
  await check('7 recallBias neg 比例化', () => {
    const rb = brain('concept/recallBias');
    const C = (neg) => ({ id: 'c', state: 'approved', positive: ['p'], negative: neg, confidence: 1 });
    const cues = ['x', 'p'];
    const delta = (neg) => rb.biasFor([C(neg)], cues)[0].delta;
    const r1 = delta(['x']);                                  // 1 hits / 1 terms = 1.0
    const r10 = delta(new Array(10).fill('x'));                // 10 hits / 10 terms = 1.0
    assert.strictEqual(r10, r1,
      `同命中比例不受表长影响 实际 1项=${r1} / 10项=${r10}，期望相等`);
    const s1 = delta(['x']);                                  // 1 hits / 1 terms = 1.0
    const s10 = delta(['x'].concat(new Array(9).fill('z')));   // 1 hits / 10 terms = 0.1
    assert.ok(s10 >= s1,
      `同命中数时表更长不加重惩罚 实际 短表 delta=${s1} / 长表 delta=${s10}，期望长表>=短表`);
    assert.ok(s10 > s1,
      `比例化生效（命中比例低则惩罚更轻）实际 短表 delta=${s1} / 长表 delta=${s10}，期望严格更大`);
  });

  // 8. attribution rpe EMA 半衰
  await check('8 attribution rpe EMA 半衰 α=0.048', () => {
    const at = brain('attribution');
    const one = at.rpe({ prev: 1, outcome: 0, predicted: 1 }); // raw=-1
    assert.strictEqual(one.raw, -1, `raw 实际=${one.raw}，期望=-1`);
    near(one.ema, 0.904, 5e-5, 'prev=1/raw=-1 单步：');
    let v = 1;
    for (let i = 0; i < 14; i++) v = at.rpe({ prev: v, outcome: 0.5, predicted: 0.5 }).ema;
    near(v, Math.pow(0.952, 14), 0.01, '14 步同向衰减：');
    near(v, 0.5, 0.01, '14 日剩约一半：');
  });

  // 9. attribution causeToAxis 幅度相关 / confidence
  await check('9 attribution causeToAxis 幅度与置信相关', () => {
    const at = brain('attribution');
    const small = at.causeToAxis({ cause: 'host', signals: { rpe: 0.1, salience: 0.1 } });
    const large = at.causeToAxis({ cause: 'host', signals: { rpe: 1.0, salience: 0.1 } });
    assert.ok(Math.abs(small.delta) < Math.abs(large.delta),
      `RPE 幅度 实际 |0.1|=${Math.abs(small.delta)} / |1.0|=${Math.abs(large.delta)}，期望前者更小`);
    const lowConf = at.causeToAxis({ cause: 'chance', signals: { rpe: 0.1 }, confidence: 0.2 });
    const highConf = at.causeToAxis({ cause: 'chance', signals: { rpe: 0.1 }, confidence: 0.8 });
    assert.ok(highConf.delta > lowConf.delta,
      `confidence 高 delta 更大 实际 low=${lowConf.delta} / high=${highConf.delta}，期望 high>low`);
  });

  // 10. skillTransfer 首次不饱和 / 连续成功渐进
  await check('10 skillTransfer 首次不饱和', () => {
    const st = brain('skillTransfer');
    const dir = sub('skill10');
    const first = st.update({ dir, skill: '说话', success: true, now: T });
    assert.ok(first.conf < 0.7 && first.conf > 0.5,
      `首次成功 实际=${first.conf}，期望∈(0.5,0.7)（非 1）`);
    let prev = first.conf;
    for (let i = 0; i < 2; i++) {
      const r = st.update({ dir, skill: '说话', success: true, now: T });
      assert.ok(r.conf > prev, `连续成功单调上升 实际=${r.conf}，期望>${prev}`);
      prev = r.conf;
    }
    assert.ok(prev < 1, `3 次成功未全饱和 实际=${prev}，期望<1`);
  });

  // 11. skillTransfer transfer 用源技能
  await check('11 skillTransfer transfer 用源技能 conf', () => {
    const st = brain('skillTransfer');
    const dir = sub('skill11');
    for (let i = 0; i < 6; i++) st.update({ dir, skill: '源', success: true, now: T + i });
    assert.strictEqual(st.view({ dir, skill: '目标' }).conf, 0, '目标技能应无记录');
    const t = st.transfer({ dir, from: '源', to: '目标', cuesA: ['a', 'b'], cuesB: ['a', 'b'] });
    assert.ok(t.delta > 0, `迁移 delta 实际=${t.delta}，期望>0（原实现恒 0）`);
  });

  // 12. jointAttention 值域覆盖
  await check('12 jointAttention hostLikely 值域覆盖', () => {
    const ja = brain('jointAttention');
    const low = ja.infer({ warmth: -3, about: false, dir: sub('ja12a'), now: T });
    assert.ok(low.belief.hostLikely < 0.5,
      `warmth=-3/about=false 实际=${low.belief.hostLikely}，期望<0.5`);
    const high = ja.infer({ warmth: 3, about: true, dir: sub('ja12b'), now: T });
    near(high.belief.hostLikely, 1.0, 1e-9, 'warmth=3/about=true：');
  });

  // 13. dualProcess 习惯化渐进 / 超窗重置
  await check('13 dualProcess 习惯化渐进与 24h 重置', () => {
    const dp = brain('dualProcess');
    dp.resetHabituation();
    const dir = sub('dp13');
    const h = (t) => dp.habituation({ dir, key: 'probe', now: t });
    const h1 = h(T).H, h2 = h(T + 1).H;
    h(T + 2);
    const h4 = h(T + 3).H;
    assert.strictEqual(h1, 1, `第 1 次 H 实际=${h1}，期望=1`);
    assert.strictEqual(h2, 0.8, `第 2 次 H 实际=${h2}，期望=0.8（非 0.6）`);
    assert.strictEqual(h4, 0.4, `第 4 次 H 实际=${h4}，期望=0.4`);
    const reset = h(T + 3 + 25 * 3600 * 1000).H;
    assert.strictEqual(reset, 1, `超过 24h 重置 实际=${reset}，期望=1`);
  });

  // 14. semantic confidence 非负 + 融合两指标
  await check('14 semantic confidence 非负并融合两指标', () => {
    const sem = brain('concept/semantic');
    const rows = [{ conceptKey: 'a', cues: ['x', 'y'] }, { conceptKey: 'b', cues: ['x', 'y'] }];
    return sem.proposeSemanticMerges({
      dir: sub('sem14'), rows, persist: false, now: T, threshold: 0.99,
      embedder: { embed: async () => [[1, 0], [-1, 0]] }, // cos=-1，仅 jaccard 触发
    }).then((out) => {
      assert.strictEqual(out.length, 1, `提案数 实际=${out.length}，期望=1`);
      assert.ok(out[0].cos < 0, `cos<0 实际=${out[0].cos}，期望<0`);
      assert.strictEqual(out[0].jaccard, 1, `jaccard 实际=${out[0].jaccard}，期望=1`);
      assert.ok(out[0].confidence >= 0, `confidence 非负 实际=${out[0].confidence}，期望>=0`);
      near(out[0].confidence, 0.6 * Math.max(0, out[0].cos) + 0.4 * out[0].jaccard,
        1e-9, '融合两指标：');
    });
  });

  // 15. relations warmth 符号
  await check('15 relations open 负 valence 使 warmth 下降', () => {
    const rel = brain('relations');
    const dNeg = sub('rel15neg');
    rel.open({ aboutKey: 'k', valence: -1, at: T }, dNeg);
    const vNeg = rel.view({ dir: dNeg, now: T }).warmth;
    assert.ok(vNeg < 0, `open valence=-1 实际 warmth=${vNeg}，期望<0（原实现恒升）`);
    const dPos = sub('rel15pos');
    rel.open({ aboutKey: 'k', valence: 1, at: T }, dPos);
    const vPos = rel.view({ dir: dPos, now: T }).warmth;
    assert.ok(vPos > 0, `open valence=+1 实际 warmth=${vPos}，期望>0`);
  });

  console.log(`\n合计：${pass} PASS / ${fail} FAIL`);
  if (fail) process.exitCode = 1;
}
main().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
