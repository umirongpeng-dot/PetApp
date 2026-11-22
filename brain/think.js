'use strict';

/**
 * 前额叶裁决 + 一次决策时序（架构基调 v0.4 §9，硬顺序）
 *
 *   1 意图进闸门 → 黑名单当场截断（走不到 4），白/灰打权重，未知标待固化
 *   2 显著性判分 → 决定是否值得动（不值得就是 speak=0，零模型调用）
 *   3 杏仁核给 affect{valence}
 *   4 前额叶拿完整黑板 → **唯一一次模型调用**，输出枚举 verdict
 *   5 代码执行 verdict，ACC 校验去重/冷却/静默
 *   6 DMN 异步：销账 → 留痕 → 告知（见 evolve.js / 日结）
 *
 * 本文件只做「决定」，不发命令、不写记忆——执行归行动层，记账归记忆层。
 * 所有外部依赖（人格 / 记忆 / 班排表 / 模型）都由调用方注入，便于离线测试。
 */

const insula = require('./insula');
const affect = require('./affect');
const sal = require('./salience');
const gate = require('./gate');

const ENTERTAIN_SKILLS = ['chat', 'play', 'music', 'walk', 'idle'];

const LINE_FALLBACK = {
  开心: '今天心情还不错。',
  满足: '这样待着，挺好。',
  委屈: '……有点委屈。',
  生气: '哼，不太高兴。',
  难过: '今天有点难过。',
  烦: '有点烦，别理我。',
  担心: '有点担心你。',
  平静: '在的。',
};

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

/** 从模型输出里抠 JSON（容错：代码块 / 前后废话） */
function parseJSON(text) {
  let raw = String(text || '').trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) raw = fence[1].trim();
  const s = raw.indexOf('{');
  const e = raw.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { return JSON.parse(raw.slice(s, e + 1)); } catch { return null; }
}

class Mind {
  /**
   * @param {object} o
   * @param {() => object|null} o.getPersona 返回人格档案（profile）
   * @param {() => object|null} o.getMemory 返回 Memory 实例
   * @param {() => object|null} o.getScheduler 返回 Schedule 实例
   * @param {object} o.state 可持久化的思维层状态
   * @param {(system:string, user:string) => Promise<string|null>} [o.askModel]
   */
  constructor(o = {}) {
    this.getPersona = o.getPersona || (() => null);
    this.getMemory = o.getMemory || (() => null);
    this.getScheduler = o.getScheduler || (() => null);
    this.state = o.state || {};
    if (!Array.isArray(this.state.speaks)) this.state.speaks = [];
    if (typeof this.state.gateOpen !== 'boolean') this.state.gateOpen = false;
    if (!this.state.lastInteractionTs) this.state.lastInteractionTs = Date.now();

    this.now = o.now || (() => Date.now());
    this.rand = o.rand || Math.random;
    this.askModel = o.askModel || null;
    this.onBlocked = o.onBlocked || null;   // 闸门否决 → 交给 persona.noteBlockedIntent
    this.cfg = Object.assign({
      enabled: true,
      thetaVal: sal.THETA_VAL_V0,
      quietFactor: insula.GLOBAL_QUIET,
      useModel: true,
      intervalSec: 60,
      wakeTime: insula.DEFAULT_WAKE,
      bedtime: insula.DEFAULT_BED,
      speakPerHour: 1,
      selfRepeatMin: 15,
    }, o.cfg || {});
    this.acc = new gate.ACC({ perHour: this.cfg.speakPerHour, selfRepeatMin: this.cfg.selfRepeatMin });
  }

  setCfg(next) {
    Object.assign(this.cfg, next || {});
    this.acc.perHour = Number(this.cfg.speakPerHour) || 1;
    this.acc.selfRepeatMin = Number(this.cfg.selfRepeatMin) || 15;
  }

  traitIds() {
    const p = this.getPersona();
    if (!p || !Array.isArray(p.traits)) return [];
    return p.traits.map((t) => t.id).filter(Boolean);
  }

  /** 黑板 + 各区读数（一次决策周期内只算一次） */
  read({ trigger = 'tick', text = '', whiteHit = false } = {}) {
    const now = this.now();
    const traits = this.traitIds();
    const params = insula.paramsFor(traits);
    const boredom = insula.boredomAt(now, this.state.lastInteractionTs, params);
    const energy = insula.energyAt(now, {
      wakeTime: this.cfg.wakeTime, bedtime: this.cfg.bedtime, floor: params.floor,
    });
    const memory = this.getMemory();
    const mental = memory ? affect.mentalFrom(memory, now) : { valence: 0, label: '平静', source: 'host', sign: 0 };
    const sched = gate.scheduleState(this.getScheduler(), now);

    const white = Boolean(whiteHit);
    const sg = sal.computeSalience({
      boredom: boredom.value, valence: mental.valence, whiteHit: white, busy: sched.busy,
      t1: params.t1, thetaVal: this.cfg.thetaVal,
    });

    return {
      now, trigger, text, traits, params, boredom, energy, mental,
      affect: { valence: mental.valence },
      schedule: sched, whiteHit: white, salience: sg,
      materials: [],
    };
  }

  /** 该不该开口的「下限」：代码定阈值，不交给模型（§8 想找你阈值落地） */
  lowerBoundSpeak(b) {
    if (b.boredom.value > b.params.t2) return 2;
    if (b.boredom.value > b.params.t1) return 1;
    if (b.whiteHit) return 2;
    if (Math.abs(b.mental.valence) >= this.cfg.thetaVal) return 2;
    return 0;
  }

  /** 白名单硬命中：宿主要求的事或社交技能在名单里 */
  whiteHitNow() {
    const sched = this.getScheduler();
    const wl = sched && Array.isArray(sched.whitelist) ? sched.whitelist : [];
    if (!wl.length) return false;
    return wl.some((x) => (typeof x === 'string' ? ENTERTAIN_SKILLS.includes(x) : ENTERTAIN_SKILLS.includes(x && x.id)));
  }

  /** 把数值转成语义标签：只把"结论"喂给模型，不喂阈值与原始数值（见提示词契约清单） */
  static _boredomLabel(v) {
    return v >= 0.6 ? '很无聊，想找主人' : v >= 0.35 ? '有点无聊，想找点事' : '不无聊';
  }
  static _energyLabel(v) {
    return v < 0.3 ? '精力偏低' : v < 0.6 ? '精力一般' : '精力充沛';
  }

  /** 模型提示词：只做选择题，输出枚举 JSON */
  buildPrompt(b) {
    const skills = (this.getScheduler() ? this.getScheduler().skills : [])
      .map((s) => s.id + '(' + s.name + ')').join('、');
    const mats = b.materials.length
      ? b.materials.map((m) => '- ' + String(m.text).slice(0, 60)).join('\n')
      : '（无）';
    const hh = new Date(b.now);
    const time = String(hh.getHours()).padStart(2, '0') + ':' + String(hh.getMinutes()).padStart(2, '0');
    // 颗粒度纪律（见 文档/提示词契约清单.md）：只写会改变 verdict 的决策信息。
    // 不写阈值 / 数值 / 公式 / 结构：boredom.t1/t2、valence 数值、thetaVal、迟滞等
    // 都是代码在模型之前已算完并过滤好的东西；写进来只会诱发模型越权重判或伪依赖。
    // 只给"结论"：现在是什么作息段、心情标签是什么、素材是什么。
    return [
      '你要替桌面宠物决定「现在要不要开口」。只输出一个 JSON 对象，不要多余文字。',
      '当前：' + time + '，作息段=' + (b.schedule.segment ? b.schedule.segment.name : '未知') +
        (b.schedule.busy ? '（忙碌）' : ''),
      '状态：' + Mind._boredomLabel(b.boredom.value) + '；' + Mind._energyLabel(b.energy.value),
      '心情：' + b.mental.label,
      '相关记忆（已按相关度排序，仅供参考，不可当作既成事实声称）：\n' + mats,
      '可选技能：' + (skills || 'chat'),
      'speak 只能取：0=不说，1=自言自语，2=对主人说。skill 取上面某个 id。',
      'reason 只能取：reply（回应主人）、seek（主动找主人）、self（自语）。',
      'line 必须是一句话（10–20字），符合心情，不能只写一个词，不要解释自己。',
      '输出示例：{"speak":2,"skill":"chat","reason":"seek","line":"忙完了吗，我有点无聊。"}',
    ].join('\n');
  }

  async askVerdict(b) {
    if (!this.cfg.useModel || !this.askModel) return null;
    try {
      const raw = await this.askModel('你只输出一个 JSON 对象，不要多余文字。', this.buildPrompt(b));
      return parseJSON(raw);
    } catch { return null; }
  }

  /** 校对模型 verdict：枚举合法、与阈值不矛盾、技能存在 */
  normalizeVerdict(v, b, floor) {
    const speakFloor = floor;
    let speak = v && Number(v.speak);
    if (![0, 1, 2].includes(speak)) speak = speakFloor;
    speak = Math.max(speak, speakFloor);          // 阈值是硬底线，模型不能把它调低

    const sched = this.getScheduler();
    const ids = sched ? sched.skills.map((s) => s.id) : [];
    let skill = v && typeof v.skill === 'string' ? v.skill : '';
    if (!ids.includes(skill)) skill = speak === 1 ? 'chat' : (ids.includes('chat') ? 'chat' : (ids[0] || ''));

    let reason = v && typeof v.reason === 'string' ? v.reason : '';
    if (!['reply', 'seek', 'self'].includes(reason)) {
      reason = b.trigger === 'host' ? 'reply' : (speak === 2 ? 'seek' : 'self');
    }
    if (speak === 2 && b.trigger === 'host') reason = 'reply';
    if (speak === 2 && b.trigger !== 'host') reason = 'seek';
    if (speak === 1) reason = 'self';
    if (speak === 0) reason = '';

    let line = v && typeof v.line === 'string' ? v.line.trim().slice(0, 40) : '';
    if (speak === 2) {
      skill = 'chat'; // 对宿主说话只有 chat 通道；气泡 ≠ 技能
      if (!line || line.length < 4) line = LINE_FALLBACK[b.mental.label] || '在的。';
    }

    return { speak, skill: speak ? skill : '', reason, line };
  }

  /**
   * 一次决策。trigger='tick' 主动轮；'host' 被动应答（绕行 salience）。
   * @returns verdict + 各区读数，供调用方执行与展示
   */
  async decide({ trigger = 'tick', text = '', dryRun = false, force = false } = {}) {
    const b = this.read({ trigger, text, whiteHit: trigger === 'tick' ? this.whiteHitNow() : false });

    // ── 被动应答：宿主发言必须回应，不走 salience（§8.7 宿主发言绕行）──
    if (trigger === 'host') {
      const cls = gate.classify({ id: 'reply', skillId: 'chat', text }, {
        blacklist: this.blacklist(), whitelist: this.whitelist(), greylist: this.greylist(),
      });
      if (cls.blocked) {
        // 黑名单走不到模型（§9 关键保证）；同时给人格演化记一次被拦意图
        if (!dryRun && this.onBlocked) {
          try { this.onBlocked(cls.hit, b.traits); } catch {}
        }
        return this.result(b, { speak: 2, skill: '', reason: 'reply', line: '这个我不能接。', blocked: true }, { calls: 0 });
      }
      return this.result(b, { speak: 2, skill: 'chat', reason: 'reply', line: '' }, { calls: 0 });
    }

    // ── 单 tick 单动作：同一分钟内只允许一次主动决策（宿主应答不受限）──
    const tk = this.acc.tickKey(b.now);
    if (trigger === 'tick' && !force && !dryRun && this.state.lastTickKey === tk) {
      return this.result(b, { speak: 0, skill: '', reason: 'tick', line: '' }, { calls: 0 });
    }
    if (trigger === 'tick' && !dryRun) this.state.lastTickKey = tk;

    // ── 免打扰：就寝 / 上课一律不主动开口，连模型都不叫（省调用）──
    if (b.schedule.quiet && !force) {
      return this.result(b, { speak: 0, skill: '', reason: 'quiet', line: '', accDetail: '免打扰时段' }, { calls: 0 });
    }

    // ── 闸门：过不了就 speak=0，零模型调用 ──
    const open = sal.nextOpen(Boolean(this.state.gateOpen), b.salience.value);
    b.gateOpen = open;
    if (!dryRun) this.state.gateOpen = open;

    if (!open && !force) {
      return this.result(b, { speak: 0, skill: '', reason: 'gate', line: '' }, { calls: 0 });
    }

    const floor = this.lowerBoundSpeak(b);
    if (floor === 0 && !force) {
      return this.result(b, { speak: 0, skill: '', reason: 'below', line: '' }, { calls: 0 });
    }

    // ACC 前置：静默 / 频次 / 重复冷却（不通过则不调模型）
    const pre = this.acc.allow(floor, 'chat', b.now, { state: this.state, quiet: b.schedule.quiet && !force });
    if (!pre.ok) {
      return this.result(b, { speak: 0, skill: '', reason: pre.why, line: '', accDetail: pre.detail }, { calls: 0 });
    }

    // 掷骰：代码管概率，避免每小时被模型叫醒几十次（§6 开口速率）
    const rate = insula.speakRatePerHour({
      boredom: b.boredom.value, energy: b.energy.value, quietFactor: this.cfg.quietFactor, params: b.params,
    });
    const p = b.whiteHit ? 1 : insula.speakChance(rate, this.cfg.intervalSec);
    if (!force && this.rand() > p) {
      return this.result(b, { speak: 0, skill: '', reason: 'dice', line: '' }, { calls: 0, speakRate: rate, chance: p });
    }

    // 取素材（通路 B）：只有过闸才动海马体
    const memory = this.getMemory();
    if (memory) {
      try { b.materials = memory.recall(b.text || '我现在有点无聊', { k: 3, markUse: false }) || []; } catch {}
    }

    // 前额叶：唯一一次模型调用
    let calls = 0;
    let modelVerdict = null;
    if (this.cfg.useModel && this.askModel) { calls = 1; modelVerdict = await this.askVerdict(b); }

    const verdict = this.normalizeVerdict(modelVerdict, b, floor);

    // ACC 后置校验（模型可能选了别的 speak）
    const post = this.acc.allow(verdict.speak, verdict.skill, b.now, { state: this.state, quiet: b.schedule.quiet && !force });
    if (!post.ok) {
      return this.result(b, { speak: 0, skill: '', reason: post.why, line: '', accDetail: post.detail }, { calls });
    }

    if (!dryRun && verdict.speak) {
      this.acc.record(this.state, { speak: verdict.speak, skill: verdict.skill, reason: verdict.reason, at: b.now });
      this.state.lastVerdictAt = b.now;
      this.state.lastVerdict = verdict;
    }

    return this.result(b, verdict, { calls, speakRate: rate, chance: p, modelUsed: Boolean(modelVerdict) });
  }

  result(b, verdict, extra = {}) {
    return {
      ok: true,
      trigger: b.trigger,
      verdict: {
        speak: verdict.speak, skill: verdict.skill, reason: verdict.reason,
        line: verdict.line || '', blocked: Boolean(verdict.blocked),
      },
      mental: b.mental,
      affect: b.affect,
      insula: {
        boredom: Number(b.boredom.value.toFixed(3)), inDeadzone: b.boredom.inDeadzone,
        energy: Number(b.energy.value.toFixed(3)), energyPhase: b.energy.phase,
        elapsedH: Number(b.boredom.elapsedH.toFixed(2)),
      },
      params: b.params,
      salience: b.salience,
      schedule: b.schedule,
      gateOpen: Boolean(b.gateOpen),
      materials: (b.materials || []).map((m) => ({ id: m.id, text: String(m.text).slice(0, 60), score: m.score })),
      calls: extra.calls || 0,
      speakRate: extra.speakRate != null ? Number(extra.speakRate.toFixed(3)) : null,
      chance: extra.chance != null ? Number(extra.chance.toFixed(3)) : null,
      modelUsed: Boolean(extra.modelUsed),
      accDetail: extra.accDetail || '',
    };
  }

  blacklist() {
    const s = this.getScheduler();
    return (s && s.blacklist) || [];
  }

  whitelist() {
    const s = this.getScheduler();
    return (s && s.whitelist) || [];
  }

  greylist() {
    return Array.isArray(this.state.greylist) ? this.state.greylist : [];
  }

  /** 宿主发话：只在这里更新 lastInteractionTs（与岛叶「仅宿主侧消息更新」对齐） */
  noteHostMessage(at = this.now()) {
    this.state.lastInteractionTs = at;
    this.state.gateOpen = false;
  }

  /** 供 UI：不产生决策，只读当前内心状态 */
  snapshot() {
    const b = this.read({ trigger: 'tick' });
    const rate = insula.speakRatePerHour({
      boredom: b.boredom.value, energy: b.energy.value, quietFactor: this.cfg.quietFactor, params: b.params,
    });
    return {
      ok: true,
      now: b.now,
      enabled: Boolean(this.cfg.enabled),
      lastInteractionTs: this.state.lastInteractionTs,
      idleH: Number(b.boredom.elapsedH.toFixed(2)),
      boredom: Number(b.boredom.value.toFixed(3)),
      inDeadzone: b.boredom.inDeadzone,
      energy: Number(b.energy.value.toFixed(3)),
      energyPhase: b.energy.phase,
      mental: b.mental,
      params: b.params,
      salience: b.salience,
      gateOpen: Boolean(this.state.gateOpen),
      schedule: b.schedule,
      speakRatePerHour: Number(rate.toFixed(3)),
      speaks: this.state.speaks.slice(-10),
      lastVerdict: this.state.lastVerdict || null,
      traits: b.traits,
      cfg: this.cfg,
    };
  }
}

module.exports = { Mind, parseJSON, LINE_FALLBACK, clamp, ENTERTAIN_SKILLS };
