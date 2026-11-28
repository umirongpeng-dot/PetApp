'use strict';
/**
 * 记忆库修订 v0.6.1 · 追加回归（由 verify-offline.js 在执行段前加载一行）
 * ------------------------------------------------------------
 * 覆盖 WorkBuddy 回执的 3 个真问题 + 顺手修的口径：
 *   ① consistencyCheck 真填 diffs（id 差集），且只读不修复、不假红
 *   ② 备份刷新（静态 + 由 stress-memory-fix.js 做真实场景）
 *   ③ callLocal 入口 LOCAL_ONLY 守卫（真 monkey-patch http.request 计数）
 *   · valid_from/to 整数 fuzz / 嵌套数值不进 proposal
 *   · 静态：导出行不动（保护后续扩展模块锚点）/ --no-reproof
 */
const os = require('node:os');
const http = require('node:http');

module.exports = function (add, B, SRC, ROOT, assert, fs, path) {
  const G = '记忆库修订 v0.6.1';
  const sem = B('memory_semantics');
  const { Memory } = B('memory');
  const NOW = 1700000000000;

  function mk() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memfix-'));
    const m = new Memory({
      dir, indexDir: path.join(dir, 'index'), diaryDir: path.join(dir, 'diary'),
      now: () => NOW,
    });
    return { m, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }
  function good(over) {
    return Object.assign({
      op: 'consolidate', kind: 'fact', source: 'agent', text: '主人喜欢雨天散步',
      importance: '中', parentIds: ['e1'], evidenceIds: ['e1'], canonicalId: 'c1',
      valid_from: null, valid_to: null,
      modelMeta: { model: 'template', version: sem.SCHEMA_VERSION, promptHash: sem.PROMPT_HASH },
    }, over || {});
  }
  function mdFiles(m, kind) {
    const dir = path.join(m.indexDir, m.indexKinds[kind] || kind);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((x) => /\.md$/.test(x)).map((x) => path.join(dir, x));
  }

  // ══ ① 一致性校验 ══
  add(G, '干净实例上 consistencyCheck ok=true 且真有 compared 明细', () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '一条事实', kind: 'fact', source: 'host', at: NOW });
      m.syncIndexSnapshot();
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, true, JSON.stringify(r.diffs));
      assert.ok(Array.isArray(r.diffs) && r.diffs.length === 0);
      assert.ok(r.compared.length >= 2, '必须真比对过投影型两类');
      assert.ok(r.compared.some((c) => c.kind === 'active'));
      assert.ok(r.compared.some((c) => c.kind === 'forgetting'));
      assert.ok(Array.isArray(r.excluded) && r.excluded.includes('auditOnly'));
      assert.ok(r.events >= 1);
    } finally { cleanup(); }
  });

  add(G, '人为删掉一行投影表格 → ok=false 且 diffs 真的被填充', () => {
    const { m, cleanup } = mk();
    try {
      for (let i = 0; i < 3; i++) m.addEvent({ text: '事实 ' + i, kind: 'fact', source: 'host', at: NOW + i });
      m.syncIndexSnapshot();
      const before = sem.consistencyCheck(m);
      assert.equal(before.ok, true, JSON.stringify(before.diffs));

      const files = mdFiles(m, 'active');
      assert.ok(files.length >= 1, '投影表格应已生成');
      const f = files[0];
      const txt = fs.readFileSync(f, 'utf8');
      const lines = txt.split('\n');
      const idx = lines.findIndex((l) => /^\|.*\|/.test(l) && !/编号/.test(l) && !/^---/.test(l.trim()) && !/^\|---/.test(l));
      assert.ok(idx > 0, '应能定位一条数据行，实际行数 ' + lines.length);
      lines.splice(idx, 1);
      fs.writeFileSync(f, lines.join('\n'), 'utf8');

      const after = sem.consistencyCheck(m);
      assert.equal(after.ok, false, '空壳实现会恒真，这里必须报差异');
      assert.ok(after.diffs.length > 0, 'diffs 必须被填充');
      assert.match(after.diffs.join(' '), /active|缺/);
    } finally { cleanup(); }
  });

  add(G, '只读：一致性校验不修复、不写回二级库', () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '事实', kind: 'fact', source: 'host', at: NOW });
      m.syncIndexSnapshot();
      const f = mdFiles(m, 'active')[0];
      const orig = fs.readFileSync(f, 'utf8');
      const lines = orig.split('\n');
      const idx = lines.findIndex((l) => /^\|.*\|/.test(l) && !/编号/.test(l) && !/^\|---/.test(l));
      if (idx > 0) { lines.splice(idx, 1); fs.writeFileSync(f, lines.join('\n'), 'utf8'); }
      const broken = fs.readFileSync(f, 'utf8');
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, false);
      assert.equal(fs.readFileSync(f, 'utf8'), broken, '不得自动修复');
    } finally { cleanup(); }
  });

  add(G, '排除 dialogue / auditOnly：它们不参与相等断言，不制造假红', () => {
    const { m, cleanup } = mk();
    try {
      // 对话事件与审计留痕都不进投影表格；若拿它们硬比必然假红
      m.addEvent({ text: '对话', kind: 'dialogue', source: 'host', at: NOW, meta: { dialogue: true } });
      m.addEvent({ text: '梦境留痕', kind: 'dream', source: 'dream', at: NOW,
        meta: { auditOnly: true, auditKey: 'k1' } });
      m.syncIndexSnapshot();
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, true, JSON.stringify(r.diffs));
      assert.ok(r.excluded.includes('dialogue') && r.excluded.includes('auditOnly'));
    } finally { cleanup(); }
  });

  add(G, 'diary 单向缺失：有非审计日记事件却零块 → 报差异', () => {
    const { m, cleanup } = mk();
    try {
      m.addEvent({ text: '【日记】今天还行', kind: 'fact', source: 'journal', at: NOW,
        meta: { provenance: 'reflux', parentIds: [] } });
      m.syncIndexSnapshot();
      // 强行清空 diary 目录的块（保留文件头，没有 ## 块）
      const dir = path.join(m.indexDir, m.indexKinds.diary);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of fs.readdirSync(dir).filter((x) => /\.md$/.test(x))) {
        fs.writeFileSync(path.join(dir, f), '# 日记\n\n> 无块\n', 'utf8');
      }
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, false, '单向缺失必须报差异');
      assert.match(r.diffs.join(' '), /diary/);
    } finally { cleanup(); }
  });

  add(G, '二级库未生成时不假红（不拿生产里不存在的对象比对）', () => {
    const { m, dir, cleanup } = mk();
    try {
      fs.rmSync(path.join(m.indexDir, m.indexKinds.active), { recursive: true, force: true });
      fs.rmSync(path.join(m.indexDir, m.indexKinds.forgetting), { recursive: true, force: true });
      const r = sem.consistencyCheck(m);
      assert.equal(r.ok, true, JSON.stringify(r.diffs));
      assert.equal(r.indexBlocks.active, null);
    } finally { cleanup(); }
  });

  // ══ ② callLocal 白名单双保险 ══
  add(G, 'callLocal 直调非本地 URL 被拒，且 0 次真实请求', async () => {
    const orig = http.request;
    let calls = 0;
    http.request = function () { calls++; return { on() {}, write() {}, end() {}, destroy() {} }; };
    try {
      const r = await sem.callLocal({ url: 'https://api.deepseek.com/v1/chat/completions', model: 'x', timeout: 50 }, 'p', 50);
      assert.equal(r, null);
      assert.equal(calls, 0, '守卫必须在 http.request 之前拦住');
    } finally { http.request = orig; }
  });

  add(G, 'callLocal 直调畸形 / 空 url 也不发请求', async () => {
    const orig = http.request;
    let calls = 0;
    http.request = function () { calls++; return { on() {}, write() {}, end() {}, destroy() {} }; };
    try {
      for (const d of [null, {}, { url: '' }, { url: 'file:///etc/passwd' }, { url: 'http://127.0.0.1' }]) {
        assert.equal(await sem.callLocal(d, 'p', 50), null);
      }
      assert.equal(calls, 0);
    } finally { http.request = orig; }
  });

  add(G, '正常本地端点仍可用（回归不破坏五态直调路径）', async () => {
    const srv = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => { b += c; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '[]' } }] }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const url = 'http://127.0.0.1:' + srv.address().port + '/v1/chat/completions';
      const d = sem.detect({ enabled: true, url });
      assert.equal(d.available, true);
      const r = await sem.callLocal(d, 'p', 2000);
      assert.deepStrictEqual(r, [], '本地路径必须仍通');
    } finally { srv.close(); }
  });

  // ══ 顺手修：时序字段 / 嵌套数值 ══
  add(G, 'valid_from/to 整数 fuzz：Number() 漏洞全部被拒', () => {
    for (const v of ['', true, false, '1e3', '1700000000000', 1.5, NaN, Infinity, -1, [], {}, 2 ** 54]) {
      const a = sem.validateProposal(good({ valid_from: v }));
      const b = sem.validateProposal(good({ valid_to: v }));
      assert.equal(a.ok, false, 'valid_from 竟放行 ' + String(v));
      assert.equal(b.ok, false, 'valid_to 竟放行 ' + String(v));
    }
  });
  add(G, '合法整数时间戳与 null 仍通过，且 from<=to 校验在位', () => {
    assert.equal(sem.validateProposal(good({ valid_from: 10, valid_to: 20 })).ok, true);
    assert.equal(sem.validateProposal(good({ valid_from: null, valid_to: null })).ok, true);
    assert.equal(sem.validateProposal(good({ valid_from: 20, valid_to: 10 })).ok, false);
    const v = sem.validateProposal(good({ valid_from: 10, valid_to: 20 }));
    assert.equal(v.proposal.valid_from, 10);
    assert.equal(v.proposal.valid_to, 20);
  });
  add(G, '禁数值：顶层拒 + 输出白名单剥离嵌套数值（两道防线都锁住）', () => {
    assert.equal(sem.validateProposal(good({ initWeight: 0.7 })).ok, false);
    const v = sem.validateProposal(good({
      nested: { initWeight: 0.7, threshold: 9 },
      parentIds: [{ score: 1 }, 'e1'],
      conflictTags: [{ valence: -1 }],
    }));
    assert.equal(v.ok, true, v.reason);
    const s = JSON.stringify(v.proposal);
    assert.ok(!/initWeight|threshold|score|valence/.test(s), '嵌套数值不得落盘：' + s);
    assert.ok(!('nested' in v.proposal), '未登记字段不得落盘');
  });

  // ══ 静态：保护既有补丁链 ══
  add(G, '静态：导出清单兼容「已装 / 未装三档位」两种形态', () => {
    const src = SRC('brain/memory_semantics.js');
    // 一度写成「必须含原行」，结果在已装 v0.7.0 的目录里恒假：v0.7.0 本来
    // 就把那行扩成了 setTierGate 版本。又是拿生产里不存在的对象造断言。
    assert.ok(src.includes('callLocal,') || src.includes('callLocal\n'),
      'callLocal 必须仍在导出清单里（五态回归直调依赖）');
    if (/function setTierGate\(fn\)/.test(src)) {
      assert.ok(src.includes('detect, setTierGate, setFailureHandler,'),
        '已装三档位时，其导出补丁必须原样保留');
    } else {
      assert.ok(src.includes('  validateProposal, commitApproved, detect, callLocal,'),
        '未装三档位时，原行必须保持（它是 v0.7.0 导出补丁的锚点）');
    }
  });
  add(G, '静态：v0.6.0 备份脚本已支持刷新', () => {
    const s = SRC('tools/apply-memory-patch.js');
    assert.ok(s.includes('function backup(f, force)'), 'backup 仍是无条件 !existsSync');
    assert.ok(s.includes('const refresh = changed > 0'));
    assert.ok(!/if \(!fs\.existsSync\(b\) && !DRY\) fs\.copyFileSync/.test(s));
  });
  add(G, '静态：check-memory 第 5 段已断递归', () => {
    const s = SRC('tools/check-memory.js');
    assert.ok(s.includes('--no-reproof'));
    assert.ok(s.includes("if (!process.argv.includes('--no-reproof'))"));
  });
  add(G, '静态：修订不碰 P5 冻结项 / 在线链', () => {
    const src = SRC('brain/memory_semantics.js');
    assert.doesNotMatch(src, /history\.slice|contextFor\(|chat:send/);
    assert.match(src, /P5（上下文固化/);
  });
};
