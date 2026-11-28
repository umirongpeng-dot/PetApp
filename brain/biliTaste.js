/* biliTaste.js — 把「性格 + 当前情绪」接进 B 站选片偏向（纯逻辑，可离线验证）
 *
 * 设计：
 *  1. 从 persona.traits（如 adventurous/curious/optimistic/stubborn）派生「选片口味」：
 *     每类特质放大/压低评分卡五项的权重，并注入偏好词命中倾向。
 *  2. 从当前情绪（valence/arousal/label）派生「此刻偏好」：
 *     - 高唤醒 → 偏好强刺激（弹幕热区/高赞热评权重↑）
 *     - 低唤醒/烦 → 偏好安静信息密度（字幕密度权重↑，情绪价值权重↓）
 *     - 心情好(valence>0) → 新颖度权重↑（愿意尝鲜）
 *     - 心情差(valence<0) → 熟悉度/偏好交集权重↑（抱团熟悉内容）
 *  3. 全部确定性、纯函数，输入 persona/mental 可注入，不读文件、不联网。
 *
 * 契约：bias(persona, mental) → { weights, likes, dislikes, note }
 *       adjust(scored, bias) → 新的 scored（total 重算，parts 保留原始 + 标注 adjusted）
 */
'use strict';

const CARD = Object.freeze({ information: 4, preference: 4, novelty: 4, emotion: 4, expression: 4 });
const MAX = 20;

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

/* 特质 → 权重增量（加法，作用于五项）；同时派生偏好词 */
const TRAIT_RULES = Object.freeze({
  adventurous:  { w: { novelty: 1, emotion: 0.5 }, likes: ['旅行', '挑战', '户外', '极限', '探险', 'vlog'] },
  curious:      { w: { information: 1, novelty: 0.5 }, likes: ['科普', '纪录', '讲解', '知识', '揭秘'] },
  optimistic:   { w: { emotion: 1 }, likes: ['搞笑', '治愈', '温暖', '欢乐', '萌'] },
  stubborn:     { w: { preference: 1 }, dislikes: ['跟风', '炒作'] },
  lively:       { w: { emotion: 1, expression: 0.5 }, likes: ['音乐', '舞蹈', 'live', '现场'] },
  playful:      { w: { emotion: 0.5, novelty: 0.5 }, likes: ['搞笑', '游戏', '整活'] },
  creative:     { w: { expression: 1, novelty: 0.5 }, likes: ['创意', '设计', '手作', '绘画', 'AI'] },
  talkative:    { w: { information: 0.5, expression: 0.5 }, likes: ['访谈', '对话', '脱口秀'] },
  tasteful:     { w: { expression: 1 }, likes: ['美学', '摄影', '剪辑', '电影'] },
  lazy:         { w: { information: 0.5, emotion: 0.5 }, dislikes: ['冗长', '说教'] },
  ambitious:    { w: { information: 0.5, preference: 0.5 }, likes: ['学习', '成长', '效率', '职场'] },
  independent:  { w: { novelty: 0.5 }, dislikes: ['八卦', '撕逼'] },
  competitive:  { w: { emotion: 0.5 }, likes: ['竞技', '比赛', '电竞', '排位'] },
  passionate:   { w: { emotion: 0.5, expression: 0.5 } },
  blunt:        { w: { expression: 0.5 }, dislikes: ['营销', '广告'] },
  proud:        { w: { preference: 0.5 } },
  flamboyant:   { w: { expression: 0.5, emotion: 0.5 }, likes: ['舞台', '穿搭', '炫'] },
  tough:        { w: { emotion: 0.5 }, likes: ['硬核', '测评', '拆解'] },
  open:         { w: { novelty: 0.5 }, likes: ['异国', '文化', '尝试'] },
  flexible:     { w: { novelty: 0.5 } },
});

/* 特质 id 归一化：可能带前缀/大小写 */
function traitId(t) {
  return String(t && (t.id || t) || '').trim().toLowerCase().replace(/^trait:/, '');
}

/** 性格 + 情绪 → 选片偏向（纯函数）
 *  persona: { traits: [{id}] }  mental: { valence, arousal, label }
 */
function bias(persona, mental) {
  const weights = { information: 0, preference: 0, novelty: 0, emotion: 0, expression: 0 };
  const likes = [], dislikes = [], applied = [];
  const traits = (persona && Array.isArray(persona.traits)) ? persona.traits : [];
  for (const t of traits) {
    const id = traitId(t); const rule = TRAIT_RULES[id];
    if (!rule) continue;
    applied.push(id);
    for (const k of Object.keys(rule.w || {})) weights[k] = num(weights[k]) + num(rule.w[k]);
    for (const x of (rule.likes || [])) if (!likes.includes(x)) likes.push(x);
    for (const x of (rule.dislikes || [])) if (!dislikes.includes(x)) dislikes.push(x);
  }

  const m = mental || {};
  const valence = clamp(num(m.valence, 0), -1, 1);
  const arousal = clamp(num(m.arousal, 0.3), 0, 1);
  const label = String(m.label || '平静');
  let moodNote = [];

  // 高唤醒 → 强刺激；低唤醒 → 信息密度
  if (arousal >= 0.55) { weights.emotion += 1; moodNote.push('高唤醒偏好强刺激'); }
  else if (arousal <= 0.25) { weights.information += 1; weights.emotion -= 1; moodNote.push('低唤醒偏好信息密度'); }

  // 心情好 → 尝鲜；心情差 → 抱团熟悉
  if (valence > 0.05) { weights.novelty += 1; moodNote.push('心情好偏好尝鲜'); }
  else if (valence < -0.05) { weights.preference += 1; weights.novelty -= 0.5; moodNote.push('心情低偏好熟悉'); }

  // 明确负性标签：进一步压情绪价值、抬信息
  if (['烦', '烦躁', '低落', '难过', '累'].includes(label)) {
    weights.emotion -= 1; weights.information += 0.5; moodNote.push('负性情绪「' + label + '」偏好安静');
  }

  return {
    traits: applied,
    mood: { valence, arousal, label },
    weights,
    likes, dislikes,
    note: '性格:' + (applied.join('/') || '无') + '；情绪:' + (moodNote.join('/') || '中性'),
  };
}

/** 把偏向作用到已评分对象：按权重放大/压低五项，输出新 total（不改变原始 parts 语义）
 *  scored: { total, parts:{information,preference,novelty,emotion,expression}, max, ... }
 */
function adjust(scored, b) {
  if (!scored || !scored.parts || !b) return scored;
  const raw = scored.parts;
  const w = b.weights || {};
  const parts = {}, adjusted = {};
  let total = 0;
  for (const k of Object.keys(CARD)) {
    const base = clamp(num(raw[k], 0), 0, CARD[k]);
    const delta = num(w[k], 0);
    // 权重只影响 0..4 内的偏移，不越界；保留小数 1 位后取整到 0.5 步
    const v = clamp(Math.round((base + delta) * 2) / 2, 0, CARD[k]);
    parts[k] = v; adjusted[k] = delta; total += v;
  }
  total = clamp(Math.round(total), 0, MAX);
  return Object.assign({}, scored, {
    total, max: MAX,
    parts,
    taste: { traits: b.traits, mood: b.mood, weights: adjusted, note: b.note },
    rawTotal: scored.total, rawParts: Object.assign({}, raw),
  });
}

module.exports = { CARD, MAX, TRAIT_RULES, traitId, bias, adjust };
