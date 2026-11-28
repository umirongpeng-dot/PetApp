'use strict';
/**
 * 记忆库 · 离线语义层（P0+P1 骨架）
 * ------------------------------------------------------------
 * 授权边界（用户 2026-11-23 确认）：
 *   守：① 不耗付费 token  ② 记忆不当既成事实  ③ 在线链零不确定性
 *       ④ 可审计可重放
 *   变：「写入链零模型」→「零付费调用 + 零在线不确定性」。
 *       本地 4B 只在离线窗口出现，且必须隔着代码校验层。
 *
 * 分层：
 *   Tier 0 在线写入链   addEvent → append-only（纯符号、零模型）      【不动】
 *   Tier 1 离线语义层   本模块：可选本地模型臂 / 模板降级 → 只产提案
 *   Tier 2 代码校验层   validateProposal → 封闭枚举与档位 → commit    【命门】
 *   Tier 3 运行期只读   recall / weightOf / 遗忘 / 隔离               【不动】
 *
 * 硬约束：
 *   · 模型绝不写数值。提案里出现任何 initWeight/halfLife/阈值数字一律拒绝；
 *     重要性只能是「弱/中/强」三档，且只用于预览排序，落盘时数值仍由
 *     addEvent 的既有 PRESETS 决定（模型归类、代码查档）。
 *   · 本地端点白名单：只接受 127.0.0.1 / localhost / [::1]，其余直接降级，
 *     绝不把请求发到任何付费 API。
 *   · P1 骨架默认「只产提案、写预览、不 commit」。commitApproved 供宿主
 *     确认后由代码侧调用；幻觉进不了 active，最坏结果是这一晚什么都没发生。
 *   · 审计事件（心理活动 / 梦境的唯一副本补进总库）标 meta.auditOnly，
 *     不进 state / 不进 recall / 不进梦境选材，只留痕。
 *
 * P5（上下文固化 / chat 状态对齐）仍是冻结项，本模块一行不碰。
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { weekKey } = require('./memory'); // V1.0 复用 memory.js 的 ISO 周算法，不复制两份

const PROPOSAL_OPS = ['extract', 'consolidate', 'supersede'];
const IMPORTANCE = ['弱', '中', '强'];
const KINDS = ['fact', 'pact', 'episode'];
const SOURCES = ['agent', 'host', 'system'];
const LOCAL_ONLY = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i;
const DEFAULT_TIMEOUT = 8000;
const MAX_TEXT = 120;

const SCHEMA_VERSION = 'mem-sem-1';
const PROMPT_HASH = 'p0p1-skeleton-v1';

/* ── 小工具：全部纯函数，不碰 memory 内部 ── */
function str(v) { return v == null ? '' : String(v); }
function arr(v) {
  return Array.isArray(v) ? v.filter((x) => x != null).map(String).slice(0, 30) : [];
}
function cleanText(v) {
  return str(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}
function sha1(s) { return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16); }
function empty(reason, extra) {
  return Object.assign({
    ok: false, reason, schema: SCHEMA_VERSION,
    proposals: [], committed: 0, preview: null,
    source: 'degraded', degraded: true,
  }, extra || {});
}
function isPlainObject(v) { return Boolean(v) && typeof v === 'object' && !Array.isArray(v); }

/* ══════════════════════════════════════════════════════════════
 * Tier 2：代码校验层（整条架构的命门）
 * ══════════════════════════════════════════════════════════════ */
const FORBIDDEN_NUMERIC = [
  'initWeight', 'halfLife', 'weight', 'threshold', 'theta', 'bias',
  'valence', 'arousal', 'salience', 'score', 'confidence', 't1', 't2',
];

function validateProposal(p) {
  if (!isPlainObject(p)) return { ok: false, reason: '提案不是对象' };
  if (!PROPOSAL_OPS.includes(p.op)) return { ok: false, reason: 'op 不在封闭枚举内' };
  const text = cleanText(p.text);
  if (!text) return { ok: false, reason: 'text 为空' };
  if (!KINDS.includes(p.kind)) return { ok: false, reason: 'kind 不在封闭枚举内' };
  if (!SOURCES.includes(p.source)) return { ok: false, reason: 'source 不在封闭枚举内' };
  if (!IMPORTANCE.includes(p.importance)) return { ok: false, reason: 'importance 只能是 弱/中/强' };
  if (!Array.isArray(p.parentIds)) return { ok: false, reason: 'parentIds 必须是数组（血缘）' };
  if (!Array.isArray(p.evidenceIds)) return { ok: false, reason: 'evidenceIds 必须是数组（证据）' };
  if (!parentHashesOk(p)) return { ok: false, reason: 'canonicalId 非法' };
  for (const k of FORBIDDEN_NUMERIC) {
    if (k in p) return { ok: false, reason: '模型不得写数值：' + k };
  }
  // 时序字段只允许整数时间戳或 null，且 from <= to
  // v0.6.1：原 Number() 会让 ''→0、true→1、'1e3'→1000、1.5 悄悄通过。
  // 时序字段只接受非负安全整数毫秒时间戳或 null。
  const toTs = (v) => (v == null ? null
    : (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : NaN));
  const vf = toTs(p.valid_from);
  const vt = toTs(p.valid_to);
  if (Number.isNaN(vf)) return { ok: false, reason: 'valid_from 必须是非负整数时间戳或 null' };
  if (Number.isNaN(vt)) return { ok: false, reason: 'valid_to 必须是非负整数时间戳或 null' };
  if (vf != null && vt != null && vt < vf) return { ok: false, reason: 'valid_to 早于 valid_from' };
  // modelMeta 必须带版本，否则换模型后无法归因
  if (p.modelMeta != null) {
    if (!isPlainObject(p.modelMeta)) return { ok: false, reason: 'modelMeta 必须是对象' };
    if (!p.modelMeta.model || !p.modelMeta.version || !p.modelMeta.promptHash) {
      return { ok: false, reason: 'modelMeta 缺 model/version/promptHash' };
    }
  }
  return {
    ok: true,
    proposal: {
      op: p.op, kind: p.kind, source: p.source, text,
      importance: p.importance,
      parentIds: arr(p.parentIds), evidenceIds: arr(p.evidenceIds),
      canonicalId: cleanText(p.canonicalId) || sha1(p.kind + '|' + text),
      conflictTags: arr(p.conflictTags),
      valid_from: vf, valid_to: vt,
      modelMeta: p.modelMeta ? {
        model: cleanText(p.modelMeta.model),
        version: cleanText(p.modelMeta.version),
        promptHash: cleanText(p.modelMeta.promptHash),
      } : null,
    },
  };
}

function parentHashesOk(p) {
  if (p.canonicalId == null) return true;
  return cleanText(p.canonicalId).length > 0 && cleanText(p.canonicalId).length <= 64;
}

/**
 * 宿主确认后由代码侧提交。二次校验通过才落盘；
 * 数值一律不传，交给 addEvent 的既有 PRESETS 决定。
 */
function commitApproved(memory, proposals, ids) {
  if (!memory || typeof memory.addEvent !== 'function') return { committed: 0, reason: 'memory 不可用' };
  const wanted = new Set(arr(ids));
  let committed = 0;
  const rejected = [];
  for (const raw of (Array.isArray(proposals) ? proposals : [])) {
    const v = validateProposal(raw);
    if (!v.ok) { rejected.push(v.reason); continue; }
    const p = v.proposal;
    const pid = sha1(p.op + '|' + p.canonicalId);
    if (wanted.size && !wanted.has(pid) && !wanted.has(p.canonicalId)) continue;
    const evt = memory.addEvent({
      text: p.text, kind: p.kind, source: p.source,
      meta: {
        op: p.op, provenance: 'consolidation',
        parentIds: p.parentIds, evidenceIds: p.evidenceIds,
        canonicalId: p.canonicalId, conflictTags: p.conflictTags,
        importance: p.importance,
        valid_from: p.valid_from, valid_to: p.valid_to,
        modelMeta: p.modelMeta,
        schema: SCHEMA_VERSION,
      },
    });
    if (evt) committed++;
  }
  return { committed, rejected, proposalIdOf: (p) => sha1(str(p.op) + '|' + str(p.canonicalId)) };
}

/* ══════════════════════════════════════════════════════════════
 * Tier 1：本地模型可选臂（默认关闭）+ 模板降级
 * ══════════════════════════════════════════════════════════════ */
function detect(opts) {
  const o = opts || {};
  const enabled = o.enabled !== undefined ? Boolean(o.enabled)
    : (String(process.env.PET_MEMORY_LLM || '') === '1');
  const url = str(o.url || process.env.PET_MEMORY_LLM_URL ||
    'http://127.0.0.1:8090/v1/chat/completions');
  const model = cleanText(o.model || process.env.PET_MEMORY_LLM_MODEL || 'local');
  if (!enabled) return { available: false, reason: '未启用（默认纯模板降级）', url, model };
  if (!LOCAL_ONLY.test(url)) return { available: false, reason: '仅允许本地端点，已拒绝非本地 URL', url, model };
  return { available: true, url, model, timeout: Number(o.timeout) > 0 ? Number(o.timeout) : DEFAULT_TIMEOUT };
}

function callLocal(d, payload, timeout) {
  // v0.6.1：detect 之外的第二道白名单。导出仍保留（五态回归直调本函数），
  // 但任何绕过 detect() 的直调也发不到非本地端点。
  if (!d || !LOCAL_ONLY.test(str(d && d.url))) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let u;
    try { u = new URL(d.url); } catch { return finish(null); }
    const body = JSON.stringify({
      model: d.model, temperature: 0, stream: false,
      messages: [{ role: 'user', content: payload }],
    });
    const req = http.request({
      hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
      method: 'POST', timeout: d.timeout || timeout || DEFAULT_TIMEOUT,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; if (buf.length > 256 * 1024) finish(null); });
      res.on('end', () => {
        try {
          const j = JSON.parse(buf);
          const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!content) return finish(null);
          const parsed = JSON.parse(String(content));
          finish(Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.proposals) ? parsed.proposals : null));
        } catch { finish(null); }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch {} finish(null); });
    req.on('error', () => finish(null));
    try { req.write(body); req.end(); } catch { finish(null); }
  });
}

/** 纯规则降级：从当天活跃层挑同主题多条，产 consolidate / extract 提案 */
function templateProposals(memory, now) {
  const out = [];
  const st = (memory && memory.state) || {};
  // 同主题旧条常被 _supersede 降进遗忘层；两层一起看才凑得出「多条 → 一条」
  const pool = (Array.isArray(st.active) ? st.active : [])
    .concat(Array.isArray(st.forgetting) ? st.forgetting : []);
  const usable = pool.filter((e) => e && e.source !== 'journal' && e.kind !== 'dream' &&
    Array.isArray(e.topics) && e.topics.length);
  const byTopic = new Map();
  for (const e of usable.slice(-60)) {
    for (const t of e.topics.slice(0, 2)) {
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(e);
    }
  }
  let n = 0;
  for (const [topic, group] of byTopic) {
    if (group.length < 2 || n >= 3) continue;
    const text = cleanText('关于「' + topic + '」：' + group.slice(-2).map((e) => e.text).join('；'));
    out.push({
      op: 'consolidate', kind: 'fact', source: 'agent', text,
      importance: '中', parentIds: group.map((e) => str(e.id)),
      evidenceIds: group.map((e) => str(e.id)),
      canonicalId: 'tpl-' + sha1(topic),
      conflictTags: [], valid_from: null, valid_to: null,
      modelMeta: { model: 'template', version: SCHEMA_VERSION, promptHash: PROMPT_HASH },
    });
    n++;
  }
  return out;
}

function buildPrompt(memory, now) {
  const active = (memory && Array.isArray(memory.state && memory.state.active))
    ? memory.state.active : [];
  const lines = active.filter((e) => e && e.source !== 'journal' && e.kind !== 'dream')
    .slice(-20).map((e) => '- ' + str(e.id) + ' | ' + cleanText(e.text));
  return [
    '只输出 JSON 数组，不要解释。每项字段：',
    'op(extract|consolidate|supersede), kind(fact|pact|episode), source(agent|host|system),',
    'text(≤120字), importance(弱|中|强), parentIds[], evidenceIds[], canonicalId,',
    'conflictTags[], valid_from|valid_to(整数时间戳或 null), modelMeta{model,version,promptHash}。',
    '禁止输出任何数值权重/阈值字段。只归并下面的记忆，不要编造新事实：',
    ...lines,
  ].join('\n');
}

/* ══════════════════════════════════════════════════════════════
 * 审计事件：把心理活动 / 梦境的「唯一副本」补进 append-only 总库
 * ══════════════════════════════════════════════════════════════ */
function auditKeys(memory) {
  const set = new Set();
  try {
    const files = fs.readdirSync(memory.eventDir).filter((f) => /\.jsonl$/.test(f));
    for (const f of files) {
      const txt = fs.readFileSync(path.join(memory.eventDir, f), 'utf8');
      for (const line of txt.split('\n')) {
        if (!line.trim() || line.indexOf('"auditKey"') < 0) continue;
        try { const e = JSON.parse(line); if (e.meta && e.meta.auditKey) set.add(e.meta.auditKey); } catch {}
      }
    }
  } catch {}
  return set;
}

function writeAudit(memory, kind, block, extra) {
  if (!memory || typeof memory.addEvent !== 'function' || !block) return null;
  const key = sha1(kind + '|' + block);
  if (!memory.__semKeys) memory.__semKeys = auditKeys(memory);
  if (memory.__semKeys.has(key)) return null;
  const text = cleanText('【' + (kind === 'mental' ? '心理活动' : '梦境') + '】' +
    String(block).replace(/^##[^\n]*\n?/, '').replace(/[\n>-]/g, ' '));
  const evt = memory.addEvent({
    text: text || ('【' + kind + '】审计留痕'),
    kind: kind === 'mental' ? 'mood' : 'dream',
    source: kind === 'mental' ? 'journal' : 'dream',
    meta: Object.assign({
      auditOnly: true, auditKey: key, provenance: 'audit',
      auditBlock: String(block).slice(0, 4000),
      schema: SCHEMA_VERSION,
    }, extra || {}),
  });
  if (evt) memory.__semKeys.add(key);
  return evt;
}

/** 取刚追加进二级库 md 的最后一块。
 *  必须读文件原文，不能重新生成：包装里再调一次 this.now() 可能比原函数
 *  晚 1ms，时间戳不同 → auditKey 不同 → 回补时把同一块重复补进总库。 */
function lastIndexBlock(memory, kind) {
  try {
    const txt = typeof memory._readAllMd === 'function' ? memory._readAllMd(kind) : '';
    const parts = String(txt).split(/^## /m);
    if (parts.length < 2) return null;
    const last = parts[parts.length - 1].trim();
    return last ? '## ' + last : null;
  } catch { return null; }
}

/** 包装原型方法：今后每次写 md 同时补一条审计事件；幂等、可重入 */
function attach(memory) {
  if (!memory || memory.__semAttached) return memory;
  const proto = Object.getPrototypeOf(memory);
  if (!proto) return memory;
  const rawMental = proto.logMental, rawDream = proto.logDream;
  if (typeof rawMental === 'function' && !proto.__semWrappedMental) {
    proto.logMental = function (mental, source) {
      const r = rawMental.call(this, mental, source);
      try {
        if (mental) {
          const block = lastIndexBlock(this, 'mental') || JSON.stringify({
            label: mental.label, valence: mental.valence, kind: mental.kind, note: mental.note,
          });
          writeAudit(this, 'mental', block, { parentIds: [] });
        }
      } catch {}
      return r;
    };
    proto.__semWrappedMental = true;
  }
  if (typeof rawDream === 'function' && !proto.__semWrappedDream) {
    proto.logDream = function (entry) {
      const r = rawDream.call(this, entry);
      try {
        if (entry) {
          const block = lastIndexBlock(this, 'dream') ||
            ('## 梦境\n\n- 编号：' + str(entry.id) + '\n\n> ' + str(entry.text).slice(0, 300));
          writeAudit(this, 'dream', block, {
            parentIds: entry && entry.id ? [str(entry.id)] : [],
          });
        }
      } catch {}
      return r;
    };
    proto.__semWrappedDream = true;
  }
  memory.__semAttached = true;
  return memory;
}

/** 历史回补：扫二级库 mental / dream 周档，把还没进总库的块补上（幂等） */
function backfill(memory) {
  if (!memory) return { added: 0, scanned: 0 };
  const keys = memory.__semKeys || (memory.__semKeys = auditKeys(memory));
  let added = 0, scanned = 0;
  for (const kind of ['mental', 'dream']) {
    let txt = '';
    try { txt = typeof memory._readAllMd === 'function' ? memory._readAllMd(kind) : ''; } catch {}
    if (!txt) continue;
    const blocks = txt.split(/^## /m).slice(1);
    for (const b of blocks) {
      const block = '## ' + b.trim();
      scanned++;
      const k = sha1(kind + '|' + block);
      if (keys.has(k)) continue;
      // 直接写，不经过包装（避免重复触发 logMental）
      memory.__semKeys = keys;
      const evt = writeAudit(memory, kind, block, { backfilled: true });
      if (evt) { added++; keys.add(k); }
    }
  }
  return { added, scanned };
}

/* ══════════════════════════════════════════════════════════════
 * 二级库：提案预览（单向、可丢弃、绝不进 recall）+ 只读一致性校验
 * ══════════════════════════════════════════════════════════════ */
function previewPath(memory, at) {
  const name = (memory.indexKinds && memory.indexKinds.proposals) || '提案';
  return path.join(memory.indexDir, name, weekFile(at));
}
function weekFile(at) {
  // V1.0 唯一口径：直接取 memory.js 的 weekKey（本周四归年法），不再本地另算
  return weekKey(at) + '.md';
}
function esc(s) { return str(s).replace(/[|`*<>\[\]]/g, ' ').replace(/\n/g, ' '); }

function writePreview(memory, proposals, meta, now) {
  if (!memory || !memory.indexDir) return null;
  try {
    const f = previewPath(memory, now);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!fs.existsSync(f)) {
      fs.writeFileSync(f, '# 提案 · ' + path.basename(f, '.md') +
        '\n\n> 离线语义层的宿主审阅面。单向、可丢弃，**不进 recall / 不进决策**。\n' +
        '> 确认后才由代码侧 commitApproved 写进 append-only 总库。\n', 'utf8');
    }
    const stamp = new Date(now).toISOString().replace('T', ' ').slice(0, 19);
    const lines = [
      '\n## ' + stamp + ' · ' + (meta.source === 'model' ? '本地模型' : '模板降级') +
      ' · ' + proposals.length + ' 条',
      '',
      '| op | 档位 | 文本 | 血缘 | 证据 |',
      '|---|---|---|---|---|',
    ];
    for (const p of proposals) {
      lines.push('| ' + esc(p.op) + ' | ' + esc(p.importance) + ' | ' + esc(p.text) +
        ' | ' + p.parentIds.length + ' | ' + p.evidenceIds.length + ' |');
    }
    lines.push('', '> 校验拒绝 ' + (meta.rejected || 0) + ' 条；本轮提交 ' +
      (meta.committed || 0) + ' 条（P1 骨架默认 0）。', '');
    fs.appendFileSync(f, lines.join('\n') + '\n', 'utf8');
    return f;
  } catch { return null; }
}

/**
 * 只读一致性校验 · v0.6.1
 * ------------------------------------------------------------
 * v0.6.0 这里 diffs 从不填充、ok 恒为 true，而且数的是 /^## /gm：
 * active / forgetting 两类二级库其实是 markdown 表格（# 标题 + | 行 |），
 * 根本没有 ## 块 —— 连可比对的对象都数错了。本版改为真比对。
 *
 * 口径（保守、可比、只读、不自动修复、不写回）：
 *   可比子集 A【强】active / forgetting 是 syncIndexSnapshot() 从 state
 *     全量重写的投影 → 用 **id 差集** 比对表格数据行与 state，比计数更硬。
 *   可比子集 B【单向】diary：journalWrite 只要 addEvent 成功就必然同时
 *     写一块 diary，所以「有非审计 journal 事件但零块」是真异常。
 *   明确不参与比对：dialogue（packDay 另有一套规则）、auditOnly（只留痕，
 *     不进 state / recall）、墓碑、以及 mental/dream/会话/提案的**数量相等**
 *     —— 节流去重、概率写入、隔离规则会让它们天然不等，硬比就是假红。
 * 返回 compared / excluded 明细，宿主能看清「哪些真比了、哪些没比」。
 */
function consistencyCheck(memory) {
  const out = {
    events: 0, indexBlocks: {}, tableRows: {}, diffs: [], ok: true,
    compared: [], excluded: ['dialogue', 'auditOnly', 'tombstone', '追加型数量相等'],
  };
  const kindDir = (kind) => path.join(memory.indexDir,
    (memory.indexKinds && memory.indexKinds[kind]) || kind);

  // 总库：统计有效事件（排除墓碑 / 对话 / 审计留痕），只读
  let journalEvents = 0;
  try {
    const files = fs.readdirSync(memory.eventDir).filter((f) => /\.jsonl$/.test(f));
    for (const f of files) {
      const txt = fs.readFileSync(path.join(memory.eventDir, f), 'utf8');
      for (const line of txt.split('\n')) {
        if (!line.trim()) continue;
        let evt = null;
        try { evt = JSON.parse(line); } catch { continue; }
        if (!evt || evt.op === 'del') continue;
        out.events++;
        const meta = evt.meta || {};
        if (evt.kind === 'dialogue' || meta.dialogue || meta.auditOnly) continue;
        if (evt.source === 'journal') journalEvents++;
      }
    }
  } catch { out.diffs.push('总库不可读'); }

  // 二级库：块数（## 开头）+ 表格数据行数 + 表格里的 id 集合
  const tableIds = Object.create(null);
  try {
    for (const kind of Object.keys(memory.indexKinds || {})) {
      const dir = kindDir(kind);
      if (!fs.existsSync(dir)) { out.indexBlocks[kind] = null; out.tableRows[kind] = null; continue; }
      let blocks = 0, rows = 0;
      const ids = new Set();
      for (const f of fs.readdirSync(dir).filter((x) => /\.md$/.test(x))) {
        const txt = fs.readFileSync(path.join(dir, f), 'utf8');
        blocks += (txt.match(/^## /gm) || []).length;
        for (const line of txt.split('\n')) {
          const s = line.trim();
          if (!/^\|/.test(s)) continue;
          const cols = s.split('|');
          const id = String(cols[2] == null ? '' : cols[2]).trim();
          if (!id || id === '编号' || /^-+$/.test(id)) continue;  // 表头 / 分隔行
          rows++; ids.add(id);
        }
      }
      out.indexBlocks[kind] = blocks;
      out.tableRows[kind] = rows;
      tableIds[kind] = ids;
    }
  } catch { out.diffs.push('二级库不可读'); }

  // 可比子集 A：投影型 id 差集
  for (const [kind, list] of [['active', memory.state && memory.state.active],
    ['forgetting', memory.state && memory.state.forgetting]]) {
    const dir = kindDir(kind);
    if (!fs.existsSync(dir)) continue;            // 没生成过就不比，避免假红
    const expected = new Set((Array.isArray(list) ? list : []).map((e) => String((e && e.id) || '')));
    const got = tableIds[kind] instanceof Set ? tableIds[kind] : new Set();
    const missing = [...expected].filter((id) => id && !got.has(id));
    const extra = [...got].filter((id) => !expected.has(id));
    out.compared.push({ kind, expected: expected.size, got: got.size, missing: missing.length, extra: extra.length });
    if (missing.length) out.diffs.push(kind + '：二级库缺 ' + missing.length + ' 条（state 有、投影无）');
    if (extra.length) out.diffs.push(kind + '：二级库多 ' + extra.length + ' 条（投影有、state 无）');
  }

  // 可比子集 B：单向缺失
  const diaryBlocks = out.indexBlocks.diary;
  if (journalEvents > 0 && diaryBlocks === 0) {
    out.diffs.push('diary：总库有 ' + journalEvents + ' 条非审计日记事件，二级库却 0 块');
  }
  out.compared.push({ kind: 'diary', journalEvents, blocks: diaryBlocks, mode: '单向缺失' });
  out.ok = out.diffs.length === 0;
  return out;
}

/* ══════════════════════════════════════════════════════════════
 * 离线流水线主入口（只从 mindDayRoll 调用，绝不进在线链）
 * ══════════════════════════════════════════════════════════════ */
async function runOfflineSemantics(memory, opts) {
  const o = opts || {};
  const now = Number(o.now) || Date.now();
  if (!memory || typeof memory.addEvent !== 'function') return empty('memory 不可用');
  try {
    attach(memory);
    const back = backfill(memory);
    const d = detect(o);
    let raw = null;
    if (d.available) {
      raw = await callLocal(d, buildPrompt(memory, now), o.timeout);
    }
    if (!Array.isArray(raw) || !raw.length) raw = templateProposals(memory, now);
    const source = (d.available && Array.isArray(raw) && raw.length && raw[0].modelMeta &&
      raw[0].modelMeta.model !== 'template') ? 'model' : 'template';

    const proposals = [];
    let rejected = 0;
    for (const r of raw) {
      const v = validateProposal(r);
      if (!v.ok) { rejected++; continue; }
      if (v.proposal.importance === '弱') { rejected++; continue; } // 弱档不占收件箱
      proposals.push(v.proposal);
    }
    // 血缘去重：同一 canonicalId 只留一条
    const seen = new Set();
    const unique = proposals.filter((p) => {
      if (seen.has(p.canonicalId)) return false;
      seen.add(p.canonicalId); return true;
    });
    const preview = writePreview(memory, unique, {
      source, rejected, committed: 0, model: d.model, available: d.available,
    }, now);
    return {
      ok: true, schema: SCHEMA_VERSION, source,
      available: d.available, detectReason: d.reason || '',
      proposals: unique, rejected, committed: 0, preview,
      backfill: back, consistency: consistencyCheck(memory),
      degraded: !d.available,
    };
  } catch (e) {
    return empty('离线语义层异常：' + str(e && e.message || e));
  }
}

module.exports = {
  SCHEMA_VERSION, PROMPT_HASH, PROPOSAL_OPS, IMPORTANCE, KINDS, SOURCES,
  LOCAL_ONLY, MAX_TEXT,
  validateProposal, commitApproved, detect, callLocal,
  templateProposals, buildPrompt,
  attach, backfill, auditKeys, writeAudit,
  writePreview, previewPath, consistencyCheck,
  runOfflineSemantics, empty, cleanText, sha1,
};
