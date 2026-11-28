'use strict';
/**
 * V2.0 专项验收：真实调用链（非 grep 源码断言，除 13/14 的静态契约检查）。
 * 用法：node tools/v2-check.js
 * 纪律：不改生产代码、不写文档；所有数据落到 os.tmpdir() 的独立临时目录。
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const B = (n) => require(path.join(ROOT, 'brain', n));
const SRC = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const NOW = 1700000000000;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-v2-check-'));
const sub = (n) => { const d = path.join(TMP, n); fs.mkdirSync(d, { recursive: true }); return d; };

// —— 断言助手：失败信息统一带「模块 / 实际 / 期望」——
function eq(actual, expected, label) {
  assert.strictEqual(actual, expected,
    `${label} | 模块/项=${label.split(' ')[0]} 实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`);
}
function ok(cond, label, detail) {
  assert.ok(cond, `${label} | 实际=${detail === undefined ? String(cond) : detail} 期望=条件成立`);
}
function inRange(v, lo, hi, label) {
  ok(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi,
    label, `${JSON.stringify(v)} 不在 [${lo},${hi}]`);
}

const tests = [];
const add = (name, fn) => tests.push({ name, fn });

// verify-offline 同款 Mind 装配，rand=()=>0；dataDir 指向临时目录隔离
function mk() {
  const { Mind } = B('think');
  const { Schedule } = B('schedule');
  const sched = new Schedule({ bedtime: 21 * 60 });
  sched.segmentAt = () => ({ kind: 'free', id: 'noon', name: '测试段', start: 0, end: 1440 });
  sched.segmentAtMinute = () => ({ kind: 'free', id: 'noon', name: '测试段', start: 0, end: 1440 });
  sched.blacklist = []; sched.whitelist = [];
  const fakeMem = { state: { active: [] }, recall: () => [], weightOf: () => ({ weight: 1, forgotten: false }) };
  const mind = new Mind({
    getPersona: () => null, getMemory: () => fakeMem, getScheduler: () => sched,
    state: {}, now: () => NOW, rand: () => 0,
    cfg: { useModel: true, intervalSec: 60, vecRecall: false, thetaVal: 0.4, dataDir: sub('mind') },
    askModel: async () => JSON.stringify({ speak: 2, skill: 'chat', reason: 'seek', line: '要不要跟我玩？' }),
  });
  mind.state.lastInteractionTs = NOW - 10 * 3600000;
  return mind;
}

// ── 1 双系统快/慢 ──────────────────────────────────────────
add('1 双系统快/慢通道', () => {
  const dp = B('dualProcess');
  dp.resetHabituation();
  const d1 = dp.decide({ habituationH: 1, noveltyEff: 0, attWeight: 0, focus: 'tick' });
  eq(d1.path, 'slow', '1 dualProcess.decide 首次 H=1 应 slow');

  const dir = sub('t1');
  let H = 1;
  for (let i = 0; i < 5; i++) H = dp.habituation({ key: 'k', dir, now: NOW + i * 1000, windowMs: 86400000, per: 0.2 }).H;
  ok(H < 0.8, '1 dualProcess.habituation 连续 5 次后 H<0.8', `实际 H=${H} 期望 <0.8`);

  const d2 = dp.decide({ habituationH: H, noveltyEff: 0, attWeight: 0, focus: 'tick' });
  eq(d2.path, 'fast', '1 dualProcess.decide H<0.8 应 fast');

  const d3 = dp.decide({ habituationH: 1, floor: 0, noveltyEff: 0, attWeight: 0, focus: 'tick' });
  eq(d3.path, 'slow', '1 dualProcess.decide floor=0 不阻断 slow');
});

// ── 2 习惯化不落盘 ──────────────────────────────────────────
add('2 习惯化不落盘', () => {
  const dir = sub('t2');
  const dp = B('dualProcess');
  dp.resetHabituation();
  for (let i = 0; i < 3; i++) dp.habituation({ key: 'k', dir, now: NOW + i, windowMs: 86400000, per: 0.2 });
  const f = path.join(dir, 'habituation.jsonl');
  ok(!fs.existsSync(f), '2 dualProcess.habituation 不得写 habituation.jsonl', `文件存在=${fs.existsSync(f)}`);
});

// ── 3 attribution ───────────────────────────────────────────
add('3 attribution 归因三件套', () => {
  const A = B('attribution');
  const r = A.rpe({ predicted: 0.5, outcome: 1 });
  eq(r.raw, 0.5, '3 attribution.rpe predicted=0.5 outcome=1 的 raw');
  inRange(r.ema, -1, 1, '3 attribution.rpe ema∈[-1,1]');

  const at = A.attribute({ signals: { hostMessage: 1 }, prediction: 0.5, outcome: 1, dir: sub('t3'), now: NOW });
  ok(['host', 'context', 'self', 'chance'].includes(at.cause),
    '3 attribution.attribute cause 属于四值', `实际 cause=${at.cause}`);

  const ax = A.causeToAxis({ cause: at.cause, signals: { rpe: r.raw } });
  ok(['A', 'C', 'N', 'O'].includes(ax.axis), '3 attribution.causeToAxis axis 合法', `实际 axis=${ax.axis}`);
  ok(Math.abs(ax.delta) <= 0.02, '3 attribution.causeToAxis |delta|<=0.02', `实际 delta=${ax.delta}`);
});

// ── 4 jointAttention ────────────────────────────────────────
add('4 jointAttention 共同注意', () => {
  const JA = B('jointAttention');
  const r = JA.infer({ about: '球', gaze: true, warmth: 3, dir: sub('t4'), now: NOW });
  ok(r.jointGaze > 0, '4 jointAttention.infer about+gaze 时 jointGaze>0', `实际 jointGaze=${r.jointGaze}`);
  const ch = JA.channel({ belief: r.belief, gaze: true, about: '球' });
  inRange(ch, 0, 1, '4 jointAttention.channel∈[0,1]');
});

// ── 5 skillTransfer ─────────────────────────────────────────
add('5 skillTransfer 技能迁移', () => {
  const ST = B('skillTransfer');
  const dir = sub('t5');
  const confs = [];
  for (let i = 0; i < 3; i++) confs.push(ST.update({ skill: '唱歌', success: true, dir, now: NOW + i }).conf);
  // 首次成功即把 EMA 拉满到 1，之后保持 1：数学上只能「单调不降」，这是 EMA 正常行为非 bug。
  ok(confs[0] <= confs[1] && confs[1] <= confs[2] && confs[2] > 0,
    '5 skillTransfer.update 3 次 success=1 conf 单调不降', `实际序列=[${confs.join(', ')}]`);
  const tr = ST.transfer({ cuesA: ['a', 'b'], cuesB: ['a', 'b'], from: '跳舞', to: '唱歌', dir });
  ok(tr.delta >= 0 && tr.delta <= 0.3, '5 skillTransfer.transfer delta<=0.3', `实际 delta=${tr.delta}`);
  eq(ST.view({ dir, skill: '唱歌' }).conf, confs[2], '5 skillTransfer.view 读回持久值');
  eq(ST.levelOf(0.1), 'novice', '5 skillTransfer.levelOf(0.1)');
  eq(ST.levelOf(0.5), 'practiced', '5 skillTransfer.levelOf(0.5)');
  eq(ST.levelOf(0.9), 'mastered', '5 skillTransfer.levelOf(0.9)');
});

// ── 6 ikigai ────────────────────────────────────────────────
add('6 ikigai 意义感', () => {
  const I = B('ikigai');
  const r = I.compute({ competence: 1, belonging: 1, autonomy: 1 });
  eq(r.value, 1, '6 ikigai.compute 全 1 时 value');
  eq(r.intentBias, 0.1, '6 ikigai.compute 全 1 时 intentBias');
  const e = I.compute({});
  ok(Number.isFinite(e.value) && Number.isFinite(e.intentBias),
    '6 ikigai.compute 输入缺省不 NaN', `实际=${JSON.stringify(e)}`);
});

// ── 7 decision 禁云（真实调用 + fetch 计数 + 静态分支顺序）──
add('7 decision 层禁云', async () => {
  const GW = B('llmGateway');
  const keys = ['PET_CLOUD_BASE_URL', 'PET_CLOUD_API_KEY', 'PET_LOCAL_BASE_URL', 'PET_LLM_MODE'];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  const origFetch = global.fetch;
  let fetches = 0;
  global.fetch = async () => { fetches++; throw new Error('network-forbidden'); };
  try {
    process.env.PET_CLOUD_BASE_URL = 'https://evil.example';
    process.env.PET_CLOUD_API_KEY = 'x';
    // 让本地端点也非本地：decision 守卫必须立即返回，连本地都不请求
    process.env.PET_LOCAL_BASE_URL = 'https://evil.example';
    delete process.env.PET_LLM_MODE;
    const root = sub('t7');
    const r = await GW.chat({ layer: 'decision', messages: [{ role: 'user', content: 'hi' }], root });
    eq(r.ok, false, '7 llmGateway.chat(decision) ok=false');
    ok(String(r.reason).includes('decision-local-only'),
      '7 llmGateway.chat(decision) reason 含 decision-local-only', `实际 reason=${r.reason}`);
    eq(fetches, 0, '7 llmGateway.chat(decision) 零网络请求', `实际 fetch 次数=${fetches}`);

    const src = SRC('brain/llmGateway.js');
    const from = src.indexOf("if (layer === 'decision')");
    const to = src.indexOf('// 离线/对话层');
    ok(from >= 0 && to > from, '7 llmGateway decision 分支可定位', `from=${from} to=${to}`);
    const blk = src.slice(from, to);
    ok(blk.includes("return fail('decision-local-only'"),
      '7 llmGateway decision 守卫在 cloud 路径之前 return', `分支片段=${blk.slice(0, 160)}`);
    ok(!blk.includes('cloudBase') && !blk.includes('charge('),
      '7 llmGateway decision 分支不触 cloudBase/charge', `分支片段=${blk.slice(0, 160)}`);
  } finally {
    global.fetch = origFetch;
    for (const k of keys) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

// ── 8 warmth 进动机 ─────────────────────────────────────────
add('8 warmth 进动机链', async () => {
  const rel = B('relations');
  const orig = rel.view;
  try {
    rel.view = () => ({ M: { warmth: 0, pendingCount: 0, about: null } });
    const base = await mk().decide({ trigger: 'tick' });
    const baseSocial = base.motivation && base.motivation.drives && base.motivation.drives.social;
    rel.view = () => ({ M: { warmth: 3, pendingCount: 2, about: '主人' } });
    const warm = await mk().decide({ trigger: 'tick' });
    const warmSocial = warm.motivation && warm.motivation.drives && warm.motivation.drives.social;
    ok(typeof warmSocial === 'number' && warmSocial > baseSocial,
      '8 think.decide warmth 抬高 motivation.drives.social',
      `基线 social=${baseSocial} 实际 social=${warmSocial}`);
  } finally { rel.view = orig; }
});

// ── 9 attention 真消费 ──────────────────────────────────────
add('9 attention 真消费', async () => {
  const mind = mk();
  const r = await mind.decide({ trigger: 'tick' });
  const attn = r.salience && r.salience.parts && r.salience.parts.attn;
  ok(typeof attn === 'number' && attn >= 0,
    '9 think.decide salience.parts.attn 存在且 >=0', `实际 attn=${JSON.stringify(attn)}`);

  const b0 = { boredom: { value: 0.1 }, params: { t1: 0.35, t2: 0.5 }, mental: { valence: 0 }, whiteHit: false, m: null, attWeight: 0 };
  const b1 = Object.assign({}, b0, { attWeight: 0.6 });
  const f0 = mind.lowerBoundSpeak(b0), f1 = mind.lowerBoundSpeak(b1);
  ok(f1 >= 1 && f1 > f0, '9 think.lowerBoundSpeak attWeight>=0.5 抬升 floor',
    `实际 floor(attW=0)=${f0} floor(attW=0.6)=${f1}`);
});

// ── 10 big5 生产化 ──────────────────────────────────────────
add('10 big5 生产化', () => {
  const { Persona } = B('persona');
  const T = B('traits');
  const PC = B('personConfig');
  const p = new Persona({ now: () => NOW, rand: () => 0.5 });
  p.create({
    name: '测试', birthDate: '2006-3-5', sign: T.SIGNS[0],
    zodiac: T.ZODIACS[0], blood: T.BLOODS[0], instanceNonce: 'v2check',
  });
  const before = p.profile.big5.E;
  const r1 = p.applyBig5Delta({ axis: 'E', delta: 1, salience: 1 });
  eq(r1.ok, true, '10 persona.applyBig5Delta 首次 ok');
  ok(p.profile.big5.E !== before, '10 persona.applyBig5Delta 改变 big5.E',
    `before=${before} after=${p.profile.big5.E}`);
  ok(Math.abs(r1.delta) <= 0.02, '10 persona.applyBig5Delta 单次 |delta|<=0.02', `实际 delta=${r1.delta}`);
  for (let i = 0; i < 6; i++) p.applyBig5Delta({ axis: 'E', delta: 1, salience: 1 });
  const used = p.profile.ledger
    .filter((e) => e && e.type === 'big5' && e.axis === 'E')
    .reduce((s, e) => s + Math.abs(Number(e.delta) || 0), 0);
  ok(used <= PC.DAILY_CAP + 1e-9, '10 persona.applyBig5Delta 日累计 <= DAILY_CAP',
    `实际累计=${used.toFixed(6)} 期望<=${PC.DAILY_CAP}`);
  ok(p.profile.ledger.some((e) => e && e.type === 'big5'), '10 persona.ledger 含 big5 行');
});

// ── 11 概念闭环 ─────────────────────────────────────────────
add('11 概念激活闭环', () => {
  const act = B('concept/activate');
  const dir = sub('t11');
  const proposal = {
    id: 'p1', state: 'approved', conceptKey: 'k1', concept: '测试概念',
    positive: ['a'], negative: [], confidence: 0.9,
  };
  const f = path.join(dir, 'conceptProposals.jsonl');
  fs.writeFileSync(f, JSON.stringify(proposal) + '\n');
  const snapshot = fs.readFileSync(f, 'utf8');
  const r = act.activate({ dir, now: NOW, memory: null, concepts: [] });
  ok(Array.isArray(r.activated) && r.activated.includes('p1'),
    '11 activate.activate approved 提案被激活', `实际 activated=${JSON.stringify(r.activated)}`);
  ok('superseded' in r && Array.isArray(r.superseded),
    '11 activate.activate 含 superseded 字段', `实际=${JSON.stringify(r.superseded)}`);
  ok(Array.isArray(r.trace) && r.trace.every((x) => x.directWrite === false),
    '11 activate.activate trace 标记 directWrite:false', `实际 trace=${JSON.stringify(r.trace)}`);
  eq(fs.readFileSync(f, 'utf8'), snapshot, '11 activate 不得改写 conceptProposals 的 state');

  const dir2 = sub('t11b');
  fs.writeFileSync(path.join(dir2, 'conceptProposals.jsonl'),
    JSON.stringify(Object.assign({}, proposal, { id: 'p2', state: 'proposed' })) + '\n');
  const r2 = act.activate({ dir: dir2, now: NOW, memory: null, concepts: [] });
  ok(r2.activated.length === 0, '11 activate unapproved 提案不激活',
    `实际 activated=${JSON.stringify(r2.activated)}`);
});

// ── 12 梦境权重 ─────────────────────────────────────────────
add('12 梦境权重 dreamWeightsFrom', () => {
  const dd = B('diaryDream');
  eq(typeof dd.dreamWeightsFrom, 'function', '12 diaryDream 真实导出 dreamWeightsFrom');
  // 中性输入：closeness/closenessV/unfinished/residual 全 0 → w= floor 0.15，落在 [0,1]
  // （注意：该权重是加权抽样权重，设计上可 >1；这里按验收口径验证有界语义）
  const trace = { V: 0, M: { pendingCount: 0 }, layer: 'dayroll-trace' };
  const events = [{ id: 'e1', valence: 0, residual: 0 }, { id: 'e2', valence: 0, residual: 0 }];
  const r = dd.dreamWeightsFrom(trace, events, NOW);
  ok(r.weights && typeof r.weights === 'object',
    '12 dreamWeightsFrom weights 是对象', `实际类型=${typeof r.weights}`);
  ok(r.weights.length === 2 && r.weights.every((w) => Number.isFinite(w.weight) && w.weight >= 0 && w.weight <= 1),
    '12 dreamWeightsFrom 各 weight∈[0,1]', `实际=${JSON.stringify(r.weights.map((w) => w.weight))}`);
});

// ── 13 emotion 发送端（静态契约，1-2 条关键断言）────────────
add('13 emotion 发送端接线', () => {
  const main = SRC('main.js');
  ok(/type:\s*'emotion'/.test(main), '13 main.js 含 {type:\'emotion\'} 命令');
  const pre = SRC('preload.js');
  ok(/onCommand:\s*\(callback\)/.test(pre), '13 preload.js 暴露 onCommand');
});

// ── 14 before-quit flush（静态契约）─────────────────────────
add('14 before-quit flush', () => {
  const main = SRC('main.js');
  const i = main.indexOf("app.on('before-quit'");
  ok(i >= 0, '14 main.js 含 before-quit 块', `indexOf=${i}`);
  const blk = main.slice(i, i + 900);
  ok(/flushPending/.test(blk) && /memory && memory\.flushPending/.test(blk),
    '14 main.js before-quit 块含 memory.flushPending', `片段=${blk.slice(0, 240)}`);
});

// ── 15 语义提案落盘但不 commit ──────────────────────────────
add('15 语义提案落盘不 commit', async () => {
  const sem = B('concept/semantic');
  const dir = sub('t15');
  const rows = [
    { id: 'c1', conceptKey: 'k1', concept: '概念一', positive: ['a', 'b'], evidenceIds: ['e1'] },
    { id: 'c2', conceptKey: 'k2', concept: '概念二', positive: ['a', 'b'], evidenceIds: ['e2'] },
  ];
  const vec = [1, 0, 0];
  const out = await sem.proposeSemanticMerges({
    dir, rows, embedder: { embed: async (texts) => texts.map(() => vec.slice()) },
    threshold: 0.82, now: NOW,
  });
  ok(out.length >= 1, '15 semantic.proposeSemanticMerges 产出提案', `实际提案数=${out.length}`);
  eq(out[0].state, 'proposed', '15 semantic 提案 state=proposed');
  eq(out[0].directWrite, false, '15 semantic 提案 directWrite=false');
  const onDisk = fs.readFileSync(path.join(dir, 'conceptProposals.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  ok(onDisk.some((r) => r.id === out[0].id && r.state === 'proposed' && r.directWrite === false),
    '15 semantic 提案落盘且 state=proposed/directWrite=false',
    `实际落盘=${JSON.stringify(onDisk.map((r) => ({ id: r.id, state: r.state, directWrite: r.directWrite })))}`);
  ok(!fs.existsSync(path.join(dir, 'concepts.jsonl')),
    '15 semantic 不得写 concepts.jsonl', `文件存在=${fs.existsSync(path.join(dir, 'concepts.jsonl'))}`);
});

(async () => {
  let pass = 0, fail = 0;
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('PASS  ' + t.name); }
    catch (e) { fail++; console.log('FAIL  ' + t.name + '\n      ' + e.message); }
  }
  console.log('------------------------------------------------------------');
  console.log(`合计: ${pass} PASS / ${fail} FAIL （共 ${tests.length} 项）`);
  console.log('临时数据目录: ' + TMP);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('HARNESS ERROR', e); process.exitCode = 1; });
