'use strict';

/**
 * 离线提案工位（主线 C / D / E）
 * ------------------------------------------------------------
 * 挂在已经存在的 mindDayRoll 慢通道上，不进主决策链。
 *
 * 三条产物流向：
 *   signals（零模型攒证据）→ skillRequest  → mindState.greylist 自律位 → 宿主 → ⑤ 技能性
 *   signals              → traitHint     → evolve.queueSelfProposals → ① pendingReplace
 *   回流件 + 主人后续反应 → attribution   → 结构化标签，投回上面两路（不回写当轮 verdict）
 *
 * 纪律（照抄 vecRecall 的"可选臂 + 全量降级"）：
 *   - 在线链路零模型：note() 只是记账
 *   - 离线窗口最多一次选择题（attribute），失败/未配置 → 纯规则标签
 *   - 每条产物都是结构化对象，落盘即符号化，运行期只读
 *   - 绝不进 buildPrompt → askVerdict
 */
const MIN_FREQ = 3;          // 同类证据累计到几条才提一次案
const MAX_SIGNALS = 200;     // 账本限长，防无限膨胀
const MAX_REQUESTS = 40;
const MAX_HINTS = 60;        // v0.5.1 复查：traitHints 必须被消费，不能只追加
const MAX_ATTRIBUTIONS = 60;

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dflt;
}

/** 证据 → 一句 want：纯词表模板，不调模型 */
const WANT_OF = {
  fallback: '更贴合当下心情的话术生成',
  unknown: '未归类意图的处置方式',
  blocked: '被拦意图的替代表达',
  host_ask: '宿主反复要求但技能表里没有的能力',
  dream: '梦境素材的再利用方式',
  repeat: '话术去重与重复开口抑制',   // v0.5.1：离线归因 verdict=repeat 的回程
  'missing-expression': '补一个能表达这种心情的表情或动作动画',  /* v0.8.1 */
};

class Proposals {
  /**
   * @param {object} state 持久化容器（main.js 里即 mindState.proposals）
   */
  constructor(state = {}) {
    this.state = state;
    if (!Array.isArray(this.state.signals)) this.state.signals = [];
    if (!Array.isArray(this.state.skillRequests)) this.state.skillRequests = [];
    if (!Array.isArray(this.state.traitHints)) this.state.traitHints = [];
    if (!Array.isArray(this.state.attributions)) this.state.attributions = [];
    if (this.state.traitHints.length > MAX_HINTS) this.state.traitHints = this.state.traitHints.slice(-MAX_HINTS);
    if (!this.state.seq) this.state.seq = 0;
    this.minFreq = MIN_FREQ;
  }

  /** 写一条 traitHint，带上限（防异常膨胀） */
  pushHint(h) {
    if (!Array.isArray(this.state.traitHints)) this.state.traitHints = [];
    this.state.traitHints.push(h);
    if (this.state.traitHints.length > MAX_HINTS) this.state.traitHints = this.state.traitHints.slice(-MAX_HINTS);
    return h;
  }

  /**
   * v0.5.1 复查修复：取出并清空 traitHints。
   *
   * 原来 main.js 把 mindState.proposals.traitHints **全量**传给
   * queueSelfProposals，而后者只落 ledger 不清空 → 每天把历史 hint 重放一遍，
   * persona.ledger 里出现大量重复 self-hint（5 天就 11 条）。
   * 日结必须调这个接口拿 hint：每次只消费「上次日结之后新产生」的那些。
   */
  takeHints() {
    if (!Array.isArray(this.state.traitHints)) this.state.traitHints = [];
    const out = this.state.traitHints.slice();
    this.state.traitHints = [];
    return out;
  }

  /** 在线链路只调这个：记一条证据，零模型、零判断 */
  note(kind, detail = {}) {
    const k = String(kind || '').trim();
    if (!k) return null;
    const row = {
      at: Number(detail.at) || Date.now(),
      kind: k,
      text: String(detail.text || '').slice(0, 80),
      skillId: String(detail.skillId || ''),
      evidenceId: String(detail.evidenceId || ''),
    };
    const s = this.state.signals;
    s.push(row);
    if (s.length > MAX_SIGNALS) this.state.signals = s.slice(-MAX_SIGNALS);
    return row;
  }

  /** 离线窗口：把证据归并成 skillRequest，写进自律收件箱的前一步 */
  flush(now = Date.now()) {
    const out = { skillRequests: [], traitHints: [], scanned: 0, skipped: [] };
    const groups = new Map();
    for (const s of this.state.signals) {
      const key = s.kind;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    out.scanned = this.state.signals.length;

    for (const [kind, rows] of groups) {
      if (rows.length < this.minFreq) {
        out.skipped.push({ kind, count: rows.length, why: '未达频次 ' + this.minFreq });
        continue;
      }
      const want = WANT_OF[kind] || ('未命名能力：' + kind);
      const exists = this.state.skillRequests.some((r) => r.want === want && r.status === 'open');
      if (exists) {
        // v0.5.1 复查：收件箱已有同款提案时，证据不必继续留着堆到 MAX_SIGNALS。
        // 消费掉，但明确记进 skipped，宿主仍能从 openRequests 看到待办。
        this.state.signals = this.state.signals.filter((s) => s.kind !== kind);
        out.skipped.push({ kind, count: rows.length, why: '同 want 已在收件箱（证据已消费）' });
        continue;
      }

      const req = {
        id: 'sr' + (++this.state.seq),
        want,
        source: 'agent',                 // 自律位，与宿主写入的 greylist 区分
        evidenceIds: rows.slice(-8).map((r) => r.evidenceId || r.text).filter(Boolean),
        freq: rows.length,
        suggestedSlot: kind === 'unknown' ? 'gate.classify' : 'DEFAULT_SKILLS',
        fromKind: kind,
        at: now,
        status: 'open',
      };
      this.state.skillRequests.push(req);
      if (this.state.skillRequests.length > MAX_REQUESTS) this.state.skillRequests = this.state.skillRequests.slice(-MAX_REQUESTS);
      out.skillRequests.push(req);

      // 同时给 ① 一条轻量提案（不直接改特质，只作为 counters 之外的补充证据）
      this.pushHint({
        at: now, proposal: 'review', evidenceIds: req.evidenceIds,
        want, fromKind: kind,
      });
      out.traitHints.push({ want, proposal: 'review' });

      // 消费掉这批证据，防止每天重复提案
      this.state.signals = this.state.signals.filter((s) => s.kind !== kind);
    }
    return out;
  }

  /**
   * 离线归因：一次选择题。
   * @param {object} o
   * @param {Array}  o.materials   回流件 / 当日事件（只取 id 与 text，不给数值）
   * @param {Array}  o.signals     本周期信号摘要（只给 kind 计数）
   * @param {Function|null} o.modelFn  async (prompt) => string|null；可空
   * @returns {Promise<{verdict:'right'|'early'|'repeat', evidenceIds:string[], mode:string}>}
   */
  async attribute({ materials = [], signals = [], modelFn = null } = {}) {
    const evidenceIds = (materials || []).slice(0, 8).map((m) => String(m.id || m.text || '')).filter(Boolean);
    const counts = {};
    for (const s of signals || []) counts[s] = (counts[s] || 0) + 1;

    // ── 纯规则降级（模型不可用 / 输出不合法时永远走这条）──
    const ruleVerdict = (counts.fallback || 0) >= 2 ? 'repeat'
      : (counts.blocked || 0) >= 2 ? 'early' : 'right';

    if (typeof modelFn !== 'function') {
      return { verdict: ruleVerdict, evidenceIds, mode: 'rule' };
    }
    const prompt = [
      '你在替桌宠做一次离线回溯归因，只输出一个 JSON 对象，不要多余文字。',
      '判断上一周期的开口语气与节奏，三选一：',
      '  right  = 判得对',
      '  early  = 开口太早 / 不该说',
      '  repeat = 说重了 / 和之前重复',
      '参考素材（仅供参考，不可当既成事实）：',
      ...evidenceIds.map((x) => '- ' + x.slice(0, 60)),
      '信号计数：' + JSON.stringify(counts),
      '输出示例：{"verdict":"right"}',
    ].join('\n');
    try {
      const raw = await modelFn(prompt);
      const t = String(raw || '').trim();
      const s = t.indexOf('{'), e = t.lastIndexOf('}');
      if (s < 0 || e <= s) throw new Error('no-json');
      const v = JSON.parse(t.slice(s, e + 1)).verdict;
      if (!['right', 'early', 'repeat'].includes(v)) throw new Error('bad-enum');
      return { verdict: v, evidenceIds, mode: 'model' };
    } catch {
      return { verdict: ruleVerdict, evidenceIds, mode: 'rule-fallback' };
    }
  }

  /** 归因标签落成账本条目（不回写当轮 verdict） */
  recordAttribution(a, now = Date.now()) {
    const row = Object.assign({ at: now }, a);
    this.state.attributions.push(row);
    if (this.state.attributions.length > MAX_ATTRIBUTIONS) this.state.attributions = this.state.attributions.slice(-MAX_ATTRIBUTIONS);
    return row;
  }

  /**
   * v0.5.1：闭合 ②→③→② 的回程。
   *
   * 归因结果原本只写进 state.attributions 与面板快照，链路到 ③ 就断了。
   * 这里按 verdict 把它投回**下一轮**离线输入（日结里 flush 与 queueSelfProposals
   * 都已在归因之前跑完，所以这些输入天然由次日消费）：
   *   repeat → 一条 signal，次日 flush 归并成「话术去重」skillRequest → ⑤
   *   early  → 一条 traitHint，次日 queueSelfProposals 当补充证据消费 → ①
   *   right  → 只留痕
   *
   * 硬约束：不回写当轮 verdict、不直接写 pendingReplace、不进 buildPrompt→askVerdict、
   * 全程仍在 mindDayRoll 离线窗口；纯代码，零模型。
   */
  applyAttribution(a, now = Date.now()) {
    const row = this.recordAttribution(a, now);
    const fed = { verdict: a && a.verdict, signals: 0, hints: 0, mode: row.mode || 'rule' };
    const ids = Array.isArray(a && a.evidenceIds) ? a.evidenceIds.slice(0, 8) : [];

    if (a && a.verdict === 'repeat') {
      this.note('repeat', {
        at: now,
        text: '离线归因：说重了 / 和之前重复',
        evidenceId: ids[0] || 'attribution-repeat',
        skillId: 'chat',
      });
      fed.signals = 1;
    } else if (a && a.verdict === 'early') {
      this.pushHint({
        at: now,
        proposal: 'review',
        evidenceIds: ids,
        want: '开口时机',
        fromKind: 'attribution-early',
      });
      fed.hints = 1;
    }
    // right → 只留痕，不制造行为变更
    return fed;
  }

  /** 供面板 / 宿主收件箱读取 */
  openRequests() {
    return this.state.skillRequests.filter((r) => r.status === 'open').slice();
  }
  snapshot() {
    return {
      signals: this.state.signals.length,
      hints: this.state.traitHints.length,
      open: this.openRequests().length,
      attributions: this.state.attributions.slice(-5),
      minFreq: this.minFreq,
    };
  }
}

module.exports = {
  MIN_FREQ, MAX_SIGNALS, MAX_REQUESTS, MAX_HINTS, MAX_ATTRIBUTIONS, WANT_OF,
  Proposals, clampInt,
};
