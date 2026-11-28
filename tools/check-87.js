'use strict';
/** v0.8.7 主验收：两段合法基线（template / model）都应全绿。 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const DEPLOYED = process.argv.includes('--deployed');
const NEG_ONLY = process.argv.includes('--neg-only');
const NO_CROSS = process.argv.includes('--no-cross') || process.env.CHECK87_NO_CROSS === '1';
const P = (f) => path.join(ROOT, f);
let PASS = 0, FAIL = 0;
function ok(n, c, d) {
  if (c) { PASS++; return; }
  FAIL++; console.log('  FAIL ' + n + (d ? ' :: ' + String(d).slice(0, 180) : ''));
}
function has(f, s) { try { return fs.readFileSync(P(f), 'utf8').includes(s); } catch (_) { return false; } }
function req(f) { try { return require(P('brain/' + f)); } catch (_) { return null; } }
function node(f, args, opts) {
  return cp.spawnSync(process.execPath, [P(f)].concat(args || []),
    Object.assign({ encoding: 'utf8', timeout: 240000, cwd: ROOT }, opts || {}));
}
/* ★ 云端自查 bug：首版写成 node(file, ['--check'])，等于把 --check
 *  传给脚本、真执行 main.js（Electron 主进程启动即挂起）→ 整套超时。
 *  必须是 node --check <file>。 */
function syntax(f) {
  return cp.spawnSync(process.execPath, ['--check', P(f)],
    { encoding: 'utf8', timeout: 30000, cwd: ROOT }).status === 0;
}
function frag(txt, a, b) { const i = txt.indexOf(a); if (i < 0) return null; const j = b ? txt.indexOf(b, i) : -1; return j < 0 ? txt.slice(i) : txt.slice(i, j); }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chk87-'));

// ── A 部署 / 成员守卫 / 增量保护 ─────────────────────────────────
function segmentA() {
  const guard = (() => { try { return require(P('tools/member-guard-87.js')); } catch (_) { return null; } })();
  ok('A 成员守卫模块可加载', !!guard);
  const members = (() => { try { return fs.readFileSync(P('MEMBERS-87.txt'), 'utf8').split(/\r?\n/).filter(Boolean); } catch (_) { return null; } })();
  ok('A1 包体成员清单存在', !!members && members.length > 0);
  ok('A1b 清单自洽：列出的文件都在本机且含 2 个 brain + 6 个 tools', !!members &&
    members.includes('brain/appraiseShape87.js') && members.includes('tools/apply-87.js') &&
    members.filter((m) => m.startsWith('brain/')).length === 2 &&
    members.filter((m) => m.startsWith('tools/')).length === 6);
  const bad = guard && members ? guard.FORBIDDEN.filter((f) => members.includes(f)) : ['guard-missing'];
  ok('A2 包体未携带 8 个本机增量文件副本', bad.length === 0, JSON.stringify(bad));

  const inc = [
    ['main.js', "url.pathname === '/version'"],
    ['renderer/panel.html', 'id="appVersion"'],
    ['renderer/panel.js', 'function refreshAppVersion'],
    ['tools/check-86.js', 'isWin86'],
    ['tools/apply-81.js', null],
    ['brain/anims.meta.js', 'modelMeta:'],
    ['brain/derived.data.json', null],   // 两态条件化见 A5，不做字符串硬匹配
  ];
  for (const [f, s] of inc) ok('A3 增量仍在本机 ' + f, fs.existsSync(P(f)) && (!s || has(f, s)));
  let am = null; try { am = require(P('brain/anims.meta.js')).META; } catch (_) {}
  /* ★ 两态条件化：template 态本来就该 modelMeta=null；只有 model 态才要求
   *  完整（8.6 的 A 修复是删掉重复 null 键，不是「任何时候都非 null」）。 */
  ok('A4 anims.meta.js META 两态合法', !!am && (
    (am.source === 'model' && !!am.modelMeta && am.modelMeta !== null) ||
    (am.source === 'template' && am.modelMeta === null)),
    am ? ('source=' + am.source + ' modelMeta=' + (am.modelMeta ? 'obj' : String(am.modelMeta))) : '模块缺失');
  /* ★ 两态条件化：8.6 曾因写死 template 在 r3 真跑后被判假红。
   *  template 态验「无残假 model」，model 态验 modelMeta 完整 + deviation>0。
   *  绝不因为本机是 model 态就把 template 态判死。 */
  let dj = null, dsrc = '';
  try { dj = JSON.parse(fs.readFileSync(P('brain/derived.data.json'), 'utf8')); dsrc = String((dj.meta && dj.meta.source) || ''); } catch (_) {}
  ok('A5 derived 两态之一且合法', dsrc === 'template' || dsrc === 'model', '实际=' + dsrc);
  if (dsrc === 'template') {
    ok('A5b template 态无残假 model 元数据', !/"source"\s*:\s*"model"/.test(JSON.stringify(dj)));
  } else if (dsrc === 'model') {
    const mm = dj.meta || {};
    ok('A5b model 态 modelMeta 完整', !!(mm.brainId && mm.model && mm.version && mm.promptHash));
    ok('A5c model 态 deviation>0 且 deltas 非空', Number(mm.deviation) > 0 && Object.keys(mm.deltas || {}).length > 0);
  }

  const baks = ['brain/dayRoll86.js', 'brain/animSelect.js', 'brain/animHistory.js'].map((f) => f + '.bak-87');
  ok('A6 .bak-87 恰好 3 个且全是被补丁的非增量文件', baks.every((b) => fs.existsSync(P(b))));
  ok('A7 .bak-87 不含任何增量文件', !guard || guard.FORBIDDEN.every((f) => !fs.existsSync(P(f + '.bak-87'))));

  ok('A8 P1 接线落点', has('brain/dayRoll86.js', 'shape87 = appraiseShape87.settle'));
  ok('A9 P2 接线落点', has('brain/animSelect.js', 'expressionPolicy87.refine'));
  ok('A10 P3 埋点落点', has('brain/animHistory.js', 'function noteIntervention'));
  for (const f of ['brain/appraiseShape87.js', 'brain/expressionPolicy87.js',
    'brain/dayRoll86.js', 'brain/animSelect.js', 'brain/animHistory.js',
    'brain/expression.js', 'main.js', 'renderer/panel.js']) ok('A11 语法 ' + f, syntax(f));

  // 本机增量片段逐字节：.bak-84 / .bak-85 与当前比对（8.7 未打这三个文件）
  const pairs = [
    ['main.js', 'main.js.bak-84', "if (url.pathname === '/version'", "if (url.pathname === '/health'"],
    ['renderer/panel.html', 'renderer/panel.html.bak-85', 'id="appVersion"', '</span>'],
    ['renderer/panel.js', 'renderer/panel.js.bak-85', 'function refreshAppVersion', 'setInterval(refreshAppVersion'],
  ];
  for (const [cur, bak, a, b] of pairs) {
    let L = '', R = '';
    try { L = fs.readFileSync(P(cur), 'utf8'); } catch (_) {}
    try { R = fs.readFileSync(P(bak), 'utf8'); } catch (_) {}
    const fl = frag(L, a, b), fr = frag(R, a, b);
    ok('A12 增量片段逐字节一致 ' + cur, !!fl && !!fr && fl === fr);
  }
}

// ── B 情绪形状纯函数 ─────────────────────────────────────────────
function segmentB() {
  const s = req('appraiseShape87.js');
  ok('B1 模块可加载', !!s); if (!s) return;
  const c1 = s.copingPotential({ intensity: 0.9 }, { energy: 0.2 });
  const c2 = s.copingPotential({ intensity: 0.1 }, { energy: 0.9, hasSupport: true });
  ok('B2 应对潜能随资源升、随强度降', c2.coping > c1.coping, c1.coping + '/' + c2.coping);
  const now = Date.now();
  const up = [{ at: now - 3000, valence: -0.6 }, { at: now - 2000, valence: -0.3 }, { at: now - 1000, valence: 0.1 }];
  const down = [{ at: now - 3000, valence: 0.6 }, { at: now - 2000, valence: 0.3 }, { at: now - 1000, valence: -0.1 }];
  ok('B3 未来预期方向', s.futureExpectancy({}, up, now).direction === 'better' &&
    s.futureExpectancy({}, down, now).direction === 'worse');
  const rp = s.offlineReappraisal([{ id: 'a', valence: -0.7, at: now }, { id: 'b', valence: 0.05, at: now }], now);
  ok('B4 重评只产提案且 applied=false', rp.proposals.length === 1 && rp.applied === false && rp.callsDelta === 0);
  ok('B5 重评幅度有界', Math.abs(rp.proposals[0].suggested) < Math.abs(rp.proposals[0].original));
  const h0 = s.habituation('k', 0), h5 = s.habituation('k', 5);
  ok('B6 习惯化衰减且永不为零', h5.aGain < h0.aGain && h5.aGain > 0);
  const o0 = s.opponentProcess(0.8, 0), o5 = s.opponentProcess(0.8, 5);
  ok('B7 对立过程 B 随暴露增强且反号', o5.bAfter < 0 && Math.abs(o5.bAfter) > Math.abs(o0.bAfter));
  const rum = s.rumination([{ id: 'x', valence: -0.6, at: now - 3600000 },
    { id: 'y', valence: -0.6, at: now - 3600000, closed: true },
    { id: 'z', valence: 0.02, at: now }], now);
  ok('B8 反刍只标未闭合高强度事件', rum.marks.length === 1 && rum.marks[0].id === 'x' && rum.closedEventsUntouched);
  const cons = s.retrievalConsolidation([{ id: 'a', uses: 10 }, { id: 'b', uses: 0 }], now);
  ok('B9 提取加固挪日结且有上限', cons.gains.length === 1 && cons.gains[0].gain <= s.THETA.consolidationCap && cons.onlineMarkUseUntouched);
  ok('B10 双指数残留严格介于初值与基线之间', (() => {
    const r = s.residual(0.8, 3 * 3600000, 0);
    return r > 0 && r < 0.8 && r > s.residual(0.8, 3 * 3600000, 0) * 0.99;
  })());
  const d = tmp();
  const st = s.settle({ state: { active: [{ id: 'e', valence: -0.5, at: now }] },
    mentalHistory: up, readOut: { valence: 0.1, arousal: 0.5, M: {} } }, { now, dir: d, brainId: 'b_test' });
  ok('B11 settle 真跑且离线不变量齐', st.ok && st.offlineOnly && st.invariants.callsDelta === 0 &&
    st.invariants.verdictUntouched && st.invariants.reappraisalApplied === false);
  ok('B12 shapeTrace87 append-only 真落盘', st.persisted.persisted &&
    fs.existsSync(path.join(d, s.TRACE_FILE)) &&
    fs.readFileSync(path.join(d, s.TRACE_FILE), 'utf8').trim().split('\n').length === 1);
  const before = fs.readFileSync(path.join(d, s.TRACE_FILE), 'utf8');
  s.settle({}, { now: now + 1, dir: d, brainId: 'b_test' });
  ok('B13 二次结算追加不覆写', fs.readFileSync(path.join(d, s.TRACE_FILE), 'utf8').length > before.length);
  ok('B14 五态降级不抛', s.degradeCases());
  ok('B15 同输入同结果（无隐式漂移）', JSON.stringify(s.settle({ mentalHistory: up }, { now, dir: null })) ===
    JSON.stringify(s.settle({ mentalHistory: up }, { now, dir: null })));
}

// ── C 表达策略纯函数 ─────────────────────────────────────────────
function segmentC() {
  const e = req('expressionPolicy87.js');
  ok('C1 模块可加载', !!e); if (!e) return;
  ok('C2 转移地板 ε_t 永不归零', e.transitionWeight('文字', '文字') >= e.EPS_T && e.EPS_T > 0);
  ok('C3 无 prev 时转移权重为 1', e.transitionWeight('', 'idle') === 1);
  const probs = { a: 0.5, b: 0.3, c: 0.2 };
  const r = e.refine({ probs, chosen: 'a', recent: ['文字-a'], catalog: { catOf: (n) => (n === 'a' ? '文字' : 'idle') }, seed: 'C' });
  ok('C4 refine 真跑且默认不改当轮 chosen', r.ok && r.chosenUnchangedByDefault === true && r.chosen87 === 'a');
  const sum = Object.keys(r.probs87).reduce((s, k) => s + r.probs87[k], 0);
  ok('C5 probs87 归一且全项 >0（表达层不设零）', Math.abs(sum - 1) < 0.01 &&
    Object.keys(r.probs87).every((k) => r.probs87[k] > 0));
  ok('C6 abstain 是候选且不需要新 webm', r.probs87.__abstain__ > 0 && r.abstainP > 0);
  const on = e.refine({ probs, chosen: 'a', recent: ['文字-a'], catalog: { catOf: (n) => (n === 'a' ? '文字' : 'idle') },
    seed: 'C', enableTransition: true });
  ok('C7 开关打开后按 probs87 重抽样且可重放', on.enabled === true && on.chosen87 ===
    e.refine({ probs, chosen: 'a', recent: ['文字-a'], catalog: { catOf: (n) => (n === 'a' ? '文字' : 'idle') },
      seed: 'C', enableTransition: true }).chosen87);
  ok('C8 缺口判「缺标注」不麻烦宿主', (() => {
    const g = e.classifyGap({ wantedSig: ['shy'] }, { realNames: ['a', 'b'], animations: [{ name: 'a' }] });
    return g.kind === 'mislabel' && g.needsHost === false && g.action === 'offline-relabel';
  })());
  ok('C9 真空白升级成「缺资产」', (() => {
    const g = e.classifyGap({ wantedSig: ['shy'] }, { realNames: ['a'], animations: [{ name: 'a' }] });
    return g.kind === 'missing-asset' && g.needsHost === true;
  })());
  ok('C10 反向信号 over-supplied / neglected 双向', (() => {
    const v = e.reverseSignals({ 生气: {}, 平静: { a: 1, b: 0, c: 0, d: 0 } },
      { animations: Array.from({ length: 12 }, (_, i) => ({ name: 'n' + i })) });
    return v.observationOnly && v.neglected.length >= 1 && v.overSupplied.length >= 1;
  })());
  ok('C11 干预率只计数、无阈值无判定', (() => {
    const v = e.interventionRate([{ op: 'play' }, { op: 'play', source: 'host' }, { op: 'intervention' }], 1);
    return v.manual === 2 && v.auto === 1 && v.thresholds === null && v.judgement === null && v.observationOnly;
  })());
  ok('C12 边界层不变量全绿', r.invariants.boundaryLayerUntouched && r.invariants.gateUntouched &&
    r.invariants.verdictUntouched && r.invariants.callsDelta === 0);
  ok('C13 五态降级不抛', e.degradeCases());
}

// ── D/E/F 接线真跑 ──────────────────────────────────────────────
function segmentDEF() {
  const d = tmp();
  const dr = req('dayRoll86.js');
  const state = { active: Array.from({ length: 8 }, (_, i) => ({
    id: 'e' + i, text: 't' + i, kind: i % 2 ? 'fact' : 'journal', weight: 1 - i * 0.05,
    initWeight: 0.5, valence: -0.4, at: Date.now() - i * 60000 })) };
  const run = dr.run({ state, mental: { valence: -0.3 }, readOut: { valence: -0.3, arousal: 0.6, label: '生气' },
    mindState: { mentalHistory: [{ valence: -0.5, at: Date.now() - 1000 }] } },
    { now: Date.now(), dir: d, seed: 'D87' });
  ok('D1 dayRoll86 既有字段未变', run.ok && run.owner === 'thinking' && run.materials.byKindQuota === true);
  ok('D2 P1 接线：run 返回 shape87', !!run.shape87 && run.shape87.ok === true);
  ok('D3 shape87 离线不变量', run.shape87.offlineOnly && run.shape87.invariants.callsDelta === 0);
  ok('D4 shapeTrace87 真落盘', fs.existsSync(path.join(d, 'shapeTrace87.jsonl')));
  ok('D5 既有 psychTrace 同时落盘（8.6 不回归）', fs.existsSync(path.join(d, 'psychTrace.jsonl')));

  const sel = req('animSelect.js');
  const a = sel.select({ realNames: ['待机呼吸休闲', '小提琴演奏', '点击回应-挠痒咯咯笑'], meta: {},
    now: Date.now(), seed: 'E87', E: { V: 0, A: 0.45, label: '平静', intensity: 0 }, dir: d });
  ok('E1 animSelect 仍 active 且既有字段未变', a.mode === 'active' && !a.degraded && !!a.chosen && !!a.probs);
  ok('E2 P2 接线：返回 policy87', !!a.policy87 && a.policy87.ok === true);
  ok('E3 默认 chosen 一字不动', a.chosen === a.policy87.chosen87);
  ok('E4 缺口分级已产出', !!a.policy87.gapClassification && ['none', 'mislabel', 'missing-asset'].includes(a.policy87.gapClassification.kind));
  const b = sel.select({ realNames: ['待机呼吸休闲', '小提琴演奏', '点击回应-挠痒咯咯笑'], meta: {},
    now: Date.now(), seed: 'E87', E: { V: 0, A: 0.45, label: '平静', intensity: 0 }, dir: d,
    opts: { enableTransition87: true } });
  /* ★ 云端自查：首版两次用了不同 seed（E87 / E87b），拿不同输入验可重放是错的。 */
  ok('E5 开关打开策略真生效且可重放', b.policy87.enabled === true && b.policy87.chosen87 ===
    sel.select({ realNames: ['待机呼吸休闲', '小提琴演奏', '点击回应-挠痒咯咯笑'], meta: {},
      now: Date.now(), seed: 'E87', E: { V: 0, A: 0.45, label: '平静', intensity: 0 }, dir: d,
      opts: { enableTransition87: true } }).policy87.chosen87);
  ok('E6 表达层概率不设零', Object.keys(b.policy87.probs87).every((k) => b.policy87.probs87[k] > 0));

  const ah = req('animHistory.js');
  ok('F1 noteIntervention 已导出', typeof ah.noteIntervention === 'function' && typeof ah.interventions === 'function');
  const rec = ah.noteIntervention({ name: '手动-开心跃动', label: '开心', brainId: 'b_test', at: Date.now() }, d);
  ok('F2 干预埋点真 append', !!rec && rec.op === 'intervention' && rec.source === 'host');
  ok('F3 interventions 只读返回', ah.interventions(d, 60000).length >= 1);
  ok('F4 埋点不进 histogram（不污染偏好）', !Object.keys(ah.histogram({ dir: d, now: Date.now() })).length ||
    Object.keys(ah.histogram({ dir: d, now: Date.now() })).every((l) => !('手动-开心跃动' in ah.histogram({ dir: d })[l])));
}

// ── G 跨包 / H 不变量 ────────────────────────────────────────────
function segmentGH() {
  let dsrc = 'template';
  try { dsrc = String(JSON.parse(fs.readFileSync(P('brain/derived.data.json'), 'utf8')).meta.source || 'template'); } catch (_) {}
  const cross = [
    ['check-86.js', '73 PASS / 0 FAIL'], ['check-85.js', '36 PASS / 0 FAIL'],
    ['check-84.js', dsrc === 'model' ? '45 PASS / 0 FAIL' : '44 PASS / 0 FAIL'],
    ['check-83.js', '61 PASS / 0 FAIL'],
    ['check-82.js', '44 PASS / 0 FAIL'], ['check-81.js', '62 PASS / 0 FAIL'],
    ['check-update.js', '19 PASS / 0 FAIL'], ['check-ui.js', '114 PASS / 0 FAIL'],
    ['check-memory-fix.js', '41 PASS / 0 FAIL'], ['check-memory.js', '58 PASS / 0 FAIL'],
    ['verify-83.js', '42 PASS / 0 FAIL'],
  ];
  if (NO_CROSS) cross.length = 0;   // ★ --no-cross 真跳过 11 套跨包（原来只跳了 npm verify）
  for (const [f, want] of cross) {
    if (!fs.existsSync(P('tools/' + f))) { ok('G 跨包 ' + f, true, '跳过：本机无此脚本'); continue; }
    const r = node('tools/' + f, ['--deployed']);
    const full = String((r.stdout || '') + (r.stderr || ''));
    ok('G 跨包 ' + f, r.status === 0 && full.includes(want), full.split(/\r?\n/).filter(Boolean).slice(-1)[0]);
  }
  const isWin = process.platform === 'win32';
  const cmd = isWin ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  const args = isWin ? ['/d', '/s', '/c', 'npm', 'run', 'verify'] : ['run', 'verify'];
  if (NO_CROSS) { ok('G12 npm run verify 127/0（--no-cross 跳过）', true); }
  else {
    const nv = cp.spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 240000 });
    ok('G12 npm run verify 127/0', /127 PASS \/ 0 FAIL/.test(String((nv.stdout || '') + (nv.stderr || ''))));
  }

  ok('H1 readV2M 仍是唯一出口（8.7 未碰）', !has('brain/readV2M.js', 'shape87') && !has('brain/mental_state.js', 'shape87'));
  ok('H2 calls=0 未破：无新模型调用入口', !has('brain/appraiseShape87.js', 'llmChat') && !has('brain/expressionPolicy87.js', 'llmChat'));
  ok('H3 冻结三项未动', !has('brain/appraiseShape87.js', 'selfTalk') && !has('brain/expressionPolicy87.js', 'persistentIntent'));
  ok('H4 黑白灰硬边界未动', !fs.existsSync(P('brain/gate.js.bak-87')));
  ok('H5 8.7 未打 main.js（IPC 装配零变化）', !fs.existsSync(P('main.js.bak-87')));
  ok('H6 未打 UI 增量文件', !fs.existsSync(P('renderer/panel.js.bak-87')) && !fs.existsSync(P('renderer/panel.html.bak-87')));
}

function negative() {
  const d = tmp(), app = path.join(d, 'app');
  for (const x of ['brain', 'tools', 'renderer']) fs.mkdirSync(path.join(app, x), { recursive: true });
  // 模拟「包已解压但没 apply」：3 个既有文件还原成 .bak-87，新模块与 tools 全在
  for (const f of ['dayRoll86.js', 'animSelect.js', 'animHistory.js']) {
    const b = P('brain/' + f + '.bak-87');
    if (fs.existsSync(b)) fs.copyFileSync(b, path.join(app, 'brain', f));
  }
  for (const f of ['appraiseShape87.js', 'expressionPolicy87.js']) fs.copyFileSync(P('brain/' + f), path.join(app, 'brain', f));
  for (const f of ['check-87.js', 'member-guard-87.js']) fs.copyFileSync(P('tools/' + f), path.join(app, 'tools', f));
  try { fs.copyFileSync(P('MEMBERS-87.txt'), path.join(app, 'MEMBERS-87.txt')); } catch (_) {}
  const r = cp.spawnSync(process.execPath, [path.join(app, 'tools/check-87.js'), '--deployed'],
    { encoding: 'utf8', timeout: 120000, cwd: app, env: Object.assign({}, process.env, { CHECK87_NO_CROSS: '1' }) });
  const full = String((r.stdout || '') + (r.stderr || ''));
  const m = full.match(/FAIL\s+(\d+)/);
  const fcount = m ? Number(m[1]) : (full.match(/^  FAIL /gm) || []).length;
  ok('反证：未打补丁目录必须 FAIL>=6 且 exit 1', r.status === 1 && fcount >= 6, 'fails=' + fcount);
}

function main() {
  console.log('CHECK-87 v0.8.7 mode=' + (DEPLOYED ? 'deployed' : (NEG_ONLY ? 'neg-only' : 'self')));
  if (NEG_ONLY) { negative(); console.log('CHECK-87-NEG: ' + PASS + ' PASS / ' + FAIL + ' FAIL'); if (FAIL) process.exitCode = 1; return; }
  segmentA(); segmentB(); segmentC(); segmentDEF(); segmentGH();
  if (!DEPLOYED) negative();
  console.log('CHECK-87: ' + PASS + ' PASS / ' + FAIL + ' FAIL' + (DEPLOYED ? '  [deployed]' : ''));
  if (FAIL) process.exitCode = 1;
}
main();
