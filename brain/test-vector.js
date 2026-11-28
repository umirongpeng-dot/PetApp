'use strict';
/**
 * 阶段1 向量召回臂测试：
 *  - 无 queryVec / 全零 queryVec / 无向量文件 → 结果逐条等同词表路径
 *  - 正常 queryVec → RRF 融合生效，带 vecCos/vecRank/lexRank 审计字段
 *  - 未命中路不贡献分数（纯向量命中条目可进 top）
 *  - RRF 常数 c=5
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { Memory } = require('./memory');

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-vec-'));
const nowFn = () => new Date('2026-11-21T10:00:00').getTime();

function mk(entries, withVec) {
  const dir = path.join(TMP, 'm' + Math.random().toString(36).slice(2));
  const mem = new Memory({ dir, now: nowFn });
  for (const e of entries) mem.addEvent(e);
  if (withVec) {
    const vectors = {};
    entries.forEach((e, i) => { vectors['e' + (i + 1)] = withVec[i]; });
    fs.writeFileSync(path.join(dir, 'embeddings.json'), JSON.stringify({
      version: 1, model: 'test', dim: 4, vectors,
    }));
  }
  return mem;
}
const unit = (n, idx) => { const v = new Float32Array(n); v[idx] = 1; return v; };

console.log('\n阶段1 · 向量召回臂');
ok('RRF 常数 c=5', () => assert.strictEqual(new Memory({ dir: path.join(TMP, 'x'), now: nowFn }).rrfC(), 5));

ok('addEvent 写入 embeddingPending=true（写入链零模型）', () => {
  const mem = mk([{ text: '待嵌入的新事实' }], null);
  const e = mem.state.active.find((x) => x.text === '待嵌入的新事实');
  assert.strictEqual(e.meta.embeddingPending, true);
  assert.strictEqual(e.meta.embeddingId, undefined);
});

ok('无 queryVec → 不含向量审计字段', () => {
  const mem = mk([{ text: '我今天超级开心' }], null);
  const r = mem.recall('开心', { k: 2, markUse: false });
  assert.ok(r.every((x) => x.vecCos === null));
});

ok('全零 queryVec → 逐条等同词表路径', () => {
  const es = [{ text: '我今天超级开心' }, { text: '我今天特别烦' }];
  const a = mk(es, null);
  const b = mk(es, null);
  assert.deepStrictEqual(
    a.recall('开心', { k: 2, markUse: false }),
    b.recall('开心', { k: 2, markUse: false, queryVec: new Float32Array(4) }),
  );
});

ok('向量文件缺失 + 正常 queryVec → 不崩溃，等同词表', () => {
  const a = mk([{ text: '开心的事' }], null);
  const b = mk([{ text: '开心的事' }], null);
  assert.deepStrictEqual(
    a.recall('开心', { k: 2, markUse: false }),
    b.recall('开心', { k: 2, markUse: false, queryVec: unit(4, 0) }),
  );
});

ok('正常 queryVec → 融合后带 vecCos / vecRank / lexRank', () => {
  const mem = mk([{ text: '开心的事' }], [[1, 0, 0, 0]]);
  const r = mem.recall('开心', { k: 2, markUse: false, queryVec: unit(4, 0) });
  assert.ok(r.length >= 1);
  assert.strictEqual(r[0].vecCos, 1);
  assert.strictEqual(r[0].vecRank, 1);
  assert.ok(r[0].lexRank >= 1);
});

ok('未命中词表但向量高相似的条目可进候选（向量臂扩张召回）', () => {
  // queryVec 与 e2 完全同向；词面 query 与 e2 无任何重合
  const mem = mk([
    { text: '苹果香蕉' },
    { text: '完全不同的词语' },
  ], [[1, 0, 0, 0], [0, 1, 0, 0]]);
  // 词面路不会命中 e2；向量路把 e2 排第一
  const r = mem.recall('苹果', { k: 4, markUse: false, queryVec: unit(4, 1) });
  assert.ok(r.some((x) => x.text === '完全不同的词语' && x.vecRank === 1));
});

console.log(`\n向量臂测试：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
