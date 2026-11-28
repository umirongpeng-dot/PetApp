'use strict';
/*
 * 阶段 2 风格层（新增文件，不改 v1.5 已封存的五部件协议）
 *
 * 目标：同一条已核实事实，在不同性格特质 / 不同心情下说出不同风格的话。
 * 全部纯代码：无随机、无时间、无模型、无 I/O；同输入必同输出。
 *
 * 与宿主源码的对应关系（15:26 快照）：
 *   - 性格输入 = main.js:831 `persona.profile.traits` 的 id 列表，
 *     特质库是 brain/traits.js 的 94 个真实 id（不是我另造的一套）。
 *   - 心情输入 = main.js:1079 `currentMental()` 的读数
 *     { valence, arousal, label }，由 brain/mental.js:234 `step()` 算出；
 *     label 用 brain/mental.js:210 `labelOf()` 的 7 个中文标签。
 *   - 阈值沿用宿主：DEAD_ZONE=0.12（mental.js:29）、
 *     arousal>=0.62 冲 / <=0.32 淡（mental.js:284 hint、:222 labelOf）。
 *   - 轴映射形状照抄 brain/mental.js:101 `traitMod(traits)` 的写法
 *     （has(id) → 加增量），只是这里调的是「语气」而不是「情绪」。
 *
 * ★ v1.6.1 修订（代码评审 P1）：
 *   原 TRAIT_AXES 是**单个对象字面量按轴分组**，12 个多轴特质被拆成
 *   两个同名键，ES 静默以后者覆盖前者 —— playful/humorous/witty 丢了
 *   energy，sarcastic 丢了 warmth 甚至反语义。现改为 AXIS_ROWS 数组，
 *   每个 id 只出现一次、多轴写在同一行；构造时检测重复**直接抛错**，
 *   把「静默覆盖」变成「可见失败」。audit S-7~S-9 钉住轴值。
 *
 * 包侧字段（全可选，缺失即退回 v1.5 原行为）：
 *   FACT    可选事实骨架；写了则覆盖渲染后的 ANSWER/VARIANTS/FOLLOWUPS
 *           作为风格模板的 {{fact}}。写了 FACT 就不能再写 VARIANTS /
 *           FOLLOWUPS（loader 拒装 FACT-BRANCH-CONFLICT），避免变体内容
 *           被静默吞掉。FACT 走与 ANSWER 同规的插值白名单校验。
 *   STYLES  风格表，按 mood.label 精确查 → moodClass → default → 原事实
 */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/*
 * 94 特质里与「语气」有关的子集；未列出的 id 不影响轴值（0 增量）。
 * 每个轴基准 0.5，累加后 clamp 到 [0,1]。
 * 格式：[traitId, { 轴: 增量, ... }] —— 一个 id 一行，多轴合并写。
 */
const AXIS_ROWS = [
  // ---- warmth 亲和温度 ----
  ['warm',        { warmth: 0.22 }],
  ['sweet',       { warmth: 0.24 }],
  ['gentle',      { warmth: 0.20 }],
  ['supportive',  { warmth: 0.18 }],
  ['cozy',        { warmth: 0.18 }],
  ['earnest',     { warmth: 0.14, play: -0.16 }],
  ['loyal',       { warmth: 0.12 }],
  ['forgiving',   { warmth: 0.12 }],
  /* v1.6.3 真机 styleUnmappedSeen 补入：brain/traits.js 真实 id */
  ['optimistic',  { warmth: 0.12, energy: 0.12, play: 0.06 }],
  ['stubborn',    { warmth: -0.10, energy: 0.08, play: -0.10 }],
  ['merciful',    { warmth: 0.10 }],
  ['aloof',       { warmth: -0.24 }],
  ['blunt',       { warmth: -0.20 }],
  ['cynical',     { warmth: -0.20 }],
  ['ruthless',    { warmth: -0.20 }],
  ['sarcastic',   { warmth: -0.18, play: 0.18 }],
  ['detached',    { warmth: -0.18 }],
  ['sly',         { warmth: -0.12, play: 0.10 }],
  ['suspicious',  { warmth: -0.12 }],
  ['reserved',    { warmth: -0.10 }],
  // ---- energy 活泼 / 语势 ----
  ['lively',      { energy: 0.22 }],
  ['playful',     { energy: 0.20, play: 0.22 }],
  ['passionate',  { energy: 0.20 }],
  ['restless',    { energy: 0.18 }],
  ['flamboyant',  { energy: 0.18 }],
  ['humorous',    { energy: 0.14, play: 0.22 }],
  ['witty',       { energy: 0.14, play: 0.22 }],
  ['adventurous', { energy: 0.12 }],
  ['curious',     { energy: 0.12, verbosity: 0.10, play: 0.08 }],
  ['impatient',   { energy: 0.12 }],
  ['hasty',       { energy: 0.12, verbosity: -0.14 }],
  ['nimble',      { energy: 0.10 }],
  ['calm',        { energy: -0.22 }],
  ['unhurried',   { energy: -0.20 }],
  ['stoic',       { energy: -0.18, play: -0.12 }],
  ['taciturn',    { energy: -0.18, verbosity: -0.24 }],
  ['steady',      { energy: -0.16 }],
  ['patient',     { energy: -0.12 }],
  ['moderate',    { energy: -0.10 }],
  ['reflective',  { energy: -0.10 }],
  // ---- verbosity 话量 ----
  ['talkative',   { verbosity: 0.24 }],
  ['profound',    { verbosity: 0.18 }],
  ['rigorous',    { verbosity: 0.16, play: -0.16 }],
  ['observant',   { verbosity: 0.14 }],
  ['studious',    { verbosity: 0.14 }],
  ['tidy',        { verbosity: 0.10 }],
  ['orderly',     { verbosity: 0.10, play: -0.14 }],
  ['pragmatic',   { verbosity: -0.16, play: -0.12 }],
  ['decisive',    { verbosity: -0.12 }],
  // ---- play 玩梗 / 俏皮（仅单轴 id；多轴的已合并到上面） ----
  ['whimsical',   { play: 0.22 }],
  ['quirky',      { play: 0.20 }],
  ['imaginative', { play: 0.16 }],
  ['creative',    { play: 0.12 }],
  ['sincere',     { play: -0.18 }],
];

/* 构造时显式查重：重复 id 直接抛，绝不静默覆盖 */
const TRAIT_AXES = Object.create(null);
for (const [id, mods] of AXIS_ROWS) {
  if (TRAIT_AXES[id]) throw new Error('TRAIT_AXES duplicate key: ' + id);
  TRAIT_AXES[id] = Object.freeze(mods);
}
Object.freeze(TRAIT_AXES);

const AXES = ['warmth', 'energy', 'verbosity', 'play'];
const DEAD_ZONE = 0.12;      // brain/mental.js:29
const AROUSAL_HIGH = 0.62;   // brain/mental.js:222 / :286
const AROUSAL_LOW = 0.32;    // brain/mental.js:286

function axesOf(traits) {
  const out = Object.create(null);
  for (const a of AXES) out[a] = 0.5;
  const list = Array.isArray(traits) ? traits : [];
  const seen = new Set();
  for (const t of list) {
    const id = (t && typeof t === 'object') ? String(t.id || '') : String(t || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const m = TRAIT_AXES[id];
    if (!m) continue;
    for (const a of AXES) if (typeof m[a] === 'number') out[a] = clamp(out[a] + m[a], 0, 1);
  }
  return Object.freeze(out);
}

/* 诊断用：返回 traits 里未映射到轴表的 id，把「静默零增量」变成可见零 */
function unmapped(traits) {
  const list = Array.isArray(traits) ? traits : [];
  const bad = [];
  const seen = new Set();
  for (const t of list) {
    const id = (t && typeof t === 'object') ? String(t.id || '') : String(t || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!TRAIT_AXES[id]) bad.push(id);
  }
  return bad;
}

/* 心情格：只用宿主算好的 (valence, arousal)，不重新实现情绪公式。
 * 产出 6 格：pos/flat/neg × high/low。包可只覆盖部分格，未覆盖的走 default。 */
function moodClassOf(mood) {
  if (!mood || typeof mood !== 'object') return 'flat-low';
  const v = Number(mood.valence) || 0;
  const a = Number(mood.arousal) || 0;
  const sign = v > DEAD_ZONE ? 'pos' : (v < -DEAD_ZONE ? 'neg' : 'flat');
  return sign + '-' + (a >= AROUSAL_HIGH ? 'high' : 'low');
}

function band(v, mid) { return v >= 0.6 ? 'warm' : (v <= 0.4 ? 'cool' : mid || 'mid'); }

/* 从 STYLES 表里按确定性顺序取一条模板 */
function pickTemplate(styles, mood, cls, ax) {
  if (!styles || typeof styles !== 'object') return null;
  const label = mood && mood.label ? String(mood.label) : '';
  const candidates = [];
  if (label) candidates.push(styles[label]);
  candidates.push(styles[cls]);
  candidates.push(styles['default']);
  for (const c of candidates) {
    if (c == null) continue;
    if (typeof c === 'string') return c;
    if (typeof c !== 'object') continue;
    const w = band(ax.warmth, 'mid');
    let t = c[w];
    if (t == null) t = (c.mid != null ? c.mid : (c.default != null ? c.default : null));
    if (t == null) t = (typeof c.text === 'string' ? c.text : null);
    if (typeof t === 'string') return t;
  }
  return null;
}

/* 模板展开：只认 {{fact}}，其余插值一律抹掉（不绕过 §5.9 白名单） */
function expand(tpl, F) {
  return String(tpl).split('{{fact}}').join(F).replace(/\{\{[^}]*\}\}/g, '');
}

/*
 * 主入口。
 *   fact   已核实事实文本（调用方已按 FACT / VARIANTS / 插值优先级算好）
 *   styles 包里的 STYLES 表
 *   ctx    宿主风格上下文 { traits:[id...], mood:{label,valence,arousal} }
 * 返回 null 表示「不适用风格层」，调用方保持原事实文本（严格向后兼容）。
 *
 * ★ v1.6.1 顺序修订：先做 short / play 覆盖，最后才调 energy 句尾标点。
 *   原实现先调标点再被覆盖整体重写，energy 成果被丢弃（评审 P3-7）。
 */
function renderStyle(fact, styles, ctx) {
  if (!styles || !ctx || typeof ctx !== 'object') return null;
  const ax = axesOf(ctx.traits);
  const mood = ctx.mood || null;
  const cls = moodClassOf(mood);
  let tpl = pickTemplate(styles, mood, cls, ax);
  if (tpl == null) tpl = pickTemplate(styles, null, cls, ax);
  if (tpl == null) return null;
  // 事实骨架统一去掉句尾标点，由风格模板自己收尾，避免「。。」或半句重复
  const F = String(fact == null ? '' : fact).replace(/[。！？；，、]+$/u, '');
  let out = expand(tpl, F);

  // verbosity：低话量走 short 分支；mid 档也必须有键，否则原样退回
  if (ax.verbosity <= 0.35 && styles && styles.short != null) {
    const s = styles.short;
    let v = (typeof s === 'string') ? s : null;
    if (v == null && typeof s === 'object') {
      v = s[band(ax.warmth, 'mid')];
      if (v == null) v = s.mid;
      if (v == null) v = s.default;
      if (v == null) v = (typeof s.text === 'string' ? s.text : null);
    }
    if (typeof v === 'string') out = expand(v, F);
  }
  // play：最高优先覆盖（确定性）
  if (ax.play >= 0.7 && styles && typeof styles.play === 'string') {
    out = expand(styles.play, F);
  }
  // energy：最后才调句尾语气标点，作用于最终文本
  if (ax.energy >= 0.7) out = out.replace(/。+$/u, '！');
  else if (ax.energy <= 0.3) out = out.replace(/！+$/u, '。');
  return out.trim() ? out : null;
}

/* 诊断用：把当前风格上下文画成一行中文，供 --diag / 面板自检显示 */
function describe(ctx) {
  const ax = axesOf(ctx && ctx.traits);
  const m = (ctx && ctx.mood) || {};
  return '心情=' + (m.label || '未知') + '(' + moodClassOf(m) + ')'
    + ' 亲和=' + ax.warmth.toFixed(2) + ' 活泼=' + ax.energy.toFixed(2)
    + ' 话量=' + ax.verbosity.toFixed(2) + ' 俏皮=' + ax.play.toFixed(2);
}

module.exports = {
  renderStyle, axesOf, unmapped, moodClassOf, describe,
  AXIS_ROWS, TRAIT_AXES, AXES, DEAD_ZONE, AROUSAL_HIGH, AROUSAL_LOW,
};
