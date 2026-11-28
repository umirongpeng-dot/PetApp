#!/usr/bin/env node
'use strict';
/** v0.8.3 模块级单元验证（纯 require 真跑，不依赖 Electron / 端点） */
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = (() => { const c = process.cwd(); return fs.existsSync(path.join(c, 'main.js')) ? c : path.resolve(__dirname, '..'); })();
const M = (f) => require(path.join(ROOT, 'brain', f));
let P = 0, F = 0;
const t = (n, c, d) => { if (c) P++; else { F++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ver83-'));

const MB = M('metaBase.js'), BG = M('brainGrowth.js'), SE = M('subEmotions.js'), HB = M('heartbeat.js');

// ── 基表 / 映射 ──
const ids = ['talkative', 'taciturn', 'optimistic', 'pessimistic', 'warm', 'aloof',
  'forgiving', 'vindictive', '心胸狭窄', 'curious', 'zz_unknown'];
const m = MB.mapFrom(ids);
t('V1 基表 16 项冻结', MB.META_BASE.length === 16 && Object.isFrozen(MB.META_BASE));
t('V2 全库可寻址', m.rows.length === ids.length);
t('V3 反义对同轴反极性', m.rows[0].base === m.rows[1].base && m.rows[0].polarity * m.rows[1].polarity < 0);
t('V4 跨轴可共存（记仇+豁达）', !m.conflicts.some((c) =>
  (c[0] === 'forgiving' && c[1] === 'vindictive') || (c[1] === 'forgiving' && c[0] === 'vindictive')));
t('V5 同轴反义互斥（豁达+心胸狭窄）', m.conflicts.some((c) =>
  (c[0] === 'optimistic' && c[1] === 'pessimistic') || (c[1] === 'optimistic' && c[0] === 'pessimistic')));
t('V6 未命中项 none/weak', m.rows[m.rows.length - 1].base === 'none');
t('V7 GRADES 封闭', Object.keys(MB.GRADES).length === 3);
t('V8 fold 有界', (() => { const W = Object.fromEntries(MB.BASE_IDS.map((b) => [b, 0.75])); return Object.values(MB.fold(m.rows, W)).every((v) => Math.abs(v) <= 3); })());
t('V9 fold 不受未登记权重污染', JSON.stringify(MB.fold(m.rows, {})) === '{}');
t('V10 静态表落盘', (() => { const d = tmp(); return MB.writeAssets(d, ids, { brainId: 'b1' }).payload.stats.count === ids.length; })());

// ── δ 契约 ──
t('V11 g0 全 0.5', Object.values(BG.defaults()).every((v) => v === 0.5));
t('V12 合法 δ', BG.validateDelta({ delta: { positivity: 0.1 } }).ok);
t('V13 超幅直接拒', !BG.validateDelta({ delta: { positivity: 0.99 } }).ok);
t('V14 边界值 0.25 放行', BG.validateDelta({ delta: { positivity: 0.25 } }).ok);
t('V15 负边界 -0.25 放行', BG.validateDelta({ delta: { positivity: -0.25 } }).ok);
t('V16 NaN 拒', !BG.validateDelta({ delta: { positivity: NaN } }).ok);
t('V17 非基表 id 拒', !BG.validateDelta({ delta: { bad: 0.1 } }).ok);
t('V18 全零拒', !BG.validateDelta({ delta: {} }).ok);
t('V19 整批拒（一项坏 → 全不落）', !BG.validateDelta({ delta: { positivity: 0.1, warmth: 9 } }).ok);
t('V20 applyDelta 有界', (() => { const w = BG.applyDelta(BG.G0, { positivity: 0.25 }); return w.positivity <= BG.W_MAX && w.calm === 0.5; })());
t('V21 applyDelta 忽略非基表 key', BG.applyDelta(BG.G0, { nope: 0.2 }).nope === undefined);
t('V22 派生 ε 相对偏移', BG.deriveEpsilon(BG.G0, 'positivity', 0.1) > 0.5);
t('V23 派生 ε 超幅退回母值', BG.deriveEpsilon(BG.G0, 'positivity', 0.9) === 0.5);
t('V24 白名单拒公网', !BG.LOCAL_ONLY.test('https://api.deepseek.com/v1/chat'));
t('V25 白名单允 loopback v6', BG.LOCAL_ONLY.test('http://[::1]:8090/v1/chat'));
t('V26 默认 load = template', BG.load(tmp()).meta.source === 'template');
t('V27 台账缺文件标 missing', BG.assetLedger(tmp(), tmp()).assets.every((a) => a.present === false || a.source === 'missing'));

// ── 子情绪 ──
const d2 = tmp();
t('V28 8 封闭父标签', SE.PARENTS.length === 8 && Object.isFrozen(SE.PARENTS));
t('V29 命中二维距离', SE.match(-0.6, 0.72, '生气', d2).hit);
t('V30 超界不硬凹', (() => { const r = SE.match(0.95, 0.95, '生气', d2); return !r.hit && r.parent === '生气' && 'V' in r; })());
t('V31 非 8 标签拒', !SE.validateRow({ parent: 'x', label: 'y', vCenter: 0, aCenter: 0, spread: 0.2 }).ok);
t('V32 spread 越界拒', !SE.validateRow({ parent: '生气', label: 'y', vCenter: 0, aCenter: 0, spread: 2 }).ok);
t('V33 hintOf 只返回给 UI 层', SE.hintOf({ hit: true, label: '被冤枉的憋屈' }).includes('憋屈'));
t('V34 子情绪表带版本', SE.writeAssets(d2, SE.TEMPLATE, { brainId: 'b1' }).meta.basedOn === 'PARENTS-8');
t('V35 坏行被过滤不整表失效', (() => { const d3 = tmp(); return SE.writeAssets(d3, [SE.TEMPLATE[0], { bad: 1 }], {}).rows.length === 1; })());

// ── heartbeat ──
const d3 = tmp();
t('V36 无心跳不判运行态', !HB.inspect(d3, { now: 1 }).alive);
HB.touch(d3, { pid: process.pid, at: 1000, brainId: 'b1' });
t('V37 活心跳判运行态', HB.inspect(d3, { now: 1000 + 10000 }).alive);
t('V38 超 TTL 自然过期', !HB.inspect(d3, { now: 1000 + HB.TTL_MS + 1 }).alive);
t('V39 过期后文件被清理', !fs.existsSync(HB.fileOf(d3)));
HB.touch(d3, { pid: 99999999, at: Date.now() });
t('V40 pid 不存在不判运行态', !HB.inspect(d3, { now: Date.now() }).alive);
t('V41 TTL=30s', HB.TTL_MS === 30000);
/* v0.8.4 */
// 语义不变：仍验「落在 DATA_DIR 而非 tmpdir」，但两边都走同一套 path 实现。
// 云端 Linux 恰好等于写死串 → 假绿；Windows path.sep 不同 → 假红。
const d84 = path.resolve('/data/x'), f84 = HB.fileOf(d84);
t('V42 touch 落在 DATA_DIR 而非 tmpdir', f84 === path.join(d84, HB.FILE) && path.dirname(f84) !== os.tmpdir());

console.log('VERIFY-83: ' + P + ' PASS / ' + F + ' FAIL');
process.exit(F > 0 ? 1 : 0);
