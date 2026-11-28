'use strict';
/**
 * v0.8.3 · 出厂 / 换脑生长管线（δ 赋权 + 派生 ε + 资产台账）
 * ------------------------------------------------------------
 * 契约（宿主已拍板「换模型 = 换大脑，不确定性即唯一性来源」）：
 *   · 模型可给「以默认值为参考」的数值 δ，不只是 enum；g0 只作参考。
 *   · 只在出厂 / 换脑那一刻一次固化，带 {brainId, model, version, promptHash,
 *     basedOn:g0}，落盘后运行期只读。不进每轮（每轮抖动是「飘」，不是「活」）。
 *   · 量化归代码：α 显式钳制到 [0,2]，δ 超幅「直接拒」不钳制，
 *     W 最后 clamp(W_MIN,W_MAX)；deviation 记的是 clamp 后的真实位移。
 *   · 解禁的是①人格权重命名空间；③记忆条目权重仍禁数值（不复用同一黑名单）。
 *   · 派生词给相对母特质偏移 ε，w(d)=w(base)×(1+ε)，不双计共线语义。
 *
 * ★ 诚实边界：云端没有真实本地 4B 端点。本模块交付的是「可运行的管线 +
 *   五态降级」，默认仍 template。宿主配本地端点并显式 enable 才真跑；
 *   真模型效果必须本机确认。云端只验 stub 路径 + 五态逐条等同「什么都没发生」。
 */
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const metaBase = require('./metaBase');

const LOCAL_ONLY = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i;
const W_MIN = 0.25, W_MAX = 0.75;
const DELTA_MAX = 0.25;          // 幅度上限：超幅直接拒，不是钳制
const TIMEOUT_MS = 2000;
const GROWTH_FILE = 'growth.json';
const ASSETS = ['derived.data.json', 'anims.meta.js', 'metaBase.json', 'subEmotions.json', GROWTH_FILE];

const G0 = Object.freeze(metaBase.META_BASE.reduce((o, b) => { o[b.id] = b.g0; return o; }, {}));
const TASK_HASH = crypto.createHash('sha256').update('trait-delta-v1').digest('hex').slice(0, 16);

function growthPath(dir) { return path.join(dir, GROWTH_FILE); }

/** 默认权重表（冻结基准）。换脑比较的不变量。 */
function defaults() { return Object.assign({}, G0); }

/**
 * 校验模型 δ。封闭基表 id、有限数值、幅度上限。
 * 任何非法项 → 整批拒（不逐项钳制），避免半批提案污染之后每一轮。
 */
function validateDelta(raw) {
  const out = { ok: false, delta: {}, rejected: [], reason: '' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { out.reason = '非法 JSON 结构'; return out; }
  const d = (raw.delta && typeof raw.delta === 'object') ? raw.delta : raw;
  for (const k of Object.keys(d)) {
    if (!metaBase.BASE_IDS.includes(k)) { out.rejected.push(k + ':非基表 id'); continue; }
    const v = Number(d[k]);
    if (!Number.isFinite(v)) { out.rejected.push(k + ':非数值'); continue; }
    if (Math.abs(v) > DELTA_MAX) { out.rejected.push(k + ':超幅 ' + v); continue; }
    out.delta[k] = Number(v.toFixed(4));
  }
  if (out.rejected.length) { out.reason = '校验拒绝 ' + out.rejected.length + ' 项'; return out; }
  if (!Object.keys(out.delta).length) { out.reason = '全零输出'; return out; }
  out.ok = true;
  return out;
}

/** g0 + clamp(α,0,2)·δ → W，最后护栏 clamp(W_MIN,W_MAX)。纯函数、可重放。 */
function applyDelta(g0, delta, alpha) {
  const av = Number(alpha);
  const a = Number.isFinite(av) ? Math.max(0, Math.min(2, av)) : 1;
  const w = Object.assign({}, g0 || G0);
  for (const [k, v] of Object.entries(delta || {})) {
    if (!(k in w)) continue;
    w[k] = Number(Math.max(W_MIN, Math.min(W_MAX, w[k] + a * v)).toFixed(4));
  }
  return w;
}

/** 派生词相对偏移：w(d) = w(base) × (1+ε)，ε 同样受幅度上限。 */
function deriveEpsilon(W, baseId, eps) {
  const e = Number(eps);
  if (!Number.isFinite(e) || Math.abs(e) > DELTA_MAX) return Number(W[baseId] || 0.5);
  return Number(Math.max(W_MIN, Math.min(W_MAX, (Number(W[baseId]) || 0.5) * (1 + e))).toFixed(4));
}

/** 本地端点守卫：detect 单点不够，实际发请求处再拦一次（v0.6.1 同款）。 */
function postLocal(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!LOCAL_ONLY.test(String(url))) { reject(new Error('端点不在本地白名单：' + url)); return; }
    let u;
    try { u = new URL(url); } catch (e) { reject(e); return; }
    const payload = JSON.stringify(body);
    const req = http.request({
      hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      timeout: timeoutMs || TIMEOUT_MS,
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('非法 JSON')); } });
    });
    req.on('timeout', () => { req.destroy(new Error('超时')); });
    req.on('error', reject);
    req.write(payload); req.end();
  });
}

/** 读现有生长表（不存在 → template 基准）。 */
function load(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(growthPath(dir), 'utf8'));
    if (d && d.meta && d.W && typeof d.W === 'object') return d;
  } catch (_) {}
  return {
    meta: { source: 'template', brainId: 'unknown', model: null, version: null,
      promptHash: TASK_HASH, basedOn: 'G0', generatedAt: null, note: '默认冻结基准，模型从未参与' },
    W: defaults(), delta: {}, derivedEps: {},
  };
}

/**
 * 出厂 / 换脑重跑。五态降级：无模型 / 超时 / 非法 JSON / 全零 / 校验拒
 * → 逐条等同「什么都没发生」（不写盘、不改 W、只返回 unchanged）。
 */
async function regrow(o) {
  const x = (o && typeof o === 'object') ? o : {};
  const dir = x.dir;
  const prev = load(dir);
  const unchanged = (reason) => ({ ok: true, changed: false, source: prev.meta.source,
    reason, W: prev.W, brainId: prev.meta.brainId, meta: prev.meta, untouched: true });

  if (!x.enable) return unchanged('未启用（默认关闭）');
  if (!x.url || !LOCAL_ONLY.test(String(x.url))) return unchanged('无本地端点');

  let raw;
  try {
    raw = await postLocal(x.url, {
      task: 'trait-delta', promptHash: TASK_HASH,
      base: metaBase.META_BASE.map((b) => ({ id: b.id, g0: b.g0 })),
      g0: G0, deltaMax: DELTA_MAX,
      brainId: String(x.brainId || 'unknown'),
    }, x.timeoutMs || TIMEOUT_MS);
  } catch (e) { return unchanged('端点失败：' + String((e && e.message) || e)); }

  const v = validateDelta(raw);
  if (!v.ok) return unchanged(v.reason);

  const W = applyDelta(G0, v.delta, x.alpha);
  const modelMeta = {
    model: String((raw.model || x.model || 'local-4b')),
    version: String((raw.version || x.version || 'unknown')),
    promptHash: TASK_HASH,
    brainId: String(x.brainId || 'unknown'),
    basedOn: 'G0',
    source: 'model',
    generatedAt: new Date(Number(x.now) || Date.now()).toISOString(),
    // 真实位移：以 clamp 后的 W 与冻结 G0 之差为准，不是模型原始 δ 之和
    deviation: Number(Object.keys(W).reduce((s, k) => s + Math.abs(W[k] - (Number(G0[k]) || 0)), 0).toFixed(4)),
  };
  const next = {
    meta: modelMeta,
    W, delta: v.delta,
    derivedEps: (raw.derivedEps && typeof raw.derivedEps === 'object') ? raw.derivedEps : {},
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(growthPath(dir), JSON.stringify(next, null, 2), 'utf8');
  } catch (e) { return unchanged('落盘失败：' + String((e && e.message) || e)); }
  return { ok: true, changed: true, source: 'model', reason: '', W, brainId: modelMeta.brainId, meta: modelMeta, untouched: false };
}

/** 资产台账：第一次把「模型贡献度」变成可观测数字，而不是口头承诺。 */
function assetLedger(dir, appDir) {
  const out = [];
  for (const f of ASSETS) {
    const p = path.join(dir, f);
    const alt = path.join(appDir || dir, 'brain', f);
    const real = fs.existsSync(p) ? p : alt;
    if (!fs.existsSync(real)) { out.push({ file: f, present: false, source: 'missing', deviation: 0 }); continue; }
    let source = 'template', modelMeta = null, deviation = 0;
    try {
      const txt = fs.readFileSync(real, 'utf8');
      if (/\.json$/.test(f)) {
        const d = JSON.parse(txt);
        source = String((d.meta && d.meta.source) || 'unknown');
        modelMeta = (d.meta && d.meta.modelMeta) || d.meta || null;
        deviation = Number((d.meta && d.meta.deviation) || 0);
      } else {
        const m = txt.match(/source:\s*'([^']+)'/);
        source = m ? m[1] : 'unknown';
        modelMeta = /modelMeta:\s*null/.test(txt) ? null : 'present';
      }
    } catch (_) { source = 'unreadable'; }
    out.push({ file: f, present: true, source, modelMeta, deviation });
  }
  const contributed = out.filter((a) => a.source === 'model').length;
  /* v0.8.5 决定 B：主读数按「可被模型重标的资产」算，全景 2/5 并列保留。
   * 后 3 张（冻结基表 / 代码定子情绪库 / 权重台账）永不为 model，
   * 用 5 做分母会永远卡 0.4 且看起来像「只做了 40%」。 */
  const REWRITABLE85 = ['derived.data.json', 'anims.meta.js'];
  const rw = out.filter((a) => REWRITABLE85.indexOf(a.file) >= 0);
  const rwContributed = rw.filter((a) => a.source === 'model').length;
  return { assets: out, contributed, total: out.length,
    modelContribution: contributed === 0 ? 0 : Number((contributed / out.length).toFixed(3)),
    rewritableTotal: rw.length, rewritableContributed: rwContributed,
    rewritableContribution: rwContributed === 0 ? 0 : Number((rwContributed / Math.max(1, rw.length)).toFixed(3)) };
}

module.exports = {
  LOCAL_ONLY, W_MIN, W_MAX, DELTA_MAX, TIMEOUT_MS, TASK_HASH, G0, GROWTH_FILE, ASSETS,
  defaults, validateDelta, applyDelta, deriveEpsilon, postLocal, load, regrow, assetLedger,
};
