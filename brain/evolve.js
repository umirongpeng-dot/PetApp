'use strict';

/**
 * 人格演化系统（架构基调 v0.4 §2，已锁）
 *
 *   闸门否决意图 → noteBlockedIntent(传感器) → 计数达阈值 → shouldRevise
 *     → ACC 冲突判定（存量清洗 + 候选过滤）→ DMN revise 替换 → 留痕 + 面板告知
 *
 * 两种冲突不可混为一谈：
 * - 存量清洗：宿主新增黑名单时**同步**扫描 94 项特质，冲突的标「待替换」，**只标记不替换**
 * - 候选过滤：日结挑新特质时排除已占用 + 同样违背该黑名单的候选（防循环）
 *
 * 兜底（防半完成态）：
 * - 日结未跑 → 标记保留，冲突特质被临时屏蔽不被重选，下次日结补跑
 * - 候选池耗尽 → 保留原特质，标「待人工处理」，停止自动重试；二级库不低于 16 项
 *
 * 替换本身是纯代码确定性挑选，不占模型调用；DMN 日结本就允许 1 次调用，演化不额外增加。
 */

const { labelOf } = require('./persona');
const derived = require('./derived');

/**
 * 技能级黑名单 → 受影响的特质。
 * 只映射「这个技能背后体现的性格」；表是数据不是逻辑，加技能只加一行。
 */
const SKILL_TRAIT_CONFLICT = {
  // 碎碎念/社交：话多、外放、情绪化、爱热闹的类型最容易撞上
  chat: ['talkative', 'humorous', 'witty', 'playful', 'passionate', 'flamboyant',
    'blunt', 'assertive', 'competitive', 'restless', 'emotional', 'sweet', 'generous', 'warm'],
  // 听歌：偏感性、爱沉浸
  music: ['romantic', 'imaginative', 'playful', 'gentle', 'emotional', 'whimsical'],
  // 玩耍：好动、好奇、争胜
  play: ['playful', 'restless', 'curious', 'imaginative', 'competitive', 'adventurous', 'whimsical'],
  // 散步：闲不住、爱探索
  walk: ['adventurous', 'restless', 'curious', 'carefree'],
  // 吃东西：享乐、恋安逸
  eat: ['hedonistic', 'cozy', 'sweet', 'lazy'],
  // 睡觉：懒散、慢节奏
  sleep: ['lazy', 'cozy', 'unhurried', 'calm'],
  // 学习：勤奋、严谨、守时、好学
  work: ['diligent', 'studious', 'rigorous', 'ambitious', 'punctual', 'orderly', 'earnest', 'attentive'],
  idle: [],
};

/** 内容级黑名单：按关键词找性格冲突（宿主写"别骂人""别熬夜"这类） */
const TEXT_TRAIT_CONFLICT = [
  { words: ['骂', '脏话', '嘲讽', '阴阳'], traits: ['sarcastic', 'blunt', 'cynical', 'vindictive', 'ruthless'] },
  { words: ['熬夜', '晚睡', '别玩太久'], traits: ['restless', 'whimsical', 'hedonistic', 'carefree', 'impatient'] },
  { words: ['撒娇', '黏人', '话多'], traits: ['sweet', 'talkative', 'emotional', 'possessive'] },
  { words: ['脾气', '生气', '凶'], traits: ['emotional', 'assertive', 'competitive', 'impatient', 'proud'] },
  { words: ['乱花钱', '省钱', '别买'], traits: ['generous', 'hedonistic', 'flamboyant'] },
];

function uniq(arr) { return Array.from(new Set(arr.filter(Boolean))); }

/** 一条黑名单（技能级 / 内容级 / 显式挂特质）→ 冲突特质 id 列表 */
function conflictsOf(entry) {
  if (!entry || typeof entry !== 'object') return [];
  if (entry.kind === 'duty') return []; // 硬义务不是禁止，不触发清洗
  const out = [];
  const sid = String(entry.skillId || entry.id || '');
  if (sid && SKILL_TRAIT_CONFLICT[sid]) out.push(...SKILL_TRAIT_CONFLICT[sid]);
  const txt = String(entry.text || entry.match || '');
  if (txt) {
    for (const r of TEXT_TRAIT_CONFLICT) {
      if (r.words.some((w) => txt.includes(w))) out.push(...r.traits);
    }
    // 主线 B ③：派生词不能只挂在语义轨上。宿主打「别爱唠嗑」时，
    // 回填等价 trait id **和派生词自身 id**：前者用于候选过滤，后者用于
    // 命中「派生词正好在槽位里」的情况（v0.5.1 复查补齐，否则边界会漏）。
    out.push(...derived.conflictsByText(txt));
    out.push(...derived.idsByText(txt));
  }
  // 宿主也可以直接按派生词 id 挂黑名单
  out.push(...derived.conflictsOf(sid));
  if (Array.isArray(entry.traits)) out.push(...entry.traits);
  return uniq(out);
}

/** 全部黑名单的冲突特质并集——用于候选过滤 */
function blockedTraits(blacklist) {
  const out = [];
  for (const b of blacklist || []) out.push(...conflictsOf(b));
  return uniq(out);
}

/**
 * 存量清洗：新增黑名单后同步扫描，只标记不替换。
 * @returns {{marked: string[], already: string[], notInSlots: string[]}}
 */
function scanAndMark(profile, blacklist, now = Date.now()) {
  if (!profile || !Array.isArray(profile.traits)) {
    return { marked: [], already: [], notInSlots: [] };
  }
  if (!profile.pendingReplace || typeof profile.pendingReplace !== 'object') profile.pendingReplace = {};
  const conflicts = blockedTraits(blacklist);
  const inSlots = new Set(profile.traits.map((t) => t.id));
  const marked = [];
  const already = [];
  const notInSlots = [];

  for (const id of conflicts) {
    if (!inSlots.has(id)) { notInSlots.push(id); continue; }
    const cur = profile.pendingReplace[id];
    if (cur) { already.push(id); continue; }
    profile.pendingReplace[id] = {
      at: now,
      reason: '宿主黑名单冲突',
      status: 'pending',
      blockedBy: (blacklist || []).filter((b) => conflictsOf(b).includes(id)).map((b) => b.skillId || b.text || ''),
    };
    marked.push(id);
  }

  if (marked.length) {
    if (!Array.isArray(profile.ledger)) profile.ledger = [];
    profile.ledger.push({
      ts: now, type: 'mark',
      detail: '黑名单触发存量清洗：标记待替换 ' + marked.map(labelOf).join('、') + '（只标记，日结再换）',
    });
  }
  return { marked, already, notInSlots };
}

/**
 * 日结执行端：把待替换特质换成合规候选。
 * 候选为空 → 保留原特质 + 标「待人工处理」，不再重试。
 */
function revisePending(profile, { persona, blacklist = [], now = Date.now() } = {}) {
  const out = { revised: [], manual: [], remaining: [] };
  if (!profile || !profile.pendingReplace) return out;
  const forbidden = blockedTraits(blacklist);
  const pendingIds = Object.keys(profile.pendingReplace).filter((id) => profile.pendingReplace[id].status === 'pending');

  for (const id of pendingIds) {
    const rec = profile.pendingReplace[id];
    const r = persona.replaceTrait(id, {
      forbidden: forbidden.concat(pendingIds.filter((x) => x !== id)),
      reason: rec.reason || '黑名单冲突',
      type: 'revise',
    });
    if (r && r.ok) {
      delete profile.pendingReplace[id];
      out.revised.push({ from: id, to: r.added });
    } else if (r && r.exhausted) {
      // 保留原特质、升级告警、停止自动重试（防无限循环）
      rec.status = 'manual';
      rec.note = '二级库无合规候选，待人工处理';
      if (!Array.isArray(profile.ledger)) profile.ledger = [];
      profile.ledger.push({
        ts: now, type: 'manual',
        detail: '「' + labelOf(id) + '」与黑名单冲突，但二级库已无可替换的合规特质：保留原特质，停止自动重试',
      });
      out.manual.push(id);
    } else {
      out.remaining.push(id);
    }
  }
  return out;
}

/** 被标记但日结还没跑：这些特质临时屏蔽，不得被重新选入 */
function blockedByPending(profile) {
  if (!profile || !profile.pendingReplace) return [];
  // manual 是永久占位（待人工处理），不能再屏蔽候选，否则该特质永远进不来
  return Object.keys(profile.pendingReplace)
    .filter((id) => profile.pendingReplace[id] && profile.pendingReplace[id].status !== 'manual');
}

/**
 * 主线 C：②→① 自律销账（传感器早就接上，这里补执行端）。
 *
 * onBlocked → noteBlockedIntent → counters.blocked++ 一直在涨，但生产侧
 * 原本没有任何调用点消费它（shouldRevise / revise 只被调试接口读）。
 * 本函数只负责「提案」：把达阈值的特质投进已有的 pendingReplace 队列，
 * 后面的 revisePending → replaceTrait → ledger → 耗尽标 manual 一行不改。
 *
 * 与宿主黑名单的撞车防护：已在 pendingReplace 的特质直接跳过（宿主提案优先）。
 * 纯代码、零模型、幂等（投完即把计数清零，不会每天重复提案）。
 *
 * @param {object} profile persona.profile
 * @param {object} o { threshold=3, now, hints=[] }
 * @returns {{queued:string[], skipped:object[], hints:number}}
 */
function queueSelfProposals(profile, { threshold = 3, now = Date.now(), hints = [] } = {}) {
  const out = { queued: [], skipped: [], hints: 0 };
  if (!profile) return out;
  if (!profile.pendingReplace || typeof profile.pendingReplace !== 'object') profile.pendingReplace = {};
  const slots = new Set((Array.isArray(profile.traits) ? profile.traits : []).map((t) => t.id));
  const counters = profile.counters || {};
  const th = Number(threshold);
  const lim = Number.isFinite(th) ? Math.max(1, th) : 3;

  for (const id of Object.keys(counters)) {
    const c = counters[id] || {};
    const blocked = Number(c.blocked) || 0;
    if (blocked < lim) { out.skipped.push({ id, blocked, why: '未达阈值 ' + lim }); continue; }
    if (profile.pendingReplace[id]) { out.skipped.push({ id, why: '已在待替换队列（宿主提案优先）' }); continue; }
    if (!slots.has(id)) { out.skipped.push({ id, why: '不在特质槽位中' }); continue; }

    profile.pendingReplace[id] = {
      at: now,
      reason: 'agent 自律提案：被拦意图累计达阈值',
      status: 'pending',
      source: 'agent',
      blockedBy: [],
      evidenceIds: [],
    };
    out.queued.push(id);
    c.blocked = 0; // 幂等：投过就不再重复提案
  }

  // 离线提案工位的补充证据只留痕，不直接改特质
  if (!Array.isArray(profile.ledger)) profile.ledger = [];
  for (const h of Array.isArray(hints) ? hints : []) {
    profile.ledger.push({
      ts: now, type: 'self-hint',
      detail: '自律提案补充证据：「' + String(h.want || h.fromKind || '未命名') + '」' +
        (Array.isArray(h.evidenceIds) ? '（证据 ' + h.evidenceIds.length + ' 条）' : ''),
    });
    out.hints += 1;
  }
  if (out.queued.length) {
    profile.ledger.push({
      ts: now, type: 'self-mark',
      detail: '自律销账：被拦意图达标，标记待替换 ' + out.queued.map(labelOf).join('、') +
        '（只标记，日结再换；执行端与宿主黑名单共用）',
    });
  }
  return out;
}

module.exports = {
  SKILL_TRAIT_CONFLICT, TEXT_TRAIT_CONFLICT,
  conflictsOf, blockedTraits, scanAndMark, revisePending, blockedByPending,
  queueSelfProposals,
};
