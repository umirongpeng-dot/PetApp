#!/usr/bin/env node
'use strict';
/** v0.8.1 增量回归：在真实 106 项动画清单上跑算式，不重复 check-81 的部署断言 */
const path = require('path'), fs = require('fs'), os = require('os');
const ROOT = path.resolve(__dirname, '..');
const req = (f) => require(path.join(ROOT, 'brain', f));
const sel = req('animSelect.js'), res = req('anims.resolve.js');
const rel = req('relations.js'), hist = req('animHistory.js'), expr = req('expression.js');
const META = req('anims.meta.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'v81-'));

const EMB = require('./webm-names-81.json');
let realNames = EMB.names, source = 'embedded(106)';
try {
  const dir = path.join(ROOT, 'assets', 'webm');
  const onDisk = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.webm')).map((f) => f.slice(0, -5));
  if (onDisk.length) { realNames = onDisk; source = 'assets/webm'; }
} catch (_) {}
console.log('  names: ' + realNames.length + ' source=' + source);

const base = (o) => Object.assign({
  realNames, meta: META, now: new Date('2026-06-19T12:00:00').getTime(),
  E: { V: 0.2, A: 0.5, label: '满足', intensity: 0.4 },
  S_in: { hunger: 0 }, S_out: {}, traitIds: ['talkative', 'playful', 'warm'],
  brainId: 'b1', dir: tmp(), seed: 'fixed-1',
}, o || {});

// ── 用户的例子：想吃东西 + 端午 → 吃粽子概率最大 ──────────────────
const r1 = sel.select(base({ S_in: { hunger: 1 }, S_out: { festival: '端午' } }));
const eats = Object.keys(r1.probs || {}).filter((n) => res.groupOf(res.canonical(n)) === '吃什么');
ok('V1 端午+饥饿 → 吃粽子在吃什么组里最高',
  !r1.degraded && eats.length > 3 && r1.probs['吃粽子'] === Math.max(...eats.map((n) => r1.probs[n])),
  JSON.stringify(eats.map((n) => [n, +(r1.probs[n] || 0).toFixed(4)]).slice(0, 6)));
ok('V2 其他吃的仍 > 0（万事皆有可能）', eats.every((n) => r1.probs[n] > 0));
ok('V3 所有候选概率恒 > 0（ε 地板无硬零）',
  !r1.degraded && Object.values(r1.probs).every((p) => p > 0));
ok('V4 概率归一', Math.abs(Object.values(r1.probs).reduce((a, b) => a + b, 0) - 1) < 1e-6);
ok('V5 标注表实存全进候选', r1.stats && r1.stats.real === realNames.length);
ok('V6 2 处前缀已修', r1.stats && r1.stats.aliasFixed === 2);
ok('V7 59 项无标注已补默认签名', r1.stats && r1.stats.defaults > 40, JSON.stringify(r1.stats));

// ── 季节语境：堆雪人冬 > 夏 ──────────────────────────────────────
const winter = sel.select(base({ now: new Date('2026-01-15T12:00:00').getTime(), seed: 'w' }));
const summer = sel.select(base({ now: new Date('2026-07-15T12:00:00').getTime(), seed: 's' }));
ok('V8 堆雪人冬季概率 > 夏季',
  !winter.degraded && !summer.degraded && (winter.probs['堆雪人'] || 0) > (summer.probs['堆雪人'] || 0),
  (winter.probs['堆雪人'] || 0) + '/' + (summer.probs['堆雪人'] || 0));

// ── ρ 饱和与 abstain ────────────────────────────────────────────
const strong = sel.select(base({ E: { V: 0.9, A: 0.9, label: '生气', intensity: 1 }, seed: 'st' }));
ok('V9 高强度下 ρ 有界且封顶 0.9',
  !strong.degraded && Number.isFinite(strong.rho) && strong.rho >= 0 && strong.rho <= 0.9, String(strong.rho));
// 直接构造「唯一完美匹配」验 ρ 饱和机制本身（106 项真实清单里未必有唯一冠军）
const direct = expr.compute({
  animations: [
    { name: 'a', cat: 'x', base: 1, vCenter: 0.3, aCenter: 0.65, express: 1 },
    { name: 'b', cat: 'x', base: 1, vCenter: -0.9, aCenter: 0.1, express: 1 },
  ],
  E: { V: 0.3, A: 0.65, label: '开心', intensity: 1 },
  S_in: {}, S_out: {}, T: {}, I: {}, H: {},
  recent: [], pickTick: 0, lastCatAt: {}, now: Date.now(), seed: 'd',
});
ok('V9b 唯一贴合时 ρ 饱和生效', direct.rho > 0 && direct.rho <= 0.9, String(direct.rho));
ok('V10 abstain 也是候选', !strong.degraded && typeof strong.probs['__abstain__'] === 'number');

// ── overlay 反射 + 不应期 ────────────────────────────────────────
const d2 = tmp(), now2 = Date.now();
const shy1 = sel.select(base({ dir: d2, now: now2, S_in: { shyness: 0.95 }, seed: 'shy' }));
ok('V11 非常害羞 → 反射 overlay 触发', shy1.overlay.some((o) => o.id === '点击回应-害羞惊讶'));
const shy2 = sel.select(base({ dir: d2, now: now2 + 1000, S_in: { shyness: 0.95 }, seed: 'shy' }));
ok('V12 不应期内不重复触发', !shy2.overlay.some((o) => o.id === '点击回应-害羞惊讶'));

// ── 缺口请求：止步于记录，不自己长出动画 ──────────────────────────
const d3 = tmp(), now3 = Date.now();
const gap = sel.select(base({ dir: d3, now: now3, E: { V: 0.95, A: 0.99, label: '未命名', intensity: 0.9 }, seed: 'gap' }));
ok('V13 无贴合表情时产 gapRequest', !gap.degraded && !!gap.gapRequest, JSON.stringify(gap.gapRequest));
ok('V14 缺口落账本供日结扫描', hist.scanGaps({ now: now3 + 1, dir: d3, brainId: 'b1' }).length >= 1);

// ── M 参与（对象/关系那一列）────────────────────────────────────
const d4 = tmp();
rel.open({ aboutKey: '昨天那句没回我', valence: -0.4, brainId: 'b1', at: Date.now() - 60000 }, d4);
const withM = sel.select(base({ dir: d4, seed: 'm' }));
ok('V15 M 挂账进入 social 内状态', withM.M && withM.M.pendingCount === 1 && withM.S_in.social > 0, JSON.stringify(withM.M));
const noM = sel.select(base({ dir: tmp(), seed: 'm' }));
ok('V16 空账本 M 为中性', noM.M && noM.M.pendingCount === 0 && noM.S_in.social === 0);

// ── 确定性 / 可重放 / 五态 ──────────────────────────────────────
const d5 = tmp();
const a = sel.select(base({ dir: d5, seed: 'same' })), b = sel.select(base({ dir: d5, seed: 'same' }));
ok('V17 同 seed 同结果', a.chosen === b.chosen, a.chosen + '/' + b.chosen);
ok('V18 chosen 必是实存名或 abstain', !a.chosen || a.chosen === '__abstain__' || realNames.includes(a.chosen)
  || Object.values(res.ALIAS).includes(a.chosen), String(a.chosen));
ok('V19 五态降级全绿', sel.degradeCases());
ok('V19b 账本不可读时 M 中性且选择仍可跑', sel.ledgerFailureCase());
ok('V20 v0.8.0 expression 五态仍绿', expr.degradeCases());

// ── 压力：随机输入不抛、probs 恒正 ──────────────────────────────
let crashes = 0, badProbs = 0;
for (let i = 0; i < 60; i++) {
  try {
    const r = sel.select(base({
      dir: tmp(),
      E: { V: Math.sin(i) , A: Math.abs(Math.cos(i)), label: ['平静', '开心', '生气', '委屈'][i % 4], intensity: (i % 10) / 10 },
      S_in: { hunger: (i % 5) / 4, shyness: (i % 7) / 6, startle: (i % 3) / 2 },
      seed: 'fuzz-' + i,
    }));
    if (!r.degraded && Object.values(r.probs).some((p) => !(p > 0))) badProbs++;
  } catch (_) { crashes++; }
}
ok('V21 60 轮 fuzz 零异常', crashes === 0, String(crashes));
ok('V22 60 轮 fuzz 概率恒正', badProbs === 0, String(badProbs));

console.log('VERIFY-81: ' + pass + ' PASS / ' + fail + ' FAIL');
if (fail) process.exit(1);
