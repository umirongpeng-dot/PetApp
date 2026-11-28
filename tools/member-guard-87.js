'use strict';
/**
 * v0.8.7 · 包体成员守卫（硬断言，不是 README 里的一句提醒）
 * ------------------------------------------------------------
 * 台账 8 个本机增量文件若以「完整副本」出现在包内，解压覆盖会静默
 * 退回到修好之前，而那一刻验收脚本读到的仍是修好的内存态 —— 又一次假绿。
 * 所以成员名扫描必须是打包时/部署后都能跑的断言。
 */
const fs = require('fs'), path = require('path');

const FORBIDDEN = Object.freeze([
  'main.js', 'config.json',
  'renderer/panel.html', 'renderer/panel.js',
  'brain/anims.meta.js', 'brain/derived.data.json',
  'tools/check-86.js', 'tools/apply-81.js',
]);

function scan(root) {
  const r = path.resolve(root || path.resolve(__dirname, '..'));
  const hits = [];
  for (const f of FORBIDDEN) { if (fs.existsSync(path.join(r, f))) hits.push(f); }
  return { ok: hits.length === 0, hits, forbidden: FORBIDDEN.slice(), root: r };
}
module.exports = { FORBIDDEN, scan };
if (require.main === module) {
  const root = process.argv[2] || path.resolve(__dirname, '..');
  const r = scan(root);
  process.stdout.write('MEMBER-GUARD-87: ' + (r.ok ? 'PASS' : 'FAIL') +
    '  forbidden=' + r.forbidden.length + ' hits=' + JSON.stringify(r.hits) + '\n');
  if (!r.ok) process.exitCode = 1;
}
