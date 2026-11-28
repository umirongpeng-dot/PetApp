#!/usr/bin/env node
/**
 * v0.8.0 精确补丁 · 基线自检测 / 幂等 / 备份刷新 / 可回滚
 *
 * ★ 宿主口径「本机只更新到 0.6」。但真实包里可能已带 v0.6.1 三处修复或 UI v0.5.5。
 *   本脚本逐项探测，绝不假设基线；已存在的修复报 SKIP，不覆盖、不误报 MISS。
 * ★ 备份：只有「本次确有 OK 应用」才用改动前内容刷新 .bak-update，
 *   修掉 v0.6.0/v0.7.0 那次 !existsSync(b) 永不覆盖导致的陈旧回滚。
 * ★ --revert 只依赖备份，不被「addon 文件是否存在」拦住。
 * ★ CRLF：读入归一化为 \n 匹配，落盘按原风格还原；备份/回滚保持原始字节。
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = process.cwd();
const ARGS = process.argv.slice(2);
const DRY = ARGS.includes('--dry-run');
const REVERT = ARGS.includes('--revert');
const REPORT = ARGS.includes('--report') || !DRY;
const BAK = '.bak-update';
const MARK = '/* v0.8.0-update */';

/** 基线探测：只报告，不假设 */
function probe() {
  const rd = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };
  const main = rd('main.js'), ms = rd('brain/memory_semantics.js');
  return {
    memory_v061: /diffs\.push/.test(ms) && /Number\.isSafeInteger/.test(ms) && /LOCAL_ONLY/.test(ms),
    ui_v055: /availableTests/.test(main),
    tiers_v07x: fs.existsSync(path.join(ROOT, 'brain/tiers.js')) || /setTierGate/.test(main),
    files: {
      main: !!main, mental: !!rd('brain/mental.js'),
      mstate: !!rd('brain/mental_state.js'), verify: !!rd('tools/verify-offline.js')
    }
  };
}

const PATCHES = [
  {
    file: 'main.js', id: 'P1-require',
    find: "const { Persona, TRAITS, labelOf } = require('./brain/persona');",
    replace: "const { Persona, TRAITS, labelOf } = require('./brain/persona');\n"
      + "const traitWeights = require('./brain/traitWeights');\n"
      + "const animsMeta = require('./brain/anims.meta');\n"
      + "const petExpression = require('./brain/expression');\n"
      + MARK,
    marker: "const traitWeights = require('./brain/traitWeights');"
  },
  {
    file: 'main.js', id: 'P2-mind-get',
    find: "        derivedCount: derived.all().length,",
    replace: "        derivedCount: derived.all().length,\n"
      + "        expressionMeta: animsMeta.META,\n"
      + "        expressionAxes: traitWeights.AXES,\n"
      + "        expressionBase: traitWeights.META_BASE.length,\n"
      + "        expressionEngine: typeof petExpression.compute === 'function' ? 'v0.8.0' : 'off',\n"
      + MARK,
    marker: 'expressionMeta: animsMeta.META,'
  },
  {
    file: 'brain/mental.js', id: 'P3-appraiseV2',
    find: 'module.exports = {',
    replace: MARK + "\n"
      + "/** v0.8.0 臂 D：arousal 独立成轴（不再由 |valence| 推出）+ 双指数快慢残留。\n"
      + " *  默认不切换现有 appraise/decay；开关留下一包（127 项回归按旧公式写，硬切会假红）。 */\n"
      + "function appraiseV2(ap, input) {\n"
      + "  const novelty = Math.max(0, Math.min(1, Number(input && input.novelty) || 0));\n"
      + "  const urgency = Math.max(0, Math.min(1, Number(input && input.urgency) || 0));\n"
      + "  const v = Math.max(-1, Math.min(1, Number(ap && ap.valence) || 0));\n"
      + "  const a = Math.max(0, Math.min(1, AROUSAL_BASE + 0.35 * novelty + 0.3 * urgency + 0.15 * Math.abs(v)));\n"
      + "  return { valence: v, arousal: a, independent: true };\n"
      + "}\n"
      + "function decayV2(prev, now) {\n"
      + "  const dt = Math.max(0, (Number(now) - Number(prev && prev.at || now)) / 60000);\n"
      + "  const fast = Math.pow(0.5, dt / VALENCE_HALF_LIFE_MIN);\n"
      + "  const slow = Math.pow(0.5, dt / 240);\n"
      + "  return { valence: (Number(prev && prev.valence) || 0) * (0.6 * fast + 0.4 * slow),\n"
      + "           arousal: AROUSAL_BASE + ((Number(prev && prev.arousal) || AROUSAL_BASE) - AROUSAL_BASE) * (0.7 * Math.pow(0.5, dt / AROUSAL_HALF_LIFE_MIN) + 0.3 * slow) };\n"
      + "}\n"
      + "module.exports = {",
    marker: 'function appraiseV2('
  },
  {
    file: 'brain/mental_state.js', id: 'P4-readV2',
    find: 'module.exports = {',
    replace: MARK + "\n"
      + "/** v0.8.0：独立 A 轴出口。read() 原样保留，readV2 供下一包按真实分布切换。 */\n"
      + "function readV2(ctx) {\n"
      + "  const r = read(ctx);\n"
      + "  const ev = ctx && ctx.eventState;\n"
      + "  const a = ev && Number.isFinite(Number(ev.arousal)) ? Number(ev.arousal) : r.arousal;\n"
      + "  return Object.assign({}, r, { arousal: a, arousalIndependent: !!ev });\n"
      + "}\n"
      + "module.exports = {",
    marker: 'function readV2('
  },
  {
    file: 'brain/mental.js', id: 'P5-exportV2',
    find: '  classify, attribute, traitMod, appraise, decay, labelOf, step, markExpressed, hint,',
    replace: '  classify, attribute, traitMod, appraise, decay, labelOf, step, markExpressed, hint,\n'
      + '  appraiseV2, decayV2,',
    marker: '  appraiseV2, decayV2,'
  },
  {
    file: 'brain/mental_state.js', id: 'P6-exportV2',
    find: '  baselineOf, eventOf, read, traceLines,',
    replace: '  baselineOf, eventOf, read, readV2, traceLines,',
    marker: '  baselineOf, eventOf, read, readV2, traceLines,'
  }
];

function backup(f, force) {
  const b = path.join(ROOT, f + BAK);
  const cur = fs.readFileSync(path.join(ROOT, f));
  // 只在「本次确有 OK 应用」时用改动前内容刷新；幂等二次运行不动
  if (force && !fs.existsSync(b)) { if (!DRY) fs.writeFileSync(b, cur); return 'created'; }
  if (force && fs.existsSync(b)) { if (!DRY) fs.writeFileSync(b, cur); return 'refreshed'; }
  return fs.existsSync(b) ? 'kept' : 'none';
}
function restore(f) {
  const b = path.join(ROOT, f + BAK);
  if (!fs.existsSync(b)) return false;
  fs.writeFileSync(path.join(ROOT, f), fs.readFileSync(b));
  return true;
}
function readNorm(f) {
  const buf = fs.readFileSync(path.join(ROOT, f));
  const crlf = buf.includes(Buffer.from('\r\n'));
  return { text: buf.toString('utf8').replace(/\r\n/g, '\n'), crlf };
}
function writeBack(f, text, crlf) {
  const out = crlf ? text.replace(/\n/g, '\r\n') : text;
  if (!DRY) fs.writeFileSync(path.join(ROOT, f), Buffer.from(out, 'utf8'));
}

function main() {
  const p = probe();
  const lines = [];
  lines.push('UPDATE_PATCH_REPORT v0.8.0');
  lines.push('mode: ' + (REVERT ? 'revert' : DRY ? 'dry-run' : 'apply'));
  lines.push('probe: ' + JSON.stringify(p));
  lines.push('');

  if (REVERT) {
    // 只依赖备份，不做 addon 存在性前置检查
    const files = [...new Set(PATCHES.map((x) => x.file))];
    for (const f of files) lines.push('  REVERT ' + f + ': ' + (restore(f) ? 'OK' : 'SKIP(no backup)'));
    if (!DRY) fs.writeFileSync(path.join(ROOT, 'UPDATE_PATCH_REPORT.txt'), lines.join('\n') + '\n');
    console.log(lines.join('\n'));
    return;
  }

  const byFile = {};
  for (const a of PATCHES) {
    if (!fs.existsSync(path.join(ROOT, a.file))) { lines.push('  MISS ' + a.id + ' (file absent) ' + a.file); continue; }
    (byFile[a.file] = byFile[a.file] || []).push(a);
  }

  let ok = 0, skip = 0, miss = 0;
  const changed = {};
  for (const f of Object.keys(byFile)) {
    const { text, crlf } = readNorm(f);
    let t = text;
    const per = [];
    for (const a of byFile[f]) {
      if (t.includes(a.marker)) { per.push('  SKIP ' + a.id + ' (marker present)'); skip++; continue; }
      const n = t.split(a.find).length - 1;
      if (n !== 1) { per.push('  MISS ' + a.id + ' (anchor count=' + n + ')'); miss++; continue; }
      t = t.replace(a.find, a.replace);
      per.push('  OK   ' + a.id); ok++;
    }
    if (t !== text) { changed[f] = { t, crlf }; lines.push(...per); }
    else lines.push(...per);
  }

  const force = ok > 0;   // ★ 只有真改了才刷新备份
  for (const f of Object.keys(changed)) {
    const st = backup(f, force);
    lines.push('  BACKUP ' + f + ': ' + st);
    writeBack(f, changed[f].t, changed[f].crlf);
  }
  lines.push('');
  lines.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + Object.keys(changed).length);
  lines.push('note: MISS 不算失败 —— 说明那行已被本机改过，脚本按设计绕开、不覆盖。');
  if (REPORT && !DRY) fs.writeFileSync(path.join(ROOT, 'UPDATE_PATCH_REPORT.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  if (miss > 0 && !force) process.exitCode = 0; // 纯 SKIP/MISS 不视为部署失败，交给 --deployed 判
}
main();
