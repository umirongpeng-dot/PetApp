'use strict';
/*
 * 出口 + 调度器（契约 v0.3.1 §3.3 / §3.6 / §5.7~5.10 / §12）
 * observe → respond → arbiter → after；未命中 / 硬边界 / 异常一律 ABSTAIN。
 * 零模型调用、零写盘、零网络请求。
 *
 * v1.4 修订（源码挑刺 v2）：
 *  - L3-2a/2b：ctx 用 null-proto 构造；history/session/warnings 全部
 *    去原型 + 深克隆 + 冻结；运行期钩子一律经 loader 的 vm realm 桥调用，
 *    规则再也拿不到宿主 Function，也改不到宿主 messages 数组。
 *  - L3-4：话题继承改判 hadHit（存在 H 非空规则即不继承），对齐契约 step3。
 *  - C-1/C-2：reload 扫 session 桶清悬空；selftest 不过的包 warn + 并入 skipped。
 *  - 记账 #1/#2/#5：覆盖后降级不回访全序首位；selftest 支持可选 reason；
 *    多包同 CANCEL 取字典序最小。
 */
const path = require('path');
const loader = require('./loader');
/* 诊断累积：宿主传入但未映射到轴表的特质 id，把静默零增量变成可见零（评审 P1 建议） */
const SEEN_UNMAPPED = new Set();
const normalize = require('./normalize');
const session = require('./session');
const style = require('./style');   // 阶段 2 风格层；本模块必须存在，否则整层加载失败（如实申报）

const PACKS_DIR = path.join(__dirname, 'packs');
let CURRENT = null;
let COUNTS = { loaded: 0, skipped: 0, stale: 0 };

function lenWeight(n) { return Math.max(0.5, Math.min(4, 1 + (n - 2) * 0.5)); }
function cmpStr(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }
function charLen(s) { return Array.from(String(s)).length; }
const normWord = loader.normWord;

/* 去原型 + 深克隆 + 冻结：数组仍可按索引/length 读，但断掉 constructor 链 */
function noProtoClone(v) {
  if (v == null || typeof v !== 'object') return v;
  let o;
  if (Array.isArray(v)) {
    o = v.map(noProtoClone);
  } else {
    o = Object.create(null);
    for (const k of Object.keys(v)) o[k] = noProtoClone(v[k]);
  }
  Object.setPrototypeOf(o, null);
  return Object.freeze(o);
}

function render(text, ctx) {
  let missing = false;
  const out = String(text).replace(/\{\{([A-Za-z0-9_.]+)\}\}/g, (_, k) => {
    let v;
    if (k === 'session.name') v = ctx.session.name;
    else if (k === 'session.lastTopic') v = ctx.session.lastTopic == null ? '' : ctx.session.lastTopic;
    else if (k === 'ctx.turnNo') v = String(ctx.turnNo);
    else { missing = true; return ''; }
    if (v == null || v === '') { missing = true; return ''; }
    return String(v);
  });
  // §5.9 / N-10：插值未赋值 → 该规则不进 candidates，不渲染「你叫。」
  return missing ? null : out;
}

/*
 * ctx 本体是 Object.create(null)：规则无法经 ctx.constructor.constructor
 * 取到宿主 Function。所有引用类型同样去原型并冻结。
 * ★ ctx.set 不挂在宿主 ctx 上——由 vm 桥在 vm realm 内注入，写入经
 *   writes 回传，宿主侧白名单校验后才落到 draft。
 */
function buildCtx(input, opts, n, draft, petId) {
  const ctx = Object.create(null);
  ctx.input = n.raw;
  ctx.norm = n.norm;
  ctx.isQuestion = n.isQuestion;
  ctx.isNegated = n.isNegated;          // ★ 只读软信号，框架不据此裁决
  ctx.name = n.name;
  ctx.anaphora = n.anaphora;
  ctx.topic = draft.lastTopic;
  ctx.history = noProtoClone(Array.isArray(opts.history) ? opts.history : []);
  ctx.session = Object.freeze(Object.assign(Object.create(null), draft));
  ctx.turnNo = draft.turns + 1;
  ctx.warnings = noProtoClone([]);
  ctx.petId = petId;
  return ctx;
}

function refreshCtxSession(ctx, draft) {
  ctx.session = Object.freeze(Object.assign(Object.create(null), draft));
}

/*
 * 钩子写入回传：只允许白名单字段，非法写入 → 该规则降级（不抛到全局）。
 * v1.5 / P3-1：改两阶段——先校验全部写入，再统一应用。
 * v1.4 是边校验边写，首个非法写入之前的合法写入已经落进 draft，
 * 与 §12.3「逐钩子快照 / 异常整个丢弃」的精神有一道缝。
 */
function applyWrites(writes, draft, ctx) {
  if (!Array.isArray(writes) || !writes.length) return true;
  const pending = [];
  for (const w of writes) {
    if (!Array.isArray(w) || w.length !== 2) continue;
    const field = w[0], value = w[1];
    if (typeof field !== 'string' || !session.isWritable(field)) return false;
    pending.push([field, value]);
  }
  for (const [field, value] of pending) draft[field] = value;
  if (pending.length) refreshCtxSession(ctx, draft);
  return true;
}

/* 统一钩子入口：只走 vm realm 桥，绝不直接调用规则函数 */
function hook(rule, name, args, draft, ctx) {
  if (!rule || typeof rule.__invoke !== 'function') return { ok: false, reason: 'NO-INVOKE', value: null };
  let res;
  try { res = rule.__invoke(name, args); }
  catch (e) { return { ok: false, reason: 'INVOKE-THROW', value: null }; }
  if (!res || res.ok !== true) return { ok: false, reason: res && res.reason, value: null };
  if (!applyWrites(res.writes, draft, ctx)) return { ok: false, reason: 'SESSION-WRITE-DENIED', value: null };
  return { ok: true, reason: 'OK', value: res.value };
}

function finishSession(petId, draft, n, winner) {
  return session.commit(petId, {
    name: n.name || draft.name,
    lastTopic: winner ? (winner.topic || null) : null,   // N-6：无胜者清空
    turns: draft.turns + 1,
    lastSource: winner ? winner.packId + '/' + winner.ruleId : '',
  });
}

function answer(input, opts) {
  opts = opts || {};
  const petId = String(opts.petId || 'default');
  const packs = Array.isArray(opts.packs) ? opts.packs : (CURRENT ? CURRENT.packs : []);
  /* 诊断：宿主传入但轴表未映射的特质 id 累积下来，--diag 可见（纯观测，不参与判定） */
  if (opts.style && Array.isArray(opts.style.traits)) {
    for (const id of style.unmapped(opts.style.traits)) {
      if (SEEN_UNMAPPED.size < 50) SEEN_UNMAPPED.add(id);
    }
  }
  const base = {
    ok: false, text: '', source: '', mode: 'strict', reason: 'ABSTAIN',
    modelCalls: 0, candidates: [], overrides: [],
  };
  try {
    // 硬边界：gate 结构化结论由接线处传入，命中即弃权（§12.1 / E-18）
    if (opts.boundaryBlocked === true) return Object.assign({}, base, { reason: 'GATE' });

    const n = normalize.normalize(input);
    const s = session.get(petId);
    // 逐钩子快照：所有写入先进 draft，异常时整个丢弃（§12.3）
    const draft = { name: s.name, lastTopic: s.lastTopic, turns: s.turns, lastSource: s.lastSource };
    const ctx = buildCtx(input, opts, n, draft, petId);

    // step 0  CANCEL veto（§5.8 / N-2）：词在包、机制在框架
    // 记账 #5：多包声明同一短语时取字典序最小，结果与枚举顺序无关（E-14）
    let cancelHit = null;
    for (const p of packs) {
      for (const c of p.cancel) {
        if (n.norm.includes(c) && (cancelHit === null || c < cancelHit)) cancelHit = c;
      }
    }
    if (cancelHit !== null) {
      finishSession(petId, draft, n, null);
      return Object.assign({}, base, { reason: 'CANCEL', cancel: cancelHit });
    }

    const raw = [];
    let hadHit = false;      // ★ L3-4：本轮是否存在「H 非空」的规则（含 respond 返回 null 的）
    for (const p of packs) {
      for (const r of p.rules) {
        // step 1 排除词：本规则出局，不是整轮弃权（统一归一化，记账 #4）
        if (r.WHEN.not.some((w) => n.norm.includes(normWord(w)))) continue;

        // step 2 命中集：WHEN.any 展开 + FOLLOWUPS / VARIANTS keys 计入 H（N-10）
        const hits = [];
        const add = (w, weight) => {
          const ww = normWord(w);
          if (ww && n.norm.includes(ww)) hits.push({ w: ww, weight });
        };
        for (const w of r.WHEN.any) for (const e of loader.expand(p, w)) add(e.w, e.weight);
        for (const k of Object.keys(r.FOLLOWUPS)) add(k, 1.0);
        for (const k of Object.keys(r.VARIANTS)) add(k, 1.0);
        const uniq = new Map();
        for (const h of hits) {
          if (!uniq.has(h.w) || uniq.get(h.w).weight < h.weight) uniq.set(h.w, h);
        }
        const H = Array.from(uniq.values());
        if (!H.length) continue;
        hadHit = true;

        // respond：函数式走 vm realm 桥；声明式按 VARIANTS → FOLLOWUPS → ANSWER
        let text = null;
        if (typeof r.respond === 'function') {
          const h = hook(r, 'respond', [ctx], draft, ctx);
          text = (h.ok && typeof h.value === 'string' && h.value.trim()) ? h.value : null;
        } else {
          const vk = Object.keys(r.VARIANTS).filter((k) => uniq.has(normWord(k)))
            .sort((a, b) => charLen(b) - charLen(a) || cmpStr(a, b));
          const fk = Object.keys(r.FOLLOWUPS).filter((k) => uniq.has(normWord(k)))
            .sort((a, b) => charLen(b) - charLen(a) || cmpStr(a, b));
          if (vk.length) text = r.VARIANTS[vk[0]];
          else if (fk.length) text = r.FOLLOWUPS[fk[0]];
          else text = r.ANSWER || '';
        }
        if (text != null) text = render(text, ctx);
        // 阶段 2：仅当规则声明了 STYLES 且宿主传了 style 时才渲染。
        // 无 STYLES / 无 style / 表缺失 → text 保持 v1.5 原值，逐字不变。
        // v1.6.1：声明 FACT 的规则以 FACT 为统一事实骨架（loader 已禁止
        // 与 VARIANTS/FOLLOWUPS 同写，故不存在变体被静默吞掉的问题）。
        if (text != null && r.STYLES && opts.style) {
          let factBase = text;
          if (r.FACT != null) {
            const fb = render(r.FACT, ctx);
            /* v1.6.2 / F-3：FACT 插值未赋值 -> render 返回 null。
               置 text=null 交给下面的准入过滤整条弃权，绝不把 null 交给
               renderStyle 转空串后展开出「包起来：。」这种空洞话术。
               与 §5.9 / N-10 对 ANSWER/VARIANTS/FOLLOWUPS 的纪律一致。 */
            if (fb == null) text = null;
            else factBase = fb;
          }
          if (text != null) {
            const st = style.renderStyle(factBase, r.STYLES, opts.style);
            if (st != null) text = st;
          }
        }
        // ★ 准入：H 非空且 text 非空才进 candidates（N-1 单轨）
        if (text == null || !String(text).trim()) continue;

        // step 4 得分：最高主导 + 0.25 边际衰减（N-5③）
        const ws = H.map((h) => lenWeight(charLen(h.w)) * h.weight).sort((a, b) => b - a);
        let score = ws[0] + 0.25 * ws.slice(1).reduce((a, b) => a + b, 0);
        // ctx.topic = session.lastTopic；首轮 null → topicBonus 恒 0（N-3）
        const topicBonus = (draft.lastTopic != null && r.TOPIC && r.TOPIC === draft.lastTopic) ? 0.5 : 0;
        score = Math.round((score + topicBonus) * 1000) / 1000;

        raw.push({
          packId: p.id, ruleId: r.ID, priority: r.PRIORITY, topic: r.TOPIC || '',
          mode: r.MODE || 'strict', hits: H, score, text: String(text), rule: r, topicOnly: false,
        });
      }
    }

    // step 3 话题继承：契约写「仅当全层无任何 H 非空规则时触发」。
    // v1.3 判 raw.length===0（准入后为空），会让「H 命中但 respond null」误接上一轮。
    // v1.4 改判 hadHit（L3-4）；合成词固定 0.500（N-4）。
    if (!hadHit && n.anaphora && draft.lastTopic != null) {
      for (const p of packs) {
        for (const r of p.rules) {
          if (r.TOPIC !== draft.lastTopic) continue;
          let text = render(r.ANSWER || '', ctx);
          if (text == null || !String(text).trim()) continue;
          raw.push({
            packId: p.id, ruleId: r.ID, priority: r.PRIORITY, topic: r.TOPIC,
            mode: r.MODE || 'strict', hits: [{ w: '#topic', weight: 1 }], score: 0.500,
            text: String(text), rule: r, topicOnly: true,
          });
        }
      }
    }

    // step 5 全序（score ↓ / PRIORITY ↑ / 规则ID ↑ / 包ID ↑）
    const ordered = raw.sort((a, b) =>
      b.score - a.score || a.priority - b.priority ||
      cmpStr(a.ruleId, b.ruleId) || cmpStr(a.packId, b.packId));

    let winner = null, winnerIdx = 0;
    if (ordered.length) {
      let idx = 0;
      // arbiter 覆盖：首名裁定阶段执行一次；降级不再跑（rider 3）
      for (const c of ordered) {
        if (typeof c.rule.arbiter !== 'function') continue;
        const h = hook(c.rule, 'arbiter', [ctx, ordered.map((x) => ({
          ruleId: x.ruleId, packId: x.packId, score: x.score, text: x.text,
        }))], draft, ctx);
        if (h.ok && typeof h.value === 'string') {
          const j = ordered.findIndex((x) => x.ruleId === h.value);
          if (j >= 0) { idx = j; base.overrides.push({ by: c.ruleId, to: h.value }); }
        }
      }
      winnerIdx = idx;
      winner = ordered[idx];
    }

    // after + 逐名降级：after 对新胜者重跑、每候选至多一次、不回头（rider 3）
    // 记账 #1：覆盖后的降级序列从新胜者起按全序向后，不回访全序首位
    let finalText = null, finalCand = null;
    if (winner) {
      const seq = ordered.slice(winnerIdx);
      for (const c of seq) {
        let t = c.text;
        if (typeof c.rule.after === 'function') {
          const h = hook(c.rule, 'after', [ctx, t, c.packId + '/' + c.ruleId], draft, ctx);
          if (!h.ok) t = '';
          else if (h.value === null || h.value === '') t = '';
          else t = h.value;
        }
        if (t && String(t).trim()) { finalText = String(t); finalCand = c; break; }
      }
    }

    finishSession(petId, draft, n, finalCand);

    const candidates = ordered.map((c) => ({
      ruleId: c.ruleId, packId: c.packId, score: c.score, priority: c.priority,
      topicOnly: c.topicOnly,
      hits: c.hits.map((h) => ({ w: h.w, weight: h.weight, lenWeight: lenWeight(charLen(h.w)) })),
    }));

    if (!finalCand) {
      return Object.assign({}, base, {
        reason: ordered.length ? 'EMPTY-REPLY' : 'ABSTAIN', candidates,
      });
    }
    return {
      ok: true, text: finalText, source: finalCand.packId + '/' + finalCand.ruleId,
      mode: finalCand.mode, reason: 'HIT', modelCalls: 0, candidates,
      overrides: base.overrides, warnings: ctx.warnings,
    };
  } catch (e) {
    // fail-closed：整层异常落回原模型链路，绝不返回规则答案
    loader.warn('RUNTIME-ERROR:' + e.message);
    return Object.assign({}, base, { reason: 'ERROR' });
  }
}

/* 单包隔离 selftest：框架全量参与，其余包强制禁用（§5.7 / P1-2） */
function runIsolatedSelftest(pack, answerFn) {
  const cases = pack.selftest || [];
  let expected = 0, pass = 0;
  const fail = [];
  cases.forEach((c, ci) => {
    const petId = '__selftest__' + pack.id + '_' + ci;
    session.clear(petId);
    const turns = c.turns || [{ q: c.q, expect: c.expect, text: c.text, reason: c.reason, style: c.style }];
    // 注：顶层单轮形式也透传 reason（可选精确断言，记账 #2）
    turns.forEach((t, ti) => {
      const r = answerFn(t.q, { petId, packs: [pack], style: t.style || undefined });
      if (t.expect == null) return;
      expected++;
      let ok = true, why = '';
      if (t.expect === 'ABSTAIN') {
        ok = (r.ok === false); why = 'expected ABSTAIN, got ' + r.reason + '/' + r.source;
        // 记账 #2：可选 reason 精确断言，避免 CANCEL/GATE/ERROR 冒充普通弃权
        if (ok && t.reason) { ok = (r.reason === t.reason); why = 'reason=' + r.reason + ', expected=' + t.reason; }
      } else if (String(t.expect).indexOf('ANY:') === 0) {
        ok = (r.ok === true && r.source.split('/')[0] === String(t.expect).slice(4));
        why = 'ANY pack mismatch: ' + r.source;
      } else {
        ok = (r.ok === true && r.source.split('/')[1] === t.expect);
        why = 'winner=' + r.source + ', expected=' + t.expect;
      }
      if (ok && t.text) { ok = (r.ok === true && String(r.text).includes(t.text)); why = 'text mismatch'; }
      if (ok && r.ok === true && r.mode !== 'strict') { ok = false; why = 'mode=' + r.mode; }
      if (ok) pass++; else fail.push({ case: ci, turn: ti, expect: t.expect, why });
    });
  });
  return { ok: fail.length === 0 && expected > 0, expected, pass, fail };
}

function reload(opts) {
  opts = opts || {};
  const dir = opts.dir || PACKS_DIR;
  const next = loader.load(dir, { order: opts.order });
  const bad = [];
  for (const p of next.packs) {
    const r = runIsolatedSelftest(p, (q, o) => answer(q, Object.assign({}, o, { packs: [p] })));
    if (!r.ok) bad.push({ id: p.id, fail: r.fail });
  }
  // §5.7(d)：有旧集合时，好包变坏 → 整层保持旧集合
  if (CURRENT && bad.length) {
    loader.warn('RELOAD-KEEP-OLD:' + bad.map((x) => x.id).join(','));
    return { ok: false, keptOld: true, bad };
  }
  // C-2：不过自测的包不再静默丢弃——warn 并计入 skipped
  const extraSkipped = [];
  for (const b of bad) {
    extraSkipped.push({ id: b.id, reason: 'SELFTEST-FAIL', fail: b.fail });
    loader.warn('SELFTEST-FAIL:' + b.id + ' ' + JSON.stringify(b.fail));
  }
  const kept = next.packs.filter((p) => !bad.some((b) => b.id === p.id));

  // C-1：reload 后扫 session 桶，清理指向已卸载包的 lastTopic / lastSource
  const topics = new Set();
  const sources = new Set();
  for (const p of kept) {
    for (const r of p.rules) {
      if (r.TOPIC) topics.add(r.TOPIC);
      sources.add(p.id + '/' + r.ID);
    }
  }
  const staleFix = session.sweep(topics, sources);
  if (staleFix) loader.warn('RELOAD-STALE-FIXED:' + staleFix + ' 个会话桶的 lastTopic/lastSource 已清理');

  CURRENT = {
    packs: kept,
    skipped: next.skipped.concat(extraSkipped),
    warnings: next.warnings.concat(extraSkipped.map((x) => '跳过包 ' + x.id + ': SELFTEST-FAIL')),
    dir,
  };
  COUNTS = {
    loaded: kept.length,
    skipped: CURRENT.skipped.length,
    stale: next.counts.stale,
  };
  return { ok: true, loaded: kept.length, skipped: COUNTS.skipped, staleFixed: staleFix, bad };
}

function getDiag() {
  return {
    framework: '1.0',
    styleTraitsMapped: Object.keys(style.TRAIT_AXES).length,
    styleUnmappedSeen: Array.from(SEEN_UNMAPPED),
    counts: Object.assign({}, COUNTS),
    loaded: CURRENT ? CURRENT.packs.map((p) => ({ id: p.id, rules: p.rules.length, cancel: p.cancel.length, deps: p.deps })) : [],
    skipped: CURRENT ? CURRENT.skipped : [],
    warnings: loader.getWarn(),
    synonymOrphans: CURRENT ? CURRENT.packs.reduce((a, p) => a.concat(
      (p.orphanSynonyms || []).map((k) => p.id + '/' + k)), []) : [],
  };
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return String(messages || '');
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    let c = m.content;
    if (Array.isArray(c)) c = c.map((x) => typeof x === 'string' ? x : (x && x.text) || '').join('');
    if (c && typeof c === 'object') c = c.text || c.content || '';
    return String(c || '');
  }
  return '';
}

reload();   // 模块加载即首装；坏包只跳过自己

/*
 * 仅供 --audit 构造「首装无旧集合」分支（P3-2）：CURRENT 是闭包变量，
 * 断言要覆盖 reload 的 else 分支必须能置空。运行时不调用，不改变生产行为。
 * 如实申报：这是为覆盖测试分支新增的测试钩子，不是契约能力。
 */
function resetForTest() {
  CURRENT = null;
  COUNTS = { loaded: 0, skipped: 0, stale: 0 };
}

/*
 * 单窗口替代验证（用户无法开两个窗口）：同进程用两个不同 petId 跑完整
 * 名字记忆链路，断言互不串。等价于 E-06 的分桶断言，但以「可粘贴的输出」
 * 形式给真人看。如实申报：这是同进程双桶，不是两个 Electron 窗口。
 */
function simulatePets() {
  const P = CURRENT ? CURRENT.packs : loader.load(PACKS_DIR).packs;
  const out = [];
  const a1 = answer('我叫小明', { petId: '窗口A', packs: P });
  const b1 = answer('我叫小红', { petId: '窗口B', packs: P });
  const a2 = answer('我叫什么名字？', { petId: '窗口A', packs: P });
  const b2 = answer('我叫什么名字？', { petId: '窗口B', packs: P });
  out.push({ step: 'A 自报', ok: a1.ok, text: a1.text, source: a1.source,
    note: a1.ok ? '' : '自报不回话属既定设计：只把名字写进本桶，交回模型接话' });
  out.push({ step: 'B 自报', ok: b1.ok, text: b1.text, source: b1.source,
    note: b1.ok ? '' : '同上' });
  out.push({ step: 'A 追问', ok: a2.ok, text: a2.text, source: a2.source });
  out.push({ step: 'B 追问', ok: b2.ok, text: b2.text, source: b2.source });
  const ok = !!a2.text && !!b2.text && a2.text.includes('小明') && b2.text.includes('小红')
    && !a2.text.includes('小红') && !b2.text.includes('小明');
  session.clear('窗口A'); session.clear('窗口B');
  return { ok, note: ok ? '同进程双桶互不串（单窗口等价反证）' : '分桶断言失败', steps: out };
}

module.exports = {
  answer, reload, getDiag, lastUserText, runIsolatedSelftest, simulatePets,
  lenWeight, PACKS_DIR, warn: loader.warn, resetForTest, style,
};
