#!/usr/bin/env node
/**
 * P0 存量数据迁移（v0.8.0 臂 A）· 默认 dryRun、自动备份、可回滚
 *  1. persona.json 旧档案：补 nonce / birthDate / seed 三拼（bd:wallClockSec:nonce）
 *  2. journal 旧结构：补 parentIds / provenance / 完整 mental 快照
 *  3. state.active 重复 id 去重（e20）
 *  4. consistencyCheck 多周口径：只比当前周，旧周做单向存在提示
 * ★ 不自动改数据：必须显式 --apply。备份 .bak-update，--revert 精确还原。
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const A = process.argv.slice(2);
const APPLY = A.includes('--apply'), REVERT = A.includes('--revert');
/* v0.8.2 */ const STAMP82 = 'v0.8.0-migrated';
/* v0.8.3 */
// 8.2 那个锁文件只有消费端、main.js 无创建点 → 形同虚设。
// 改 heartbeat：落在 DATA_DIR、30s 自然过期、崩溃不残留；定位是友好提示，
// 数据正确性由 STAMP82 + memory.save() 合并守卫独立兜住。
const DD81 = require('../brain/dataDir');
let ROOT;
try { ROOT = DD81.resolveDataDir(); }
catch (e) { console.error('[migrate] ' + e.message); process.exit(1); }
/* v0.8.3 */
const HB83 = require('../brain/heartbeat');
if (APPLY) {
  const alive = HB83.inspect(ROOT, { now: Date.now() });
  if (alive.alive) {
    console.error('[migrate] 桌宠正在运行（' + alive.reason + '）：请先完全退出桌宠，再执行 --apply。');
    console.error('  heartbeat：' + HB83.fileOf(ROOT));
    process.exit(1);
  }
}
/* v0.8.1 */
const CANDIDATES = [
  ['persona', path.join(ROOT, 'persona.json')],
  ['state', path.join(ROOT, '记忆库/state.json')]
];
function locate(kind) {
  for (const [k, p] of CANDIDATES) if (k === kind && fs.existsSync(p)) return p;
  console.error('[migrate] 缺少必需文件：' + kind + ' → ' + CANDIDATES.filter((c) => c[0] === kind).map((c) => c[1]).join(' | '));
  process.exit(1);
}
function bak(p) { return p + '.bak-update'; }

function report() {
  const out = [];
  const pp = locate('persona'), sp = locate('state');
  out.push('MIGRATION REPORT v0.8.0  mode=' + (REVERT ? 'revert' : APPLY ? 'apply' : 'dry-run'));
  if (REVERT) {
    for (const p of [pp, sp].filter(Boolean)) {
      if (fs.existsSync(bak(p))) { fs.copyFileSync(bak(p), p); out.push('  REVERT OK ' + p); }
      else out.push('  REVERT SKIP(no backup) ' + p);
    }
    console.log(out.join('\n')); return;
  }
  if (pp) {
    const d = JSON.parse(fs.readFileSync(pp, 'utf8'));
    const o = d.origin || {};
    const need = !o.nonce || !(d.identity && d.identity.birthDate) || String(o.seed || '') === String(d.identity && d.identity.name || '');
    out.push('  persona: ' + (need ? 'NEEDS MIGRATION' : 'ok') +
      '  seed=' + JSON.stringify(o.seed) + ' nonce=' + (o.nonce ? 'yes' : 'MISSING') +
      ' birthDate=' + (d.identity && d.identity.birthDate ? 'yes' : 'MISSING'));
    if (need && APPLY) {
      if (!fs.existsSync(bak(pp))) fs.copyFileSync(pp, bak(pp));
      const nonce = (o.nonce || crypto.randomBytes(4).toString('hex'));
      const bd = (d.identity && d.identity.birthDate) || '1998-08-16';
      const sec = Math.floor(Date.now() / 1000);
      d.identity = Object.assign({}, d.identity, { birthDate: bd });
      d.origin = Object.assign({}, o, { nonce, birthDate: bd, seed: bd + ':' + sec + ':' + nonce,
        poolMode: 'rootFrozen+derived' });
      fs.writeFileSync(pp, JSON.stringify(d, null, 2));
      out.push('    -> applied (backup ' + bak(pp) + ')');
    }
    out.push('  P0-1 persona 旧档案: ' + (need ? '待迁移' : '已合规'));
  } else out.push('  persona: NOT FOUND（包内无法独立复跑，属预期）');

  if (sp) {
    const d = JSON.parse(fs.readFileSync(sp, 'utf8'));
    const active = Array.isArray(d.active) ? d.active : [];
    const seen = new Set(), dup = [];
    for (const e of active) { if (seen.has(e.id)) dup.push(e.id); seen.add(e.id); }
    const oldJournal = active.filter((e) => e.source === 'journal' && !(e.meta && e.meta.parentIds));
    out.push('  state: active=' + active.length + ' dupIds=' + JSON.stringify(dup.slice(0, 8)) +
      ' journalMissingLineage=' + oldJournal.length);
    if (APPLY && (dup.length || oldJournal.length)) {
      if (!fs.existsSync(bak(sp))) fs.copyFileSync(sp, bak(sp));
      const dedup = []; const s2 = new Set();
      for (const e of active) { if (!s2.has(e.id)) { s2.add(e.id); dedup.push(e); } }
      for (const e of dedup) {
        if (e.source === 'journal' && !(e.meta && e.meta.parentIds)) {
          e.meta = Object.assign({}, e.meta, { parentIds: [], provenance: 'migrated-v0.8.0',
            mental: Object.assign({ valence: 0, arousal: 0.3, label: '平静', intensity: 0,
              kind: 'topic', origin: 'baseline', expressed: false }, e.meta && e.meta.mental) });
        }
      }
      d.active = dedup;
      /* v0.8.2 */
      d.meta = Object.assign({}, d.meta, { migrationStamp: STAMP82, migratedAt: Date.now() });
      fs.writeFileSync(sp, JSON.stringify(d, null, 2));
      out.push('    -> applied dedup=' + dup.length + ' journal=' + oldJournal.length);
    }
    out.push('  P0-2 journal 血缘: ' + (oldJournal.length ? '待迁移 ' + oldJournal.length + ' 条' : '已合规'));
    out.push('  P0-3 e20 重复: ' + (dup.length ? '待去重 ' + dup.length + ' 条' : '已合规'));
    out.push('  P0-4 consistencyCheck 多周口径: 由 check-update --deployed 静态断言（本脚本只报数据面）');
  } else out.push('  state: NOT FOUND（包内无法独立复跑，属预期）');
  out.push('  P0-5 过时断言: 由 tools/verify-update.js 覆盖');
  out.push('');
  out.push(APPLY ? 'APPLIED' : 'DRY-RUN：未写任何数据；确认后加 --apply');
  console.log(out.join('\n'));
}
report();
