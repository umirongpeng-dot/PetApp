'use strict';
/** v0.8.7 压测：确定性、多轮不漂移、五态、边界。 */
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.resolve(__dirname, '..'), P = (f) => path.join(ROOT, f);
const ROUNDS = (() => { const a = process.argv.find((x) => x.startsWith('--rounds=')); return a ? Math.max(1, Math.min(200, Number(a.split('=')[1]) || 20)) : 20; })();
let PASS = 0, FAIL = 0;
function ok(n, c, d) { if (c) PASS++; else { FAIL++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } }
const S = require(P('brain/appraiseShape87.js')), E = require(P('brain/expressionPolicy87.js'));
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'str87-'));
const now = 1795500000000;
const hist = [{ valence: -0.6, at: now - 3600000, label: '生气', intensity: 0.8, stimKey: '被催' },
  { valence: -0.3, at: now - 1800000, label: '烦', intensity: 0.5, stimKey: '被催' },
  { valence: 0.1, at: now - 600000, label: '平静', intensity: 0.2, stimKey: '闲聊' }];
const state = { active: Array.from({ length: 10 }, (_, i) => ({ id: 'e' + i, valence: -0.5 + i * 0.05,
  at: now - i * 600000, uses: i % 3, closed: i % 4 === 0 })) };

let first = null, stable = true, noThrow = true;
for (let r = 0; r < ROUNDS; r++) {
  try {
    const s = S.settle({ state, mentalHistory: hist, readOut: { valence: 0.1, arousal: 0.5, M: {} } },
      { now, dir: null, brainId: 'b_s' });
    const j = JSON.stringify(s);
    if (first === null) first = j; else if (j !== first) stable = false;
    const e = E.refine({ probs: { a: 0.5, b: 0.3, c: 0.2 }, chosen: 'a', recent: ['文字-a'],
      catalog: { catOf: (n) => (n === 'a' ? '文字' : 'idle') }, seed: 'S87' });
    if (!e.ok || Object.keys(e.probs87).some((k) => e.probs87[k] <= 0)) stable = false;
  } catch (err) { noThrow = false; }
}
ok('S1 ' + ROUNDS + ' 轮无抛异常', noThrow);
ok('S2 ' + ROUNDS + ' 轮同输入同结果', stable);
ok('S3 习惯化单调且永不为零', (() => {
  let prev = 1;
  for (let n = 0; n <= 30; n++) { const g = S.habituation('k', n).aGain; if (g > prev || g <= 0) return false; prev = g; }
  return true;
})());
ok('S4 对立过程 B 幅度有界', (() => {
  for (let n = 0; n <= 50; n++) { const b = S.opponentProcess(1, n).bAfter; if (Math.abs(b) > 0.6 + 1e-9 || b > 0) return false; }
  return true;
})());
ok('S5 双指数残留随时间单调衰减', (() => {
  let prev = 1;
  for (let h = 0; h <= 24; h++) { const v = S.residual(1, h * 3600000, 0); if (v > prev + 1e-9 || v < 0) return false; prev = v; }
  return true;
})());
ok('S6 转移 ε 地板在 200 组类别对上恒 >0', (() => {
  const cats = ['', 'idle', 'clicks', '吃什么', '玩耍', '时节', '小动作', '文字', 'balance', '__nope__'];
  for (const a of cats) for (const b of cats) if (!(E.transitionWeight(a, b) >= E.EPS_T - 1e-9)) return false;
  return true;
})());
ok('S7 probs87 在 100 组随机权重下归一且不设零', (() => {
  let h = 12345; const rnd = () => { h = (h * 1103515245 + 12345) & 0x7fffffff; return h / 0x7fffffff; };
  for (let i = 0; i < 100; i++) {
    const p = { a: rnd(), b: rnd(), c: rnd() };
    const r = E.refine({ probs: p, chosen: 'a', seed: 'r' + i, catalog: {} });
    const sum = Object.keys(r.probs87).reduce((s, k) => s + r.probs87[k], 0);
    if (Math.abs(sum - 1) > 0.01 || Object.keys(r.probs87).some((k) => r.probs87[k] <= 0)) return false;
  }
  return true;
})());
ok('S8 重评永不 applied', (() => {
  for (let r = 0; r < ROUNDS; r++) {
    const q = S.offlineReappraisal(hist.map((x, i) => Object.assign({}, x, { id: 'x' + i })), now);
    if (q.applied !== false || q.callsDelta !== 0) return false;
  }
  return true;
})());
ok('S9 反刍 marks 上限 8 且不改原事件', (() => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: 'm' + i, valence: -0.8, at: now - 60000 }));
  const q = S.rumination(many, now);
  return q.marks.length <= 8 && q.closedEventsUntouched && many.length === 50;
})());
ok('S10 settle 真落盘多轮 append-only', (() => {
  for (let r = 0; r < 5; r++) S.settle({ state, mentalHistory: hist }, { now: now + r, dir: d, brainId: 'b_s' });
  return fs.readFileSync(path.join(d, S.TRACE_FILE), 'utf8').trim().split('\n').length === 5;
})());
ok('S11 五态降级', S.degradeCases() && E.degradeCases());
ok('S12 干预率无阈值无判定', (() => {
  const v = E.interventionRate(Array.from({ length: 20 }, (_, i) => ({ op: 'play', source: i % 3 ? undefined : 'host' })), now);
  return v.thresholds === null && v.judgement === null && v.manual + v.auto === 20;
})());
console.log('STRESS-87: ' + PASS + ' PASS / ' + FAIL + ' FAIL  rounds=' + ROUNDS);
if (FAIL) process.exitCode = 1;
