'use strict';
/** 包体成员硬断言：8 个本机增量文件不得以完整副本出现在交付包里。 */
const fs = require('fs');
const path = require('path');

const BAN = Object.freeze([
  'main.js', 'renderer/panel.html', 'renderer/panel.js',
  'tools/check-86.js', 'tools/apply-81.js',
  'brain/anims.meta.js', 'brain/derived.data.json', 'config.json',
]);

function check(membersFile) {
  if (!fs.existsSync(membersFile)) return { ok: false, reason: '缺成员清单' };
  const names = fs.readFileSync(membersFile, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const hit = names.filter((n) => BAN.includes(n));
  return hit.length
    ? { ok: false, reason: '包体含增量文件完整副本: ' + hit.join(', '), hit }
    : { ok: true, members: names, checked: BAN.length };
}

module.exports = { BAN, check };

if (require.main === module) {
  const q = path.join(__dirname, 'MEMBERS-88.txt');
  const r = check(q);
  console.log('MEMBER-GUARD-88: ' + (r.ok ? 'OK' : 'FAIL') + '  ' + (r.reason || ('成员 ' + r.members.length + ' 项 / 封禁 ' + r.checked + ' 项')));
  process.exit(r.ok ? 0 : 1);
}
