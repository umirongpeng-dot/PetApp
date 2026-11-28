'use strict';
/* biliWhale.js — B 站鲸鱼能力移植到桌宠的「看懂→记忆→日记」离线闭环。
 *
 * 设计边界（严格遵守用户拍板的合规档）：
 *  - 纯逻辑、零网络、零账号：本模块不取数、不评论、不私信、不发动态、不碰 cookie。
 *  - 输入是「已经由真人在宿主机取回的六路素材」结构化对象（见 normalize()）。
 *  - 原版评分卡是 5 项×0-4=20（debrief-default.mjs:111-121）：
 *      信息密度 / 偏好交集(dislike 扣分) / 新颖度(对照日记) / 情绪价值 / 表达质量；
 *    脚本只备素材、分数本由 DSH 模型填。离线版改为确定性启发式填这同一张表，
 *    字段名与原版对齐（information/preference/novelty/emotion/expression），可逐条复算。
 *  - 只产出「给桌宠记忆库/日记工作器的事件与材料」，落库由调用方决定。
 *
 * 闸门：素材不足（无字幕且无热评且无画面）→ insufficient，不参与分享判定。
 * 缰绳：评分≥13、同一 BV 7 天内不重复、每日分享≤3（quota.mjs:111,136-153）。
 */

const CARD = Object.freeze({ information: 4, preference: 4, novelty: 4, emotion: 4, expression: 4 });
const THRESHOLD = 13;          // debrief-default / share.minScore 默认 13
const DEDUP_DAYS = 7;          // 同一视频 7 天一次
const DAILY_CAP = 3;           // 分享每日额度
const DAY_MS = 86400000;

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(n))); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function text(v) { return String(v == null ? '' : v).trim(); }

/** 归一化外部素材；缺字段按空处理，不报错、不臆造。六路字段保留，供后续接真素材复用。 */
function normalize(raw = {}) {
  const arr = (x) => Array.isArray(x) ? x : [];
  const subs = arr(raw.subtitles).length ? arr(raw.subtitles) : arr(raw.subtitleLines);
  const comments = arr(raw.hotComments).length ? arr(raw.hotComments) : arr(raw.comments);
  const danmaku = arr(raw.danmakuHot).length ? arr(raw.danmakuHot) : arr(raw.danmaku);
  const frames = arr(raw.frames).length ? arr(raw.frames) : arr(raw.framesDescription);
  const lineText = (x) => text(typeof x === 'string' ? x : (x && (x.text || x.content || x.line)));
  return {
    bvid: text(raw.bvid),
    title: text(raw.title),
    cover: text(raw.cover),
    desc: text(raw.desc || raw.description),
    subtitles: subs.map(lineText).filter(Boolean),
    hotComments: comments.map((c) => (typeof c === 'string' ? { text: c, like: 0 } : {
      text: text(c && (c.text || c.content)), like: num(c && (c.like != null ? c.like : c.likes)),
    })).filter((c) => c.text),
    danmaku: danmaku.map((d) => (typeof d === 'string' ? { text: d, t: 0 } : {
      text: text(d && (d.text || d.content)), t: num(d && d.t),
    })).filter((d) => d.text),
    frames: frames.map((f) => (typeof f === 'string' ? f : text(f && (f.desc || f.description || f.text)))).filter(Boolean),
    likes: arr(raw.tastes || raw.likes).map(text).filter(Boolean),
    dislikes: arr(raw.dislikes).map(text).filter(Boolean),
    seen: arr(raw.seen).map(text).filter(Boolean), // 已看过/日记里的标题或 BV，用于新颖度
  };
}

/** ① 信息密度 0-4：字幕行数 + 简介长度（原版"信息密度"）。 */
function scoreInformation(m) {
  const s = m.subtitles.length >= 30 ? 3 : m.subtitles.length >= 10 ? 2 : m.subtitles.length >= 1 ? 1 : 0;
  const d = m.desc.length >= 40 ? 1 : 0;
  return clamp(s + d, 0, 4);
}
/** ② 偏好交集 0-4：命中喜欢词，命中不喜欢词扣分（原版 dislike 扣分）。 */
function scorePreference(m) {
  const corpus = [m.title, m.desc, ...m.subtitles, ...m.hotComments.map((c) => c.text)].join('\n');
  let hit = 0;
  for (const t of m.likes) if (t && corpus.includes(t)) hit++;
  for (const t of m.dislikes) if (t && corpus.includes(t)) hit -= 1; // 单条不喜欢词只扣 1，避免吃掉半张卡
  return clamp(hit, 0, 4);
}
/** ③ 新颖度 0-4：未在 seen 里出现过给满分，标题被见过按相似扣（原版"对照日记"）。 */
function scoreNovelty(m) {
  // 没有真实素材（字幕/热评/画面全空）就无从谈"新颖"，不白送 4 分
  if (!m.subtitles.length && !m.hotComments.length && !m.frames.length) return 0;
  if (m.bvid && m.seen.includes(m.bvid)) return 0;
  if (m.title && m.seen.includes(m.title)) return 1;
  const overlap = m.seen.filter((s) => s && m.title && (s.includes(m.title) || m.title.includes(s))).length;
  return clamp(4 - overlap, 0, 4);
}
/** ④ 情绪价值 0-4：热评高赞 + 弹幕热区密度（原版"情绪价值"）。 */
function scoreEmotion(m) {
  const hi = m.hotComments.filter((c) => c.like >= 300).length;
  const e = hi >= 3 ? 2 : hi >= 1 ? 1 : 0;
  const uniq = new Set(m.danmaku.map((d) => d.text)).size;
  const h = uniq >= 8 ? 2 : uniq >= 3 ? 1 : 0;
  return clamp(e + h, 0, 4);
}
/** ⑤ 表达质量 0-4：抽帧画面数 + 字幕完整度（原版"表达质量"）。 */
function scoreExpression(m) {
  const f = m.frames.length >= 6 ? 3 : m.frames.length >= 3 ? 2 : m.frames.length >= 1 ? 1 : 0;
  const s = m.subtitles.length >= 20 ? 1 : 0;
  return clamp(f + s, 0, 4);
}

/** 评分卡：返回总分、五项得分、素材是否充分。确定性、可逐条复算。 */
function score(raw) {
  const m = normalize(raw);
  const parts = {
    information: scoreInformation(m),
    preference: scorePreference(m),
    novelty: scoreNovelty(m),
    emotion: scoreEmotion(m),
    expression: scoreExpression(m),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const insufficient = !m.subtitles.length && !m.hotComments.length && !m.frames.length;
  return { bvid: m.bvid, parts, total, max: 20, threshold: THRESHOLD, insufficient, normalized: m };
}

/** 分享判定：闸门 + 缰绳。state 形如 { shared:[{bvid,at}], dayCount:{'YYYY-MM-DD':n}, now } */
function shouldShare(scored, state = {}) {
  const now = num(state.now) || Date.now();
  const day = require('./gateTime').localDay(now);
  const shared = Array.isArray(state.shared) ? state.shared : [];
  const dayCount = (state.dayCount && num(state.dayCount[day])) || 0;
  if (scored.insufficient) return { ok: false, reason: 'insufficient', detail: '素材不足，不判分享' };
  if (!scored.bvid) return { ok: false, reason: 'no-bvid', detail: '缺 BV 号，无法去重' };
  if (scored.total < THRESHOLD) return { ok: false, reason: 'below-threshold', detail: '评分 ' + scored.total + '<' + THRESHOLD };
  const last = shared.filter((s) => s && s.bvid === scored.bvid).map((s) => num(s.at)).sort((a, b) => b - a)[0];
  if (last != null && now - last < DEDUP_DAYS * DAY_MS) return { ok: false, reason: 'dedup-7d', detail: '同 BV 7 天内已分享' };
  if (dayCount >= DAILY_CAP) return { ok: false, reason: 'daily-cap', detail: '当日已分享 ' + dayCount + '≥' + DAILY_CAP };
  return { ok: true, reason: 'qualified', detail: '评分 ' + scored.total + '≥' + THRESHOLD + '，闸门通过', day };
}

/** 转成桌宠记忆库 Memory.addEvent 可吃的事件（改稿：episode / halfLife168 / 三档） */
const PRIVACY = Object.freeze({ mode: 'tombstone' }); // off|tombstone|full（默认）
const PRIVACY_MODES = Object.freeze(['off', 'tombstone', 'full']);
/* B-3：宿主可通过 opts.privacy 切档；不传则用默认 tombstone。
   full 档仍是 backlog（memory.js 未消费 noPrompt/visibility）。 */
function setPrivacy(mode) {
  if (!PRIVACY_MODES.includes(mode)) return { ok:false, reason:'bad-mode' };
  // 不改冻结常量本身：由调用方显式传档，避免全局状态漂移
  return { ok:true, mode };
}
function tombstoneText(bvid) { return 'bili-watch:' + bvid; }
function toMemoryEvent(scored, opts = {}) {
  const mode = PRIVACY_MODES.includes(opts.privacy) ? opts.privacy : PRIVACY.mode;
  if (mode === 'off' || scored.insufficient) return null;
  const m = scored.normalized, bvid = m.bvid || '';
  const base = { kind: 'episode', source: 'agent', at: num(opts.at) || Date.now(),
    initWeight: scored.total >= THRESHOLD ? 0.7 : 0.4,
    halfLife: 168,
    tags: ['bili', bvid].filter(Boolean) };
  if (mode === 'tombstone')
    return Object.assign(base, { text: tombstoneText(bvid), entities: [], topics: [],
      meta: { origin: 'biliWhale', bvid, score: scored.total } });
  /* full 档：按 v1_src 原文逐字恢复（我方 v6 补全曾丢 capTags 与 lines 四项） */
  const lines = [
    m.title && ('看了《' + m.title + '》'),
    m.subtitles.length && ('字幕 ' + m.subtitles.length + ' 行'),
    m.hotComments.length && ('热评 ' + m.hotComments.length + ' 条'),
    m.frames.length && ('看了 ' + m.frames.length + ' 帧画面'),
  ].filter(Boolean).join('；');
  const textLine = (lines || ('刷到 ' + (bvid || '一条视频'))).replace(/[；;]$/, '') + '。';
  const capTags = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 8)
    .map((x) => String(x == null ? '' : x).slice(0, 40)).filter(Boolean);
  return Object.assign(base, { text: textLine, entities: capTags(m.likes),
    topics: capTags(['B站', m.title]), visibility: 'private', noPrompt: true,
    meta: { origin: 'biliWhale', bvid, score: scored.total, parts: scored.parts } });
}

function toDiaryMaterial(scored, opts = {}) {
  const m = scored.normalized;
  return {
    kind: 'bili-watch',
    bvid: m.bvid,
    title: m.title,
    at: num(opts.at) || Date.now(),
    summary: m.subtitles.slice(0, 3),
    hot: m.hotComments.slice(0, 3).map((c) => c.text),
    frames: m.frames.slice(0, 3),
    score: scored.total,
    parts: scored.parts,
    sourceIds: [m.bvid].filter(Boolean),
    visibility: 'private', // 默认私人；公开投影由上层按来源审核决定
  };
}

module.exports = {
  CARD, THRESHOLD, DEDUP_DAYS, DAILY_CAP, PRIVACY_MODES,
  normalize, score, shouldShare, toMemoryEvent, toDiaryMaterial, setPrivacy,
};
