#!/usr/bin/env node
'use strict';
/*
 * 记忆库修订 v0.6.1 · 自检 / 部署验收
 *   node tools/check-memory-fix.js                开发自检（反向 UNPATCH 造基线）
 *   node tools/check-memory-fix.js --deployed    部署验收（直接断言当前目录）
 *
 * 以行为断言为主：vm 真跑补丁脚本、真造差异目录、真 monkey-patch http.request。
 * 不写死 PASS 总数，也不靠注释文字存在与否。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const cp = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DEPLOYED = process.argv.includes('--deployed');
const { PATCHES, FILES, NEW_FILES, SUFFIX } = require('./apply-memory-fix');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};
const readN = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function syntaxOk(f) {
  try { cp.execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); return true; }
  catch (e) { return String(e.stderr || e.message); }
}

function copyTree(dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const [k, f] of Object.entries(FILES)) {
    const out = path.join(dst, path.relative(ROOT, f));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(f, out);
  }
  for (const n of NEW_FILES) {
    const out = path.join(dst, n);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(path.join(ROOT, n), out);
  }
  // 回归脚本要 require 到 brain/*，把整份 brain 复制过去
  const bdir = path.join(ROOT, 'brain');
  if (fs.existsSync(bdir)) {
    fs.mkdirSync(path.join(dst, 'brain'), { recursive: true });
    for (const f of fs.readdirSync(bdir)) {
      const s = path.join(bdir, f);
      if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(dst, 'brain', f));
    }
  }
  // apply-memory-patch.js 会 require 自身目录下的工具？不需要，但要能跑到
  for (const n of ['tools/apply-memory-patch.js', 'tools/check-memory.js']) {
    const s = path.join(ROOT, n);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dst, n));
  }
  return dst;
}
function unpatchDir(dst) {
  const acc = Object.create(null);
  for (const p of PATCHES) {
    const file = path.join(dst, path.relative(ROOT, FILES[p[0]]));
    const t = acc[file] != null ? acc[file] : readN(file);
    const to = p[3].replace(/\r\n/g, '\n');
    const from = p[2].replace(/\r\n/g, '\n');
    acc[file] = t.includes(to) ? t.replace(to, from) : t;
  }
  for (const [f, t] of Object.entries(acc)) fs.writeFileSync(f, t, 'utf8');
}
function runPatch(dst, args) {
  return cp.execFileSync(process.execPath,
    [path.join(dst, 'tools', 'apply-memory-fix.js'), ...(args || [])],
    { cwd: dst, encoding: 'utf8', stdio: 'pipe', timeout: 60000 });
}

console.log(DEPLOYED ? '== 部署验收 --deployed ==' : '== 开发自检（反向 UNPATCH 造基线）==');

// ── 1. 包完整性 / 语法 ──
for (const n of NEW_FILES) ok('包内文件存在 ' + n, fs.existsSync(path.join(ROOT, n)));
for (const [k, f] of Object.entries(FILES)) ok('目标文件存在 ' + k, fs.existsSync(f));
for (const [k, f] of Object.entries(FILES)) {
  if (k === 'readme') {
    // node --check 不认 .txt：换正确的检查（内容完整性），不是跳过也不是假 PASS
    const t = fs.readFileSync(f, 'utf8');
    ok('说明文档完整 ' + k, t.includes('验证结果') && t.includes('包内无法独立跑'));
    continue;
  }
  const r = syntaxOk(f);
  ok('语法 OK ' + k, r === true, r === true ? '' : r);
}
for (const n of NEW_FILES.filter((x) => x.endsWith('.js'))) {
  const r = syntaxOk(path.join(ROOT, n));
  ok('语法 OK ' + n, r === true, r === true ? '' : r);
}

// ── 2. 当前目录的补丁标记 ──
const byKey = Object.create(null);
for (const [k, f] of Object.entries(FILES)) byKey[k] = readN(f);
for (const [k, name, , , marker] of PATCHES) {
  ok('已应用 ' + name, byKey[k].includes(marker));
}

// ── 3. 真行为：consistencyCheck 不是恒真（造差异目录）──
try {
  const sem = require(path.join(ROOT, 'brain', 'memory_semantics.js'));
  const { Memory } = require(path.join(ROOT, 'brain', 'memory.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-check-'));
  try {
    const m = new Memory({ dir, indexDir: path.join(dir, 'index'),
      diaryDir: path.join(dir, 'diary'), now: () => 1700000000000 });
    m.addEvent({ text: '事实 A', kind: 'fact', source: 'host', at: 1700000000000 });
    m.addEvent({ text: '事实 B', kind: 'fact', source: 'host', at: 1700000000001 });
    m.syncIndexSnapshot();
    const clean = sem.consistencyCheck(m);
    ok('干净实例 ok=true 且 compared 有明细', clean.ok === true && clean.compared.length >= 2,
      JSON.stringify(clean.diffs));
    const adir = path.join(m.indexDir, m.indexKinds.active);
    const f = fs.readdirSync(adir).filter((x) => /\.md$/.test(x))[0];
    const p = path.join(adir, f);
    const lines = fs.readFileSync(p, 'utf8').split('\n');
    const idx = lines.findIndex((l) => /^\|/.test(l) && !/编号/.test(l) && !/^\|---/.test(l));
    ok('能定位投影表格数据行', idx > 0);
    if (idx > 0) {
      lines.splice(idx, 1);
      fs.writeFileSync(p, lines.join('\n'), 'utf8');
      const broken = sem.consistencyCheck(m);
      ok('人为删一行 → ok=false 且 diffs 非空（空壳会恒真）',
        broken.ok === false && broken.diffs.length > 0, JSON.stringify(broken));
      ok('一致性校验只读：没有把删掉的行补回来',
        fs.readFileSync(p, 'utf8') === lines.join('\n'));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} catch (e) { ok('consistencyCheck 行为冒烟无异常', false, e.message); }

// ── 4. 真行为：callLocal 守卫不发请求 ──
try {
  const sem = require(path.join(ROOT, 'brain', 'memory_semantics.js'));
  const http = require('node:http');
  const orig = http.request;
  let calls = 0;
  http.request = function () { calls++; return { on() {}, write() {}, end() {}, destroy() {} }; };
  Promise.resolve(sem.callLocal({ url: 'https://api.deepseek.com/v1/chat/completions' }, 'p', 50))
    .then((r) => {
      ok('callLocal 非本地直调返回 null', r === null);
      ok('callLocal 非本地直调 0 次 http.request', calls === 0, 'calls=' + calls);
      http.request = orig;
    });
} catch (e) { ok('callLocal 守卫冒烟无异常', false, e.message); }

// ── 5. 真行为：时序整数校验 ──
try {
  const sem = require(path.join(ROOT, 'brain', 'memory_semantics.js'));
  const good = (over) => Object.assign({
    op: 'consolidate', kind: 'fact', source: 'agent', text: 'x', importance: '中',
    parentIds: ['e'], evidenceIds: ['e'], canonicalId: 'c', valid_from: null, valid_to: null,
    modelMeta: { model: 'template', version: sem.SCHEMA_VERSION, promptHash: sem.PROMPT_HASH },
  }, over);
  let allRejected = true;
  for (const v of ['', true, '1e3', 1.5, NaN, Infinity, -1]) {
    if (sem.validateProposal(good({ valid_from: v })).ok) allRejected = false;
  }
  ok('Number() 漏洞（空串/布尔/科学计数/小数/NaN/负）全被拒', allRejected);
  ok('合法整数与 null 仍通过',
    sem.validateProposal(good({ valid_from: 10, valid_to: 20 })).ok === true &&
    sem.validateProposal(good()).ok === true);
} catch (e) { ok('时序校验冒烟无异常', false, e.message); }

// ── 6. 静态：保护后续扩展模块导出锚点 ──
ok('导出清单兼容两种形态（callLocal 仍在，且三档位导出补丁未被破坏）',
  byKey.sem.includes('callLocal,') &&
  (/function setTierGate\(fn\)/.test(byKey.sem)
    ? byKey.sem.includes('detect, setTierGate, setFailureHandler,')
    : byKey.sem.includes('  validateProposal, commitApproved, detect, callLocal,')));
ok('v0.6.0 备份脚本已带 force',
  byKey.patch.includes('function backup(f, force)') && byKey.patch.includes('const refresh = changed > 0'));
ok('check-memory 已带 --no-reproof', byKey.check.includes('--no-reproof'));

// ── 7. 反证：干净基线缺少全部标记 ──
if (DEPLOYED) {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-unpatched-'));
  try {
    copyTree(dst); unpatchDir(dst);
    let missing = 0;
    for (const [k, , , , marker] of PATCHES) {
      const t = readN(path.join(dst, path.relative(ROOT, FILES[k])));
      if (!t.includes(marker)) missing++;
    }
    ok('反证：干净基线缺全部 ' + PATCHES.length + ' 个标记（验收不恒真）',
      missing === PATCHES.length, '实际缺 ' + missing + '/' + PATCHES.length);
  } finally { fs.rmSync(dst, { recursive: true, force: true }); }
}

// ── 8. 开发自检：干净基线 → 真打补丁 → 幂等 → 回滚 → CRLF ──
if (!DEPLOYED) {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-dev-'));
  try {
    copyTree(dst); unpatchDir(dst);
    const out1 = runPatch(dst);
    const nOk = (out1.match(/^OK    /gm) || []).length;
    const nMiss = (out1.match(/^MISS  /gm) || []).length;
    ok('干净基线上全部补丁命中', nOk === PATCHES.length, 'OK=' + nOk + '/' + PATCHES.length);
    ok('干净基线上 0 MISS', nMiss === 0, 'MISS=' + nMiss);
    const out2 = runPatch(dst);
    ok('二次运行全 SKIP（幂等）', !/^OK    /m.test(out2) && /SKIP/.test(out2));
    const rev = runPatch(dst, ['--revert']);
    ok('--revert 不依赖 addon 存在', /已回滚|SKIP/.test(rev));

    const crlf = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-crlf-'));
    try {
      copyTree(crlf); unpatchDir(crlf);
      for (const f of Object.values(FILES)) {
        const p = path.join(crlf, path.relative(ROOT, f));
        fs.writeFileSync(p, readN(p).replace(/\n/g, '\r\n'), 'utf8');
      }
      const out3 = runPatch(crlf);
      ok('CRLF 基线上补丁仍全命中',
        (out3.match(/^OK    /gm) || []).length === PATCHES.length,
        out3.split('\n').filter((l) => l.startsWith('MISS')).join(' | '));
      ok('CRLF 落盘保持原风格', fs.readFileSync(path.join(crlf, 'brain/memory_semantics.js'), 'utf8').includes('\r\n'));
    } finally { fs.rmSync(crlf, { recursive: true, force: true }); }
  } catch (e) { ok('开发自检流程无异常', false, e.message); }
  finally { fs.rmSync(dst, { recursive: true, force: true }); }
}

// 让第 4 段的 Promise 有机会 settle
setTimeout(() => {
  console.log('\n========================================');
  console.log('  ' + pass + ' PASS / ' + fail + ' FAIL' + (DEPLOYED ? '（部署验收）' : '（开发自检）'));
  console.log('========================================');
  if (fail) process.exit(1);
}, 60);
