'use strict';
/**
 * 记忆库（对应《桌宠记忆架构_讨论交接包.md》8.4 - 8.7 定稿）
 *
 * 分层：
 *   总库(events/*.jsonl, 全量 append-only，永不检索)
 *     └ 日结打包 packDay() → 活跃层 active（带权重，参与检索）
 *                            └ 低于阈值 → 遗忘层 forgetting（不参与常规检索）
 *                                 └ 梦境概率追回 / 逐轮按比例删除
 *
 * 核心公式（8.4-①）：
 *   衰减值 = clamp(-2 * t / T_half, -2, 0)
 *   A      = 1 + 衰减值            ∈ [-1, 1]
 *   B      = 初始权重 × A
 *   最终权重 = B + 近期使用加分 + 宿主硬加权
 *   遗忘判定（不含硬加权）：B + 近期使用加分 < k × 初始权重
 *
 * 本模块不含任何 electron 依赖，可独立测试。
 */
const fs = require('node:fs');
const path = require('node:path');
const { tagOf, sameAbout } = require('./taxonomy');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// === 公式常量 ===
const DECAY_CAP = -2;      // 衰减值下限，到 -2 停住
const FORGET_K = -0.5;     // 遗忘阈值系数（相对初始权重）
const RECENT_STEP = 0.15;  // 窗口内每用一次加分（× 初始权重）
const RECENT_CAP = 0.6;    // 近期加分封顶
const BIAS_CAP = 0.2;      // 白/灰名单召回加权 ±20% 封顶
const DREAM_TTL = DAY;     // 梦境缓存 TTL：昨天做梦、今天还记得、明天全忘
const RECOVER_MAX = 2;     // 单条记忆最多被梦境追回次数（历史记账用，梦境选材已改完全随机）
const JOURNAL_BASE_P = 0.25;   // 日记触发基础概率（无心理活动时）
const JOURNAL_MOOD_GAIN = 0.5; // 心理活动 |valence| 每点提升的触发概率
const ACTIVE_MAX = 900;    // 活跃层上限，超出按权重淘汰
const FORGET_MAX = 600;    // 遗忘层上限

// === 事件权重档位（触发式写，8.6-⑤）===
// kind 是"类型"，不是"权重档"；权重只由 initWeight 决定（架构 3-第三层 / 8.4-①）
const PRESETS = {
  fact:    { initWeight: 0.9, halfLife: 168 },  // 事实：中性重要度，一周半衰
  pact:    { initWeight: 1.8, halfLife: 720 },  // 约定/叮嘱：高权重，一月半衰
  episode: { initWeight: 0.35, halfLife: 24 },  // 经历（班排表行动）：很轻，一天半衰
  mood:    { initWeight: 0.7, halfLife: 48 },   // 情绪片段
  dream:   { initWeight: 0.9, halfLife: 24 },   // 梦境产物（TTL 硬删，不进遗忘层）
  // 以下为旧档位，仅用于读老数据与老调用兼容
  chat:    { initWeight: 0.6, halfLife: 72 },
  strong:  { initWeight: 1.8, halfLife: 720 },
  action:  { initWeight: 0.35, halfLife: 24 },
  journal: { initWeight: 1.2, halfLife: 168 },
};
// 旧 kind → 新 kind（一次性迁移与写入兼容）
const KIND_ALIAS = { chat: 'fact', note: 'pact', strong: 'pact', action: 'episode', journal: 'fact' };
const KINDS = ['fact', 'pact', 'episode', 'mood', 'dream'];

// 强记忆触发词：命中即为"值得记的"（8.6 触发式写）
const STRONG_RULES = [
  /记住|记一下|别忘了|别忘记/,
  /我叫|我的名字|叫我/,
  /我喜欢|我讨厌|我不喜欢|我害怕|我最爱/,
  /约定|答应我|说好了|以后都|从今以后/,
  /生日|纪念日|习惯/,
];
// 通用闲聊挡掉：命中则不触发被动检索（8.5 通路 A）
const SMALLTALK = /^(你好|您好|在吗|在么|早|早安|晚安|哈+|嘿+|嗯+|哦+|ok|OK|谢谢|拜拜|再见|测试|test)[呀啊哦。！!~～\s]*$/;
// 指代词：被动检索的规则前置（8.5 通路 A）
const ANAPHORA = /上次|上回|之前|以前|那次|那次|刚刚|刚才|昨天|前天|还记得|记得|我说过|你说过|我们聊过|记忆|日记/;

// 强虚词字：bigram 首/尾任一字命中即丢（只放纯虚词，避免"过敏/上次/喜欢"被误杀）
const STOP_CHARS = new Set('的了是在我你他她它和就也都吗呢啊哦嗯吧这那不很着们得对说要会给把被让与及'.split(''));
// 虚词 bigram 黑名单（单看字面像实词，实际无检索价值）
const BIGRAM_STOP = new Set('记得,你还,我的,你的,什么,怎么,为什,一下,时候,可以,知道,告诉,觉得,应该,这个,那个,就是,还是,真的,一直,已经,因为,所以,但是,如果,然后,现在,一个,没有,不是,自己,我们,你们'.split(','));

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/** 本地日期键 YYYY-MM-DD */
function dayKey(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/**
 * 极简检索词提取：中文 bigram + 英文/数字词。
 * 3B 场景不引入分词器，bigram 对短记忆足够。
 */
function tokenize(text) {
  const s = String(text || '');
  const out = new Set();
  for (const seg of s.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      const bi = seg.slice(i, i + 2);
      if (STOP_CHARS.has(bi[0]) || STOP_CHARS.has(bi[1])) continue;
      if (BIGRAM_STOP.has(bi)) continue;
      out.add(bi);
    }
  }
  for (const w of s.match(/[A-Za-z][A-Za-z0-9_+#.-]{1,}/g) || []) out.add(w.toLowerCase());
  return Array.from(out).slice(0, 24);
}

function scoreStrength(text) {
  for (const re of STRONG_RULES) if (re.test(text)) return 'strong';
  return 'chat';
}

class Memory {
  constructor(opts = {}) {
    this.dir = opts.dir || path.join(process.cwd(), 'memory-data');
    this.eventDir = path.join(this.dir, 'events');
    this.diaryDir = opts.diaryDir || path.join(path.dirname(this.dir), 'diary');
    this.statePath = path.join(this.dir, 'state.json');
    this._now = typeof opts.now === 'function' ? opts.now : Date.now;
    this.state = {
      version: 2,
      seq: 0,
      active: [],
      forgetting: [],
      bias: { white: [], gray: [] },
      audit: [],
      packedDays: [],
      meta: { createdAt: this._now() },
    };
    this.load();
  }

  now() { return this._now(); }

  // === 存取 ===
  load() {
    try {
      fs.mkdirSync(this.eventDir, { recursive: true });
      if (fs.existsSync(this.statePath)) {
        const saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        this.state = {
          ...this.state,
          ...saved,
          bias: { white: [], gray: [], ...(saved.bias || {}) },
          active: Array.isArray(saved.active) ? saved.active : [],
          forgetting: Array.isArray(saved.forgetting) ? saved.forgetting : [],
          audit: Array.isArray(saved.audit) ? saved.audit : [],
          packedDays: Array.isArray(saved.packedDays) ? saved.packedDays : [],
        };
      }
      this._migrate();
    } catch (e) {
      console.error('[memory] 状态加载失败:', e.message);
    }
  }

  /**
   * 结构迁移 / 修复（v1 → v2，且**每次加载都跑**的幂等自愈）：
   * 1. kind 从"权重档"回退为纯类型（chat/note/action → fact/pact/episode）
   * 2. 给历史条目补打 entities / topics 标签（第三层）
   * 3. version<2 时把旧 note/strong 的权重档语义搬到 initWeight/halfLife
   *
   * 为什么不能只靠 version 门闩：packDay / 手工清理 / 从事件总库回填，
   * 都可能把老格式条目重新塞回活跃层，version 早已是 2，门闩就失效了。
   * 因此改为逐条比对签名，只有真改动才落盘。
   */
  _migrate() {
    const legacy = (this.state.version || 1) < 2;
    const sig = (e) => e.kind + '|' + (e.entities || []).join(',') + '|' + (e.topics || []).join(',');
    const fix = (e) => {
      const old = e.kind;
      e.kind = KIND_ALIAS[old] || (KINDS.includes(old) ? old : 'fact');
      if (e.source === 'journal') e.kind = 'fact';
      if (!Array.isArray(e.entities) || !Array.isArray(e.topics) || (!e.entities.length && !e.topics.length)) {
        const t = tagOf(e.text || '');
        e.entities = t.entities;
        e.topics = t.topics;
      }
      // 旧 note/strong 是"高权重档"，迁移后权重必须跟着走，不能丢。
      // 只在真迁移那一轮做，避免每次加载都给已衰减条目回血。
      if (legacy && (old === 'note' || old === 'strong') && Number(e.initWeight) < 1.8) {
        e.initWeight = 1.8;
        e.halfLife = Math.max(Number(e.halfLife) || 0, 720);
      }
      return e;
    };
    let n = 0;
    for (const list of [this.state.active, this.state.forgetting]) {
      for (const e of list) {
        const before = sig(e);
        fix(e);
        if (sig(e) !== before) n++;
      }
    }
    if (!n && !legacy) return; // 全干净：不写盘、不刷日志
    this.state.version = 2;
    this.state.meta = {
      ...(this.state.meta || {}),
      migratedAt: this.now(),
      migratedEntries: (Number(this.state.meta && this.state.meta.migratedEntries) || 0) + n,
      repairedEntries: n,
    };
    this.save();
    console.log('[memory] 结构修复完成：' + n + ' 条（累计迁移 ' + this.state.meta.migratedEntries + '）');
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state));
    } catch (e) {
      console.error('[memory] 状态保存失败:', e.message);
    }
  }

  eventFile(dateKeyStr) { return path.join(this.eventDir, dateKeyStr + '.jsonl'); }

  readEvents(dateKeyStr) {
    const file = this.eventFile(dateKeyStr);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  }

  // === 总库写入（触发式写：只写值得记的）===
  /**
   * @param {object} e { text, kind, source, tags, initWeight, halfLife, at, meta }
   * kind: chat | action | journal | dream | note
   * source: host | agent | journal | dream | system
   */
  addEvent(e = {}) {
    const text = String(e.text || '').trim();
    if (!text) return null;
    const at = Number(e.at) || this.now();
    const kind = KIND_ALIAS[e.kind] || (KINDS.includes(e.kind) ? e.kind : e.text ? 'fact' : 'fact');
    // 权重只由 initWeight 决定；kind 不承担权语义
    let presetKey = kind;
    if (kind === 'fact' && !Number(e.initWeight)) presetKey = scoreStrength(text); // 老规则：强触发词自动升档
    if (e.source === 'journal') presetKey = 'journal';
    const preset = PRESETS[presetKey] || PRESETS.fact;
    const auto = tagOf(text);
    const evt = {
      id: 'e' + (++this.state.seq),
      at,
      day: dayKey(at),
      kind,
      source: e.source || 'agent',
      text,
      // 词面索引（bigram）：只做匹配兜底，不是语义标签
      tags: Array.isArray(e.tags) && e.tags.length ? e.tags.slice(0, 16) : tokenize(text).slice(0, 16),
      // 第三层：语义标签（实体 / 主题），可被宿主在面板上覆盖
      entities: Array.isArray(e.entities) ? e.entities.slice(0, 8) : auto.entities.slice(0, 8),
      topics: Array.isArray(e.topics) ? e.topics.slice(0, 8) : auto.topics.slice(0, 8),
      initWeight: Number(e.initWeight) > 0 ? Number(e.initWeight) : preset.initWeight,
      halfLife: Number(e.halfLife) > 0 ? Number(e.halfLife) : preset.halfLife,
      meta: e.meta || null,
    };
    try {
      fs.mkdirSync(this.eventDir, { recursive: true });
      fs.appendFileSync(this.eventFile(evt.day), JSON.stringify(evt) + '\n');
    } catch (err) {
      console.error('[memory] 总库写入失败:', err.message);
      return null;
    }
    // 当天即时可见：直接进活跃层（日结时再统一重算/合并）
    this._upsertActive(evt, { immediate: true });
    return evt;
  }

  // === 权重 ===
  /** 计算条目在当前时刻的权重分量 */
  weightOf(entry, now = this.now()) {
    const init = Number(entry.initWeight) || 0.5;
    const hostBoost = Number(entry.hostBoost) || 0;
    if (entry.pin) {
      // 宿主硬加权：绝对优先，不参与衰减（黑名单永不过期）
      return { A: 1, B: init, recent: 0, weight: init + hostBoost, forgotten: false };
    }
    const last = Number(entry.lastUse || entry.at || now);
    const tHours = Math.max(0, (now - last) / HOUR);
    const halfLife = Math.max(0.1, Number(entry.halfLife) || 72);
    const decay = Math.max(DECAY_CAP, (-2 * tHours) / halfLife);
    const A = clamp(1 + decay, -1, 1);
    const B = init * A;
    const recent = this._recentBonus(entry, now, halfLife, init);
    const weight = B + recent + hostBoost;
    const forgotten = B + recent < FORGET_K * init; // 硬加权不参与判定
    return { A, B, recent, weight, forgotten };
  }

  _recentBonus(entry, now, halfLife, init) {
    const uses = Array.isArray(entry.uses) ? entry.uses : [];
    const winStart = now - halfLife * HOUR;
    const count = uses.filter((t) => t > winStart).length; // 窗口外自动过期清零
    return Math.min(RECENT_CAP, count * RECENT_STEP) * init;
  }

  // === 白 / 灰标签（双向偏好通道，只在召回加权，不进公式）===
  setBias({ white, gray } = {}) {
    const now = this.now();
    const norm = (list) => (list || []).map((x) => ({
      tag: String(x.tag || x), by: x.by || 'host',
      at: Number(x.at) || now, ttl: x.ttl == null || x.ttl === '' ? null : Number(x.ttl),
    }));
    const before = { white: this.state.bias.white.slice(), gray: this.state.bias.gray.slice() };
    if (Array.isArray(white)) this.state.bias.white = norm(white);
    if (Array.isArray(gray)) this.state.bias.gray = norm(gray);
    // 销账必须留痕（8.4-②）：全量替换时，列出被移除的 tag
    for (const [kind, label] of [['white', '白名单'], ['gray', '灰名单']]) {
      const oldTags = new Set(before[kind].map((x) => x.tag));
      const newTags = new Set(this.state.bias[kind].map((x) => x.tag));
      for (const tag of oldTags) if (!newTags.has(tag)) {
        this.state.audit.push({ at: now, type: 'bias-remove', id: tag, text: tag, by: 'host', reason: label + '销账' });
      }
    }
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    this.save();
    return this.state.bias;
  }

  /** 名单明细（供面板展示 tag / 剩余 TTL） */
  biasList() { return JSON.parse(JSON.stringify(this.state.bias)); }

  biasOf(entry, now = this.now()) {
    const tags = Array.isArray(entry.tags) ? entry.tags : [];
    const text = String(entry.text || '');
    const hit = (list) => list.some((b) => {
      if (b.ttl && now - b.at > b.ttl * HOUR) return false; // 灰名单 TTL 到期失效
      return tags.includes(b.tag) || (b.tag.length >= 2 && text.includes(b.tag));
    });
    let bias = 0;
    if (hit(this.state.bias.white)) bias += BIAS_CAP;
    if (hit(this.state.bias.gray)) bias -= BIAS_CAP;
    return clamp(bias, -BIAS_CAP, BIAS_CAP);
  }

  // === 活跃层维护 ===
  _entryFrom(evt) {
    return {
      id: evt.id,
      at: evt.at,
      day: evt.day,
      kind: evt.kind,
      source: evt.source,
      text: evt.text,
      tags: evt.tags,
      entities: evt.entities || [],
      topics: evt.topics || [],
      initWeight: evt.initWeight,
      halfLife: evt.halfLife,
      uses: [],
      lastUse: evt.at,
      count: 1,
      recoverCount: 0,
      pin: false,
      hostBoost: 0,
      meta: evt.meta || null,
    };
  }

  _mergeKey(e) {
    // 同一天同一类事件合并（例如"上午课程-听歌"重复出现）
    return e.kind + '|' + e.source + '|' + String(e.text).slice(0, 24);
  }

  _upsertActive(evt, { immediate } = {}) {
    const list = this.state.active;
    if (evt.kind === 'dream') {
      // 梦境产物：独立缓存，TTL 到期硬删，不进遗忘层
      list.push(this._entryFrom(evt));
      this.save();
      return;
    }
    const key = this._mergeKey(evt);
    const hit = immediate ? list.find((x) => this._mergeKey(x) === key) : null;
    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.lastUse = evt.at;
      hit.initWeight = Math.min(hit.initWeight * 1.08, 3.0); // 重复出现略增强重要性（饱和）
      // 日记同日合并：刷新心理活动与触发信息，避免情绪变化被吞掉
      if (evt.source === 'journal' && evt.meta) {
        hit.meta = evt.meta;
        hit.initWeight = Math.max(hit.initWeight, evt.initWeight);
      }
      this.save();
      return;
    }
    list.push(this._entryFrom(evt));
    this._supersede(evt);
    this._trimActive();
    this.save();
  }

  /**
   * 冲突消解（第三层标签的定位用途）：同一来源、同一实体、主题高度重合 → 视为同一件事。
   * 旧条不删、不静默：降入遗忘层 + 写审计，保证可回溯（8.4-② 禁止静默销账）。
   * 只对 fact / pact 生效；经历（episode）是流水，不做覆盖。
   */
  _supersede(evt) {
    if (!['fact', 'pact'].includes(evt.kind)) return null;
    const mine = { entities: evt.entities || [], topics: evt.topics || [] };
    if (!mine.entities.length) return null;
    const victim = this.state.active.find((e) => e.id !== evt.id
      && ['fact', 'pact'].includes(e.kind)
      && e.source === evt.source
      && String(e.text) !== String(evt.text)
      && sameAbout(e, mine) >= 0.7);
    if (!victim) return null;
    this.state.active = this.state.active.filter((e) => e.id !== victim.id);
    victim.supersededBy = evt.id;
    victim.initWeight = Number(victim.initWeight) * 0.35; // 降权而不是清空，仍可被梦境追回
    victim.lastUse = evt.at;
    this.state.forgetting.push(victim);
    this.state.audit.push({
      at: evt.at, type: 'supersede', id: victim.id, by: 'system',
      text: String(victim.text).slice(0, 60),
      reason: '被新记忆覆盖（#' + evt.id + '：' + String(evt.text).slice(0, 40) + '）',
    });
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    return victim.id;
  }

  _trimActive() {
    const now = this.now();
    const list = this.state.active;
    if (list.length <= ACTIVE_MAX) return;
    // 超出上限：把权重最低的（非 pin）放进遗忘层，而不是直接删
    const scored = list.map((e) => ({ e, w: this.weightOf(e, now).weight })).sort((a, b) => a.w - b.w);
    const drop = list.length - ACTIVE_MAX;
    let dropped = 0;
    for (const item of scored) {
      if (dropped >= drop) break;
      if (item.e.pin) continue;
      const idx = list.indexOf(item.e);
      if (idx >= 0) {
        list.splice(idx, 1);
        this.state.forgetting.push(item.e);
        dropped++;
      }
    }
  }

  // === 日结打包（8.4-④）===
  packDay(dateKeyStr = dayKey(this.now() - DAY)) {
    if (this.state.packedDays.includes(dateKeyStr)) return { day: dateKeyStr, added: 0, skipped: true };
    const evts = this.readEvents(dateKeyStr);
    let added = 0;
    const now = this.now();
    for (const evt of evts) {
      const key = this._mergeKey(evt);
      const exists = this.state.active.find((x) => this._mergeKey(x) === key) || this.state.forgetting.find((x) => this._mergeKey(x) === key);
      if (exists) continue;
      const entry = this._entryFrom(evt);
      const w = this.weightOf(entry, now);
      if (w.forgotten) this.state.forgetting.push(entry);
      else this.state.active.push(entry);
      added++;
    }
    // 打包后立刻把低于阈值的活跃条目降级
    const keep = [];
    for (const e of this.state.active) {
      if (this.weightOf(e, now).forgotten) this.state.forgetting.push(e);
      else keep.push(e);
    }
    this.state.active = keep;
    this.state.packedDays.push(dateKeyStr);
    this._gcDreams(now);
    this._trimActive();
    this.save();
    return { day: dateKeyStr, added, active: this.state.active.length, forgetting: this.state.forgetting.length };
  }

  /** 启动时补打包所有未处理的历史分片 */
  bootstrap(daysBack = 3) {
    const res = [];
    for (let i = 1; i <= daysBack; i++) {
      const d = dayKey(this.now() - i * DAY);
      if (!this.state.packedDays.includes(d)) {
        const r = this.packDay(d);
        if (!r.skipped) res.push(r);
      }
    }
    return res;
  }

  // === 检索（标签召回 → 白灰加权 → 权重重排 → top-K）===
  /**
   * @param {string} query
   * @param {object} o { k, layer:'active'|'forgetting', allowJournal, markUse }
   */
  recall(query, o = {}) {
    const now = o.now || this.now();
    const k = Math.max(1, Math.min(12, o.k || 4));
    const words = tokenize(query);
    const q = tagOf(query);                     // 查询侧也走同一套标签体系
    const pool = o.layer === 'forgetting' ? this.state.forgetting : this.state.active;
    const onlyTags = Array.isArray(o.tags) && o.tags.length ? o.tags : null; // 按标签定向检索
    if (!words.length && !q.entities.length && !q.topics.length && !onlyTags) return [];
    const out = [];
    for (const e of pool) {
      // 日记隔离：一般对话永不检索，只有宿主主动提及日记时才允许（8.6-4）
      const isJournal = e.source === 'journal';
      if (o.allowJournal ? !isJournal : isJournal) continue;
      // 梦境产物不作为事实素材（8.7）；追回的真实记忆不受限
      if (e.kind === 'dream' && e.source === 'dream') continue;
      const text = String(e.text || '');
      const ents = Array.isArray(e.entities) ? e.entities : [];
      const tops = Array.isArray(e.topics) ? e.topics : [];
      const tagHit = onlyTags ? onlyTags.filter((t) => ents.includes(t) || tops.includes(t)).length : 0;
      if (onlyTags && !tagHit) continue;
      // 三层命中：实体 > 主题 > 词面兜底
      const eHit = q.entities.filter((x) => ents.includes(x)).length;
      const tHit = q.topics.filter((x) => tops.includes(x)).length;
      const wHits = words.filter((t) => (e.tags || []).includes(t) || text.includes(t));
      if (!eHit && !tHit && !wHits.length && !tagHit) continue; // 标签召回：无命中不进候选
      const wordRate = wHits.length / Math.min(words.length || 1, 12);
      const rel = Math.min(1.5, eHit * 0.7 + tHit * 0.4 + wordRate * 0.35 + tagHit * 0.5);
      const w = this.weightOf(e, now);
      if (w.forgotten && o.layer !== 'forgetting') continue;
      const bias = this.biasOf(e, now);
      const score = w.weight * (1 + 0.7 * rel) * (1 + bias);
      out.push({ entry: e, score, weight: w.weight, hits: eHit + tHit + wHits.length, eHit, tHit, bias });
    }
    out.sort((a, b) => b.score - a.score);
    const top = out.slice(0, k);
    if (o.markUse !== false) {
      for (const r of top) {
        r.entry.uses = (r.entry.uses || []).concat(now).slice(-50);
        r.entry.lastUse = now; // 每次使用重置衰减计时
      }
      if (top.length) this.save();
    }
    return top.map((r) => ({
      id: r.entry.id, text: r.entry.text, tags: r.entry.tags,
      entities: r.entry.entities || [], topics: r.entry.topics || [],
      labels: (r.entry.entities || []).concat(r.entry.topics || []),
      source: r.entry.source, kind: r.entry.kind, at: r.entry.at,
      score: Number(r.score.toFixed(3)), weight: Number(r.weight.toFixed(3)),
      bias: r.bias, hits: r.hits, eHit: r.eHit, tHit: r.tHit,
    }));
  }

  /** 常驻记忆目录（8.5：模糊时看常驻目录），只取标题，成本极低 */
  indexLine(k = 3) {
    const now = this.now();
    const list = this.state.active
      .filter((e) => e.source !== 'journal' && !(e.kind === 'dream' && e.source === 'dream'))
      .map((e) => ({ e, w: this.weightOf(e, now).weight }))
      .filter((x) => x.w > 0)
      .sort((a, b) => b.w - a.w)
      .slice(0, k);
    return list.map((x) => String(x.e.text).replace(/\s+/g, ' ').slice(0, 16));
  }

  /** 规则前置的第二条：标签强命中（实体/主题命中且权重够高）也算"这问题碰上了旧事" */
  shouldRecallByTag(text, o = {}) {
    const minW = Number(o.minWeight) || 1.2;
    const r = this.recall(text, { k: 1, markUse: false });
    return Boolean(r.length && (r[0].eHit || r[0].tHit) && r[0].weight >= minW);
  }

  /** 被动检索判定（规则先行：指代词命中 + 闲聊挡掉） */
  shouldRecall(text) {
    const s = String(text || '').trim();
    if (!s || s.length < 2) return false;
    if (SMALLTALK.test(s)) return false;
    return ANAPHORA.test(s);
  }

  /**
   * 组装注入用的记忆段落：被动检索结果 + 常驻目录。
   * 返回纯文本，由调用方拼进 system。
   */
  contextFor(text, o = {}) {
    const allowJournal = /日记/.test(String(text || ''));
    const triggered = this.shouldRecall(text) || allowJournal || this.shouldRecallByTag(text);
    const hits = triggered ? this.recall(text, { k: o.k || 4, allowJournal }) : [];
    const idx = this.indexLine(o.indexK || 3);
    const lines = [];
    if (hits.length) {
      lines.push('【你记得的事】（和当前话题有关就自然提一句，别编造；无关就别硬提）');
      for (const h of hits) {
        const when = this._when(h.at);
        const mark = h.source === 'dream' ? '【梦境记录·非真实事件】' : h.source === 'journal' ? '【日记·仅你自己知道】' : '';
        lines.push('- ' + mark + when + '：' + String(h.text).slice(0, 60));
      }
    } else if (idx.length) {
      lines.push('【记忆目录】（想起细节就说出来，别编）');
      for (const t of idx) lines.push('- ' + t);
    }
    return lines.length ? lines.join('\n') : '';
  }

  _when(ts) {
    const d = new Date(ts);
    const now = new Date(this.now());
    const sameDay = d.toDateString() === now.toDateString();
    const p = (n) => String(n).padStart(2, '0');
    return (sameDay ? '今天' : d.getMonth() + 1 + '月' + d.getDate() + '日') + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // === 遗忘层 ===
  /** 逐轮按比例删除（8.4-④：每轮按更陡半衰期计算，逐轮按比例删，不一次全删） */
  forgetTick(ratio = 0.15) {
    const now = this.now();
    const list = this.state.forgetting;
    if (!list.length) return { removed: 0 };
    // 深度：按陡峭半衰期（最多 2 小时）算当前 B，越负越深
    const scored = list.map((e) => {
      const steep = { ...e, halfLife: Math.min(Number(e.halfLife) || 24, 2) };
      const w = this.weightOf(steep, now);
      const depth = -(w.B / Math.max(0.01, e.initWeight)); // 0 → 1 → 2
      return { e, depth };
    }).sort((a, b) => b.depth - a.depth);
    const n = Math.max(1, Math.round(list.length * clamp(ratio, 0.01, 1)));
    const victims = new Set(scored.slice(0, n).map((x) => x.e));
    this.state.forgetting = list.filter((e) => !victims.has(e));
    this.save();
    return { removed: victims.size, left: this.state.forgetting.length };
  }

  /**
   * 梦境取材：从遗忘层 + 活跃层（筛选层）合并池里完全随机抽一条（2026-11-22 改）。
   * 不再按遗忘深度递减概率、不再受 RECOVER_MAX 次数门槛限制；纯 uniform 抽取。
   * 排除：pin 条目、梦境产物本身、日记（source=journal，隐私隔离 8.6-4）。
   * 抽中遗忘层条目仍按"唯一复活通道"移回活跃层并重置衰减；抽中活跃层条目原位返回。
   */
  dreamRecall({ rng = Math.random } = {}) {
    const now = this.now();
    const usable = (e) => !e.pin && e.kind !== 'dream' && e.source !== 'journal';
    const forget = this.state.forgetting.filter(usable);
    const active = this.state.active.filter(usable);
    const cands = forget.concat(active);
    if (!cands.length) return null;
    const picked = cands[Math.floor(rng() * cands.length)];
    const fromForget = this.state.forgetting.some((e) => e.id === picked.id);
    if (fromForget) {
      picked.recoverCount = (picked.recoverCount || 0) + 1;
      picked.lastUse = now; // 复活后重置衰减计时
      picked.uses = [];
      this.state.forgetting = this.state.forgetting.filter((e) => e.id !== picked.id);
      this.state.active.push(picked);
      this.save();
    }
    return picked;
  }

  /**
   * 日记触发判定（8.6-⑤ 触发式写的概率版，2026-11-22 改）。
   * 默认"概率命中才写"，不是必然事件；宿主要求（force）时必写。
   * 心理活动 mental={valence,label,sign} 影响概率：|valence| 越大越想写。
   * @returns {{write:boolean, p:number, reason:string}}
   */
  journalShouldWrite({ mental = null, force = false, rng = Math.random } = {}) {
    if (force) return { write: true, p: 1, reason: 'host' };
    const v = Math.abs(Number(mental && mental.valence) || 0);
    const p = clamp(JOURNAL_BASE_P + JOURNAL_MOOD_GAIN * v, 0, 1);
    return { write: rng() < p, p: Number(p.toFixed(3)), reason: 'probability' };
  }

  /**
   * 写一条日记（source=journal，隐私隔离；一般对话永不召回）。
   * 心理活动赋值进 meta，并影响内容权重：|valence| 越大，initWeight 越高。
   * @param {{text:string, mental?:object, force?:boolean, rng?:Function, at?:number}} o
   */
  journalWrite({ text, mental = null, force = false, rng = Math.random, at } = {}) {
    const body = String(text || '').trim();
    if (!body) return { written: false, reason: 'empty' };
    const decision = this.journalShouldWrite({ mental, force, rng });
    if (!decision.write) return { written: false, ...decision };
    const v = Math.abs(Number(mental && mental.valence) || 0);
    const evt = this.addEvent({
      text: body,
      kind: 'fact',          // journal 走 alias → fact；隔离靠 source=journal
      source: 'journal',
      at: Number(at) || this.now(),
      initWeight: PRESETS.journal.initWeight * (1 + v), // 情绪越强，日记权重越高
      meta: {
        mental: mental ? {
          valence: Number(mental.valence) || 0,
          label: String(mental.label || ''),
          sign: Number(mental.sign) || 0,
        } : null,
        trigger: decision.reason,
        probability: decision.p,
      },
    });
    if (evt) this._appendDiaryFile(evt, mental, decision);
    return { written: Boolean(evt), ...decision, event: evt };
  }

  /** 日记同步落一份人类可读文件：diary/YYYY-MM-DD.md（追加，不影响总库/活跃层） */
  _appendDiaryFile(evt, mental, decision) {
    try {
      fs.mkdirSync(this.diaryDir, { recursive: true });
      const at = new Date(evt.at);
      const hh = String(at.getHours()).padStart(2, '0');
      const mm = String(at.getMinutes()).padStart(2, '0');
      const mood = mental && mental.label ? mental.label : '平静';
      const trigger = decision.reason === 'host' ? '宿主要求' : '概率触发 ' + decision.p;
      const block = '\n## ' + hh + ':' + mm + '\n\n' + evt.text + '\n\n> 心情：' + mood + ' · ' + trigger + '\n';
      fs.appendFileSync(path.join(this.diaryDir, evt.day + '.md'), block, 'utf8');
    } catch (err) {
      console.error('[memory] 日记文件落盘失败:', err.message);
    }
  }

  /** 梦境缓存到期硬清除（绕过权重公式，绝不进遗忘层） */
  _gcDreams(now = this.now()) {
    const before = this.state.active.length + this.state.forgetting.length;
    const alive = (e) => !(e.kind === 'dream' && e.source === 'dream' && now - e.at > DREAM_TTL);
    this.state.active = this.state.active.filter(alive);
    this.state.forgetting = this.state.forgetting.filter(alive);
    return before - (this.state.active.length + this.state.forgetting.length);
  }

  gc() { const n = this._gcDreams(); if (n) this.save(); return n; }

  // === 宿主侧操作 ===
  list({ layer = 'active', q = '', tag = '', kind = '', limit = 100 } = {}) {
    const pool = layer === 'forgetting' ? this.state.forgetting : layer === 'all' ? this.state.active.concat(this.state.forgetting) : this.state.active;
    const now = this.now();
    let rows = pool.map((e) => {
      const w = this.weightOf(e, now);
      return {
        id: e.id, at: e.at, day: e.day, kind: e.kind, source: e.source, text: e.text,
        tags: e.tags, entities: e.entities || [], topics: e.topics || [],
        labels: (e.entities || []).concat(e.topics || []),
        initWeight: Number(e.initWeight.toFixed(2)), halfLife: e.halfLife,
        weight: Number(w.weight.toFixed(3)), A: Number(w.A.toFixed(2)), count: e.count || 1,
        recoverCount: e.recoverCount || 0, pin: Boolean(e.pin),
        supersededBy: e.supersededBy || null,
        layer: this.state.forgetting.includes(e) ? 'forgetting' : 'active',
      };
    });
    if (kind) rows = rows.filter((r) => r.kind === kind);
    if (tag) rows = rows.filter((r) => r.labels.includes(tag));
    if (q) {
      const t = String(q);
      rows = rows.filter((r) => r.text.includes(t) || (r.tags || []).some((x) => x.includes(t)) || r.labels.some((x) => x.includes(t)));
    }
    rows.sort((a, b) => b.at - a.at);
    return rows.slice(0, limit);
  }

  /** 标签统计（面板标签栏 + 按标签筛选的数据源） */
  tags({ layer = 'active' } = {}) {
    const pool = layer === 'forgetting' ? this.state.forgetting : this.state.active;
    const count = (key) => {
      const m = new Map();
      for (const e of pool) for (const t of e[key] || []) m.set(t, (m.get(t) || 0) + 1);
      return Array.from(m.entries()).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
    };
    return { entities: count('entities'), topics: count('topics'), kinds: count('kind') };
  }

  /** 销账/删除：留痕且返回痕迹（禁止静默销账，8.4-②） */
  remove(id, { by = 'host', reason = '' } = {}) {
    const inActive = this.state.active.find((e) => e.id === id);
    const inForget = this.state.forgetting.find((e) => e.id === id);
    const target = inActive || inForget;
    if (!target) return null;
    this.state.active = this.state.active.filter((e) => e.id !== id);
    this.state.forgetting = this.state.forgetting.filter((e) => e.id !== id);
    const trace = { at: this.now(), id, text: String(target.text).slice(0, 60), by, reason };
    this.state.audit.push(trace);
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    this.save();
    return trace;
  }

  /** 宿主修正标签（错标/补标）：标签是分类不是事实，宿主可直接改 */
  setLabels(id, { entities, topics } = {}) {
    const e = this.state.active.find((x) => x.id === id) || this.state.forgetting.find((x) => x.id === id);
    if (!e) return null;
    if (Array.isArray(entities)) e.entities = entities.filter(Boolean).slice(0, 8);
    if (Array.isArray(topics)) e.topics = topics.filter(Boolean).slice(0, 8);
    this.state.audit.push({
      at: this.now(), type: 'relabel', id, by: 'host',
      text: String(e.text).slice(0, 60),
      reason: '标签改为 ' + (e.entities || []).concat(e.topics || []).join('/'),
    });
    this.save();
    return { id, entities: e.entities, topics: e.topics };
  }

  /** 宿主硬加权：pin 后永不衰减、永不遗忘 */
  pin(id, value = true, boost = 0) {
    const e = this.state.active.find((x) => x.id === id) || this.state.forgetting.find((x) => x.id === id);
    if (!e) return null;
    e.pin = Boolean(value);
    e.hostBoost = Number(boost) || 0;
    this.save();
    return e;
  }

  stats() {
    const now = this.now();
    return {
      active: this.state.active.length,
      forgetting: this.state.forgetting.length,
      packedDays: this.state.packedDays.length,
      audit: this.state.audit.length,
      bias: { white: this.state.bias.white.length, gray: this.state.bias.gray.length },
      topWeight: this.state.active.slice(0, 50).map((e) => this.weightOf(e, now).weight).sort((a, b) => b - a)[0] || 0,
      dir: this.dir,
    };
  }

  audits(limit = 50) { return this.state.audit.slice(-limit).reverse(); }
}

module.exports = {
  Memory, PRESETS, KINDS, KIND_ALIAS, tokenize, dayKey, scoreStrength, tagOf,
  HOUR, DAY, DECAY_CAP, FORGET_K, BIAS_CAP, RECOVER_MAX, DREAM_TTL, JOURNAL_BASE_P, JOURNAL_MOOD_GAIN,
};
