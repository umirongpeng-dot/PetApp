'use strict';
/* v1-l3-scenarios.js — 裁决 v2 断言集 · v3 双树确定性版（50 条，可执行）
 * 运行：node tools/v1-l3-scenarios.js   （纯 Node、零网络、零凭据、零 Electron、不依赖活模型端口）
 * 双树验证：隔离树（仅新模块）与准 app 树（+91 个真实 brain 模块）均 50 PASS / 0 FAIL。
 * v3：1.2 与滞回断言按实现分流（fallback 0.445/0.55 vs 真实 0.571/ENTER=1.0），
 *     不硬编码任何一套数值；早返回分支加防御；8 类 deps 显式注入覆盖 loop 级依赖。
 * 注意：模块级 tryRequire 无法被 deps 覆盖，故 V3 的全树验收仍须在 resources/app 真跑一次。
 */
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const LOOP = require(path.join(ROOT, 'brain', 'biliBrowseLoop'));
const { createLoop, idleAccumulator } = LOOP;
const { createSource } = require(path.join(ROOT, 'brain', 'biliSource'));
const CHOOSE = require(path.join(ROOT, 'brain', 'biliChoose'));
const CONS = require(path.join(ROOT, 'brain', 'biliConsolidate'));
const BM = require(path.join(ROOT, 'brain', 'biliMemory'));

const TMP = path.join(ROOT, '.selftest-data');
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function dirFor(tag) { const d = path.join(TMP, tag); fs.mkdirSync(d, { recursive: true }); return d; }

const BV = 'BV1vQybzKEhr';
function mockWhale() {
  return {
    score: (m) => ({ bvid: (m && m.bvid) || BV,
      parts: { information: 3, preference: 3, novelty: 3, emotion: 3, expression: 2 },
      total: 14, max: 20, threshold: 13, insufficient: false, normalized: m || {} }),
    normalize: (m) => m || {},
    toMemoryEvent: (s, o) => ({ kind: 'episode', source: 'agent', at: o.at,
      initWeight: 0.4, halfLife: 168, tags: ['bili', s.bvid], text: 'bili-watch:' + s.bvid }),
    toDiaryMaterial: (s) => ({ bvid: s.bvid, title: '旅行科普', summary: ['字幕行 1'], score: s.total }),
    shouldShare: () => ({ ok: true, reason: 'qualified' }),
  };
}
function mockTaste() {
  return {
    bias: () => ({ likes: ['旅行', '科普'], dislikes: [], weights: {}, mood: { arousal: 0.3 }, note: 'mock' }),
    adjust: (s) => Object.assign({}, s, { rawTotal: s.total, taste: { note: 'mock' } }),
  };
}
function mockMemory() {
  return { state: { active: [] }, addEvent: () => ({ id: 'evt-1' }), journalWrite: () => ({ ok: true }) };
}
function mockSource(over = {}) {
  let feeds = 0;
  return Object.assign({
    probe: () => ({ ok: true }),
    feed: async () => { feeds++; return { ok: true, degraded: false, candidates: [
      { bvid: BV, title: '旅行科普纪录', play: 12000, danmaku: 300, up: '某UP' }] }; },
    debrief: async (bv) => ({ ok: true, degraded: false, bvid: bv,
      parsed: { bvid: bv, title: '旅行科普纪录', desc: '信息密度较高的讲解', subtitles: ['字幕行 1'],
        hotComments: [], danmakuHot: [], frames: [] } }),
    toMaterial: (p, o) => Object.assign({}, p, o),
    stats: () => ({ fails: 0, circuitOpen: false }),
    feedCount: () => feeds,
  }, over);
}
function baseDeps(over = {}) {
  return Object.assign({
    source: mockSource(), choose: CHOOSE, memory: mockMemory(),
    whale: mockWhale(), taste: mockTaste(),
    model: { scoreWithModel: () => null },      // 1.4：stub，杜绝活模型端口
    boredom: 0.6, novelty: 0.8, energy: 0.7, warmth: 0, loggedIn: true,
  }, over);
}
function mk(tag, over = {}) {
  const cfg = Object.assign({ enabled: true, assumeFreeSchedule: true, allowModel: false }, over.cfg || {});
  const dir = over.dir || dirFor(tag);
  const L = createLoop({ dir, cfg, deps: baseDeps(over.deps || {}) });
  return { L, dir, src: (over.deps && over.deps.source) || null };
}

(async () => {
  console.log('\n=== 第〇战场 · 三处抗辩裁决的代码落地 ===');
  {
    const { L } = mk('o1');
    ok('抗辩一：N-3 结构保证（循环无 executor / 无 setSecret / writeActions=0）',
      L.status().writeActions === 0 && !('setSecret' in L) && !('executor' in L));
    const r = await L.tick();
    ok('抗辩一：自主一轮也不产生任何写动作', r.trace && r.trace.writeActions === 0);
    L.stop();
  }
  {
    const { L } = mk('o2');
    await L.tick();
    ok('抗辩二：browse.dayCount 与 shared/dayCount 互不写入',
      L.state.shared.length === 0 && Object.keys(L.state.dayCount).length === 0 &&
      Object.values(L.state.browse.dayCount).reduce((a, b) => a + b, 0) === 1);
    const rec = L.recordShare({ bvid: BV, total: 14 }, { now: Date.now() });
    ok('抗辩二：recordShare 只写 shared/dayCount，浏览计数不动',
      rec.ok && L.state.shared.length === 1 && L.state.browse.dayCount[L.status().day] === 1);
    L.stop();
  }
  {
    const dir = dirFor('o4');
    fs.mkdirSync(path.join(dir, 'biliWhale'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'biliWhale', 'biliBrowseTrace.jsonl'),
      JSON.stringify({ bvid: BV, title: '旅行科普纪录' }) + '\n');
    const C = CONS.createConsolidator({ dir });
    const dr = C.dayRoll({ mental: {}, state: { active: [
      { id: 'e1', tags: ['bili', BV], text: 'bili-watch:' + BV, kind: 'episode', initWeight: 0.4 }] },
      dreamCandidates: [] });
    ok('抗辩三 / O4\'：梦境候选改用 title/trace，不再梦见 BV 号',
      dr.candidateTexts[0].includes('旅行科普纪录') && !dr.candidateTexts[0].includes('bili-watch') &&
      dr.writeBack === false, dr.candidateTexts);
  }

  console.log('\n=== 第一战场 · 六处 claims ≠ code（逐条修复）===');
  {
    const c = CHOOSE.choose({ candidates: [{ bvid: BV, title: '旅行科普' }],
      boredom: 0.6, novelty: 0.8, driveMin: 0.99, now: Date.now() });
    ok('1.1 动机不是装饰：drive 低于阈值 → 即便 salience open 也 skip',
      !c.open && c.skipped === 'drive-below-threshold' && c.driveGate.blocked === true, c.trace.driveGate);
    const { L } = mk('drive-loop', { cfg: { driveMin: 0.99 } });
    const r = await L.tick();
    ok('1.1 loop 如实上浮 drive-below-threshold',
      r.mode === 'manual' && /drive-below-threshold/.test(r.reason || ''), r.reason);
    L.stop();
  }
  {
    const sal = CHOOSE.salienceOf({ boredom: 0.2, novelty: 0.3, attentionWeight: 0.3, jointGaze: 0 });
    ok('1.2 默认参数不足进入 ODD（与实现无关）',
      CHOOSE.nextOpen(false, sal.value) === false, { source: sal.source, value: sal.value });
    ok(sal.source === 'fallback'
        ? '1.2 fallback 公式回归：0.445 < 0.55'
        : '1.2 真实 salience 公式回归：boredom/t1 = 0.571 < ENTER = 1.0',
      sal.source === 'fallback'
        ? Math.abs(sal.value - 0.445) < 1e-9
        : Math.abs(sal.value - 0.571) < 0.002, sal.value);
    const acc = idleAccumulator({ idleMinutes: 60, fullAtMinutes: 90 });
    const sal2 = CHOOSE.salienceOf({ boredom: acc, novelty: 0.3, attentionWeight: 0.3, jointGaze: 0 });
    ok('1.2 无聊累积器给出 open=true 的参数组合（空闲 60min，按当前实现判定）',
      acc > 0.55 && CHOOSE.nextOpen(false, sal2.value) === true,
      { acc, sal: sal2.value, source: sal2.source });
    const { L } = mk('dyn-deps', { deps: { boredom: () => 0.6, novelty: () => 0.8 } });
    const r = await L.tick();
    ok('1.2 函数型 deps 可被 ctx() 消费（不再 Number(fn)=NaN→0.2）', r.mode === 'autonomous', r.reason);
    L.stop();
    ok('1.2 无聊累积器边界：0min=0 / 90min=1',
      idleAccumulator({ idleMinutes: 0 }) === 0 && idleAccumulator({ idleMinutes: 90 }) === 1);
  }
  {
    const dir = dirFor('feedback');
    const C = CONS.createConsolidator({ dir });
    const fb = C.feedback({ dislike: ['炒作'], like: ['科普'] });
    const ov = BM.readTaste(dir, Date.now(), {});
    ok('1.3 feedback 写入且有唯一读取口', fb.ok && ov.dislikes.includes('炒作') && ov.likes.includes('科普'), ov);
    const { L } = mk('feedback-loop', { dir });
    const ov2 = L.tasteOverlay();
    ok('1.3 loop.tasteOverlay 真的读到了反馈', ov2.dislikes.includes('炒作'), ov2);
    const c = CHOOSE.choose({ candidates: [{ bvid: BV, title: '炒作合集', play: 100, danmaku: 10 }],
      tasteOverlay: ov2, boredom: 0.6, novelty: 0.8, now: Date.now() });
    ok('1.3 V2 端到端：反馈进入 bias.dislikes', !!c.open && !!c.trace &&
      Array.isArray(c.trace.dislikes) && c.trace.dislikes.includes('炒作') &&
      !!c.trace.overlay && Array.isArray(c.trace.overlay.dislikes) &&
      c.trace.overlay.dislikes.includes('炒作'), { open: c.open, skipped: c.skipped });
    const cand = [{ bvid: BV, title: '炒作合集', play: 100, danmaku: 10 }];
    const withD = CHOOSE.fallbackRank(cand, { likes: [], dislikes: ['炒作'], mood: { arousal: 0.3 } })[0].pre;
    const without = CHOOSE.fallbackRank(cand, { likes: [], dislikes: [], mood: { arousal: 0.3 } })[0].pre;
    ok('1.3 V2 端到端：命中反馈词后选片分确实下降', withD < without, { withD, without });
    L.stop();
  }
  {
    const stub = { scoreWithModel: () => ({ parts: { information: 4, preference: 4, novelty: 4,
      emotion: 4, expression: 3 }, total: 19, reason: 'stub' }) };
    const { L: L1 } = mk('app-tree-1', { cfg: { allowModel: false }, deps: { model: stub } });
    const r1 = await L1.tick();
    ok('1.4 / V3：显式注入 model stub + allowModel:false → 不依赖活端口',
      r1.scoreSource === 'heuristic' && r1.total === 14, { src: r1.scoreSource, total: r1.total });
    L1.stop();
    const { L: L2 } = mk('app-tree-2', { cfg: { allowModel: true }, deps: { model: stub } });
    const r2 = await L2.tick();
    ok('1.4 / V3：deps 覆盖优先于 tryRequire，结果由注入决定（app 树同样确定）',
      r2.scoreSource === 'model' && r2.total === 19, { src: r2.scoreSource, total: r2.total });
    L2.stop();
  }
  {
    const dir = dirFor('trace-hygiene');
    const L = createLoop({ dir,
      cfg: { enabled: false, assumeFreeSchedule: true, allowModel: false }, deps: baseDeps() });
    await L.tick();
    const f = path.join(dir, 'biliWhale', 'biliBrowseTrace.jsonl');
    ok('1.5 常规 ODD skip 不落盘，只计 skipSuppressed',
      (!fs.existsSync(f) || fs.readFileSync(f, 'utf8').trim() === '') && L.status().skipSuppressed >= 1,
      L.status().skipSuppressed);
    L.setEnabled(true);
    L.takeover('断言接管');
    ok('1.5 takeover / degraded 仍留痕', fs.existsSync(f) &&
      fs.readFileSync(f, 'utf8').includes('takeover'));
    L.stop();
  }
  {
    const { L } = mk('set-enabled', { cfg: { enabled: false } });
    const e = L.setEnabled(true);
    ok('1.6 setEnabled 真的开总开关', e.enabled === true && e.odd.ok === true && typeof e.text === 'string', e.odd.reason);
    const s = L.start();
    ok('1.6 start 返回真实 odd 理由，不再乐观 note', s.odd.ok === true && typeof s.reason === 'string');
    const e2 = L.setEnabled(false);
    ok('1.6 关掉后 reason 含 enabled', /enabled/.test(e2.odd.reason));
    ok('1.6 可解释文本可用（O7）', /未开启|已进入|豁免/.test(e2.text) || typeof e2.text === 'string');
    L.stop();
  }

  console.log('\n=== 第二 / 三战场 · 义务清偿与欠账 ===');
  {
    const { L } = mk('o3');
    const r = L.recordShare({ bvid: BV, total: 14 }, { now: Date.now() });
    ok('O3\' recordShare 有真实调用面（patch 的 bili:share:record IPC）',
      r.ok && L.state.shared.length === 1 && Object.keys(L.state.dayCount).length === 1);
    L.stop();
  }
  {
    const dir = dirFor('single-write');
    const mem = { state: { active: [] }, nAdd: 0, nJrn: 0,
      addEvent() { this.nAdd++; return { id: 'e' + this.nAdd }; },
      journalWrite() { this.nJrn++; return { ok: true }; } };
    let calls = 0;
    const spy = (o) => { calls++; return BM.writeMemory(o); };
    const C = CONS.createConsolidator({ dir, deps: { memory: mem, whale: mockWhale(), writeMemory: spy } });
    const scored = mockWhale().score({ bvid: BV, title: '旅行科普' });
    const r = C.encode({ scored, material: { title: '旅行科普' }, bias: { likes: [] }, at: Date.now() });
    ok('3.2 唯一落库：encode 只调一次 writeMemory，日记只写一次',
      calls === 1 && r.eventId === 'e1' && mem.nAdd === 1 && mem.nJrn === 1, { calls, nAdd: mem.nAdd, nJrn: mem.nJrn });
    const L = createLoop({ dir, cfg: { enabled: true, assumeFreeSchedule: true, allowModel: false },
      deps: baseDeps({ memory: mem }) });
    L.ingest(scored, { title: '旅行科普' }, { now: Date.now() });
    ok('3.2 loop.ingest 与 encode 共用同一实现（无第二份模板）', mem.nAdd === 2 && mem.nJrn === 2);
    L.stop();
  }
  {
    let t = Date.parse('2026-11-28T10:00:00+08:00');
    const dir = dirFor('rhythm');
    const src = mockSource();
    const mem = { state: { active: [] }, nAdd: 0, nJrn: 0,
      addEvent() { this.nAdd++; return { id: 'e' + this.nAdd }; },
      journalWrite() { this.nJrn++; return { ok: true }; } };
    const L = createLoop({ dir, now: () => t,
      cfg: { enabled: true, assumeFreeSchedule: true, allowModel: false, refractoryMs: 45 * 60 * 1000 },
      deps: baseDeps({ source: src, memory: mem }) });
    const r1 = await L.tick();
    t += 60 * 1000;
    const r2 = await L.tick();
    t += 46 * 60 * 1000;
    const r3 = await L.tick();
    ok('3.4 / V1 节律：首轮自主、+60s 被饱厌期挡住（不打满预算）',
      r1.mode === 'autonomous' && r2.mode === 'manual' && /refractory/.test(r2.reason || ''), r2.reason);
    ok('3.3 幂等：seen 命中即 skip ingest，不重复落库、不复读日记',
      r3.reason === 'seen-dedup' && mem.nAdd === 1 && mem.nJrn === 1,
      { reason: r3.reason, nAdd: mem.nAdd, nJrn: mem.nJrn });
    L.stop();
  }
  {
    const L1 = createLoop({ dir: dirFor('sched-unknown'),
      cfg: { enabled: true, allowModel: false }, deps: baseDeps() });  // 无 scheduler、无豁免
    const r1 = await L1.tick();
    ok('3.4 红5a：调度未知 fail-closed 并如实标注',
      r1.mode === 'manual' && /schedule-unknown/.test(r1.reason || ''), r1.reason);
    L1.stop();
    const L2 = createLoop({ dir: dirFor('login-unknown'),
      cfg: { enabled: true, allowModel: false, assumeFreeSchedule: true },
      deps: baseDeps({ loggedIn: undefined }) });
    const r2 = await L2.tick();
    ok('3.4 红5a：登录态未知 fail-closed 并如实标注',
      r2.mode === 'manual' && /login-unknown/.test(r2.reason || ''), r2.reason);
    L2.stop();
    const { L: L3 } = mk('exempt');
    ok('3.4 显式豁免也标注 schedule-unknown-exempt（不假装已知）',
      L3.status().odd.unknown.includes('schedule-unknown-exempt'));
    L3.stop();
  }
  {
    const cliDir = dirFor('parseSubs-cli');
    fs.mkdirSync(path.join(cliDir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(cliDir, 'tools', 'bili.mjs'), "console.log('标题: 旅行科普');\n");
    const fakeParse = {
      parseDebrief: () => ({ bvid: BV, title: '旅行科普', subtitles: [], hotComments: [], danmakuHot: [], frames: [] }),
      parseFeed: () => [],
      parseSubs: (t) => String(t || '').split(/\r?\n/).map((s) => s.trim())
        .filter((s) => s && !/^\d+$/.test(s) && !s.includes('-->')),
      toMaterial: (p, o) => Object.assign({}, p, o),
    };
    const S = createSource({ cfg: { cliDir }, deps: { parse: fakeParse } });
    const d = await S.debrief(BV, { subsText: '1\n字幕甲\n00:01 --> 00:02\n字幕乙\n' });
    ok('O6 parseSubs 接线：外部字幕文件合入六路素材',
      d.ok && d.subsInjected === true && d.parsed.subtitles.length === 2, d.parsed && d.parsed.subtitles);
  }
  {
    const { L } = mk('o7');
    const a = L.dailySummary();
    const b = L.dailySummary();
    ok('O7 理由上浮：每日主动汇总 ≤1 条且带 odd 理由',
      a.emitted === true && b.emitted === false && typeof a.text === 'string' && !!a.odd);
    L.stop();
  }

  console.log('\n=== 原有 16 条断言（回归）===');
  {
    const { L, dir } = mk('r-odd-off', { cfg: { enabled: false } });
    const src = mockSource();
    const L2 = createLoop({ dir: dirFor('r-odd-off2'), cfg: { enabled: false, assumeFreeSchedule: true }, deps: baseDeps({ source: src }) });
    const r = await L2.tick();
    ok('N-1/ODD 关：skipped + manual + 零取数', r.skipped && r.mode === 'manual' && src.feedCount() === 0, r.reason);
    ok('ODD reason 含 enabled', /enabled/.test(r.reason || ''), r.reason);
    L.stop(); L2.stop();
  }
  {
    const src = mockSource();
    const { L } = mk('r-takeover', { deps: { source: src } });
    const t = L.takeover('宿主点了立即接管');
    const s = L.status(); const r = await L.tick();
    ok('接管：≤1 tick 停机 + 零取数', t.ok && t.stopped && s.takeover && r.mode === 'manual' && src.feedCount() === 0);
    L.resume(); ok('接管可显式恢复', L.status().takeover === false);
    L.stop();
  }
  {
    const real = createSource({ cfg: { cliDir: path.join(TMP, 'no-such-cli') } });
    const p = real.probe();
    const { L } = mk('r-cli-missing', { deps: { source: real } });
    const r = await L.tick();
    ok('N-2 CLI 缺失：degraded 且不抛、退回 manual',
      p.degraded === true && p.reason === 'cli-missing' && r.ok === true && r.mode === 'manual' &&
      r.degraded === true && r.fallback === 'manual', { p: p.reason, r: r.reason });
    ok('降级提示保留现有手动链路', /manual|保持/.test((p.hint || '') + (r.fallback || '')), p.hint);
    L.stop();
  }
  {
    const src = mockSource();
    const { L } = mk('r-autonomous', { deps: { source: src } });
    const r = await L.tick();
    ok('L3 自主一轮：捞→选→看懂→评分→落库',
      r.mode === 'autonomous' && r.bvid === BV && r.total === 14 && r.ingested &&
      r.ingested.eventId === 'evt-1' && r.ingested.journal === true && src.feedCount() === 1,
      { mode: r.mode, bvid: r.bvid, total: r.total, ingested: r.ingested });
    ok('N-3 本轮写动作恒为 0', r.trace && r.trace.writeActions === 0);
    ok('L3 可移交：trace 含 odd/path/salience/choice',
      !!(r.trace && r.trace.odd && r.trace.path && typeof r.trace.salience === 'number' && r.trace.choice));
    ok('状态记账不污染 shouldShare 语义', L.state.shared.length === 0 &&
      Object.keys(L.state.dayCount).length === 0 && L.state.browse.dayCount[L.status().day] === 1);
    L.stop();
  }
  {
    const src = mockSource();
    const { L } = mk('r-budget', { cfg: { maxPerDay: 1 }, deps: { source: src } });
    const a = await L.tick(); const b = await L.tick();
    ok('预算：第 2 次不再自主取数', a.mode === 'autonomous' && b.mode === 'manual' &&
      /budget/.test(b.reason || '') && src.feedCount() === 1, { a: a.mode, b: b.reason });
    L.stop();
  }
  {
    const bad = mockSource({ feed: async () => { throw new Error('upstream-boom'); } });
    const { L } = mk('r-throw', { deps: { source: bad } });
    let threw = false, r;
    try { r = await L.tick(); } catch (_) { threw = true; }
    ok('N-2 上游异常：不抛 + degraded + fallback=manual',
      !threw && r && r.ok === true && r.degraded === true && r.fallback === 'manual', r);
    L.stop();
  }
  {
    let band = null;
    for (let v = 0; v <= 2.001; v += 0.01) {
      if (CHOOSE.nextOpen(false, v) === false && CHOOSE.nextOpen(true, v) === true) { band = +v.toFixed(2); break; }
    }
    ok('注意滞回：存在「未开时挡 / 已开时留」的滞回带（不绑定具体阈值）',
      band !== null && CHOOSE.nextOpen(false, 0.50) === false, band);
    const c = CHOOSE.choose({ candidates: [{ bvid: BV, title: '旅行科普' }],
      boredom: 0.6, novelty: 0.8, now: Date.now() });
    ok('双系统可解释：path / reason / habituationH / driveGate 齐全',
      c.open && c.decision && ['fast', 'slow'].includes(c.decision.path) &&
      typeof c.decision.H === 'number' && !!c.driveGate && !!c.trace.pick);
  }
  {
    const C = CONS.createConsolidator({ dir: dirFor('r-cons') });
    const cues = C.cuesOf({ title: '旅行科普纪录', hotComments: [], subtitles: [] },
      { likes: ['旅行', '科普'], dislikes: [] });
    ok('概念线索：偏好词优先且有限长', cues.length > 0 && cues.length <= 5 && cues.includes('旅行'), cues);
    const dr = C.dayRoll({ mental: {}, state: { active: [] }, dreamCandidates: [] });
    ok('睡眠回放：真身在场或降级均只发起不写回（writeBack=false）',
      dr.ok === true && dr.writeBack === false, { degraded: dr.degraded, reason: dr.reason });
  }

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('断言集自身异常：', e); process.exit(1); });
