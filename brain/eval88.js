'use strict';
/**
 * v0.8.8 收口 A 档：评测框架骨架（纯函数、只读、不写盘、不调模型）
 *
 * 定位：给 8.8 之后的 θ 标定提供「能不能标」的判据，而不是标定本身。
 * 8.7 盘点实证：animHistory 5824 行但 label 只有「平静」一桶、host=0，
 * 因此按 label 分层的 θ 与干预率必须明确返回 null / 待补，不能拿单桶外推。
 *
 * 纪律：
 *   - 只消费真实 jsonl，排除 source:'ensure88' 的补偿行
 *   - 缺数据 → { status:'insufficient', value:null, reason }，绝不造数、绝不填默认
 *   - 不缩半衰期、不改 04:00、不倍速、不回填
 */
const MIN_ROWS = 30;
const MIN_LABELS = 3;
const MIN_HOST = 1;
const MIN_AUTO = 10;    // 自动开口样本（可与点击合计，见 judge）
const MIN_CLICKS = 10;  // 宿主点击样本

function loadRows(lines) {
  const src = Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/);
  return src.filter(Boolean).map((x) => {
    if (typeof x === 'object') return x;
    try { return JSON.parse(x); } catch (_) { return null; }
  }).filter((r) => r && r.source !== 'ensure88' && !/ensure/i.test(String(r.layer || '')));
}

function coverage(rows) {
  const labels = [...new Set(rows.map((r) => r.label).filter((x) => x != null && x !== ''))];
  // 点击回应本身就是宿主干预，不能因没打 source:'host' 就永远缺分子
  const host = rows.filter((r) => r.source === 'host' || r.intervention || r.op === 'intervention'
    || String(r.name || '').startsWith('点击回应')).length;
  const auto = rows.filter((r) => r.op === 'play' && !String(r.name || '').startsWith('点击回应')).length;
  const clicks = rows.filter((r) => String(r.name || '').startsWith('点击回应')).length;
  return { rows: rows.length, labels, labelKinds: labels.length, host, auto, clicks };
}

/**
 * 单个 θ 的可标定性判定。
 * @returns {{status:'ready'|'insufficient', value:null, reason:string, coverage:object}}
 * value 恒为 null —— 真正的标定留给数据够了之后，本模块只做骨架。
 */
function judge(animLines, mindLines, opts) {
  const o = opts || {};
  const minAuto = Number(o.minAuto ?? MIN_AUTO);
  const minClicks = Number(o.minClicks ?? MIN_CLICKS);
  const a = coverage(loadRows(animLines));
  const m = coverage(loadRows(mindLines));
  const reasons = [];
  if (m.rows < MIN_ROWS) reasons.push('mentalHistory ' + m.rows + '<' + MIN_ROWS);
  if (m.labelKinds < MIN_LABELS) reasons.push('情绪标签仅 ' + m.labelKinds + ' 种<' + MIN_LABELS);
  if (a.host < MIN_HOST) reasons.push('宿主干预分子=' + a.host + '，需真实点一次托盘');
  if (a.labelKinds < MIN_LABELS) reasons.push('动画层 label 仅 ' + a.labelKinds + ' 桶');
  // auto 与 clicks 互斥：name 以「点击回应」开头即归 clicks，auto 自然为 0。
  // 全点击数据时不能再按 auto<10 永久 insufficient —— 合计达标即可。
  const pool = a.auto + a.clicks;
  const need = minAuto + minClicks;
  if (pool < need) reasons.push('自动/点击合计样本 ' + pool + '<' + need);
  return {
    status: reasons.length ? 'insufficient' : 'ready',
    value: null,
    reason: reasons.length ? reasons.join('；') : '覆盖度达标，可进入标定（本包不标定）',
    coverage: { anim: a, mind: m },
    excludedEnsureRows: true,
  };
}

/** 哪些 θ 在「当前真实数据」下能标、哪些必须挂 null。 */
function plan(animLines, mindLines, opts) {
  const j = judge(animLines, mindLines, opts);
  return {
    overall: j.status,
    ready: j.status === 'ready' ? ['theta_global'] : [],
    deferred: ['theta_by_label', 'interventionRate', 'epsilonOutlierRate', 'abstainRate', 'habitDecay'],
    note: '按 label 分层与干预率一律待补；单桶 / host=0 时不得外推',
    judge: j,
  };
}

module.exports = { MIN_ROWS, MIN_LABELS, MIN_HOST, MIN_AUTO, MIN_CLICKS, loadRows, coverage, judge, plan };
