'use strict';
/**
 * v0.8.8 收口 A 档 · 部署脚本
 *
 * 真实流程：先解压覆盖到 resources\app\（新模块/工具由解压直接落位），
 * 再跑本脚本打 4 处探测式补丁。本脚本【不复制】任何新文件，只校验在位。
 *
 * 纪律（沿用 8.1~8.7 全部硬约束）：
 *   - 探测式补丁：已存在即 SKIP，不重复插入；--report 与无参数完全等价
 *   - 只打 2 个既有文件（main.js / brain/animHistory.js），.bak-88 恰好 2 份
 *   - 包体不得含 8 个本机增量文件的完整副本（member-guard-88 硬断言）
 *   - 完全不碰 tools/check-86.js、tools/apply-81.js、config.json、
 *     brain/derived.data.json、brain/anims.meta.js、panel.html / panel.js
 *   - --revert 只还原 .bak-88 两份，保留 3 个新模块（回滚后仍可再打）
 *   - 严禁 apply-83/84/86 --revert（.bak-83 不含 /version）
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const REVERT = args.includes('--revert');

const PATCHES = [
  {
    file: 'main.js', id: 'P1-require88',
    find: "const ROOT = __dirname;",
    skipIf: /dayRollEnsure88 = require/,
    repl: () => "const ROOT = __dirname;\n" +
      "/* v0.8.8 收口 A 档：日结落痕幂等补偿 + 宿主干预埋点（纯离线、零模型调用） */\n" +
      "let dayRollEnsure88 = null; try { dayRollEnsure88 = require('./brain/dayRollEnsure88'); } catch (_) {}\n" +
      "function hostIntervention88(petId, name) {\n" +
      "  try {\n" +
      "    const AH = require('./brain/animHistory');\n" +
      "    /* 复用 8.7 已预埋的生产接口：只 append，不判定、不定阈值、不触发动作 */\n" +
      "    if (typeof AH.noteIntervention === 'function')\n" +
      "      AH.noteIntervention({ name: String(name || '').slice(0, 80), label: '',\n" +
      "        brainId: String((config && config.brainId) || 'unknown') }, DATA_DIR);\n" +
      "  } catch (_) { /* 埋点失败等同什么都没发生，不影响宿主点名直发 */ }\n" +
      "}",
  },
  {
    file: 'main.js', id: 'P2-tray88',
    find: "click: () => sendCommand(s.id, { type: 'anim', name }),",
    skipIf: /hostIntervention88\(s\.id, name\)/,
    repl: () => "click: () => { hostIntervention88(s.id, name); sendCommand(s.id, { type: 'anim', name }); },",
  },
  {
    file: 'main.js', id: 'P3-dayroll88',
    find: "const flushed = box.flush(now);",
    skipIf: /dayRollEnsure88\.ensure/,
    repl: () => "/* v0.8.8：日结落痕幂等补偿（缺文件才补一行，带 ensure88 标记，非合成事件） */\n" +
      "    try { if (dayRollEnsure88) dayRollEnsure88.ensure(DATA_DIR, now, { brainId: String((config && config.brainId) || 'unknown') }); } catch (_) {}\n" +
      "\n    const flushed = box.flush(now);",
  },
  {
    file: 'brain/animHistory.js', id: 'P4-label88',
    find: "label: String(x.label || '平静').slice(0, 20),",
    skipIf: /labelSource:/,
    repl: () => "/* v0.8.8：缺省不再压成「平静」，区分「取不到」与「真的平静」；历史行不回填 */\n" +
      "    label: x.label == null ? null : String(x.label).slice(0, 20),\n" +
      "    labelSource: x.label == null ? 'absent' : 'readout',",
  },
];

const REQUIRED = [
  'brain/dayRollEnsure88.js', 'brain/eval88.js',
  'tools/diag-88.js', 'tools/check-88.js', 'tools/member-guard-88.js',
  'tools/MEMBERS-88.txt',
];

function nlOf(txt) {
  const crlf = (txt.match(/\r\n/g) || []).length;
  const lf = (txt.split('\n').length - 1) - crlf;
  return crlf > lf ? '\r\n' : '\n';
}

function doApply() {
  let guard = null;
  try { guard = require('./member-guard-88'); } catch (_) {}
  const g = guard ? guard.check(path.join(ROOT, 'tools/MEMBERS-88.txt')) : { ok: false, reason: 'member-guard-88 未落位' };
  if (!g.ok) { console.error('[88] MEMBER GUARD FAIL: ' + g.reason); process.exit(2); }

  const byFile = new Map();
  for (const p of PATCHES) {
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file).push(p);
  }
  const log = ['UPDATE88_PATCH_REPORT v0.8.8  mode=' + (DRY ? 'dry-run' : 'apply')];
  let ok = 0, skip = 0, miss = 0, changed = 0;
  for (const [rel, ps] of byFile) {
    const q = path.join(ROOT, rel);
    if (!fs.existsSync(q)) { log.push('  MISS ' + rel + ' 文件不存在'); miss += ps.length; continue; }
    const txt = fs.readFileSync(q, 'utf8');
    const nl = nlOf(txt);
    let working = txt, touched = false;
    for (const p of ps) {
      if (p.skipIf.test(working)) { log.push('  SKIP ' + p.id + ' 已存在'); skip++; continue; }
      if (!working.includes(p.find)) { log.push('  MISS ' + p.id + ' 锚点未命中'); miss++; continue; }
      if (!DRY) { working = working.replace(p.find, p.repl().replace(/\n/g, nl)); touched = true; }
      log.push('  OK   ' + p.id); ok++;
    }
    if (touched) {
      const bak = q + '.bak-88';
      if (!fs.existsSync(bak)) fs.writeFileSync(bak, txt);
      fs.writeFileSync(q, working);
      changed++;
    }
  }
  for (const rel of REQUIRED) {
    if (!fs.existsSync(path.join(ROOT, rel))) { log.push('  MISS required ' + rel + '（请先解压覆盖）'); miss++; }
  }
  log.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + changed);
  log.push('note: 包体零增量副本；验收串行；严禁 apply-83/84/86 --revert。');
  const out = log.join('\n') + '\n';
  console.log(out);
  if (!DRY) { try { fs.writeFileSync(path.join(ROOT, 'UPDATE88_PATCH_REPORT.txt'), out); } catch (_) {} }
  process.exit(miss ? 1 : 0);
}

function doRevert() {
  let n = 0;
  for (const rel of ['main.js', 'brain/animHistory.js']) {
    const q = path.join(ROOT, rel), bak = q + '.bak-88';
    if (fs.existsSync(bak)) { fs.writeFileSync(q, fs.readFileSync(bak)); n++; }
  }
  console.log('[88] revert 还原 ' + n + ' 份 .bak-88（保留新模块，可再打）');
}

if (REVERT) doRevert(); else doApply();
