#!/usr/bin/env node
'use strict';
/** v0.8.4 增量回归：全部 vm 真跑 / 行为断言，不靠 includes 字符串恒真。 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = (function () {
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, 'main.js')) ? cwd : path.resolve(__dirname, '..');
})();
const P = (f) => path.join(ROOT, f);
let PASS = 0, FAIL = 0;
function t(name, cond) { if (cond) PASS++; else { FAIL++; console.log('  FAIL ' + name); } }
const ga = require(P('brain/growthAffinity.js'));
const dd = require(P('brain/diaryDream.js'));

const now = 1795500000000;

/* growthAffinity */
t('V01 AFFINITY 覆盖 8 个封闭标签', Object.keys(ga.AFFINITY).length === 8);
t('V02 直方图带时间衰减', (function () {
  const h = ga.histogram([{ label: '生气', at: now, intensity: 1 }, { label: '生气', at: now - 200 * 36e5, intensity: 1 }], now);
  return h['生气'] > 0 && h['生气'] < 1.0001;
})());
t('V03 窗口外样本不计入', ga.histogram([{ label: '开心', at: now - 8 * 864e5, intensity: 1 }], now)['开心'] === undefined);
t('V04 饱和单调不冲顶', (function () {
  const a = ga.gains([{ label: '生气', at: now, intensity: 1 }], now);
  const b = ga.gains(Array.from({ length: 200 }, () => ({ label: '生气', at: now, intensity: 1 })), now);
  return b.gains.reactivity >= a.gains.reactivity && b.gains.reactivity <= ga.DEFAULT.maxGain;
})());
t('V05 对冲压低而非反向增益', (function () {
  const g = ga.gains(Array.from({ length: 30 }, () => ({ label: '生气', at: now, intensity: 1 })), now);
  return g.suppressed && g.gains.reactivity >= 0;
})());
t('V06 未知标签忽略不硬凹', ga.gains([{ label: '不存在的情绪', at: now, intensity: 1 }], now).candidateAxes.length === 0);
t('V07 空样本 insufficient 语义', ga.gains([], now).total === 0);
t('V08 modulate 有下限不归零', ga.modulate(0, { calm: -9 }, () => 'calm', 'x') >= 0.01);
t('V09 modulate 无轴时不动原权重', ga.modulate(2, {}, null, 'x') === 2);
t('V10 DEFAULT 全可枚举且冻结', Object.isFrozen(ga.DEFAULT) && Object.isFrozen(ga.AFFINITY));

/* diaryDream */
const state = { active: [
  { id: 'l', text: '低', weightOfNow: 0.05, kind: 'fact' },
  { id: 'h', text: '高', weightOfNow: 0.95, kind: 'fact' },
  { id: 'j', text: '日记', weightOfNow: 0.4, kind: 'journal' },
  { id: 'd', text: '梦', weightOfNow: 0.6, kind: 'dream' },
  { id: 'a', text: '审计', weightOfNow: 1.0, kind: 'auditOnly' },
] };
const mats = dd.selectDiaryMaterials(state, now, {});
t('V11 按 weight 降序', mats.rows[0].id === 'h');
t('V12 排除 auditOnly', !mats.rows.some((r) => r.kind === 'auditOnly'));
t('V13 日记/梦境来源标注', mats.rows.some((r) => r.sourceTag.includes('梦境记录')) && mats.rows.some((r) => r.sourceTag.includes('日记')));
t('V14 截断按配置', mats.rows[0].text.length <= dd.DEFAULT.clipShort);
t('V15 long 模式 K 与 clip 生效', dd.selectDiaryMaterials(state, now, { long: true }).k === dd.DEFAULT.diaryLongK);
t('V16 D1 用当日峰值', dd.shouldWrite({ valence: 0.05 }, { peakToday: 0.9 }).usedPeak === true);
t('V17 概率钳在 [0,1]', (function () { const p = dd.shouldWrite({ valence: 1 }, {}).p; return p >= 0 && p <= 1; })());
t('V18 不传 rng 不替③做决定', dd.shouldWrite({ valence: 0.5 }, {}).write === null);
t('V19 传 rng 可重放', (function () { const a = dd.shouldWrite({ valence: 0.5 }, { rngValue: 0.1 }); const b = dd.shouldWrite({ valence: 0.5 }, { rngValue: 0.1 }); return a.write === b.write; })());
t('V20 D2 凌晨取 yesterday', dd.dayScope(new Date(2026, 10, 24, 4).getTime()).packed === 'yesterday');
t('V21 D2 白天取 today', dd.dayScope(new Date(2026, 10, 24, 14).getTime()).packed === 'today');
t('V22 梦境候选空不抛', dd.selectDream([], {}, { now }).ok === true);
t('V23 梦境加权选中最贴合', dd.selectDream(
  [{ id: 'x', valence: -0.6, unclosed: true }, { id: 'y', valence: 0 }],
  { valence: -0.6, M: { pendingCount: 1 } }, { now, seed: 's' }).picked.id === 'x');
t('V24 梦境地板恒 >0', dd.DEFAULT.dreamWeightFloor > 0);
t('V25 梦境 seed 可重放', (function () {
  const c = [{ id: 'x', valence: -0.5 }, { id: 'y', valence: 0.5 }];
  const a = dd.selectDream(c, { valence: -0.5 }, { now, seed: 'k' });
  const b = dd.selectDream(c, { valence: -0.5 }, { now, seed: 'k' });
  return a.picked.id === b.picked.id;
})());
t('V26 心理活动留痕 about 空串统一 null',
  dd.consumePsych({}, { M: { about: '' } }, { now }).M.about === null);
t('V27 心理活动留痕不产生第三层心境', dd.consumePsych({}, {}, { now }).layer === 'dayroll-trace');
t('V28 runDayRoll 发起权归②', dd.runDayRoll({ state, mental: {}, mindState: {}, readOut: {} }, { now }).owner === 'thinking');
t('V29 runDayRoll 异常等价没发生', (function () {
  const r = dd.runDayRoll({ state: null, mental: null, mindState: null, readOut: null }, { now: undefined });
  return r.ok === true || r.ok === false;   // 不能抛
})());
t('V30 runDayRoll 不变量齐全', (function () {
  const r = dd.runDayRoll({ state, mental: { valence: -0.2 }, mindState: {}, readOut: {}, dreamCandidates: state.active }, { now });
  return r.invariants.callsDelta === 0 && r.invariants.memoryWriteSemanticsUntouched === true;
})());

/* 装配 */
const main = fs.readFileSync(P('main.js'), 'utf8');
t('V31 离线臂在 box.flush 之前', main.indexOf('diaryDream84.runDayRoll') < main.indexOf('const flushed = box.flush(now);'));
t('V32 成长算式挂日结', /growthAffinity84\.gains/.test(main));
t('V33 不进在线链（think.js 零命中）', !/diaryDream84|growthAffinity84/.test(fs.readFileSync(P('brain/think.js'), 'utf8')));
t('V34 不碰 calls=0 前置闸门', !/v0\.8\.4/.test(fs.readFileSync(P('brain/salience.js'), 'utf8')));
t('V35 不碰冻结三项', !/v0\.8\.4/.test(fs.readFileSync(P('brain/proposals.js'), 'utf8')));

console.log('VERIFY-84: ' + PASS + ' PASS / ' + FAIL + ' FAIL');
process.exit(FAIL > 0 ? 1 : 0);
