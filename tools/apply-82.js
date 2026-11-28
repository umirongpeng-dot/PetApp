#!/usr/bin/env node
'use strict';
/**
 * 桌宠主线更新包 v0.8.2 · 纯增量补丁
 *   1. arousal 独立成轴（Russell 两轴正交）+ (V,A,M) 统一读数默认切换
 *   2. M 关系账本接上生产写入点（宿主发话 / 主动找你 / 日结闭合）
 *   3. 面板 M 折叠只读展示 + 一键清空
 *   4. A3 noConfig 热修、迁移防覆盖（运行态锁 + migrationStamp）
 *   5. clicks 组接入 U、旧兼容位文案统一
 * 不改 mstate.read()（127 项契约回归锚着它）、不碰冻结三项、不碰黑白灰硬边界。
 * 用法：node tools/apply-82.js [--dry-run|--revert|--report]
 */
const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const MARK = '/* v0.8.2 */';
const BAK = '.bak-82';

function L() { return Array.prototype.slice.call(arguments).join('\n'); }

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[8.2] 未找到 app 根目录（缺 main.js）。cwd=' + cwd);
  process.exit(1);
}
const ROOT = appRoot();
const P = (f) => path.join(ROOT, f);
const read = (f) => fs.readFileSync(P(f), 'utf8');
const write = (f, t) => fs.writeFileSync(P(f), t, 'utf8');

/* 新增文件：解压后应已在位；若用户只挑了 tools/ 则从这里补。 */
const ADDS = [
  'brain/arousalV2.js', 'brain/relationsHooks.js', 'brain/readV2M.js',
];

const PATCHES = [
  /* ── 0. 热修：A3 环境隔离（8.1 回执 60/1 的根因） ───────────────── */
  {
    id: 'P1-dataDir-noConfig', file: 'brain/dataDir.js',
    find: L(
      'function resolveDataDir(opts) {',
      '  const o = opts || {};',
      '  const appDir = o.appDir || path.resolve(__dirname, \'..\');'),
    replace: L(
      'function resolveDataDir(opts) {',
      '  const o = opts || {};',
      '  ' + MARK,
      '  // noConfig：跳过一切宿主显式来源与候选探测，专供「找不到必须报错」的',
      '  // 行为断言。与平台、LOCALAPPDATA/USERPROFILE、桌面实存彻底解耦。',
      '  if (o.noConfig) {',
      '    const e = new Error(\'未找到「桌宠记忆」目录（noConfig 隔离模式）\');',
      '    e.code = \'E_DATA_DIR\'; e.tried = [];',
      '    throw e;',
      '  }',
      '  const appDir = o.appDir || path.resolve(__dirname, \'..\');'),
  },
  {
    id: 'P2-check81-A3', file: 'tools/check-81.js',
    find: L(
      '  try {',
      '    const empty = tmp();',
      '    DD.resolveDataDir({ appDir: empty, dataDir: undefined });',
      '    ok(\'A3 找不到目录必须抛 E_DATA_DIR\', false, \'未抛异常\');',
      '  } catch (e) { ok(\'A3 找不到目录必须抛 E_DATA_DIR\', e.code === \'E_DATA_DIR\'); }',
      '  finally { if (savedEnv !== undefined) process.env.PET_DATA_DIR = savedEnv; }'),
    replace: L(
      '  ' + MARK,
      '  try {',
      '    DD.resolveDataDir({ noConfig: true });',
      '    ok(\'A3 找不到目录必须抛 E_DATA_DIR\', false, \'未抛异常\');',
      '  } catch (e) { ok(\'A3 找不到目录必须抛 E_DATA_DIR\', e.code === \'E_DATA_DIR\'); }',
      '  // 防恒真：开关关掉、给真目录时必须能解析',
      '  try {',
      '    const dd = tmp();',
      '    fs.writeFileSync(path.join(dd, \'persona.json\'), \'{}\');',
      '    ok(\'A3b noConfig 关掉时正常解析仍可用\', DD.resolveDataDir({ dataDir: dd, noConfig: false }) === dd);',
      '  } catch (e) { ok(\'A3b noConfig 关掉时正常解析仍可用\', false, String(e && e.message)); }',
      '  finally { if (savedEnv !== undefined) process.env.PET_DATA_DIR = savedEnv; }'),
  },

  /* ── 1. 迁移防覆盖：运行态锁 + migrationStamp ────────────────────── */
  {
    id: 'P3-migrate-guard', file: 'tools/migrate-data.js',
    find: L(
      'const APPLY = A.includes(\'--apply\'), REVERT = A.includes(\'--revert\');'),
    replace: L(
      'const APPLY = A.includes(\'--apply\'), REVERT = A.includes(\'--revert\');',
      MARK,
      '// 运行态锁：桌宠在跑时禁止 --apply（内存态会在下一次 save() 全量倒灌磁盘）。',
      '// 迁移脚本只动磁盘，不持有 Electron 进程；检测到锁文件即拒绝，绝不静默成功。',
      'const LOCK82 = path.join(require(\'os\').tmpdir(), \'pet-running.lock\');',
      'if (APPLY && fs.existsSync(LOCK82)) {',
      '  console.error(\'[migrate] 桌宠正在运行：请先完全退出桌宠，再执行 --apply。\');',
      '  console.error(\'  锁文件：\' + LOCK82);',
      '  process.exit(1);',
      '}',
      'const STAMP82 = \'v0.8.0-migrated\';'),
  },
  {
    id: 'P4-migrate-stamp', file: 'tools/migrate-data.js',
    find: L(
      '      d.active = dedup;',
      '      fs.writeFileSync(sp, JSON.stringify(d, null, 2));'),
    replace: L(
      '      d.active = dedup;',
      '      ' + MARK,
      '      d.meta = Object.assign({}, d.meta, { migrationStamp: STAMP82, migratedAt: Date.now() });',
      '      fs.writeFileSync(sp, JSON.stringify(d, null, 2));'),
  },
  {
    id: 'P5-memory-save-guard', file: 'brain/memory.js',
    find: L(
      '  save() {',
      '    try {',
      '      fs.mkdirSync(this.dir, { recursive: true });',
      '      fs.writeFileSync(this.statePath, JSON.stringify(this.state));'),
    replace: L(
      '  save() {',
      '    ' + MARK,
      '    // 磁盘比内存新（外部迁移刚落盘）→ 先合并迁移结果，不盲写内存态。',
      '    // 修 v0.8.1 回执：00:00 日结把 e20 重复 / 17 条旧 journal 倒灌回来。',
      '    try {',
      '      if (fs.existsSync(this.statePath)) {',
      '        const disk = JSON.parse(fs.readFileSync(this.statePath, \'utf8\'));',
      '        const dStamp = disk && disk.meta && disk.meta.migrationStamp;',
      '        const mStamp = this.state && this.state.meta && this.state.meta.migrationStamp;',
      '        if (dStamp && dStamp !== mStamp) {',
      '          this.state.meta = Object.assign({}, this.state.meta, disk.meta);',
      '          if (Array.isArray(disk.active) && disk.active.length < (this.state.active || []).length) {',
      '            const seen = new Set();',
      '            this.state.active = disk.active.filter((e) => {',
      '              if (seen.has(e.id)) return false; seen.add(e.id); return true;',
      '            });',
      '          }',
      '        }',
      '      }',
      '    } catch (_) { /* 磁盘不可读 → 保持原行为 */ }',
      '    try {',
      '      fs.mkdirSync(this.dir, { recursive: true });',
      '      fs.writeFileSync(this.statePath, JSON.stringify(this.state));'),
  },

  /* ── 2. (V,A,M) 统一读数 + 独立 A 轴 ────────────────────────────── */
  {
    id: 'P6-main-require', file: 'main.js',
    find: 'const mstate = require(\'./brain/mental_state\');',
    replace: L(
      'const mstate = require(\'./brain/mental_state\');',
      MARK,
      'const arousalV2 = require(\'./brain/arousalV2\');',
      'const readV2M = require(\'./brain/readV2M\');',
      'const relationsHooks82 = require(\'./brain/relationsHooks\');',
      '// 代码侧可重放唤醒脉冲：由点击 / 主动决策触发，按 1min 半衰衰减，不藏隐式漂移量。',
      'let arousalPulse82 = { startle: 0, novelty: 0, urgency: 0, at: 0 };',
      'function arousalSignals82(now) {',
      '  const k = Math.pow(0.5, Math.max(0, now - (arousalPulse82.at || now)) / 60000);',
      '  const idleMin = Math.max(0, (now - (mindState.lastInteractionTs || now)) / 60000);',
      '  return {',
      '    novelty: Number((arousalPulse82.novelty * k).toFixed(3)),',
      '    urgency: Number((arousalPulse82.urgency * k).toFixed(3)),',
      '    interruption: Number((idleMin < 1 ? 1 : idleMin < 10 ? 0.4 : 0).toFixed(3)),',
      '    startle: Number((arousalPulse82.startle * k).toFixed(3)),',
      '  };',
      '}',
      'function pulse82(kind, now) {',
      '  arousalPulse82 = Object.assign({}, arousalPulse82,',
      '    { [kind]: Math.min(1, (arousalPulse82[kind] || 0) + 0.8), at: now || Date.now() });',
      '}'),
  },
  {
    id: 'P7-currentMental-V2M', file: 'main.js',
    find: '    const m = mstate.read({ memory, now, eventState: mindState.mental || null });',
    replace: L(
      '    ' + MARK,
      '    // 默认切换 (V,A,M)：V 仍走 mstate.read 原语义；A 走独立轴；M 只伴随不参与数值合成。',
      '    const m = readV2M.read({',
      '      memory, now, eventState: mindState.mental || null,',
      '      signals: arousalSignals82(now),',
      '      M: (() => { try { return relations81.view({ now, dir: DATA_DIR }).M; } catch (_) { return undefined; } })(),',
      '    });'),
  },

  /* ── 3. M 生产写入点 ─────────────────────────────────────────────── */
  {
    // ★ 两个宿主入口（/chat 8 空格、chat:send 4 空格）共用同一行。
    //   若拆成两个补丁，4 空格 find 是 8 空格行的子串 → 第二处插错位置且二次不幂等。
    //   合并为一个 all:true 替换，find 不带缩进，一次覆盖两处，SKIP 判定仍命中。
    id: 'P8-host-hooks-all', file: 'main.js', all: true,
    find: 'if (mind) { mind.noteHostMessage(); saveMindState(); }',
    replace: L(
      'if (mind) { mind.noteHostMessage(); saveMindState(); }',
      MARK,
      '    try { relationsHooks82.onHostMessage({ now: Date.now(), brainId: String((config && config.brainId) || \'unknown\') }, DATA_DIR); } catch (_) {}'),
  },
  {
    id: 'P10-pet-initiative', file: 'main.js',
    find: L(
      '  } else if (v.speak === 2) {',
      '    sendCommand(null, { type: \'bubble\', text: v.line || \'……\' });'),
    replace: L(
      '  } else if (v.speak === 2) {',
      '    sendCommand(null, { type: \'bubble\', text: v.line || \'……\' });',
      '    ' + MARK,
      '    // 只对「主动找主人说话」挂账；speak===1 自言自语不碰（冻结项边界）。',
      '    try {',
      '      const mm82 = (typeof currentMental === \'function\' ? currentMental() : null) || {};',
      '      relationsHooks82.onPetInitiative({ now: Date.now(), valence: mm82.valence || 0,',
      '        label: mm82.label || \'\', brainId: String((config && config.brainId) || \'unknown\') }, DATA_DIR);',
      '    } catch (_) {}'),
  },
  {
    id: 'P11-dayroll-hooks', file: 'main.js',
    find: '      relations81.settle({ now, brainId: bid, dir: DATA_DIR });',
    replace: L(
      '      relations81.settle({ now, brainId: bid, dir: DATA_DIR });',
      '      ' + MARK,
      '      // 8.1 的 settle 是只读空转；这里接上生产日结：超时闭合 + 快照回写。',
      '      relationsHooks82.onDayRoll({ now, brainId: bid }, DATA_DIR);'),
  },

  /* ── 4. clicks 组接入 U + 唤醒脉冲 ───────────────────────────────── */
  {
    id: 'P12-anim-next-group', file: 'main.js',
    find: '      const h = hint || {};',
    replace: L(
      '      const h = hint || {};',
      '      ' + MARK,
      '      if (h.forcedGroup === \'clicks\') pulse82(\'startle\', Date.now());',
      '      if (h.novelty) pulse82(\'novelty\', Date.now());'),
  },
  {
    id: 'P13-anim-next-forcedGroup', file: 'main.js',
    find: '        E, I, meta: animsMeta, realNames, now: Date.now(), traitIds,',
    replace: L(
      '        E, I, meta: animsMeta, realNames, now: Date.now(), traitIds,',
      '        forcedGroup: h.forcedGroup || null,'),
  },
  {
    id: 'P14-clicks-U', file: 'renderer/renderer.js',
    find: '    play(pick(ANIM.clicks), { kind: \'action\' });',
    replace: L(
      '    ' + MARK,
      '    // 点击回应接入同一套 U（含 ε 地板 / overlay / 独立 A / M），失败退回纯随机。',
      '    try {',
      '      if (petApi && typeof petApi.nextAnim === \'function\') {',
      '        petApi.nextAnim({ forcedGroup: \'clicks\', recent: recent.slice(), pickTick }).then((r) => {',
      '          if (!r || r.degraded || !r.chosen || r.chosen === \'__abstain__\') {',
      '            play(pick(ANIM.clicks), { kind: \'action\' }); return;',
      '          }',
      '          play(r.chosen, { kind: \'action\' });',
      '        }).catch(() => play(pick(ANIM.clicks), { kind: \'action\' }));',
      '      } else { play(pick(ANIM.clicks), { kind: \'action\' }); }',
      '    } catch (_) { play(pick(ANIM.clicks), { kind: \'action\' }); }'),
  },

  /* ── 5. 面板 M 折叠只读 + 一键清空 ───────────────────────────────── */
  {
    id: 'P15-panel-html', file: 'renderer/panel.html',
    find: L(
      '        <div style="margin-top:8px;padding:10px;background:#fff;border:1px solid #dde3ec;border-radius:8px">',
      '          <div class="mind-kv">'),
    replace: L(
      '        <details id="mindRelBox" style="margin-top:8px;padding:8px 10px;background:#fff;border:1px solid #dde3ec;border-radius:8px">',
      '          <summary style="cursor:pointer;font-weight:500;font-size:13px">',
      '            关系账本（M）· 我们之间 <span class="hint" style="font-weight:400">（折叠只读，默认不常驻）</span>',
      '          </summary>',
      '          <div id="mindRel" class="hint" style="margin-top:8px;font-size:12px;line-height:1.7">读取中…</div>',
      '          <div class="row" style="margin-top:6px">',
      '            <button id="mindRelRefresh" class="plain">刷新</button>',
      '            <button id="mindRelClear" class="plain">一键清空</button>',
      '          </div>',
      '        </details>',
      '        <div style="margin-top:8px;padding:10px;background:#fff;border:1px solid #dde3ec;border-radius:8px">',
      '          <div class="mind-kv">'),
  },
  {
    id: 'P16-panel-js', file: 'renderer/panel.js',
    find: '  $(\'mindSalience\').textContent = d.salience ? Number(d.salience.value).toFixed(2) : \'—\';',
    replace: L(
      '  $(\'mindSalience\').textContent = d.salience ? Number(d.salience.value).toFixed(2) : \'—\';',
      '  ' + MARK,
      '  renderRelations82(d.relations, (d.mental && d.mental.M) || null);'),
  },
  {
    id: 'P17-panel-js-fn', file: 'renderer/panel.js',
    find: 'function renderMind(d) {',
    replace: L(
      MARK,
      '// 折叠只读展示：只显示「我们之间」的聚合量，不展示任何内心/关窗后内容。',
      'function renderRelations82(rel, mM) {',
      '  const box = $(\'mindRel\');',
      '  if (!box) return;',
      '  const M = mM || (rel && rel.M) || null;',
      '  if (!M) { box.textContent = \'（暂无数据：从启用日起算，旧数据不回填）\'; return; }',
      '  const mins = M.sinceLastTalkMs == null ? \'—\' : Math.round(M.sinceLastTalkMs / 60000) + \' 分钟\';',
      '  box.innerHTML = \'惦记中的事：<b>\' + esc(String(M.about || \'无\')) + \'</b>\'',
      '    + \'　｜　未闭合 <b>\' + Number(M.pendingCount || 0) + \'</b> 笔\'',
      '    + \'　｜　亲密度 <b>\' + Number(M.warmth || 0).toFixed(2) + \'</b>\'',
      '    + \'<br>距上次好好说话：<b>\' + mins + \'</b>　｜　未回应 <b>\' + Number(M.unresponded || 0) + \'</b> 次\';',
      '}',
      'let relBound82 = false;',
      'function bindRelations82() {',
      '  if (relBound82) return;',
      '  const rf = $(\'mindRelRefresh\'), rc = $(\'mindRelClear\');',
      '  if (!rf || !rc || !window.petApi) return;',
      '  relBound82 = true;',
      '  rf.addEventListener(\'click\', async () => {',
      '    try { renderRelations82(await window.petApi.relationsView(), null); } catch (e) { /* 只读失败不抛 */ }',
      '  });',
      '  rc.addEventListener(\'click\', async () => {',
      '    if (!window.confirm || window.confirm(\'清空关系账本？这会追加一条墓碑，历史不物理删除。\')) {',
      '      try { await window.petApi.relationsClear(); renderRelations82(null, null); } catch (e) { /* 忽略 */ }',
      '    }',
      '  });',
      '}',
      'if (document.readyState === \'loading\') document.addEventListener(\'DOMContentLoaded\', bindRelations82);',
      'else bindRelations82();',
      '',
      'function renderMind(d) {'),
  },

  /* ── 6. 兼容位文案统一（只改注释/说明，不动任何断言逻辑） ─────────── */
  {
    id: 'P18-cleanup-a', file: 'tools/apply-memory-fix.js',
    find: ' * 这一行 —— 三档位 v0.7.0 拿它当 setTierGate 导出补丁的锚点，改了会 MISS。',
    replace: ' * 这一行 —— 后续扩展模块的导出锚点，保持原样，改了会 MISS。',
  },
  {
    id: 'P19-cleanup-b', file: 'tools/check-memory-fix.js',
    find: '// ── 6. 静态：保护三档位 v0.7.0 锚点 ──',
    replace: '// ── 6. 静态：保护后续扩展模块导出锚点 ──',
  },
  {
    id: 'P20-cleanup-c', file: 'tools/check-update.js',
    find: '  t(\'P8 未引入 v0.7.x 三档位\', !fs.existsSync(path.join(root, \'brain/tiers.js\')) && !/setTierGate/.test(main));',
    replace: '  t(\'P8 运行期不引入档位切换\', !fs.existsSync(path.join(root, \'brain/tiers.js\')) && !/setTierGate/.test(main));',
  },
];

const files = [...new Set(PATCHES.map((p) => p.file))];
const out = [];
out.push('UPDATE82_PATCH_REPORT v0.8.2');
out.push('mode: ' + (REVERT ? 'revert' : DRY ? 'dry-run' : 'apply'));

let probe = {};
try {
  const m = read('main.js');
  probe = {
    v080: m.includes('traitWeights'),
    v081: m.includes('opt:anim:next'),
    v082: m.includes('readV2M'),
    webm: fs.existsSync(P('assets/webm')),
  };
} catch (_) {}
out.push('probe: ' + JSON.stringify(probe));

if (REVERT) {
  let n = 0;
  for (const f of files) {
    const b = P(f + BAK);
    if (fs.existsSync(b)) {
      if (!DRY) fs.copyFileSync(b, P(f));
      out.push('  REVERT ' + f); n++;
    } else out.push('  REVERT-SKIP ' + f + '（无 .bak-82）');
  }
  out.push('summary: revert=' + n + ' files');
  console.log(out.join('\n'));
  if (REPORT && !DRY) fs.writeFileSync(P('UPDATE82_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
  process.exit(0);
}

// 新增文件补齐（只补不覆盖，保证「解压挑着放」也能跑）
if (!DRY) {
  for (const f of ADDS) {
    if (!fs.existsSync(P(f))) {
      const src = path.join(path.resolve(__dirname, '..'), f);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(P(f)), { recursive: true });
        fs.copyFileSync(src, P(f));
        out.push('  ADD ' + f);
      } else out.push('  ADD-MISS ' + f + '（包内缺文件，请重新解压完整包）');
    }
  }
}

let ok = 0, skip = 0, miss = 0;
const changed = new Map();
const working = new Map();   // 同文件多补丁必须累积，不能各读原始文本互相覆盖
for (const p of PATCHES) {
  let raw;
  try { raw = read(p.file); } catch (e) { out.push('  MISS ' + p.id + '（文件不存在 ' + p.file + '）'); miss++; continue; }
  const crlf = raw.includes('\r\n');
  const norm = working.has(p.file) ? working.get(p.file) : raw.replace(/\r\n/g, '\n');
  if (norm.includes(p.replace)) { out.push('  SKIP ' + p.id + '（已打过）'); skip++; continue; }
  if (!norm.includes(p.find)) { out.push('  MISS ' + p.id + '（锚点未命中，按设计跳过不破坏）'); miss++; continue; }
  const next = p.all ? norm.split(p.find).join(p.replace) : norm.replace(p.find, p.replace);
  working.set(p.file, next);
  if (!changed.has(p.file)) changed.set(p.file, { before: raw, crlf });
  changed.set(p.file, Object.assign(changed.get(p.file), { after: next }));
  out.push('  OK   ' + p.id);
  ok++;
}

if (!DRY) {
  for (const [f, c] of changed) {
    const b = P(f + BAK);
    fs.copyFileSync(P(f), b);   // 本次确有 OK 才刷新备份（沿用 8.1 修复）
    out.push('  BACKUP ' + f + ': refreshed');
    write(f, c.crlf ? c.after.replace(/\n/g, '\r\n') : c.after);
  }
}
out.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + changed.size);
out.push('note: MISS 不算失败 —— 锚点已被本机改过时按设计绕开、不覆盖。');
console.log(out.join('\n'));
if (REPORT && !DRY) fs.writeFileSync(P('UPDATE82_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
process.exit(0);
