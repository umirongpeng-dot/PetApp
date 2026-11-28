'use strict';
/*
 * 包加载器（契约 v0.3.1 §3.3 / §5.1~5.6 / §5.6.1 / §5.7 / §5.10）
 * 装包门槛：语法/形状 → 文本守卫（表 A / 表 B）→ 编码（UTF-8 无 BOM，且无替换字符）。
 * 第四道 selftest 由 index.reload() 以单包隔离方式补跑（§5.7）。
 *
 * v1.4 修订（源码挑刺 v2 · L3-2）：装载期 vm 隔离不够——运行期钩子收到的
 * ctx 若来自宿主 realm，规则可用 ctx.constructor.constructor 拿到宿主 Function
 * 逃逸到 process，也可直接篡改宿主 messages 数组。现改为：
 *   每个规则文件持有独立 vm context；运行期通过 __expert_call 把参数 JSON
 *   序列化后在 vm 内 JSON.parse，规则拿到的 ctx 完全属于 vm realm；
 *   规则写 session 走 vm 内 set() 记入 writes，由宿主侧白名单校验后回写。
 * 文本守卫仍是第一层，vm 是第二层，二者都不依赖填包人自觉。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REQUIRED_PACK_KEYS = [
  'id', 'name', 'domain', 'version', 'framework', 'priority', 'enabled',
  'author', 'synonyms', 'rules', 'selftest', 'conflictsWith', 'deps',
];
const FRAMEWORK_RE = /^\^?1\./;
const REQUEST_VERBS = ['帮我', '看看', '打开', '搜索', '查一下', '发', '评论', '私信', '播放', '下载', '上传', '点开', '转发', '订阅', '查', '看', '点'];
const SINGLE_VERBS = new Set(['发', '查', '看', '点']);
const FUNCTION_WORDS = ['什么', '怎么', '多久', '为什么', '哪', '谁', '吗', '呢', '吧', '啊', '咋', '几', '啥', '么', '能不能', '是不是'];
const CANCEL_MIN_LEN = 3;
// §5.8 层级 2：WHEN.not 不许写单字否定词 / 层级 1 的取消短语
const NEG_SOFT = ['不要', '别', '不用', '不想', '不必', '取消', '算了', '不打算'];
const KEEP = /[^\u4e00-\u9fff\u3400-\u4dbfA-Za-z0-9]/gu;
const normWord = (w) => String(w).normalize('NFKC').replace(KEEP, '');

const INTERP_ALLOWED = new Set(['session.name', 'session.lastTopic', 'ctx.turnNo']);

const WARN = [];
function warn(msg) { WARN.push(String(msg)); if (WARN.length > 100) WARN.shift(); }
function getWarn() { return WARN.slice(); }
function clearWarn() { WARN.length = 0; }

const BANNED = [
  /\brequire\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/, /writeFileSync/, /appendFileSync/,
  /process\.(env|exit|kill|abort)/, /\bimport\s*\(/, /\bimport\s+['"]/,
  /\beval\s*\(/, /new\s+Function\s*\(/, /\bFunction\s*\(/,
  /constructor\.constructor/, /__proto__/, /\bReflect\b/, /\bglobalThis\b/,
];

function hasBom(buf) { return buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF; }
/* C-3：GBK / 非 UTF-8 会静默解出 U+FFFD；显式判为编码错误，不再静默跳过 */
function hasReplacementChar(s) { return /\uFFFD/.test(String(s)); }
function readUtf8(file) {
  const buf = fs.readFileSync(file);
  if (hasBom(buf)) return { error: 'PACK-BOM' };
  const s = buf.toString('utf8');
  if (hasReplacementChar(s)) return { error: 'PACK-ENCODING' };
  return { text: s };
}

function parseSynonyms(s) {
  const out = new Map();
  for (const line of s.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    const vals = t.slice(i + 1).split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    if (k) out.set(k, vals);
  }
  return out;
}

function parseJsonl(s) {
  return s.split(/\r?\n/)
    .filter((x) => x.trim() && !x.trim().startsWith('//'))
    .map((x) => JSON.parse(x));
}

function checkInterp(text) {
  const bad = [];
  const re = /\{\{([^}]*)\}\}/g;
  let m;
  while ((m = re.exec(String(text)))) {
    const key = m[1];
    if (!/^[A-Za-z0-9_.]+$/.test(key) || !INTERP_ALLOWED.has(key)) bad.push(key);
  }
  return bad;
}

/* 阶段 2：风格模板只允许 {{fact}}，不许碰 session/ctx，绕过 §5.9 白名单 */
function checkStyleInterp(styles) {
  const bad = [];
  const walk = (v) => {
    if (typeof v === 'string') {
      const re = /\{\{([^}]*)\}\}/g; let m;
      while ((m = re.exec(v))) if (m[1] !== 'fact') bad.push(m[1]);
    } else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) walk(v[k]);
    }
  };
  walk(styles);
  return bad;
}

/*
 * 表 A：REQUEST_VERBS 查 expand() 全集（§5.6.1 / N-8①）。
 *   ≥2 字短语按子串命中；单字动词只在「候选词整体就是该单字」时命中，
 *   因此「发烧」不会因含「发」被误杀（N-8②）。
 */
function verbHit(c) {
  for (const v of REQUEST_VERBS) {
    if (v.length >= 2) { if (c.includes(v)) return v; }
    else if (SINGLE_VERBS.has(v)) { if (c === v) return v; }
  }
  return null;
}

/*
 * 表 B：FUNCTION_WORDS 只查 WHEN.any 与 synonyms 的**左侧规范词**。
 *   命中 = 「规范词整体由通用虚词构成」，而非「包含某个虚词」。
 *   否则 §5.9 合法身份包 any:['我叫什么'] 会被误拒；
 *   而 N-5③ 堆词操纵堆的是「怎么」这类独立虚词本身，本判定仍将其拒装。
 */
function functionWordHit(c) {
  if (FUNCTION_WORDS.indexOf(c) >= 0) return c;
  let rest = c;
  for (const w of FUNCTION_WORDS) rest = rest.split(w).join('');
  if (c.length > 0 && rest.length === 0) return c;
  return null;
}

/* 运行期钩子桥：在规则自己的 vm realm 里调用钩子，参数经 JSON 往返 */
const BRIDGE = [
  'globalThis.__expert_rule = module.exports;',
  'globalThis.__expert_writes = [];',
  'globalThis.__expert_freeze = function(o) {',
  '  if (!o || typeof o !== "object" || Object.isFrozen(o)) return;',
  '  Object.freeze(o);',
  '  for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) globalThis.__expert_freeze(o[k]); }',
  '};',
  'globalThis.__expert_call = function(name, json) {',
  '  "use strict";',
  '  try {',
  '    var args = JSON.parse(json);',
  '    globalThis.__expert_writes = [];',
  '    var c = args[0];',
  '    if (c && typeof c === "object") {',
  '      Object.defineProperty(c, "set", { value: function(field, value) {',
  '        globalThis.__expert_writes.push([field, value]);',
  '      }, writable: false, enumerable: false, configurable: false });',
  '    }',
  '    for (var i = 0; i < args.length; i++) globalThis.__expert_freeze(args[i]);',
  '    globalThis.__expert_freeze(c);',
  '    var fn = globalThis.__expert_rule && globalThis.__expert_rule[name];',
  '    if (typeof fn !== "function") return JSON.stringify({ok:false, reason:"NO-HOOK"});',
  '    var out = fn.apply(null, args);',
  '    var v = (typeof out === "string") ? out : null;',
  '    return JSON.stringify({ok:true, value:v, writes:globalThis.__expert_writes});',
  '  } catch (e) { return JSON.stringify({ok:false, reason:"HOOK-THROW"}); }',
  '};',
].join('\n');

function loadOne(dir) {
  const metaPath = path.join(dir, 'pack.json');
  if (!fs.existsSync(metaPath)) return { error: 'PACK-JSON-MISSING', dir };
  let meta;
  try {
    const r = readUtf8(metaPath);
    if (r.error) return { error: r.error, dir, file: 'pack.json' };
    meta = JSON.parse(r.text);
  } catch (e) { return { error: 'PACK-JSON-BAD', dir, msg: e.message }; }

  const keys = Object.keys(meta).sort();
  const need = REQUIRED_PACK_KEYS.slice().sort();
  if (JSON.stringify(keys) !== JSON.stringify(need)) return { error: 'PACK-FIELDS', dir };
  if (meta.id !== path.basename(dir)) return { error: 'PACK-ID-MISMATCH', dir };
  if (!/^[A-Za-z0-9_-]+$/.test(meta.id)) return { error: 'PACK-ID-ASCII', dir };
  if (!FRAMEWORK_RE.test(String(meta.framework))) return { error: 'PACK-FRAMEWORK', dir };

  const synPath = path.join(dir, meta.synonyms);
  const stPath = path.join(dir, meta.selftest);
  const synR = fs.existsSync(synPath) ? readUtf8(synPath) : { text: '# none\n' };
  const stR = fs.existsSync(stPath) ? readUtf8(stPath) : { text: '' };
  for (const [f, r] of [['pack.json', null], [meta.synonyms, synR], [meta.selftest, stR]]) {
    if (r && r.error) return { error: r.error, dir, file: f };
  }
  const synonyms = parseSynonyms(synR.text);
  let selftest;
  try { selftest = parseJsonl(stR.text); }
  catch (e) { return { error: 'SELFTEST-BAD', dir, msg: e.message }; }

  const rulesDir = path.join(dir, 'rules');
  if (!fs.existsSync(rulesDir)) return { error: 'RULES-DIR-MISSING', dir };
  const ruleFiles = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.js')).sort();
  if (!ruleFiles.length) return { error: 'NO-RULES', dir };

  const leftNormWords = [];
  const expandCandidates = [];
  for (const k of synonyms.keys()) leftNormWords.push(String(k));
  for (const vals of synonyms.values()) for (const v of vals) expandCandidates.push(String(v));

  const rules = [];
  const cancel = [];
  /* v1.6.3：同义词左侧规范词必须被某条规则的 WHEN.any / FOLLOWUPS /
     VARIANTS 引用，否则 expand() 永远查不到它，整组同义词静默失效。
     这里只做可见化，不拒装（样例包是历史验收资产，留待阶段 3 统一整理）。 */
  const ruleWords = [];
  for (const f of ruleFiles) {
    const full = path.join(rulesDir, f);
    const rUtf = readUtf8(full);
    if (rUtf.error) return { error: rUtf.error === 'PACK-BOM' ? 'RULE-BOM' : 'RULE-ENCODING', dir, file: f };
    const code = rUtf.text;
    for (const re of BANNED) {
      if (re.test(code)) return { error: 'GUARD-BANNED', dir, file: f, token: String(re) };
    }
    let rule, invoke;
    try {
      /*
       * v1.5 / P1′：装载容器也必须 null-proto。
       * v1.4 的 { module: { exports: {} } } 是宿主 realm 对象，直接传给
       * vm.createContext 后 vm 内的 `module` 与宿主同一对象，原型链直通
       * 宿主 Object.prototype -> constructor -> 宿主 Function，
       * 规则顶层一次括号拼接即可拿到宿主 process（ctx 路径修死也没用）。
       * 现在容器 / module / exports 三者全 Object.create(null)，
       * 赋值与读回行为不变，但 module.constructor === undefined。
       */
      const sandbox = Object.create(null);
      const mod = Object.create(null);
      mod.exports = Object.create(null);
      sandbox.module = mod;
      sandbox.exports = mod.exports;
      const context = vm.createContext(sandbox, { name: 'expert-rule:' + f });
      vm.runInContext(code, context, { timeout: 500, filename: full });
      rule = sandbox.module.exports;
      if (!rule || !Object.keys(rule).length) rule = sandbox.exports;
      vm.runInContext(BRIDGE, context, { timeout: 500 });
      invoke = function(name, args) {
        const out = vm.runInContext(
          '__expert_call(' + JSON.stringify(name) + ',' + JSON.stringify(JSON.stringify(args)) + ')',
          context, { timeout: 500 });
        return JSON.parse(out);
      };
    } catch (e) { return { error: 'RULE-SYNTAX', dir, file: f, msg: e.message }; }

    if (!rule || typeof rule !== 'object' || !rule.ID || !rule.WHEN || !Array.isArray(rule.WHEN.any)) {
      return { error: 'RULE-SHAPE', dir, file: f };
    }
    rule.PRIORITY = Number.isFinite(rule.PRIORITY) ? rule.PRIORITY : 50;
    rule.MODE = rule.MODE || 'strict';
    rule.TOPIC = rule.TOPIC || '';
    rule.CANCEL = Array.isArray(rule.CANCEL) ? rule.CANCEL : [];
    rule.VARIANTS = rule.VARIANTS || {};
    rule.FOLLOWUPS = rule.FOLLOWUPS || {};
    rule.WHEN.not = Array.isArray(rule.WHEN.not) ? rule.WHEN.not : [];
    rule.STYLES = (rule.STYLES && typeof rule.STYLES === 'object' && !Array.isArray(rule.STYLES))
      ? rule.STYLES : undefined;
    rule.FACT = (typeof rule.FACT === 'string') ? rule.FACT : undefined;

    /* v1.6.1 / 评审 P2：FACT 不再是死字段。
       ① 与 ANSWER 同规做插值白名单校验；② 与 VARIANTS/FOLLOWUPS 互斥，
       否则变体分支会被 FACT 覆盖而静默失效 —— 直接拒装，不留在含糊状态。 */
    if (rule.FACT != null) {
      const badF = checkInterp(rule.FACT);
      if (badF.length) return { error: 'FACT-INTERP-WHITELIST', dir, file: f, keys: badF };
      if (Object.keys(rule.VARIANTS).length || Object.keys(rule.FOLLOWUPS).length) {
        return { error: 'FACT-BRANCH-CONFLICT', dir, file: f };
      }
    }
    for (const t of [rule.ANSWER || '', rule.FACT || '', ...Object.values(rule.VARIANTS), ...Object.values(rule.FOLLOWUPS)]) {
      const bad = checkInterp(t);
      if (bad.length) return { error: 'INTERP-WHITELIST', dir, file: f, keys: bad };
    }
    if (rule.STYLES) {
      const bad = checkStyleInterp(rule.STYLES);
      if (bad.length) return { error: 'STYLE-INTERP', dir, file: f, keys: bad };
      if (!Object.keys(rule.STYLES).length) return { error: 'STYLE-EMPTY', dir, file: f };
    }
    /* §5.8 层级 2：WHEN.not 禁写单字否定词 / 层级 1 取消短语（记账 #10） */
    for (const w of rule.WHEN.not) {
      const n = normWord(w);
      if (n.length <= 2 && (NEG_SOFT.indexOf(n) >= 0 || NEG_SOFT.indexOf(String(w)) >= 0)) {
        return { error: 'NEG-IN-EXCLUDE', dir, file: f, word: w };
      }
    }
    for (const c of rule.CANCEL) {
      const n = normWord(c);
      if (n.length < CANCEL_MIN_LEN) return { error: 'CANCEL-TOO-SHORT', dir, file: f, phrase: c };
      cancel.push(n);
    }
    const vkeys = Object.keys(rule.VARIANTS).map(normWord);
    for (const vk of vkeys) {
      if (cancel.indexOf(vk) >= 0) return { error: 'CANCEL-VARIANTS-OVERLAP', dir, file: f };
    }
    for (const w of rule.WHEN.any) { leftNormWords.push(String(w)); expandCandidates.push(String(w)); ruleWords.push(String(w)); }
    for (const k of [...Object.keys(rule.FOLLOWUPS), ...Object.keys(rule.VARIANTS)]) { expandCandidates.push(String(k)); ruleWords.push(String(k)); }
    rules.push(Object.assign({}, rule, { __file: f, __packId: meta.id, __dir: dir, __invoke: invoke }));
  }

  for (const w of leftNormWords) {
    const hit = functionWordHit(normWord(w));
    if (hit) return { error: 'GUARD-FUNCTION-WORD', dir, word: w, hit };
  }
  for (const w of expandCandidates) {
    const hit = verbHit(normWord(w));
    if (hit) return { error: 'GUARD-REQUEST-VERB', dir, word: w, hit };
  }

  return {
    pack: {
      id: meta.id, name: meta.name, domain: meta.domain, version: meta.version,
      framework: meta.framework, priority: meta.priority, enabled: meta.enabled !== false,
      author: meta.author, conflictsWith: meta.conflictsWith || [], deps: meta.deps || [],
      synonyms, selftest, rules, cancel, dir,
      orphanSynonyms: [...synonyms.keys()].filter((k) => !ruleWords.includes(String(k))),
    },
  };
}

/*
 * 枚举：先按目录字典序读取（E-14 两种枚举顺序反证用），最终按
 * (pack.priority 升序, id 字典序) 排列（契约 Ch3② / 5.4；记账 #6）。
 */
function load(packsDir, opts) {
  opts = opts || {};
  const packs = [], skipped = [], warnings = [];
  if (!fs.existsSync(packsDir)) {
    return { packs, skipped, counts: { loaded: 0, skipped: 0, stale: 0 }, warnings };
  }
  let dirs = fs.readdirSync(packsDir).filter((n) => {
    try { return fs.statSync(path.join(packsDir, n)).isDirectory(); } catch (e) { return false; }
  }).sort();
  if (opts.order === 'desc') dirs = dirs.reverse();
  let stale = 0;
  for (const d of dirs) {
    const r = loadOne(path.join(packsDir, d));
    if (r.error) {
      if (r.error === 'PACK-FRAMEWORK') stale++;   // 记账 #7：框架版本指纹
      skipped.push(Object.assign({ id: d }, r));
      const msg = '跳过包 ' + d + ': ' + r.error + (r.file ? '/' + r.file : '');
      warn(msg); warnings.push(msg);
      continue;
    }
    if (!r.pack.enabled) { skipped.push({ id: d, reason: 'DISABLED' }); continue; }
    packs.push(r.pack);
  }

  /* C-4：跨包 CANCEL × VARIANTS 同形重叠，step0 veto 会静默杀死别包分支 */
  const allCancel = new Map();
  for (const p of packs) for (const c of p.cancel) {
    if (!allCancel.has(c)) allCancel.set(c, p.id);
  }
  const keep = [];
  for (const p of packs) {
    let clash = null;
    for (const r of p.rules) {
      for (const k of Object.keys(r.VARIANTS || {})) {
        const nk = normWord(k);
        if (allCancel.has(nk) && allCancel.get(nk) !== p.id) { clash = { key: nk, cancelPack: allCancel.get(nk) }; break; }
      }
      if (clash) break;
    }
    if (clash) {
      skipped.push({ id: p.id, reason: 'CANCEL-CROSS-PACK-OVERLAP', detail: clash });
      const msg = '跳过包 ' + p.id + ': VARIANTS "' + clash.key + '" 与包 ' + clash.cancelPack + ' 的 CANCEL 跨包重叠';
      warn(msg); warnings.push(msg);
    } else keep.push(p);
  }

  keep.sort((a, b) => (Number(a.priority) - Number(b.priority)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { packs: keep, skipped, counts: { loaded: keep.length, skipped: skipped.length, stale }, warnings };
}

function expand(pack, w) {
  const out = [{ w: String(w), weight: 1.0 }];
  const vals = pack.synonyms.get(String(w)) || [];
  for (const v of vals) out.push({ w: String(v), weight: 0.8 });
  return out;
}

module.exports = {
  load, loadOne, expand, warn, getWarn, clearWarn,
  REQUIRED_PACK_KEYS, REQUEST_VERBS, FUNCTION_WORDS, INTERP_ALLOWED, checkInterp, checkStyleInterp, normWord,
};
