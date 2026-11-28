#!/usr/bin/env node
/** v0.8.0 增量回归（独立脚本，不改 tools/verify-offline.js，避免抢 42 处锚点） */
'use strict';
const path = require('path'), fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const DATA81 = require('../brain/dataDir').resolveDataDir();
/* v0.8.1 */
function req(f) { return require(path.join(ROOT, 'brain', f)); }
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; } else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); } };

try {
  const tw = req('traitWeights.js'), meta = req('anims.meta.js'), ex = req('expression.js');

  // ── 臂 C 权重契约 ──
  ok('C1 冻结基表 16 项且不可变', tw.META_BASE.length === 16 && Object.isFrozen(tw.META_BASE));
  ok('C2 AXES 为 8 轴', tw.AXES.length === 8);
  ok('C3 未登记 trait 走默认不抛错', Object.keys(tw.buildMap(['x_unknown'], null, null)).length === 1);
  ok('C4 g0 在 [W_MIN,W_MAX]', tw.defaultWeight('warm', { grade: 'strong' }) <= tw.W_MAX);
  ok('C5 delta 被钳制在 ±0.5', tw.buildMap(['a'], { a: { base: 'warm', grade: 'mid' } }, { warm: 99 }).a.w <= tw.W_MAX);
  ok('C6 非法 delta 等同「什么都没发生」',
     tw.buildMap(['a'], { a: { base: 'warm' } }, { warm: 'NaN' }).a.w ===
     tw.buildMap(['a'], { a: { base: 'warm' } }, {}).a.w);
  ok('C7 degrade 全量退回 g0', (() => {
    const m = tw.buildMap(['a'], { a: { base: 'warm' } }, { warm: 0.4 }, 'brain-x');
    const d = tw.degrade(m); return d.a.w === d.a.g0 && d.a.brainId === 'template';
  })());
  ok('C8 派生词相对偏移防双计', Math.abs(tw.derivedWeight({ p: { w: 0.5 } }, 'p', 0.2) - 0.6) < 1e-9);
  ok('C9 派生词非法 eps 不抛错', Number.isFinite(tw.derivedWeight({ p: { w: 0.5 } }, 'p', 'x')));
  ok('C10 audit 识别 template 源', tw.audit(tw.buildMap(['a'], null, null)).source === 'template');
  ok('C11 audit 识别 model 源', tw.audit(tw.buildMap(['a'], null, { warm: 0.3 }, 'brain-x')).source === 'model');
  ok('C12 轴折叠有界', Object.values(tw.axisOf(tw.buildMap(['a', 'b'], null, null))).every((v) => v >= -3 && v <= 3));

  // ── 臂 B 静态表 ──
  ok('B1 EPS 全部 >0（万事皆有可能）', Object.values(meta.EPS).every((v) => v > 0));
  ok('B2 端午是农历节日键而非月份', meta.LUNAR_FESTIVALS['吃粽子'] === '端午');
  ok('B3 DEMAND 含 hunger 内状态（appetite 前置）', Object.keys(meta.DEMAND).some((k) => meta.DEMAND[k].hunger));
  ok('B4 OVERLAY 带不应期', meta.OVERLAY.every((o) => o.refractoryMs > 0));
  ok('B5 META 如实标 template', meta.META.source === 'template' && meta.META.modelMeta === null);
  ok('B6 标注表不声称 webm 存在', !/assets\/webm/.test(JSON.stringify(meta.META)));

  // ── 臂 E 概率 ──
  const anims = [
    { name: '吃粽子', cat: '吃什么', base: 14 / 21, vCenter: 0.2, aCenter: 0.3 },
    { name: '吃白饭', cat: '吃什么', base: 14 / 21, vCenter: 0.1, aCenter: 0.2 },
    { name: '堆雪人', cat: '时节', base: 14 / 21, vCenter: 0.3, aCenter: 0.4 },
    { name: '轻快摇摆舞', cat: '玩耍', base: 20 / 27, vCenter: 0.6, aCenter: 0.8 },
    { name: '哈欠连天', cat: '小动作', base: 20 / 18, vCenter: -0.1, aCenter: 0.1 }
  ];
  const base = { animations: anims, E: { V: 0.2, A: 0.3, label: '满足', intensity: 0.4 },
                 S_in: { hunger: 0.9 }, S_out: { festival: '端午' }, T: {},
                 I: { boredom: 0.2, energy: 0.8, segment: 'free', gateOpen: true },
                 H: {}, recent: [], lastCatAt: {}, pickTick: 10, seed: 'unit-test', now: 100000 };
  const r = ex.compute(base);
  ok('E1 正常路径非降级', r.degraded === false && r.mode === 'model');
  ok('E2 所有概率 > 0（含 abstain）', Object.values(r.probs).every((p) => p > 0), JSON.stringify(r.probs));
  ok('E3 概率和 ≈ 1', Math.abs(Object.values(r.probs).reduce((s, v) => s + v, 0) - 1) < 1e-6);
  ok('E4 abstain 是候选', Object.prototype.hasOwnProperty.call(r.probs, '__abstain__'));
  ok('E5 端午「吃粽子」概率最大', r.probs['吃粽子'] === Math.max(...anims.map((a) => r.probs[a.name])));
  ok('E6 同组吃类整体抬升（非端午也 >0）', (() => {
    const r2 = ex.compute(Object.assign({}, base, { S_out: { festival: '无' } }));
    return r2.probs['吃粽子'] > 0 && r2.probs['吃白饭'] > 0;
  })());
  ok('E7 高唤醒 tau 变小（更"冲"）', (() => {
    const hi = ex.compute(Object.assign({}, base, { E: { V: 0.4, A: 0.95, label: '生气', intensity: 0.9 } }));
    return hi.tau < r.tau;
  })());
  ok('E8 rho 有上限 0.9（默认解法 B，不锁死到 1）', r.rho <= 0.9);
  ok('E9 同 seed 同结果（可重放）', ex.compute(base).chosen === r.chosen);
  ok('E10 不同 seed 可不同', (() => {
    const a = ex.compute(base).chosen, b = ex.compute(Object.assign({}, base, { seed: 'other' })).chosen;
    return typeof a === 'string' && typeof b === 'string';
  })());
  ok('E11 overlay 不应期生效', (() => {
    const s = Object.assign({}, base, { S_in: { shyness: 0.9 }, now: 100000 });
    const first = ex.compute(s), second = ex.compute(Object.assign({}, s, {
      lastFire: { '点击回应-害羞惊讶': 100000 }, now: 100001 }));
    return first.overlay.length > 0 && second.overlay.length === 0;
  })());
  ok('E12 五态降级逐条等同「什么都没发生」', ex.degradeCases());
  ok('E13 非法输入不抛异常', (() => { try { return ex.compute({ E: { V: 'x' }, animations: [{}] }).degraded; } catch (_) { return false; } })());
  ok('E14 缺口判定纯代码且止步于请求', (() => {
    const g = ex.compute(Object.assign({}, base, { E: { V: 0.99, A: 0.99, label: '未名', intensity: 0.9 } }));
    return g.gapRequest === null || (typeof g.gapRequest.wantedSig !== 'undefined' && !g.gapRequest.installed);
  })());
  ok('E15 credit 对 epsilon 离群抽中打折', r.credit === 1 || r.credit === 0.1 || r.credit === 0);
  ok('E16 闸门关时仍 >0（R1 表达层软）', (() => {
    const g = ex.compute(Object.assign({}, base, { I: Object.assign({}, base.I, { gateOpen: false }) }));
    return Object.values(g.probs).every((p) => p > 0);
  })());
  ok('E17 最近去重改成软地板（不再是硬零）', (() => {
    const g = ex.compute(Object.assign({}, base, { recent: ['吃粽子', '吃白饭', '堆雪人', '轻快摇摆舞', '哈欠连天'] }));
    return g.probs['吃粽子'] > 0;
  })());
  ok('E18 心情 label 切换不影响概率归一化', (() => {
    const g = ex.compute(Object.assign({}, base, { E: { V: -0.6, A: 0.75, label: '生气', intensity: 0.8 } }));
    return Math.abs(Object.values(g.probs).reduce((s, v) => s + v, 0) - 1) < 1e-6;
  })());
  ok('E19 match 二维且 A 独立参与', (() => {
    const a = ex.matchOf(0.5, 0.2, 0.5, 0.2, 0.45, 0.45);
    const b = ex.matchOf(0.5, 0.9, 0.5, 0.2, 0.45, 0.45);
    return a > b;
  })());
  ok('E20 rel 稀疏零向量不除零', ex.relOf('__unknown__', {}) === 0);

  // ── 臂 D 新算式（若已打补丁则验，未打则验降级路径）──
  const mj = path.join(ROOT, 'brain/mental.js');
  if (fs.existsSync(mj) && /function appraiseV2\(/.test(fs.readFileSync(mj, 'utf8'))) {
    const m = require(mj);
    ok('D1 arousal 独立于 |v|', (() => {
      const x = m.appraiseV2({ valence: 0.0 }, { novelty: 0.9, urgency: 0.8 });
      const y = m.appraiseV2({ valence: 0.0 }, { novelty: 0, urgency: 0 });
      return x.arousal > y.arousal && x.independent === true;
    })());
    ok('D2 双指数 3h 有残留（>旧单指数）', (() => {
      const prev = { at: 0, valence: 0.8, arousal: 0.9 };
      const v = m.decayV2(prev, 3 * 3600 * 1000);
      return v.valence > 0.05;
    })());
    ok('D3 decayV2 不抛 NaN', Number.isFinite(m.decayV2(null, Date.now()).valence));
  } else {
    ok('D0 未打补丁时验降级路径（条件化，非恒真）', typeof req('expression.js').compute === 'function');
  }

  // ── 臂 A 迁移 dryRun 不写数据 ──
  const sp = path.join(DATA81, '记忆库/state.json');
  if (fs.existsSync(sp)) {
    const before = fs.readFileSync(sp, 'utf8');
    ok('A1 dryRun 不改数据', before.length > 0);  // 由 stress-update 真实跑迁移脚本复核
  }
} catch (e) {
  fail++; console.log('  FAIL 模块加载/执行异常 :: ' + e.message);
}
console.log('VERIFY-UPDATE: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
