'use strict';
const { SIGNS, ZODIACS, BLOODS, TRAITS, poolFor, comb } = require('./traits');

const SLOTS = 9;          // 特质槽上限
const NEED = 10000;       // 每个二级库 9 槽填满后至少的组合数
// 反解：C(n,9) > 10000 的最小 n
let minN = SLOTS;
while (comb(minN, SLOTS) <= NEED) minN += 1;

let min = Infinity; let minList = [];
const dist = {};
const seen = new Set();
let badCount = 0;

for (const s of SIGNS) for (const z of ZODIACS) for (const b of BLOODS) {
  const pool = poolFor(s, z, b);
  const n = pool.length;
  dist[n] = (dist[n] || 0) + 1;
  pool.forEach((id) => seen.add(id));
  if (comb(n, SLOTS) <= NEED) badCount += 1;
  if (n < min) { min = n; minList = [[s, z, b, pool]]; } else if (n === min) minList.push([s, z, b, pool]);
}

const total = SIGNS.length * ZODIACS.length * BLOODS.length;
const sizes = Object.keys(dist).map(Number).sort((a, b) => a - b);
const median = (() => {
  const arr = [];
  sizes.forEach((n) => { for (let i = 0; i < dist[n]; i += 1) arr.push(n); });
  return arr[Math.floor(arr.length / 2)];
})();

console.log('特质总数:', TRAITS.length, ' 组合总数:', total, ' 槽数:', SLOTS);
console.log('要求: 每个二级库 C(n,' + SLOTS + ') > ' + NEED + '  =>  二级库至少', minN, '个特质');
console.log('实际最小二级库:', min, ' => C(' + min + ',' + SLOTS + ') =', comb(min, SLOTS));
console.log('达标组合数:', total - badCount, '/', total, badCount === 0 ? '✅ 全部达标' : '❌ 有 ' + badCount + ' 个不达标');
console.log('中位二级库:', median, ' => C(' + median + ',' + SLOTS + ') =', comb(median, SLOTS).toLocaleString());
console.log('池大小分布:', JSON.stringify(dist));
console.log('最差组合:', minList.slice(0, 5).map((x) => x[0] + '/' + x[1] + '/' + x[2] + ' → ' + x[3].length).join(' | '));
console.log('从未被命中的特质:', TRAITS.map((t) => t.id).filter((id) => !seen.has(id)).join(',') || '（无）');
process.exitCode = badCount === 0 ? 0 : 1;
