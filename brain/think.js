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
const mstate = require('./mental_state');
// v1.0：两个新脑区为纯代码、零模型；缺失时降级为 null，不影响任何既有闸门。
let motivationMod = null, attentionMod = null;
try { motivationMod = require('./motivation'); } catch (_) {}
try { attentionMod = require('./attention'); } catch (_) {}
// V2.0：新脑区全部防御式加载；任一缺失/异常都降级为 null，绝不改变既有的闸门与 ACC 语义。
let relationsMod = null, dualProcessMod = null, jointAttentionMod = null, readV2MMod = null, appraiseMod = null;
try { relationsMod = require('./relations'); } catch (_) {}
try { dualProcessMod = require('./dualProcess'); } catch (_) {}
try { jointAttentionMod = require('./jointAttention'); } catch (_) {}
try { readV2MMod = require('./readV2M'); } catch (_) {}
try { appraiseMod = require('./appraiseShape87'); } catch (_) {}
// V2.0：宿主未把 dataDir 注入 cfg 时，回退到统一解析（与 relations / 审计模块同源）。
let dataDirMod = null;
try { dataDirMod = require('./dataDir'); } catch (_) {}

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
function numOr(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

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
    this.onSignal = o.onSignal || null;     // 主线 D：在线只记证据，离线才归并成提案
    this.getEmbedder = o.getEmbedder || null; // 阶段1：可选本地嵌入器（惰性，模型缺失时不影响运行）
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
      vecRecall: false,          // 阶段1：向量召回臂默认关闭，由宿主面板/思维层开启
    }, o.cfg || {});
    this.acc = new gate.ACC({ perHour: this.cfg.speakPerHour, selfRepeatMin: this.cfg.selfRepeatMin });
  }

  setCfg(next) {
    Object.assign(this.cfg, next || {});
    this.acc.perHour = Number(this.cfg.speakPerHour) || 1;
    this.acc.selfRepeatMin = Number(this.cfg.selfRepeatMin) || 15;
  }

  /** V2.0：数据目录——优先宿主 cfg，其次统一解析；解析失败返回 undefined，各模块自行降级。 */
  dirOf() {
    if (this.cfg && (this.cfg.dataDir || this.cfg.dir)) return this.cfg.dataDir || this.cfg.dir;
    if (dataDirMod && typeof dataDirMod.resolveDataDir === 'function') {
      try { return dataDirMod.resolveDataDir(); } catch (_) {}
    }
    return undefined;
  }

  traitIds() {
    const p = this.getPersona();
    if (!p || !Array.isArray(p.traits)) return [];
    return p.traits.map((t) => t.id).filter(Boolean);
  }

  /** 黑板 + 各区读数（一次决策周期内只算一次） */
  // V2.0：trackHabituation 仅由 decide() 开启；snapshot() 只读，不写习惯化审计。
  read({ trigger = 'tick', text = '', whiteHit = false, trackHabituation = false } = {}) {
    const now = this.now();
    const dir = this.dirOf();
    const traits = this.traitIds();
    const params = insula.paramsFor(traits);
    const boredom = insula.boredomAt(now, this.state.lastInteractionTs, params);
    const energy = insula.energyAt(now, {
      wakeTime: this.cfg.wakeTime, bedtime: this.cfg.bedtime, floor: params.floor,
    });
    const memory = this.getMemory();
    // 主线 A：所有消费端只读这一个读数（背景心境 48h + 即时情绪 45m/20m 合成）。
    // sampleValence 仍采 event 冲量，θ_val 校准语义不变。
    const mental = mstate.read({ memory, now, eventState: this.state.mental || null });
    // V2.0：M 的真源是 relations.view——mstate.read 从来不产 warmth / pendingCount / about。
    let relM = null;
    if (relationsMod) {
      try {
        const rv = relationsMod.view({ now, dir, brainId: this.cfg.brainId });
        relM = rv && rv.M && typeof rv.M === 'object' ? rv.M : null;
      } catch (_) { relM = null; }
    }
    const sched = gate.scheduleState(this.getScheduler(), now);

    const white = Boolean(whiteHit);
    const novelty = white ? 0.8 : (trigger === 'host' ? 0.5 : 0.3);
    // V2.0：习惯化系数——key 用 trigger+skill 归一化；只压 novelty 表达，不写生产状态。
    let H = 1;
    if (trackHabituation && dualProcessMod && typeof dualProcessMod.habituation === 'function') {
      try {
        let skill = 'chat';
        const schedObj = this.getScheduler();
        if (schedObj && typeof schedObj.segmentAt === 'function') {
          const seg = schedObj.segmentAt(now);
          skill = (seg && (seg.skillId || (seg.skill && seg.skill.id))) || 'chat';
        }
        const key = typeof dualProcessMod.normKey === 'function'
          ? dualProcessMod.normKey(trigger + ':' + skill)
          : String(trigger + ':' + skill).replace(/\s+/g, '');
        const hr = dualProcessMod.habituation({ key, now, dir, windowMs: 86400000, per: 0.2 });
        H = hr && Number.isFinite(Number(hr.H)) ? clamp(Number(hr.H), 0.2, 1) : 1;
      } catch (_) { H = 1; }
    }
    const noveltyEff = clamp(novelty * H, 0, 1);

    // V2.0：唤醒走 readV2M（内部 arousalV2.fromSignals），novelty 入口已经是习惯化后的值。
    let arousalForM = numOr(mental.arousal, 0.5);
    if (readV2MMod && typeof readV2MMod.read === 'function') {
      try {
        const v2 = readV2MMod.read({
          memory, now, eventState: this.state.mental || null,
          M: relM || undefined,
          signals: {
            novelty: noveltyEff,
            urgency: sched.busy ? 0.4 : 0.1,
            interruption: trigger === 'host' ? 1 : 0,
          },
        });
        if (v2 && Number.isFinite(Number(v2.arousal))) arousalForM = clamp(Number(v2.arousal), 0, 1);
      } catch (_) {}
    }

    // v1.0：动机 / 注意竞争只落黑板，纯代码零模型；任一异常都降级为 null，不增加 calls。
    let m = null, att = null;
    if (motivationMod) {
      try {
        m = motivationMod.compute({
          boredom: boredom.value, energy: energy.value,
          valence: mental.valence, arousal: arousalForM,
          intensity: numOr(mental.intensity, 0),
          // V2.0：warmth 数域 [-3,3]，clamp 到该域而非吞成 0；pendingCount 来自 M。
          pendingCount: numOr(relM && relM.pendingCount, 0),
          warmth: clamp(numOr(relM && relM.warmth, 0), -3, 3),
          about: relM && relM.about,
          novelty: noveltyEff, inhibition: 0,
          segment: (sched.segment && sched.segment.id) || 'free', confidence: 1,
        });
      } catch (_) { m = null; }
    }
    if (attentionMod) {
      try {
        att = attentionMod.compete({
          boredom: boredom.value, valence: mental.valence, novelty: noveltyEff,
          urgency: sched.busy ? 0.4 : 0.1, interruption: trigger === 'host' ? 1 : 0,
          whiteHit: white, hostMessage: trigger === 'host',
        });
      } catch (_) { att = null; }
    }

    // V2.0：注意赢家权重 + 共同注意。gaze 从黑板派生（宿主发话 / 显式 cfg.gaze）。
    const attW = att && att.weights && Number.isFinite(Number(att.weights[att.winner]))
      ? Number(att.weights[att.winner]) : 0;
    const gaze = Boolean(trigger === 'host' || this.cfg.gaze);
    let joint = null, jointGaze = 0, jointChannel = 0;
    if (jointAttentionMod && (gaze || (relM && relM.about))) {
      try {
        joint = jointAttentionMod.infer({
          about: relM && relM.about, gaze, drag: false,
          warmth: clamp(numOr(relM && relM.warmth, 0), -3, 3), now, dir,
        });
        jointGaze = joint && Number.isFinite(Number(joint.jointGaze)) ? clamp(Number(joint.jointGaze), 0, 1) : 0;
        if (typeof jointAttentionMod.channel === 'function') {
          const ch = jointAttentionMod.channel({ belief: joint && joint.belief, gaze, about: relM && relM.about });
          if (Number.isFinite(Number(ch))) jointChannel = clamp(Number(ch), 0, 1);
        }
        if (!jointChannel) jointChannel = jointGaze;
      } catch (_) { joint = null; jointGaze = 0; jointChannel = 0; }
    }

    // V2.0：attW 作为只抬不降的附加项；jointChannel 并入第四通道（novelty）。
    const sg = sal.computeSalience({
      boredom: boredom.value, valence: mental.valence, whiteHit: white, busy: sched.busy,
      t1: params.t1, thetaVal: this.cfg.thetaVal,
      novelty: noveltyEff, attentionWeight: attW, jointGaze: jointChannel,
    });

    // v1.0：CLASS_WEIGHT 不再死代码——classify 权重作为置信度落黑板供下游消费；
    // 绝对否决仍由 decide() 里的 classify 硬拦，权重不改任何 blocked 语义。
    let gateWeight = 1;
    try {
      const cls = gate.classify(
        { id: text ? 'line' : 'idle', skillId: 'chat', text },
        { blacklist: this.blacklist(), whitelist: this.whitelist(), greylist: this.greylist() }
      );
      gateWeight = Number.isFinite(Number(cls.weight)) ? Number(cls.weight) : 1;
    } catch (_) {}

    return {
      now, trigger, text, traits, params, boredom, energy, mental, m, att,
      gateWeight,
      affect: { valence: mental.valence },
      schedule: sched, whiteHit: white, salience: sg,
      // V2.0 黑板新增字段：只增不删，旧消费端无感。
      M: relM, relM, dir, gaze, joint, jointGaze, jointChannel,
      novelty: noveltyEff, noveltyEff, habituationH: H, attWeight: attW,
      materials: [],
    };
  }

  /** 该不该开口的「下限」：代码定阈值，不交给模型（§8 想找你阈值落地） */
  lowerBoundSpeak(b) {
    let floor = 0;
    if (b.boredom.value > b.params.t2) floor = 2;
    else if (b.boredom.value > b.params.t1) floor = 1;
    if (b.whiteHit) floor = Math.max(floor, 2);
    if (Math.abs(b.mental.valence) >= this.cfg.thetaVal) floor = Math.max(floor, 2);
    // v1.0：动机意图只抬高下限（取 max），绝不降低原有硬阈值。
    const intent = b.m && b.m.intent ? numOr(b.m.intent.speak, 0) : 0;
    if (intent >= 0.6) floor = Math.max(floor, 1);
    if (intent >= 0.85) floor = Math.max(floor, 2);
    // V2.0：注意赢家权重只抬不降；hostMessage 绝对抢占仍在 decide() 上游绕行，三名单/ACC 不变。
    if (numOr(b.attWeight, 0) >= 0.5) floor = Math.max(floor, 1);
    return floor;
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
      if (!line || line.length < 4) {
        line = LINE_FALLBACK[b.mental.label] || '在的。';
        if (this.onSignal) {
          try { this.onSignal('fallback', { at: b.now, skillId: skill, text: line, evidenceId: 'line-fallback' }); } catch {}
        }
      }
    }

    return { speak, skill: speak ? skill : '', reason, line };
  }

  /** V2.0 双系统快路径：纯代码 verdict（零模型调用），完全复用既有 normalize 语义。 */
  fastVerdict(b, floor, focus) {
    // normalizeVerdict(null,…) 本身就是纯代码：speak=floor、skill 取调度默认、
    // reason 按 trigger（host→reply / 主动 2→seek / 自语→self）、line 只取 LINE_FALLBACK。
    const v = this.normalizeVerdict(null, b, floor);
    b.fastPath = { path: 'fast', focus: focus || '', floor: v.speak };
    return v;
  }

  /**
   * 一次决策。trigger='tick' 主动轮；'host' 被动应答（绕行 salience）。
   * @returns verdict + 各区读数，供调用方执行与展示
   */
  async decide({ trigger = 'tick', text = '', dryRun = false, force = false } = {}) {
    // V2.0：decide 才开启习惯化审计（snapshot 只读不写）。
    const b = this.read({ trigger, text, whiteHit: trigger === 'tick' ? this.whiteHitNow() : false, trackHabituation: true });

    // ── 被动应答：宿主发言必须回应，不走 salience（§8.7 宿主发言绕行）──
    if (trigger === 'host') {
      const cls = gate.classify({ id: 'reply', skillId: 'chat', text }, {
        blacklist: this.blacklist(), whitelist: this.whitelist(), greylist: this.greylist(),
      });
      // 首次触发的未知意图不判断、不阻断，只记一条证据；归并留给离线工位
      if (cls.class === 'unknown' && this.onSignal) {
        try { this.onSignal('unknown', { at: b.now, skillId: 'chat', text, evidenceId: 'classify-unknown' }); } catch {}
      }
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
      return this.result(b, { speak: 0, skill: '', reason: 'quiet', line: '' },
        { calls: 0, accDetail: '免打扰时段' });
    }

    // ── 闸门：过不了就 speak=0，零模型调用 ──
    // v1.0：动机意图以 max 方式并入显著性，只抬不降；绝对否决路径不变。
    const intentSpeak = b.m && b.m.intent ? numOr(b.m.intent.speak, 0) : 0;
    const gateSignal = Math.max(b.salience.value, intentSpeak * 0.5);
    const open = sal.nextOpen(Boolean(this.state.gateOpen), gateSignal);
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
      return this.result(b, { speak: 0, skill: '', reason: pre.why, line: '' },
        { calls: 0, accDetail: pre.detail });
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
      try {
        const qtext = b.text || '我现在有点无聊';
        let opts = { k: 3, markUse: false };
        // 阶段1：向量臂由思维层决定是否启用（配置项 vecRecall，默认关闭）。
        // 本地模型不可用时静默退回纯词表——不抛错、不产生语义结论、不消耗云端 token。
        if (this.cfg && this.cfg.vecRecall && this.getEmbedder) {
          try {
            const emb = this.getEmbedder();
            if (emb && emb.available()) opts.queryVec = (await emb.embed([qtext]))[0];
          } catch {}
        }
        b.materials = memory.recall(qtext, opts) || [];
      } catch {}
    }

    // ── V2.0 双系统：askVerdict 之前判路径。fast 零模型；任何异常都降级为原行为。 ──
    let fastVerdict = null;
    if (dualProcessMod && typeof dualProcessMod.decide === 'function') {
      try {
        const focus = trigger === 'host' ? 'host' : ((b.att && b.att.winner) || 'tick');
        const signals = {
          salience: b.salience && b.salience.value,
          valence: b.mental && b.mental.valence,
          arousal: b.mental && b.mental.arousal,
          busy: b.schedule && b.schedule.busy,
          segment: (b.schedule && b.schedule.segment && b.schedule.segment.id) || 'free',
          floor, intent: b.m && b.m.intent && b.m.intent.speak,
          attWeight: b.attWeight, focus,
          habituationH: numOr(b.habituationH, 1), // V2.0：未习惯化必走 slow，避免模型永不参与
        };
        const dp = dualProcessMod.decide({
          signals, floor, noveltyEff: numOr(b.noveltyEff, 0), focus,
          habituationH: numOr(b.habituationH, 1),
          now: b.now, dir: b.dir || this.dirOf(),
        });
        b.dualProcess = { path: dp && dp.path === 'fast' ? 'fast' : 'slow', reason: (dp && dp.reason) || '' };
        if (dp && dp.path === 'fast') fastVerdict = this.fastVerdict(b, floor, focus);
      } catch (_) {
        fastVerdict = null;
        b.dualProcess = { path: 'slow', reason: 'dualProcess 降级' };
      }
    }

    // 前额叶：唯一一次模型调用（fast 路径跳过，calls 保持 0）
    let calls = 0;
    let modelVerdict = null;
    if (!fastVerdict && this.cfg.useModel && this.askModel) { calls = 1; modelVerdict = await this.askVerdict(b); }

    const verdict = fastVerdict || this.normalizeVerdict(modelVerdict, b, floor);

    // ── V2.0 在线重评：代码建议只当"当轮表达抑制系数"，不改 mental / relations 持久化状态。 ──
    // applied:true 只写 trace；数值全部来自代码，禁止模型写数值。
    try {
      if (appraiseMod && typeof appraiseMod.offlineReappraisal === 'function' && verdict.line) {
        let rows = [];
        if (memory && memory.state && Array.isArray(memory.state.active)) {
          rows = (affect.moodRows(memory, b.now) || []).map((r) => {
            // 代码从文本派生效价；数值不来自模型。
            const v = affect.valenceFromRows([r]);
            return {
              id: r.id, at: r.at,
              valence: v ? v : numOr(affect.LABEL_SIGN[affect.labelFrom(r.text)], 0),
              reappraised: r.reappraised,
            };
          });
        }
        if (!rows.length) rows = [{ id: 'live-' + b.now, at: b.now, valence: b.mental && b.mental.valence }];
        const rp = appraiseMod.offlineReappraisal(rows, b.now);
        const sug = rp && Array.isArray(rp.proposals) && rp.proposals.length
          ? rp.proposals[rp.proposals.length - 1] : null;
        if (sug) {
          const orig = Math.abs(numOr(sug.original, 0));
          const ratio = clamp(Math.abs(numOr(sug.suggested, 0)) / Math.max(orig, 0.0001), 0.5, 1);
          if (ratio < 1) verdict.line = verdict.line.slice(0, Math.max(6, Math.floor(verdict.line.length * ratio)));
          b.reappraisalTrace = {
            id: sug.id, original: sug.original, suggested: sug.suggested,
            ratio: Number(ratio.toFixed(4)), applied: true, layer: 'online-expression-only',
            at: b.now, note: '仅当轮表达抑制；不改 mental 持久化状态',
          };
        }
      }
    } catch (_) { b.reappraisalTrace = null; }

    // 主线 F / C：行动前纯规则边界检查（零模型、不做语义判断）。
    // 主动 tick 原本绕过 gate.classify，模型产出的 line 没有内容级闸门；
    // 这里只查三名单的结构化结论，命中即拦下并交给 ① 的被拦意图传感器。
    if (verdict.speak && verdict.line) {
      const chk = gate.classify(
        { id: 'line', skillId: verdict.skill, text: verdict.line },
        { blacklist: this.blacklist(), whitelist: this.whitelist(), greylist: this.greylist() },
      );
      if (chk.blocked) {
        if (!dryRun && this.onBlocked) { try { this.onBlocked(chk.hit, b.traits); } catch {} }
        if (this.onSignal) {
          try { this.onSignal('blocked', { at: b.now, skillId: verdict.skill, text: verdict.line, evidenceId: 'line-guard' }); } catch {}
        }
        return this.result(b, { speak: 0, skill: '', reason: 'line-guard', line: '' },
          { calls, accDetail: '行动前边界拦截' });
      }
    }

    // ACC 后置校验（模型可能选了别的 speak）
    const post = this.acc.allow(verdict.speak, verdict.skill, b.now, { state: this.state, quiet: b.schedule.quiet && !force });
    if (!post.ok) {
      return this.result(b, { speak: 0, skill: '', reason: post.why, line: '' },
        { calls, accDetail: post.detail });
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
      motivation: b.m || null,
      attention: b.att || null,
      // V2.0：附加信号 / 路径 / 重评 trace 只作观测出口，不改任何持久化状态。
      attentionWeight: numOr(b.attWeight, 0),
      jointGaze: numOr(b.jointGaze, 0),
      jointChannel: numOr(b.jointChannel, 0),
      noveltyEff: numOr(b.noveltyEff, 0),
      habituationH: numOr(b.habituationH, 1),
      dualProcess: b.dualProcess || null,
      fastPath: b.fastPath || null,
      reappraisal: b.reappraisalTrace || null,
      M: b.relM || null,
      gateWeight: numOr(b.gateWeight, 1),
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
