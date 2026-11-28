#!/usr/bin/env node
'use strict';
/** STRESS-86 · 多轮确定性 / 无状态泄漏 / 降级一致性 */
const path = require('path'), fs = require('fs'), os = require('os');
const ROOT = (function () { const c = process.cwd();
  return fs.existsSync(path.join(c, 'brain/assetRebuild.js')) ? c : path.resolve(__dirname, '..'); })();
const R = (f) => require(path.join(ROOT, 'brain', f));
const rounds = Number((process.argv.find((a) => a.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };

try {
  const ar = R('assetRebuild.js'), dr = R('dayRoll86.js'), ga = R('growthAffinity.js'), se = R('subEmotions.js');
  const state = { active: Array.from({ length: 16 }, (_, i) => ({ id: 'e' + i, text: 't' + i,
    kind: ['fact', 'journal', 'dream'][i % 3], weight: 1 - i * 0.04 })) };
  const now = 1795000000000;
  const snap = (o) => JSON.stringify(o);
  const base = dr.run({ state, mental: { valence: -0.4 }, readOut: { valence: -0.4 } },
    { now, seed: 'stable', ratios: {} });
  let deterministic = true, quotaOK = true, persistOK = true, gainOK = true, degradeOK = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's86-'));
  for (let i = 0; i < rounds; i++) {
    const r = dr.run({ state, mental: { valence: -0.4 }, readOut: { valence: -0.4 } },
      { now, seed: 'stable', dir, ratios: {} });
    if (snap(r.materials.rows) !== snap(base.materials.rows)) deterministic = false;
    if (r.materials.rows.length > 8 || !r.materials.byKindQuota) quotaOK = false;
    if (!r.persisted.persisted) persistOK = false;
    const g = ga.gains(Array.from({ length: 8 }, (_, j) => ({ label: j % 2 ? '开心' : '平静',
      at: now - j * 36e5, intensity: 0.6 })), now);
    if (!g.ok || !Array.isArray(g.candidateAxes)) gainOK = false;
    const bad = ar.rebuildAll({ affinity: { 开心: { optimism: 9 } }, subRows: [] },
      { dir, subEmotions: se, brainId: 'b_s' });
    if (!bad.unchanged) degradeOK = false;
  }
  ok('S1 同 seed 逐轮结果一致（可重放）', deterministic);
  ok('S2 抓取条数与配额不越界', quotaOK);
  ok('S3 留痕每轮真落盘', persistOK);
  ok('S4 gains 逐轮结构稳定', gainOK);
  ok('S5 非法输入逐轮整体降级', degradeOK);
  const hist = fs.readFileSync(path.join(dir, dr.TRACE_FILE), 'utf8').trim().split('\n');
  ok('S6 append-only 行数==轮数', hist.length === rounds, 'got ' + hist.length + ' want ' + rounds);
  ok('S7 每行都是合法 JSON', hist.every((l) => { try { JSON.parse(l); return true; } catch (_) { return false; } }));
  // 确定性：queueFromGains 不应产生跨轮残留
  const p = { traits: ['calm', 'optimistic', 'patient'].map((id) => ({ id })), pendingReplace: {} };
  const g = ga.gains(Array.from({ length: 6 }, (_, j) => ({ label: '开心', at: now - j * 36e5, intensity: 0.7 })), now);
  const sizes = [];
  for (let i = 0; i < rounds; i++) { ga.queueFromGains(p, g, { now: i, maxQueue: 2 }); sizes.push(Object.keys(p.pendingReplace).length); }
  ok('S8 入队幂等、无跨轮膨胀', sizes.every((n) => n === sizes[0]));
  ok('S9 槽位数不变', p.traits.length === 3);
  // 五态降级：两表逐字节不变
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 's86d-'));
  const f1 = path.join(d2, ar.AFFINITY_FILE), f2 = path.join(d2, se.FILE);
  const before = [fs.existsSync(f1) ? fs.readFileSync(f1, 'utf8') : '', fs.existsSync(f2) ? fs.readFileSync(f2, 'utf8') : ''];
  for (let i = 0; i < rounds; i++) ar.rebuildAll({ affinity: null, subRows: [] },
    { dir: d2, subEmotions: se, brainId: 'unknown' });
  const after = [fs.existsSync(f1) ? fs.readFileSync(f1, 'utf8') : '', fs.existsSync(f2) ? fs.readFileSync(f2, 'utf8') : ''];
  ok('S10 五态降级两表逐字节不变', before[0] === after[0] && before[1] === after[1]);
  ok('S11 降级不产生备份文件', !fs.existsSync(f1 + ar.BAK));
  // verbose 多轮 append
  for (let i = 0; i < rounds; i++) ar.saveRaw(dir, 'line-' + i, { brainId: 'b_s' });
  ok('S12 verbose 多轮追加不丢行', fs.readFileSync(path.join(dir, ar.RAW_FILE), 'utf8').trim().split('\n').length >= rounds);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(d2, { recursive: true, force: true });
} catch (e) { fail++; console.log('  FAIL [压测] ' + e.message); }
console.log('STRESS-86: ' + pass + ' PASS / ' + fail + ' FAIL  rounds=' + rounds);
process.exit(fail ? 1 : 0);
