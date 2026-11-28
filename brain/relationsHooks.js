'use strict';
/**
 * v0.8.2 · M 关系账本的生产写入点
 * ------------------------------------------------------------
 * 8.1 实证：main.js 里 relations81 只有 settle()（日结只读），
 * open / interaction / close 全项目 0 处生产调用 → M 恒为空壳，
 * 「关于谁 / 我们之间」那一列没有方差，readV2 第三维退化成常数。
 *
 * 本模块把三个事件接到既有链路，全部纯代码、零模型、append-only：
 *   宿主发话         → interaction（接住了） + close(等待回应)
 *   她主动找你开口   → open(等待回应)，aboutKey 天然去重，不重复挂账
 *   日结             → 只读统计 + 超时闭合，不自动销账以外的东西
 *
 * 边界（宿主已拍板）：只记「我们之间」，不记「她关窗后自己在想什么」；
 * 本模块不导出任何 recall / contextFor / prompt 素材接口。
 * 冻结三项（自言自语 / chat 状态对齐 / 持续意图位）不借这次推开。
 */
const rel = require('./relations');

const WAIT_KEY = '等待回应';          // 仅缺省兜底，不再写死在挂账/销账逻辑里
const STALE_MS = 12 * 3600 * 1000;   // 超过 12h 未接住 → 日结闭合，避免永久挂账
const keyOf = (o) => String((o && o.brainId) || 'unknown');

/** 挂账键：hint.aboutKey 优先 → brainId 派生 → 缺省常量 */
function waitKeyOf(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const h = (x.hint && typeof x.hint === 'object') ? x.hint : {};
  const k = String(h.aboutKey || x.aboutKey || '').trim();
  if (k) return k.slice(0, 60);
  const bid = keyOf(x);
  if (bid && bid !== 'unknown') return '等待回应@' + bid;
  return WAIT_KEY;
}

/** 宿主消息 → 话题键（简单关键词，零模型；无命中则留空） */
const TOPICS = Object.freeze([
  { key: '话题:吃', words: ['吃', '饭', '饿', '美食', '外卖', '零食'] },
  { key: '话题:睡', words: ['睡', '晚安', '熬夜', '起床'] },
  { key: '话题:玩', words: ['玩', '游戏', '动画', '看剧', '刷视频'] },
  { key: '话题:心情', words: ['心情', '开心', '难过', '生气', '烦', '累'] },
  { key: '话题:学习', words: ['学习', '看书', '作业', '考试', '工作'] },
]);
function aboutKeyFromMessage(text) {
  const s = String(text || '');
  for (const t of TOPICS) if (t.words.some((w) => s.includes(w))) return t.key;
  return '';
}

/** 宿主发话：记一次「接住了」，并把未回应的搭话销账。 */
function onHostMessage(o, dir) {
  const x = (o && typeof o === 'object') ? o : {};
  const now = Number(x.now) || Date.now();
  const brainId = keyOf(x);
  const waitKey = waitKeyOf(x);
  const aboutKey = String(x.aboutKey || '').trim()
    || aboutKeyFromMessage(x.text || x.message || x.content || '');
  const out = { interaction: null, closure: null, ok: true, aboutKey, waitKey };
  try {
    const iOpts = { who: 'host', valence: x.valence || 0, brainId, at: now };
    if (aboutKey) iOpts.aboutKey = aboutKey;
    out.interaction = rel.interaction(iOpts, dir);
    // 同一调用内 interaction 与 closure 用不同 at（+1ms），顺序可重放
    const closeAt = now + 1;
    const v = rel.view({ now: closeAt, brainId, dir });
    if (v && v.pending && v.pending.some((p) => p.aboutKey === waitKey)) {
      out.closure = rel.close({ aboutKey: waitKey, brainId, at: closeAt }, dir);
    }
  } catch (e) { out.ok = false; out.error = String((e && e.message) || e); }
  return out;
}

/** 她主动开口（speak≥1 且非宿主应答绕行）：挂一笔等待回应。 */
function onPetInitiative(o, dir) {
  const x = (o && typeof o === 'object') ? o : {};
  const now = Number(x.now) || Date.now();
  const brainId = keyOf(x);
  try {
    return {
      ok: true,
      opened: rel.open({
        aboutKey: waitKeyOf(x), who: 'host',
        valence: x.valence || 0, label: String(x.label || ''),
        brainId, at: now,
      }, dir),
    };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** 日结：只读统计；超过 STALE_MS 的等待自动闭合（不写 tick，避免账本膨胀）。 */
function onDayRoll(o, dir) {
  const x = (o && typeof o === 'object') ? o : {};
  const now = Number(x.now) || Date.now();
  const brainId = keyOf(x);
  const snap = rel.view({ now, brainId, dir });
  const out = { ok: true, closed: 0, view: snap };
  if (!snap || !snap.ok) return out;
  try {
    for (const p of (snap.pending || [])) {
      // 挂账键已是动态的：按每条 pending 自己的 aboutKey 闭合，不再认死常量
      if (Number(p.sinceMs) > STALE_MS) {
        rel.close({ aboutKey: p.aboutKey, brainId, at: now }, dir);
        out.closed++;
      }
    }
  } catch (e) { out.ok = false; out.error = String((e && e.message) || e); }
  out.view = rel.view({ now, brainId, dir });
  return out;
}

module.exports = { WAIT_KEY, STALE_MS, waitKeyOf, aboutKeyFromMessage, onHostMessage, onPetInitiative, onDayRoll };
