'use strict';
const { applyConceptBias } = require('./concept/recallBias');   /* 9.x 唯一使用点 */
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
// 阶段1：仅导出工具类，onnxruntime-node 在 embed.js 内惰性 require，不影响无模型环境
const { LocalEmbedder } = require('./embed');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// === 公式常量 ===
const DECAY_CAP = -2;      // 衰减值下限，到 -2 停住
const FORGET_K = -0.5;     // 遗忘阈值系数（相对初始权重）
const RECENT_STEP = 0.15;  // 窗口内每用一次加分（× 初始权重）
const RECENT_CAP = 0.6;    // 近期加分封顶
const BIAS_CAP = 0.2;      // 白/灰名单召回加权 ±20% 封顶
// 可调公式参数（宿主面板可改，落 state.formula；常量保留为默认值与兼容导出）
const DEFAULT_FORMULA = {
  decayCap: DECAY_CAP, forgetK: FORGET_K,
  recentStep: RECENT_STEP, recentCap: RECENT_CAP, biasCap: BIAS_CAP,
};
const DREAM_TTL = DAY;     // 梦境缓存 TTL：昨天做梦、今天还记得、明天全忘
const RECOVER_MAX = 2;     // 单条记忆最多被梦境追回次数（历史记账用，梦境选材已改完全随机）
const JOURNAL_BASE_P = 0.25;   // 日记触发基础概率（无心理活动时）
const JOURNAL_MOOD_GAIN = 0.5; // 心理活动 |valence| 每点提升的触发概率
// v0.5.1：撤掉回流件占比配额。防自我回声由既有的 journal/dream 隐私隔离完成
//（recall / indexLine 默认排除，contextFor 加「仅你自己知道」标注，dreamRecall 的 usable 排除 journal）。
// 再加一道配额属于叠床架屋，且对真实回流件（source:'journal'）根本不可达。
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

/** ISO 周档键：2026-11-22（周日）→ 2026-W47，用于二级库按周分档 */
function weekKey(at) {
  const d = new Date(at);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum); // 取本周四，保证跨年周归属正确
  const y = t.getUTCFullYear();
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4);
  week1Mon.setUTCDate(jan4.getUTCDate() - jan4Day + 1);
  const w = 1 + Math.round((t - week1Mon) / (7 * 86400000));
  return y + '-W' + String(w).padStart(2, '0');
}

const INDEX_KINDS = {
  dream: '梦境', diary: '日记', forgetting: '遗忘层',
  active: '筛选记忆', mental: '心理活动', 会话: '会话',
  // 记忆库 P1：离线语义层的宿主审阅面；单向、可丢弃、绝不进 recall
  proposals: '提案',
};

class Memory {
  constructor(opts = {}) {
    this.dir = opts.dir || path.join(process.cwd(), 'memory-data');
    this.eventDir = path.join(this.dir, 'events');
    this.diaryDir = opts.diaryDir || path.join(path.dirname(this.dir), 'diary');
    this.statePath = path.join(this.dir, 'state.json');
    // 二级库：面向宿主检索的分类存档；总库 events/*.jsonl 保持 append-only 不变
    // 结构：二级库/<类别>/<ISO周>.md，例如 二级库/梦境/2026-W47.md
    this.indexDir = opts.indexDir || path.join(path.dirname(this.dir), '二级库');
    this.indexKinds = INDEX_KINDS;
    // 9.x 认知层：已审阅概念账（data-dir 根/concepts.jsonl），惰性加载
    this.conceptsPath = path.join(path.dirname(this.dir), 'concepts.jsonl');
    this._approvedConcepts = null;
    this._conceptsMtime = 0;
    this.indexFile = (kind, at) =>
      path.join(this.indexDir, this.indexKinds[kind] || kind, weekKey(at || this.now()) + '.md');
    this._now = typeof opts.now === 'function' ? opts.now : Date.now;
    // 阶段1：向量召回臂（纯数值，可选）。默认关闭；思维层传 queryVec 才启用。
    this.vecPath = opts.vecPath || path.join(this.dir, 'embeddings.json');
    this._vecCache = null;          // { id: Float32Array } 惰性加载
    this._vecMtime = 0;
    // V1.0 recall 落盘节流：markUse 先改内存并标脏，满 5 次或 3 秒才 save
    this._dirty = false;
    this._dirtyCount = 0;
    this._lastFlushAt = Date.now();
    this._flushTimer = null;
    this.state = {
      version: 2,
      seq: 0,
      active: [],
      forgetting: [],
      bias: { white: [], gray: [] },
      audit: [],
      packedDays: [],
      formula: { ...DEFAULT_FORMULA },
      meta: { createdAt: this._now() },
    };
    this.load();
    this._initIndex();
    this.syncIndex();
  }

  now() { return this._now(); }

  /** 9.x：读取宿主审阅通过的 concepts.jsonl（state==='approved'）；零概念返回 [] */
  _loadApprovedConcepts() {
    try {
      const st = fs.statSync(this.conceptsPath);
      if (this._approvedConcepts && st.mtimeMs === this._conceptsMtime) return this._approvedConcepts;
      const rows = fs.readFileSync(this.conceptsPath, 'utf8').split(/\r?\n/)
        .filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } });
      this._approvedConcepts = rows.filter((c) => c && c.state === 'approved');
      this._conceptsMtime = st.mtimeMs;
      return this._approvedConcepts;
    } catch (_) { return []; }
  }

  // === 向量召回臂（阶段1）===
  /** 惰性加载独立向量文件；返回 null 表示向量臂不可用（自动降级词表模式） */
  _vectors() {
    try {
      if (!fs.existsSync(this.vecPath)) return null;
      const mtime = fs.statSync(this.vecPath).mtimeMs;
      if (this._vecCache && mtime === this._vecMtime) return this._vecCache;
      const raw = JSON.parse(fs.readFileSync(this.vecPath, 'utf8'));
      const map = new Map();
      const vecs = raw.vectors || {};
      for (const id of Object.keys(vecs)) {
        const arr = vecs[id];
        if (!Array.isArray(arr)) continue;
        const f = new Float32Array(arr.length);
        let norm = 0;
        for (let i = 0; i < arr.length; i++) { f[i] = arr[i]; norm += f[i] * f[i]; }
        norm = Math.sqrt(norm) || 1;
        for (let i = 0; i < f.length; i++) f[i] /= norm;
        map.set(id, f);
      }
      this._vecCache = map;
      this._vecMtime = mtime;
      return map;
    } catch (e) {
      console.error('[memory] 向量索引加载失败，退回词表:', e.message);
      return null;
    }
  }

  /** 倒数排名融合常数（阶段0标定：c=5，rank1/rank12 权重差 65%） */
  rrfC() { return 5; }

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
          formula: { ...DEFAULT_FORMULA, ...(saved.formula || {}) },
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
    /* v0.8.2 */
    // 磁盘比内存新（外部迁移刚落盘）→ 先合并迁移结果，不盲写内存态。
    // 修 v0.8.1 回执：00:00 日结把 e20 重复 / 17 条旧 journal 倒灌回来。
    try {
      if (fs.existsSync(this.statePath)) {
        const disk = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        const dStamp = disk && disk.meta && disk.meta.migrationStamp;
        const mStamp = this.state && this.state.meta && this.state.meta.migrationStamp;
        if (dStamp && dStamp !== mStamp) {
          this.state.meta = Object.assign({}, this.state.meta, disk.meta);
          if (Array.isArray(disk.active) && disk.active.length < (this.state.active || []).length) {
            const seen = new Set();
            this.state.active = disk.active.filter((e) => {
              if (seen.has(e.id)) return false; seen.add(e.id); return true;
            });
          }
        }
      }
    } catch (_) { /* 磁盘不可读 → 保持原行为 */ }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state));
    } catch (e) {
      console.error('[memory] 状态保存失败:', e.message);
    }
    this.syncIndexSnapshot();
  }

  // V1.0：recall 的 markUse 只改内存 + 标脏，避免每次检索全量落盘。
  // 语义不变：uses/lastUse 已写入内存，下一次 recall 立即可见；落盘延迟 ≤3s。
  markDirty() {
    this._dirty = true;
    this._dirtyCount = (Number(this._dirtyCount) || 0) + 1;
    if (this._dirtyCount >= 5 || Date.now() - (this._lastFlushAt || 0) >= 3000) {
      this.flushPending();
      return;
    }
    if (!this._flushTimer) {
      const self = this;
      this._flushTimer = setTimeout(() => self.flushPending(), 3000);
      if (this._flushTimer && typeof this._flushTimer.unref === 'function') this._flushTimer.unref();
    }
  }

  // V1.0：导出供 main.js 在 process exit 前调用（main.js 由他人改，此处只导出）。
  flushPending() {
    if (this._flushTimer) { clearTimeout(this._flushTimer); this._flushTimer = null; }
    if (!this._dirty) return false;
    this._dirty = false;
    this._dirtyCount = 0;
    this._lastFlushAt = Date.now();
    this.save();
    return true;
  }

  // === 二级库（面向宿主检索的分类存档，统一 Markdown；总库 events/* 不动）===
  _stamp(at) {
    const d = new Date(at || this.now());
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  _indexHead(kind, at) {
    const wk = weekKey(at || this.now());
    const heads = {
      dream: '# 梦境 · ' + wk + '\n\n> 每次做梦随机抽中的记忆。按时间顺序追加。\n',
      diary: '# 日记 · ' + wk + '\n\n> 私密日记正文与当时的心理活动。按时间顺序追加。\n',
      mental: '# 心理活动 · ' + wk + '\n\n> 每次计算出的心情（valence / label / sign）。按时间顺序追加。\n',
      会话: '# 会话 · ' + wk + '\n\n> 宿主与桌宠的完整对话（双方），按周归档，块内含日期。\n',
    };
    return heads[kind] || ('# ' + (this.indexKinds[kind] || kind) + ' · ' + wk + '\n');
  }

  _initIndex() {
    try {
      fs.mkdirSync(this.indexDir, { recursive: true });
      for (const name of Object.values(this.indexKinds)) {
        fs.mkdirSync(path.join(this.indexDir, name), { recursive: true });
      }
      this._migrateFlatIndex();
      this._migrateConvDir();
      const now = this.now();
      for (const kind of ['dream', 'diary', 'mental', '会话']) {
        const f = this.indexFile(kind, now);
        if (!fs.existsSync(f)) fs.writeFileSync(f, this._indexHead(kind, now), 'utf8');
      }
    } catch (e) { console.error('[memory] 二级库初始化失败:', e.message); }
  }

  // 旧版平铺 二级库/<类别>.md → 二级库/<类别>/<周>.md（按块内日期分流，历史不丢）
  _migrateFlatIndex() {
    try {
      for (const [kind, name] of Object.entries(this.indexKinds)) {
        const oldFile = path.join(this.indexDir, name + '.md');
        if (!fs.existsSync(oldFile)) continue;
        const txt = fs.readFileSync(oldFile, 'utf8');
        if (kind === 'active' || kind === 'forgetting') { fs.unlinkSync(oldFile); continue; }
        const parts = txt.split(/^## /m);
        const head = parts.shift() || '';
        const buckets = new Map();
        for (const p of parts) {
          if (!p.trim()) continue;
          const m = p.match(/^(\d{4})-(\d{2})-(\d{2})/);
          const at = m ? Date.parse(m[0] + 'T12:00:00') : this.now();
          const wk = weekKey(at);
          if (!buckets.has(wk)) buckets.set(wk, []);
          buckets.get(wk).push('## ' + p.trimEnd());
        }
        for (const [wk, blocks] of buckets) {
          const f = path.join(this.indexDir, name, wk + '.md');
          const base = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trimEnd()
            : (head.trim() ? head.trimEnd() : this._indexHead(kind, Date.parse(wk.slice(0, 4) + '-01-01T12:00:00')).trimEnd());
          fs.writeFileSync(f, base + '\n\n' + blocks.join('\n\n') + '\n', 'utf8');
        }
        fs.unlinkSync(oldFile);
      }
    } catch (e) { console.error('[memory] 二级库迁移失败:', e.message); }
  }

  // 旧版 会话/YYYY-MM-DD.md → 二级库/会话/<周>.md
  _migrateConvDir() {
    try {
      const oldDir = path.join(path.dirname(this.dir), '会话');
      if (!fs.existsSync(oldDir)) return;
      for (const f of fs.readdirSync(oldDir).filter((x) => /^\d{4}-\d{2}-\d{2}\.md$/.test(x))) {
        const day = f.replace(/\.md$/, '');
        const at = Date.parse(day + 'T12:00:00');
        const txt = fs.readFileSync(path.join(oldDir, f), 'utf8');
        const body = txt.replace(/^# .*\n/, '').replace(/^> .*\n?/gm, '')
          .replace(/^## (\d{2}:\d{2}:\d{2})/gm, '## ' + day + ' $1').trim();
        const target = this.indexFile('会话', at);
        const head = fs.existsSync(target) ? '' : this._indexHead('会话', at);
        fs.appendFileSync(target, '\n' + head + body + '\n', 'utf8');
        fs.unlinkSync(path.join(oldDir, f));
      }
      try { fs.rmdirSync(oldDir); } catch {}
    } catch (e) { console.error('[memory] 会话档案迁移失败:', e.message); }
  }

  _appendMd(kind, at, block) {
    try {
      const f = this.indexFile(kind, at);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (!fs.existsSync(f)) fs.writeFileSync(f, this._indexHead(kind, at), 'utf8');
      fs.appendFileSync(f, '\n' + block + '\n', 'utf8');
    } catch (e) { console.error('[memory] 二级库追加失败:', e.message); }
  }

  _readAllMd(kind) {
    try {
      const dir = path.join(this.indexDir, this.indexKinds[kind] || kind);
      return fs.readdirSync(dir).filter((f) => /\.md$/.test(f)).sort()
        .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    } catch { return ''; }
  }

  _writeMd(kind, at, head, rows) {
    try {
      const f = this.indexFile(kind, at);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, head + '\n' + rows.join('\n') + (rows.length ? '\n' : ''), 'utf8');
    } catch (e) { console.error('[memory] 二级库写入失败:', e.message); }
  }

  // 快照型：筛选记忆 / 遗忘层全量重写为 md 表格，与 state 保持一致
  syncIndexSnapshot() {
    try {
      const now = this.now();
      const headOf = (title, desc, n) =>
        '# ' + title + '\n\n> ' + desc + '\n>\n> 共 ' + n + ' 条 · 自动刷新于 ' + this._stamp(now) + '\n';
      const cols = '| 时间 | 编号 | 类型 | 来源 | 权重 | 固定 | 内容 |\n|---|---|---|---|---|---|---|';
      const row = (e) => {
        const w = Number(this.weightOf(e, now).weight.toFixed(3));
        const cell = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
        return '| ' + this._stamp(e.at) + ' | ' + cell(e.id) + ' | ' + cell(e.kind) + ' | '
          + cell(e.source) + ' | ' + w + ' | ' + (e.pin ? '是' : '否') + ' | ' + cell(e.text) + ' |';
      };
      const a = this.state.active, f = this.state.forgetting;
      this._writeMd('active', now,
        headOf('筛选记忆 · ' + weekKey(now), '经过权重筛选、参与日常检索的记忆。此文件随记忆状态自动刷新。', a.length) + '\n' + cols,
        a.map(row));
      this._writeMd('forgetting', now,
        headOf('遗忘层 · ' + weekKey(now), '已判定遗忘、不参与常规检索的记忆。此文件随记忆状态自动刷新。', f.length) + '\n' + cols,
        f.map(row));
    } catch (e) { console.error('[memory] 二级库快照同步失败:', e.message); }
  }

  // 一次性重建：事件型文件从总库回填，保证与历史一致（追加型，运行期记录不覆盖）
  syncIndex() {
    this._initIndex();
    this.syncIndexSnapshot();
    // 回填只做一次；运行期 logDiary/logMental 已实时追加，重复回填会造成同刻多篇重复
    const flag = path.join(this.indexDir, '.backfilled');
    if (fs.existsSync(flag)) return;
    try {
      const days = fs.readdirSync(this.eventDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
      const existing = {
        diary: this._readAllMd('diary'),
        mental: this._readAllMd('mental'),
      };
      for (const f of days) {
        for (const evt of this.readEvents(f.replace(/\.jsonl$/, ''))) {
          if (!evt || evt.source !== 'journal') continue;
          const m = evt.meta && evt.meta.mental;
          // 用「整块内容」做去重键：同一时刻写多篇也不会被误判为重复
          const dBlock = this._diaryMd(evt, evt.meta).trim();
          if (existing.diary.indexOf(dBlock) < 0) {
            this._appendMd('diary', evt.at, dBlock);
            existing.diary += '\n' + dBlock;
          }
          if (m) {
            const mBlock = this._mentalMd(evt.at, m, '日记').trim();
            if (existing.mental.indexOf(mBlock) < 0) {
              this._appendMd('mental', evt.at, mBlock);
              existing.mental += '\n' + mBlock;
            }
          }
        }
      }
      try { fs.writeFileSync(flag, this._stamp(this.now()), 'utf8'); } catch {}
    } catch (e) { console.error('[memory] 二级库回填失败:', e.message); }
  }

  _diaryMd(evt, meta) {
    const meta2 = meta || {};
    const t = meta2.trigger === 'host' ? '宿主要求' : ('概率 ' + (meta2.probability || 0));
    const m = meta2.mental;
    const mood = m ? (m.label || '') + '（valence ' + (m.valence || 0) + '）' : '未记录';
    const text = String(evt.text || '').replace(/\n/g, '\n\n');
    return '## ' + this._stamp(evt.at) + '\n\n- 触发：' + t + '\n- 心情：' + mood + '\n\n' + text;
  }

  _mentalMd(at, m, source) {
    const sign = Number(m.sign) || 0;
    const arrow = sign > 0 ? '↑' : (sign < 0 ? '↓' : '—');
    const kindName = { self: '她自己说的', directed: '冲她来的', empathy: '主人的情绪（感染）', topic: '只是话题' }[m.kind] || '';
    let out = '## ' + this._stamp(at) + '\n\n- 心情：**' + (m.label || '') + '** ' + arrow
      + '\n- valence：' + (Number(m.valence) || 0).toFixed(2)
      + '　唤醒：' + (Number(m.arousal) || 0).toFixed(2)
      + '　强度：' + (Number(m.intensity) || 0).toFixed(2)
      + '\n- 归属：' + (kindName || source || m.source || '');
    if (m.cause) out += '\n- 起因：' + String(m.cause).replace(/\n/g, ' ');
    if (m.note) out += '\n- 念头：' + m.note;
    if (m.expressed) out += '\n- 表达：说出口了' + (m.expression ? '（' + m.expression + '）' : '');
    return out;
  }

  logDream(entry) {
    if (!entry) return;
    const at = this.now();
    const src = entry.kind ? (entry.kind + ' / ' + (entry.source || '')) : (entry.source || '');
    this._appendMd('dream', at,
      '## ' + this._stamp(at) + '\n\n- 来源：' + src + '\n- 编号：' + (entry.id || '')
      + '\n\n> ' + String(entry.text || '').replace(/\n/g, ' '));
  }

  // 心理活动独立记录（节流：同一心情不重复记，避免噪声刷屏）
  logMental(mental, source = '') {
    if (!mental) return;
    const v = Number(mental.valence) || 0;
    const sign = Number(mental.sign) || 0;
    const label = String(mental.label || '');
    // 去重键带上归属与念头：话题型心情不变但"念头"不同，也要留痕
    const key = label + '|' + v.toFixed(2) + '|' + sign + '|' + (mental.kind || '') + '|' + (mental.note || '');
    if (this._lastMentalKey === key) return;
    this._lastMentalKey = key;
    this._appendMd('mental', this.now(), this._mentalMd(this.now(), mental, source || mental.source || ''));
  }

  logDiary(evt, mental, decision) {
    this._appendMd('diary', evt.at, this._diaryMd(evt, {
      trigger: (decision && decision.reason) || '',
      probability: (decision && decision.p) || 0,
      mental,
    }));
    if (mental) this.logMental(mental, '日记');
  }

  // === 对话档案：完整双方对话进总库（带 dialogue 标签，不进活跃层），并在二级库/会话按周留可读副本 ===
  recordDialogue(userText, replyText, petName = '小鱼') {
    const u = String(userText || '').trim();
    const a = String(replyText || '').trim();
    if (!u && !a) return null;
    const at = this.now();
    const words = tokenize(u + ' ' + a).slice(0, 16);
    const evt = {
      id: 'e' + (++this.state.seq), at, day: dayKey(at),
      kind: 'dialogue', source: 'chat',
      text: (u ? '主人：' + u : '') + (u && a ? '\n' : '') + (a ? String(petName || '小鱼') + '：' + a : ''),
      tags: ['对话', 'dialogue'].concat(words.filter((t) => t !== '对话')).slice(0, 16),
      entities: [], topics: [],
      initWeight: 0.4, halfLife: 168,
      meta: { dialogue: true, verified: false, user: u, reply: a },
    };
    try {
      fs.mkdirSync(this.eventDir, { recursive: true });
      fs.appendFileSync(this.eventFile(evt.day), JSON.stringify(evt) + '\n');
      this.save(); // 持久化 seq；快照型二级库顺带刷新
    } catch (e) { console.error('[memory] 对话入总库失败:', e.message); return null; }
    const clean = (s) => String(s || '').replace(/\n/g, '\n> ');
    this._appendMd('会话', at,
      '## ' + this._stamp(at) + '\n\n**主人**：' + clean(u) + '\n\n**' + (petName || '小鱼') + '**：' + clean(a));
    return evt;
  }

  /** 对话专用检索：只查总库 dialogue 事件，不碰活跃层（内容未必真实，默认不参与常规 recall） */
  recallDialogue(query, o = {}) {
    const words = tokenize(String(query || ''));
    const k = Math.max(1, Math.min(50, o.k || 10));
    const out = [];
    try {
      const days = fs.readdirSync(this.eventDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
      for (const f of days) {
        for (const e of this.readEvents(f.replace(/\.jsonl$/, ''))) {
          if (!e || e.kind !== 'dialogue') continue;
          const m = e.meta || {};
          const text = String(e.text || '') + ' ' + String(m.user || '') + ' ' + String(m.reply || '');
          const hit = words.filter((t) => text.includes(t)).length;
          if (words.length && !hit) continue;
          out.push({ ...e, hit });
        }
      }
    } catch (e) { console.error('[memory] 对话检索失败:', e.message); }
    out.sort((a, b) => (b.hit - a.hit) || (b.at - a.at));
    return out.slice(0, k);
  }

  /** 会话可读档案：按天过滤（day='all' 返回全部周档） */
  readDialogueMd(day) {
    const all = this._readAllMd('会话');
    if (!day || day === 'all') return all;
    const d = String(day).replace(/[^\d-]/g, '');
    const blocks = all.split(/(?=^## )/m).filter((b) => b.startsWith('## ' + d + ' '));
    return blocks.join('\n').trim();
  }

  dialogueDays() {
    const all = this._readAllMd('会话');
    const days = new Set();
    for (const m of all.matchAll(/^## (\d{4}-\d{2}-\d{2}) /gm)) days.add(m[1]);
    return [...days].sort().reverse();
  }

  eventFile(dateKeyStr) { return path.join(this.eventDir, dateKeyStr + '.jsonl'); }

  /**
   * 读某天的总库事件。
   * 默认过滤墓碑记录（op:'del'）——墓碑只服务重建，不参与任何常规读取，
   * 使 packDay / syncIndex / listTotal / recallDialogue 等现有调用点自动安全。
   * 只有重建器显式传 includeTombstones:true 才拿到原始行。
   * @param {string} dateKeyStr
   * @param {{includeTombstones?: boolean}} opts
   */
  readEvents(dateKeyStr, opts = {}) {
    const file = this.eventFile(dateKeyStr);
    if (!fs.existsSync(file)) return [];
    let rows = fs.readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
    if (!opts.includeTombstones) rows = rows.filter((e) => !(e && e.op === 'del'));
    return rows;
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
      // 阶段1：向量待嵌入标记（写入链零模型，只置布尔；由离线 embed-build 补齐后清除）
      meta: Object.assign({}, e.meta || {}, { embeddingPending: true }),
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
    const F = this.state.formula || DEFAULT_FORMULA;
    const decay = Math.max(F.decayCap, (-2 * tHours) / halfLife);
    const A = clamp(1 + decay, -1, 1);
    const B = init * A;
    const recent = this._recentBonus(entry, now, halfLife, init);
    const weight = B + recent + hostBoost;
    // V1.0：B<0（衰减越过零点）直接判遗忘，负权重不再进入召回候选；pin 分支不受影响
    const forgotten = B < 0 || B + recent < F.forgetK * init; // 硬加权不参与判定
    return { A, B, recent, weight, forgotten };
  }

  _recentBonus(entry, now, halfLife, init) {
    const F = this.state.formula || DEFAULT_FORMULA;
    const uses = Array.isArray(entry.uses) ? entry.uses : [];
    const winStart = now - halfLife * HOUR;
    const count = uses.filter((t) => t > winStart).length; // 窗口外自动过期清零
    return Math.min(F.recentCap, count * F.recentStep) * init;
  }

  /** 宿主可调公式：读 / 预览影响 / 应用（应用留审计） */
  getFormula() { return { ...(this.state.formula || DEFAULT_FORMULA) }; }

  formulaPreview(patch = {}) {
    const old = this.getFormula();
    const next = { ...old };
    for (const k of Object.keys(next)) {
      if (patch[k] == null || patch[k] === '') continue;
      const v = Number(patch[k]);
      if (!Number.isFinite(v)) continue;
      next[k] = k === 'decayCap' ? clamp(v, -5, 0)
        : k === 'forgetK' ? clamp(v, -3, 1.5)
        : k === 'recentCap' ? clamp(v, 0, 5)
        : clamp(v, 0, 2);
    }
    const now = this.now();
    const calc = (F) => {
      const w = (e) => {
        if (e.pin) return false;
        const init = Number(e.initWeight) || 0.5;
        const last = Number(e.lastUse || e.at || now);
        const hl = Math.max(0.1, Number(e.halfLife) || 72);
        const B = init * clamp(1 + Math.max(F.decayCap, (-2 * Math.max(0, now - last) / HOUR) / hl), -1, 1);
        const uses = Array.isArray(e.uses) ? e.uses : [];
        const recent = Math.min(F.recentCap, uses.filter((t) => t > now - hl * HOUR).length * F.recentStep) * init;
        return B + recent < F.forgetK * init;
      };
      return {
        activeForgotten: this.state.active.filter(w).length,
        forgettingSaved: this.state.forgetting.filter((e) => !w(e)).length,
      };
    };
    return { old, next, before: calc(old), after: calc(next) };
  }

  setFormula(patch = {}, reason = '') {
    const p = this.formulaPreview(patch);
    this.state.formula = p.next;
    this.state.audit.push({
      at: this.now(), type: 'formula', id: '-',
      text: '公式 ' + JSON.stringify(p.old) + ' → ' + JSON.stringify(p.next),
      by: 'host', reason: String(reason || '宿主调整权重公式'),
    });
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    this.save();
    return this.getFormula();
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
    const cap = (this.state.formula || DEFAULT_FORMULA).biasCap;
    let bias = 0;
    if (hit(this.state.bias.white)) bias += cap;
    if (hit(this.state.bias.gray)) bias -= cap;
    return clamp(bias, -cap, cap);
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
    // 记忆库 P1：心理活动/梦境的审计副本只留在 append-only 总库，
    // 不进 active / recall / 梦境选材；二级库仍是唯一的宿主阅览面。
    if (evt && evt.meta && evt.meta.auditOnly) return;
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
        // 记忆库 P1：血缘并集。原实现直接覆盖，多代回流只留最后一条。
        const oldParents = (hit.meta && Array.isArray(hit.meta.parentIds)) ? hit.meta.parentIds : [];
        const newParents = Array.isArray(evt.meta.parentIds) ? evt.meta.parentIds : [];
        hit.meta = Object.assign({}, evt.meta, {
          parentIds: Array.from(new Set(oldParents.concat(newParents).map(String))).slice(0, 30),
        });
        hit.initWeight = Math.max(hit.initWeight, evt.initWeight);
      }
      this.save();
      return;
    }
    // V1.0：历史回填（at 在过去）或长时间未用事件不得带着负权重进入活跃层。
    const entry = this._entryFrom(evt);
    if (this.weightOf(entry, this.now()).forgotten) {
      this.state.forgetting.push(entry);
      this.save();
      return;
    }
    list.push(entry);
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
      // 对话档案只进总库 + 会话可读性副本，不进活跃/遗忘层（内容未必真实，不参与常规检索）
      if (evt && (evt.kind === 'dialogue' || (evt.meta && evt.meta.dialogue))) continue;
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
    const concepts = Array.isArray(o.concepts) ? o.concepts : this._loadApprovedConcepts();
    const now = o.now || this.now();
    const k = Math.max(1, Math.min(12, o.k || 4));
    const words = tokenize(query);
    const q = tagOf(query);                     // 查询侧也走同一套标签体系
    const pool = o.layer === 'forgetting' ? this.state.forgetting : this.state.active;
    const onlyTags = Array.isArray(o.tags) && o.tags.length ? o.tags : null; // 按标签定向检索
    // 阶段1：启用向量臂时，queryVec 本身即可作为召回依据（扩张词表未命中的语义相关条目）
    const qv = o.queryVec;
    let qvNorm = 0;
    if (qv && qv.length) for (let i = 0; i < qv.length; i++) qvNorm += qv[i] * qv[i];
    const vmap = (qv && qv.length && qvNorm > 0) ? this._vectors() : null;
    const vecOn = Boolean(vmap && vmap.size);
    if (!words.length && !q.entities.length && !q.topics.length && !onlyTags && !vecOn) return [];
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
      const hasVec = vecOn && vmap.has(String(e.id));
      if (!eHit && !tHit && !wHits.length && !tagHit && !hasVec) continue; // 阶段1：纯向量命中也可进候选
      const wordRate = wHits.length / Math.min(words.length || 1, 12);
      const rel = Math.min(1.5, eHit * 0.7 + tHit * 0.4 + wordRate * 0.35 + tagHit * 0.5);
      const w = this.weightOf(e, now);
      if (w.forgotten && o.layer !== 'forgetting') continue;
      // V1.0：常规检索负权重恒不召回；显式遗忘层检索仍可用于宿主回收/梦境选材。
      if (!(w.weight > 0) && o.layer !== 'forgetting') continue;
      const bias = this.biasOf(e, now);
      const scoreWeight = o.layer === 'forgetting' ? Math.max(0.0001, Math.abs(w.weight)) : w.weight;
      const score = scoreWeight * (1 + 0.7 * rel) * (1 + bias);
      out.push({ entry: e, score, weight: w.weight, hits: eHit + tHit + wHits.length, eHit, tHit, bias });
    }
    // 阶段1：向量臂（可选）——queryVec 由思维层提供，本地向量缺失则原样返回词表结果
    if (vecOn) {
      const norm = Math.sqrt(qvNorm);
      // 候选池中每条 entry 的向量余弦（缺失向量的条目词表分保留，向量项记 0）
      const cosOf = new Map();
      for (const r of out) {
        const v = vmap.get(String(r.entry.id));
        if (!v) continue;
        let dot = 0, n = Math.min(v.length, qv.length);
        for (let i = 0; i < n; i++) dot += v[i] * qv[i];
        cosOf.set(r.entry.id, dot / norm);
      }
      // 词表路 ranking（按现有 score 降序）
      const lexSorted = out.slice().sort((a, b) => b.score - a.score);
      const rankLex = new Map();
      lexSorted.forEach((r, i) => rankLex.set(r.entry.id, i + 1));
      // 向量路 ranking（按 cos 降序，仅向量命中条目）
      const vecSorted = Array.from(cosOf.entries()).sort((a, b) => b[1] - a[1]);
      const rankVec = new Map();
      vecSorted.forEach(([id], i) => rankVec.set(id, i + 1));
      const C = this.rrfC();
      // RRF 融合：未命中路不贡献分数；vecFilter 阶段0裁定不设（保留字段供审计）
      for (const r of out) {
        const rl = rankLex.get(r.entry.id) || 0;
        const rv = rankVec.get(r.entry.id) || 0;
        const rrf = (rl ? 1 / (C + rl) : 0) + (rv ? 1 / (C + rv) : 0);
        // V1.0 量纲对齐：rrf 上界 2/(C+1)=0.333，乘 (C+1) 归一到 [0,2]，
        // 再乘 initWeight 使其与词表臂 score=w.weight*(1+0.7rel)*(1+bias) 同量级；
        // 钳到 [0,2]，recallBias 的 0.3 上限在两臂中百分比一致，不再被 RRF 小数放大。
        const initW = Number(r.entry.initWeight) > 0 ? Number(r.entry.initWeight) : 0.5;
        r.score = Math.min(2, rrf * (C + 1) * initW);
        r.vecCos = cosOf.has(r.entry.id) ? cosOf.get(r.entry.id) : null;
        r.vecRank = rv || null;
        r.lexRank = rl || null;
      }
    }

    applyConceptBias(out, concepts);   /* 9.x 唯一使用点 */
    out.sort((a, b) => b.score - a.score);
    const top = out.slice(0, k);
    if (o.markUse !== false) {
      for (const r of top) {
        r.entry.uses = (r.entry.uses || []).concat(now).slice(-50);
        r.entry.lastUse = now; // 每次使用重置衰减计时
      }
      if (top.length) this.markDirty(); // V1.0：替代每次 save() 全量落盘，内存立即可见
    }
    return top.map((r) => ({
      id: r.entry.id, text: r.entry.text, tags: r.entry.tags,
      entities: r.entry.entities || [], topics: r.entry.topics || [],
      labels: (r.entry.entities || []).concat(r.entry.topics || []),
      source: r.entry.source, kind: r.entry.kind, at: r.entry.at,
      score: Number(r.score.toFixed(3)), weight: Number(r.weight.toFixed(3)),
      bias: r.bias, hits: r.hits, eHit: r.eHit, tHit: r.tHit,
      vecCos: r.vecCos == null ? null : Number(r.vecCos.toFixed(4)),
      vecRank: r.vecRank || null, lexRank: r.lexRank || null,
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
    // 隐私隔离（8.6-4）：pin / 梦境产物 / 日记一律不进梦境选材。
    // 这就是「不把回流件再回流」的既有保证；meta.provenance / parentIds 仅作血缘留痕，
    // 不参与筛选。v0.5.1 撤掉了对真实回流件不可达的配额分支。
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
    this.logDream(picked);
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
  journalWrite({ text, mental = null, force = false, rng = Math.random, at,
                 parentIds = [], provenance = 'reflux' } = {}) {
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
        // V1.0：保留旧三字段形状，扩展字段只在存在时写入（兼容历史审阅脚本与面板）
        mental: mental ? Object.assign({
          valence: Number(mental.valence) || 0,
          label: String(mental.label || ''),
          sign: Number(mental.sign) || 0,
        }, (mental.arousal !== undefined ? { arousal: Number(mental.arousal) || 0 } : {}),
          (mental.origin !== undefined ? { origin: String(mental.origin || '') } : {}),
          (mental.baseline !== undefined ? { baseline: mental.baseline } : {}),
          (mental.event !== undefined ? { event: mental.event } : {})) : null,
        // 主线 E：血缘。这条回流件来自哪几条原始记忆、被回流了几代，可追溯、可配额
        parentIds: (Array.isArray(parentIds) ? parentIds : []).slice(0, 30).map(String),
        provenance: String(provenance || 'reflux'),
        trigger: decision.reason,
        probability: decision.p,
      },
    });
    if (evt) {
      this._appendDiaryFile(evt, mental, decision);
      this.logDiary(evt, mental, decision);
    }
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

  /**
   * 墓碑（P1-2）：扫描全部总库文件，返回被删除过的 id → 删除时间。
   * 与审计不同，墓碑写在 append-only 的总库里，不受 audit 500 条截断影响。
   * @returns {Map<string, number>} id → 删除时间戳
   */
  tombstones() {
    const out = new Map();
    try {
      const days = fs.readdirSync(this.eventDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
      for (const f of days) {
        for (const e of this.readEvents(f.replace(/\.jsonl$/, ''), { includeTombstones: true })) {
          if (e && e.op === 'del' && e.id != null && Number.isFinite(Number(e.at))) {
            const prev = out.get(e.id);
            if (prev == null || Number(e.at) > prev) out.set(e.id, Number(e.at));
          }
        }
      }
    } catch (e) { console.error('[memory] 墓碑扫描失败:', e.message); }
    return out;
  }

  /**
   * 从总库重建活跃层（P1-2）：重放所有非 dialogue / 非墓碑事件，墓碑 id 一律跳过。
   * 这是数据修复工具，不自动运行；默认 dryRun=true 只预览不落盘。
   * 重建只重置 active / forgetting，bias / audit / formula / packedDays 原样保留。
   * 注意：重建是"当天权重"快照，历史 uses/pin/hostBoost 等运行态不保存在总库，
   * 因此重建后这些运行态按事件快照重置——这是总库只存事件语义的既定边界。
   * @param {{dryRun?: boolean, by?: string, reason?: string}} opts
   */
  rebuildFromEvents(opts = {}) {
    const dryRun = opts.dryRun !== false;
    const by = String(opts.by || 'host');
    const reason = String(opts.reason || '从总库重建活跃层');
    const tombs = this.tombstones();
    const now = this.now();
    const days = fs.readdirSync(this.eventDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
    const active = [];
    const forgetting = [];
    const seen = new Set();
    let replayed = 0, skippedTomb = 0, skippedDialogue = 0, skippedAudit = 0;
    for (const f of days) {
      for (const evt of this.readEvents(f.replace(/\.jsonl$/, ''))) {
        if (!evt || evt.id == null) continue;
        if (tombs.has(evt.id)) { skippedTomb++; continue; }
        if (evt.meta && evt.meta.auditOnly) { skippedAudit++; continue; }
        if (evt.kind === 'dialogue' || (evt.meta && evt.meta.dialogue)) { skippedDialogue++; continue; }
        const key = this._mergeKey(evt);
        if (seen.has(key)) continue; // 与 packDay 一致：同类去重，保留首条
        seen.add(key);
        const entry = this._entryFrom(evt);
        const w = this.weightOf(entry, now);
        if (w.forgotten) forgetting.push(entry); else active.push(entry);
        replayed++;
      }
    }
    const result = {
      dryRun, applied: !dryRun, tombstones: tombs.size, replayed,
      skippedTomb, skippedDialogue, skippedAudit,
      active: active.length, forgetting: forgetting.length,
    };
    if (!dryRun) {
      this.state.active = active;
      this.state.forgetting = forgetting;
      this.state.audit.push({
        at: now, type: 'rebuild', by,
        text: '从总库重建活跃层',
        reason: reason + '（墓碑屏蔽 ' + skippedTomb + ' 条，重放 ' + replayed + ' 条）',
      });
      if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
      this.save();
    }
    return result;
  }

  /** 总库全量视图：按天读 events/*.jsonl，可按 kind / 关键词过滤，不做任何检索/衰减 */
  /**
   * 二级库视图：把某个分类的周档 md 解析成行，供宿主在面板里查看
   * 日记 / 心理活动 这类"只在二级库有、总库里没有全量"的内容走这里。
   */
  listIndexView(kind, { q = '', limit = 400 } = {}) {
    const dir = path.join(this.indexDir, this.indexKinds[kind] || kind);
    const rows = [];
    try {
      if (!fs.existsSync(dir)) return rows;
      const files = fs.readdirSync(dir).filter((f) => /^\d{4}-W\d{2}\.md$/.test(f)).sort().reverse();
      for (const f of files) {
        const parts = fs.readFileSync(path.join(dir, f), 'utf8').split(/^## /m).slice(1);
        for (const p of parts) {
          const nl = p.indexOf('\n');
          const title = (nl < 0 ? p : p.slice(0, nl)).trim();
          if (!/^\d{4}-\d{2}-\d{2}/.test(title)) continue;
          const at = new Date(title.replace(' ', 'T') + ':00').getTime();
          if (!Number.isFinite(at)) continue;
          const body = (nl < 0 ? '' : p.slice(nl + 1)).trim();
          rows.push({
            id: 'idx-' + kind + '-' + at,
            at,
            kind: kind === 'diary' ? 'journal' : (kind === 'mental' ? 'mental' : kind),
            source: kind,
            layer: 'index',
            week: f.replace(/\.md$/, ''),
            text: body,
            weight: 0,
          });
        }
      }
    } catch (e) { console.error('[memory] 二级库视图读取失败:', e.message); }
    let out = rows.sort((a, b) => b.at - a.at);
    const kw = String(q || '').trim();
    if (kw) out = out.filter((r) => String(r.text || '').includes(kw));
    return out.slice(0, limit);
  }

  listTotal({ kind = '', q = '', limit = 1000 } = {}) {
    const out = [];
    try {
      const days = fs.readdirSync(this.eventDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
      for (const f of days) {
        for (const e of this.readEvents(f.replace(/\.jsonl$/, ''))) {
          if (kind && e.kind !== kind) continue;
          if (q) {
            const s = String(e.text || '');
            const m = e.meta || {};
            if (!s.includes(q) && !String(m.user || '').includes(q) && !String(m.reply || '').includes(q)) continue;
          }
          out.push({
            id: e.id, at: e.at, day: e.day, kind: e.kind, source: e.source, text: e.text,
            tags: e.tags || [], entities: e.entities || [], topics: e.topics || [],
            initWeight: Number(e.initWeight) || 0, halfLife: e.halfLife || 0,
            dialogue: Boolean(e.meta && e.meta.dialogue),
            layer: 'total',
          });
        }
      }
    } catch (err) { console.error('[memory] 总库读取失败:', err.message); }
    out.sort((a, b) => b.at - a.at);
    return out.slice(0, Math.max(1, Math.min(5000, limit)));
  }

  /** 手动召回：遗忘层 → 活跃层，重置衰减计时；不限次数，但强制留审计 */
  recover(id, { by = 'host', reason = '' } = {}) {
    const i = this.state.forgetting.findIndex((e) => e.id === id);
    if (i < 0) return null;
    const e = this.state.forgetting[i];
    this.state.forgetting.splice(i, 1);
    e.recoverCount = (e.recoverCount || 0) + 1;
    e.uses = Array.isArray(e.uses) ? e.uses : [];
    e.lastUse = this.now(); // 重置衰减：刚被召回视为"刚用过"
    this.state.active.push(e);
    this.state.audit.push({
      at: this.now(), type: 'recover', id,
      text: String(e.text).slice(0, 60), by,
      reason: String(reason || '宿主手动召回'),
    });
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    this.save();
    return e;
  }

  /** 单条权重调整：改初始权重 / 半衰期 / 硬加权，留审计 */
  setWeight(id, { initWeight, halfLife, hostBoost } = {}) {
    const e = this.state.active.find((x) => x.id === id) || this.state.forgetting.find((x) => x.id === id);
    if (!e) return null;
    const before = { initWeight: e.initWeight, halfLife: e.halfLife, hostBoost: e.hostBoost || 0 };
    if (initWeight != null && Number.isFinite(Number(initWeight))) e.initWeight = clamp(Number(initWeight), 0.05, 10);
    if (halfLife != null && Number.isFinite(Number(halfLife))) e.halfLife = clamp(Number(halfLife), 1, 8760);
    if (hostBoost != null && Number.isFinite(Number(hostBoost))) e.hostBoost = clamp(Number(hostBoost), -2, 2);
    this.state.audit.push({
      at: this.now(), type: 'weight', id,
      text: String(e.text).slice(0, 60) + ' | ' + JSON.stringify(before) + ' → '
        + JSON.stringify({ initWeight: e.initWeight, halfLife: e.halfLife, hostBoost: e.hostBoost || 0 }),
      by: 'host', reason: '宿主手动调整单条权重',
    });
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    this.save();
    return e;
  }

  /**
   * 销账/删除：留痕且返回痕迹（禁止静默销账，8.4-②）
   * 同时向总库追加一条墓碑（op:'del'）——总库 append-only，墓碑永不删。
   * 这样将来从总库重建活跃层时，被删 id 会被墓碑屏蔽，不会复活（P1-2）。
   * 审计有 500 条截断上限，不可作为重建的唯一依据，故墓碑写在总库。
   */
  remove(id, { by = 'host', reason = '' } = {}) {
    const inActive = this.state.active.find((e) => e.id === id);
    const inForget = this.state.forgetting.find((e) => e.id === id);
    const target = inActive || inForget;
    if (!target) return null;
    this.state.active = this.state.active.filter((e) => e.id !== id);
    this.state.forgetting = this.state.forgetting.filter((e) => e.id !== id);
    const at = this.now();
    const trace = { at, id, text: String(target.text).slice(0, 60), by, reason };
    this.state.audit.push(trace);
    if (this.state.audit.length > 500) this.state.audit = this.state.audit.slice(-500);
    // 墓碑追加到"删除当天"的总库文件；重建时按 id 收集全部墓碑
    try {
      fs.mkdirSync(this.eventDir, { recursive: true });
      fs.appendFileSync(this.eventFile(dayKey(at)),
        JSON.stringify({ op: 'del', id, at, by, reason, text: String(target.text).slice(0, 60) }) + '\n');
    } catch (e) { console.error('[memory] 墓碑写入失败:', e.message); }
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
      topWeight: this.state.active.map((e) => this.weightOf(e, now).weight).sort((a, b) => b - a)[0] || 0,
      dir: this.dir,
    };
  }

  audits(limit = 50) { return this.state.audit.slice(-limit).reverse(); }
}

module.exports = {
  Memory, PRESETS, KINDS, KIND_ALIAS, tokenize, dayKey, weekKey, scoreStrength, tagOf,
  HOUR, DAY, DECAY_CAP, FORGET_K, BIAS_CAP, RECOVER_MAX, DREAM_TTL, JOURNAL_BASE_P, JOURNAL_MOOD_GAIN,
  LocalEmbedder,
};
