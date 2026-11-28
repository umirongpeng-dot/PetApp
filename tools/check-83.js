#!/usr/bin/env node
'use strict';
/**
 * v0.8.3 部署验收 · 行为断言优先
 *   node tools/check-83.js --deployed
 * 未打补丁目录跑 --deployed 必须 FAIL 且 exit=1（反证由 e2e 驱动）。
 */
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const A = process.argv.slice(2);
const DEPLOYED = A.includes('--deployed');

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[check-83] 未找到 app 根目录'); process.exit(1);
}
const ROOT = appRoot();
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };
let PASS = 0, FAIL = 0;
const ok = (n, c, d) => { if (c) { PASS++; console.log('  PASS ' + n); } else { FAIL++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chk83-'));
// 防验收脚本自己挂住（stub server / hang 连接）：40s 硬退出，不假装全绿。
const GUARD = setTimeout(() => { console.error('CHECK-83: TIMEOUT（stub 链路未收束）'); process.exit(1); }, 40000);

console.log('CHECK-83 ' + (DEPLOYED ? '[deployed]' : '[dev]') + ' root=' + ROOT);

/* ── 1. 新模块真 require ─────────────────────────────────────────── */
let MB = null, BG = null, SE = null, HB = null;
try {
  MB = require(path.join(ROOT, 'brain/metaBase.js'));
  BG = require(path.join(ROOT, 'brain/brainGrowth.js'));
  SE = require(path.join(ROOT, 'brain/subEmotions.js'));
  HB = require(path.join(ROOT, 'brain/heartbeat.js'));
  ok('B1 四个新模块可加载', true);
} catch (e) { ok('B1 四个新模块可加载', false, String(e && e.message)); }

/* ── 2. 冻结基表 + 全库映射 + 矛盾图 ─────────────────────────────── */
if (MB) {
  ok('B2 基表冻结且正交（16 项）', MB.META_BASE.length === 16 && Object.isFrozen(MB.META_BASE));
  const ids = ['talkative', 'taciturn', 'optimistic', 'pessimistic', 'warm', 'aloof',
    'forgiving', 'vindictive', '心胸狭窄', 'curious', 'humorous', 'patient', 'zz_unknown_trait'];
  const m = MB.mapFrom(ids);
  const hasPair = (a, b) => m.conflicts.some((c) =>
    (c[0] === a && c[1] === b) || (c[1] === a && c[0] === b));
  ok('B3 全库可寻址（含未命中项）', m.count === ids.length && m.rows.length === ids.length);
  ok('B4 反义对落同一基轴且极性相反', (() => {
    const a = m.rows.find((r) => r.id === 'talkative'), b = m.rows.find((r) => r.id === 'taciturn');
    return a && b && a.base === b.base && a.polarity * b.polarity < 0;
  })());
  ok('B5 矛盾图按基轴生成（O(n) 而非 O(n²) 手判）', m.conflicts.some((c) => c[2] === 'talk'));
  ok('B6 跨轴可共存（既记仇又豁达）', !hasPair('forgiving', 'vindictive'),
    JSON.stringify(m.conflicts.filter((c) => c[0] === 'forgiving' || c[1] === 'forgiving')));
  ok('B6b 同轴反义互斥（乐观 vs 悲观）', hasPair('optimistic', 'pessimistic') || hasPair('pessimistic', 'optimistic'),
    JSON.stringify(m.conflicts.filter((c) => c[2] === 'warmth')));
  ok('B7 未命中项仍可寻址（none/weak）', m.rows.find((r) => r.id === 'zz_unknown_trait').base === 'none');
  const W = Object.fromEntries(MB.BASE_IDS.map((b) => [b, 0.5]));
  const f = MB.fold(m.rows, W);
  ok('B8 轴折叠输出有界', Object.values(f).every((v) => Number.isFinite(v) && Math.abs(v) <= 3));
  const d = tmp();
  const w = MB.writeAssets(d, ids, { now: Date.now(), brainId: 'b1', source: 'code' });
  ok('B9 静态表落盘带版本且运行期只读', fs.existsSync(w.file) && w.payload.meta.basedOn === 'frozen-META_BASE-v1');
  ok('B10 基不随换脑变', JSON.stringify(MB.META_BASE.map((b) => b.id)) === JSON.stringify(w.payload.base.map((b) => b.id)));
}

/* ── 3. δ 赋权契约：真跑校验 + 幅度上限 ──────────────────────────── */
if (BG) {
  ok('C1 g0 冻结基准 = 0.5', Object.values(BG.defaults()).every((v) => v === 0.5));
  const good = BG.validateDelta({ delta: { positivity: 0.05, warmth: -0.05 } });
  ok('C2 合法 δ 通过', good.ok === true && good.delta.positivity === 0.05);
  const bad = BG.validateDelta({ delta: { positivity: 0.9 } });
  ok('C3 超幅「直接拒」不是钳制', bad.ok === false && !('positivity' in bad.delta), bad.reason);
  ok('C4 非基表 id 拒', BG.validateDelta({ delta: { nope: 0.1 } }).ok === false);
  ok('C5 全零输出拒（逐条等同什么都没发生）', BG.validateDelta({ delta: {} }).ok === false);
  ok('C6 非法 JSON 结构拒', BG.validateDelta('not-json').ok === false);
  const W = BG.applyDelta(BG.G0, { positivity: 0.2, warmth: -0.2 });
  ok('C7 W 有界且不越护栏', W.positivity <= BG.W_MAX && W.warmth >= BG.W_MIN && W.calm === 0.5);
  ok('C8 派生 ε 相对母特质、不双计', BG.deriveEpsilon(W, 'positivity', 0.1) > W.positivity
    && BG.deriveEpsilon(W, 'positivity', 0.9) === W.positivity);
  ok('C9 端点白名单（非本地必拒）', !BG.LOCAL_ONLY.test('https://api.deepseek.com/v1/chat'));
  ok('C10 本地端点放行', BG.LOCAL_ONLY.test('http://127.0.0.1:8090/v1/chat/completions'));
}

/* ── 4. 五态降级 + 有模型 stub 真跑 ─────────────────────────────── */
if (BG) {
  const d = tmp();
  // 先造一份 template 基准
  const base = BG.load(d);
  ok('D1 默认 template（模型贡献度 0）', base.meta.source === 'template' && Object.keys(base.delta).length === 0);
  const leg = BG.assetLedger(d, d);
  ok('D2 资产台账把「贡献度」变成数字', Number.isFinite(leg.modelContribution) && leg.modelContribution === 0);

  const server = http.createServer((req, res) => {
    let buf = ''; req.on('data', (c) => { buf += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'local-4b-stub', version: 'v1',
        delta: { positivity: 0.05, warmth: -0.05 }, derivedEps: { d_optimistic_01: 0.08 } }));
    });
  });
  server.listen(0, '127.0.0.1', async () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions';
    const r1 = await BG.regrow({ dir: d, enable: true, url, brainId: 'b1', now: Date.now() });
    ok('D3 有模型 stub → 真跑成功 source:model', r1.changed === true && r1.source === 'model', JSON.stringify(r1.reason));
    ok('D4 modelMeta 完整（brainId/version/promptHash/basedOn）',
      !!r1.meta && r1.meta.brainId === 'b1' && !!r1.meta.version && !!r1.meta.promptHash && r1.meta.basedOn === 'G0');
    ok('D5 δ 真的改变 W（g0 只作参考）', r1.W.positivity > BG.G0.positivity && r1.W.warmth < BG.G0.warmth);
    ok('D6 落盘可重放', BG.load(d).meta.source === 'model');
    const leg2 = BG.assetLedger(d, d);
    ok('D7 台账贡献度 > 0', leg2.contributed >= 1 && leg2.modelContribution > 0, JSON.stringify(leg2.contributed));

    // 五态：未启用 / 无端点 / 超时 / 非法 JSON / 全零 → 逐条等同「什么都没发生」
    const snapshot = fs.readFileSync(path.join(d, BG.GROWTH_FILE), 'utf8');
    const cases = [
      ['未启用', { dir: d, enable: false, url }],
      ['无本地端点', { dir: d, enable: true }],
      ['非本地端点', { dir: d, enable: true, url: 'https://api.example.com/x' }],
    ];
    for (const [name, o] of cases) {
      const r = await BG.regrow(Object.assign({ brainId: 'b1' }, o));
      const r2 = fs.readFileSync(path.join(d, BG.GROWTH_FILE), 'utf8');
      ok('D8 五态·' + name + ' 逐条等同什么都没发生',
        r.changed === false && r.untouched === true && r2 === snapshot, r.reason);
    }
    // 非法 JSON / 全零 / 超时（hang 不响应）：另起一个 server，避免 localhost 竞态
    const badServer = http.createServer((req, res) => {
      let buf = ''; req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        if (req.url.includes('hang')) return;   // 故意不响应 → 触发客户端超时
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(req.url.includes('zero') ? JSON.stringify({ delta: {} }) : 'NOT JSON');
      });
    });
    badServer.listen(0, '127.0.0.1', async () => {
      const bport = badServer.address().port;
      const base = 'http://127.0.0.1:' + bport + '/x';
      for (const [name, suffix, extra] of [
        ['非法 JSON', '', {}], ['全零输出', '?zero=1', {}],
        ['超时', '?hang=1', { timeoutMs: 60 }],
      ]) {
        const r = await BG.regrow(Object.assign({ dir: d, enable: true, brainId: 'b1', url: base + suffix }, extra));
        const r2 = fs.readFileSync(path.join(d, BG.GROWTH_FILE), 'utf8');
        ok('D9 五态·' + name + ' 逐条等同什么都没发生',
          r.changed === false && r.untouched === true && r2 === snapshot, r.reason);
      }
      if (badServer.closeAllConnections) badServer.closeAllConnections();
      badServer.close(); server.close(); finish();
    });
  });

  function finish() {
    /* ── 5. 子情绪二级库 ─────────────────────────────────────────── */
    if (SE) {
      const d2 = tmp();
      const hit = SE.match(-0.6, 0.72, '生气', d2);
      ok('E1 子情绪命中（二维距离）', hit.hit === true && hit.label === '被冤枉的憋屈', JSON.stringify(hit));
      const miss = SE.match(0.95, 0.95, '生气', d2);
      ok('E2 超界只留坐标+父标签、不硬凹不调模型', miss.hit === false && miss.parent === '生气');
      ok('E3 非 8 标签 parent 拒', SE.validateRow({ parent: '不存在', label: 'x', vCenter: 0, aCenter: 0, spread: 0.2 }).ok === false);
      ok('E4 元情绪不是第三层（无独立状态字段）', !('state' in hit) && !('at' in hit));
      const w = SE.writeAssets(d2, SE.TEMPLATE, { now: Date.now(), brainId: 'b1' });
      ok('E5 子情绪表带版本', w.meta.basedOn === 'PARENTS-8' && w.rows.length === 8);
    }

    /* ── 6. heartbeat 行为断言（8.2 缺口） ───────────────────────── */
    if (HB) {
      const d3 = tmp();
      ok('F1 无 heartbeat → 不判运行态', HB.inspect(d3, { now: Date.now() }).alive === false);
      HB.touch(d3, { pid: process.pid, at: Date.now(), brainId: 'b1' });
      ok('F2 活心跳 + 存活 pid → 判运行态（真跑）', HB.inspect(d3, { now: Date.now() }).alive === true);
      HB.touch(d3, { pid: process.pid, at: Date.now() - HB.TTL_MS - 1000 });
      const stale = HB.inspect(d3, { now: Date.now() });
      ok('F3 陈旧心跳自然过期并清理（崩溃不残留）', stale.alive === false && !fs.existsSync(HB.fileOf(d3)));
      HB.touch(d3, { pid: 99999999, at: Date.now() });
      ok('F4 pid 不存在 → 不判运行态', HB.inspect(d3, { now: Date.now() }).alive === false);
      ok('F5 TTL = 30s', HB.TTL_MS === 30000);
    }

    /* ── 7. 部署落点（--deployed 才要求） ───────────────────────── */
    if (DEPLOYED) {
      const main = read('main.js'), pre = read('preload.js'), mig = read('tools/migrate-data.js');
      ok('G1 四模块已装配到 main.js', ['metaBase83', 'brainGrowth83', 'subEmotions83', 'heartbeat83']
        .every((k) => main.includes(k)));
      ok('G2 brainId 有生产写入点（不再是只读）', /config\.brainId = 'b_'/.test(main) && /saveConfig\(\)/.test(main));
      ok('G3 heartbeat 有生产写入点（5s tick）', /heartbeat83\.touch/.test(main) && /setInterval\(\(\) => \{/.test(main));
      ok('G4 opt:brain:status / regrow 已注册', /opt:brain:status/.test(main) && /opt:brain:regrow/.test(main));
      ok('G5 preload 已暴露', /brainStatus/.test(pre) && /brainRegrow/.test(pre));
      ok('G6 migrate 已接 heartbeat 消费端且旧锁变量已移除',
        /HB83\.inspect/.test(mig) && !/const LOCK82/.test(mig));
      ok('G7 E2 已是行为断言（不再是字符串断言）', /HB\.inspect\(hd/.test(read('tools/check-82.js')));
      ok('G8 M.about 口径统一为 null', /x\.M\.about == null \? null/.test(read('brain/animHistory.js')));
      ok('G9 unknown 旧账无版本继承', /rid === 'unknown'/.test(read('brain/relations.js')));
      ok('G10 derived 旧 note 已更正', /出厂\/换脑一次固化/.test(read('brain/derived.js')));
      ok('G11 冻结项未触碰', !/contextSolidif|固化进符号状态/.test(main));
      ok('G12 黑白灰硬边界未软化', /blocked/.test(read('brain/gate.js')));
      ok('G13 readV2M 仍是唯一出口（未被 8.3 改回二维）', /readV2M\.read\(\{/.test(main));
      ok('G14 四个新模块在部署目录实存',
        ['metaBase.js', 'brainGrowth.js', 'subEmotions.js', 'heartbeat.js']
          .every((f) => fs.existsSync(path.join(ROOT, 'brain', f))));
    }

    if (DEPLOYED) {
      const cp = require('child_process');
      for (const [s, label] of [['check-82.js', 'H1 check-82'], ['check-81.js', 'H2 check-81'],
        ['check-update.js', 'H3 check-update']]) {
        if (!fs.existsSync(path.join(ROOT, 'tools', s))) continue;
        const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools', s), '--deployed'],
          { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
        ok(label + ' 未受 8.3 影响', r.status === 0,
          'exit=' + r.status + ' tail=' + String(r.stdout || '').trim().split('\n').pop().slice(0, 110));
      }
    }

    clearTimeout(GUARD);
    console.log('CHECK-83: ' + PASS + ' PASS / ' + FAIL + ' FAIL  ' + (DEPLOYED ? '[deployed]' : '[dev]'));
    process.exit(FAIL > 0 ? 1 : 0);
  }
} else {
  console.log('CHECK-83: ' + PASS + ' PASS / ' + FAIL + ' FAIL  [模块缺失，提前结束]');
  process.exit(1);
}
