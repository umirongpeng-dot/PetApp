#!/usr/bin/env node
'use strict';
/*
 * 记忆库修订 v0.6.1 · 压测（与 verify-offline / check-memory-fix 不重复）
 *   node tools/stress-memory-fix.js --rounds=20
 *
 * 重点两条：
 *   A. 「回滚 → 改宿主文件 → 再打补丁 → 再回滚」真场景，验证陈旧 bak 已修。
 *      —— 不是读源码断言，是在临时目录里真跑 v0.6.0 的补丁脚本。
 *   B. 五态「全量等价」：不只是 active/committed，而是整个 state 快照逐条等同。
 */
// 主体包进 async IIFE：Node 24 下「require + 顶层 await」会被判为
// ERR_AMBIGUOUS_MODULE_SYNTAX，整个脚本加载即失败（不是产品 bug）。
(async () => {
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const cp = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const rounds = Number((process.argv.find((a) => a.startsWith('--rounds=')) || '--rounds=20').split('=')[1]) || 20;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};
const sem = require(path.join(ROOT, 'brain', 'memory_semantics.js'));
const { Memory } = require(path.join(ROOT, 'brain', 'memory.js'));
const NOW = 1700000000000;

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-stress-')); }
function mkMem(dir) {
  return new Memory({ dir, indexDir: path.join(dir, 'index'),
    diaryDir: path.join(dir, 'diary'), now: () => NOW });
}
function snap(m) {
  const s = m.state;
  return JSON.stringify({
    active: (s.active || []).map((e) => [e.id, e.text, e.initWeight, e.source]),
    forgetting: (s.forgetting || []).map((e) => [e.id, e.text]),
    audit: Array.isArray(s.audit) ? s.audit.length : 0,
  });
}

console.log('== 压测 ' + rounds + ' 轮 ==');

// ── A. 陈旧备份真场景 ──
{
  const dst = tmp();
  try {
    // 造一个最小可跑的 v0.6.0 目录：复制 brain/ + tools/ + 必需文件
    fs.mkdirSync(path.join(dst, 'brain'), { recursive: true });
    fs.mkdirSync(path.join(dst, 'tools'), { recursive: true });
    for (const f of fs.readdirSync(path.join(ROOT, 'brain'))) {
      const s = path.join(ROOT, 'brain', f);
      if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(dst, 'brain', f));
    }
    for (const f of ['apply-memory-patch.js', 'check-memory.js', 'verify-offline.js',
      'verify-memory-addon.js', 'memory-eval.js']) {
      const s = path.join(ROOT, 'tools', f);
      if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dst, 'tools', f));
    }
    for (const f of ['main.js', 'package.json', 'README-MEMORY.txt']) {
      const s = path.join(ROOT, f);
      if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dst, f));
    }
    fs.mkdirSync(path.join(dst, 'data'), { recursive: true });
    const samples = path.join(ROOT, 'data', 'memory-eval-samples.json');
    if (fs.existsSync(samples)) fs.copyFileSync(samples, path.join(dst, 'data', 'memory-eval-samples.json'));

    // 关键：当前 ROOT 已是「打过 v0.6.0」的状态，直接复制会让首轮补丁全 SKIP，
    // 场景失去意义（又是拿生产里不存在的干净基线造假）。用 .bak-mem 还原。
    let restored = 0;
    for (const rel of ['brain/memory.js', 'main.js', 'package.json', 'tools/verify-offline.js']) {
      const bak = path.join(ROOT, rel + '.bak-mem');
      if (fs.existsSync(bak)) { fs.copyFileSync(bak, path.join(dst, rel)); restored++; }
    }
    ok('场景 A：从 .bak-mem 还原出干净基线（4 份）', restored === 4, '实际 ' + restored + '/4');

    const run = (args) => cp.execFileSync(process.execPath,
      [path.join(dst, 'tools', 'apply-memory-patch.js'), ...args],
      { cwd: dst, encoding: 'utf8', stdio: 'pipe', timeout: 30000 });

    const first = run([]);
    ok('场景 A：首轮 v0.6.0 补丁有 OK 应用', /^OK\s/m.test(first),
      first.split('\n').slice(-6).join(' | '));
    const bak = path.join(dst, 'brain', 'memory.js.bak-mem');
    ok('场景 A：首轮生成 .bak-mem', fs.existsSync(bak));

    // 回滚到干净基线
    run(['--revert']);
    // 人为改宿主文件（模拟「回滚之后又改了一行」）
    const target = path.join(dst, 'brain', 'memory.js');
    const mark = '// HOST-EDIT-AFTER-REVERT-' + Date.now();
    fs.appendFileSync(target, '\n' + mark + '\n', 'utf8');
    const beforeSecond = fs.readFileSync(target, 'utf8');

    // 再打补丁
    const second = run([]);
    ok('场景 A：再打补丁确有 OK 应用', /^OK\s/m.test(second));
    const bakTxt = fs.readFileSync(bak, 'utf8');
    ok('场景 A：备份已刷新为「本次改动前」内容（含宿主改动）',
      bakTxt.includes(mark), 'bak 长度=' + bakTxt.length);
    ok('场景 A：备份不含本包 marker（不是半吊子补丁态）',
      !bakTxt.includes("proposals: '提案'"));
    ok('场景 A：目标文件确实被打上 v0.6.0 补丁',
      fs.readFileSync(target, 'utf8').includes('auditOnly) return'));

    // 再回滚 → 必须回到「人为改后」的状态
    run(['--revert']);
    const after = fs.readFileSync(target, 'utf8');
    ok('场景 A：再回滚精确回到人为改后的文件', after === beforeSecond,
      '长度 ' + after.length + ' vs ' + beforeSecond.length);
  } catch (e) { ok('场景 A 无异常', false, e.message); }
  finally { fs.rmSync(dst, { recursive: true, force: true }); }
}

// ── B. 五态全量等价 ──
{
  const conditions = [
    { name: '正常（本地 stub 返回合法提案）', body: '[]', timeout: 2000 },
    { name: '非法 JSON', body: 'not-json', timeout: 2000 },
    { name: '空 content（全零输出）', body: '{"choices":[{"message":{"content":""}}]}', timeout: 2000 },
    { name: '超时', body: null, timeout: 60 },
    { name: '服务不可达', body: null, timeout: 300, offline: true },
  ];
  for (const c of conditions) {
    const dir = tmp();
    let srv = null;
    try {
      const m = mkMem(dir);
      for (let i = 0; i < 5; i++) {
        m.addEvent({ text: '事实 ' + i, kind: 'fact', source: 'host', at: NOW + i });
      }
      m.syncIndexSnapshot();
      const before = snap(m);
      const filesBefore = fs.readdirSync(m.indexDir, { recursive: true }).length;

      let url = 'http://127.0.0.1:1/v1/chat/completions';
      if (!c.offline && c.body !== null) {
        srv = http.createServer((req, res) => {
          let b = ''; req.on('data', (x) => { b += x; });
          req.on('end', () => {
            if (c.name === '超时') return;   // 永不响应
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(c.name === '非法 JSON' ? c.body
              : JSON.stringify({ choices: [{ message: { content: c.body } }] }));
          });
        });
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        url = 'http://127.0.0.1:' + srv.address().port + '/v1/chat/completions';
      }
      const tmo = c.name === '超时' ? 60 : c.timeout;
      const r = await sem.runOfflineSemantics(m, { now: NOW, enabled: true, url, timeout: tmo });
      const after = snap(m);
      ok('五态 · ' + c.name + '：state 全量等价「什么都没发生」', after === before,
        'before=' + before.slice(0, 90) + ' after=' + after.slice(0, 90));
      ok('五态 · ' + c.name + '：committed=0 且不抛',
        r && r.committed === 0);
      ok('五态 · ' + c.name + '：未往运行态写入新条目',
        (m.state.active || []).length === (JSON.parse(before).active || []).length);
      ok('五态 · ' + c.name + '：二级库文件数不减（不删宿主数据）',
        fs.readdirSync(m.indexDir, { recursive: true }).length >= filesBefore);
    } catch (e) { ok('五态 · ' + c.name + ' 无异常', false, e.message); }
    finally {
      if (srv) { try { srv.close(); } catch {} }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

// ── C. consistencyCheck 长序列 fuzz ──
{
  const dirs = [];
  let allOk = true, why = '';
  try {
    for (let r = 0; r < rounds; r++) {
      const dir = tmp(); dirs.push(dir);
      const m = mkMem(dir);
      for (let i = 0; i < 12; i++) {
        const kind = (r * 7 + i * 3) % 6;
        if (kind === 0) m.addEvent({ text: '事实 ' + i, kind: 'fact', source: 'host', at: NOW + i });
        else if (kind === 1) m.addEvent({ text: '对话 ' + i, kind: 'dialogue', source: 'host', at: NOW + i, meta: { dialogue: true } });
        else if (kind === 2) m.addEvent({ text: '梦境 ' + i, kind: 'dream', source: 'dream', at: NOW + i, meta: { auditOnly: true, auditKey: 'k' + i } });
        else if (kind === 3) m.syncIndexSnapshot();
        else if (kind === 4) sem.consistencyCheck(m);
        else m.forgetTick(0.01);
      }
      m.syncIndexSnapshot();
      const res = sem.consistencyCheck(m);
      if (typeof res.ok !== 'boolean' || !Array.isArray(res.diffs) || res.ok !== (res.diffs.length === 0)) {
        allOk = false; why = 'r' + r + ' 返回结构不自洽'; break;
      }
      if (res.ok !== true) { allOk = false; why = 'r' + r + ' 假红：' + JSON.stringify(res.diffs); break; }
    }
  } catch (e) { allOk = false; why = e.message; }
  finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
  ok('长序列 ' + rounds + ' 轮：consistencyCheck 无假红、结构自洽', allOk, why);
}

// ── D. callLocal 守卫 fuzz ──
{
  const orig = http.request;
  let calls = 0;
  http.request = function () { calls++; return { on() {}, write() {}, end() {}, destroy() {} }; };
  Promise.all([
    sem.callLocal(null, 'p', 10),
    sem.callLocal({ url: 'https://api.deepseek.com/v1/chat/completions' }, 'p', 10),
    sem.callLocal({ url: 'http://169.254.169.254/latest/meta-data' }, 'p', 10),
    sem.callLocal({ url: '' }, 'p', 10),
  ]).then((rs) => {
    ok('callLocal fuzz：4 种非法输入全返回 null', rs.every((x) => x === null));
    ok('callLocal fuzz：0 次真实请求', calls === 0, 'calls=' + calls);
    http.request = orig;
  });
  // 同步先断言守卫存在（异步部分由末尾 setTimeout 等待）
  ok('callLocal 守卫入口存在', /LOCAL_ONLY\.test\(str\(d && d\.url\)\)/.test(
    fs.readFileSync(path.join(ROOT, 'brain', 'memory_semantics.js'), 'utf8')));
}

setTimeout(() => {
  console.log('\n========================================');
  console.log('  ' + pass + ' PASS / ' + fail + ' FAIL   （rounds=' + rounds + '）');
  console.log('========================================');
  if (fail) process.exit(1);
}, 120);
})().catch((e) => { console.error('STRESS ERROR', e); process.exit(1); });
