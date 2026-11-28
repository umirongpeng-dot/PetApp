#!/usr/bin/env node
'use strict';
/**
 * P0 决策质量评测集 runner
 * ------------------------------------------------------------
 * 不用 electron / LLM / onnxruntime；纯 Node + 临时目录 + 假时钟。
 * 输出三类可回归指标：hit@K、隐私隔离误召回、提案校验准确率。
 *
 * 诚实边界：触发式写（shouldRecall / STRONG_RULES）在 main.js 且依赖
 * Electron 上下文，本集覆盖不到「该记没记 / 不该记乱记」。那部分需要
 * 宿主侧标注样本，见 README-MEMORY.txt 的 P0 待办。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const { Memory } = require(path.join(ROOT, 'brain', 'memory'));
const sem = require(path.join(ROOT, 'brain', 'memory_semantics'));
const SAMPLES = require(path.join(ROOT, 'data', 'memory-eval-samples.json'));
const NOW = 1700000000000;

function mk() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peteval-'));
  const m = new Memory({
    dir, indexDir: path.join(dir, 'index'), diaryDir: path.join(dir, 'diary'),
    now: () => NOW,
  });
  return { m, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runRecall(cases) {
  let hit = 0;
  const misses = [];
  for (const c of cases) {
    const { m, cleanup } = mk();
    try {
      for (const s of c.seed) m.addEvent(Object.assign({ at: NOW }, s));
      const rows = m.recall(c.query, { k: c.k || 3, now: NOW });
      const ok = rows.some((e) => String(e.text).includes(c.expect));
      if (ok) hit++; else misses.push(c.id + '（期望含「' + c.expect + '」，实得 ' + rows.length + ' 条）');
    } finally { cleanup(); }
  }
  return { hit, total: cases.length, misses, rate: cases.length ? hit / cases.length : 1 };
}

function runIsolation(cases) {
  let pass = 0;
  const bad = [];
  for (const c of cases) {
    const { m, cleanup } = mk();
    try {
      for (const s of c.seed) m.addEvent(Object.assign({ at: NOW }, s));
      const rows = m.recall(c.query, { k: 12, now: NOW });
      const leaked = rows.filter((e) => e.source === 'journal' || e.kind === 'dream');
      if (leaked.length === c.expectHits) pass++;
      else bad.push(c.id + '（泄漏 ' + leaked.length + ' 条）');
    } finally { cleanup(); }
  }
  return { hit: pass, total: cases.length, misses: bad, rate: cases.length ? pass / cases.length : 1 };
}

function runProposals(cases) {
  let pass = 0;
  const bad = [];
  for (const c of cases) {
    const v = sem.validateProposal(c.proposal);
    if (v.ok === Boolean(c.expectValid)) pass++;
    else bad.push(c.id + '（期望 ' + c.expectValid + '，实得 ' + v.ok + '：' + (v.reason || '') + '）');
  }
  return { hit: pass, total: cases.length, misses: bad, rate: cases.length ? pass / cases.length : 1 };
}

function pct(x) { return (x * 100).toFixed(1) + '%'; }

const r = runRecall(SAMPLES.recall);
const i = runIsolation(SAMPLES.isolation);
const p = runProposals(SAMPLES.proposals);
const lines = [
  '记忆库 P0 决策评测集 · v' + SAMPLES.version,
  '='.repeat(52),
  '  hit@K（该召回）        ' + r.hit + '/' + r.total + '  = ' + pct(r.rate),
  '  隐私隔离（不该召回）    ' + i.hit + '/' + i.total + '  = ' + pct(i.rate),
  '  提案校验准确率          ' + p.hit + '/' + p.total + '  = ' + pct(p.rate),
  '',
  '  覆盖边界：触发式写（shouldRecall / STRONG_RULES）在 main.js 且依赖 Electron，',
  '  本集不覆盖「该记没记 / 不该记乱记」。需宿主侧另加标注样本（P0 待办）。',
];
if (r.misses.length) lines.push('', '  recall 未命中:', ...r.misses.map((x) => '    - ' + x));
if (i.misses.length) lines.push('', '  隔离泄漏:', ...i.misses.map((x) => '    - ' + x));
if (p.misses.length) lines.push('', '  校验不符:', ...p.misses.map((x) => '    - ' + x));
lines.push('', '='.repeat(52));
const allOk = r.misses.length === 0 && i.misses.length === 0 && p.misses.length === 0;
lines.push(allOk ? '  ALL OK' : '  有未达标项，见上');
console.log(lines.join('\n'));

// 评测集本身必须是可回归的：任何一项退化就非零退出
try {
  assert.equal(p.hit, p.total, '提案校验准确率退化');
  assert.equal(i.hit, i.total, '隐私隔离退化');
  assert.ok(r.hit >= Math.ceil(r.total * 0.8), 'hit@K 低于 80% 基线');
} catch (e) {
  console.error('\nEVAL FAIL: ' + e.message);
  process.exit(1);
}
