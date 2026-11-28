'use strict';

/**
 * 杏仁核 + 眶额：效价 valence（架构基调 v0.4 §8.6，已锁）
 *
 * valence 是**派生量，不独立存储**：每轮从 mood 记忆实时算出。
 * 不写快照、不写回落定时器——mood 记忆本身 48h 半衰，valence 自动回归 0。
 *
 * 公式：
 *   输入：最近 48h、最多 50 条 mood 记忆（按 weight 降序截断）
 *   每条：hits = 命中情绪词（prefer=+1 / dislike=-1，正负情绪词并入两表）
 *        m_sign = mean(sign × grade)   // 多词平均，单条记忆不被堆叠放大
 *        分子 += m_sign × weight；分母 += weight
 *   分母 == 0 → valence = 0（显式定义，禁 NaN/抛错）
 *
 * 参数定值：grade 统一 0.5（v0 只区分 sign）；source 三值同权（梦境降权留 v1）。
 */

const HOUR_MS = 3600 * 1000;
const WINDOW_H = 48;
const MAX_ROWS = 50;
const GRADE = 0.5;          // v0 统一强度，只区分正负
const MOOD_INIT_WEIGHT = 1.0; // 写入 mood 记忆时的初始权重，此后正常衰减

/**
 * 词 → {sign, label}。label 是 §8.6 的八值封闭枚举之一：
 * 开心 / 满足（+1）、委屈 / 生气 / 难过 / 烦 / 担心（−1）、平静（0）
 * 同一段文本命中多个词时取「最先命中」的 label 作为心理活动标签，
 * 但 valence 仍按全部命中词平均。
 */
const WORDS = [
  // ── 正向：喜欢 + 情绪正词 ──
  { w: '开心', sign: 1, label: '开心' },
  { w: '高兴', sign: 1, label: '开心' },
  { w: '快乐', sign: 1, label: '开心' },
  { w: '好耶', sign: 1, label: '开心' },
  { w: '棒', sign: 1, label: '开心' },
  { w: '喜欢', sign: 1, label: '开心' },
  { w: '最爱', sign: 1, label: '开心' },
  { w: '期待', sign: 1, label: '开心' },
  { w: '满足', sign: 1, label: '满足' },
  { w: '舒服', sign: 1, label: '满足' },
  { w: '安心', sign: 1, label: '满足' },
  { w: '放松', sign: 1, label: '满足' },
  { w: '顺利', sign: 1, label: '满足' },
  { w: '幸福', sign: 1, label: '满足' },
  { w: '温暖', sign: 1, label: '满足' },
  { w: '谢谢', sign: 1, label: '满足' },

  // ── 负向：讨厌 + 情绪负词 ──
  { w: '委屈', sign: -1, label: '委屈' },
  { w: '被骂', sign: -1, label: '委屈' },
  { w: '凶我', sign: -1, label: '委屈' },
  { w: '生气', sign: -1, label: '生气' },
  { w: '气死', sign: -1, label: '生气' },
  { w: '讨厌', sign: -1, label: '生气' },
  { w: '不喜欢', sign: -1, label: '生气' },
  { w: '受不了', sign: -1, label: '生气' },
  { w: '难过', sign: -1, label: '难过' },
  { w: '伤心', sign: -1, label: '难过' },
  { w: '失望', sign: -1, label: '难过' },
  { w: '孤独', sign: -1, label: '难过' },
  { w: '想哭', sign: -1, label: '难过' },
  { w: '烦', sign: -1, label: '烦' },
  { w: '压力', sign: -1, label: '烦' },
  { w: '焦虑', sign: -1, label: '烦' },
  { w: '累', sign: -1, label: '烦' },
  { w: '崩溃', sign: -1, label: '烦' },
  { w: '倒霉', sign: -1, label: '烦' },
  { w: '失眠', sign: -1, label: '烦' },
  { w: '担心', sign: -1, label: '担心' },
  { w: '害怕', sign: -1, label: '担心' },
  { w: '睡不着', sign: -1, label: '担心' },
];

/** 标签 → sign（封闭枚举，用于校验与默认值） */
const LABEL_SIGN = {
  开心: 1, 满足: 1,
  委屈: -1, 生气: -1, 难过: -1, 烦: -1, 担心: -1,
  平静: 0,
};
const LABELS = Object.keys(LABEL_SIGN);
const SOURCES = ['host', 'dream', 'journal'];

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

// V1.0 否定前缀：命中词前紧邻这些字时翻转 sign（词表自带否定的词不重复翻）
const NEG_PREFIX = new Set(['不', '没', '别', '非', '未']);
// V1.0 最长匹配优先："不喜欢"先命中并屏蔽，子串"喜欢"不再二次命中
const WORDS_BY_LEN = WORDS.slice().sort((a, b) => b.w.length - a.w.length);
const MASK_CHAR = '\u0000';

/** 命中情绪词；返回 [{word, sign, label}]，按更长词优先（命中后屏蔽其子串） */
function matchWords(text) {
  const t = String(text || '');
  if (!t) return [];
  let masked = t; // V1.0 命中即打掩码，长词的子串不再单独命中
  const out = [];
  for (const it of WORDS_BY_LEN) {
    let from = 0;
    while (from <= masked.length - it.w.length) {
      const idx = masked.indexOf(it.w, from);
      if (idx < 0) break;
      // V1.0 否定前缀（"不开心"/"不讨厌"）：翻转 sign，label 保持词表原值供审计
      // V3.0：否定词与情绪词间可能隔空白（"不 开心"），向前跳过空白再判定，
      // 但只跳空白不跳其它字，避免"我本来不喜欢"这类跨句误判。
      let p = idx - 1;
      while (p >= 0 && /\s/.test(t[p])) p--;
      const negated = !NEG_PREFIX.has(it.w[0]) && p >= 0 && NEG_PREFIX.has(t[p]);
      out.push({ word: it.w, sign: negated ? -it.sign : it.sign, label: it.label });
      masked = masked.slice(0, idx) + MASK_CHAR.repeat(it.w.length) + masked.slice(idx + it.w.length);
      from = idx + it.w.length;
    }
  }
  return out;
}

/** 是否含情绪词（写入侧用来决定要不要记一条 mood） */
function hasEmotion(text) {
  return matchWords(text).length > 0;
}

/** 文本 → label（取最先命中的），无命中返回 null */
function labelFrom(text) {
  const hits = matchWords(text);
  return hits.length ? hits[0].label : null;
}

/**
 * 纯函数核心：rows 需已带 weight（weight ≤ 0 的条目由调用方过滤）。
 * @param {Array<{text:string, weight:number, at:number, source?:string}>} rows
 */
function valenceFromRows(rows) {
  let num = 0;
  let den = 0;
  for (const r of rows || []) {
    const w = Number(r.weight) || 0;
    if (!(w > 0)) continue;
    const hits = matchWords(r.text);
    if (!hits.length) continue;
    const mean = hits.reduce((a, h) => a + h.sign * GRADE, 0) / hits.length;
    num += mean * w;
    den += w;
  }
  if (!(den > 0)) return 0; // 显式定义：无 mood 记忆 → 0，不抛错、不 NaN
  return clamp(num / den, -1, 1);
}

/** 从记忆库取最近 48h 的 mood 记忆（weight 降序、最多 50 条） */
function moodRows(memory, now, opts = {}) {
  if (!memory || !memory.state || !Array.isArray(memory.state.active)) return [];
  const since = now - (Number(opts.windowH) || WINDOW_H) * HOUR_MS;
  const max = Number(opts.max) || MAX_ROWS;
  const rows = [];
  for (const e of memory.state.active) {
    if (e.kind !== 'mood') continue;
    if (Number(e.at) < since) continue;
    let w = 0;
    try {
      const info = memory.weightOf(e, now);
      if (info.forgotten) continue;   // 已沉底的旧情绪不再驱动当前心情
      w = Number(info.weight) || 0;
    } catch { continue; }
    if (!(w > 0)) continue;
    rows.push({ text: e.text, weight: w, at: e.at, source: e.source || 'host', id: e.id });
  }
  rows.sort((a, b) => b.weight - a.weight);
  return rows.slice(0, max);
}

function valenceFrom(memory, now, opts) {
  return valenceFromRows(moodRows(memory, now, opts));
}

/**
 * 心理活动 mental（§8.5）：结构化对象 {valence, label, source}，禁自由文本。
 * label 由主导 mood 记忆的用词决定；没有记忆时是「平静」，source 归 host。
 */
function mentalFrom(memory, now, opts) {
  const rows = moodRows(memory, now, opts);
  const valence = valenceFromRows(rows);
  const top = rows.find((r) => matchWords(r.text).length) || null;
  let label = top ? labelFrom(top.text) : null;
  if (!label || !LABELS.includes(label)) {
    // 无词命中时按 valence 归档（仍在封闭枚举内）
    label = valence > 0.05 ? '满足' : valence < -0.05 ? '烦' : '平静';
  }
  const source = top && SOURCES.includes(top.source) ? top.source : 'host';
  return {
    valence: Number(valence.toFixed(3)),
    label,
    source,
    sign: LABEL_SIGN[label] ?? 0,
  };
}

module.exports = {
  HOUR_MS, WINDOW_H, MAX_ROWS, GRADE, MOOD_INIT_WEIGHT,
  WORDS, LABELS, LABEL_SIGN, SOURCES,
  matchWords, hasEmotion, labelFrom, valenceFromRows, moodRows, valenceFrom, mentalFrom,
};
