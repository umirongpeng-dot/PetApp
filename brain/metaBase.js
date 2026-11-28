'use strict';
/**
 * v0.8.3 · 冻结基表 + 94 项映射 + 矛盾图
 * ------------------------------------------------------------
 * 纠一处概念：traits.js 的 94 项不是「元特质」，是扁平一级总库（宽/中/窄 +
 * 近义反义对）。本模块不删、不重抽、不改任何 id，只在上面叠一层映射：
 *
 *   META_BASE  冻结基表（16 项，正交轴），代码定、出厂冻结、不随换脑变
 *   94 项 → { base, polarity, axis, grade }，全部可寻址（w(t)=0 也是参与计算）
 *   矛盾图：同一 base 且 polarity 相反者天然互斥（豁达 vs 心胸狭窄）；
 *          跨 base 默认可共存（可以既记仇又豁达）。O(94) 而非 O(94²)。
 *
 * ★ 基必须冻结：换模型换的是 δ 与派生 ε，不是基本身。基若随模型变，
 *   连「她换了大脑」都无从比较（比较需要不变量），brainId/version 也就没意义。
 *
 * ★ 刻意不替换 derived.validate 的 parent 语义：派生词 parent 仍是一级库 id，
 *   保住 127 项回归与 5 个补丁包的锚点。基表只作映射层，不作发牌层。
 */
const fs = require('fs');
const PC = require('./personConfig');
const { traitById } = require('./traits');

/** 冻结基表：统一由 personConfig 提供（旧导出名不变）。 */
const META_BASE = PC.META_BASE;
const BASE_IDS = Object.freeze(META_BASE.map((b) => b.id));
const GRADES = PC.GRADE;

/** 关键词归类表：模型离线可细化，代码固化后运行期只读。未命中 → none/weak。 */
const RULES = [
  [/talkative|chatty|loquacious|话多|爱唠/,        'talk',        +1, 'strong'],
  [/taciturn|quiet|silent|寡言|话少|沉默/,         'talk',        -1, 'mid'],
  [/calm|serene|composed|平静|沉稳|淡定/,          'calm',        +1, 'strong'],
  [/restless|fidgety|急躁|坐不住|毛躁/,            'calm',        -1, 'mid'],
  [/lively|energetic|活泼|好动|精力旺/,            'lively',      +1, 'strong'],
  [/lethargic|sluggish|懒散|蔫/,                   'lively',      -1, 'weak'],
  [/optimistic|cheerful|乐观|开朗|阳光/,           'positivity',  +1, 'strong'],
  [/pessimistic|gloomy|悲观|消极|丧/,              'positivity',  -1, 'mid'],
  [/emotional|sensitive|敏感|多愁|玻璃心/,         'sensitivity', +1, 'strong'],
  [/cynical|aloof|cold|冷漠|钝/,                   'sensitivity', -1, 'mid'],
  [/patient|tolerant|耐心|看得开/,                 'inertia',     -1, 'mid'],
  // ★ 宿主原话：「可以既记仇又豁达，但不可能又豁达又心胸狭窄」。
  //   记仇=执拗轴(+)，豁达=亲和轴(+)，跨轴默认可共存；同基反极天然互斥。
  //   无对应一级库 id、永不命中的规则已删除（中文词必须来自 94 项 label/synonyms）。
  [/vindictive|grudge|记仇|记恨/,                  'persistence', +1, 'strong'],
  [/forgiving|tolerant|豁达|宽容|大度|不记仇/,    'warmth',      +1, 'mid'],
  [/warm|gentle|kind|温柔|暖|贴心/,                'warmth',      +1, 'strong'],
  [/proud|自尊|要强|好面子/,                       'selfeval',    +1, 'mid'],
  [/curious|inquisitive|好奇|爱问/,                'curiosity',   +1, 'mid'],
  [/stubborn|persistent|固执|执拗|较真/,           'persistence', +1, 'mid'],
  [/orderly|neat|meticulous|整齐|有条理/,          'order',       +1, 'mid'],
  [/humorous|witty|funny|幽默|风趣/,               'humor',       +1, 'mid'],
  [/empathetic|considerate|体贴|共情/,             'empathy',     +1, 'mid'],
];

function classify(id) {
  const raw = String(id || '').trim();
  const t = traitById(raw);
  // V1：中文规则以前只测英文 id → 全死。改为同时测 id + label + synonyms；
  // 非一级库 id（宿主自由文本）退回原文匹配，保持旧调用兼容。
  const s = (t ? [t.id, t.label, ...(t.synonyms || []), raw] : [raw])
    .join(' ').toLowerCase();
  for (const [re, base, polarity, grade] of RULES) if (re.test(s)) return { base, polarity, grade };
  return { base: 'none', polarity: 0, grade: 'weak' };
}

/**
 * 由真实一级库 ids 生成全量映射。ids 从 traits.js 传入（不硬编码 94 行），
 * 保证「每一个特质都进计算」= 全库可寻址，而不是 94 个独立自由度。
 */
function mapFrom(ids) {
  const list = Array.isArray(ids) ? ids.map(String) : [];
  const rows = list.map((id) => Object.assign({ id }, classify(id)));
  const conflicts = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      if (a.base !== 'none' && a.base === b.base && a.polarity * b.polarity < 0) {
        conflicts.push([a.id, b.id, a.base]);
      }
    }
  }
  return { rows, conflicts, count: rows.length, mapped: rows.filter((r) => r.base !== 'none').length };
}

/** 轴折叠：94 项权重 → 5–8 个轴的坐标（自由参数只有 |基| 个，可标定可回归） */
function fold(rows, W) {
  const w = (W && typeof W === 'object') ? W : {};
  const out = {};
  for (const r of rows || []) {
    const v = Number(w[r.base]);
    if (!Number.isFinite(v)) continue;
    out[r.base] = (out[r.base] || 0) + v * Number(GRADES[r.grade] || 0.25) * (r.polarity || 1);
  }
  for (const k of Object.keys(out)) out[k] = Number(Math.max(-3, Math.min(3, out[k])).toFixed(4));
  return out;
}

/** 静态表出厂：把映射与矛盾图落成带版本的文件（运行期只读） */
function writeAssets(dir, ids, o) {
  const x = (o && typeof o === 'object') ? o : {};
  const mapped = mapFrom(ids);
  const payload = {
    meta: {
      generatedAt: new Date(Number(x.now) || Date.now()).toISOString(),
      source: String(x.source || 'code'),
      modelMeta: x.modelMeta || null,
      brainId: String(x.brainId || 'unknown'),
      basedOn: 'frozen-META_BASE-v1',
      note: '冻结基表 + 全库映射；运行期只读。模型只细化档位，不改基本身。',
    },
    base: META_BASE, rows: mapped.rows, conflicts: mapped.conflicts,
    stats: { count: mapped.count, mapped: mapped.mapped, conflictPairs: mapped.conflicts.length },
  };
  fs.mkdirSync(dir, { recursive: true });
  const p = require('path').join(dir, 'metaBase.json');
  fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8');
  return { file: p, payload };
}

module.exports = {
  META_BASE, BASE_IDS, GRADES, RULES, classify, mapFrom, fold, writeAssets,
};
