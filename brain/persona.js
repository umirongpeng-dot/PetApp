'use strict';

// 人格档案核心（纯逻辑，不依赖 Electron / 模型）
// 规则来源：交接包第 10 节《自我 / 人格设计定稿》（2026-11-21 15:20 版）
//   - 两级库：一级总库(brain/traits.js，94 特质带三标签) → 二级库(≥2/3 命中)
//   - 出生日期(年月日)作伪随机种子，在二级库内确定性抽 3 个；宿主在二级库内自选 1 个
//   - 特质槽上限 9；取消潜伏池，销账补位直接从二级库取
//   - 改名不重抽初始特质（初始种子是出生日期）；成长补位按当前姓名加权抽取（亲和度+轮盘赌）
//   - 模型只生成「说话风格 + 情绪基调」；特质由池子抽定，名字宿主独占
//   - 生成一次固化、运行期只读；唯一变更入口 = 历史修正(销账)

const crypto = require('node:crypto');
const T = require('./traits');
const derived = require('./derived');
const PC = require('./personConfig');
const growthAffinity = require('./growthAffinity');

const MAX_SLOTS = 9;
const INIT_AUTO = 3;
const DEFAULT_REVISE_THRESHOLD = 3; // "长期"量化：被拦次数（待用户最终确认）

const TRAITS = T.TRAITS;
const traitById = T.traitById;
// 主线 B ④：派生词也要有中文 label，否则 systemLine() 会念出英文 id
const labelOf = (id) => derived.labelOf(id) || T.labelOf(id);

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

// 语义轴 → Big5 轴：成长写的是 Big5，轮盘赌抽的是特质，按此投影
const BIG5_OF_AXIS = Object.freeze({
  sociability: 'E', assertiveness: 'E', playfulness: 'E',
  warmth: 'A', attachment: 'A', vindictiveness: 'A',
  calm: 'N', patience: 'N', reactivity: 'N', restlessness: 'N', sensitivity: 'N',
  optimism: 'N', caution: 'C',
});

function localDay(ts) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function ensureBig5(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const b = (profile.big5 && typeof profile.big5 === 'object') ? profile.big5 : (profile.big5 = {});
  for (const a of PC.AXES) {
    if (!Number.isFinite(Number(b[a]))) b[a] = PC.DEFAULT_BIG5[a];
  }
  return b;
}

// Big5 与 growthAffinity 的 g 叠加到姓名权重，最终倍率封顶防吸死
// V2.0：语义化 label（traits id / 亲和轴）只调制乘子，PC.CLAMP(f,0.25,3) 上限不变，
// 与 applyBig5Delta 的 big5 读数同源但不互相回写，main.js 日结消费不冲突。
function modulatedNameWeight(name, id, ctx) {
  const base = nameWeight(name, id);
  if (!ctx) return base;
  let f = 1;
  const big5 = ctx.big5;
  if (big5 && typeof big5 === 'object') {
    const axis = growthAffinity.axisOfTrait(id);
    const b5 = axis && BIG5_OF_AXIS[axis];
    if (b5) f *= 0.5 + PC.CLAMP(big5[b5], 0, 1);
  }
  if (ctx.gains && typeof ctx.gains === 'object') {
    f *= growthAffinity.modulate(1, ctx.gains, null, id);
  }
  return base * PC.CLAMP(f, 0.25, 3);
}

// 按姓名亲和权重从候选池轮盘赌抽一个；rnd 注入以便测试复现
function weightedPick(candidates, name, rnd, ctx) {
  const arr = candidates.slice();
  if (!arr.length) return undefined;
  const weights = arr.map((id) => modulatedNameWeight(name, id, ctx));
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
    const rt = Number(options.reviseThreshold);
    this.reviseThreshold = Number.isFinite(rt) ? Math.max(1, rt) : DEFAULT_REVISE_THRESHOLD;
    this.profile = options.profile || null;
    if (this.profile) ensureBig5(this.profile);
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
  create({ name, birthDate, zodiac, blood, sign, hostTrait, modelResult, instanceNonce, expandDerived }) {
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: '名字必填（身份字段）' };
    if (this.profile) return { ok: false, error: '人格已生成，禁止重新生成（运行期只读）' };

    // 出生日期标准化：接受 YYYY-MM-DD / YYYY-M-D，统一成 YYYY-MM-DD 作种子
    const bdRaw = String(birthDate || '').trim();
    const m = bdRaw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return { ok: false, error: '出生日期必填，格式 YYYY-MM-DD（它是初始特质的抽取种子）' };
    const bd = m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');

    // ── 出生池：三重标签折叠出的冻结根，永不删、永不扩（可复现性的锚）──
    const basePool = this.poolOf(sign, zodiac, blood);
    if (!basePool.length) return { ok: false, error: '二级库为空，无法生成（请检查星座/生肖/血型输入）' };

    // ── 派生扩池（主线 B）：出厂前已固化的静态表，运行期只读，模型不在发牌时 ──
    // 只对当前二级库内的父特质取近义词，C(n,3) 变大且新词已登记四本册子。
    const derivedIds = expandDerived ? derived.forPool(basePool) : [];
    const pool = Array.from(new Set(basePool.concat(derivedIds)));

    // ── 实例暗记：把「同生日+同三标签 → 必然同手牌」降为 1/C(n,3) 的碰撞概率 ──
    // 随机性来自创建那一刻，写进账本；重放账本即可复现（同输入+同账本 → 同结果）。
    const nonce = String(instanceNonce || crypto.randomBytes(4).toString('hex'));
    const seed = bd + ':' + nonce;

    const parsed = this.parseModelResult(modelResult);
    const autoIds = pickBySeed(pool, seed, Math.min(INIT_AUTO, pool.length));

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
        seed,              // 出生日期 + 实例暗记；重放账本即可复现
        nonce,             // 一次性暗记：不含账本时同日同花色的手牌碰撞概率降到 1/C(n,3)
                           // （是概率不是必然：不同 seed 的前 3 集合仍可相同，nonce 也可撞）
        basePoolSize: basePool.length,
        basePool: basePool.slice(), // 冻结根：三重标签折叠的原始二级库，永不改
        derivedCount: derivedIds.length,
        poolSize: pool.length,
        pool: pool.slice(), // 发牌池（冻结根 + 已登记派生词），销账补位只在此池内取
      },
      identity: { name: nm }, // 宿主独占；日后改名不重抽
      big5: Object.assign({}, PC.DEFAULT_BIG5), // V1：五轴人格初值，append-only ledger 记录每次 Δ
      traits: slots,
      style: (parsed && parsed.style) || '',
      tone: (parsed && parsed.tone) || '',
      counters: {}, // { [traitId]: { blocked, total } }
      ledger: [{
        ts: this.now(),
        type: 'create',
        detail: '初始人格生成：冻结根' + basePool.length + '项' +
          (derivedIds.length ? ' + 已登记派生词' + derivedIds.length + '项' : '') +
          '，发牌池' + pool.length + '项，种子「' + seed + '」抽' + autoIds.length +
          '项' + (hostPick ? ' + 宿主自选1项' : ''),
      }, {
        ts: this.now(),
        type: 'nonce',
        detail: '实例暗记 ' + nonce + ' 已写入账本：四元组 + 账本可重建她；改名不重抽、运行期只读不变',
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
   * V1 / V2.0 · 五轴人格增量（唯一运行期写入口，append-only）。
   * V2.0 边界确认：main.js 日结 RPE 臂直接调本函数；profile.big5 由 create()
   * 以 PC.DEFAULT_BIG5 初始化、ensureBig5 补齐缺轴；ledger 只 push 不改写；
   * η/DAILY_CAP/稳态回归硬限保持原公式，host 侧无新增审批门槛。
   * Δ = η·RPE·salience：调用方把 RPE*salience 放 delta，η 封顶 ETA；
   * 叠加稳态回归 -λ(x-0.5)，每轴每日总 |Δ|≤DAILY_CAP，clamp[0,1]。
   */
  applyBig5Delta(o = {}) {
    if (!this.profile) return { ok: false, reason: '人格档案未生成' };
    const axis = String(o.axis || '').toUpperCase();
    if (!PC.AXES.includes(axis)) return { ok: false, reason: '非法人格轴' };
    const dv = Number(o.delta);
    if (!Number.isFinite(dv)) return { ok: false, reason: 'delta 非数值' };
    // delta 约定为 RPE*salience；如调用方另给 salience 则再乘一次（缺省 1）
    const sv = Number(o.salience);
    const raw = dv * (Number.isFinite(sv) ? PC.CLAMP(sv, 0, 1) : 1);
    const p = this.profile;
    const big5 = ensureBig5(p);
    const before = PC.CLAMP(big5[axis], 0, 1);
    const etaIn = Number(o.eta);
    const eta = PC.CLAMP(Number.isFinite(etaIn) ? etaIn : PC.ETA, 0, PC.ETA);
    const step = PC.CLAMP(eta * raw, -PC.ETA, PC.ETA);
    if (step === 0) return { ok: true, axis, before, after: before, delta: 0, reason: '零显著性' };

    const day = localDay(this.now());
    const ledger = Array.isArray(p.ledger) ? p.ledger : (p.ledger = []);
    const used = ledger.reduce((s, e) => s + (e && e.type === 'big5' && e.axis === axis && e.day === day
      ? Math.abs(Number(e.delta) || 0) : 0), 0);
    const budget = Math.max(0, PC.DAILY_CAP - used);
    if (budget <= 0) {
      return { ok: false, axis, before, after: before, delta: 0, day, reason: '当日该轴已达 |Δ|≤' + PC.DAILY_CAP };
    }

    const homeo = -PC.HOMEO_LAMBDA * (before - 0.5);
    let d = step + homeo;
    const capped = Math.abs(d) > budget;
    if (capped) d = (d > 0 ? 1 : -1) * budget;
    const after = PC.CLAMP(before + d, PC.W_MIN, PC.W_MAX);
    const applied = Number((after - before).toFixed(6));
    ledger.push({
      ts: this.now(), type: 'big5', axis, day,
      before: Number(before.toFixed(6)), after: Number(after.toFixed(6)), delta: applied,
      step: Number(step.toFixed(6)), homeo: Number(homeo.toFixed(6)),
      capped, evidence: String(o.evidence || '').slice(0, 120),
    });
    big5[axis] = after;
    return {
      ok: true, axis, before, after, delta: applied, day,
      requested: raw, step: Number(step.toFixed(6)), capped,
      evidence: String(o.evidence || '').slice(0, 120),
    };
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
    const pick = weightedPick(candidates, nm, this.rand, {
      big5: this.profile.big5, gains: this.profile.gainMap,
    });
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
  load(profile) { this.profile = profile || null; if (this.profile) ensureBig5(this.profile); return this.profile; }
}

module.exports = {
  Persona, TRAITS, MAX_SLOTS, INIT_AUTO, DEFAULT_REVISE_THRESHOLD,
  traitById, labelOf,
  // 测试用
  hashSeed, mulberry32, pickBySeed, nameWeight, weightedPick,
};
