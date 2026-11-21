'use strict';

// 人格档案核心（纯逻辑，不依赖 Electron / 模型）
// 规则来源：交接包第 10 节《自我 / 人格设计定稿》（2026-11-21 15:20 版）
//   - 两级库：一级总库(brain/traits.js，94 特质带三标签) → 二级库(≥2/3 命中)
//   - 出生日期(年月日)作伪随机种子，在二级库内确定性抽 3 个；宿主在二级库内自选 1 个
//   - 特质槽上限 9；取消潜伏池，销账补位直接从二级库取
//   - 改名不重抽初始特质（初始种子是出生日期）；成长补位按当前姓名加权抽取（亲和度+轮盘赌）
//   - 模型只生成「说话风格 + 情绪基调」；特质由池子抽定，名字宿主独占
//   - 生成一次固化、运行期只读；唯一变更入口 = 历史修正(销账)

const T = require('./traits');

const MAX_SLOTS = 9;
const INIT_AUTO = 3;
const DEFAULT_REVISE_THRESHOLD = 3; // "长期"量化：被拦次数（待用户最终确认）

const TRAITS = T.TRAITS;
const traitById = T.traitById;
const labelOf = T.labelOf;

// ── 确定性随机：名字 → 种子 → PRNG ──
function hashSeed(str) {
  let h = 2166136261 >>> 0; // FNV-1a
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  let s = a >>> 0;
  return function rnd() {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 以 seedStr 为种子，从 pool 确定性洗牌取前 count 个（初始特质生成用）
function pickBySeed(pool, seedStr, count) {
  const arr = pool.slice();
  const rnd = mulberry32(hashSeed(seedStr));
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr.slice(0, Math.max(0, Math.min(count, arr.length)));
}

// ── 姓名赋权：姓名 × 特质 → 亲和权重，再按权重轮盘赌 ──
// 权重确定性（同名对同特质恒定、可复现），抽取概率性（高权重特质更常被选中）。
const NAME_W_MIN = 0.4;
const NAME_W_MAX = 2.8;

// 单条亲和权重：姓名与特质 id 组合 hash → [NAME_W_MIN, NAME_W_MAX]
function nameWeight(name, traitId) {
  const h = hashSeed(String(name || '') + '|' + String(traitId || ''));
  const u = h / 4294967295;
  return NAME_W_MIN + u * (NAME_W_MAX - NAME_W_MIN);
}

// 按姓名亲和权重从候选池轮盘赌抽一个；rnd 注入以便测试复现
function weightedPick(candidates, name, rnd) {
  const arr = candidates.slice();
  if (!arr.length) return undefined;
  const weights = arr.map((id) => nameWeight(name, id));
  const total = weights.reduce((a, b) => a + b, 0);
  const rndFn = typeof rnd === 'function' ? rnd : Math.random;
  let x = rndFn() * total;
  for (let i = 0; i < arr.length; i += 1) {
    x -= weights[i];
    if (x < 0) return arr[i];
  }
  return arr[arr.length - 1]; // 浮点边界兜底
}

class Persona {
  constructor(options = {}) {
    this.MAX_SLOTS = MAX_SLOTS;
    this.INIT_AUTO = INIT_AUTO;
    this.now = options.now || (() => Date.now());
    this.rand = options.rand || Math.random;
    this.reviseThreshold = options.reviseThreshold || DEFAULT_REVISE_THRESHOLD;
    this.profile = options.profile || null;
  }

  // 二级库：命中至少两者(≥2/3)的特质 id 列表
  poolOf(sign, zodiac, blood) {
    return T.poolFor(sign, zodiac, blood);
  }

  // 兼容旧调用名：overlap(zodiac, blood, sign) → { traits, degraded }
  overlap(zodiac, blood, sign) {
    const pool = this.poolOf(sign, zodiac, blood);
    return { traits: pool, degraded: pool.length === 0 };
  }

  // 宿主关键词检索：范围严格限定在二级库内（可点名，也可 'random' 让系统池内随机）
  search(keyword, zodiac, blood, sign) {
    const pool = this.poolOf(sign, zodiac, blood);
    const kw = String(keyword || '').trim();
    if (!kw) return pool.map(labelOf);
    const hit = pool.filter((id) => {
      const t = traitById(id);
      if (!t) return false;
      if (t.label.includes(kw)) return true;
      return t.synonyms.some((y) => y.includes(kw) || kw.includes(y));
    });
    return hit.map(labelOf);
  }

  // 把一个关键词/标签解析成池内 id（不在池内返回 null）
  resolveInPool(text, pool) {
    const kw = String(text || '').trim();
    if (!kw) return null;
    const t = TRAITS.find((x) => x.id === kw || x.label === kw || x.synonyms.includes(kw));
    if (t && pool.includes(t.id)) return t.id;
    // 模糊匹配（近义词包含关系），仅池内
    const fuzzy = pool.map(traitById).filter(Boolean).find((x) =>
      x.label.includes(kw) || x.synonyms.some((y) => y.includes(kw) || kw.includes(y)));
    return fuzzy ? fuzzy.id : null;
  }

  // 生成 prompt：只让模型补「说话风格 + 情绪基调」，特质不由模型决定
  buildPrompt(zodiac, blood, sign, poolIds) {
    const sample = (poolIds || []).slice(0, 8).map(labelOf).join('、');
    return [
      '你要为一个桌面宠物补两处表达设定。只输出一个 JSON 对象，不要多余文字。',
      '三重标签：生肖=' + zodiac + '，血型=' + blood + '，星座=' + sign + '。',
      '它已有的性格特质：' + (sample || '（略）') + '（仅供参考语气，不要复述）。',
      '字段要求：',
      '- style: 一句话说话风格（如"短句、爱反问、偶用语气词"）。',
      '- tone: 一句话默认情绪基调（如"平静偏愉悦，遇事不慌"）。',
      '输出示例：{"style":"短句、爱反问","tone":"平静偏愉悦"}',
    ].join('\n');
  }

  // 解析模型输出（容错：剥代码块、截取 JSON）。只取 style / tone
  parseModelResult(text) {
    let raw = String(text || '').trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) raw = fence[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const obj = JSON.parse(raw.slice(start, end + 1));
      const style = typeof obj.style === 'string' ? obj.style.slice(0, 120) : '';
      const tone = typeof obj.tone === 'string' ? obj.tone.slice(0, 120) : '';
      if (!style && !tone) return null;
      return { style, tone };
    } catch { return null; }
  }

  // 生成初始档案（一次）。
  // name 必需（身份，宿主独占）；birthDate 必需（YYYY-MM-DD，初始特质的抽取种子）；
  // hostTrait 可为特质名/'random'；不传则只抽 3 个。
  create({ name, birthDate, zodiac, blood, sign, hostTrait, modelResult }) {
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: '名字必填（身份字段）' };
    if (this.profile) return { ok: false, error: '人格已生成，禁止重新生成（运行期只读）' };

    // 出生日期标准化：接受 YYYY-MM-DD / YYYY-M-D，统一成 YYYY-MM-DD 作种子
    const bdRaw = String(birthDate || '').trim();
    const m = bdRaw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return { ok: false, error: '出生日期必填，格式 YYYY-MM-DD（它是初始特质的抽取种子）' };
    const bd = m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');

    const pool = this.poolOf(sign, zodiac, blood);
    if (!pool.length) return { ok: false, error: '二级库为空，无法生成（请检查星座/生肖/血型输入）' };

    const parsed = this.parseModelResult(modelResult);
    const autoIds = pickBySeed(pool, bd, Math.min(INIT_AUTO, pool.length));

    const slots = autoIds.map((id) => ({ id, source: 'auto', addedAt: this.now() }));

    // 宿主自选：池内点名 或 池内随机（真随机，宿主主动触发）
    let hostPick = null;
    const hostRaw = String(hostTrait || '').trim();
    if (hostRaw) {
      if (hostRaw === 'random') {
        const rest = pool.filter((id) => !slots.some((s) => s.id === id));
        if (rest.length) hostPick = rest[Math.floor(this.rand() * rest.length) % rest.length];
      } else {
        const id = this.resolveInPool(hostRaw, pool);
        if (id && !slots.some((s) => s.id === id)) hostPick = id;
      }
    }
    if (hostPick && slots.length < MAX_SLOTS) {
      slots.push({ id: hostPick, source: 'host', addedAt: this.now() });
    }

    this.profile = {
      version: 2,
      createdAt: this.now(),
      origin: {
        zodiac, blood, sign,
        birthDate: bd,     // 初始特质的抽取种子（年月日）
        seed: bd,          // 兼容旧字段：现指向出生日期，不再是名字
        poolSize: pool.length,
        pool: pool.slice(), // 固化二级库，销账补位只在此池内取
      },
      identity: { name: nm }, // 宿主独占；日后改名不重抽
      traits: slots,
      style: (parsed && parsed.style) || '',
      tone: (parsed && parsed.tone) || '',
      counters: {}, // { [traitId]: { blocked, total } }
      ledger: [{
        ts: this.now(),
        type: 'create',
        detail: '初始人格生成：二级库' + pool.length + '项，按出生日期「' + bd + '」种子抽' + autoIds.length +
          '项' + (hostPick ? ' + 宿主自选1项' : ''),
      }],
    };
    return { ok: true, profile: this.profile };
  }

  // 宿主设名字：只改身份字段，不重抽特质（固化优先）
  setName(name) {
    if (!this.profile) return { ok: false, error: '人格档案未生成' };
    const next = String(name || '').trim();
    if (!next) return { ok: false, error: '名字不能为空' };
    const prev = this.profile.identity.name;
    this.profile.identity.name = next;
    if (prev !== next) {
      this.profile.ledger.push({
        ts: this.now(), type: 'rename',
        detail: '改名为「' + next + '」；特质不重抽（初始种子是出生日期，姓名只在成长补位时赋权）',
      });
    }
    return { ok: true, name: next, retrait: false };
  }

  // 记录一次"想做但被黑名单拦下"的意图
  noteBlockedIntent(traitId) {
    if (!this.profile) return null;
    const c = this.profile.counters[traitId] || { blocked: 0, total: 0 };
    c.blocked += 1; c.total += 1;
    this.profile.counters[traitId] = c;
    return c;
  }

  shouldRevise(traitId) {
    if (!this.profile) return false;
    const c = this.profile.counters[traitId];
    return Boolean(c && c.blocked >= this.reviseThreshold);
  }

  /**
   * 替换一个特质（DMN 日结 / 历史修正共用的执行端）。
   * - 先算候选，候选为空则**不动原特质**（§2 兜底：保留冲突特质，不落到半完成态）
   * - 二级库（origin.pool）只读不删，永不跌破 16 项下限
   * @param {string} traitId
   * @param {{forbidden?:string[], reason?:string, type?:string, source?:string}} o
   */
  replaceTrait(traitId, o = {}) {
    if (!this.profile) return { ok: false, error: '人格档案未生成' };
    const idx = this.profile.traits.findIndex((t) => t.id === traitId);
    if (idx < 0) return { ok: false, error: '特质不在槽位中' };

    const pool = (this.profile.origin.pool && this.profile.origin.pool.length)
      ? this.profile.origin.pool
      : this.poolOf(this.profile.origin.sign, this.profile.origin.zodiac, this.profile.origin.blood);
    const inUse = new Set(this.profile.traits.map((t) => t.id));
    const forbidden = new Set(o.forbidden || []);
    const candidates = pool.filter((id) => !inUse.has(id) && !forbidden.has(id) && id !== traitId);
    if (!candidates.length) {
      // 候选池耗尽：保留原特质，交给调用方标「待人工处理」并停止重试
      if (Array.isArray(this.profile.ledger)) {
        this.profile.ledger.push({
          ts: this.now(), type: 'manual',
          detail: '想销账「' + labelOf(traitId) + '」但二级库无可用候选：保留原特质，待人工处理',
        });
      }
      return { ok: false, exhausted: true, error: '二级库无合规候选（已排除占用与被禁）', poolSize: pool.length };
    }

    const removed = this.profile.traits.splice(idx, 1)[0];
    // 姓名赋权：成长中新增的性格由当前姓名对候选的亲和权重轮盘赌抽取（初始生成已改用出生日期）
    const nm = (this.profile.identity && this.profile.identity.name) || '';
    const pick = weightedPick(candidates, nm, this.rand);
    const wt = nameWeight(nm, pick);
    const added = { id: pick, source: o.source || 'revise', addedAt: this.now() };
    this.profile.traits.push(added);
    delete this.profile.counters[traitId];
    this.profile.ledger.push({
      ts: this.now(), type: o.type || 'revise',
      detail: (o.reason ? o.reason + '：' : '销账') + '「' + labelOf(traitId) + '」(来源:' + removed.source +
        ')，按姓名「' + nm + '」加权补入「' + labelOf(added.id) + '」(亲和 ' + wt.toFixed(2) + ')',
    });
    return { ok: true, removed: labelOf(traitId), added: labelOf(added.id), poolSize: pool.length, weight: wt };
  }

  // 历史修正：销掉达标特质 → 从二级库补位（排除已占用/被禁/自身）→ 全程留痕
  revise(traitId, forbiddenIds = []) {
    if (!this.profile) return { ok: false, error: '人格档案未生成' };
    if (!this.shouldRevise(traitId)) return { ok: false, error: '未达到销账阈值' };
    return this.replaceTrait(traitId, { forbidden: forbiddenIds, type: 'revise' });
  }

  // 注入 chat 的人格底色（思维层作用，不进记忆召回）
  systemLine() {
    if (!this.profile) return '';
    const p = this.profile;
    const name = p.identity.name || '宠物';
    const traits = p.traits.map((t) => labelOf(t.id)).join('、') || '（未设定）';
    const parts = ['【人格底色】我叫' + name + '，性格特质：' + traits + '。'];
    if (p.style) parts.push('说话风格：' + p.style + '。');
    if (p.tone) parts.push('情绪基调：' + p.tone + '。');
    parts.push('始终保持这个人格，不要自我改写。');
    return parts.join('');
  }

  snapshot() { return this.profile; }
  load(profile) { this.profile = profile || null; return this.profile; }
}

module.exports = {
  Persona, TRAITS, MAX_SLOTS, INIT_AUTO, DEFAULT_REVISE_THRESHOLD,
  traitById, labelOf,
  // 测试用
  hashSeed, mulberry32, pickBySeed, nameWeight, weightedPick,
};
