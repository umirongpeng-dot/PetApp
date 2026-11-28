#!/usr/bin/env node
'use strict';
/*
 * 记忆库 P0+P1 骨架 · 幂等补丁
 * ------------------------------------------------------------
 * 在 resources\app\ 根目录运行：node tools/apply-memory-patch.js
 *   --dry-run / --revert / --report
 *
 * 为什么是文本补丁：本机 main.js 已经打过 UI v0.5.5 补丁（config:get
 * availableTests / opt:test:run existsSync / lastResult accDetail），
 * 整份覆盖会把那些改动冲掉；renderer/ 还有宿主自己做的心情卡。
 * 这里只做精确子串替换，锚点没命中就跳过并写报告，绝不破坏文件。
 *
 * 回滚从首次运行时的 *.bak-mem 恢复 —— 会回到「打本补丁之前」的状态，
 * 也就是保留已打过的 UI 补丁，不会把 UI 一起撤掉。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DRY = process.argv.includes('--dry-run');
const REVERT = process.argv.includes('--revert');
const SUFFIX = '.bak-mem';

const FILES = {
  mem: path.join(ROOT, 'brain', 'memory.js'),
  main: path.join(ROOT, 'main.js'),
  pkg: path.join(ROOT, 'package.json'),
  verify: path.join(ROOT, 'tools', 'verify-offline.js'),
};
const NEW_FILES = [
  'brain/memory_semantics.js',
  'tools/verify-memory-addon.js',
  'tools/memory-eval.js',
  'data/memory-eval-samples.json',
  'tools/check-memory.js',
  'README-MEMORY.txt',
  'tools/apply-memory-patch.js',
];

/* [文件, 名称, 原串, 新串, 已打补丁判据] */
const PATCHES = [
  // ── brain/memory.js ──
  ['mem', '二级库新增「提案」分类',
    "const INDEX_KINDS = {\n" +
    "  dream: '梦境', diary: '日记', forgetting: '遗忘层',\n" +
    "  active: '筛选记忆', mental: '心理活动', 会话: '会话',\n" +
    "};",
    "const INDEX_KINDS = {\n" +
    "  dream: '梦境', diary: '日记', forgetting: '遗忘层',\n" +
    "  active: '筛选记忆', mental: '心理活动', 会话: '会话',\n" +
    "  // 记忆库 P1：离线语义层的宿主审阅面；单向、可丢弃、绝不进 recall\n" +
    "  proposals: '提案',\n" +
    "};",
    "proposals: '提案'"],

  ['mem', '审计事件只进总库，不进运行态',
    "  _upsertActive(evt, { immediate } = {}) {\n" +
    "    const list = this.state.active;",
    "  _upsertActive(evt, { immediate } = {}) {\n" +
    "    // 记忆库 P1：心理活动/梦境的审计副本只留在 append-only 总库，\n" +
    "    // 不进 active / recall / 梦境选材；二级库仍是唯一的宿主阅览面。\n" +
    "    if (evt && evt.meta && evt.meta.auditOnly) return;\n" +
    "    const list = this.state.active;",
    'evt.meta.auditOnly) return'],

  ['mem', '合并同类时 parentIds 取并集（已知边界）',
    "      if (evt.source === 'journal' && evt.meta) {\n" +
    "        hit.meta = evt.meta;\n" +
    "        hit.initWeight = Math.max(hit.initWeight, evt.initWeight);\n" +
    "      }",
    "      if (evt.source === 'journal' && evt.meta) {\n" +
    "        // 记忆库 P1：血缘并集。原实现直接覆盖，多代回流只留最后一条。\n" +
    "        const oldParents = (hit.meta && Array.isArray(hit.meta.parentIds)) ? hit.meta.parentIds : [];\n" +
    "        const newParents = Array.isArray(evt.meta.parentIds) ? evt.meta.parentIds : [];\n" +
    "        hit.meta = Object.assign({}, evt.meta, {\n" +
    "          parentIds: Array.from(new Set(oldParents.concat(newParents).map(String))).slice(0, 30),\n" +
    "        });\n" +
    "        hit.initWeight = Math.max(hit.initWeight, evt.initWeight);\n" +
    "      }",
    '血缘并集'],

  ['mem', 'rebuild 增加审计计数',
    '    let replayed = 0, skippedTomb = 0, skippedDialogue = 0;',
    '    let replayed = 0, skippedTomb = 0, skippedDialogue = 0, skippedAudit = 0;',
    'skippedAudit = 0'],

  ['mem', 'rebuild 跳过审计事件',
    "        if (tombs.has(evt.id)) { skippedTomb++; continue; }\n" +
    "        if (evt.kind === 'dialogue' || (evt.meta && evt.meta.dialogue)) { skippedDialogue++; continue; }",
    "        if (tombs.has(evt.id)) { skippedTomb++; continue; }\n" +
    "        if (evt.meta && evt.meta.auditOnly) { skippedAudit++; continue; }\n" +
    "        if (evt.kind === 'dialogue' || (evt.meta && evt.meta.dialogue)) { skippedDialogue++; continue; }",
    'skippedAudit++; continue'],

  ['mem', 'rebuild 结果带上审计计数',
    '      skippedTomb, skippedDialogue,',
    '      skippedTomb, skippedDialogue, skippedAudit,',
    'skippedDialogue, skippedAudit'],

  // ── main.js ──
  ['main', '引入离线语义层模块',
    "const { Memory, dayKey, LocalEmbedder } = require('./brain/memory');",
    "const { Memory, dayKey, LocalEmbedder } = require('./brain/memory');\n" +
    "const memSem = require('./brain/memory_semantics'); // 记忆库 P0+P1：离线语义层（默认纯模板降级）",
    "require('./brain/memory_semantics')"],

  ['main', 'mindDayRoll 挂离线语义流水线（不阻塞、失败静默）',
    "    })();\n\n" +
    "    if (r.revised.length || r.manual.length || self.queued.length) {",
    "    })();\n\n" +
    "    // ── 记忆库 P0+P1：离线语义层，只产提案 / 写预览 / 不 commit ──\n" +
    "    // 本地模型臂默认关闭；未启用、超时、非法 JSON、全零输出一律静默降级为\n" +
    "    // 纯模板，绝不进 buildPrompt→askVerdict，也不改任何在线状态。\n" +
    "    (async () => {\n" +
    "      try {\n" +
    "        const sem = await memSem.runOfflineSemantics(memory, { now });\n" +
    "        if (sem && sem.ok) console.log('[memory] 离线语义层：' + sem.source +\n" +
    "          '，提案 ' + sem.proposals.length + ' 条，校验拒绝 ' + sem.rejected +\n" +
    "          ' 条，回补审计 ' + (sem.backfill && sem.backfill.added) + ' 条');\n" +
    "      } catch (e) { console.error('[memory] 离线语义层跳过:', e.message); }\n" +
    "    })();\n\n" +
    "    if (r.revised.length || r.manual.length || self.queued.length) {",
    'runOfflineSemantics(memory, { now })'],

  ['main', '/memory GET 支持预览「提案」分类',
    "      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index';\n" +
    "      const indexKind = layer === 'diary' ? 'diary' : (layer === 'mental' ? 'mental' : 'dream');",
    "      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index' || layer === 'proposals';\n" +
    "      const indexKind = layer === 'diary' ? 'diary'\n" +
    "        : (layer === 'mental' ? 'mental' : (layer === 'proposals' ? 'proposals' : 'dream'));",
    "layer === 'proposals'"],

  ['main', '术语消歧：人格 search 改称「发牌池」',
    "scope: '二级库内'",
    "scope: '发牌池内'",
    "scope: '发牌池内'"],

  // ── package.json ──
  ['pkg', '新增 3 个记忆库脚本',
    '    "verify": "node tools/verify-offline.js"',
    '    "verify": "node tools/verify-offline.js",\n' +
    '    "memory:patch": "node tools/apply-memory-patch.js",\n' +
    '    "memory:eval": "node tools/memory-eval.js",\n' +
    '    "memory:check": "node tools/check-memory.js"',
    '"memory:check"'],

  // ── tools/verify-offline.js：只追加一行加载，不改原有 85 项 ──
  ['verify', '加载记忆库追加回归（85 → 更多项）',
    '// ══════════════════ 执行 ══════════════════',
    "// 记忆库 P0+P1 追加回归：双环境 / fuzz / 审计 / 血缘 / 防回声\n" +
    "require('./verify-memory-addon')(add, B, SRC, ROOT, assert, fs, path);\n\n" +
    '// ══════════════════ 执行 ══════════════════',
    "require('./verify-memory-addon')"],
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
  // v0.6.1：原实现 !existsSync(b) 永不覆盖。回滚→改宿主文件→再打补丁后，
  // .bak-mem 仍是上一轮的陈旧副本，README「回到补丁前」承诺不成立。
  // 现在只要本次确有 OK 应用，就用**改动前**内容刷新备份；纯 SKIP 不动。
  if (!DRY && (force || !fs.existsSync(b))) {
    try { fs.copyFileSync(f, b); } catch (e) { console.error('[pet] 备份刷新失败:', e.message); }
  }
  return b;
}
function doRevert() {
  const out = [];
  for (const [k, f] of Object.entries(FILES)) {
    const b = f + SUFFIX;
    if (!fs.existsSync(b)) { out.push('SKIP   ' + k + ' 无备份'); continue; }
    if (DRY) { out.push('WOULD  ' + k + ' 从备份恢复'); continue; }
    fs.copyFileSync(b, f);
    out.push('OK     ' + k + ' 已从 ' + path.basename(b) + ' 恢复（保留已打过的 UI 补丁）');
  }
  return out;
}

function main() {
  const rep = [];
  rep.push('记忆库 P0+P1 补丁报告');
  rep.push('时间：' + new Date().toLocaleString('zh-CN'));
  rep.push('模式：' + (REVERT ? '回滚' : DRY ? '预演（不写文件）' : '应用'));
  rep.push('根目录：' + ROOT);
  rep.push('');
  for (const [k, f] of Object.entries(FILES)) {
    if (!fs.existsSync(f)) rep.push('ERROR  ' + k + ' 文件不存在：' + f);
  }
  if (rep.some((l) => l.startsWith('ERROR'))) return rep.concat(['', '已中止：请确认在 resources\\app\\ 下运行。']);
  if (REVERT) return rep.concat(doRevert());

  for (const f of NEW_FILES) {
    if (!fs.existsSync(path.join(ROOT, f))) {
      rep.push('ERROR  缺少新增文件：' + f);
    }
  }
  if (rep.some((l) => l.startsWith('ERROR'))) {
    return rep.concat(['', '已中止：请把记忆库包完整解压覆盖后再跑。']);
  }

  const cache = {};
  for (const [k, f] of Object.entries(FILES)) cache[k] = read(f);
  let changed = 0, skipped = 0, missing = 0;
  for (const [k, name, from, to, marker] of PATCHES) {
    const t = cache[k];
    if (marker && t.includes(marker)) { rep.push('SKIP   [' + k + '] ' + name + '（已打过）'); skipped++; continue; }
    if (!t.includes(from)) {
      if (t.includes(to)) { rep.push('SKIP   [' + k + '] ' + name + '（已打过 · 新串在位）'); skipped++; continue; }
      rep.push('MISS   [' + k + '] ' + name + '（锚点未命中，本机可能改过；未改动此行）');
      missing++; continue;
    }
    const next = t.split(from).join(to);
    cache[k] = next;
    rep.push('OK     [' + k + '] ' + name);
    if (next !== t) changed++;
  }
  if (!DRY) {
    const refresh = changed > 0;   // 本次确有应用 → 备份必须是「本次改动前」
    for (const [k, f] of Object.entries(FILES)) {
      if (cache[k] !== read(f)) { backup(f, refresh); write(f, cache[k]); }
    }
  }
  rep.push('');
  rep.push('汇总：应用 ' + changed + ' 处，跳过 ' + skipped + ' 处，锚点未命中 ' + missing + ' 处。');
  rep.push('');
  rep.push('验收：node tools/check-memory.js --deployed');
  rep.push('回归：npm run verify');
  rep.push('评测：npm run memory:eval');
  rep.push('回滚：node tools/apply-memory-patch.js --revert（回到打本补丁前，保留 UI 补丁）');
  rep.push('');
  rep.push('MISS 不算失败：脚本按设计绕开，不覆盖本机改动。');
  return rep;
}

const lines = main();
const text = lines.join('\n') + '\n';
console.log(text);
try { fs.writeFileSync(path.join(ROOT, 'MEMORY_PATCH_REPORT.txt'), text, 'utf8'); } catch {}
if (lines.some((l) => l.startsWith('ERROR'))) process.exit(1);
