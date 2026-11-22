'use strict';
/**
 * 提示词契约单测（颗粒度纪律）：node brain/test-prompt.js
 * 判据：一段话该不该进提示词，看删掉后 verdict 会不会变。
 * 落地为两条可执行约束：
 *  A. 快照：固定状态 → 固定 prompt 字符串（改提示词必须显式更新快照）
 *  B. 越界拦截：公式/阈值/结构/计数映射三类实现细节不得出现在 prompt
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Mind } = require('./think');

let pass = 0; const fails = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fails.push(name + ' → ' + e.message); console.log('  ✗ ' + name + ' → ' + e.message); }
}
console.log('提示词契约单测\n');

// 固定黑板（只含 buildPrompt 消费的字段）
const FIXED = {
  now: new Date('2026-11-22T10:30:00+08:00').getTime(),
  schedule: { segment: { name: '自由' }, busy: false },
  boredom: { value: 0.45 },
  energy: { value: 0.72 },
  mental: { label: '平静' },
  materials: [{ id: 'e1', text: '主人喜欢橘猫', score: 0.8 }],
  params: { t1: 0.35, t2: 0.6 }, // 故意塞入阈值，验证它不出现在 prompt
};
const mind = new Mind({ state: {}, cfg: {} });
const prompt = mind.buildPrompt(FIXED);

// ── A. 快照 ──
ok('固定状态产出固定 prompt（快照）', () => {
  const expected = [
    '你要替桌面宠物决定「现在要不要开口」。只输出一个 JSON 对象，不要多余文字。',
    '当前：10:30，作息段=自由',
    '状态：有点无聊，想找点事；精力充沛',
    '心情：平静',
    '相关记忆（已按相关度排序，仅供参考，不可当作既成事实声称）：',
    '- 主人喜欢橘猫',
    '可选技能：chat',
    'speak 只能取：0=不说，1=自言自语，2=对主人说。skill 取上面某个 id。',
    'reason 只能取：reply（回应主人）、seek（主动找主人）、self（自语）。',
    'line 必须是一句话（10–20字），符合心情，不能只写一个词，不要解释自己。',
    '输出示例：{"speak":2,"skill":"chat","reason":"seek","line":"忙完了吗，我有点无聊。"}',
  ].join('\n');
  assert.strictEqual(prompt, expected);
});

// ── B. 越界拦截：三类实现细节 ──
ok('不泄露可计算参数（阈值/数值/θ_val/迟滞）', () => {
  // 数值状态与阈值都不应原样出现在 prompt
  ['0.45', '0.72', '0.35', '0.60', '0.60', 'thetaVal', 'θ_val', '迟滞', 'salience'].forEach((bad) => {
    assert.ok(!prompt.includes(bad), 'prompt 不应含参数 "' + bad + '"');
  });
});
ok('不泄露内部数据结构（课节/特质库/班排结构/planFor）', () => {
  ['planFor', '50+10', '特质', '二级库', '94', 'courses'].forEach((bad) => {
    assert.ok(!prompt.includes(bad), 'prompt 不应含结构 "' + bad + '"');
  });
});
ok('不泄露代码已保证的不变量（去重/冷却/衰减表述）', () => {
  ['去重', '冷却', '衰减', '半衰'].forEach((bad) => {
    assert.ok(!prompt.includes(bad), 'prompt 不应含不变量 "' + bad + '"');
  });
});

// ── C. 决策契约保留：删了会让 verdict 选错的内容必须在 ──
ok('保留决策契约：作息段 / 心情标签 / speak 映射 / reason 分类 / 枚举输出', () => {
  ['作息段=自由', '心情：平静', 'speak 只能取', 'reason 只能取', '只输出一个 JSON 对象'].forEach((need) => {
    assert.ok(prompt.includes(need), 'prompt 必须含契约 "' + need + '"');
  });
});
ok('素材标注来源边界（不可当事实声称）', () => {
  assert.ok(prompt.includes('不可当作既成事实声称'), '素材必须带来源边界');
});

// ── D. 四性提示词（main.js）同样过判据 ──
ok('四性提示词不含三类实现细节', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const m = main.match(/const FOUR_NATURE_PROMPT = \[([\s\S]*?)\]\.join\('\\n'\)/);
  assert.ok(m, '应能定位 FOUR_NATURE_PROMPT 定义');
  const block = m[1];
  ['半衰', 'decayCap', 'θ_val', 'thetaVal', '94', '±0.02', '钳制', 'planFor', '50+10',
    '去重', '冷却', '迟滞'].forEach((bad) => {
    assert.ok(!block.includes(bad), '四性提示词不应含 "' + bad + '"');
  });
});
ok('四性提示词保留四性契约', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  ['唯一性', '思维性', '记忆性', '行动性', '不可绕过', '既成事实'].forEach((need) => {
    assert.ok(main.includes(need), '四性提示词应含契约 "' + need + '"');
  });
});

console.log('\n────────────────────────');
console.log(fails.length ? '有失败 ' + fails.length + ' / 通过 ' + pass : '全部通过：' + pass + ' 项');
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
