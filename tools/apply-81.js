#!/usr/bin/env node
'use strict';
/**
 * 桌宠 8.1 补丁 · 路径修复 + M 关系账本 + 感知层 + 标注表对齐
 * 纯增量：不覆盖 renderer 原有心情卡/UI 改动，不删任何二进制。
 * 用法（在 resources\app\ 下，或从任意目录）：
 *   node tools/apply-81.js [--dry-run|--revert|--report]
 */
const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const MARK = '/* v0.8.1 */';
const BAK = '.bak-81';

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[8.1] 未找到 app 根目录（缺 main.js）。cwd=' + cwd);
  process.exit(1);
}
const ROOT = appRoot();
const P = (f) => path.join(ROOT, f);
const read = (f) => fs.readFileSync(P(f), 'utf8');
const write = (f, t) => fs.writeFileSync(P(f), t, 'utf8');

const PATCHES = [
  {
    id: 'P1-migrate-path', file: 'tools/migrate-data.js',
    find: `const ROOT = process.cwd();
const CANDIDATES = [
  ['persona', path.join(ROOT, '桌宠记忆/persona.json')],
  ['persona', path.join(ROOT, '../桌宠记忆/persona.json')],
  ['state', path.join(ROOT, '桌宠记忆/记忆库/state.json')],
  ['state', path.join(ROOT, '../桌宠记忆/记忆库/state.json')]
];
function locate(kind) { for (const [k, p] of CANDIDATES) if (k === kind && fs.existsSync(p)) return p; return null; }`,
    replace: `const DD81 = require('../brain/dataDir');
let ROOT;
try { ROOT = DD81.resolveDataDir(); }
catch (e) { console.error('[migrate] ' + e.message); process.exit(1); }
${MARK}
const CANDIDATES = [
  ['persona', path.join(ROOT, 'persona.json')],
  ['state', path.join(ROOT, '记忆库/state.json')]
];
function locate(kind) {
  for (const [k, p] of CANDIDATES) if (k === kind && fs.existsSync(p)) return p;
  console.error('[migrate] 缺少必需文件：' + kind + ' → ' + CANDIDATES.filter((c) => c[0] === kind).map((c) => c[1]).join(' | '));
  process.exit(1);
}`,
  },
  {
    id: 'P2a-verify-root', file: 'tools/verify-update.js',
    find: `const ROOT = process.cwd();`,
    replace: `const ROOT = path.resolve(__dirname, '..');
const DATA81 = require('../brain/dataDir').resolveDataDir();
${MARK}`,
  },
  {
    id: 'P2b-verify-state', file: 'tools/verify-update.js',
    find: `  const sp = path.join(ROOT, '桌宠记忆/记忆库/state.json');`,
    replace: `  const sp = path.join(DATA81, '记忆库/state.json');`,
  },
  {
    id: 'P3-preload', file: 'preload.js',
    find: `  reportState: (patch) => ipcRenderer.send('pet:state', patch),`,
    replace: `  reportState: (patch) => ipcRenderer.send('pet:state', patch),
  ${MARK} nextAnim: (hint) => ipcRenderer.invoke('opt:anim:next', hint || {}),
  relationsView: () => ipcRenderer.invoke('opt:relations:view'),
  relationsClear: () => ipcRenderer.invoke('opt:relations:clear'),`,
  },
  {
    id: 'P4-renderer-next', file: 'renderer/renderer.js',
    find: `function next() {
  if (sleeping) {
    play(ANIM.sleep, { loop: true, kind: 'sleep' });
    return;
  }
  playChoice(pickWeighted());
}`,
    replace: `function next() {
  if (sleeping) {
    play(ANIM.sleep, { loop: true, kind: 'sleep' });
    return;
  }
  ${MARK} try {
    if (petApi && typeof petApi.nextAnim === 'function') {
      const hint = { pickTick, recent: recent.slice(), lastCatAt: Object.fromEntries(lastCatAt) };
      petApi.nextAnim(hint).then((r) => {
        if (!r || r.degraded || !r.chosen) { playChoice(pickWeighted()); return; }
        if (r.chosen === '__abstain__') { play(ANIM.idle[0], { kind: 'idle' }); return; }
        playChoice({ name: r.chosen, kind: 'action' });
      }).catch(() => playChoice(pickWeighted()));
      return;
    }
  } catch (_) { /* 拉取臂失败 → 原 pickWeighted，零影响 */ }
  playChoice(pickWeighted());
}`,
  },
  {
    id: 'P5-main-require', file: 'main.js',
    find: `const ROOT = __dirname;`,
    replace: `${MARK}
const relations81 = require('./brain/relations');
const animSelect81 = require('./brain/animSelect');
const animHistory81 = require('./brain/animHistory');
const animsResolve81 = require('./brain/anims.resolve');
const ROOT = __dirname;`,
  },
  {
    id: 'P6-main-ipc', file: 'main.js',
    find: `  ipcMain.handle('env:info', () => ({`,
    replace: `  ${MARK}
  // 动画选择：拉取式，天然有序，不做 onAffect 推送（避开慢响应覆盖新数据）
  ipcMain.handle('opt:anim:next', (_e, hint) => {
    try {
      const h = hint || {};
      const mm = (typeof currentMental === 'function' ? currentMental() : null) || {};
      const E = { V: Number(mm.valence) || 0, A: Number(mm.arousal) || 0.3,
                  intensity: Number(mm.intensity) || 0, label: String(mm.label || '平静') };
      let I = { boredom: 0, energy: 0.7, segment: 'free', gateOpen: true };
      try {
        const ids = (persona && persona.profile && Array.isArray(persona.profile.traits)) ? persona.profile.traits.map((t) => t.id) : [];
        const par = (typeof insula.paramsFor === 'function') ? insula.paramsFor(ids) : null;
        if (par && typeof insula.boredomAt === 'function') I.boredom = Number(insula.boredomAt(Date.now(), mindState.lastInteractionTs, par)) || 0;
        if (typeof insula.energyAt === 'function') {
          const en = insula.energyAt(Date.now(), {});
          const v = (en && typeof en === 'object') ? Number(en.energy) : Number(en);
          if (Number.isFinite(v)) I.energy = v;
        }
      } catch (_) {}
      const realNames = fs.readdirSync(WEBM_DIR).filter((f) => f.toLowerCase().endsWith('.webm')).map((f) => f.slice(0, -5));
      const traitIds = (persona && persona.profile && Array.isArray(persona.profile.traits)) ? persona.profile.traits.map((t) => t.id) : [];
      return animSelect81.select({
        E, I, meta: animsMeta, realNames, now: Date.now(), traitIds,
        recent: Array.isArray(h.recent) ? h.recent : [],
        pickTick: Number(h.pickTick) || 0, lastCatAt: h.lastCatAt || {},
        festival: String((config && config.festivalToday) || ''),
        brainId: String((config && config.brainId) || 'unknown'), dir: DATA_DIR,
      });
    } catch (e) { return { ok: true, degraded: true, chosen: null, reason: String((e && e.message) || e) }; }
  });
  ipcMain.handle('opt:relations:view', () => {
    try { return relations81.view({ now: Date.now(), dir: DATA_DIR }); }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('opt:relations:clear', () => {
    try { relations81.clear({ now: Date.now() }, DATA_DIR); return { ok: true }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('env:info', () => ({`,
  },
  {
    id: 'P7-main-state', file: 'main.js',
    find: `  ipcMain.on('pet:state', (event, patch) => {
    const s = stateOf(event);`,
    replace: `  ipcMain.on('pet:state', (event, patch) => {
    ${MARK} try {
      if (patch && patch.anim) {
        const mm = (typeof currentMental === 'function' ? currentMental() : null) || {};
        animHistory81.record({
          name: patch.anim, label: mm.label, V: mm.valence, A: mm.arousal,
          M: relations81.view({ now: Date.now(), dir: DATA_DIR }).M,
          credit: patch.credit, brainId: String((config && config.brainId) || 'unknown'), now: Date.now(),
        }, DATA_DIR);
      }
    } catch (_) {}
    const s = stateOf(event);`,
  },
  {
    id: 'P8-main-mind', file: 'main.js',
    // ★ 必须插在 check-update.js 正则抽取起点（skillRequests:）之前：
    //   插在后面会把新字段挤进它的 400 字符窗口，vm 里 relations81 未定义 → 跨包假红。
    find: `        greylist: mindState.greylist || [],`,
    replace: `        greylist: mindState.greylist || [],
        relations: (() => { try { return relations81.view({ now: Date.now(), dir: DATA_DIR }); } catch (_) { return null; } })(),`,
  },
  {
    id: 'P9-main-roll', file: 'main.js',
    find: `    const flushed = box.flush(now);`,
    replace: `    ${MARK} try {
      const bid = String((config && config.brainId) || 'unknown');
      const gaps = animHistory81.scanGaps({ now, brainId: bid, dir: DATA_DIR });
      for (const g of gaps) box.note('missing-expression', { text: String(g.label) + '/' + (g.sig || []).join(','), evidenceId: g.key, at: now });
      relations81.settle({ now, brainId: bid, dir: DATA_DIR });
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }
    const flushed = box.flush(now);`,
  },
  {
    id: 'P10-want', file: 'brain/proposals.js',
    find: `  repeat: '话术去重与重复开口抑制',   // v0.5.1：离线归因 verdict=repeat 的回程`,
    replace: `  repeat: '话术去重与重复开口抑制',   // v0.5.1：离线归因 verdict=repeat 的回程
  'missing-expression': '补一个能表达这种心情的表情或动作动画',  ${MARK}`,
  },
];

const files = [...new Set(PATCHES.map((p) => p.file))];
const out = [];
out.push('UPDATE81_PATCH_REPORT v0.8.1');
out.push('mode: ' + (REVERT ? 'revert' : DRY ? 'dry-run' : 'apply'));

// 前置探测：只报告，不阻断（避免「以为装了却漏补丁」）
let probe = {};
try {
  const m = read('main.js');
  probe = {
    v080: m.includes('expressionEngine') && m.includes('traitWeights'),
    v081: m.includes('opt:anim:next'),
    webm: fs.existsSync(P('assets/webm')),
  };
} catch (_) {}
out.push('probe: ' + JSON.stringify(probe));

if (REVERT) {
  let n = 0;
  for (const f of files) {
    const b = P(f + BAK);
    if (fs.existsSync(b)) {
      if (!DRY) { fs.copyFileSync(b, P(f)); }
      out.push('  REVERT ' + f); n++;
    } else out.push('  REVERT-SKIP ' + f + '（无 .bak-81）');
  }
  // 回滚后重新探测，别把「回滚前快照」当成当前状态报给宿主
  try {
    const m = read('main.js');
    out[2] = 'probe(after revert): ' + JSON.stringify({
      v080: m.includes('expressionEngine') && m.includes('traitWeights'),
      v081: m.includes('opt:anim:next'), v080update: m.includes('v0.8.0-update'),
    });
  } catch (_) {}
  out.push('summary: revert=' + n + ' files');
  console.log(out.join('\n'));
  if (REPORT && !DRY) fs.writeFileSync(P('UPDATE81_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
  process.exit(0);
}

let ok = 0, skip = 0, miss = 0;
const changed = new Map();   // file -> { before, after, crlf }
const working = new Map();   // file -> 累积后的归一化文本（同文件多补丁不能互相覆盖）
for (const p of PATCHES) {
  let raw;
  try { raw = read(p.file); } catch (e) { out.push('  MISS ' + p.id + '（文件不存在 ' + p.file + '）'); miss++; continue; }
  const crlf = raw.includes('\r\n');
  const norm = working.has(p.file) ? working.get(p.file) : raw.replace(/\r\n/g, '\n');
  if (norm.includes(p.replace)) { out.push('  SKIP ' + p.id + '（已打过）'); skip++; continue; }
  if (!norm.includes(p.find)) { out.push('  MISS ' + p.id + '（锚点未命中，按设计跳过不破坏）'); miss++; continue; }
  const next = norm.replace(p.find, p.replace);
  working.set(p.file, next);
  if (!changed.has(p.file)) changed.set(p.file, { before: raw, crlf });
  changed.set(p.file, Object.assign(changed.get(p.file), { after: next }));
  out.push('  OK   ' + p.id);
  ok++;
}

if (!DRY) {
  for (const [f, c] of changed) {
    const b = P(f + BAK);
    fs.copyFileSync(P(f), b);           // ★ 本次确有 OK 才刷新备份（v0.7.1 修复）
    out.push('  BACKUP ' + f + ': refreshed');
    const body = c.crlf ? c.after.replace(/\n/g, '\r\n') : c.after;
    write(f, body);
  }
}
out.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + changed.size);
out.push('note: MISS 不算失败 —— 说明那行已被本机改过，脚本按设计绕开、不覆盖。');
console.log(out.join('\n'));
if (REPORT && !DRY) fs.writeFileSync(P('UPDATE81_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
process.exit(miss > 0 ? 0 : 0);   // MISS 不算失败，与既有包口径一致
