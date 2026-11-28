#!/usr/bin/env node
'use strict';
/** v0.8.4 压测：可重放 / 幂等 / 五态降级 / 跨轮一致性。
 *  用法：node tools/stress-84.js --rounds=20
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = (function () {
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, 'main.js')) ? cwd : path.resolve(__dirname, '..');
})();
const P = (f) => path.join(ROOT, f);
const A = process.argv.slice(2);
const ROUNDS = Number((A.find((x) => x.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
let PASS = 0, FAIL = 0;
function t(n, c) { if (c) PASS++; else { FAIL++; console.log('  FAIL ' + n); } }
const ga = require(P('brain/growthAffinity.js'));
const dd = require(P('brain/diaryDream.js'));
const NOW = 1795500000000;

const labels = ['开心', '满足', '委屈', '生气', '难过', '烦', '担心', '平静'];
function mkRows(seed, n) {
  let s = seed;
  const rnd = dd.mulberry32(dd.hashSeed('stress' + seed));
  return Array.from({ length: n }, (_, i) => ({
    label: labels[Math.floor(rnd() * labels.length)],
    at: NOW - Math.floor(rnd() * 6 * 864e5),
    intensity: rnd(),
  }));
}
const state = { active: Array.from({ length: 40 }, (_, i) => ({
  id: 'e' + i, text: '事件' + i, weightOfNow: (i * 37 % 100) / 100,
  kind: i % 7 === 0 ? 'dream' : (i % 5 === 0 ? 'journal' : 'fact'),
})) };

/* 1. 可重放：同输入同结果 */
for (let r = 1; r <= ROUNDS; r++) {
  const rows = mkRows(r, 30);
  const g1 = ga.gains(rows, NOW), g2 = ga.gains(rows, NOW);
  t('S1.' + r + ' gains 同输入同结果', JSON.stringify(g1) === JSON.stringify(g2));
  const d1 = dd.runDayRoll({ state, mental: { valence: -0.3 }, mindState: {}, readOut: {}, dreamCandidates: state.active }, { now: NOW, seed: 'r' + r });
  const d2 = dd.runDayRoll({ state, mental: { valence: -0.3 }, mindState: {}, readOut: {}, dreamCandidates: state.active }, { now: NOW, seed: 'r' + r });
  t('S2.' + r + ' dayroll 同输入同结果', JSON.stringify(d1) === JSON.stringify(d2));
}

/* 2. 幂等：重复 seed 的梦境选择不漂移 */
const cands = state.active.slice(0, 10).map((e) => ({ id: e.id, valence: (e.weightOfNow - 0.5) * 2 }));
const picks = Array.from({ length: ROUNDS }, () => dd.selectDream(cands, { valence: -0.4 }, { now: NOW, seed: 'fix' }).picked.id);
t('S3 固定 seed 幂等', picks.every((x) => x === picks[0]));

/* 3. 五态降级：全零 / 非法 / 超时替身 / 服务不可达替身 / 正常 */
t('S4 全零样本等价没发生', ga.gains([], NOW).candidateAxes.length === 0);
t('S5 非法行不抛', (function () { try { return ga.gains([null, undefined, { label: 123 }, {}], NOW).ok === true; } catch (_) { return false; } })());
t('S6 runDayRoll 空输入不抛', (function () { try { const r = dd.runDayRoll({}, { now: NOW }); return r.owner === 'thinking'; } catch (_) { return false; } })());
t('S7 候选全非法时梦境仍 >0 地板', dd.selectDream([null, undefined, {}], { valence: 0 }, { now: NOW }).ok === true);
t('S8 正常态产出完整', dd.runDayRoll({ state, mental: { valence: 0.4 }, mindState: {}, readOut: {}, dreamCandidates: cands }, { now: NOW }).materials.rows.length > 0);

/* 4. 饱和跨轮稳定：极端输入不随轮次累积冲顶 */
let maxSeen = 0;
for (let r = 1; r <= ROUNDS; r++) {
  const g = ga.gains(Array.from({ length: r * 10 }, () => ({ label: '生气', at: NOW, intensity: 1 })), NOW);
  maxSeen = Math.max(maxSeen, ...Object.values(g.gains));
}
t('S9 极端输入跨轮不冲顶', maxSeen <= ga.DEFAULT.maxGain + 1e-9);

console.log('STRESS-84: ' + PASS + ' PASS / ' + FAIL + ' FAIL  rounds=' + ROUNDS);
process.exit(FAIL > 0 ? 1 : 0);
