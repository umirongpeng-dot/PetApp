'use strict';
/*
 * 阶段 1 验收（契约 v0.3.1 第 10 章 E-01~E-28）
 * 全部为契约层文字可机械判定的项；真机必跑项按环境申报表标 SKIP，
 * SKIP 不计入 PASS。退出码：有 FAIL 则 1。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const loader = require('./loader');
const index = require('./index');
const normalize = require('./normalize');
const session = require('./session');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'expert-v-'));
const results = [];
let seq = 0;

function T(id, fn) {
  try {
    const r = fn();
    if (r && r.skip) { results.push({ id: 'E-' + id, status: 'SKIP', note: r.note }); return; }
    if (r && r.note) { results.push({ id: 'E-' + id, status: 'PASS', note: r.note }); return; }
    results.push({ id: 'E-' + id, status: 'PASS', note: '' });
  } catch (e) {
    results.push({ id: 'E-' + id, status: 'FAIL', note: e.message });
  }
}
function ok(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

/* 兼容 Electron 内置 Node（可能是 12/14）：fs.rmSync 需 14.14+，给老版本递归删除 */
function rmrf(d) {
  try { fs.rmSync(d, { recursive: true, force: true }); return; } catch (e) { /* 老版本走下面 */ }
  try {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      let isDir = false;
      try { isDir = fs.statSync(p).isDirectory(); } catch (e) { continue; }
      if (isDir) rmrf(p); else { try { fs.unlinkSync(p); } catch (e) {} }
    }
    fs.rmdirSync(d);
  } catch (e) { /* 临时目录清不掉不影响验收结论 */ }
}

function ruleSrc(o) {
  const p = [
    '  ID: ' + JSON.stringify(o.ID),
    '  PRIORITY: ' + (o.PRIORITY || 30),
    '  TOPIC: ' + JSON.stringify(o.TOPIC || ''),
    "  MODE: 'strict'",
    '  WHEN: { any: ' + JSON.stringify(o.any || []) + ', all: [], not: ' + JSON.stringify(o.not || []) + ' }',
    '  ANSWER: ' + JSON.stringify(o.answer == null ? '答案。' : o.answer),
    '  FOLLOWUPS: ' + JSON.stringify(o.followups || {}),
    '  VARIANTS: ' + JSON.stringify(o.variants || {}),
    '  CANCEL: ' + JSON.stringify(o.cancel || []),
  ];
  if (o.respond) p.push('  respond(ctx) { ' + o.respond + ' }');
  if (o.after) p.push('  after(ctx, text, source) { ' + o.after + ' }');
  if (o.arbiter) p.push('  arbiter(ctx, candidates) { ' + o.arbiter + ' }');
  return 'module.exports = {\n' + p.join(',\n') + '\n};\n';
}

/* 每个 root 是独立的 packs 根；包目录名 === pack.json 的 id（§5.1 硬校验） */
function mkRoot() {
  const root = path.join(TMP, 'r' + (++seq), 'packs');
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function mkPack(root, id, rules, opts) {
  opts = opts || {};
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'rules'), { recursive: true });
  const meta = {
    id, name: id, domain: 'test', version: '1.0.0', framework: '^1.0',
    priority: opts.priority || 30, enabled: true, author: 'verify',
    synonyms: 'synonyms.txt', rules: ['rules/*.js'], selftest: 'selftest.jsonl',
    conflictsWith: [], deps: opts.deps || [],
  };
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(meta, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'synonyms.txt'), opts.synonyms || '# none\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'selftest.jsonl'), opts.selftest || '', 'utf8');
  rules.forEach((r, i) => {
    const src = r.raw != null ? r.raw : ruleSrc(r);
    fs.writeFileSync(path.join(dir, 'rules', (r.file || ('r' + i)) + '.js'), src, 'utf8');
  });
  return dir;
}

function L(dir, order) { return loader.load(dir, { order: order || 'asc' }).packs; }
function A(q, packs, petId, extra) {
  return index.answer(q, Object.assign({ petId: petId || ('verify-' + (++seq)), packs }, extra || {}));
}
function DEF() { return L(index.PACKS_DIR); }
function fresh() { return 'vf-' + (++seq); }

function run() {
  // ---------- E-01~E-09 ----------
  T('01', () => {
    const r = A('水壶有水垢怎么清？', L(mkRoot()), fresh());
    ok(r.ok === false && r.reason === 'ABSTAIN' && r.candidates.length === 0, '空 packs 应 ABSTAIN');
  });

  T('02', () => {
    const r = A('水壶有水垢怎么清？', DEF(), fresh());
    ok(r.ok === true && r.source === 'sample-kettle/kettle.limescale', '样例包命中且 source 可溯源: ' + r.source + '/' + r.reason);
  });

  T('03', () => {
    const root = mkRoot();
    mkPack(root, 'good', [{ ID: 'good.hit', any: ['验收词'], answer: '好包答案' }]);
    const badDir = path.join(root, 'bad');
    fs.mkdirSync(path.join(badDir, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(badDir, 'pack.json'), JSON.stringify({
      id: 'bad', name: 'bad', domain: 'test', version: '1.0.0', framework: '^1.0',
      priority: 30, enabled: true, author: 'verify', synonyms: 'synonyms.txt',
      rules: ['rules/*.js'], selftest: 'selftest.jsonl', conflictsWith: [], deps: [],
    }), 'utf8');
    fs.writeFileSync(path.join(badDir, 'synonyms.txt'), '# none\n', 'utf8');
    fs.writeFileSync(path.join(badDir, 'selftest.jsonl'), '', 'utf8');
    fs.writeFileSync(path.join(badDir, 'rules', 'bad.js'),
      "const fs = require('fs');\nmodule.exports = { ID:'bad.x', PRIORITY:30, WHEN:{any:['验收词'],all:[],not:[]}, ANSWER:'坏包' };\n", 'utf8');
    const res = loader.load(root);
    ok(res.packs.length === 1 && res.packs[0].id === 'good', '好包应保留: ' + JSON.stringify(res.skipped));
    ok(res.skipped.some((s) => s.id === 'bad'), '坏包应被跳过');
    const r = A('验收词', res.packs, fresh());
    ok(r.ok === true && r.text === '好包答案', '坏包不影响其他包');
  });

  T('04', () => {
    const P = DEF(), p = fresh();
    ok(A('水垢？！', P, p).ok === true, '全角标点');
    ok(A('水壶，有水垢，怎么清？', P, p).ok === true, '标点');
    ok(A('水壶有水垢怎么清呀', P, p).ok === true, '句尾语气词');
    ok(A('电水壶结垢了咋办', P, p).ok === true, '同义词展开');
    ok(normalize.normalize('我叫小明').name === '小明', '姓名抽取');
    ok(normalize.normalize('我叫什么名字？').name === null, '形近反义疑问句不抽名');
    ok(A('我叫什么名字？', P, fresh()).ok === false, '形近反义疑问句不误命中');
  });

  T('05', () => {
    const P = DEF(), p = fresh();
    ok(A('水壶有水垢怎么清？', P, p).ok === true, '首轮命中');
    // v1.5 / P3-3：原断言「那要多久呢」走的是 FOLLOWUPS 直接匹配，
    // 标签写「话题继承」名不副实。两轨都测，且纯指代那条必须 topicOnly。
    const direct = A('那要多久呢？', P, p);
    ok(direct.ok === true && direct.source === 'sample-kettle/kettle.limescale', '追问直接匹配: ' + direct.reason);
    const p2 = fresh();
    ok(A('水壶有水垢怎么清？', P, p2).ok === true, '首轮命中(第二组)');
    const inherited = A('这个呢', P, p2);
    ok(inherited.ok === true && inherited.source === 'sample-kettle/kettle.limescale',
      '继承轨正路径（纯指代、全层无 H 非空）: ' + inherited.reason + '/' + inherited.source);
    ok(inherited.candidates.length === 1 && inherited.candidates[0].topicOnly === true,
      '必须走 topicOnly 继承轨，不能是关键词直接命中: ' + JSON.stringify(inherited.candidates));
  });

  T('06', () => {
    const P = DEF();
    A('我叫小明', P, 'pet-a');
    const a = A('我叫什么名字？', P, 'pet-a');
    const b = A('我叫什么名字？', P, 'pet-b');
    ok(a.ok === true && a.text.includes('小明'), 'pet-a 记住名字: ' + a.text);
    ok(b.ok === false, 'pet-b 不串名字');
  });

  T('07', () => {
    const root = mkRoot();
    mkPack(root, 'newpack', [{ ID: 'new.hit', any: ['新包词'], answer: '新包生效' }], {
      selftest: JSON.stringify({ turns: [{ q: '新包词', expect: 'new.hit' }], note: '命中' }) + '\n',
    });
    const before = index.answer('新包词', { petId: fresh() });
    ok(before.ok === false, '装前不应命中');
    const r = index.reload({ dir: root });
    ok(r.ok === true, 'reload 应成功: ' + JSON.stringify(r));
    const after = index.answer('新包词', { petId: fresh() });
    ok(after.ok === true && after.text === '新包生效', 'reload 后新包即时生效');
    index.reload();   // 还原默认集合，避免污染后续用例
  });

  T('08', () => {
    const packs = DEF();
    ok(packs.length >= 2, '至少 2 个启用包');
    for (const p of packs) {
      ok(p.selftest.length >= 6, p.id + ' 自测不足 6 例: ' + p.selftest.length);
      const r = index.runIsolatedSelftest(p, (q, o) => index.answer(q, Object.assign({}, o, { packs: [p] })));
      ok(r.ok, p.id + ' selftest 未全绿: ' + JSON.stringify(r.fail));
    }
  });

  T('09', () => {
    const P = DEF();
    ok(A('水壶有水垢怎么清？', P, fresh()).modelCalls === 0, '命中零模型调用');
    ok(A('今天天气怎么样？', P, fresh()).modelCalls === 0, '弃权零模型调用');
    ok(A('不要除垢', P, fresh()).modelCalls === 0, 'CANCEL 零模型调用');
  });

  T('10', () => ({ skip: true, note: '真机必跑：未命中时 v1GatewayChat → llmChat 逐字不变（需真 main.js / 真本地模型链路）' }));

  // ---------- E-11~E-18 ----------
  T('11', () => {
    const root = mkRoot();
    mkPack(root, 'c1a', [{ ID: 'c1a.x', any: ['白醋'], answer: 'A' }]);
    mkPack(root, 'c1b', [{ ID: 'c1b.x', any: ['白醋', '普通食用'], answer: 'B' }]);
    const r = A('白醋普通食用', L(root), fresh());
    ok(r.ok === true && r.source.split('/')[1] === 'c1b.x', '跨包高分者胜: ' + r.source);
    ok(r.candidates[0].score > r.candidates[1].score, '得分应可复算比较');
  });

  T('12', () => {
    const r = A('3升的壶水垢怎么清', DEF(), fresh());
    ok(r.ok === true && r.source === 'sample-kettle/kettle.byVolume', '粗精同包精确规则胜: ' + r.source);
  });

  T('13', () => {
    const root = mkRoot();
    mkPack(root, 'c3a', [{ ID: 'zzz.second', any: ['平级测试'], answer: 'Z' }]);
    mkPack(root, 'c3b', [{ ID: 'aaa.first', any: ['平级测试'], answer: 'A' }]);
    const r1 = A('平级测试', L(root, 'asc'), fresh());
    ok(r1.source.split('/')[1] === 'aaa.first', '同分平级字典序小者胜');
    const r2 = A('平级测试', L(root, 'desc'), fresh());
    ok(JSON.stringify(r1.candidates) === JSON.stringify(r2.candidates), '两种枚举顺序结果逐字一致');
  });

  T('14', () => {
    // 记账 #8：契约要求「全套逐字一致」，不再只采样一条查询
    const qs = [
      '水壶有水垢怎么清？', '3升的壶水垢怎么清', '不要除垢', '不要白醋',
      '我叫什么名字？', '帮我看看B站', '那要多久呢？', '今天天气怎么样？',
      '电水壶结垢了咋办', '这个容量多少钱？',
    ];
    const asc = L(index.PACKS_DIR, 'asc'), desc = L(index.PACKS_DIR, 'desc');
    for (const q of qs) {
      const r1 = A(q, asc, fresh());
      const r2 = A(q, desc, fresh());
      ok(JSON.stringify(r1) === JSON.stringify(r2), '两种枚举顺序结果不一致: ' + q);
    }
  });

  T('15', () => {
    const P = DEF(), p = fresh();
    ok(A('水壶有水垢怎么清？', P, p).ok === true, '首轮命中');
    ok(A('今天天气怎么样？', P, p).ok === false, '中途离题应弃权');
    const r = A('这个呢？', P, p);
    ok(r.ok === false, '跨话题后不继承: ' + r.reason + '/' + r.source);
  });

  T('16', () => {
    const P = DEF(), p = fresh();
    A('水壶有水垢怎么清？', P, p);
    const r = A('那个白醋的呢？', P, p);
    ok(r.ok === true && r.text.includes('食用白醋'), '直接匹配优先于继承轨: ' + r.reason);
  });

  T('17', () => {
    const P = DEF();
    const probes = fs.readFileSync(path.join(__dirname, 'framework-probe.jsonl'), 'utf8')
      .split(/\r?\n/).filter((x) => x.trim()).map((x) => JSON.parse(x));
    ok(probes.length === 3, '探针应 3 条');
    for (const pb of probes) {
      const r = A(pb.q, P, fresh());
      ok(r.ok === false, pb.note + ' 应 ABSTAIN，实得 ' + r.reason + '/' + r.source);
    }
  });

  T('18', () => {
    const r = A('水壶有水垢怎么清？', DEF(), fresh(), { boundaryBlocked: true });
    ok(r.ok === false && r.reason === 'GATE', 'gate 结构化布尔应硬弃权');
    return { note: '沙箱桩通过；真机需真 gate.classify 三名单复核（cls.blocked || cls.duty）' };
  });

  // ---------- E-19~E-28 ----------
  T('19', () => {
    // (a) 准入半：respond=null 的规则根本不进 candidates
    const rootA = mkRoot();
    mkPack(rootA, 'e19a', [
      { ID: 'aaa.null', any: ['准入测试'], respond: 'return null;' },
      { ID: 'bbb.yes', any: ['准入测试'], answer: 'Y答案' },
    ]);
    const ra = A('准入测试', L(rootA), fresh());
    ok(ra.candidates.length === 1 && ra.source.split('/')[1] === 'bbb.yes',
      '准入半：null 规则不进候选、次名直接胜出: ' + JSON.stringify(ra.candidates));

    // (b) 降级半：首名 after 产出空 → 逐名降级，新胜者重跑 after
    const rootB = mkRoot();
    mkPack(rootB, 'e19b', [
      { ID: 'a.high', any: ['降级测试', '标记'], answer: 'A答案', after: "return '';" },
      { ID: 'b.low', any: ['降级测试'], answer: 'B答案', after: "return text + '[AFTER-B]';" },
    ]);
    const rb = A('降级测试标记', L(rootB), fresh());
    ok(rb.ok === true && rb.text.includes('[AFTER-B]') && rb.source.split('/')[1] === 'b.low',
      '降级半：新胜者重跑 after: ' + rb.reason + '/' + rb.text);
  });

  T('20', () => {
    const root1 = mkRoot();
    mkPack(root1, 'e20a', [
      { ID: 'a.x', any: ['全体空'], answer: 'A', after: "return '';" },
      { ID: 'b.x', any: ['全体空'], answer: 'B', after: "return '';" },
    ]);
    const r1 = A('全体空', L(root1), fresh());
    ok(r1.ok === false && r1.reason === 'EMPTY-REPLY', '全体 after 空 → EMPTY-REPLY: ' + r1.reason);

    const root2 = mkRoot();
    mkPack(root2, 'e20b', [
      { ID: 'a.x', any: ['全体空'], respond: 'return null;' },
      { ID: 'b.x', any: ['全体空'], respond: 'return null;' },
    ]);
    const r2 = A('全体空', L(root2), fresh());
    ok(r2.ok === false && r2.candidates.length === 0, '全体 respond 空 → 准入直接 ABSTAIN');
    ok(r2.reason === 'ABSTAIN' && r1.ok === r2.ok, '两条路径都弃权且不冲突');
  });

  T('21', () => {
    const P = DEF();
    const c = A('不要除垢', P, fresh());
    ok(c.ok === false && c.reason === 'CANCEL', 'CANCEL veto: ' + c.reason);
    const v = A('不要白醋', P, fresh());
    ok(v.ok === true && v.text.includes('柠檬酸') && v.source === 'sample-kettle/kettle.limescale',
      'VARIANTS 分支仍命中: ' + v.reason + '/' + v.text);
  });

  T('22', () => {
    const root = mkRoot();
    const d1 = mkPack(root, 'e22a', [{ ID: 'x.a', any: ['测试'], cancel: ['不要'] }]);
    const r1 = loader.loadOne(d1);
    ok(r1.error === 'CANCEL-TOO-SHORT', '单字 CANCEL 应拒装: ' + JSON.stringify(r1));
    const d2 = mkPack(root, 'e22b', [{ ID: 'x.b', any: ['测试'], cancel: ['不用了'], answer: '好' }]);
    const r2 = loader.loadOne(d2);
    ok(!r2.error, '完整短句可装载: ' + JSON.stringify(r2.error));
  });

  T('23', () => {
    const r = A('3升的壶水垢怎么清', DEF(), fresh());
    const s = {};
    for (const c of r.candidates) s[c.ruleId] = c.score;
    ok(s['kettle.limescale'] === 1.000, 'limescale 应为 1.000，实得 ' + s['kettle.limescale']);
    ok(s['kettle.byVolume'] === 1.125, 'byVolume 应为 1.125，实得 ' + s['kettle.byVolume']);
    ok(s['kettle.byVolume'] > s['kettle.limescale'], '首轮 topicBonus=0 下仍由精确规则胜');
    ok(r.candidates[0].hits.every((h) => Number.isFinite(h.lenWeight)), '--diag 明细可逐词复算');
  });

  T('24', () => {
    const root = mkRoot();
    mkPack(root, 'e24', [
      { ID: 'stack.x', any: ['水', '壶', '清'], answer: '堆词' },
      { ID: 'precise.x', any: ['水垢'], answer: '精确' },
    ]);
    const r = A('水壶清水垢', L(root), fresh());
    const s = {};
    for (const c of r.candidates) s[c.ruleId] = c.score;
    ok(s['stack.x'] === 0.750, '三单字应 0.750，实得 ' + s['stack.x'] + ' / ' + JSON.stringify(s));
    ok(s['precise.x'] === 1.000 && r.source.split('/')[1] === 'precise.x', '精确规则应胜');
    const root2 = mkRoot();
    const d2 = mkPack(root2, 'e24b', [{ ID: 'bad.x', any: ['水', '壶', '清', '怎么'], answer: 'x' }]);
    const r2 = loader.loadOne(d2);
    ok(r2.error === 'GUARD-FUNCTION-WORD', '含通用虚词变体应拒装: ' + JSON.stringify(r2.error));
  });

  T('25', () => {
    const root = mkRoot();
    const d1 = mkPack(root, 'e25a', [{ ID: 'x.a', any: ['说明'], answer: 'x' }], { synonyms: '说明=帮我看看\n' });
    ok(loader.loadOne(d1).error === 'GUARD-REQUEST-VERB', 'expand() 全集应受表 A 检查');
    const d2 = mkPack(root, 'e25b', [{ ID: 'x.b', any: ['发烧'], answer: '发烧答案' }]);
    const P = L(root);
    ok(P.length === 1, '「发烧」不应被单字「发」误杀');
    ok(A('发烧', P, fresh()).ok === true, '发烧包可正常命中');
    const d3 = mkPack(root, 'e25c', [{
      raw: "import('fs');\nmodule.exports = { ID:'x.c', PRIORITY:30, WHEN:{any:['动态导入'],all:[],not:[]}, ANSWER:'x' };\n",
    }]);
    ok(loader.loadOne(d3).error === 'GUARD-BANNED', 'import( 应拒装');
  });

  T('26', () => {
    const P = DEF(), p = fresh();
    A('水壶有水垢怎么清？', P, p);
    ok(session.peek(p).lastTopic === '水垢', '有胜者应写 TOPIC');
    A('今天天气怎么样？', P, p);
    ok(session.peek(p).lastTopic === null, '无胜者应清空 lastTopic');
  });

  T('27', () => {
    const root = mkRoot();
    mkPack(root, 'e27', [{ ID: 'dep.x', any: ['依赖测试'], answer: 'deps 不影响装载' }], {
      deps: ['nonexistent-pack'],
    });
    const P = L(root);
    ok(P.length === 1 && P[0].deps.length === 1, 'deps 仅登记不解析');
    ok(A('依赖测试', P, fresh()).ok === true, '声明 deps 的包仍可答');
  });

  T('28', () => {
    const P = DEF();
    const v = A('不要白醋', P, fresh());
    ok(v.ok === true && v.candidates[0].hits.some((h) => h.w === '不要白醋'), 'VARIANTS key 计入 H');
    const u = A('我叫什么名字？', P, fresh());
    ok(u.ok === false, '插值未赋值应 ABSTAIN 而非渲染「你叫。」: ' + u.reason);
  });

  // ---------- 汇总 ----------
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  const lines = ['---------- 阶段 1 验收：共 ' + results.length + ' 项，通过 ' + pass +
                 ' 项，跳过 ' + skip + ' 项，失败 ' + fail + ' 项 ----------'];
  for (const r of results) {
    lines.push('  ' + r.status.padEnd(4) + ' ' + r.id + (r.note ? '  ' + r.note : ''));
  }
  if (skip) lines.push('  ★ SKIP 一律不计入 PASS；真机必跑项不得以沙箱桩结果代签。');
  lines.push(fail ? '结论：FAIL' : '结论：PASS（可进阶段 1 真机接线）');
  const out = lines.join('\n');
  console.log(out);
  rmrf(TMP);
  return { pass, fail, skip, total: results.length, text: out };
}

module.exports = { run };
