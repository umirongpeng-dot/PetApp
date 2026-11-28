'use strict';
/**
 * 记忆库 P0+P1 追加回归（由 verify-offline.js 在执行段前加载一行）
 * 覆盖：代码校验层 / 本地端点白名单 / 有模型-无模型-超时-非法JSON-全零
 *       五态 / 审计事件不进运行态 / 血缘并集 / 回补幂等 / 提案不进 recall。
 *
 * 设计纪律：所有失败路径必须逐条等同「什么都没发生」，不许污染已有状态。
 */
const os = require('node:os');
const http = require('node:http');

module.exports = function (add, B, SRC, ROOT, assert, fs, path) {
  const G = '记忆库 P0+P1 离线语义层';
  const sem = B('memory_semantics');
  const { Memory } = B('memory');
  const NOW = 1700000000000;

  function mk() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petsem-'));
    const m = new Memory({
      dir,
      indexDir: path.join(dir, 'index'),
      diaryDir: path.join(dir, 'diary'),
      now: () => NOW,
    });
    return { m, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }
  function good(over) {
    return Object.assign({
      op: 'consolidate', kind: 'fact', source: 'agent',
      text: '主人提到过喜欢雨天散步', importance: '中',
      parentIds: ['e1'], evidenceIds: ['e1'],
      canonicalId: 'c-rain', conflictTags: [],
      valid_from: null, valid_to: null,
      modelMeta: { model: 'template', version: sem.SCHEMA_VERSION, promptHash: sem.PROMPT_HASH },
    }, over || {});
  }

  // ── Tier 2 校验层 ──
  add(G, '合法提案通过校验', () => {
    const v = sem.validateProposal(good());
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.proposal.importance, '中');
    assert.equal(v.proposal.text, '主人提到过喜欢雨天散步');
  });
  add(G, '模型写数值一律拒绝（量化归代码）', () => {
    for (const k of ['initWeight', 'halfLife', 'threshold', 'valence', 'score']) {
      const v = sem.validateProposal(good({ [k]: 0.7 }));
      assert.equal(v.ok, false, k + ' 竟被放行');
      assert.match(v.reason, /不得写数值/);
    }
  });
  add(G, 'op / kind / source / importance 封闭枚举', () => {
    assert.equal(sem.validateProposal(good({ op: 'rewrite' })).ok, false);
    assert.equal(sem.validateProposal(good({ kind: 'dream' })).ok, false);
    assert.equal(sem.validateProposal(good({ source: 'journal' })).ok, false);
    assert.equal(sem.validateProposal(good({ importance: 0.8 })).ok, false);
  });
  add(G, '血缘 / 证据必须是数组', () => {
    assert.equal(sem.validateProposal(good({ parentIds: 'e1' })).ok, false);
    assert.equal(sem.validateProposal(good({ evidenceIds: null })).ok, false);
  });
  add(G, '时序字段校验 from<=to、非负整数时间戳', () => {
    assert.equal(sem.validateProposal(good({ valid_from: 20, valid_to: 10 })).ok, false);
    assert.equal(sem.validateProposal(good({ valid_from: -1 })).ok, false);
    assert.equal(sem.validateProposal(good({ valid_from: 10, valid_to: 20 })).ok, true);
  });
  add(G, 'modelMeta 带版本才可留痕', () => {
    assert.equal(sem.validateProposal(good({ modelMeta: { model: 'x' } })).ok, false);
  });
  add(G, '文本清洗：控制字符/换行/超长截断', () => {
    const v = sem.validateProposal(good({ text: 'a\n\u0001b' + 'x'.repeat(300) }));
    assert.equal(v.ok, true);
    assert.equal(v.proposal.text.indexOf('\n'), -1);
    assert.ok(v.proposal.text.length <= sem.MAX_TEXT);
  });

  // ── 本地端点白名单（不耗付费 token 的硬保证）──
  add(G, '默认关闭，纯模板降级', () => {
    const d = sem.detect({ enabled: false });
    assert.equal(d.available, false);
    assert.match(d.reason, /未启用/);
  });
  add(G, '非本地 URL 一律拒绝，绝不发到付费 API', () => {
    for (const u of ['https://api.deepseek.com/v1/chat/completions',
      'http://10.0.0.9:8090/v1', 'http://example.com/']) {
      const d = sem.detect({ enabled: true, url: u });
      assert.equal(d.available, false, u + ' 竟被放行');
      assert.match(d.reason, /仅允许本地端点/);
    }
    assert.equal(sem.detect({ enabled: true, url: 'http://127.0.0.1:8090/v1/chat/completions' }).available, true);
    assert.equal(sem.detect({ enabled: true, url: 'http://localhost:11434/v1/chat/completions' }).available, true);
  });

  // ── 五态 fuzz：正常 / 非法 JSON / 全零 / 超时 / 服务不可达 ──
  function serve(handler) {
    return new Promise((resolve) => {
      const s = http.createServer(handler);
      s.listen(0, '127.0.0.1', () => resolve({ s, url: 'http://127.0.0.1:' + s.address().port + '/v1/chat/completions' }));
    });
  }
  add(G, '本地模型正常返回结构化提案', async () => {
    const h = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify([good({ text: '模型归并出的看法' })]) } }] }));
    });
    try {
      const d = sem.detect({ enabled: true, url: h.url });
      const raw = await sem.callLocal(d, 'prompt', 2000);
      assert.ok(Array.isArray(raw) && raw.length === 1);
      assert.equal(sem.validateProposal(raw[0]).ok, true);
    } finally { h.s.close(); }
  });
  add(G, '非法 JSON / 空 content 静默降级（不抛）', async () => {
    const h = await serve((_req, res) => { res.writeHead(200); res.end('not json at all'); });
    try {
      const d = sem.detect({ enabled: true, url: h.url });
      assert.equal(await sem.callLocal(d, 'p', 2000), null);
    } finally { h.s.close(); }
  });
  add(G, '全零输出降级为「什么都没发生」', async () => {
    const h = await serve((_req, res) => {
      res.writeHead(200); res.end(JSON.stringify({ choices: [{ message: { content: '[]' } }] }));
    });
    const { m, cleanup } = mk();
    try {
      const d = sem.detect({ enabled: true, url: h.url });
      const before = m.state.active.length;
      const r = await sem.runOfflineSemantics(m, { now: NOW, enabled: true, url: h.url, timeout: 2000 });
      assert.equal(r.ok, true);
      assert.equal(r.committed, 0);
      assert.equal(m.state.active.length, before, 'active 被污染');
    } finally { h.s.close(); cleanup(); }
  });
  add(G, '超时静默降级，不阻塞、不污染状态', async () => {
    const h = await serve(() => {}); // 永不响应
    const { m, cleanup } = mk();
    try {
      const before = m.state.active.length;
      const r = await sem.runOfflineSemantics(m, { now: NOW, enabled: true, url: h.url, timeout: 120 });
      assert.equal(r.ok, true);
      assert.equal(r.committed, 0);
      assert.equal(m.state.active.length, before);
      assert.equal(r.degraded, false); // 端点可用但超时 → 模板降级，不算「未启用」
    } finally { h.s.close(); cleanup(); }
  });
  add(G, '服务不可达静默降级', async () => {
    const { m, cleanup } = mk();
    try {
      const r = await sem.runOfflineSemantics(m, {
        now: NOW, enabled: true, url: 'http://127.0.0.1:1/v1/chat/completions', timeout: 300,
      });
      assert.equal(r.ok, true);
      assert.equal(r.committed, 0);
    } finally { cleanup(); }
  });

  // ── 流水线骨架：只产提案、不 commit、写预览 ──
  add(G, '模板降级产出结构化提案，血缘与证据齐全', async () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '主人喜欢雨天散步', kind: 'fact', source: 'host', topics: ['雨天'], at: NOW });
      m.addEvent({ text: '主人又说起雨天散步很舒服', kind: 'fact', source: 'host', topics: ['雨天'], at: NOW + 1 });
      const r = await sem.runOfflineSemantics(m, { now: NOW, enabled: false });
      assert.equal(r.ok, true);
      assert.equal(r.source, 'template');
      assert.equal(r.committed, 0, 'P1 骨架默认不得 commit');
      assert.ok(r.proposals.length >= 1);
      assert.ok(r.proposals[0].parentIds.length >= 2);
      assert.ok(r.proposals[0].modelMeta.version);
    } finally { cleanup(); }
  });
  add(G, '提案只写二级库预览，绝不进 recall / active', async () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '关于雨天的话题一', kind: 'fact', source: 'host', topics: ['雨天'], at: NOW });
      m.addEvent({ text: '关于雨天的话题二', kind: 'fact', source: 'host', topics: ['雨天'], at: NOW + 1 });
      const before = m.state.active.length;
      const r = await sem.runOfflineSemantics(m, { now: NOW, enabled: false });
      assert.equal(m.state.active.length, before);
      assert.ok(r.preview && fs.existsSync(r.preview));
      const txt = fs.readFileSync(r.preview, 'utf8');
      assert.match(txt, /不进 recall/);
      assert.match(txt, /离线语义层/);
      // 预览里出现的词，recall 不该凭空多出一条
      const hits = m.recall('离线语义层 宿主审阅面', { k: 12 });
      assert.ok(Array.isArray(hits));
      assert.ok(hits.every((e) => !(e.meta && e.meta.op === 'consolidate')));
    } finally { cleanup(); }
  });
  add(G, 'commitApproved 二次校验且不传任何数值', async () => {
    const { m, cleanup } = mk();
    try {
      const captured = [];
      const orig = m.addEvent.bind(m);
      m.addEvent = (e) => { captured.push(e); return orig(e); };
      const r = sem.commitApproved(m, [good(), good({ initWeight: 9 })], []);
      assert.equal(r.committed, 1, '带数值的提案必须被拒');
      assert.equal(captured.length, 1);
      assert.equal('initWeight' in captured[0], false);
      assert.equal('halfLife' in captured[0], false);
      assert.equal(captured[0].meta.provenance, 'consolidation');
    } finally { cleanup(); }
  });
  add(G, '畸形提案逐条丢弃，整晚不空转也不污染', async () => {
    const { m, cleanup } = mk();
    try {
      const bad = [null, 42, {}, good({ op: 'x' }), good({ text: '' }), good()];
      const kept = bad.map((x) => sem.validateProposal(x)).filter((v) => v.ok);
      assert.equal(kept.length, 1);
      const before = m.state.active.length;
      const r = await sem.runOfflineSemantics(m, {
        now: NOW, enabled: false,
      });
      assert.equal(r.ok, true);
      assert.equal(m.state.active.length, before);
    } finally { cleanup(); }
  });

  // ── 审计事件：唯一副本补进总库但不进运行态 ──
  add(G, 'logMental / logDream 补审计事件，auditOnly 不进 active', () => {
    const { m, cleanup } = mk();
    try {
      sem.attach(m);
      const before = m.state.active.length;
      m.logMental({ label: '平静', valence: -0.03, sign: 0, arousal: 0.3, kind: 'topic', note: '发呆' }, '测试');
      m.logDream({ id: 'e7', text: '梦里在下雨', kind: 'fact', source: 'host' });
      assert.equal(m.state.active.length, before, '审计事件污染了 active');
      const files = fs.readdirSync(m.eventDir).filter((f) => /\.jsonl$/.test(f));
      let n = 0;
      for (const f of files) {
        for (const line of fs.readFileSync(path.join(m.eventDir, f), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.meta && e.meta.auditOnly) { n++; assert.ok(e.meta.auditKey); assert.ok(e.meta.auditBlock); }
        }
      }
      assert.ok(n >= 2, '审计事件没写进 append-only 总库');
    } finally { cleanup(); }
  });
  add(G, '审计事件不进 recall / dreamRecall', () => {
    const { m, cleanup } = mk();
    try {
      sem.attach(m);
      m.logDream({ id: 'e9', text: '梦里出现一只很特别的猫', kind: 'fact' });
      const hits = m.recall('很特别的猫', { k: 12 });
      assert.ok(hits.every((e) => !(e.meta && e.meta.auditOnly)));
      const d = m.dreamRecall({ rng: () => 0 });
      assert.ok(!d || !(d.meta && d.meta.auditOnly));
    } finally { cleanup(); }
  });
  add(G, 'rebuildFromEvents 跳过审计事件且不复活', () => {
    const { m, cleanup } = mk();
    try {
      sem.attach(m);
      m.addEvent({ text: '真实记忆：主人养了一只猫', kind: 'fact', source: 'host', at: NOW });
      m.logDream({ id: 'e11', text: '梦里猫会说话', kind: 'fact' });
      const r = m.rebuildFromEvents({ dryRun: false });
      assert.equal(r.applied, true);
      assert.ok(r.replayed >= 1, JSON.stringify(r));
      assert.ok(m.state.active.every((e) => !(e.meta && e.meta.auditOnly)));
      assert.ok(m.state.forgetting.every((e) => !(e.meta && e.meta.auditOnly)));
    } finally { cleanup(); }
  });
  add(G, '包装与回补用同一份块文本，不产生重复审计事件', () => {
    const { m, cleanup } = mk();
    try {
      sem.attach(m);
      m.logMental({ label: '平静', valence: -0.03, sign: 0, arousal: 0.3, kind: 'topic', note: '发呆' }, '测试');
      const a = sem.backfill(m);
      const b = sem.backfill(m);
      assert.equal(b.added, 0);
      let mentalEvents = 0;
      for (const f of fs.readdirSync(m.eventDir).filter((x) => /\.jsonl$/.test(x))) {
        for (const line of fs.readFileSync(path.join(m.eventDir, f), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.meta && e.meta.auditOnly && e.kind === 'mood') mentalEvents++;
        }
      }
      assert.equal(mentalEvents, 1, '同一块被补了 ' + mentalEvents + ' 次（时间戳指纹不一致）');
    } finally { cleanup(); }
  });
  add(G, '历史回补幂等：第二次 added=0', () => {
    const { m, cleanup } = mk();
    try {
      sem.attach(m);
      m.logMental({ label: '开心', valence: 0.4, sign: 1, kind: 'directed', note: '被夸' }, '测试');
      const a = sem.backfill(m);
      const b = sem.backfill(m);
      assert.ok(a.scanned >= 1, JSON.stringify(a));
      assert.equal(b.added, 0, '回补不幂等');
    } finally { cleanup(); }
  });
  add(G, '_upsertActive 合并时 parentIds 取并集（已知边界修复）', () => {
    const { m, cleanup } = mk();
    try {
      const e1 = m.addEvent({ text: '同一件日记内容', kind: 'fact', source: 'journal', at: NOW,
        meta: { parentIds: ['a', 'b'] } });
      const e2 = m.addEvent({ text: '同一件日记内容', kind: 'fact', source: 'journal', at: NOW + 1,
        meta: { parentIds: ['b', 'c'] } });
      assert.ok(e1 && e2);
      const hit = m.state.active.find((x) => x.text === '同一件日记内容');
      assert.ok(hit);
      const p = hit.meta.parentIds.map(String);
      for (const id of ['a', 'b', 'c']) assert.ok(p.includes(id), id + ' 丢了');
      assert.equal(new Set(p).size, p.length, '并集未去重');
    } finally { cleanup(); }
  });
  add(G, '一致性校验只读，不修复不写回', () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '一条事实', kind: 'fact', source: 'host', at: NOW });
      const before = fs.readdirSync(m.indexDir, { recursive: true }).length;
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, true);
      assert.ok(r.events >= 1);
      assert.equal(fs.readdirSync(m.indexDir, { recursive: true }).length, before);
    } finally { cleanup(); }
  });
  add(G, 'P5 冻结项：模块不含上下文固化 / chat 状态对齐', () => {
    const src = SRC('brain/memory_semantics.js');
    assert.doesNotMatch(src, /history\.slice|contextFor\(|chat:send|buildPrompt\s*\(.*askVerdict/);
    assert.match(src, /P5（上下文固化/);
  });
};
