'use strict';

/**
 * 出厂前派生特质扩池（主线 B / 支线 1.1.2）
 * ------------------------------------------------------------
 * 用法：
 *   node tools/traits-expand.js                       # 无模型 → 词表模板降级
 *   PET_LLM_BASEURL=http://127.0.0.1:8090/v1 \
 *   PET_LLM_MODEL=Qwen3.5-4B node tools/traits-expand.js   # 本地模型一次归类
 *
 * 纪律：
 *   - 这一步只在出厂前跑，结果写进 brain/derived.data.json；运行期只读，模型不在场
 *   - 模型只答「归类」选择题：轴 / 档位 / 冲突面 / synonyms，绝不写数值阈值
 *   - 每条都过 derived.validate()：parent 在一级库、conflicts 是合法 trait id、
 *     axis/grade 在封闭枚举、label 不重复、synonyms 非空
 *   - 校验不过的条目直接丢弃并打印，绝不进运行期
 *   - 模型不可用 / 输出不合法 → 完整降级到内置模板，工具仍成功退出
 *
 * 这保证「解释权在模型」与「阈值归代码」不冲突。
 */
const fs = require('node:fs');
const path = require('node:path');
const T = require('../brain/traits');
const derived = require('../brain/derived');

const OUT = derived.DATA_FILE;
const traitIds = new Set(T.TRAITS.map((t) => t.id));

/** 折叠出几个初始特质词（按标签覆盖广的宽档优先，保证多数二级库都能扩到） */
const BASE_PARENTS = [
  'talkative', 'calm', 'lively', 'emotional', 'playful', 'curious',
  'gentle', 'restless', 'patient', 'witty', 'humorous', 'taciturn',
].filter((id) => traitIds.has(id));

/** 模板降级表：近义为主、少量跨轴；每条都带完整四本册子登记 */
const TEMPLATE = [
  { parent: 'talkative', label: '爱唠嗑', axis: 'talk',     grade: 'mid',    conflicts: ['talkative', 'humorous'], synonyms: ['爱聊天', '嘴不停', '话篓子'] },
  { parent: 'talkative', label: '爱接话', axis: 'talk',     grade: 'weak',   conflicts: ['talkative', 'witty'],    synonyms: ['搭话快', '爱搭腔', '接得快'] },
  { parent: 'calm',      label: '慢半拍', axis: 'calm',     grade: 'mid',    conflicts: ['calm', 'patient'],      synonyms: ['不慌不忙', '反应慢一点', '稳得住'] },
  { parent: 'calm',      label: '心里有数', axis: 'calm',   grade: 'weak',   conflicts: ['calm', 'observant'],    synonyms: ['不外露', '闷着明白', '看在眼里'] },
  { parent: 'lively',    label: '闲不住', axis: 'lively',   grade: 'strong', conflicts: ['lively', 'restless'],    synonyms: ['坐不住', '想动动', '停不下来'] },
  { parent: 'emotional', label: '容易上心', axis: 'emotion', grade: 'mid',   conflicts: ['emotional', 'gentle'],   synonyms: ['往心里去', '在意', '放不下'] },
  { parent: 'playful',   label: '爱逗人', axis: 'talk',     grade: 'mid',    conflicts: ['playful', 'humorous'],   synonyms: ['爱打趣', '逗着玩', '皮一下'] },
  { parent: 'curious',   label: '爱刨根', axis: 'lively',   grade: 'mid',    conflicts: ['curious', 'witty'],      synonyms: ['追着问', '想弄明白', '打破砂锅'] },
  { parent: 'gentle',    label: '会哄人', axis: 'emotion',  grade: 'weak',   conflicts: ['gentle', 'supportive'],  synonyms: ['会安抚', '软着说', '顺着你'] },
  { parent: 'restless',  label: '三分钟热度', axis: 'lively', grade: 'weak', conflicts: ['restless', 'whimsical'].filter((x) => traitIds.has(x)), synonyms: ['一阵一阵', '换得快', '新鲜劲'] },
  { parent: 'patient',   label: '不催人', axis: 'calm',     grade: 'weak',   conflicts: ['patient', 'forgiving'],  synonyms: ['等着就好', '不急', '由着你'] },
  { parent: 'taciturn',  label: '只说必要的', axis: 'calm',  grade: 'mid',   conflicts: ['taciturn', 'aloof'],    synonyms: ['话少', '不废话', '点到为止'] },
].filter((x) => traitIds.has(x.parent));

function slug(parent, i) {
  return 'd_' + parent + '_' + String(i + 1).padStart(2, '0');
}

function normalize(rows) {
  const seen = new Map();
  const out = [];
  const dropped = [];
  (Array.isArray(rows) ? rows : []).forEach((r, i) => {
    const parent = String((r && r.parent) || '').trim();
    const label = String((r && r.label) || '').trim();
    const v = derived.validate(r, traitIds, new Set([...seen.keys(), ...out.map((x) => x.label)]));
    if (!v.ok) { dropped.push({ label: label || '(空)', errors: v.errors }); return; }
    const id = slug(parent, out.length);
    if (seen.has(label)) { dropped.push({ label, errors: ['重复'] }); return; }
    seen.set(label, id);
    out.push(Object.assign({ id }, v.entry));
  });
  return { out, dropped };
}

async function askModel() {
  const base = String(process.env.PET_LLM_BASEURL || '').replace(/\/+$/, '');
  const model = String(process.env.PET_LLM_MODEL || '');
  if (!base || !model) return { ok: false, reason: '未配置 PET_LLM_BASEURL / PET_LLM_MODEL，走模板降级' };
  const key = String(process.env.PET_LLM_APIKEY || '');
  const prompt = [
    '你在为桌宠人格库补充"近义派生特质"。只做归类，不写任何数值。',
    '可选 parent（必须原样取自列表）：' + BASE_PARENTS.join('、'),
    '可选 axis：talk / calm / lively / emotion / none（近义可沿用父特质轴，也可轻微跨轴）',
    '可选 grade：weak / mid / strong',
    'conflicts：1~3 个一级库里已存在的 trait id（用于宿主黑名单能扫到这个新词，必填）',
    'synonyms：2~4 个中文近义词（必填）',
    '输出 JSON 数组，每项字段：{"parent":"","label":"","axis":"","grade":"","conflicts":[],"synonyms":[]}',
    '要求：label 是 2~6 字中文，不与已有特质重名，每个 parent 最多 2 条，共 8~16 条。只输出 JSON。',
  ].join('\n');
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, key ? { authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.7 }),
    });
    if (!res.ok) return { ok: false, reason: 'HTTP ' + res.status + '，走模板降级' };
    const j = await res.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    const raw = String(text || '').trim();
    const s = raw.indexOf('['), e = raw.lastIndexOf(']');
    if (s < 0 || e <= s) return { ok: false, reason: '模型输出不是 JSON 数组，走模板降级' };
    const rows = JSON.parse(raw.slice(s, e + 1));
    if (!Array.isArray(rows) || !rows.length) return { ok: false, reason: '模型输出为空数组，走模板降级' };
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, reason: '模型调用失败：' + err.message + '，走模板降级' };
  }
}

(async () => {
  let source = 'template';
  let rows = TEMPLATE;
  const m = await askModel();
  if (m.ok) {
    const n = normalize(m.rows);
    if (n.out.length >= 4) { rows = n.out.map((x) => { const y = Object.assign({}, x); delete y.id; return y; }); source = 'model'; }
    else console.log('[traits-expand] 模型产出校验后不足 4 条，改走模板降级');
  } else {
    console.log('[traits-expand] ' + m.reason);
  }

  const n = normalize(rows);
  if (!n.out.length) {
    console.error('[traits-expand] 没有任何条目通过校验，未写入（保留原表）');
    process.exit(1);
  }
  const payload = {
    meta: {
      generatedAt: new Date().toISOString(),
      source,
      baseParents: BASE_PARENTS,
      note: '运行期只读；模型不在发牌时。轴/档位由代码查档折算，阈值仍是纯函数常量。',
      validated: n.out.length,
      dropped: n.dropped.length,
    },
    rows: n.out,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = OUT + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, OUT);
  derived.resetCache();

  console.log('[traits-expand] 写入 ' + OUT);
  console.log('  来源=' + source + '  通过=' + n.out.length + '  丢弃=' + n.dropped.length);
  for (const d of n.dropped) console.log('  丢弃「' + d.label + '」: ' + d.errors.join('; '));
  console.log('  发牌池扩池示例(默认二级库): ' + derived.forPool(T.poolFor(T.SIGNS[0], T.ZODIACS[0], T.BLOODS[0])).length + ' 个派生词可参与');
})().catch((e) => { console.error('[traits-expand] 失败:', e); process.exit(1); });
