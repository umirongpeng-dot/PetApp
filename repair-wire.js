/* eslint-disable no-eval */
'use strict';
/*
 * 一次性接线修复 · 不修改框架任何文件
 *
 * 背景：brain/expert/wire.js 的 LEGACY_PATCH 是「15:26 快照里 v1.0 补丁」的
 * 逐字常量。本机 main.js 的 v1.0 是更早/自改的变体：没有 typeof gate 守卫、
 * 没有 ex.warn、catch 注释也不同，逐字匹配必然失败 ->
 * OLD-PATCH-UNREMOVABLE。wire.js 保守停下是对的，错的是我假设了唯一原文。
 *
 * 本脚本按「结构」切除任意 v1.x 专家块（锚点后、v1GatewayChat 前），
 * 再从 wire.js 里正则提取当前 PATCH 原文打上 —— 单一真源，不复制第二份。
 * 打完立刻 node --check 语法校验，失败自动回滚备份。
 *
 * 用法：--selfcheck / --dry-run / --apply / --status
 * 退出码：0 成功，1 失败（任何一步失败都不写坏文件）
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const ROOT = __dirname;
const MAIN = path.join(ROOT, 'main.js');
const WIRE = path.join(ROOT, 'brain', 'expert', 'wire.js');
const BAK_DIR = path.join(ROOT, '.bak-expert-repair');
const BAK = path.join(BAK_DIR, 'main.js');
const ANCHOR = 'async function v1Chat(messages, opts) {';
const START_RE = /^\s*\/\* === expert-framework v1\.\d/;
const END_RE = /^\s*\} catch \(_\) \{ \/\* fail-closed/;
const END_MARK_RE = /^\s*\/\* === expert-framework v1\.\d+ END === \*\//;
const TOGGLE_BLOCKS = [
  '/* === EXPERT-TOGGLE BEGIN (main.js) === */',
  '/* === EXPERT-TOGGLE END (main.js) === */',
];

function fail(reason, extra) {
  return Object.assign({ ok: false, reason }, extra || {});
}

/* 从 wire.js 提取 PATCH 数组原文（与 audit.js S-14 同一手法，单一真源） */
function readPatch() {
  if (!fs.existsSync(WIRE)) return fail('WIRE-NOT-FOUND', { path: WIRE });
  const w = fs.readFileSync(WIRE, 'utf8');
  const m = w.match(/const PATCH = (\[[\s\S]*?\])\.join\('\\n'\);/);
  if (!m) return fail('PATCH-EXTRACT-FAILED');
  try { return { ok: true, patch: eval(m[1]).join('\n') }; }
  catch (e) { return fail('PATCH-EVAL-FAILED', { msg: e.message }); }
}

/* 与 wire.js 同口径的锚点扫描：跳过块注释内、行首 // 的假锚点 */
function anchorIndexes(src) {
  const out = [];
  let i = 0, inBlock = false;
  while (i < src.length) {
    if (!inBlock && src.startsWith('/*', i)) { inBlock = true; i += 2; continue; }
    if (inBlock && src.startsWith('*/', i)) { inBlock = false; i += 2; continue; }
    if (!inBlock && src.startsWith(ANCHOR, i)) {
      const lineStart = src.lastIndexOf('\n', i) + 1;
      if (!/^\s*\/\//.test(src.slice(lineStart, i))) out.push(i);
    }
    i++;
  }
  return out;
}

/*
 * 结构化切除：只动 v1Chat 锚点后紧邻的专家块。
 * 边界 = 首个 expert-framework 注释行 -> fail-closed catch 行 -> 可选 END 标记行。
 * 五条硬校验，任一条不过就停，绝不猜、绝不整文件覆盖。
 */
function stripExpertBlock(src) {
  const idxs = anchorIndexes(src);
  if (idxs.length !== 1) return fail('ANCHOR-NOT-UNIQUE', { anchorCount: idxs.length });
  const lines = src.split('\n');
  // 锚点所在行（0-based）
  let ai = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(ANCHOR) && !/^\s*\/\//.test(lines[i])) {
      if (ai >= 0) return fail('ANCHOR-LINE-NOT-UNIQUE');
      ai = i;
    }
  }
  if (ai < 0) return fail('ANCHOR-LINE-NOT-FOUND');

  let s = -1;
  for (let i = ai + 1; i < Math.min(ai + 4, lines.length); i++) {
    if (START_RE.test(lines[i])) { s = i; break; }
  }
  if (s < 0) return fail('NO-EXPERT-BLOCK');

  let e = -1;
  for (let i = s + 1; i < Math.min(s + 60, lines.length); i++) {
    if (END_RE.test(lines[i])) { e = i; break; }
  }
  if (e < 0) return fail('EXPERT-BLOCK-UNTERMINATED', { startLine: s + 1 });

  let last = e;
  if (lines[e + 1] && END_MARK_RE.test(lines[e + 1])) last = e + 1;

  const seg = lines.slice(s, last + 1);
  const segText = seg.join('\n');
  // ① 必须真的是我们的专家补丁
  if (!/ex\.answer\(/.test(segText)) return fail('SEGMENT-NOT-EXPERT-PATCH');
  // ② 不许越过 v1GatewayChat / 混进其它声明
  if (/v1GatewayChat|ipcMain\.handle|^\s*(async )?function\s/m.test(segText))
    return fail('SEGMENT-BOUNDARY-SUSPECT');
  // ③ 不许出现第二个专家起始标记
  if (seg.filter((l) => START_RE.test(l)).length !== 1)
    return fail('SEGMENT-MULTIPLE-MARKERS');
  // ④ v1.1 块必须有 END 标记（v1.0 变体没有）
  const isV11 = /v1\.1/.test(lines[s]);
  if (isV11 && last === e) return fail('V11-END-MARK-MISSING');

  const out = lines.slice(0, s).concat(lines.slice(last + 1)).join('\n');
  return {
    ok: true, src: out, removedLines: last - s + 1,
    removedFrom: s + 1, removedTo: last + 1,
    variant: isV11 ? 'v1.1' : (lines[s].includes('v1.0') ? 'v1.0-variant' : 'v1.x-variant'),
    marker: lines[s].trim(),
  };
}

function status() {
  if (!fs.existsSync(MAIN)) return fail('MAIN-NOT-FOUND', { path: MAIN });
  const src = fs.readFileSync(MAIN, 'utf8');
  const idxs = anchorIndexes(src);
  return {
    ok: true,
    main: MAIN,
    bytes: Buffer.byteLength(src, 'utf8'),
    anchorCount: idxs.length,
    version: src.includes('v1.1 BEGIN') ? 'v1.1'
      : (/\/\* === expert-framework v1\.\d/.test(src) ? 'v1.0-or-variant' : 'none'),
    toggleBlocks: TOGGLE_BLOCKS.map((b) => ({ mark: b.slice(0, 46), present: src.includes(b) })),
    exAnswerCount: (src.match(/ex\.answer\(/g) || []).length,
    repairBackup: fs.existsSync(BAK),
  };
}

/* 内嵌回归夹具：用户真机 v1.0 变体（无 typeof gate 守卫 / catch 注释不同） */
function selfcheck() {
  const fixture = [
    'async function v1Chat(messages, opts) {',
    '  /* === expert-framework v1.0：显式调用一层（A 档 / 未命中弃权） === */',
    '  try {',
    "    const ex = require('./brain/expert');",
    '    const u = ex.lastUserText(messages);',
    '    let blocked = false;',
    '    try {',
    '      const cls = gate.classify({ id: "reply", text: u }, {});',
    '      blocked = !!(cls && cls.blocked);',
    '    } catch (_) { blocked = true; }   // 拿不到 gate 结论 → 保守弃权',
    '    const hit = ex.answer(u, { history: messages, boundaryBlocked: blocked });',
    '    if (hit && hit.ok) return hit.text.trim();',
    '  } catch (_) { /* fail-closed：专家层失败等同没接，保持原行为 */ }',
    "  const r = await v1GatewayChat('chat', messages, opts); // V2.0",
    '  return r.text;',
    '}',
  ].join('\n');
  const r = stripExpertBlock(fixture);
  if (!r.ok) return fail('SELFCHECK-STRIP-FAILED', { detail: r });
  if (r.variant !== 'v1.0-variant') return fail('SELFCHECK-VARIANT-WRONG', { got: r.variant });
  if (!r.src.includes("const r = await v1GatewayChat('chat'")) return fail('SELFCHECK-HOST-LOST');
  if (r.src.includes('expert-framework')) return fail('SELFCHECK-MARKER-RESIDUE');
  const p = readPatch();
  if (!p.ok) return fail('SELFCHECK-PATCH-FAILED', { detail: p });
  if (!p.patch.includes('v1.1 BEGIN') || !p.patch.includes('typeof config'))
    return fail('SELFCHECK-PATCH-NOT-V162');
  // 打回 PATCH，确认能被 wire.js 识别为 ALREADY-INSTALLED 的形状
  const idx = r.src.indexOf(ANCHOR) + ANCHOR.length;
  const installed = r.src.slice(0, idx) + '\n' + p.patch + r.src.slice(idx);
  if (!installed.includes('\n' + p.patch)) return fail('SELFCHECK-PATCH-SHAPE');
  if ((installed.match(/ex\.answer\(/g) || []).length !== 1)
    return fail('SELFCHECK-DOUBLE-WIRING');
  return { ok: true, removedLines: r.removedLines, variant: r.variant,
    note: '用户真机 v1.0 变体可结构化切除；PATCH 来自 wire.js 原文；打回后 ex.answer 恰好 1 处' };
}

function apply(dry) {
  if (!fs.existsSync(MAIN)) return fail('MAIN-NOT-FOUND', { path: MAIN });
  const p = readPatch();
  if (!p.ok) return p;
  const src = fs.readFileSync(MAIN, 'utf8');

  if (src.includes('v1.1 BEGIN') && src.includes('\n' + p.patch)) {
    return { ok: true, reason: 'ALREADY-INSTALLED', version: 'v1.1', written: 0 };
  }

  const stripped = stripExpertBlock(src);
  if (!stripped.ok) {
    // 没有专家块也允许：直接从干净宿主打 v1.1（等价于 wire.js 首次 apply）
    if (stripped.reason !== 'NO-EXPERT-BLOCK') return stripped;
    stripped.src = src;
    stripped.variant = 'none';
    stripped.removedLines = 0;
  }

  const idxs = anchorIndexes(stripped.src);
  if (idxs.length !== 1) return fail('ANCHOR-NOT-UNIQUE-AFTER-STRIP', { anchorCount: idxs.length });
  const at = idxs[0] + ANCHOR.length;
  const next = stripped.src.slice(0, at) + '\n' + p.patch + stripped.src.slice(at);

  // 硬校验：产物里专家接线恰好 1 处，宿主原链路、开关块都还在
  if ((next.match(/ex\.answer\(/g) || []).length !== 1) return fail('POSTCHECK-DOUBLE-WIRING');
  if (!next.includes('v1GatewayChat')) return fail('POSTCHECK-HOST-LOST');
  for (const b of TOGGLE_BLOCKS) if (src.includes(b) && !next.includes(b))
    return fail('POSTCHECK-TOGGLE-LOST', { mark: b.slice(0, 46) });

  if (dry) return { ok: true, dryRun: true, written: 0,
    wouldRemoveLines: stripped.removedLines, upgradedFrom: stripped.variant,
    anchorCount: 1, toggleBlocksKept: TOGGLE_BLOCKS.filter((b) => next.includes(b)).length };

  // 备份（只此一份，不覆盖已有）
  if (!fs.existsSync(BAK_DIR)) fs.mkdirSync(BAK_DIR, { recursive: true });
  if (!fs.existsSync(BAK)) fs.writeFileSync(BAK, src, 'utf8');

  fs.writeFileSync(MAIN, next, 'utf8');

  // 语法校验；失败立即回滚，绝不留下坏 main.js
  const chk = cp.spawnSync(process.execPath, ['--check', MAIN], { encoding: 'utf8' });
  if (chk.status !== 0) {
    fs.writeFileSync(MAIN, src, 'utf8');
    return fail('SYNTAX-CHECK-FAILED-ROLLED-BACK', { stderr: String(chk.stderr || '').slice(0, 400) });
  }
  return { ok: true, written: 1, upgradedFrom: stripped.variant,
    removedLines: stripped.removedLines, syntaxCheck: 'PASS',
    backup: path.relative(ROOT, BAK).replace(/\\/g, '/'),
    note: 'v1.0 变体已按结构切除；PATCH 原文取自 wire.js；4 处开关补丁原样保留' };
}

function main() {
  const a = process.argv.slice(2);
  let r;
  if (a.indexOf('--selfcheck') >= 0) r = selfcheck();
  else if (a.indexOf('--status') >= 0) r = status();
  else r = apply(a.indexOf('--dry-run') >= 0);
  console.log('EXPERT-REPAIR 接线修复 [' + (a.indexOf('--selfcheck') >= 0 ? 'selfcheck'
    : a.indexOf('--status') >= 0 ? 'status' : a.indexOf('--dry-run') >= 0 ? 'dry-run' : 'apply') + ']');
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}
main();
