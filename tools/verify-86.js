#!/usr/bin/env node
'use strict';
/** VERIFY-86 · 模块行为自检（不依赖部署目录，包内可跑） */
const path = require('path'), fs = require('fs'), os = require('os');
const ROOT = (function () {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'brain/assetRebuild.js'))) return cwd;
  return path.resolve(__dirname, '..');
})();
const R = (f) => require(path.join(ROOT, 'brain', f));
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };

try {
  const ar = R('assetRebuild.js'), dr = R('dayRoll86.js'), ga = R('growthAffinity.js');
  const se = R('subEmotions.js'), dd = R('diaryDream.js');

  // AFFINITY 校验（8 项）
  const good = { 开心: { optimism: 0.4 }, 生气: { reactivity: 0.5, patience: -0.3 } };
  ok('V1 合法表通过', ar.validateAffinity(good).ok);
  ok('V2 非封闭标签丢弃', ar.validateAffinity({ 狂喜: { optimism: 0.9 } }).dropped.length === 1);
  ok('V3 自造轴丢弃', ar.validateAffinity({ 开心: { 玄学轴: 0.9 }, 生气: { reactivity: 0.4 } }).dropped.length === 1);
  ok('V4 超幅拒绝', !ar.validateAffinity({ 开心: { optimism: 9 } }).ok);
  ok('V5 全零降级', !ar.validateAffinity({ 开心: { optimism: 0 } }).ok);
  ok('V6 非对象输入降级', !ar.validateAffinity('x').ok);
  ok('V7 cells 计数正确', ar.validateAffinity(good).cells === 3);
  ok('V8 basedOn 固定', ar.AFFINITY_FILE === 'affinity.model.json');

  // 落盘与回读（6 项）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v86-'));
  const w = ar.writeAffinity(dir, good, { brainId: 'b_v', model: 'm_v', promptHash: 'p_v' });
  ok('V9 落盘成功', w.ok && w.cells === 3);
  ok('V10 meta.source=model', JSON.parse(fs.readFileSync(path.join(dir, ar.AFFINITY_FILE), 'utf8')).meta.source === 'model');
  ok('V11 回读一致', ar.readAffinity(dir).table.开心.optimism === 0.4);
  const w2 = ar.writeAffinity(dir, good, { brainId: 'b_v2' });
  ok('V12 二次写保留首份备份', w2.ok && fs.existsSync(path.join(dir, ar.AFFINITY_FILE + ar.BAK)));
  ok('V13 unknown 拒绝', ar.writeAffinity(dir, good, { brainId: 'unknown' }).unchanged === true);
  ok('V14 非法表拒绝', ar.writeAffinity(dir, { 开心: { optimism: 0 } }, { brainId: 'b_v' }).unchanged === true);

  // 子情绪换脑（4 项）
  const rows = [
    { parent: '生气', label: '被催到手抖', vCenter: -0.5, aCenter: 0.7, spread: 0.25 },
    { parent: '玄学', label: '非法', vCenter: 0, aCenter: 0.5, spread: 0.2 },
  ];
  const s = ar.rebuildSubEmotions(dir, rows, { brainId: 'b_v', model: 'm_v' }, se);
  ok('V15 子情绪重跑成功', s.ok && s.rows === 1 && s.dropped === 1);
  const sd = JSON.parse(fs.readFileSync(path.join(dir, se.FILE), 'utf8'));
  ok('V16 parent 仍封闭且带 brainId', sd.rows.every((r) => se.PARENTS.includes(r.parent)) && sd.meta.brainId === 'b_v');
  ok('V17 空行降级', ar.rebuildSubEmotions(dir, [], { brainId: 'b_v' }, se).unchanged === true);
  ok('V18 unknown 不写盘', ar.rebuildSubEmotions(fs.mkdtempSync(path.join(os.tmpdir(), 'v86u-')), rows,
    { brainId: 'unknown' }, se).unchanged === true);

  // 派生词证据（4 项）
  const dp = path.join(dir, 'derived.json');
  fs.writeFileSync(dp, JSON.stringify({ meta: { noteClean: true }, rows: [
    { label: '甲', source: 'model' }, { label: '乙', source: 'model' }, { label: '丙', source: 'template' }] }));
  const ev = ar.derivedEvidence(dp, 2);
  ok('V19 行数==模型条数', ev.matchesExpected && ev.modelRows === 2);
  ok('V20 label 互异', ev.distinct);
  ok('V21 note 无旧模板文案', ev.noteClean);
  ok('V22 抄示例词可识别', (() => { fs.writeFileSync(dp, JSON.stringify({ meta: {}, rows: [{ label: '慢半拍', source: 'model' }] }));
    return ar.derivedEvidence(dp, 1).copiedExamples.length === 1; })());

  // verbose / rebuildAll（4 项）
  const v = ar.saveRaw(dir, 'RAW-86', { brainId: 'b_v' });
  ok('V23 verbose 落盘', v.ok && v.bytes > 0);
  const v2 = ar.saveRaw(dir, 'RAW-86-B', { brainId: 'b_v' });
  ok('V24 verbose append 不覆写', v2.ok && fs.readFileSync(path.join(dir, ar.RAW_FILE), 'utf8').includes('RAW-86'));
  const all = ar.rebuildAll({ affinity: good, subRows: rows, rawOutput: 'RR' },
    { dir, subEmotions: se, brainId: 'b_v', model: 'm_v' });
  ok('V25 rebuildAll 三件齐', all.ok && all.parts.affinity.ok && all.parts.subEmotions.ok && all.parts.raw.ok);
  ok('V26 rebuildAll 不变量', all.invariants.callsDelta === 0 && all.invariants.constantsUntouched === true);

  // dayRoll86（7 项）
  const state = { active: Array.from({ length: 14 }, (_, i) => ({ id: 'e' + i, text: 't' + i,
    kind: i % 3 === 0 ? 'dream' : 'fact', weight: 1 - i * 0.05 })) };
  const d1 = dr.run({ state, mental: { valence: -0.4 }, readOut: { valence: -0.4 } },
    { now: 1795000000000, dir, seed: 'v86' });
  ok('V27 run 成功归②', d1.ok && d1.owner === 'thinking');
  /* ★ 8.6 云端自查 bug#6：配额是硬上限，超限 kind 会被裁掉，条数不再恒等于 k。
   *   写死 ===8 会把「配额真生效」误判成回归。改验上限 / k / 每类不超 cap。 */
  ok('V28 默认上限 8 条且配额生效', d1.materials.rows.length > 0 && d1.materials.rows.length <= 8 &&
    d1.materials.byKindQuota === true);
  ok('V28b 每类不超 cap', (() => {
    const m = d1.materials, cnt = {};
    for (const r of m.rows) cnt[r.kind] = (cnt[r.kind] || 0) + 1;
    return Object.keys(cnt).every((k) => cnt[k] <= (m.caps[k] || 8));
  })());
  const tuned = dr.run({ state, mental: {} }, { now: 1795000000000, dir, seed: 'v86', ratios: { diaryTopK: 4 } });
  ok('V29 比例可配 8→4', tuned.materials.k === 4 && tuned.materials.rows.length > 0 && tuned.materials.rows.length <= 4);
  ok('V30 越界钳制', dr.normalizeRatios({ diaryTopK: 8e6, clipShort: -5, moodGain: NaN }).diaryTopK === 40);
  ok('V31 kind 配额', dr.applyKindQuota(
    Array.from({ length: 10 }, () => ({ kind: 'dream' })), 8, { fact: 0.6, journal: 0.3, dream: 0.2 }).rows.length <= 8);
  ok('V32 心理留痕落盘', d1.persisted.persisted && fs.existsSync(path.join(dir, dr.TRACE_FILE)));
  ok('V33 不变量', d1.invariants.callsDelta === 0 && d1.invariants.diaryDreamJsUntouched === true);

  // growthAffinity 接线（4 项）
  const traits = fs.readFileSync(path.join(ROOT, 'brain/traits.js'), 'utf8');
  ok('V34 轴映射全真实', Object.values(ga.AXIS_TRAIT).every((id) => traits.includes("id: '" + id + "'")));
  const rows2 = Array.from({ length: 10 }, (_, i) => ({ label: '开心', at: 1795000000000 - i * 36e5, intensity: 0.7 }));
  const g = ga.gains(rows2, 1795000000000);
  const p = { traits: ['calm', 'optimistic', 'patient'].map((id) => ({ id })), pendingReplace: {} };
  const q = ga.queueFromGains(p, g, { now: 1, maxQueue: 1 });
  ok('V35 真投 pendingReplace', q.queued.length === 1 && !!p.pendingReplace[q.queued[0]]);
  ok('V36 宿主优先', (() => { const p2 = { traits: p.traits, pendingReplace: { optimistic: { status: 'manual' } } };
    return ga.queueFromGains(p2, g, { now: 1, maxQueue: 3 }).skipped.some((x) => /宿主优先/.test(x.why)); })());
  ok('V37 幂等', (() => { const a = Object.keys(p.pendingReplace).length;
    ga.queueFromGains(p, g, { now: 2, maxQueue: 3 }); return Object.keys(p.pendingReplace).length === a; })());

  // 8.4 模块未被改（1 项）
  ok('V38 diaryDream 原接口仍在', typeof dd.runDayRoll === 'function' && typeof dd.consumePsych === 'function');
  fs.rmSync(dir, { recursive: true, force: true });
} catch (e) { fail++; console.log('  FAIL [模块] ' + e.message); }
console.log('VERIFY-86: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
