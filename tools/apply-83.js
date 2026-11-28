#!/usr/bin/env node
'use strict';
/**
 * 桌宠主线更新包 v0.8.3 · 纯增量补丁
 *   1. 出厂/换脑生长：冻结基表 + 全库映射 + 矛盾图 + δ 赋权 + 派生 ε + 子情绪库
 *      + 资产台账（第一次让「模型贡献度」可观测）
 *   2. brainId 真正落盘（8.2 之前只有读没有写，全项目恒 unknown）
 *   3. heartbeat 运行态提示（替换 8.2 那个没人创建的 pet-running.lock）
 *   4. E2 换行为断言、M.about 口径统一、unknown 旧账无版本继承
 *   5. 兼容位注释清理收尾
 * 不改 readV2M / mstate.read / 冻结三项 / 黑白灰硬边界 / calls=0。
 * 用法：node tools/apply-83.js [--dry-run|--revert|--report]
 */
const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const MARK = '/* v0.8.3 */';
const BAK = '.bak-83';
const L = function () { return Array.prototype.slice.call(arguments).join('\n'); };

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[8.3] 未找到 app 根目录（缺 main.js）。cwd=' + cwd);
  process.exit(1);
}
const ROOT = appRoot();
const P = (f) => path.join(ROOT, f);
const read = (f) => fs.readFileSync(P(f), 'utf8');
const write = (f, t) => fs.writeFileSync(P(f), t, 'utf8');

const ADDS = ['brain/metaBase.js', 'brain/brainGrowth.js', 'brain/subEmotions.js', 'brain/heartbeat.js'];

const PATCHES = [
  /* ── 1. main.js 装配 ─────────────────────────────────────────────── */
  {
    id: 'P1-main-require', file: 'main.js',
    find: 'const derived = require(\'./brain/derived\');',
    replace: L(
      'const derived = require(\'./brain/derived\');',
      MARK,
      'const metaBase83 = require(\'./brain/metaBase\');',
      'const brainGrowth83 = require(\'./brain/brainGrowth\');',
      'const subEmotions83 = require(\'./brain/subEmotions\');',
      'const heartbeat83 = require(\'./brain/heartbeat\');'),
  },
  {
    // brainId 生成：8.2 之前 config.brainId 只有读没有写，所有账本恒 'unknown'。
    // 出厂时一次固化，带 createdAt + 模型签名；换模型由宿主触发 regrow 换新 id。
    id: 'P2-brainId', file: 'main.js',
    find: '  loadConfig();                 // 内部 setDataDir(config.dataDir)',
    replace: L(
      '  loadConfig();                 // 内部 setDataDir(config.dataDir)',
      '  ' + MARK,
      '  // 出厂一次固化 brainId。此前全项目只有读没有写 → 账本恒 unknown；',
      '  // 换脑由宿主触发 opt:brain:regrow，旧版本仍可按 brainId 重放。',
      '  if (!config.brainId) {',
      '    try {',
      '      const sig = [Date.now(), (config.chat && config.chat.model) || \'none\',',
      '        (personaSeed83() || \'seed\')].join(\'|\');',
      '      config.brainId = \'b_\' + require(\'crypto\').createHash(\'sha256\').update(sig).digest(\'hex\').slice(0, 12);',
      '      saveConfig();',
      '    } catch (_) { config.brainId = config.brainId || \'unknown\'; }',
      '  }',
      '  function personaSeed83() {',
      '    try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, \'persona.json\'), \'utf8\')).origin.seed; }',
      '    catch (_) { return null; }',
      '  }'),
  },
  {
    // heartbeat 独立 interval：scheduleTick 有 early return，不能挂在它里面。
    id: 'P3-heartbeat-tick', file: 'main.js',
    find: '  setTimeout(thinkTick, 15000);           // 启动后先跑一轮，UI 立刻有读数',
    replace: L(
      '  setTimeout(thinkTick, 15000);           // 启动后先跑一轮，UI 立刻有读数',
      '  ' + MARK,
      '  // 运行态提示（不是锁）：落在 DATA_DIR，30s 自然过期，崩溃不残留。',
      '  try { heartbeat83.touch(DATA_DIR, { brainId: String(config.brainId || \'unknown\') }); } catch (_) {}',
      '  setInterval(() => {',
      '    try { heartbeat83.touch(DATA_DIR, { brainId: String(config.brainId || \'unknown\') }); } catch (_) {}',
      '  }, 5000);'),
  },
  {
    // 出厂/换脑一次生长：宿主显式触发，不自动跑（避免启动阻塞 + 意外计费）。
    // 云端无真 4B 端点 → 默认 template 降级；五态逐条等同「什么都没发生」。
    id: 'P4-brain-ipc', file: 'main.js',
    find: '  ipcMain.handle(\'opt:relations:view\', () => {',
    replace: L(
      '  ' + MARK,
      '  ipcMain.handle(\'opt:brain:status\', () => {',
      '    try {',
      '      return { ok: true, brainId: String((config && config.brainId) || \'unknown\'),',
      '        growth: brainGrowth83.load(DATA_DIR),',
      '        ledger: brainGrowth83.assetLedger(DATA_DIR, ROOT),',
      '        note: \'云端无真 4B 端点时默认 template；真模型效果需本机确认\' };',
      '    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }',
      '  });',
      '  ipcMain.handle(\'opt:brain:regrow\', async (_e, o) => {',
      '    const x = (o && typeof o === \'object\') ? o : {};',
      '    const bid = String(x.brainId || (config && config.brainId) || \'unknown\');',
      '    const url = String(x.url || (config && config.petMemoryLLMUrl) || \'\');',
      '    try {',
      '      // 静态表出厂：冻结基表 + 全库映射 + 矛盾图（代码固化，运行期只读）。',
      '      const ids = (typeof TRAITS !== \'undefined\' && Array.isArray(TRAITS))',
      '        ? TRAITS.map((t) => (t && t.id) || t).filter(Boolean) : [];',
      '      metaBase83.writeAssets(DATA_DIR, ids, { now: Date.now(), brainId: bid, source: \'code\' });',
      '      subEmotions83.writeAssets(DATA_DIR, subEmotions83.TEMPLATE,',
      '        { now: Date.now(), brainId: bid, source: \'template\' });',
      '    } catch (_) { /* 静态表失败不影响生长表，逐条降级 */ }',
      '    const r = await brainGrowth83.regrow({',
      '      dir: DATA_DIR, enable: Boolean(x.enable), url, brainId: bid,',
      '      model: x.model, version: x.version, now: Date.now(),',
      '    });',
      '    return Object.assign({}, r, { ledger: brainGrowth83.assetLedger(DATA_DIR, ROOT) });',
      '  });',
      '  ipcMain.handle(\'opt:relations:view\', () => {'),
  },
  {
    id: 'P5-preload', file: 'preload.js',
    find: '  relationsClear: () => ipcRenderer.invoke(\'opt:relations:clear\'),',
    replace: L(
      '  relationsClear: () => ipcRenderer.invoke(\'opt:relations:clear\'),',
      '  ' + MARK + ' brainStatus: () => ipcRenderer.invoke(\'opt:brain:status\'),',
      '  brainRegrow: (o) => ipcRenderer.invoke(\'opt:brain:regrow\', o || {}),'),
  },

  /* ── 2. 运行态锁 → heartbeat（8.2 回执缺口） ─────────────────────── */
  {
    id: 'P6a-remove-lock', file: 'tools/migrate-data.js',
    find: L(
      '/* v0.8.2 */',
      '// 运行态锁：桌宠在跑时禁止 --apply（内存态会在下一次 save() 全量倒灌磁盘）。',
      '// 迁移脚本只动磁盘，不持有 Electron 进程；检测到锁文件即拒绝，绝不静默成功。',
      'const LOCK82 = path.join(require(\'os\').tmpdir(), \'pet-running.lock\');',
      'if (APPLY && fs.existsSync(LOCK82)) {',
      '  console.error(\'[migrate] 桌宠正在运行：请先完全退出桌宠，再执行 --apply。\');',
      '  console.error(\'  锁文件：\' + LOCK82);',
      '  process.exit(1);',
      '}',
      'const STAMP82 = \'v0.8.0-migrated\';'),
    replace: L(
      '/* v0.8.2 */ const STAMP82 = \'v0.8.0-migrated\';',
      MARK,
      '// 8.2 那个锁文件只有消费端、main.js 无创建点 → 形同虚设。',
      '// 改 heartbeat：落在 DATA_DIR、30s 自然过期、崩溃不残留；定位是友好提示，',
      '// 数据正确性由 STAMP82 + memory.save() 合并守卫独立兜住。'),
  },
  {
    // 必须插在 ROOT 解析之后（heartbeat 要用 DATA_DIR），不能放在文件头。
    id: 'P6b-heartbeat-check', file: 'tools/migrate-data.js',
    find: '/* v0.8.1 */\nconst CANDIDATES = [',
    replace: L(
      MARK,
      'const HB83 = require(\'../brain/heartbeat\');',
      'if (APPLY) {',
      '  const alive = HB83.inspect(ROOT, { now: Date.now() });',
      '  if (alive.alive) {',
      '    console.error(\'[migrate] 桌宠正在运行（\' + alive.reason + \'）：请先完全退出桌宠，再执行 --apply。\');',
      '    console.error(\'  heartbeat：\' + HB83.fileOf(ROOT));',
      '    process.exit(1);',
      '  }',
      '}',
      '/* v0.8.1 */',
      'const CANDIDATES = ['),
  },
  {
    // E2 从字符串断言换成真跑：8.2 测了分支没测接线，才让锁缺口混过验收。
    id: 'P7-check82-E2', file: 'tools/check-82.js',
    find: '  ok(\'E2 migrate --apply 有运行态锁拒绝\', /pet-running\\.lock/.test(mig) && /process\\.exit\\(1\\)/.test(mig));',
    replace: L(
      '  ' + MARK,
      '  // E2 行为断言：真跑 heartbeat（8.2 这里是字符串断言，锁没人创建却全绿）。',
      '  try {',
      '    const HB = require(path.join(ROOT, \'brain/heartbeat.js\'));',
      '    const hd = tmp();',
      '    HB.touch(hd, { pid: process.pid, at: Date.now(), brainId: \'b1\' });',
      '    ok(\'E2 活心跳必须判运行态（真跑）\', HB.inspect(hd, { now: Date.now() }).alive === true);',
      '    HB.touch(hd, { pid: process.pid, at: Date.now() - HB.TTL_MS - 1000, brainId: \'b1\' });',
      '    ok(\'E2b 陈旧心跳自然过期（真跑）\', HB.inspect(hd, { now: Date.now() }).alive === false);',
      '    ok(\'E2c migrate 已接 heartbeat 消费端\', /HB83\\.inspect/.test(mig) && /process\\.exit\\(1\\)/.test(mig));',
      '  } catch (e) { ok(\'E2 活心跳必须判运行态（真跑）\', false, String(e && e.message)); }'),
  },

  /* ── 3. 口径统一 ────────────────────────────────────────────────── */
  {
    id: 'P8-derived-note', file: 'brain/derived.js',
    find: ' *   3 新词有影响力：量化轨由「代码查封闭档位表」拿到系数，阈值仍是纯函数常量',
    replace: L(
      ' *   3 新词有影响力：量化轨由「代码查封闭档位表」拿到系数，阈值仍是纯函数常量。',
      ' *     v0.8.3 更正：阈值在①人格权重命名空间可由模型给「以默认值为参考」的 δ，',
      ' *     但只在出厂/换脑一次固化、带 brainId/version/promptHash，运行期只读；',
      ' *     ③记忆条目权重仍禁数值。改的是纪律口径，不是把数值放进在线链。'),
  },
  {
    id: 'P9-animHistory-about', file: 'brain/animHistory.js',
    find: '      about: String(x.M.about || \'\').slice(0, 60),',
    replace: '      ' + MARK + ' about: x.M.about == null ? null : String(x.M.about).slice(0, 60),',
  },
  {
    // unknown 是 8.1/8.2 攒下的「无版本」旧账，不该在换脑后被 KAPPA 误伤。
    id: 'P10-unknown-inherit', file: 'brain/relations.js',
    find: '    const w = String(r.brainId || \'unknown\') === brainId ? 1 : KAPPA;',
    replace: L(
      '    ' + MARK,
      '    // unknown = 出厂前攒下的无版本旧账，跨脑不降权（否则 8.3 一旦落真',
      '    // brainId，这批 animHistory / relations 记录会一夜之间被误判成旧脑）。',
      '    const rid = String(r.brainId || \'unknown\');',
      '    const w = (rid === \'unknown\' || rid === brainId) ? 1 : KAPPA;'),
  },

  /* ── 4. 兼容位注释收尾（只改注释，不动断言逻辑） ────────────────── */
  {
    id: 'P11-clean-a', file: 'tools/apply-memory-fix.js',
    find: ' * 前置：已打过记忆库 v0.6.0（本机通常还打过 UI v0.5.5 / 三档位 v0.7.0）。',
    replace: ' * 前置：已打过记忆库 v0.6.0（本机通常还打过 UI v0.5.5）。',
  },
  {
    id: 'P12-clean-b', file: 'tools/verify-memory-fix-addon.js',
    find: ' *   · 静态：导出行不动（保护三档位 v0.7.0 锚点）/ --no-reproof',
    replace: ' *   · 静态：导出行不动（保护后续扩展模块锚点）/ --no-reproof',
  },
  // ★ 刻意不改 apply-memory-fix.js 里那行「刻意放在注释**之后**…」：
  //   它是 PATCHES.verify 的 p[3]（replace 串）里的字符串字面量，不是普通注释。
  //   改了 → check-memory-fix 的 unpatchDir 反向替换失配 → 反证假红（8.3 云端实测）。
  //   兼容位清理到 P11/P12 为止，这一行按数据保留。
];

const files = [...new Set(PATCHES.map((p) => p.file))];
const out = [];
out.push('UPDATE83_PATCH_REPORT v0.8.3');
out.push('mode: ' + (REVERT ? 'revert' : DRY ? 'dry-run' : 'apply'));

let probe = {};
try {
  const m = read('main.js');
  probe = { v080: m.includes('traitWeights'), v081: m.includes('opt:anim:next'),
    v082: m.includes('readV2M'), v083: m.includes('brainGrowth83'), webm: fs.existsSync(P('assets/webm')) };
} catch (_) {}
out.push('probe: ' + JSON.stringify(probe));

if (REVERT) {
  let n = 0;
  for (const f of files) {
    const b = P(f + BAK);
    if (fs.existsSync(b)) { if (!DRY) fs.copyFileSync(b, P(f)); out.push('  REVERT ' + f); n++; }
    else out.push('  REVERT-SKIP ' + f + '（无 .bak-83）');
  }
  out.push('summary: revert=' + n + ' files');
  console.log(out.join('\n'));
  if (REPORT && !DRY) fs.writeFileSync(P('UPDATE83_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
  process.exit(0);
}

if (!DRY) {
  for (const f of ADDS) {
    if (!fs.existsSync(P(f))) {
      const src = path.join(path.resolve(__dirname, '..'), f);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(P(f)), { recursive: true });
        fs.copyFileSync(src, P(f)); out.push('  ADD ' + f);
      } else out.push('  ADD-MISS ' + f + '（请重新解压完整包）');
    }
  }
}

let ok = 0, skip = 0, miss = 0;
const changed = new Map(), working = new Map();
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
  out.push('  OK   ' + p.id); ok++;
}

if (!DRY) {
  for (const [f, c] of changed) {
    fs.copyFileSync(P(f), P(f + BAK));
    out.push('  BACKUP ' + f + ': refreshed');
    write(f, c.crlf ? c.after.replace(/\n/g, '\r\n') : c.after);
  }
}
out.push('summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + changed.size);
out.push('note: MISS 不算失败 —— 锚点已被本机改过时按设计绕开、不覆盖。');
console.log(out.join('\n'));
if (REPORT && !DRY) fs.writeFileSync(P('UPDATE83_PATCH_REPORT.txt'), out.join('\n') + '\n', 'utf8');
process.exit(0);
