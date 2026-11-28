#!/usr/bin/env node
'use strict';
/*
 * 记忆库修订包 v0.6.1 · 幂等补丁
 * ------------------------------------------------------------
 * 在 resources\app\ 根目录运行：node tools/apply-memory-fix.js
 *   --dry-run / --revert / --report
 *
 * 前置：已打过记忆库 v0.6.0（本机通常还打过 UI v0.5.5）。
 * 本包用独立备份后缀 .bak-memfix，不动 v0.6.0 的 .bak-mem 回滚链。
 *
 * 修订内容（WorkBuddy 回执逐条）：
 *   ① consistencyCheck 真填 diffs（id 差集，只读不修复）
 *   ② 备份改「本次确有 OK 应用才刷新」，修掉陈旧 bak 回滚风险
 *   ③ callLocal 入口加 LOCAL_ONLY 二次守卫（导出保留，回归直调不受影响）
 *   顺手：valid_from/to 整数校验 / check-memory 第 5 段 --no-reproof 断递归
 *         / 追加回归 / README 补复跑前提与五态措辞
 *
 * 硬约束：**不改** `  validateProposal, commitApproved, detect, callLocal,`
 * 这一行 —— 后续扩展模块的导出锚点，保持原样，改了会 MISS。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DRY = process.argv.includes('--dry-run');
const REVERT = process.argv.includes('--revert');
const SUFFIX = '.bak-memfix';

const FILES = {
  sem: path.join(ROOT, 'brain', 'memory_semantics.js'),
  patch: path.join(ROOT, 'tools', 'apply-memory-patch.js'),
  check: path.join(ROOT, 'tools', 'check-memory.js'),
  verify: path.join(ROOT, 'tools', 'verify-offline.js'),
  readme: path.join(ROOT, 'README-MEMORY.txt'),
};
const NEW_FILES = [
  'tools/verify-memory-fix-addon.js',
  'tools/check-memory-fix.js',
  'tools/stress-memory-fix.js',
  'tools/smoke-memory-fix.js',
  'README-MEMORY-FIX.txt',
  'tools/apply-memory-fix.js',
];

/* ── 真一致性校验实现（写进 memory_semantics.js）── */
const CONSISTENCY_NEW = `/**
 * 只读一致性校验 · v0.6.1
 * ------------------------------------------------------------
 * v0.6.0 这里 diffs 从不填充、ok 恒为 true，而且数的是 /^## /gm：
 * active / forgetting 两类二级库其实是 markdown 表格（# 标题 + | 行 |），
 * 根本没有 ## 块 —— 连可比对的对象都数错了。本版改为真比对。
 *
 * 口径（保守、可比、只读、不自动修复、不写回）：
 *   可比子集 A【强】active / forgetting 是 syncIndexSnapshot() 从 state
 *     全量重写的投影 → 用 **id 差集** 比对表格数据行与 state，比计数更硬。
 *   可比子集 B【单向】diary：journalWrite 只要 addEvent 成功就必然同时
 *     写一块 diary，所以「有非审计 journal 事件但零块」是真异常。
 *   明确不参与比对：dialogue（packDay 另有一套规则）、auditOnly（只留痕，
 *     不进 state / recall）、墓碑、以及 mental/dream/会话/提案的**数量相等**
 *     —— 节流去重、概率写入、隔离规则会让它们天然不等，硬比就是假红。
 * 返回 compared / excluded 明细，宿主能看清「哪些真比了、哪些没比」。
 */
function consistencyCheck(memory) {
  const out = {
    events: 0, indexBlocks: {}, tableRows: {}, diffs: [], ok: true,
    compared: [], excluded: ['dialogue', 'auditOnly', 'tombstone', '追加型数量相等'],
  };
  const kindDir = (kind) => path.join(memory.indexDir,
    (memory.indexKinds && memory.indexKinds[kind]) || kind);

  // 总库：统计有效事件（排除墓碑 / 对话 / 审计留痕），只读
  let journalEvents = 0;
  try {
    const files = fs.readdirSync(memory.eventDir).filter((f) => /\\.jsonl$/.test(f));
    for (const f of files) {
      const txt = fs.readFileSync(path.join(memory.eventDir, f), 'utf8');
      for (const line of txt.split('\\n')) {
        if (!line.trim()) continue;
        let evt = null;
        try { evt = JSON.parse(line); } catch { continue; }
        if (!evt || evt.op === 'del') continue;
        out.events++;
        const meta = evt.meta || {};
        if (evt.kind === 'dialogue' || meta.dialogue || meta.auditOnly) continue;
        if (evt.source === 'journal') journalEvents++;
      }
    }
  } catch { out.diffs.push('总库不可读'); }

  // 二级库：块数（## 开头）+ 表格数据行数 + 表格里的 id 集合
  const tableIds = Object.create(null);
  try {
    for (const kind of Object.keys(memory.indexKinds || {})) {
      const dir = kindDir(kind);
      if (!fs.existsSync(dir)) { out.indexBlocks[kind] = null; out.tableRows[kind] = null; continue; }
      let blocks = 0, rows = 0;
      const ids = new Set();
      for (const f of fs.readdirSync(dir).filter((x) => /\\.md$/.test(x))) {
        const txt = fs.readFileSync(path.join(dir, f), 'utf8');
        blocks += (txt.match(/^## /gm) || []).length;
        for (const line of txt.split('\\n')) {
          const s = line.trim();
          if (!/^\\|/.test(s)) continue;
          const cols = s.split('|');
          const id = String(cols[2] == null ? '' : cols[2]).trim();
          if (!id || id === '编号' || /^-+$/.test(id)) continue;  // 表头 / 分隔行
          rows++; ids.add(id);
        }
      }
      out.indexBlocks[kind] = blocks;
      out.tableRows[kind] = rows;
      tableIds[kind] = ids;
    }
  } catch { out.diffs.push('二级库不可读'); }

  // 可比子集 A：投影型 id 差集
  for (const [kind, list] of [['active', memory.state && memory.state.active],
    ['forgetting', memory.state && memory.state.forgetting]]) {
    const dir = kindDir(kind);
    if (!fs.existsSync(dir)) continue;            // 没生成过就不比，避免假红
    const expected = new Set((Array.isArray(list) ? list : []).map((e) => String((e && e.id) || '')));
    const got = tableIds[kind] instanceof Set ? tableIds[kind] : new Set();
    const missing = [...expected].filter((id) => id && !got.has(id));
    const extra = [...got].filter((id) => !expected.has(id));
    out.compared.push({ kind, expected: expected.size, got: got.size, missing: missing.length, extra: extra.length });
    if (missing.length) out.diffs.push(kind + '：二级库缺 ' + missing.length + ' 条（state 有、投影无）');
    if (extra.length) out.diffs.push(kind + '：二级库多 ' + extra.length + ' 条（投影有、state 无）');
  }

  // 可比子集 B：单向缺失
  const diaryBlocks = out.indexBlocks.diary;
  if (journalEvents > 0 && diaryBlocks === 0) {
    out.diffs.push('diary：总库有 ' + journalEvents + ' 条非审计日记事件，二级库却 0 块');
  }
  out.compared.push({ kind: 'diary', journalEvents, blocks: diaryBlocks, mode: '单向缺失' });
  out.ok = out.diffs.length === 0;
  return out;
}`;

/* [文件, 名称, 原串, 新串, 已打补丁判据] */
const PATCHES = [
  // ── brain/memory_semantics.js ──
  ['sem', 'callLocal 入口加本地端点二次守卫（导出保留）',
    "function callLocal(d, payload, timeout) {\n" +
    "  return new Promise((resolve) => {\n" +
    "    let done = false;",
    "function callLocal(d, payload, timeout) {\n" +
    "  // v0.6.1：detect 之外的第二道白名单。导出仍保留（五态回归直调本函数），\n" +
    "  // 但任何绕过 detect() 的直调也发不到非本地端点。\n" +
    "  if (!d || !LOCAL_ONLY.test(str(d && d.url))) return Promise.resolve(null);\n" +
    "  return new Promise((resolve) => {\n" +
    "    let done = false;",
    'detect 之外的第二道白名单'],

  ['sem', 'valid_from/to 只接受非负安全整数时间戳',
    "  const vf = p.valid_from == null ? null : Number(p.valid_from);\n" +
    "  const vt = p.valid_to == null ? null : Number(p.valid_to);\n" +
    "  if (vf != null && (!Number.isFinite(vf) || vf < 0)) return { ok: false, reason: 'valid_from 非法' };\n" +
    "  if (vt != null && (!Number.isFinite(vt) || vt < 0)) return { ok: false, reason: 'valid_to 非法' };",
    "  // v0.6.1：原 Number() 会让 ''→0、true→1、'1e3'→1000、1.5 悄悄通过。\n" +
    "  // 时序字段只接受非负安全整数毫秒时间戳或 null。\n" +
    "  const toTs = (v) => (v == null ? null\n" +
    "    : (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : NaN));\n" +
    "  const vf = toTs(p.valid_from);\n" +
    "  const vt = toTs(p.valid_to);\n" +
    "  if (Number.isNaN(vf)) return { ok: false, reason: 'valid_from 必须是非负整数时间戳或 null' };\n" +
    "  if (Number.isNaN(vt)) return { ok: false, reason: 'valid_to 必须是非负整数时间戳或 null' };",
    '时序字段只接受非负安全整数毫秒时间戳'],

  ['sem', 'consistencyCheck 真填 diffs（id 差集，只读不修复）',
    "/** 只读一致性校验：不自动修复、不写回 */\n" +
    "function consistencyCheck(memory) {\n" +
    "  const out = { events: 0, indexBlocks: {}, diffs: [], ok: true };\n" +
    "  try {\n" +
    "    const files = fs.readdirSync(memory.eventDir).filter((f) => /\\.jsonl$/.test(f));\n" +
    "    for (const f of files) {\n" +
    "      const txt = fs.readFileSync(path.join(memory.eventDir, f), 'utf8');\n" +
    "      out.events += txt.split('\\n').filter((l) => l.trim()).length;\n" +
    "    }\n" +
    "  } catch { return Object.assign(out, { ok: false, diffs: ['总库不可读'] }); }\n" +
    "  try {\n" +
    "    for (const [kind, name] of Object.entries(memory.indexKinds || {})) {\n" +
    "      const dir = path.join(memory.indexDir, name);\n" +
    "      if (!fs.existsSync(dir)) continue;\n" +
    "      let n = 0;\n" +
    "      for (const f of fs.readdirSync(dir).filter((x) => /\\.md$/.test(x))) {\n" +
    "        const txt = fs.readFileSync(path.join(dir, f), 'utf8');\n" +
    "        n += (txt.match(/^## /gm) || []).length;\n" +
    "      }\n" +
    "      out.indexBlocks[kind] = n;\n" +
    "    }\n" +
    "  } catch {}\n" +
    "  out.ok = out.diffs.length === 0;\n" +
    "  return out;\n" +
    "}",
    CONSISTENCY_NEW,
    '可比子集 A【强】'],

  // ── tools/apply-memory-patch.js：备份陈旧 ──
  ['patch', 'backup 支持「本次确有应用才刷新」',
    "function backup(f) {\n" +
    "  const b = f + SUFFIX;\n" +
    "  if (!fs.existsSync(b) && !DRY) fs.copyFileSync(f, b);\n" +
    "  return b;\n" +
    "}",
    "function backup(f, force) {\n" +
    "  const b = f + SUFFIX;\n" +
    "  // v0.6.1：原实现 !existsSync(b) 永不覆盖。回滚→改宿主文件→再打补丁后，\n" +
    "  // .bak-mem 仍是上一轮的陈旧副本，README「回到补丁前」承诺不成立。\n" +
    "  // 现在只要本次确有 OK 应用，就用**改动前**内容刷新备份；纯 SKIP 不动。\n" +
    "  if (!DRY && (force || !fs.existsSync(b))) {\n" +
    "    try { fs.copyFileSync(f, b); } catch (e) { console.error('[pet] 备份刷新失败:', e.message); }\n" +
    "  }\n" +
    "  return b;\n" +
    "}",
    '本次确有 OK 应用'],

  ['patch', 'main 把 changed 传给 backup',
    "  if (!DRY) {\n" +
    "    for (const [k, f] of Object.entries(FILES)) {\n" +
    "      if (cache[k] !== read(f)) { backup(f); write(f, cache[k]); }\n" +
    "    }\n" +
    "  }",
    "  if (!DRY) {\n" +
    "    const refresh = changed > 0;   // 本次确有应用 → 备份必须是「本次改动前」\n" +
    "    for (const [k, f] of Object.entries(FILES)) {\n" +
    "      if (cache[k] !== read(f)) { backup(f, refresh); write(f, cache[k]); }\n" +
    "    }\n" +
    "  }",
    'const refresh = changed > 0'],

  // ── tools/check-memory.js：第 5 段递归断链 ──
  ['check', '第 5 段支持 --no-reproof，子进程不再递归 spawn 自身',
    "console.log('\\n== 5. 未打补丁目录跑 --deployed 应当 FAIL（反证）==');\n" +
    "{\n" +
    "  const clean = path.join(os.tmpdir(), 'pet-mem-clean-' + process.pid);\n" +
    "  makeTree(clean, false);\n" +
    "  const { spawnSync } = require('node:child_process');\n" +
    "  const r = spawnSync(process.execPath,\n" +
    "    [path.join(clean, 'tools', 'check-memory.js'), '--deployed', '--root=' + clean],\n" +
    "    { encoding: 'utf8', timeout: 60000 });\n" +
    "  const out = String(r.stdout || '') + String(r.stderr || '');\n" +
    "  const nFail = (out.match(/^  FAIL  \\[部署\\]/gm) || []).length;\n" +
    "  ok('干净目录 --deployed 确实 FAIL（验收不是恒真）', nFail >= 4,\n" +
    "    'FAIL 数=' + nFail + ' status=' + r.status);\n" +
    "  fs.rmSync(clean, { recursive: true, force: true });\n" +
    "}",
    "if (!process.argv.includes('--no-reproof')) {\n" +
    "console.log('\\n== 5. 未打补丁目录跑 --deployed 应当 FAIL（反证）==');\n" +
    "{\n" +
    "  const clean = path.join(os.tmpdir(), 'pet-mem-clean-' + process.pid);\n" +
    "  makeTree(clean, false);\n" +
    "  const { spawnSync } = require('node:child_process');\n" +
    "  // v0.6.1：子进程必须带 --no-reproof，否则它又进第 5 段再 spawn 自己，\n" +
    "  // 装齐多个包后 60s 超时 → status=null，反证假 FAIL。\n" +
    "  const r = spawnSync(process.execPath,\n" +
    "    [path.join(clean, 'tools', 'check-memory.js'), '--deployed', '--root=' + clean, '--no-reproof'],\n" +
    "    { encoding: 'utf8', timeout: 60000 });\n" +
    "  const out = String(r.stdout || '') + String(r.stderr || '');\n" +
    "  const nFail = (out.match(/^  FAIL  \\[部署\\]/gm) || []).length;\n" +
    "  ok('干净目录 --deployed 确实 FAIL（验收不是恒真）', nFail >= 4,\n" +
    "    'FAIL 数=' + nFail + ' status=' + r.status);\n" +
    "  fs.rmSync(clean, { recursive: true, force: true });\n" +
    "}\n" +
    "}",
    '--no-reproof'],

  // ── tools/verify-offline.js：追加回归 ──
  ['verify', '加载 v0.6.1 追加回归',
    "// ══════════════════ 执行 ══════════════════",
    "// ══════════════════ 执行 ══════════════════\n" +
    "// 记忆库修订 v0.6.1 追加回归：真一致性 / 白名单双保险 / 时序 fuzz / 备份\n" +
    "// 刻意放在注释**之后**：三档位 v0.7.0 的补丁新串以这行注释结尾，\n" +
    "// 若插在它前面会让 check-tiers 的反向 UNPATCH 失配、反证假红。\n" +
    "require('./verify-memory-fix-addon')(add, B, SRC, ROOT, assert, fs, path);",
    "require('./verify-memory-fix-addon')"],

  // ── README-MEMORY.txt：补前提 + 五态措辞收口 ──
  ['readme', 'README 补复跑前提与五态口径',
    "【验证结果（云端实测）】\n",
    "【验证结果（云端实测）】\n\n" +
    "  ⚠️ 本包是纯增量修订包，不含 main.js / memory.js / Electron 外壳与二进制；\n" +
    "     下列数字均为「在已部署完整包 + v0.6.0 的目录上」复跑所得，包内无法独立跑。\n" +
    "     五态用例齐全，但 v0.6.0 的断言只查 active 不变 + committed=0，\n" +
    "     未做「逐条等同什么都没发生」的全量等价；v0.6.1 已补齐该断言。\n",
    '包内无法独立跑'],
];

/* Windows 下这些文件常是 CRLF；读入统一 \n 匹配，落盘按原风格还原。 */
const CRLF = Object.create(null);
function read(f) {
  const t = fs.readFileSync(f, 'utf8');
  CRLF[f] = t.includes('\r\n');
  return t.replace(/\r\n/g, '\n');
}
function write(f, t) {
  if (!DRY) fs.writeFileSync(f, CRLF[f] ? t.replace(/\n/g, '\r\n') : t, 'utf8');
}
function backup(f, force) {
  const b = f + SUFFIX;
  if (!DRY && (force || !fs.existsSync(b))) {
    try { fs.copyFileSync(f, b); } catch {}
  }
  return b;
}
function doRevert() {
  const out = [];
  for (const [k, f] of Object.entries(FILES)) {
    const b = f + SUFFIX;
    if (!fs.existsSync(b)) { out.push('SKIP  ' + k + ' 无备份'); continue; }
    if (DRY) { out.push('WOULD ' + k + ' 将回滚'); continue; }
    fs.copyFileSync(b, f);
    out.push('OK    ' + k + ' 已回滚（保留已打过的 UI / 三档位补丁）');
  }
  return out;
}

function main() {
  const rep = [];
  // v0.5.3 教训：回滚只依赖备份，与包里是否还有 addon 无关。
  if (REVERT) return rep.concat(['== 回滚 记忆库修订包 v0.6.1 =='], doRevert());

  const missing = NEW_FILES.filter((n) => !fs.existsSync(path.join(ROOT, n)));
  if (missing.length) {
    rep.push('ERROR  包内缺文件：' + missing.join(', '));
    rep.push('已中止：请把修订包完整解压覆盖到 resources\\app\\ 后再运行。');
    return rep;
  }
  for (const [k, f] of Object.entries(FILES)) {
    if (!fs.existsSync(f)) { rep.push('ERROR  ' + k + ' 不存在：' + f); }
  }
  if (rep.some((l) => l.startsWith('ERROR'))) {
    return rep.concat(['', '已中止：请确认在 resources\\app\\ 下、且已打过记忆库 v0.6.0。']);
  }

  rep.push('== 应用 记忆库修订包 v0.6.1 ==');
  const cache = Object.create(null);
  for (const [k, f] of Object.entries(FILES)) cache[k] = read(f);
  let ok = 0, skip = 0, miss = 0;
  for (const [k, name, from, to, marker] of PATCHES) {
    const t = cache[k];
    if (marker && t.includes(marker)) { skip++; rep.push('SKIP  ' + name); continue; }
    const n = t.split(from).length - 1;
    if (n !== 1) {
      miss++;
      if (n === 1) { /* unreachable */ }
      rep.push('MISS  ' + name + '（锚点出现 ' + n + ' 次；本机可能已改过，按设计跳过）');
      continue;
    }
    cache[k] = t.replace(from, to);
    ok++; rep.push('OK    ' + name);
  }
  if (!DRY) {
    const refresh = ok > 0;
    for (const [k, f] of Object.entries(FILES)) {
      if (cache[k] !== read(f)) { backup(f, refresh); write(f, cache[k]); }
    }
  }
  rep.push('');
  rep.push('应用 ' + ok + ' 处 / 已存在跳过 ' + skip + ' 处 / 未命中 ' + miss + ' 处');
  rep.push('备份：*.bak-memfix（独立于 v0.6.0 的 *.bak-mem）');
  rep.push('验收：node tools/check-memory-fix.js --deployed');
  rep.push('回归：npm run verify');
  return rep;
}

if (require.main === module) {
  const out = main();
  console.log(out.join('\n'));
  if (process.argv.includes('--report')) {
    try { fs.writeFileSync(path.join(ROOT, 'MEMORY_FIX_REPORT.txt'), out.join('\n') + '\n', 'utf8'); } catch {}
  }
}

module.exports = { PATCHES, FILES, NEW_FILES, SUFFIX, ROOT, read, write };
