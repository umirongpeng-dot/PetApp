#!/usr/bin/env node
'use strict';
/**
 * 桌宠主线更新包 v0.8.4 · 纯增量补丁
 *   1. V42 跨平台热修（tools/verify-83.js，path.join 替代写死 POSIX）
 *   2. ② 发起权归位：日记抓取排序化 / D1 当日峰值 / D2 日期口径 /
 *      梦境情绪加权 / 心理活动消费端（brain/diaryDream.js 挂 mindDayRoll）
 *   3. 情绪→特质成长算式（brain/growthAffinity.js，饱和防正反馈 + 对冲）
 *   4. 探测式 UI：生长卡片 + 模型贡献度展示（已存在即 SKIP，绝不覆盖本机增量）
 *   5. 本机真跑辅助 tools/regrow-local.js（真本地 4B 端点，云端连不上）
 *
 * ★ 本机增量保护（宿主 8.3 后自加，不属于任何交付包）：
 *   main.js /version 路由、panel.html #appVersion + 动态 title、
 *   panel.js refreshAppVersion + setInterval。本包四项全部「先探测后插」，
 *   并在 check-84 里做打补丁前后逐字节一致断言。
 * ★ 不碰：/version 级联（按口径 A，展示层归宿主）、readV2M、mstate.read、
 *   冻结三项、黑白灰硬边界、calls=0、/mind dream 宿主后门、MAX_SLOTS=9。
 *
 * 用法：node tools/apply-84.js [--dry-run|--revert|--report]
 */
'use strict';

const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const MARK = '/* v0.8.4 */';
const BAK = '.bak-84';
const L = function () { return Array.prototype.slice.call(arguments).join('\n'); };

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[8.4] 未找到 app 根目录（缺 main.js）。cwd=' + cwd);
  process.exit(1);
}
const ROOT = appRoot();
const P = (f) => path.join(ROOT, f);
const read = (f) => fs.readFileSync(P(f), 'utf8');
const write = (f, t) => fs.writeFileSync(P(f), t, 'utf8');
// CRLF：读时归一化为 \n 做锚点匹配，写回时按原风格还原，避免打补丁后混行。
const norm = (t) => String(t).replace(/\r\n/g, '\n');
const denorm = (t, crlf) => crlf ? String(t).replace(/\n/g, '\r\n') : String(t);

const ADDS = ['brain/growthAffinity.js', 'brain/diaryDream.js'];

const PATCHES = [
  /* ── 1. V42 跨平台热修 ─────────────────────────────────────────── */
  {
    id: 'P1-V42-crossplatform', file: 'tools/verify-83.js',
    find: "t('V42 touch 落在 DATA_DIR 而非 tmpdir', HB.fileOf('/data/x') === '/data/x/.pet-alive');",
    replace: L(
      MARK,
      "// 语义不变：仍验「落在 DATA_DIR 而非 tmpdir」，但两边都走同一套 path 实现。",
      "// 云端 Linux 恰好等于写死串 → 假绿；Windows path.sep 不同 → 假红。",
      "const d84 = path.resolve('/data/x'), f84 = HB.fileOf(d84);",
      "t('V42 touch 落在 DATA_DIR 而非 tmpdir', f84 === path.join(d84, HB.FILE) && path.dirname(f84) !== os.tmpdir());"),
  },

  /* ── 2. main.js 装配 ─────────────────────────────────────────────── */
  {
    id: 'P2-main-require', file: 'main.js',
    find: "const heartbeat83 = require('./brain/heartbeat');",
    replace: L(
      "const heartbeat83 = require('./brain/heartbeat');",
      MARK,
      "const growthAffinity84 = require('./brain/growthAffinity');",
      "const diaryDream84 = require('./brain/diaryDream');"),
  },

  /* ── 3. ② 离线臂挂 mindDayRoll ──────────────────────────────────── */
  {
    // 插在 box.flush 之前：只在日结窗口跑，不进在线链、不增模型调用。
    // 失败 catch 吞掉 = 逐条等同「什么都没发生」。
    id: 'P3-dayroll-arm', file: 'main.js',
    find: '    const flushed = box.flush(now);',
    replace: L(
      MARK,
      '    // v0.8.4：思维性②的离线发起臂。日记抓取排序 / 当日峰值 / 日期口径 /',
      '    // 梦境情绪加权 / 心理活动消费端 / 情绪→特质成长，全部只产结构化结果；',
      '    // 写回仍走既有③调用点，/mind dream 宿主后门保持原样。',
      '    try {',
      '      const day84 = diaryDream84.runDayRoll({',
      '        state: memory.state, mental: currentMental(), mindState,',
      '        readOut: (typeof currentMental === "function" ? currentMental() : null),',
      '        peakToday: (mindState.mentalHistory || []).slice(-40).reduce((m, x) => Math.max(m, Math.abs(Number(x.valence) || 0)), 0),',
      '        dreamCandidates: (memory.state.active || []).filter((e) => e && e.kind !== "auditOnly"),',
      '      }, { now, long: false, seed: String((config && config.brainId) || "unknown") });',
      '      const gh84 = growthAffinity84.gains(',
      '        (mindState.mentalHistory || []).map((x) => ({ label: x.label, at: x.at, intensity: x.intensity })), now);',
      '      mindState.growth84 = { dayroll: day84.ok, gains: gh84.gains, candidateAxes: gh84.candidateAxes, at: now };',
      '      if (day84.ok && day84.psych) mindState.psychTrace84 = day84.psych;',
      '    } catch (_) { /* 离线臂失败等同什么都没发生 */ }',
      '',
      '    const flushed = box.flush(now);'),
  },

  /* ── 4. 探测式 UI：model tab 生长卡片 ───────────────────────────── */
  {
    id: 'P4-panel-html-growth', file: 'renderer/panel.html',
    skipIf: 'id="brainGrowth"',
    find: '      <section id="model">',
    replace: L(
      '      <section id="model">',
      '        ' + MARK,
      '        <div class="opt-card" id="brainGrowth">',
      '          <h3>出厂 / 换脑生长 · 模型贡献度</h3>',
      '          <div class="hint" style="margin-bottom:6px">',
      '            默认 <b>template</b>（模板降级）。本机真端点跑一次 regrow 后变为 <b>model</b>；',
      '            数值 δ 以 g0 为参考一次固化、带 brainId / modelMeta，运行期只读。',
      '          </div>',
      '          <div class="row"><button id="bgRefresh" class="plain">刷新状态</button>',
      '            <span id="bgOut" class="hint">未读取</span></div>',
      '          <div id="bgMeta" class="opt-out">source / contribution / deviation 显示在这里。</div>',
      '        </div>'),
  },

  /* ── 5. 探测式 UI：loadBrainGrowth 函数 ─────────────────────────── */
  {
    id: 'P5-panel-js-fn', file: 'renderer/panel.js',
    skipIf: 'function loadBrainGrowth',
    find: 'async function renderPresets() {',
    replace: L(
      MARK,
      'async function loadBrainGrowth() {',
      '  try {',
      '    const s = await petApi.brainStatus();',
      '    const out = document.getElementById("bgOut");',
      '    const meta = document.getElementById("bgMeta");',
      '    if (!out || !meta) return;',
      '    const src = (s && s.source) || "template";',
      '    out.textContent = "source=" + src + " · contribution=" +',
      '      ((s && Number(s.modelContribution)) || 0).toFixed(3) + " · brainId=" + ((s && s.brainId) || "unknown");',
      '    meta.textContent = JSON.stringify((s && s.assets) || {}, null, 2);',
      '  } catch (e) { const o = document.getElementById("bgOut"); if (o) o.textContent = "读取失败：" + e.message; }',
      '}',
      "document.addEventListener('DOMContentLoaded', () => {",
      "  const b = document.getElementById('bgRefresh'); if (b) b.addEventListener('click', loadBrainGrowth);",
      '  loadBrainGrowth();   // 自动读一次；不碰 init()、不碰 refreshAppVersion',
      '});',
      '',
      'async function renderPresets() {'),
  },
];

/* ── 执行 ─────────────────────────────────────────────────────────── */
function probe() {
  const m = read('main.js');
  return {
    v080: fs.existsSync(P('tools/check-update.js')),
    v081: fs.existsSync(P('tools/check-81.js')),
    v082: fs.existsSync(P('brain/readV2M.js')),
    v083: fs.existsSync(P('brain/brainGrowth.js')),
    // v084 判「补丁已打」而非「脚本文件已解压」（包里本来就带 check-84.js）
    v084: /growthAffinity84\s*=\s*require\('\.\/brain\/growthAffinity'\)/.test(m),
    webm: fs.existsSync(P('tools/webm-names-81.json')),
  };
}

function doRevert() {
  const lines = ['UPDATE84_PATCH_REPORT v0.8.4', 'mode: revert'];
  let n = 0;
  for (const f of ['main.js', 'renderer/panel.html', 'renderer/panel.js', 'tools/verify-83.js']) {
    const b = P(f + BAK);
    if (fs.existsSync(b)) { fs.writeFileSync(P(f), fs.readFileSync(b)); n++; lines.push('  RESTORE ' + f); }
  }
  // ★ 不删除 ADDS 新模块：它们是包体自带文件，不是补丁产物。
  //   早期版本 --revert 会 unlink 它们，而再打补丁时 ADDS 源指向自身、
  //   已不存在 → 回滚后再打得到「补丁在、模块缺」的半吊子现场。
  lines.push('  KEEP   ' + ADDS.join(', ') + '（包体自带，不属补丁）');
  lines.push('summary: REVERTED files=' + n);
  console.log(lines.join('\n'));
  if (!REPORT) fs.writeFileSync(P('UPDATE84_PATCH_REPORT.txt'), lines.join('\n') + '\n');
}

function main() {
  if (REVERT) return doRevert();
  const pr = probe();
  const lines = ['UPDATE84_PATCH_REPORT v0.8.4', 'mode: ' + (DRY ? 'dry-run' : 'apply'),
    'probe: ' + JSON.stringify(pr), ''];
  let ok = 0, skip = 0, miss = 0;
  const touched = {};
  const working = {};                       // 累积文本，防同文件多补丁互相覆盖
  const EOL = {};
  for (const f of new Set(PATCHES.map((p) => p.file))) {
    const raw = read(f); EOL[f] = /\r\n/.test(raw); working[f] = norm(raw);
  }

  // 每个补丁的「已完成」特征：二次运行据此判 SKIP，而不是因为 find 已消失报 MISS。
  const DONE_IF = {
    'P1-V42-crossplatform': 'path.join(d84, HB.FILE)',
    'P2-main-require': "const growthAffinity84 = require('./brain/growthAffinity');",
    'P3-dayroll-arm': 'diaryDream84.runDayRoll',
    'P4-panel-html-growth': 'id="brainGrowth"',
    'P5-panel-js-fn': 'function loadBrainGrowth',
  };
  for (const p of PATCHES) {
    const cur = working[p.file];
    const done = DONE_IF[p.id];
    if (done && cur.includes(done)) { skip++; lines.push('  SKIP  ' + p.id + ' (已打)'); continue; }
    if (p.skipIf && cur.includes(p.skipIf)) { skip++; lines.push('  SKIP  ' + p.id + ' (已存在)'); continue; }
    if (!cur.includes(p.find)) { miss++; lines.push('  MISS  ' + p.id + ' :: 锚点未命中（该行已被本机改过，按设计绕开不覆盖）'); continue; }
    working[p.file] = cur.replace(p.find, p.replace);
    touched[p.file] = working[p.file];
    ok++; lines.push('  OK    ' + p.id);
  }

  const changed = Object.keys(touched).filter((f) => touched[f] !== norm(read(f)));
  lines.push('');
  lines.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + changed.length);

  if (!DRY) {
    // 备份：本次确有 OK 应用才用「改动前」内容刷新（v0.6.1 修好的语义）
    if (ok > 0) {
      for (const f of changed) {
        const b = P(f + BAK);
        try { fs.writeFileSync(b, fs.readFileSync(P(f))); lines.push('  BACKUP ' + f + ': refreshed'); }
        catch (e) { lines.push('  BACKUP ' + f + ': FAILED ' + e.message); }
      }
    }
    for (const f of changed) write(f, denorm(touched[f], EOL[f]));
    for (const f of ADDS) {
      const src = path.join(__dirname, '..', f);
      if (!fs.existsSync(P(f)) && fs.existsSync(src)) fs.writeFileSync(P(f), fs.readFileSync(src));
    }
    // regrow-local.js 不属于 PATCHES，直接落 tools
    const rl = 'tools/regrow-local.js';
    const rsrc = path.join(__dirname, 'regrow-local.js');
    if (!fs.existsSync(P(rl)) && fs.existsSync(rsrc)) fs.writeFileSync(P(rl), fs.readFileSync(rsrc));
    fs.writeFileSync(P('UPDATE84_PATCH_REPORT.txt'), lines.join('\n') + '\n');
  }
  console.log(lines.join('\n'));
  if (miss > 0 && !DRY) process.exitCode = 0;   // MISS 不算失败：该行已被本机改过
}

main();
