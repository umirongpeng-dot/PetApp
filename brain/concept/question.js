'use strict';
/** 歧义问题 · P11-R2 / 4-1
 *  只产问题、不写 chat 状态、不改自言自语触发条件（冻结三项仍由宿主既有逻辑管）。
 *  4-1：观察不足改读 nameCount + answerCount；答案入账后判据真正变化。 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const rd = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); } catch (_) { return []; } };

function dayKey(ts) { const d = new Date(Number(ts) || 0), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

function shouldAsk(p, opts) {
  const o = opts || {}, reasons = [], whys = new Set();
  if (!p.positive || p.positive.length === 0) reasons.push('共性为空');
  const observations = (p.nameCount || 0) + (p.answerCount || 0);
  if (observations < 3) reasons.push('观察不足 3 次');
  const raw = Number(p.confidence);
  if (raw < 0.5 && ((p.negative || []).length || (p.contradiction || []).length))
    reasons.push('正反例冲突');
  // V1.0：novelty = 1 - confidence；information gain 用「期望正例率 vs 置信度」的预测误差近似。
  const conf = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
  const novelty = 1 - conf;
  const nThreshold = Number.isFinite(o.noveltyThreshold) ? o.noveltyThreshold : 0.5;
  if (novelty >= nThreshold) {
    reasons.push('新颖度高（novelty=' + novelty.toFixed(2) + '）'); whys.add('novelty');
  }
  const pos = (p.positive || []).length, neg = (p.negative || []).length;
  const expected = pos / (pos + neg + 1);
  const predictionError = Math.abs(expected - conf);
  const igThreshold = Number.isFinite(o.informationGainThreshold) ? o.informationGainThreshold : 0.25;
  if ((p.contradiction || []).length > 0 || predictionError >= igThreshold) {
    reasons.push('预测误差（information-gain=' + predictionError.toFixed(2) + '）');
    whys.add('prediction-error');
  }
  // 兼容：reasons 仍是字符串数组；why / novelty 挂数组属性供 ask() 读取。
  reasons.why = whys.has('prediction-error') ? 'prediction-error'
    : (whys.has('novelty') ? 'novelty' : 'ambiguity');
  reasons.novelty = Number(novelty.toFixed(4));
  return reasons;
}
function ask(dir, p, opts) {
  const o = opts || {};
  const reasons = shouldAsk(p, o);
  if (!reasons.length) return null;
  const f = path.join(dir, 'conceptQuestions.jsonl');
  const prior = rd(f);
  // V1.0：每日问题预算（默认 3），只数当日，仍由宿主渲染层写 chat。
  const max = Math.max(0, Number(o.maxQuestions != null ? o.maxQuestions : 3) || 0);
  const today = dayKey(o.now || Date.now());
  const usedToday = prior.filter((x) => x && dayKey(Number(x.at) || 0) === today).length;
  if (usedToday >= max) return null;
  const why = reasons.why || 'ambiguity';
  const q = { id: 'q' + crypto.createHash('sha256')
      .update(String(p.id) + '|' + reasons.join(',')).digest('hex').slice(0, 12),
    conceptId: p.id, conceptKey: p.conceptKey || p.id, concept: p.concept, reasons,
    why, novelty: reasons.novelty,
    text: '我注意到「' + p.concept + '」还不太确定（' + reasons.join('、') + '），这是什么？',
    state: 'open', at: Date.now(), writeVia: 'host-renderer' };
  if (prior.some((x) => x.id === q.id)) return null;
  fs.appendFileSync(f, JSON.stringify(q) + '\n', 'utf8');
  return q;
}
module.exports = { shouldAsk, ask };
