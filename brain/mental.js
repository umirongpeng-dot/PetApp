/**
 * 心理活动系统（mental activity）v1
 * ------------------------------------------------------------
 * 解决的问题：旧实现把"一句话里出现的情绪词"直接当作桌宠的心情。
 * 于是宿主问「你讨厌什么」→ 命中「讨厌」→ sign=-1 → 心情变负、标签变生气。
 * 那不是她的情绪，那只是**话题**。
 *
 * 本模块把"情绪"拆成两层：
 *   1) 归属判定（attribution）：这句话里的情绪是谁的？
 *      - self     桌宠自己说的（真实自我表达）
 *      - directed 宿主冲她来的（夸奖 / 责备，强度最高）
 *      - empathy  宿主自述情绪（感染、共情，打折）
 *      - topic    只是提到/问到这个情绪词（**不产生情绪**，只留一个念头）
 *   2) 评估 + 惯性（appraisal + inertia）：
 *      情绪是二维的（效价 valence × 唤醒 arousal），且有惯性——新刺激按强度与
 *      旧情绪竞争，不会一句话就把心情翻面，也不会永久黏住（半衰到期自动回 0）。
 *
 * affect.js 仍然负责"词 → sign/label"这张表和 valence 的算术聚合，本模块只管
 * 语义归属与状态演化。二者不重复：affect 是词表算子，mental 是心理状态机。
 */
const affect = require('./affect');
const derived = require('./derived');
const arousalV2 = require('./arousalV2'); // V1.0 唤醒唯一真源

const HOUR_MS = 3600000;
const VALENCE_HALF_LIFE_MIN = 45;   // 效价惯性半衰：约 45 分钟后回归中性
const AROUSAL_HALF_LIFE_MIN = 20;   // 唤醒衰减更快
const AROUSAL_BASE = 0.3;           // 静息唤醒
const DEAD_ZONE = 0.12;             // |valence| 小于此值算平静，不硬凹情绪
const INERTIA = 0.4;                // 旧情绪保留系数（越大越"缓过来慢"）

/** 封闭枚举：心理活动标签（与 affect.LABELS 对齐，不外扩） */
const LABELS = affect.LABELS;

const QUESTION_RE = /[?？]|吗|呢|什么|为什么|怎么|哪(?!怕)|是不是|有没有|好不好|要不要|多少|几点/;
const SECOND_PERSON = /你|您|小鱼/;
const FIRST_PERSON = /我(?!们)/;
const PRAISE_RE = /真乖|好乖|真棒|好棒|厉害|喜欢你|好可爱|真可爱|聪明|好孩子|谢谢你|辛苦你/;
const BLAME_RE = /讨厌你|我恨你|滚开|滚!|闭嘴|烦人|废物|笨死|不听话|打死你/;
const STRONG_RE = /崩溃|气死|受不了|最爱|超级|特别|非常|恶心|痛死/;
const NEGATION_RE = /不讨厌|不烦|不生气|别生气|不担心|没生气|不怕/;
const QUOTE_RE = /[「『《“”‘’"]|(?:她|他|别人|有人|人家)\s*(?:说|觉得|认为)/;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/**
 * arousal 的真实输出端清单（约束：任一取消就该删掉 arousal 字段）
 * 观测渠道（面板显示 / 二级库存档）不算输出端——它们不消费状态，只是展示。
 * 表情动画强度、主动开口紧迫度尚未实现，列 v1 待办。
 */
const AROUSAL_OUTPUTS = [
  { id: 'label', desc: '标签判定的第二轴（同是负性：高唤醒→生气/烦，低唤醒→难过/委屈）', status: 'v0 已实现' },
  { id: 'tone', desc: '注入提示语的语气强度（mental.hint：情绪挺冲 / 有点淡）', status: 'v0 已实现' },
  { id: 'expression', desc: '表情/动画强度（行动层读，字段来自思维层）', status: 'v1 待办' },
  { id: 'seek', desc: '主动开口紧迫度（高唤醒时 seek 概率略高）', status: 'v1 待办' },
];

/** 一句话的结构特征（不判情绪，只判"这是哪种句子"） */
function classify(text) {
  const t = String(text || '').trim();
  return {
    text: t,
    isQuestion: QUESTION_RE.test(t),
    aboutPet: SECOND_PERSON.test(t),
    aboutHost: FIRST_PERSON.test(t),
    praise: PRAISE_RE.test(t),
    blame: BLAME_RE.test(t),
    strong: STRONG_RE.test(t),
    negated: NEGATION_RE.test(t),
    quoted: QUOTE_RE.test(t),
    exclaim: /[!！]/.test(t),
    words: affect.matchWords(t).map((h) => h.word),
  };
}

/**
 * 归属判定显式规则表（纯代码、可逐条单测；顺序即优先级，首条命中即返回）。
 * 句式 + 人称 + 情绪词位置的组合，全部写死在这里，不再散落在 if 链里。
 */
const ATTRIBUTION_RULES = [
  { id: 'R0', kind: 'self',     conf: 0.9,  desc: 'PET 说的话',                    when: (c, r) => r === 'pet' || r === 'self' },
  { id: 'R1', kind: 'topic',    conf: 0.75, desc: '否定/澄清句（我不讨厌你）',      when: (c) => c.negated },
  { id: 'R2', kind: 'topic',    conf: 0.7,  desc: '引用/转述（"她说…"/「…」）',     when: (c) => c.quoted },
  { id: 'R3', kind: 'directed', conf: 0.9,  desc: '责备句式（讨厌你/滚开/闭嘴，本身即第二人称）', when: (c) => c.blame },
  { id: 'R4', kind: 'directed', conf: 0.85, desc: '第二人称+夸奖（你真乖）',        when: (c) => c.praise && c.aboutPet },
  { id: 'R5', kind: 'topic',    conf: 0.8,  desc: '疑问句（你讨厌什么？）',          when: (c) => c.isQuestion },
  { id: 'R6', kind: 'empathy',  conf: 0.75, desc: '第一人称自述情绪（我今天很烦）', when: (c) => c.aboutHost },
  { id: 'R7', kind: 'topic',    conf: 0.7,  desc: '兜底：单纯提及',                 when: () => true },
];

/** 归属判定：这句话里的情绪到底是谁的（规则表逐条匹配） */
function attribute(role, text) {
  const c = classify(text);
  for (const rule of ATTRIBUTION_RULES) {
    if (rule.when(c, role)) return { kind: rule.kind, conf: rule.conf, rule: rule.id, c };
  }
  return { kind: 'topic', conf: 0.7, rule: 'R7', c };
}

/** 人格特质对情绪强度的调制（唯一性 → 情绪反应差异） */
function traitMod(traits) {
  const has = (id) => Array.isArray(traits) && traits.includes(id);
  const mod = { pos: 1, neg: 1, arousal: 0 };
  if (has('emotional')) { mod.pos += 0.15; mod.neg += 0.25; mod.arousal += 0.08; }
  if (has('restless')) { mod.arousal += 0.1; mod.neg += 0.05; }
  if (has('cynical')) mod.neg += 0.1;
  if (has('aloof')) mod.pos -= 0.1;
  if (has('lively') || has('playful')) { mod.pos += 0.12; mod.arousal += 0.06; }
  if (has('supportive') || has('open')) mod.pos += 0.08;
  if (has('calm')) { mod.pos -= 0.15; mod.neg -= 0.2; mod.arousal -= 0.08; }
  if (has('steady') || has('moderate')) { mod.pos -= 0.08; mod.neg -= 0.15; }
  if (has('patient') || has('forgiving')) mod.neg -= 0.15;
  if (has('cautious')) mod.neg += 0.05;
  // 主线 B：派生词只贡献一个按档位缩放的增量，具体系数来自代码常量表，不是模型输出
  const d = derived.traitModDelta(traits);
  mod.pos += d.pos; mod.neg += d.neg; mod.arousal += d.arousal;
  return {
    pos: clamp(mod.pos, 0.5, 1.6),
    neg: clamp(mod.neg, 0.5, 1.6),
    arousal: clamp(mod.arousal, -0.15, 0.25),
  };
}

/**
 * 评估（appraisal）：刺激 → 这一次的情绪冲量。
 * topic 的冲量为 0（只留念头），这正是「你讨厌什么」不再改变心情的原因。
 */
function appraise({ role = 'host', text = '', traits = [], insula = null } = {}) {
  const a = attribute(role, text);
  const c = a.c;
  const hits = affect.matchWords(text);

  let base = 0;
  if (hits.length) {
    base = hits.reduce((s, h) => s + h.sign, 0) / hits.length;
  } else if (a.kind === 'directed') {
    base = c.praise ? 0.6 : (c.blame ? -0.7 : 0);
  }
  const stimLabel = hits.length ? hits[0].label : (c.praise ? '开心' : (c.blame ? '生气' : null));

  const mod = traitMod(traits);
  // self=0：她自己说的话不是外部事件，不进 valence 累加（选 A，防自我放大）。
  // 自我表达只由 markExpressed() 记「表达了什么」用于日记/存档留痕，不塑造心情。
  const kindFactor = { self: 0, directed: 1.2, empathy: 0.4, topic: 0 }[a.kind] ?? 0;
  let v = base * kindFactor * ((base > 0) ? mod.pos : mod.neg);
  if (c.negated) v *= 0.4;                     // 「我不讨厌你」不该记成负面
  if (c.strong && a.kind !== 'empathy') v *= 1.3; // 别人的情绪不该替她放大

  // 内感受影响：累了更容易烦，精力足时情绪更快复平（不改变方向）
  let insulaAdj = 0;
  if (insula) {
    const energy = Number(insula.energy);
    const boredom = Number(insula.boredom);
    if (Number.isFinite(energy) && energy < 0.3) insulaAdj -= 0.08;
    if (Number.isFinite(boredom) && boredom > 0.7) insulaAdj -= 0.05;
  }
  v = clamp(v + (v !== 0 ? insulaAdj : 0), -1, 1);

  const intensity = clamp(Math.abs(v), 0, 1);
  const arousal = clamp(
    AROUSAL_BASE + Math.abs(v) * 0.45 + (c.strong ? 0.2 : 0) + (c.exclaim ? 0.08 : 0) + mod.arousal
      - (a.kind === 'empathy' ? 0.1 : 0),   // 感染是"隔了一层"的，唤醒低一些
    0, 1,
  );

  let note = '';
  if (a.kind === 'topic') {
    note = hits.length ? ('被提到「' + hits[0].word + '」，只是话题') : '';
  } else if (a.kind === 'empathy') {
    note = '主人自己的情绪，我跟着有点感染';
  } else if (a.kind === 'directed') {
    note = c.praise ? '主人在夸我' : '主人这话是冲我来的';
  }

  return {
    kind: a.kind,
    confidence: a.conf,
    stimulusLabel: stimLabel,
    words: c.words,
    valence: v,
    arousal,
    intensity,
    note,
    isQuestion: c.isQuestion,
  };
}

/** 情绪惯性衰减：不写快照、不跑定时器，读的时候按时间算 */
function decay(prev, now) {
  if (!prev || !Number.isFinite(Number(prev.at))) return { valence: 0, arousal: AROUSAL_BASE, intensity: 0, label: '平静', at: now, cause: '' };
  const dtMin = Math.max(0, (now - Number(prev.at)) / 60000);
  const kv = Math.pow(0.5, dtMin / VALENCE_HALF_LIFE_MIN);
  const ka = Math.pow(0.5, dtMin / AROUSAL_HALF_LIFE_MIN);
  const valence = (Number(prev.valence) || 0) * kv;
  const arousal = AROUSAL_BASE + ((Number(prev.arousal) || AROUSAL_BASE) - AROUSAL_BASE) * ka;
  return {
    valence,
    arousal,
    intensity: (Number(prev.intensity) || 0) * kv,
    label: labelOf(valence, arousal, null, 'neutral') || prev.label || '平静', // 标签跟着状态走，不挂旧情绪
    at: now,
    cause: prev.cause || '',
  };
}

/**
 * 二维 → 封闭标签。标签由"当前状态"决定，不再由"最先命中的词"决定；
 * 刺激标签只在边界情况做 tiebreaker。
 */
function labelOf(valence, arousal, stimLabel, kind) {
  if (Math.abs(valence) < DEAD_ZONE) {
    // 死区：按状态归零，而不是"有点动静就烦"
    if (valence > 0) return '满足';
    return arousal >= 0.62 ? '烦' : '平静';
  }
  if (valence > 0) return arousal >= 0.55 ? '开心' : '满足';
  if (kind === 'empathy') {
    // 别人的情绪隔了一层：是替主人担心/心疼，不是她自己在生气
    return valence <= -0.55 ? '难过' : '担心';
  }
  if (stimLabel === '委屈' && kind === 'directed') return '委屈';
  if (arousal >= 0.62) return '生气';
  if (stimLabel === '担心' || stimLabel === '害怕' || stimLabel === '焦虑') return '担心';
  if (valence <= -0.55 && arousal < 0.5) return '难过';
  if (stimLabel === '难过') return valence <= -0.3 ? '难过' : '烦';
  if (stimLabel === '委屈') return '委屈';
  return '烦';
}

/**
 * 走一步：输入一句话，输出新的心理活动状态。
 * @returns {{state:object, appraisal:object}}
 */
function step({ role = 'host', text = '', prev = null, traits = [], insula = null, now = Date.now(), source = '' } = {}) {
  const p = decay(prev, now);
  const ap = appraise({ role, text, traits, insula });

  let valence = p.valence;
  let arousal = p.arousal;
  let intensity = p.intensity;

  if (ap.kind === 'topic') {
    // 话题：心情不动，只是"心里闪过一个念头"——唤醒只给一个下限，不做累加（否则连问几句就飙到 1.0）
    arousal = clamp(Math.max(p.arousal, AROUSAL_BASE + (ap.words.length ? 0.12 : 0)), 0, 1);
    intensity = clamp(p.intensity, 0, 1);
  } else if (ap.intensity > 0) {
    const w = ap.intensity / Math.max(1e-6, ap.intensity + p.intensity * INERTIA);
    valence = p.valence * (1 - w) + ap.valence * w;
    arousal = clamp(p.arousal * (1 - w) + ap.arousal * w, 0, 1);
  }
  // 强度跟随当前效价量级（旧情绪的残余按衰减计入），不会一次责备就永久 0.95
  intensity = clamp(Math.max(Math.abs(valence), (ap.kind === 'topic' ? 0 : p.intensity) * INERTIA * 0.4), 0, 1);

  const label = labelOf(valence, arousal, ap.stimulusLabel, ap.kind) || '平静';

  const state = {
    at: now,
    valence: Number(valence.toFixed(3)),
    arousal: Number(arousal.toFixed(2)),
    intensity: Number(intensity.toFixed(2)),
    label: LABELS.includes(label) ? label : '平静',
    sign: affect.LABEL_SIGN[label] ?? 0,
    kind: ap.kind,
    source: source || (role === 'pet' ? 'self' : 'host'),
    cause: String(text || '').slice(0, 60),
    note: ap.note,
    stimulus: ap.stimulusLabel || '',
    confidence: ap.confidence,
    expressed: false,
  };
  return { state, appraisal: ap };
}

/** 她说出口的话里有没有带情绪 → 标记"表达出来了"（不重复计入心情） */
function markExpressed(state, replyText) {
  if (!state) return state;
  const hits = affect.matchWords(replyText);
  state.expressed = hits.length > 0;
  if (hits.length) state.expression = hits[0].word;
  return state;
}

/** 注入给模型的一句心情提示（只影响语气，不参与动作决策） */
function hint(m) {
  if (!m) return '';
  const tone = m.arousal >= 0.65 ? '、情绪挺冲' : (m.arousal <= 0.32 ? '、有点淡' : '');
  const v = Math.abs(Number(m.valence) || 0) >= 0.05 ? '（valence ' + Number(m.valence).toFixed(2) + '）' : '';
  return '【此刻心情】' + m.label + tone + v;
}

/* v0.8.0-update */
/** v0.8.0 臂 D：arousal 独立成轴（不再由 |valence| 推出）+ 双指数快慢残留。
 *  默认不切换现有 appraise/decay；开关留下一包（127 项回归按旧公式写，硬切会假红）。 */
function appraiseV2(ap, input) {
  const x = (input && typeof input === 'object') ? input : {};
  const v = Math.max(-1, Math.min(1, Number(ap && ap.valence) || 0));
  // V1.0 直接委托 arousalV2.fromSignals：消除本模块独立唤醒公式与权重漂移
  const a = arousalV2.fromSignals({
    valence: v, novelty: x.novelty, urgency: x.urgency,
    interruption: x.interruption, startle: x.startle,
  });
  return { valence: v, arousal: a, independent: true };
}
function decayV2(prev, now) {
  // V3.0：prev.at=0 是合法时间戳，旧式 `|| now` 会吞掉导致 dt=0 不衰减。
  const prevAt = (prev && Number.isFinite(Number(prev.at))) ? Number(prev.at) : Number(now);
  const dt = Math.max(0, (Number(now) - prevAt) / 60000);
  const fast = Math.pow(0.5, dt / VALENCE_HALF_LIFE_MIN);
  const slow = Math.pow(0.5, dt / 240);
  // V1.0 唤醒双指数(20/240)唯一真源在 arousalV2.decay，本模块不再另算一份；
  // valence 仍走本地 45min/0.6-0.4（无第二实现，签名/字段不变）。
  return { valence: (Number(prev && prev.valence) || 0) * (0.6 * fast + 0.4 * slow),
           arousal: arousalV2.decay(prev, now) };
}
module.exports = {
  HOUR_MS, VALENCE_HALF_LIFE_MIN, AROUSAL_HALF_LIFE_MIN, AROUSAL_BASE, DEAD_ZONE, INERTIA,
  LABELS, ATTRIBUTION_RULES, AROUSAL_OUTPUTS,
  classify, attribute, traitMod, appraise, decay, labelOf, step, markExpressed, hint,
  appraiseV2, decayV2,
};
