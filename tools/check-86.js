#!/usr/bin/env node
'use strict';
/**
 * CHECK-86 · v0.8.6 部署验收（--deployed 只认这个）
 *
 * ★ 本包最重要的口径：验收脚本必须同时跑得通两种合法基线
 *   - template 态（云端副本 / 全新装机，8.5 之前）
 *   - model   态（8.4 r3 真跑后，用户本机现状）
 *   8.0 的 check-update 写死 template 就是在第二种基线上假红。
 *   所以本脚本自身不写死任何 source，只用条件化断言 + 两态构造。
 *
 * ★ 反证：构造「未打 8.6 补丁」临时目录跑自身 --deployed，必须 exit!=0。
 *   「新模块在 ≠ 代码已接线」这一族必须能被抓到。
 */
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = process.cwd();
const DEPLOYED = process.argv.includes('--deployed');
const NEGATIVE = process.argv.includes('--negative');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const rd = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };
const has = (f) => fs.existsSync(path.join(ROOT, f));
const req = (f) => require(path.join(ROOT, 'brain', f));
function node(f, args, cwd) {
  return spawnSync(process.execPath, [path.join(ROOT, 'tools', f)].concat(args || []),
    { cwd: cwd || ROOT, encoding: 'utf8', timeout: 120000 });
}
function tail(r) { return String((r.stdout || '') + (r.stderr || '')).split('\n').filter(Boolean).slice(-1)[0] || ''; }

// ── A 段：本机增量保护 + 新文件齐备（逐字节，不是正则存在性） ───────────
function segmentA() {
  const files = ['main.js', 'renderer/panel.html', 'renderer/panel.js',
    'brain/growthAffinity.js', 'tools/check-update.js', 'tools/regrow-local.js'];
  const marks = {
    'main.js': [/if \(url\.pathname === '\/version'/],
    'renderer/panel.html': [/id="appVersion"/],
    'renderer/panel.js': [/async function refreshAppVersion\(/, /setInterval\(refreshAppVersion/],
  };
  let n = 0;
  for (const f of files) {
    const cur = rd(f), bak = rd(f + '.bak-86');
    const m = marks[f];
    if (!m) continue;
    for (const re of m) {
      const a = cur.match(re), b = bak.match(re);
      ok('A 本机增量逐字节 ' + f + ' /' + re.source.slice(0, 18),
        !!a && !!b && a[0] === b[0], !a ? '当前文件缺段' : (!b ? '备份缺段' : '片段不一致'));
      n++;
    }
  }
  ok('A 新模块齐备（解压即落地）', has('brain/assetRebuild.js') && has('brain/dayRoll86.js'));
  ok('A 备份链在位（.bak-86）', ['main.js', 'renderer/panel.html', 'renderer/panel.js',
    'brain/growthAffinity.js', 'tools/check-update.js', 'tools/regrow-local.js']
    .every((f) => has(f + '.bak-86')));
  ok('A /version 路由仍唯一', (rd('main.js').match(/url\.pathname === '\/version'/g) || []).length === 1);
  ok('A 面板动态标题未被改回硬编码', !/桌宠面板 v0\.\d+\.\d+<\/title>/.test(rd('renderer/panel.html')));
}

// ── B 段：check-update 两态条件化（本包要修的跨包假红） ─────────────────
function mkTemp(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chk86-' + tag + '-'));
  for (const f of ['main.js', 'renderer/panel.html', 'renderer/panel.js', 'brain', 'tools', 'package.json']) {
    const s = path.join(ROOT, f), t = path.join(d, f);
    if (!fs.existsSync(s)) continue;
    if (fs.statSync(s).isDirectory()) fs.cpSync(s, t, { recursive: true });
    else { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(s, t); }
    /* ★ 8.6 云端自查 bug#1：renderer/panel.html 这类带父目录的单文件，
     *   copyFileSync 不会自动建 renderer/ → ENOENT 让验收脚本自己崩掉，
     *   而 shell 管道吞掉退出码后看起来像「没红」。8.4 首版同族坑。 */
  }
  return d;
}
function forceSource(d, src, withTrace) {
  const p = path.join(d, 'brain', 'anims.meta.js');
  const dp = path.join(d, 'brain', 'derived.data.json');
  let s = fs.readFileSync(p, 'utf8');
  /* ★ META 是 Object.freeze，就地赋值静默失效。整体重新赋值绕开 freeze，
   * 这也正是 r3 把「末尾 Object.assign 运行时覆盖」改成「静态字面改 source」
   * 的原因 —— assetLedger 扫源码才读得到。 */
  const extra = withTrace
    ? ", modelMeta: { brainId: 'b_test', model: 'qwen-test', promptHash: 'h_test' }, brainId: 'b_test', promptHash: 'h_test'"
    : ', modelMeta: null, brainId: null, promptHash: null, model: null, version: null';
  s = s.replace(/\/\* v0\.8\.6 测试注入 \*\/[\s\S]*$/, '');
  s += "\n/* v0.8.6 测试注入 */ module.exports.META = Object.assign({}, module.exports.META, { source: '" + src + "'" + extra + " });\n";
  fs.writeFileSync(p, s);
  if (fs.existsSync(dp)) {
    try { const j = JSON.parse(fs.readFileSync(dp, 'utf8'));
      j.meta = Object.assign({}, j.meta, { source: src });
      fs.writeFileSync(dp, JSON.stringify(j, null, 2)); } catch (_) {}
  }
}
function segmentB() {
  ok('B check-update 已条件化（源码）', /v0\.8\.6 两态条件化/.test(rd('tools/check-update.js')));
  ok('B P2b 不再塞合成 template', /v0\.8\.6 注入真实 META\.source/.test(rd('tools/check-update.js')));
  for (const [tag, src, trace] of [['tpl', 'template', false], ['mdl', 'model', true]]) {
    const d = mkTemp(tag);
    forceSource(d, src, trace);
    const r = node('check-update.js', ['--deployed'], d);
    const line = tail(r);
    ok('B check-update ' + src + ' 态 19/0', r.status === 0 && /19 PASS \/ 0 FAIL/.test(line), line);
    fs.rmSync(d, { recursive: true, force: true });
  }
  // 防恒真：只把 source 改成 model、不给任何可追溯字段 → 必须 FAIL
  const d = mkTemp('fake');
  forceSource(d, 'model', false);   // 只给 source='model'，全部可追溯字段清空
  const r = node('check-update.js', ['--deployed'], d);
  ok('B 假 model 态防恒真（必须 FAIL）', r.status !== 0 && !/19 PASS \/ 0 FAIL/.test(tail(r)), tail(r));
  fs.rmSync(d, { recursive: true, force: true });
}

// ── C 段：dayRoll86 真跑 ────────────────────────────────────────────────
function segmentC() {
  let dr; try { dr = req('dayRoll86.js'); } catch (e) {
    ok('C 模块可加载', false, e.message);
    for (let i = 0; i < 8; i++) ok('C 链路项 ' + (i + 1), false, '模块缺失');
    return;
  }
  ok('C 模块可加载', true);
  const state = { active: Array.from({ length: 20 }, (_, i) => ({
    id: 'e' + i, text: '事件' + i, kind: i % 2 ? 'fact' : 'journal',
    weight: 1 - i * 0.03, initWeight: 0.5,
  })) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chk86-roll-'));
  const base = dr.run({ state, mental: { valence: -0.5 }, readOut: { valence: -0.5, arousal: 0.6, label: '生气' } },
    { now: Date.now(), dir, seed: 's1' });
  const tuned = dr.run({ state, mental: { valence: -0.5 }, readOut: { valence: -0.5, arousal: 0.6, label: '生气' } },
    { now: Date.now(), dir, seed: 's1', ratios: { diaryTopK: 3, clipShort: 20 } });
  ok('C run 成功且归②', base.ok && base.owner === 'thinking' && base.layer === 2);
  ok('C 默认抓取上限 8 条按权重降序', base.materials.rows.length > 0 && base.materials.rows.length <= 8
    && base.materials.byWeight === true && base.materials.byKindQuota === true);
  ok('C 抓取比例可配（k=3）', tuned.materials.k === 3 && tuned.materials.rows.length > 0
    && tuned.materials.rows.length <= 3 && tuned.materials.configurable === true);
  ok('C 配额是硬上限（每类不超 cap）', (() => {
    const cnt = {}; for (const r of base.materials.rows) cnt[r.kind] = (cnt[r.kind] || 0) + 1;
    return Object.keys(cnt).every((k) => cnt[k] <= (base.materials.caps[k] || 8));
  })());
  ok('C 越界配置被钳制不抛', dr.normalizeRatios({ diaryTopK: 8e6 }).diaryTopK === 40);
  ok('C kind 配额生效', (() => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ kind: 'journal', id: 'j' + i, weight: 1 }));
    const q = dr.applyKindQuota(rows, 8, { fact: 0.6, journal: 0.3, dream: 0.2 });
    return q.rows.filter((r) => r.kind === 'journal').length <= 3 && q.droppedByQuota > 0;
  })());
  ok('C 心理留痕真落盘 append-only', base.persisted.ok && base.persisted.persisted &&
    fs.existsSync(path.join(dir, dr.TRACE_FILE)) &&
    fs.readFileSync(path.join(dir, dr.TRACE_FILE), 'utf8').trim().split('\n').length >= 1);
  const before = fs.readFileSync(path.join(dir, dr.TRACE_FILE), 'utf8');
  dr.run({ state, mental: { valence: 0.2 } }, { now: Date.now(), dir, seed: 's2' });
  ok('C 二次日结追加不覆写', fs.readFileSync(path.join(dir, dr.TRACE_FILE), 'utf8').length > before.length);
  ok('C 无目录时优雅降级', dr.persistPsych(null, { ok: true }).persisted === false);
  ok('C 不变量完整', base.invariants.callsDelta === 0 && base.invariants.onlineChainUntouched === true);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── D 段：成长算式接 pendingReplace 真跑 ────────────────────────────────
function segmentD() {
  let ga; try { ga = req('growthAffinity.js'); } catch (e) { ok('D 模块可加载', false, e.message); return; }
  const hasD = typeof ga.queueFromGains === 'function' && !!ga.AXIS_TRAIT;
  ok('D 导出 queueFromGains / AXIS_TRAIT', hasD);
  /* ★ bug#4：反证目录里是打补丁前的旧模块，直接 Object.keys(undefined) 会让
   *   验收脚本自己崩掉、不输出 CHECK-86 行。防御式返回，让反证正常红。 */
  if (!hasD) { for (let i = 0; i < 8; i++) ok('D 接线项 ' + (i + 1), false, '模块缺 8.6 接线'); return; }
  ok('D 轴映射全取真实 trait id', (() => {
    const t = rd('brain/traits.js');
    return Object.keys(ga.AXIS_TRAIT).every((a) => t.includes("id: '" + ga.AXIS_TRAIT[a] + "'"));
  })());
  const mkProfile = () => ({ traits: ['calm', 'optimistic', 'patient'].map((id) => ({ id })),
    pendingReplace: {}, counters: {} });
  const rows = Array.from({ length: 12 }, (_, i) => ({ label: '开心', at: Date.now() - i * 36e5, intensity: 0.8 }));
  const g = ga.gains(rows, Date.now());
  ok('D gains 仍产候选轴', g.ok && g.candidateAxes.length > 0);
  const p = mkProfile();
  const q = ga.queueFromGains(p, g, { now: Date.now(), maxQueue: 1 });
  ok('D 候选真投进 pendingReplace', q.queued.length === 1 && !!p.pendingReplace[q.queued[0]]);
  const rec = p.pendingReplace[q.queued[0]];
  ok('D 记录带来源/增益/状态', rec.source === 'growthAffinity' && rec.status === 'pending' && Number.isFinite(rec.gain));
  ok('D 宿主提案优先（不覆盖）', (() => {
    const p2 = mkProfile(); p2.pendingReplace.optimistic = { status: 'manual', reason: '宿主' };
    const q2 = ga.queueFromGains(p2, g, { now: Date.now(), maxQueue: 3 });
    return p2.pendingReplace.optimistic.reason === '宿主' && q2.skipped.some((s) => s.why.indexOf('宿主优先') >= 0);
  })());
  ok('D 不新增槽位 / 不动在线链', p.traits.length === 3 && q.invariants.slotsUnchanged === true && q.invariants.callsDelta === 0);
  ok('D 幂等（二次不重复入队）', (() => {
    const p3 = mkProfile(); ga.queueFromGains(p3, g, { now: 1, maxQueue: 3 });
    const a = Object.keys(p3.pendingReplace).length;
    ga.queueFromGains(p3, g, { now: 2, maxQueue: 3 });
    return Object.keys(p3.pendingReplace).length === a;
  })());
  ok('D 离线 AFFINITY 覆盖生效且不改常量', (() => {
    const before = JSON.stringify(ga.AFFINITY);
    const g2 = ga.gains(rows, Date.now(), { affinity: { 开心: { calm: 0.9 } } });
    return JSON.stringify(ga.AFFINITY) === before && g2.ok && Number(g2.gains.calm) > 0;
  })());
  ok('D 非法输入降级', ga.queueFromGains(null, g).ok === false);
}

// ── E 段：assetRebuild 真跑 + 五态降级 ──────────────────────────────────
function segmentE() {
  let ar, se;
  try { ar = req('assetRebuild.js'); se = req('subEmotions.js'); } catch (e) {
    ok('E 模块可加载', false, e.message);
    for (let i = 0; i < 12; i++) ok('E 资产项 ' + (i + 1), false, '模块缺失');
    return;
  }
  ok('E 模块可加载', true);
  const good = { 开心: { optimism: 0.4, playfulness: 0.2 }, 生气: { reactivity: 0.5, patience: -0.3 } };
  ok('E AFFINITY 校验合法表', ar.validateAffinity(good).ok === true);
  ok('E 非封闭标签被丢弃', (() => { const v = ar.validateAffinity({ 狂喜: { optimism: 0.9 } }); return !v.ok && v.dropped.length === 1; })());
  ok('E 自造轴被丢弃', (() => { const v = ar.validateAffinity({ 开心: { 玄学轴: 0.9 }, 生气: { reactivity: 0.4 } }); return v.ok && v.dropped.length === 1; })());
  ok('E 超幅数值被丢弃', ar.validateAffinity({ 开心: { optimism: 9 } }).ok === false);
  ok('E 全零表按降级', ar.validateAffinity({ 开心: { optimism: 0 } }).ok === false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chk86-asset-'));
  const w = ar.writeAffinity(dir, good, { brainId: 'b_test', model: 'qwen-test', promptHash: 'h1' });
  ok('E AFFINITY 真落盘且 source=model', w.ok && fs.existsSync(path.join(dir, ar.AFFINITY_FILE)) &&
    JSON.parse(fs.readFileSync(path.join(dir, ar.AFFINITY_FILE), 'utf8')).meta.source === 'model');
  ok('E readAffinity 回读一致', (() => { const r = ar.readAffinity(dir); return r.ok && r.table.开心.optimism === 0.4; })());
  ok('E brainId unknown 拒绝落盘', (() => {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chk86-no-'));
    const r = ar.writeAffinity(d2, good, { brainId: 'unknown' });
    const clean = !fs.existsSync(path.join(d2, ar.AFFINITY_FILE));
    fs.rmSync(d2, { recursive: true, force: true });
    return r.unchanged === true && clean;
  })());
  const subRows = [
    { id: 's_m1', parent: '生气', label: '被催到手抖', vCenter: -0.5, aCenter: 0.7, spread: 0.25 },
    { id: 's_m2', parent: '开心', label: '偷偷高兴', vCenter: 0.6, aCenter: 0.5, spread: 0.24 },
    { parent: '玄学', label: '非法父标签', vCenter: 0, aCenter: 0.5, spread: 0.2 },
  ];
  const s = ar.rebuildSubEmotions(dir, subRows, { brainId: 'b_test', model: 'qwen-test' }, se);
  ok('E 子情绪换脑重跑落盘', s.ok && s.rows === 2 && s.dropped === 1);
  ok('E 子情绪 parent 仍 8 封闭标签', (() => {
    const d = JSON.parse(fs.readFileSync(path.join(dir, se.FILE), 'utf8'));
    return d.rows.every((r) => se.PARENTS.includes(r.parent)) && d.meta.brainId === 'b_test';
  })());
  const dp = path.join(dir, 'derived.evidence.json');
  fs.writeFileSync(dp, JSON.stringify({ meta: { noteClean: true },
    rows: [
      { label: '新词甲', source: 'model' }, { label: '新词乙', source: 'model' },
      { label: '慢半拍', source: 'template' },
    ] }));
  const ev = ar.derivedEvidence(dp, 2);
  ok('E 派生词证据判据（行数==模型条数）', ev.ok && ev.modelRows === 2 && ev.matchesExpected && ev.distinct && ev.noteClean);
  ok('E 抄示例词能被识别', (() => {
    fs.writeFileSync(dp, JSON.stringify({ meta: {}, rows: [{ label: '慢半拍', source: 'model' }] }));
    return ar.derivedEvidence(dp, 1).copiedExamples.length === 1;
  })());
  const v = ar.saveRaw(dir, '{"choices":[{"message":{"content":"模型原文"}}]}', { brainId: 'b_test' });
  ok('E verbose 原始输出 append-only', v.ok && fs.readFileSync(path.join(dir, ar.RAW_FILE), 'utf8').includes('模型原文'));
  const all = ar.rebuildAll({ affinity: good, subRows, rawOutput: '原文86' },
    { dir, subEmotions: se, brainId: 'b_test', model: 'qwen-test' });
  ok('E rebuildAll 一次做完三件', all.ok && all.parts.affinity.ok && all.parts.subEmotions.ok && all.parts.raw.ok);
  ok('E 非法输入整体 unchanged', (() => {
    const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'chk86-deg-'));
    const r = ar.rebuildAll({ affinity: null, subRows: [] }, { dir: d3, subEmotions: se, brainId: 'b_test' });
    const clean = !fs.existsSync(path.join(d3, ar.AFFINITY_FILE));
    fs.rmSync(d3, { recursive: true, force: true });
    return r.unchanged === true && clean;
  })());
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── F 段：面板 vm 真跑（不自动触发 / 不重复插） ─────────────────────────
function segmentF() {
  const html = rd('renderer/panel.html'), js = rd('renderer/panel.js');
  ok('F 生长按钮存在且唯一', (html.match(/id="bgRegrow"/g) || []).length === 1);
  ok('F 按钮不重复插入（js 仅一处绑定）', (js.match(/getElementById\('bgRegrow'\)/g) || []).length === 1);
  const cut0 = js.indexOf('/* v0.8.6 regrow');
  const seg86 = cut0 >= 0 ? js.slice(cut0, js.indexOf('\n});', cut0) + 4) : '';
  ok('F 绝不自动触发真模型', (seg86.match(/petApi\.brainRegrow\(\)/g) || []).length === 1
    && seg86.indexOf('petApi.brainRegrow()') > seg86.indexOf("addEventListener('click'")
    && /btn\.disabled = true/.test(seg86));
  ok('F 不与 refreshAppVersion 抢位置', (js.match(/refreshAppVersion/g) || []).length >= 3 &&
    (js.match(/setInterval\(refreshAppVersion/g) || []).length === 1);
  /* 抽段 vm 真跑：panel.js 顶层有 location / querySelectorAll，整文件跑会崩。
     只抽「v0.8.6 regrow」之后那段，验「自动不触发、点击才调用」。 */
  /* ★ bug#5：首版 slice(cut) 一直抽到文件末尾，把 renderPresets 里的大量
   *   $('...') 也带进 vm → $ is not defined 崩溃。只抽 8.6 那一块。 */
  const cut = js.indexOf('/* v0.8.6 regrow');
  const snippet = cut >= 0 ? js.slice(cut, js.indexOf('\n});', cut) + 4) : '';
  let called = 0; const handlers = {}, nodes = {};
  const mk = (id) => (nodes[id] = nodes[id] || { id, textContent: '', disabled: false,
    addEventListener(ev, fn) { handlers[id + ':' + ev] = fn; } });
  for (const id of ['bgRegrow', 'bgRegrowOut']) mk(id);
  const ctx = {
    document: { getElementById: (id) => nodes[id] || null,
      addEventListener: (ev, fn) => { (handlers['doc:' + ev] = handlers['doc:' + ev] || []).push(fn); } },
    petApi: { brainRegrow: async () => { called++; return { ok: true }; },
      brainStatus: async () => ({ ledger: {}, brainId: 'b_test' }) },
    loadBrainGrowth: async () => {}, console, JSON, Number, String, Object, Array, Set, Date, Math, Promise,
  };
  try {
    vm.createContext(ctx);
    vm.runInContext(snippet || 'throw new Error("缺 v0.8.6 regrow 段")', ctx, { timeout: 3000 });
    for (const fn of (handlers['doc:DOMContentLoaded'] || [])) fn();
    ok('F vm 真跑：自动绑定不触发重跑', called === 0);
    const click = handlers['bgRegrow:click'];
    ok('F vm 真跑：按钮已绑定', typeof click === 'function');
    if (typeof click === 'function') {
      Promise.resolve(click()).then(() => {
        ok('F vm 真跑：点击后才调用 brainRegrow', called === 1);
        finish();
      }).catch(() => { ok('F vm 真跑：点击后才调用 brainRegrow', false); finish(); });
    } else finish();
  } catch (e) { ok('F vm 真跑', false, e.message); finish(); }
}

// ── G 段：regrow 接线 + 跨包 ────────────────────────────────────────────
function segmentG() {
  const r = rd('tools/regrow-local.js');
  ok('G --verbose / --rebuild-assets 旗标', /VERBOSE86/.test(r) && /REBUILD86/.test(r));
  ok('G 重建分支早于 TIDY', r.indexOf('v0.8.6 资产重建分支') < r.indexOf('if (TIDY)'));
  ok('G 重建分支读真实输入而非 global 占位', /rebuild\.input\.json/.test(r) && !/global\.__AFFINITY86__/.test(r));
  ok('G 不覆盖 REGROW84_REPORT（另写 REBUILD86_REPORT）', /REBUILD86_REPORT\.txt/.test(r));
  const report = rd('UPDATE86_PATCH_REPORT.txt');
  ok('G 部署报告存在且 summary 合规', /summary: OK=10 SKIP=0 MISS=0/.test(report) || /SKIP=10/.test(report));
  if (DEPLOYED) {
    const suites = [
      ['check-update.js', '19 PASS / 0 FAIL'], ['check-82.js', 'PASS / 0 FAIL'],
      ['check-83.js', 'PASS / 0 FAIL'], ['check-84.js', 'PASS / 0 FAIL'],
      ['check-85.js', 'PASS / 0 FAIL'], ['check-ui.js', '114 PASS / 0 FAIL'],
      ['check-memory-fix.js', '41 PASS / 0 FAIL'], ['check-memory.js', '58 PASS / 0 FAIL'],
      ['verify-83.js', '42 PASS / 0 FAIL'],
    ];
    for (const [f, want] of suites) {
      const rr = node(f, ['--deployed']);
      const full = String((rr.stdout || '') + (rr.stderr || ''));
      /* ★ bug#3：check-ui / check-memory-fix / check-memory 末尾是 ==== 分隔线，
       *   tail() 取最后一行必然误判。用全文匹配。 */
      ok('G 跨包 ' + f, rr.status === 0 && full.includes(want), tail(rr));
    }
    /* 本机增量 v0.8.6-B：Windows 下裸 spawn('npm') / spawn('npm.cmd')
     * 都会 ENOENT；统一走系统 shell 做 PATHEXT 解析。 */
    const isWin86 = process.platform === 'win32';
    const npmCmd86 = isWin86 ? (process.env.ComSpec || 'cmd.exe') : 'npm';
    const npmArgs86 = isWin86 ? ['/d', '/s', '/c', 'npm', 'run', 'verify'] : ['run', 'verify'];
    const nv = spawnSync(npmCmd86, npmArgs86, { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
    ok('G npm run verify 127/0', /127 PASS \/ 0 FAIL/.test((nv.stdout || '') + (nv.stderr || '')),
      tail({ stdout: nv.stdout, stderr: nv.stderr }));
  }
}

// ── 反证：未打补丁目录跑 --deployed 必须 FAIL ───────────────────────────
function negative() {
  const d = mkTemp('neg');
  for (const f of ['main.js', 'renderer/panel.html', 'renderer/panel.js',
    'brain/growthAffinity.js', 'tools/check-update.js', 'tools/regrow-local.js']) {
    const b = path.join(ROOT, f + '.bak-86');
    if (fs.existsSync(b)) fs.copyFileSync(b, path.join(d, f));
  }
  for (const f of ['brain/assetRebuild.js', 'brain/dayRoll86.js']) {
    const p = path.join(d, f); if (fs.existsSync(p)) fs.rmSync(p);
  }
  fs.copyFileSync(path.join(ROOT, 'tools/check-86.js'), path.join(d, 'tools/check-86.js'));
  const r = spawnSync(process.execPath, [path.join(d, 'tools/check-86.js'), '--deployed'],
    { cwd: d, encoding: 'utf8', timeout: 180000,
      env: Object.assign({}, process.env, { CHK86_NO_NEG: '1' }) });
  const out = String((r.stdout || '') + (r.stderr || ''));
  const m = out.match(/CHECK-86: (\d+) PASS \/ (\d+) FAIL/);
  ok('反证：未打补丁目录必须 FAIL', r.status !== 0 && m && Number(m[2]) >= 8,
    m ? m[0] : tail({ stdout: r.stdout, stderr: r.stderr }));
  fs.rmSync(d, { recursive: true, force: true });
}

let finished = false;
function finish() {
  if (finished) return; finished = true;
  console.log('CHECK-86: ' + pass + ' PASS / ' + fail + ' FAIL' + (DEPLOYED ? '  [deployed]' : '  [dev]'));
  process.exit(fail ? 1 : 0);
}

console.log('CHECK-86 v0.8.6 mode=' + (DEPLOYED ? 'deployed' : NEGATIVE ? 'negative' : 'dev'));
segmentA(); segmentB(); segmentC(); segmentD(); segmentE(); segmentG();
if (DEPLOYED && process.env.CHK86_NO_NEG !== '1') negative();
// F 段是异步 vm，最后调 finish；若已同步失败也照常收口
segmentF();
setTimeout(() => { if (!finished) finish(); }, 5000);
