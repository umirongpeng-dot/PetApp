'use strict';
/**
 * V2.0 · 概念激活端（主进程日结调用 activate({dir,now,memory,concepts})）
 * ---------------------------------------------------------------------------
 * 安全边界（硬纪律）：
 *  1. 只读宿主已 approved 的提案 / 审阅行；本模块**绝不**自动 approve / commit，
 *     不写 concepts.jsonl、不改 conceptProposals.jsonl 的 state。
 *  2. 同 conceptKey 的新 approved 版本经 revision.supersede 标旧版；supersede
 *     只追加 conceptRevisions.jsonl 审计行，不改写历史 concepts 行。
 *  3. 激活结果写 dir/activeConcepts.json 供 memory.recall 读（memory 若有
 *     applyConceptBias 则优先调用），不触发任何模型调用：callsDelta 恒 0。
 *  4. 审计只写 activateAudit.jsonl；失败按 S5 降级返回空，绝不抛给主流程。
 *  5. directWrite:false、autoApprove:false、writeBack 语义不变。
 */
const fs = require('fs');
const path = require('path');
const REV = require('./revision');
const { displayName } = require('./naming');

const AUDIT = 'activateAudit.jsonl';
const ACTIVE = 'activeConcepts.json';

function rd(f) {
  try {
    return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } })
      .filter((x) => x && typeof x === 'object');
  } catch (_) { return []; }
}
function num(x, dflt) { const n = Number(x); return Number.isFinite(n) ? n : (dflt || 0); }
function str(x, max) { return String(x == null ? '' : x).slice(0, max || 120); }

/** V2.0：approved 真源 = conceptProposals.jsonl(state) + concepts.jsonl(review 落行)。 */
function approvedRows(dir, concepts) {
  const rows = [];
  const seen = new Set();
  const push = (r, source) => {
    if (!r || r.state !== 'approved' || !r.id) return;
    const id = String(r.id);
    if (seen.has(id)) return;
    seen.add(id);
    rows.push(Object.assign({}, r, { id, _source: source }));
  };
  for (const p of rd(path.join(dir, 'conceptProposals.jsonl'))) push(p, 'proposal');
  for (const c of rd(path.join(dir, 'concepts.jsonl'))) push(c, 'review');
  if (Array.isArray(concepts)) for (const c of concepts) push(c, 'param');
  return rows;
}

/** V2.0：激活主入口。永远返回结构、永远不抛。 */
function activate(opts) {
  const o = opts || {};
  const dir = o.dir;
  const now = num(o.now, Date.now());
  const activated = [], superseded = [], trace = [];
  let activeRows = [];
  let readOk = false;
  const audit = (detail) => {
    trace.push(Object.assign({ at: now, type: 'concept-activate' }, detail,
      { directWrite: false, autoApprove: false, approved: false, committed: false, callsDelta: 0 }));
  };
  try {
    if (!dir || typeof dir !== 'string') {
      audit({ ok: false, reason: 'DIR-REQUIRED' });
      return { ok: false, activated, superseded, trace, callsDelta: 0 };
    }
    const approved = approvedRows(dir, o.concepts);
    readOk = true;
    const conceptFile = path.join(dir, 'concepts.jsonl');
    const reviewed = rd(conceptFile).filter((x) => x && x.state === 'approved');
    const liveById = new Map();

    for (const row of approved) {
      try {
        if (REV.isSuperseded(dir, row.id)) {
          audit({ ok: true, id: row.id, action: 'skip-superseded', conceptKey: row.conceptKey || null });
          continue;
        }
        // 同 conceptKey 的旧 approved id → revision.supersede（审计行，不改历史行）
        const olds = reviewed.filter((x) => x.id !== row.id && x.conceptKey === row.conceptKey &&
          x.state === 'approved' && !REV.isSuperseded(dir, x.id));
        for (const old of olds) {
          try {
            const s = REV.supersede(dir, old.id, row.id, 'v2-activate-new-revision-approved');
            if (s && !s.skipped) superseded.push(String(old.id));
          } catch (_) { /* S5：单条 supersede 失败不影响其余 */ }
        }
        // 同批次内同 key 去重：旧的一条也标 superseded
        for (const [key, prev] of liveById) {
          if (key !== row.conceptKey || !row.conceptKey) continue;
          try {
            const s = REV.supersede(dir, prev.id, row.id, 'v2-activate-batch-revision');
            if (s && !s.skipped) superseded.push(String(prev.id));
          } catch (_) {}
          liveById.delete(key);
          const i = activeRows.findIndex((x) => x.id === prev.id);
          if (i >= 0) activeRows.splice(i, 1);
          const j = activated.indexOf(String(prev.id));
          if (j >= 0) activated.splice(j, 1);
        }

        let display = row.displayName;
        try { display = display || displayName(dir, row.id, row.concept); } catch (_) {}
        const active = Object.assign({}, row, {
          id: String(row.id),
          state: 'approved',
          displayName: display || str(row.concept, 64) || String(row.id),
          concept: str(row.concept, 64),
          conceptKey: row.conceptKey || null,
          positive: Array.isArray(row.positive) ? row.positive.map(str) : [],
          negative: Array.isArray(row.negative) ? row.negative.map(str) : [],
          confidence: num(row.confidence, 0),
          activatedAt: now,
          _source: row._source,
        });
        liveById.set(row.conceptKey || ('#' + row.id), active);
        activeRows.push(active);
        activated.push(String(row.id));
        audit({ ok: true, action: 'activated', id: String(row.id),
          conceptKey: row.conceptKey || null, source: row._source,
          supersededOld: olds.map((x) => String(x.id)) });
      } catch (e) {
        audit({ ok: false, id: row && row.id ? String(row.id) : null,
          action: 'row-error', reason: String((e && e.message) || e).slice(0, 160) });
      }
    }

    /* V2.0：bias 落盘通道。memory 若实现 applyConceptBias 则优先调用，
     * 否则写 dir/activeConcepts.json 供 memory.recall 的读取钩子消费。 */
    if (readOk) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, ACTIVE), JSON.stringify(activeRows, null, 2) + '\n', 'utf8');
      } catch (_) { /* S5：落盘失败降级，仅内存返回 */ }
    }
    try {
      if (o.memory && typeof o.memory.applyConceptBias === 'function')
        o.memory.applyConceptBias(activeRows);
    } catch (_) { /* S5：注入接口失败不影响文件通道 */ }
  } catch (e) {
    audit({ ok: false, reason: String((e && e.message) || e).slice(0, 200) });
    activated.length = 0;
    superseded.length = 0;
    activeRows = [];
  }

  // 审计只写 activateAudit.jsonl（append-only，写失败不抛）
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, AUDIT),
      trace.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  } catch (_) {}

  return { ok: trace.every((x) => x.ok !== false), activated, superseded, trace, callsDelta: 0 };
}

module.exports = { activate, AUDIT, ACTIVE, approvedRows };
