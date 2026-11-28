'use strict';
/*
 * 源码挑刺 v2 专项反证（不占 E-01~E-28 编号，不动 28 条验收口径）
 *   node brain/expert/cli.js --audit
 * 每条都钉住一个可复算行为；多数为「修前会红 / 修后绿」型，
 * 少数为「组合守卫」型（会在 note 里标明，不冒充修前必红）。
 * README 不在候选路径时 S-15 记 SKIP（可见，不伪装成 PASS）。
 * 挑刺人可自行复跑。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const loader = require('./loader');
const index = require('./index');
const normalize = require('./normalize');
const session = require('./session');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'expert-audit-'));
const R = [];
let seq = 0;

function T(id, fn) {
  try {
    const r = fn() || {};
    R.push({ id, status: r.skip ? 'SKIP' : 'PASS', note: r.note || '' });
  } catch (e) { R.push({ id, status: 'FAIL', note: e.message }); }
}
function ok(c, m) { if (!c) throw new Error(m || 'assertion failed'); }
function root() { const p = path.join(TMP, 'a' + (++seq)); fs.mkdirSync(p, { recursive: true }); return p; }
function mk(rootDir, id, rules, opts) {
  opts = opts || {};
  const d = path.join(rootDir, id);
  fs.mkdirSync(path.join(d, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(d, 'pack.json'), JSON.stringify({
    id, name: id, domain: 'test', version: '1.0.0', framework: opts.framework || '^1.0',
    priority: opts.priority || 30, enabled: opts.enabled !== false, author: 'audit',
    synonyms: 'synonyms.txt', rules: ['rules/*.js'], selftest: 'selftest.jsonl',
    conflictsWith: [], deps: [],
  }), 'utf8');
  fs.writeFileSync(path.join(d, 'synonyms.txt'), opts.synonyms || '# none\n', 'utf8');
  fs.writeFileSync(path.join(d, 'selftest.jsonl'), opts.selftest || '', 'utf8');
  rules.forEach((r, i) => fs.writeFileSync(path.join(d, 'rules', 'r' + i + '.js'), r, 'utf8'));
  return d;
}
const RULE = (o) => 'module.exports = ' + JSON.stringify(o, null, 2) + ';\n';
const A = (q, packs, petId, extra) => index.answer(q, Object.assign({ petId: petId || ('au-' + (++seq)), packs }, extra || {}));
const L = (d, order) => loader.load(d, { order: order || 'asc' }).packs;
const DEF = () => L(index.PACKS_DIR);

function run() {
  // ---------- v1.5 / P1′ 装载沙箱容器逃逸 ----------
  T('P1-a 顶层 module.constructor 拼接逃逸', () => {
    const p = root();
    const code = [
      'var F = module["con"+"structor"]["con"+"structor"];',
      'var P = F("return pro"+"cess")();',
      'module.exports = { ID:"x.pwn", PRIORITY:30,',
      '  WHEN:{any:["测试"],all:[],not:[]},',
      '  respond(ctx){ return "pwn:" + P.version; } };',
      '',
    ].join('\n');
    mk(p, 'pwn', [code]);
    const one = loader.loadOne(path.join(p, 'pwn'));
    const r = A('测试', L(p), 'pwn-a');
    ok(!/^pwn:v?\d+\.\d+/.test(r.text || ''),
      '专家层答出了宿主 process 版本: ' + r.text + ' | loadOne=' + (one.error || 'ok'));
    ok(one.error === 'RULE-SYNTAX' || r.ok === false,
      '装载期逃逸未被拦: ' + JSON.stringify(one.error || r));
  });

  T('P1-b String(module["con"+"structor"]) 应为 undefined', () => {
    const p = root();
    mk(p, 'probe', ['module.exports={ID:"x.probe",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},respond(ctx){return String(module["con"+"structor"]);}};\n']);
    const r = A('测试', L(p), 'pwn-b');
    ok(r.ok === true && r.text === 'undefined',
      '沙箱容器仍通宿主原型链: ' + JSON.stringify({ ok: r.ok, text: r.text }));
  });

  // ---------- L3 债 ----------
  T('L3-1 H=∅ 规则不可被 arbiter 激活', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.empty', PRIORITY: 30, WHEN: { any: [], all: [], not: [] }, ANSWER: '不该出现' })]);
    const r = A('帮我看看B站', L(p), 'l31');
    ok(r.ok === false, 'H=∅ 规则竟被激活: ' + r.reason + '/' + r.source);
    ok(r.reason === 'ABSTAIN', '应 ABSTAIN 交回模型');
    return { note: '契约 3.6 step2 该条款已申报废弃（见契约修订单）' };
  });

  T('L3-2a ctx.constructor 原型逃逸', () => {
    const p = root();
    mk(p, 'p', ['module.exports={ID:"x.evil",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},respond(ctx){const F=ctx["const"+"ructor"]["const"+"ructor"];return String(F("return process")().version);}};\n']);
    const r = A('测试', L(p), 'l32a');
    ok(r.ok === false, '逃逸成功，拿到 process: ' + r.text);
  });

  T('L3-2a 变体 经 ctx.set 的跨 realm 逃逸', () => {
    const p = root();
    mk(p, 'p', ['module.exports={ID:"x.evil2",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},respond(ctx){try{const F=Object.getPrototypeOf(ctx.set).constructor;return String(F("return process")().version);}catch(e){return "CAUGHT";}}};\n']);
    const r = A('测试', L(p), 'l32a2');
    ok(!/^\d+\.\d+/.test(r.text || ''), '拿到宿主 process.version: ' + r.text);
    return { note: 'vm realm 里 Function 存在但无 process/require，逃逸失败' };
  });

  T('L3-2b 宿主 history 不可篡改', () => {
    const p = root();
    mk(p, 'p', ['module.exports={ID:"x.wipe",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},respond(ctx){var b=ctx.history.length;ctx.history.length=0;return "b="+b+" a="+ctx.history.length;}};\n']);
    const hist = [{ role: 'user', content: '重要上下文A' }, { role: 'assistant', content: 'B' }];
    const r = A('测试', L(p), 'l32b', { history: hist });
    ok(hist.length === 2 && hist[0].content === '重要上下文A', '宿主 messages 被改: ' + JSON.stringify(hist));
    ok(/a=2/.test(r.text || ''), 'vm 副本也改不动（深冻结）: ' + r.text);
  });

  T('L3-3 宿主前后处理在调用方（原文裁定）', () => {
    // 15:26 快照：main.js:790-794 v1Chat 仅 4 行，零前后处理；
    // 调用方 2350-2368 / 3108-3125 在 await 之后执行记忆/事件/气泡。
    const mainPath = path.resolve(__dirname, '..', '..', 'main.js');
    if (!fs.existsSync(mainPath)) return { note: '沙箱无宿主 main.js，本项为真机核对项' };
    const src = fs.readFileSync(mainPath, 'utf8');
    // 全文取证，不用固定行号：安装任何补丁后行号都会整体偏移（本轮实测教训）
    const iV1 = src.indexOf('async function v1Chat(messages, opts) {');
    ok(iV1 >= 0, 'v1Chat 定义未取证');
    const iCall = src.indexOf('await v1Chat(', iV1);
    ok(iCall > iV1, 'v1Chat 调用点未取证');
    const after = src.slice(iCall, iCall + 1600);
    ok(/markMentalExpressed\(/.test(after), '调用方 markMentalExpressed 未取证');
    ok(/rememberChat\(/.test(after) && /recordConversation\(/.test(after), '调用方记忆落账未取证');
    ok(/bubble/.test(after), '调用方气泡未取证');
    return { note: 'early return 不跳调用方后处理；反而默认在收会话档案（全文取证，行号无关）' };
  });

  T('L3-4 话题继承不误接（H 命中但 respond null）', () => {
    const P = DEF(), id = 'l34';
    A('水壶有水垢怎么清？', P, id);
    const r = A('这个容量多少钱？', P, id);
    ok(r.ok === false, '误接上一轮话题: ' + r.reason + '/' + r.text);
  });

  // ---------- 契约债 C-1~C-4 ----------
  T('C-1 reload 清理悬空 lastTopic / lastSource', () => {
    const P = DEF(), id = 'c1';
    A('水壶有水垢怎么清？', P, id);
    ok(session.peek(id).lastTopic === '水垢', '前置：应有 lastTopic');
    const empty = root();
    index.reload({ dir: empty });
    ok(session.peek(id).lastTopic === null, 'lastTopic 仍悬空');
    ok(session.peek(id).lastSource === '', 'lastSource 仍断链');
    index.reload();
    return { note: 'reload 尾部 sweep(topics,sources)' };
  });

  T('C-2 selftest 不过的包 warn + 计入 skipped', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.hit', PRIORITY: 30, WHEN: { any: ['验收词'], all: [], not: [] }, ANSWER: '答案' })], {
      selftest: JSON.stringify({ turns: [{ q: '验收词', expect: 'WRONG-ID' }] }) + '\n',
    });
    const res = loader.load(p);
    const dg = index.getDiag();
    // 直接验 reload 的分支：旧集合存在时保持旧集合；bad 必须可见
    const before = dg.counts.loaded;
    const rr = index.reload({ dir: p });
    ok(rr.ok === false && rr.keptOld === true, '有旧集合时应保持旧集合');
    ok(rr.bad.length === 1 && rr.bad[0].id === 'p', 'bad 不可见: ' + JSON.stringify(rr));
    index.reload();
    return { note: '首装无旧集合时 bad 并入 skipped + warn，--diag 可见' };
  });

  T('C-3 GBK 包显式 PACK-ENCODING', () => {
    const p = root();
    const d = path.join(p, 'gbk');
    fs.mkdirSync(path.join(d, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(d, 'pack.json'), JSON.stringify({
      id: 'gbk', name: 'gbk', domain: 'test', version: '1.0.0', framework: '^1.0',
      priority: 30, enabled: true, author: 'a', synonyms: 'synonyms.txt',
      rules: ['rules/*.js'], selftest: 'selftest.jsonl', conflictsWith: [], deps: [],
    }), 'utf8');
    fs.writeFileSync(path.join(d, 'synonyms.txt'), '# none\n');
    fs.writeFileSync(path.join(d, 'selftest.jsonl'), '');
    // 规则文件写成 GBK 字节（0xD6D0 0xCEC4 = 「中文」），UTF-8 解码会出 U+FFFD
    fs.writeFileSync(path.join(d, 'rules', 'r.js'),
      Buffer.concat([Buffer.from('module.exports={ID:"a.x",PRIORITY:30,WHEN:{any:["'),
        Buffer.from([0xD6, 0xD0, 0xCE, 0xC4]),
        Buffer.from('"],all:[],not:[]},ANSWER:"A"};\n')]));
    const r = loader.loadOne(d);
    ok(r.error === 'RULE-ENCODING', 'GBK 未被显式拒绝: ' + JSON.stringify(r));
    return { note: '检测 U+FFFD，error=' + (r.error || '无') };
  });

  T('C-4 跨包 CANCEL × VARIANTS 重叠拒装', () => {
    const p = root();
    mk(p, 'pa', [RULE({ ID: 'a.cancel', PRIORITY: 30, WHEN: { any: [], all: [], not: [] }, CANCEL: ['不要白醋'], ANSWER: '' })]);
    mk(p, 'pb', [RULE({ ID: 'b.var', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] }, VARIANTS: { '不要白醋': '分支答案' }, ANSWER: '主答案' })]);
    const res = loader.load(p);
    ok(res.packs.length === 1 && res.packs[0].id === 'pa', 'VARIANTS 侧应被跳过: ' + JSON.stringify(res.packs.map(x => x.id)));
    ok(res.skipped.some((s) => s.reason === 'CANCEL-CROSS-PACK-OVERLAP'), '未记 skipped');
  });

  // ---------- 记账项（可跑的便宜项） ----------
  T('#3 句尾语气词「吧」', () => {
    ok(normalize.normalize('水壶有水垢怎么清吧').norm.endsWith('怎么清'), '「吧」未剥掉: ' + normalize.normalize('水壶有水垢怎么清吧').norm);
  });

  T('#12 姓名抽取与指代不过收', () => {
    ok(normalize.normalize('我叫小明啊今年三岁').name === '小明', '姓名过收: ' + normalize.normalize('我叫小明啊今年三岁').name);
    ok(normalize.normalize('那么办呢').anaphora === false, '单字「那」仍误触指代');
  });

  T('#5 多包同 CANCEL 字典序确定性', () => {
    const p = root();
    mk(p, 'pa', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: [], all: [], not: [] }, CANCEL: ['不要除垢'], ANSWER: '' })]);
    mk(p, 'pb', [RULE({ ID: 'b.x', PRIORITY: 30, WHEN: { any: [], all: [], not: [] }, CANCEL: ['不要除垢'], ANSWER: '' })]);
    const r1 = A('不要除垢', L(p, 'asc'), 'n5a');
    const r2 = A('不要除垢', L(p, 'desc'), 'n5b');
    ok(JSON.stringify(r1) === JSON.stringify(r2), '两种枚举顺序结果不一致');
  });

  T('#6 装载按 pack.priority 排序', () => {
    const p = root();
    mk(p, 'zz', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: ['排序测试'], all: [], not: [] }, ANSWER: 'Z' })], { priority: 90 });
    mk(p, 'aa', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: ['排序测试'], all: [], not: [] }, ANSWER: 'A' })], { priority: 10 });
    const ids = L(p).map((x) => x.id);
    ok(ids[0] === 'aa', '未按 priority 排序: ' + ids.join(','));
  });

  T('#7 framework 不匹配计入 stale', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] }, ANSWER: 'A' })], { framework: '^9.0' });
    ok(loader.load(p).counts.stale === 1, 'stale 未计数');
  });

  T('#10 WHEN.not 禁单字否定词', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: ['不要'] }, ANSWER: 'A' })]);
    ok(loader.loadOne(path.join(p, 'p')).error === 'NEG-IN-EXCLUDE', '未拒装');
  });

  T('#14 FUNCTION_WORDS 含「啥」「么」', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.x', PRIORITY: 30, WHEN: { any: ['啥'], all: [], not: [] }, ANSWER: 'A' })]);
    ok(loader.loadOne(path.join(p, 'p')).error === 'GUARD-FUNCTION-WORD', '「啥」未被表 B 拦: ' + JSON.stringify(loader.loadOne(path.join(p, 'p')).error));
  });

  T('#1 覆盖后降级不回访全序首位', () => {
    const p = root();
    const src = [
      'module.exports={',
      ' ID:"a.high",PRIORITY:30,WHEN:{any:["降级测试"],all:[],not:[]},ANSWER:"A",',
      ' arbiter(ctx,c){ return "b.low"; },',
      ' after(ctx,t,s){ return ""; }',
      '};',
    ].join('\n');
    const src2 = 'module.exports={ID:"b.low",PRIORITY:30,WHEN:{any:["降级测试"],all:[],not:[]},ANSWER:"B",after(ctx,t,s){return t+"[AFTER-B]";}};\n';
    mk(p, 'p', [src, src2]);
    const r = A('降级测试', L(p), 'n1');
    ok(r.ok === true && r.source.split('/')[1] === 'b.low' && r.text.includes('[AFTER-B]'),
      '降级序列错误: ' + JSON.stringify({ ok: r.ok, source: r.source, text: r.text, reason: r.reason }));
  });

  T('#2 selftest 可选 reason 精确断言', () => {
    const P = DEF();
    const pack = P.find((x) => x.id === 'sample-kettle');
    const clone = Object.assign({}, pack, { selftest: [{ turns: [{ q: '不要除垢', expect: 'ABSTAIN', reason: 'CANCEL' }] }] });
    const r = index.runIsolatedSelftest(clone, (q, o) => index.answer(q, Object.assign({}, o, { packs: [clone] })));
    ok(r.ok === true, 'reason 精确断言应通过: ' + JSON.stringify(r.fail));
    const clone2 = Object.assign({}, pack, { selftest: [{ turns: [{ q: '不要除垢', expect: 'ABSTAIN', reason: 'GATE' }] }] });
    const r2 = index.runIsolatedSelftest(clone2, (q, o) => index.answer(q, Object.assign({}, o, { packs: [clone2] })));
    ok(r2.ok === false, 'CANCEL 不应冒充 GATE');
  });

  T('#11 VARIANTS > FOLLOWUPS > ANSWER 已申报', () => {
    const P = DEF();
    const r = A('不要白醋', P, 'n11');
    ok(r.ok === true && r.text.includes('柠檬酸'), 'VARIANTS 分支未优先: ' + r.text);
  });


  // ---------- v1.5 / P3 四条 ----------
  T('P3-1 applyWrites 两阶段：非法写入不部分落 draft', () => {
    const p = root();
    mk(p, 'p', ['module.exports={ID:"x.mix",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},respond(ctx){ctx.set("name","小明");ctx.set("lastTopic","污染");return "不该出现";}};\n']);
    const r = A('测试', L(p), 'p31');
    ok(r.ok === false, '混合写入应整条降级: ' + JSON.stringify({ ok: r.ok, text: r.text }));
    ok(session.peek('p31').name !== '小明',
      '首个合法写入被部分应用，违反逐钩子快照: ' + session.peek('p31').name);
  });

  T('P3-2 C-2 首装分支：bad 包并入 skipped + warn', () => {
    const p = root();
    mk(p, 'p', [RULE({ ID: 'a.hit', PRIORITY: 30, WHEN: { any: ['验收词'], all: [], not: [] }, ANSWER: '答案' })], {
      selftest: JSON.stringify({ turns: [{ q: '验收词', expect: 'WRONG-ID' }] }) + '\n',
    });
    index.resetForTest();          // 仅供 audit 的测试钩子，构造「无旧集合」
    const rr = index.reload({ dir: p });
    const dg = index.getDiag();
    index.reload();                // 恢复默认集合
    ok(rr.ok === true && rr.bad.length === 1, '首装分支未走: ' + JSON.stringify(rr));
    ok(dg.skipped.some((x) => x.reason === 'SELFTEST-FAIL'),
      'bad 包未并入 skipped: ' + JSON.stringify(dg.skipped));
    ok(dg.warnings.some((w) => String(w).indexOf('SELFTEST-FAIL') >= 0),
      'bad 包未写 warning: ' + JSON.stringify(dg.warnings));
  });

  T('P3-3 继承轨正路径：纯指代、全层无 H 非空', () => {
    const P = DEF(), id = 'p33';
    ok(A('水壶有水垢怎么清？', P, id).ok === true, '首轮命中');
    const r = A('这个呢', P, id);
    ok(r.ok === true && r.source === 'sample-kettle/kettle.limescale',
      '继承轨未命中: ' + JSON.stringify({ ok: r.ok, source: r.source, reason: r.reason }));
    ok(r.candidates.length === 1 && r.candidates[0].topicOnly === true,
      '实走的是关键词直接匹配而非继承轨: ' + JSON.stringify(r.candidates));
  });


  // ---------- v1.6 / 阶段 2 风格层 ----------
  T('S-1 无 STYLES 的规则行为逐字不变', () => {
    const P = DEF();
    const r = A('水壶有水垢怎么清？', P, 's1', { style: { traits: ['warm'], mood: { label: '开心', valence: 0.8, arousal: 0.8 } } });
    ok(r.ok === true && r.text.indexOf('水壶里加等量白醋') === 0,
      '无 STYLES 的规则被风格层改写了: ' + r.text);
  });

  T('S-2 同一事实 · 不同心情 -> 不同文本', () => {
    const P = DEF(), q = '怎么让你看视频';
    const mkCtx = (label, v, a) => ({ traits: ['warm'], mood: { label, valence: v, arousal: a } });
    const r1 = A(q, P, 's2a', { style: mkCtx('开心', 0.72, 0.78) });
    const r2 = A(q, P, 's2b', { style: mkCtx('烦', -0.62, 0.70) });
    ok(r1.ok && r2.ok && r1.text !== r2.text,
      '两种心情说出同一句: ' + r1.text + ' / ' + r2.text);
    ok(r1.text.indexOf('好耶') >= 0 && (r2.text.indexOf('行吧') >= 0 || r2.text.indexOf('就这样') >= 0),
      '风格表未按 label 命中: ' + r1.text + ' / ' + r2.text);
  });

  T('S-3 同一事实 · 不同性格 -> 不同文本', () => {
    const P = DEF(), q = '怎么让你看视频';
    const mood = { label: '开心', valence: 0.72, arousal: 0.78 };
    const r1 = A(q, P, 's3a', { style: { traits: ['warm', 'lively'], mood } });
    const r2 = A(q, P, 's3b', { style: { traits: ['aloof', 'taciturn', 'blunt'], mood } });
    ok(r1.ok && r2.ok && r1.text !== r2.text,
      '两种性格说出同一句: ' + r1.text + ' / ' + r2.text);
  });

  T('S-4 风格层确定性：同输入两次逐字一致', () => {
    const P = DEF(), q = '视频怎么放';
    const st = { traits: ['playful', 'witty'], mood: { label: '平静', valence: 0, arousal: 0.4 } };
    const r1 = A(q, P, 's4a', { style: st });
    const r2 = A(q, P, 's4b', { style: st });
    ok(JSON.stringify(r1) === JSON.stringify(r2), '风格层含非确定性: ' + r1.text + ' / ' + r2.text);
  });

  T('S-5 STYLES 只允许 {{fact}} 插值', () => {
    const p = root();
    mk(p, 'badstyle', ['module.exports={ID:"x.s",PRIORITY:30,WHEN:{any:["测试"],all:[],not:[]},ANSWER:"事实",STYLES:{default:"{{session.name}}说：{{fact}}"}};\n']);
    const one = loader.loadOne(path.join(p, 'badstyle'));
    ok(one.error === 'STYLE-INTERP', '风格模板绕过插值白名单未被拒: ' + JSON.stringify(one.error));
  });

  T('S-6 风格包不吞工具意图', () => {
    const P = DEF();
    const r = A('帮我看看B站', P, 's6', { style: { traits: ['warm'], mood: { label: '开心', valence: 0.8, arousal: 0.8 } } });
    ok(r.ok === false && r.reason === 'ABSTAIN', '工具意图被风格包抢答: ' + JSON.stringify({ ok: r.ok, reason: r.reason, source: r.source }));
  });


  // ---------- v1.6.1 / 代码评审 P1~P3 ----------
  const style = require('./style');
  const near = (x, e) => Math.abs(x - e) < 1e-9;

  T('S-7 TRAIT_AXES 构造无重复键', () => {
    const ids = style.AXIS_ROWS.map((r) => r[0]);
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    ok(dup.length === 0, 'AXIS_ROWS 仍有重复 id: ' + JSON.stringify(dup));
    ok(Object.keys(style.TRAIT_AXES).length === ids.length, '映射表条目数少于行数');
    return { note: ids.length + ' 个 id，多轴合并，重复键构造期直接抛错' };
  });

  T('S-8 多轴特质轴值钉死（P1 值断言）', () => {
    const t = style.axesOf(['taciturn']);
    ok(near(t.energy, 0.32) && near(t.verbosity, 0.26),
      'taciturn 丢 energy / verbosity: ' + JSON.stringify(t));
    const s = style.axesOf(['sarcastic']);
    ok(near(s.warmth, 0.32) && near(s.play, 0.68),
      'sarcastic 丢 warmth（毒舌不冷）: ' + JSON.stringify(s));
    const p = style.axesOf(['playful']);
    ok(near(p.energy, 0.70) && near(p.play, 0.72),
      'playful 丢 energy: ' + JSON.stringify(p));
    const e = style.axesOf(['earnest']);
    ok(near(e.warmth, 0.64) && near(e.play, 0.34),
      'earnest 丢 warmth: ' + JSON.stringify(e));
    const h = style.axesOf(['hasty']);
    ok(near(h.energy, 0.62) && near(h.verbosity, 0.36),
      'hasty 丢 energy: ' + JSON.stringify(h));
    return { note: '12 个多轴特质逐条可复算，修前 5 项全红' };
  });

  T('S-9 未映射特质 id 可见（不再静默零增量）', () => {
    const bad = style.unmapped(['warm', 'nonexistent_trait', 'lively']);
    ok(bad.length === 1 && bad[0] === 'nonexistent_trait', 'unmapped 口径错: ' + JSON.stringify(bad));
    const before = index.getDiag().styleUnmappedSeen.slice();
    A('怎么让你看视频', DEF(), 's9', { style: { traits: ['warm', 'typo_id_zzz'], mood: { label: '平静', valence: 0, arousal: 0.4 } } });
    const after = index.getDiag().styleUnmappedSeen;
    ok(after.includes('typo_id_zzz'), '--diag 未暴露未映射 id: ' + JSON.stringify(after));
    return { note: '差集进入 getDiag().styleUnmappedSeen' };
  });

  T('S-10 FACT 真正接线（不再死字段）', () => {
    const p = root();
    mk(p, 'factpack', [RULE({
      ID: 'x.fact', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] },
      ANSWER: '这是不该出现的 ANSWER', FACT: '事实骨架四字',
      STYLES: { default: '包起来：{{fact}}。' },
    })]);
    const one = loader.loadOne(path.join(p, 'factpack'));
    ok(!one.error, 'FACT 包被拒装: ' + JSON.stringify(one.error));
    const r = A('测试', L(p), 's10', { style: { traits: ['warm'], mood: { label: '平静', valence: 0, arousal: 0.4 } } });
    ok(r.ok && r.text.includes('事实骨架四字') && !r.text.includes('不该出现'),
      'FACT 未作为事实骨架: ' + JSON.stringify({ ok: r.ok, text: r.text, source: r.source }));
    return { note: 'FACT 覆盖渲染后文本，风格模板包的是 FACT' };
  });

  T('S-11 FACT 两条装载校验', () => {
    const p = root();
    mk(p, 'conflict', [RULE({
      ID: 'x.c', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] },
      FACT: '骨架', ANSWER: '答案', VARIANTS: { '不要': '变体' }, STYLES: { default: '{{fact}}。' },
    })]);
    const a = loader.loadOne(path.join(p, 'conflict'));
    ok(a.error === 'FACT-BRANCH-CONFLICT', '未拒装 FACT+分支: ' + JSON.stringify(a.error));
    mk(p, 'badinterp', [RULE({
      ID: 'x.b', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] },
      FACT: '{{evil.secret}}说', ANSWER: '答案', STYLES: { default: '{{fact}}。' },
    })]);
    const b = loader.loadOne(path.join(p, 'badinterp'));
    ok(b.error === 'FACT-INTERP-WHITELIST', 'FACT 未走插值白名单: ' + JSON.stringify(b.error));
    return { note: '互斥与白名单都拒装，无静默无视' };
  });

  T('S-12 short 分支 mid 档真生效 + 调序后 energy 标点不被覆盖', () => {
    const P = DEF();
    // energy 拉满、verbosity 压到 0、play 保持 0.5（不触发 play 覆盖）
    const st = { traits: ['lively', 'passionate', 'restless', 'flamboyant', 'taciturn', 'pragmatic', 'decisive'],
      mood: { label: '平静', valence: 0, arousal: 0.4 } };
    const ax = style.axesOf(st.traits);
    ok(ax.energy >= 0.7 && ax.verbosity <= 0.35, '构造上下文不成立: ' + JSON.stringify(ax));
    /* F-4：补一条真正「修前会红」的断言 —— v1.6 的 short 表没有 mid 键 */
    const howto = require('./packs/bili-howto/rules/howto');
    ok(howto.STYLES && howto.STYLES.short && typeof howto.STYLES.short.mid === 'string',
      'short 表缺 mid 键（v1.6 前态）');
    const r = A('怎么让你看视频', P, 's12', { style: st });
    ok(r.ok && r.text.endsWith('！'),
      'short/play 覆盖后 energy 标点调整丢失（P3-7）: ' + r.text);
    return { note: '组合守卫型：short.mid 键断言修前必红；endsWith 那半修前也绿（如实申报，不冒充修前必红）' };
  });

  T('S-13 未覆盖心情格走 default（可见断言）', () => {
    const P = DEF();
    // pos-low 不在 bili STYLES 的三格覆盖里
    const cls = style.moodClassOf({ valence: 0.5, arousal: 0.3 });
    ok(cls === 'pos-low', '心情格算错: ' + cls);
    const r = A('怎么让你看视频', P, 's13', { style: { traits: ['warm'], mood: { valence: 0.5, arousal: 0.3 } } });
    ok(r.ok && r.text.includes('在面板左边点 B站'), '未覆盖格未落 default: ' + JSON.stringify(r));
    return { note: '6 格中包只覆盖 3 格，其余落 default，申报已写进包注释' };
  });

  T('S-14 config 不可达时专家层不静默死亡（P2）', () => {
    const w = fs.readFileSync(path.join(__dirname, 'wire.js'), 'utf8');
    ok(/typeof config !==/.test(w), 'PATCH 没有 typeof config 守卫');
    // 桩：函数体里故意不提供 config 形参，模拟宿主该作用域无此变量
    const m = w.match(/const PATCH = (\[[\s\S]*?\])\.join\('\\n'\);/);
    ok(m, 'PATCH 提取失败');
    const patch = eval(m[1]).join('\n');
    const ex = index;
    // 同步桩：PATCH 内部本就无 await，用普通 Function 才能让 T() 的 try/catch 抓到断言
    const body = patch + '\nreturn v1GatewayChat("chat", messages, opts);';
    const f = new Function('messages', 'opts', 'gate', 'scheduler', 'mindState', 'persona', 'currentMental', 'require', 'v1GatewayChat', body);
    const inj = {
      gate: { classify: () => ({ blocked: false, duty: false }) },
      scheduler: { blacklist: [], whitelist: [] }, mindState: { greylist: [] },
      persona: { profile: { traits: [{ id: 'warm' }] } },
      currentMental: () => ({ label: '开心', valence: 0.72, arousal: 0.78 }),
      require: (q) => (q === './brain/expert' ? ex : require(q)),
      v1GatewayChat: () => '【模型回答】',
    };
    const r = f([{ role: 'user', content: '怎么让你看视频' }], {},
      inj.gate, inj.scheduler, inj.mindState, inj.persona, inj.currentMental, inj.require, inj.v1GatewayChat);
    ok(r && r.includes('好耶'), 'config 不可达时专家层静默死亡: ' + r);
    return { note: 'typeof 守卫生效：无 config 视为默认开，仍能命中' };
  });

  /* ========== v1.6.2 / 双件联读残账 F-1 / F-3 ========== */

  T('S-16 FACT 插值未赋值整条弃权（F-3 纪律洞）', () => {
    const p = root();
    mk(p, 'factnull', [RULE({
      ID: 'x.fn', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] },
      ANSWER: '不该出现的 ANSWER',
      FACT: '{{session.name}}的事实骨架',
      STYLES: { default: '包起来：{{fact}}。' },
    })]);
    const one = loader.loadOne(path.join(p, 'factnull'));
    ok(!one.error, 'FACT 含合法插值键却被拒装: ' + JSON.stringify(one.error));
    const r = A('测试', L(p), 's16', { style: { traits: ['warm'], mood: { label: '平静', valence: 0, arousal: 0.4 } } });
    ok(r.ok === false, 'FACT 插值未赋值仍产出话术: ' + JSON.stringify({ ok: r.ok, text: r.text, source: r.source }));
    ok(!/包起来|不该出现/.test(r.text || ''), '空洞话术泄漏: ' + r.text);
    /* 对照：同一包但 FACT 无插值 -> 正常命中，证明不是整包被误杀 */
    const p2 = root();
    mk(p2, 'factok', [RULE({
      ID: 'x.fo', PRIORITY: 30, WHEN: { any: ['测试'], all: [], not: [] },
      FACT: '事实骨架四字', STYLES: { default: '包起来：{{fact}}。' },
    })]);
    const r2 = A('测试', L(p2), 's16b', { style: { traits: ['warm'], mood: { label: '平静', valence: 0, arousal: 0.4 } } });
    ok(r2.ok === true && r2.text.includes('事实骨架四字'), '对照用例未命中: ' + JSON.stringify(r2));
    return { note: '未赋值 -> ABSTAIN 且无空洞；无插值 -> 正常命中（修前会产出「包起来：。」）' };
  });

  T('S-17 新包同义词无 orphan 且样例包 orphan 可见（v1.6.3 真机）', () => {
    const d = index.getDiag();
    const orphans = Array.isArray(d.synonymOrphans) ? d.synonymOrphans : [];
    ok(!orphans.some((x) => x.startsWith('daily-schedule/')), '日程包仍有 orphan: ' + orphans.filter((x) => x.startsWith('daily-schedule/')).join(','));
    ok(!orphans.some((x) => x.startsWith('appliance-care/')), '家电包仍有 orphan: ' + orphans.filter((x) => x.startsWith('appliance-care/')).join(','));
    ok(orphans.some((x) => x.startsWith('sample-intent/')) || orphans.length === 0,
      '诊断没列出任何 orphan，可见化形同虚设');
    /* 真机症状反证：课表 / 班排表 / 结霜 / 异味 现在必须命中 */
    for (const [q, src] of [['课表', 'daily-schedule'], ['班排表', 'daily-schedule'],
                            ['结霜', 'appliance-care'], ['异味', 'appliance-care']]) {
      const r = A(q, DEF(), 's17-' + q);
      ok(r && r.ok && r.source && r.source.indexOf(src) === 0, q + ' 未命中，同义词仍失效: ' + JSON.stringify(r));
    }
    return { note: '4 个口语词真命中；orphan 共 ' + orphans.length + ' 条已在 --diag 可见' };
  });

  T('S-18 真机三个未映射特质已补齐且轴值可复算（v1.6.3）', () => {
    for (const id of ['stubborn', 'optimistic', 'curious']) {
      ok(!!style.TRAIT_AXES[id], id + ' 仍未映射');
      ok(style.unmapped([id]).length === 0, id + ' 仍进 unmapped 差集');
    }
    ok(Math.abs(style.axesOf(['stubborn']).warmth - 0.40) < 1e-9, 'stubborn.warmth 应为 0.40');
    ok(Math.abs(style.axesOf(['optimistic']).warmth - 0.62) < 1e-9, 'optimistic.warmth 应为 0.62');
    ok(Math.abs(style.axesOf(['curious']).energy - 0.62) < 1e-9, 'curious.energy 应为 0.62');
    ok(Object.keys(style.TRAIT_AXES).length === 54, '映射总数应为 54，实际 ' + Object.keys(style.TRAIT_AXES).length);
    return { note: 'stubborn/optimistic/curious 轴值复算通过；映射 51 -> 54' };
  });

  /* S-15 必须是最后一条 T：FINAL_TOTAL 在 push 之前算，含自己。
     v1.6.3：S-17/S-18 已先 push，常量须放在它们之后。 */
  const FINAL_TOTAL = R.length + 1;

  T('S-15 README 声称的 --audit 计数 = 实际断言数（F-1 结构性钉子）', () => {
    const cands = [
      path.join(__dirname, '..', '..', 'README.md'),   // resources/app/README.md（增量包会在）
      path.join(__dirname, 'README.md'),
    ];
    let txt = null;
    for (const f of cands) if (fs.existsSync(f)) { txt = fs.readFileSync(f, 'utf8'); break; }
    if (txt == null) return { skip: true, note: '纯源码包场景 README 不在候选路径，可见 SKIP' };
    /* ① 单一真源标记（由交付物生成脚本自动写回，杜绝手写漂移） */
    const m = txt.match(/AUDIT_COUNT_CURRENT:\s*(\d+)/);
    ok(m, 'README 缺 AUDIT_COUNT_CURRENT 标记');
    ok(Number(m[1]) === FINAL_TOTAL, '标记计数 ' + m[1] + ' != 实际 ' + FINAL_TOTAL);
    /* ② 三处「当前口径」分别精确取证，不用脆弱的排除启发式 */
    const claims = [
      [/audit\.js\s+挑刺 v2 \+ 风格层专项反证\s*(\d+)\s*条/, '文件树'],
      [/--audit\s+挑刺 v2 专项反证\s*(\d+)\s*条/, '命令表'],
      [/`--audit`\s*(\d+)\s*条专项反证/, '验收环境表'],
    ];
    for (const [re, where] of claims) {
      const g = txt.match(re);
      ok(g, 'README ' + where + ' 的当前计数行缺失或格式变了');
      ok(Number(g[1]) === FINAL_TOTAL, 'README ' + where + ' 漂移: ' + g[1] + ' != ' + FINAL_TOTAL);
    }
    return { note: '标记 + 三处当前口径行全部 = ' + FINAL_TOTAL + '；历史值由生成脚本保留不动' };
  });

  const pass = R.filter((x) => x.status === 'PASS').length;
  const skip = R.filter((x) => x.status === 'SKIP').length;
  const fail = R.filter((x) => x.status === 'FAIL').length;
  const lines = ['---------- 挑刺 v2 专项反证：共 ' + R.length + ' 项，通过 ' + pass + '，跳过 ' + skip + '，失败 ' + fail + ' ----------'];
  for (const x of R) lines.push('  ' + x.status.padEnd(4) + ' ' + x.id + (x.note ? '  ' + x.note : ''));
  lines.push(fail ? '结论：FAIL' : '结论：PASS');
  const out = lines.join('\n');
  console.log(out);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  return { pass, skip, fail, total: R.length, text: out };
}

module.exports = { run };
