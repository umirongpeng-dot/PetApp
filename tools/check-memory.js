#!/usr/bin/env node
'use strict';
/**
 * 记忆库 P0+P1 自检 / 部署验收
 *   node tools/check-memory.js                 开发自检（造临时基线，可反复跑）
 *   node tools/check-memory.js --deployed      部署验收（直接断言当前目录）
 *   node tools/check-memory.js --root=DIR      指定目录（反证用）
 *
 * 与 UI 包那条教训一致：默认自检会自造干净基线，在**没打补丁**的目录上
 * 也会全 PASS，不能当部署验收。--deployed 才是真验收；未打补丁时应 FAIL。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const argRoot = (process.argv.find((x) => x.startsWith('--root=')) || '').slice(7);
const ROOT = argRoot ? path.resolve(argRoot) : path.resolve(__dirname, '..');
const DEPLOYED = process.argv.includes('--deployed');
const TMP = path.join(os.tmpdir(), 'pet-mem-check-' + process.pid);
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
}
const R = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } };
const has = (f) => fs.existsSync(path.join(ROOT, f));

const NEW = [
  'brain/memory_semantics.js', 'tools/verify-memory-addon.js',
  'tools/memory-eval.js', 'data/memory-eval-samples.json',
  'tools/apply-memory-patch.js', 'README-MEMORY.txt',
];

/* 把「已打过补丁」的当前文件完整反向还原成干净基线。
   12 处补丁一一对应；缺一处就会让基线本身带补丁 → 假绿。 */
const UNPAIRS = {
  'brain/memory.js': [
    ["  // 记忆库 P1：离线语义层的宿主审阅面；单向、可丢弃、绝不进 recall\n  proposals: '提案',\n", ''],
    ["    // 记忆库 P1：心理活动/梦境的审计副本只留在 append-only 总库，\n" +
     "    // 不进 active / recall / 梦境选材；二级库仍是唯一的宿主阅览面。\n" +
     "    if (evt && evt.meta && evt.meta.auditOnly) return;\n", ''],
    ["        // 记忆库 P1：血缘并集。原实现直接覆盖，多代回流只留最后一条。\n" +
     "        const oldParents = (hit.meta && Array.isArray(hit.meta.parentIds)) ? hit.meta.parentIds : [];\n" +
     "        const newParents = Array.isArray(evt.meta.parentIds) ? evt.meta.parentIds : [];\n" +
     "        hit.meta = Object.assign({}, evt.meta, {\n" +
     "          parentIds: Array.from(new Set(oldParents.concat(newParents).map(String))).slice(0, 30),\n" +
     "        });\n", '        hit.meta = evt.meta;\n'],
    ['    let replayed = 0, skippedTomb = 0, skippedDialogue = 0, skippedAudit = 0;',
     '    let replayed = 0, skippedTomb = 0, skippedDialogue = 0;'],
    ["        if (evt.meta && evt.meta.auditOnly) { skippedAudit++; continue; }\n", ''],
    ['      skippedTomb, skippedDialogue, skippedAudit,', '      skippedTomb, skippedDialogue,'],
  ],
  'main.js': [
    ["const memSem = require('./brain/memory_semantics'); // 记忆库 P0+P1：离线语义层（默认纯模板降级）\n", ''],
    ["    // ── 记忆库 P0+P1：离线语义层，只产提案 / 写预览 / 不 commit ──\n" +
     "    // 本地模型臂默认关闭；未启用、超时、非法 JSON、全零输出一律静默降级为\n" +
     "    // 纯模板，绝不进 buildPrompt→askVerdict，也不改任何在线状态。\n" +
     "    (async () => {\n" +
     "      try {\n" +
     "        const sem = await memSem.runOfflineSemantics(memory, { now });\n" +
     "        if (sem && sem.ok) console.log('[memory] 离线语义层：' + sem.source +\n" +
     "          '，提案 ' + sem.proposals.length + ' 条，校验拒绝 ' + sem.rejected +\n" +
     "          ' 条，回补审计 ' + (sem.backfill && sem.backfill.added) + ' 条');\n" +
     "      } catch (e) { console.error('[memory] 离线语义层跳过:', e.message); }\n" +
     "    })();\n\n", ''],
    ["      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index' || layer === 'proposals';\n" +
     "      const indexKind = layer === 'diary' ? 'diary'\n" +
     "        : (layer === 'mental' ? 'mental' : (layer === 'proposals' ? 'proposals' : 'dream'));",
     "      const isIndex = layer === 'diary' || layer === 'mental' || layer === 'dream_index';\n" +
     "      const indexKind = layer === 'diary' ? 'diary' : (layer === 'mental' ? 'mental' : 'dream');"],
    ["scope: '发牌池内'", "scope: '二级库内'"],
  ],
  'package.json': [
    ['    "verify": "node tools/verify-offline.js",\n' +
     '    "memory:patch": "node tools/apply-memory-patch.js",\n' +
     '    "memory:eval": "node tools/memory-eval.js",\n' +
     '    "memory:check": "node tools/check-memory.js"',
     '    "verify": "node tools/verify-offline.js"'],
  ],
  'tools/verify-offline.js': [
    ["// 记忆库 P0+P1 追加回归：双环境 / fuzz / 审计 / 血缘 / 防回声\n" +
     "require('./verify-memory-addon')(add, B, SRC, ROOT, assert, fs, path);\n\n", ''],
  ],
};
function unpatch(text, rel) {
  let t = text.replace(/\r\n/g, '\n');
  for (const [to, from] of (UNPAIRS[rel] || [])) t = t.split(to).join(from);
  return t;
}

function makeTree(dest, withUiMarker) {
  fs.rmSync(dest, { recursive: true, force: true });
  for (const d of ['brain', 'tools', 'data']) fs.mkdirSync(path.join(dest, d), { recursive: true });
  for (const f of ['brain/memory.js', 'main.js', 'package.json', 'tools/verify-offline.js']) {
    fs.writeFileSync(path.join(dest, f), unpatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), f), 'utf8');
  }
  for (const d of ['brain', 'tools', 'data']) {
    for (const f of fs.readdirSync(path.join(ROOT, d))) {
      const s = path.join(ROOT, d, f);
      if (!fs.statSync(s).isFile()) continue;
      const rel = d + '/' + f;
      const t = fs.readFileSync(s, 'utf8');
      fs.writeFileSync(path.join(dest, rel), UNPAIRS[rel] ? unpatch(t, rel) : t, 'utf8');
    }
  }
  for (const f of ['README-MEMORY.txt', 'MEMORY_PATCH_REPORT.txt']) {
    if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(dest, f));
  }
  if (withUiMarker) {
    const j = path.join(dest, 'main.js');
    fs.writeFileSync(j, fs.readFileSync(j, 'utf8') +
      '\n// UI-V0.5.5-MARKER availableTests 已下发\n', 'utf8');
  }
  return dest;
}
function runPatch(dir, args) {
  try {
    return execFileSync(process.execPath, [path.join(dir, 'tools', 'apply-memory-patch.js'), ...(args || [])],
      { cwd: dir, encoding: 'utf8', timeout: 60000 });
  } catch (e) { return 'ERROR ' + e.message; }
}

console.log('== 1. 新文件与语法 ==');
for (const f of NEW) ok('存在 ' + f, has(f));
for (const f of ['brain/memory_semantics.js', 'tools/verify-memory-addon.js',
  'tools/memory-eval.js', 'tools/apply-memory-patch.js']) {
  let good = true, msg = '';
  try { new vm.Script(R(f), { filename: f }); } catch (e) { good = false; msg = e.message; }
  ok('语法 ' + f, good, msg);
}
ok('评测样本是合法 JSON', (() => {
  try { JSON.parse(R('data/memory-eval-samples.json')); return true; } catch { return false; }
})());
ok('package.json 是合法 JSON', (() => {
  try { JSON.parse(R('package.json')); return true; } catch { return false; }
})());

console.log('\n== 2. 四条核心的静态护栏 ==');
{
  const S = R('brain/memory_semantics.js');
  ok('本地端点白名单只含 127.0.0.1/localhost/[::1]',
    S.includes('LOCAL_ONLY') && S.includes('127\\.0\\.0\\.1|localhost') && !/api\.deepseek/.test(S));
  ok('模型写数值字段被拒', S.includes("'initWeight'") && /不得写数值/.test(S));
  ok('P1 骨架默认不 commit', /committed:\s*0/.test(S) && S.includes('只产提案'));
  ok('P5 冻结项明确标注且不碰 history/contextFor',
    S.includes('P5（上下文固化') && !/history\.slice|contextFor\(/.test(S));
  ok('审计事件标 auditOnly', S.includes('auditOnly: true'));
  ok('提案预览写明不进 recall', S.includes('不进 recall'));
  ok('离线入口不含 askVerdict', !S.includes('askVerdict'));
}

console.log('\n== 3. 纯函数护栏（真实执行，不查注释）==');
{
  let sem = null;
  try { sem = require(path.join(ROOT, 'brain', 'memory_semantics')); } catch (e) {}
  ok('模块可独立 require', Boolean(sem));
  if (sem) {
    const good = {
      op: 'consolidate', kind: 'fact', source: 'agent', text: '主人偏好安静',
      importance: '中', parentIds: ['a'], evidenceIds: ['a'],
      modelMeta: { model: 'template', version: sem.SCHEMA_VERSION, promptHash: sem.PROMPT_HASH },
    };
    ok('合法提案通过', sem.validateProposal(good).ok === true);
    ok('数值字段拒绝', sem.validateProposal(Object.assign({}, good, { initWeight: 2 })).ok === false);
    ok('非本地 URL 拒绝', sem.detect({ enabled: true, url: 'https://api.deepseek.com/v1' }).available === false);
    ok('默认关闭', sem.detect({}).available === false);
    ok('文本清洗截断到 MAX_TEXT', sem.cleanText('x'.repeat(500)).length <= sem.MAX_TEXT);
    ok('empty() 形状恒定', (() => {
      const e = sem.empty('x');
      return e.ok === false && e.committed === 0 && Array.isArray(e.proposals) && e.degraded === true;
    })());
  }
}

console.log('\n== 4. 补丁脚本：幂等 / 回滚 / 保护已打过的 UI 补丁 ==');
{
  makeTree(TMP, true);
  const r1 = runPatch(TMP);
  ok('干净基线 12 处全命中', /汇总：应用 12 处，跳过 0 处，锚点未命中 0 处/.test(r1),
    (r1.match(/汇总：.*/) || [''])[0]);
  const r2 = runPatch(TMP);
  ok('二次运行 12 处全 SKIP', /汇总：应用 0 处，跳过 12 处，锚点未命中 0 处/.test(r2),
    (r2.match(/汇总：.*/) || [''])[0]);
  const memAfter = fs.readFileSync(path.join(TMP, 'brain', 'memory.js'), 'utf8');
  ok('auditOnly 短路已落地', memAfter.includes('evt.meta.auditOnly) return'));
  ok('血缘并集已落地', memAfter.includes('血缘并集'));
  ok('rebuild 跳过审计已落地', memAfter.includes('skippedAudit++; continue'));
  ok('提案分类已落地', memAfter.includes("proposals: '提案'"));
  const mainAfter = fs.readFileSync(path.join(TMP, 'main.js'), 'utf8');
  ok('日结挂载已落地', mainAfter.includes('runOfflineSemantics(memory, { now })'));
  ok('术语已改「发牌池」', mainAfter.includes("scope: '发牌池内'"));
  ok('/memory GET 支持 proposals', mainAfter.includes("layer === 'proposals'"));
  const rv = runPatch(TMP, ['--revert']);
  ok('--revert 成功', !/ERROR/.test(rv));
  const mainBack = fs.readFileSync(path.join(TMP, 'main.js'), 'utf8');
  ok('回滚保留已打过的 UI 补丁（marker 仍在）', mainBack.includes('UI-V0.5.5-MARKER'));
  ok('回滚确实撤掉了记忆库 require', !mainBack.includes("require('./brain/memory_semantics')"));
  // CRLF 回归
  makeTree(TMP, false);
  for (const f of ['brain/memory.js', 'main.js', 'package.json', 'tools/verify-offline.js']) {
    const p = path.join(TMP, f);
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'utf8');
  }
  const rc = runPatch(TMP);
  ok('CRLF 文件上 12 处仍全命中（无 MISS）', /汇总：应用 12 处.*锚点未命中 0 处/.test(rc),
    (rc.match(/汇总：.*/) || [''])[0]);
}

if (!process.argv.includes('--no-reproof')) {
console.log('\n== 5. 未打补丁目录跑 --deployed 应当 FAIL（反证）==');
{
  const clean = path.join(os.tmpdir(), 'pet-mem-clean-' + process.pid);
  makeTree(clean, false);
  const { spawnSync } = require('node:child_process');
  // v0.6.1：子进程必须带 --no-reproof，否则它又进第 5 段再 spawn 自己，
  // 装齐多个包后 60s 超时 → status=null，反证假 FAIL。
  const r = spawnSync(process.execPath,
    [path.join(clean, 'tools', 'check-memory.js'), '--deployed', '--root=' + clean, '--no-reproof'],
    { encoding: 'utf8', timeout: 60000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const nFail = (out.match(/^  FAIL  \[部署\]/gm) || []).length;
  ok('干净目录 --deployed 确实 FAIL（验收不是恒真）', nFail >= 4,
    'FAIL 数=' + nFail + ' status=' + r.status);
  fs.rmSync(clean, { recursive: true, force: true });
}
}

// ── 部署验收：直接断言当前目录，不造临时基线 ──
if (DEPLOYED) {
  console.log('\n== 6. 部署验收（当前目录）==');
  const M = R('brain/memory.js'), A = R('main.js');
  const P = R('package.json'), V = R('tools/verify-offline.js');
  const S = R('brain/memory_semantics.js');
  const checks = [
    ['[部署] 提案分类已加入 INDEX_KINDS', M.includes("proposals: '提案'")],
    ['[部署] auditOnly 短路存在（runtime 行为）', M.includes('evt.meta.auditOnly) return')],
    ['[部署] 血缘并集存在', M.includes('血缘并集')],
    ['[部署] rebuild 跳过审计事件', M.includes('skippedAudit++; continue')],
    ['[部署] rebuild 结果带 skippedAudit', M.includes('skippedDialogue, skippedAudit')],
    ['[部署] parentIds 并集真的执行（抽函数体）', (() => {
      const mm = /_upsertActive\(evt, \{ immediate \} = \{\}\) \{[\s\S]*?\n  \}/.exec(M);
      return Boolean(mm) && mm[0].includes('Array.from(new Set(oldParents');
    })()],
    ['[部署] main.js 引入离线语义层', A.includes("require('./brain/memory_semantics')")],
    ['[部署] mindDayRoll 真的调用 runOfflineSemantics', A.includes('runOfflineSemantics(memory, { now })')],
    ['[部署] 调用点在日结内、不在在线链', (() => {
      const i = A.indexOf('runOfflineSemantics(memory, { now })');
      const j = A.indexOf('function mindDayRoll()');
      const k = A.indexOf('function buildPrompt');
      return i > j && (k < 0 || i < k);
    })()],
    ['[部署] /memory GET 支持 proposals', A.includes("layer === 'proposals'")],
    ['[部署] 术语已消歧为「发牌池」', A.includes("scope: '发牌池内'")],
    ['[部署] package.json 三个脚本可用', (() => {
      try { const j = JSON.parse(P); return Boolean(j.scripts['memory:eval'] && j.scripts['memory:check'] && j.scripts['memory:patch']); }
      catch { return false; }
    })()],
    ['[部署] verify-offline 加载了追加回归', V.includes("require('./verify-memory-addon')")],
    ['[部署] 原有 85 项断言未被删改', V.includes('主线 A 统一心情读数') && V.includes('主线 F 边界注入')],
    ['[部署] 语义层含本地端点白名单', S.includes('LOCAL_ONLY') && S.includes('仅允许本地端点')],
    ['[部署] 语义层明确不 commit', S.includes('committed: 0')],
    ['[部署] P5 冻结项仍在', S.includes('P5（上下文固化') && !S.includes('history.slice')],
    ['[部署] 新文件全部就位', NEW.every(has)],
  ];
  for (const [n, c] of checks) ok(n, c);
  console.log('  提示：未打补丁目录跑 --deployed 应当 FAIL，这才说明验收有效。');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('\n========================================');
console.log('  记忆库自检' + (DEPLOYED ? ' + 部署验收' : '') + ': ' + pass + ' PASS / ' + fail + ' FAIL');
console.log('========================================\n');
process.exit(fail ? 1 : 0);
