#!/usr/bin/env node
'use strict';
/**
 * v0.8.1 验收。
 *   node tools/check-81.js              开发自检（模块行为 + 反证段）
 *   node tools/check-81.js --deployed   ← 部署验收只认这个
 * 反证：从 .bak-81（打补丁前）还原出临时目录，再跑 --deployed 必须 FAIL。
 */
const path = require('path'), fs = require('fs'), os = require('os'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const DEPLOYED = process.argv.includes('--deployed');
const req = (f) => require(path.join(ROOT, 'brain', f));
const P = (f) => path.join(ROOT, f);
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const has = (f, s) => { try { return fs.readFileSync(P(f), 'utf8').includes(s); } catch (_) { return false; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'c81-'));

// ── A 新增模块：真 require + 真跑，不是字符串断言 ──────────────────
let DD, rel, res, hist, sel, ex;
try {
  DD = req('dataDir.js'); rel = req('relations.js'); res = req('anims.resolve.js');
  hist = req('animHistory.js'); sel = req('animSelect.js'); ex = req('expression.js');
  ok('A1 五个新增模块可加载', true);
} catch (e) { ok('A1 五个新增模块可加载', false, e.message); }

if (DD) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'persona.json'), '{}');
  ok('A2 显式 dataDir 优先（需是有效数据目录）', DD.resolveDataDir({ dataDir: d, noConfig: false }) === path.resolve(d));
  const savedEnv = process.env.PET_DATA_DIR;
  delete process.env.PET_DATA_DIR;   // 排除宿主显式指定，否则断言恒假
  /* v0.8.2 */
  try {
    DD.resolveDataDir({ noConfig: true });
    ok('A3 找不到目录必须抛 E_DATA_DIR', false, '未抛异常');
  } catch (e) { ok('A3 找不到目录必须抛 E_DATA_DIR', e.code === 'E_DATA_DIR'); }
  // 防恒真：开关关掉、给真目录时必须能解析
  try {
    const dd = tmp();
    fs.writeFileSync(path.join(dd, 'persona.json'), '{}');
    ok('A3b noConfig 关掉时正常解析仍可用', DD.resolveDataDir({ dataDir: dd, noConfig: false }) === dd);
  } catch (e) { ok('A3b noConfig 关掉时正常解析仍可用', false, String(e && e.message)); }
  finally { if (savedEnv !== undefined) process.env.PET_DATA_DIR = savedEnv; }
  ok('A4 candidates 含桌面/安装父目录', DD.candidates(ROOT, {}).length >= 4);
}
if (rel) {
  const d = tmp();
  const now = Date.now();
  const v0 = rel.view({ now, dir: d, brainId: 'b1' });
  ok('A5 空账本从启用日起算', v0.pendingCount === 0 && v0.M.about === null && v0.events === 0);
  rel.open({ aboutKey: '昨天那句没回我', who: 'host', valence: -0.4, brainId: 'b1', at: now - 60000 }, d);
  const v1 = rel.view({ now, dir: d, brainId: 'b1' });
  ok('A6 open → 有对象分量挂账', v1.pendingCount === 1 && v1.M.about === '昨天那句没回我');
  rel.close({ aboutKey: '昨天那句没回我', brainId: 'b1', at: now - 30000 }, d);
  ok('A7 closure 才销账（非时间衰减）', rel.view({ now, dir: d, brainId: 'b1' }).pendingCount === 0);
  rel.open({ aboutKey: 'x', valence: 0.5, brainId: 'b1', at: now - 1000 }, d);
  const wOld = rel.view({ now, dir: d, brainId: 'b1' }).warmth;
  const wNew = rel.view({ now, dir: d, brainId: 'b2' }).warmth;
  ok('A8 换脑按 KAPPA 降权继承', wNew > 0 && wNew < wOld, wOld + '/' + wNew);
  rel.clear({ at: now }, d);
  ok('A9 reset 墓碑截断而非物理删', rel.view({ now: now + 1, dir: d, brainId: 'b1' }).events === 0
    && fs.readFileSync(rel.fileOf(d), 'utf8').includes('"op":"reset"'));
  fs.appendFileSync(rel.fileOf(d), '{BROKEN\n');
  ok('A10 坏行跳过不整表失效', rel.view({ dir: d }).ok === true);
  ok('A11 不导出 recall/contextFor', !('recall' in rel) && !('contextFor' in rel));
}
if (res) {
  const names = ['吃粽子', '吃白饭', '堆雪人', '工作状态-垂头叹气冒汗', '工作状态-雀跃庆祝',
    '点击回应-害羞惊讶', '三球抛接', '余额-袋空如洗', '照镜子', '哈欠连天'];
  const meta = {
    DEMAND: { '吃粽子': { hunger: 1 }, '吃白饭': { hunger: 1 } },
    CONTEXT: { '吃粽子': { festival: '端午' }, '堆雪人': { season: '冬' } },
    LUNAR_FESTIVALS: { '吃粽子': '端午', '垂头叹气冒汗': '无', '雀跃庆祝': '无', '不存在的动画': '春节' },
    OVERLAY: [{ id: '点击回应-害羞惊讶', when: 'shy', theta: 0.65, refractoryMs: 45000 }],
    TRANS: {}, EPS: { season: 0.02, recent: 0.02, cooled: 0.02, gate: 0.02, trans: 0.02 },
  };
  const c = res.buildCatalog({ realNames: names, meta });
  ok('A12 实存全进候选', c.animations.length === names.length);
  ok('A13 幽灵项剔除（标了但实存无）', c.stats.ghosts.length === 1 && c.stats.ghosts[0] === '不存在的动画', JSON.stringify(c.stats.ghosts));
  ok('A14 2 处前缀修正生效', c.festivalOf['垂头叹气冒汗'] === '无' && c.festivalOf['雀跃庆祝'] === '无');
  const chuiz = c.animations.find((a) => a.real === '工作状态-垂头叹气冒汗');
  ok('A15 标注名/实存名双轨', chuiz && chuiz.name === '垂头叹气冒汗' && chuiz.real === '工作状态-垂头叹气冒汗');
  ok('A16 无标注项补默认签名', c.stats.defaults >= 5 && c.animations.every((a) => Number.isFinite(a.vCenter) && a.base > 0));
  ok('A17 功能组分类', res.groupOf('余额-袋空如洗') === '余额' && res.groupOf('三球抛接') === '玩耍');
  ok('A18 季节/时刻纯函数', res.seasonOf(new Date('2026-01-15')) === '冬' && res.timeOfDayOf(new Date('2026-01-15T08:00:00')) === 'morning');
}
if (hist) {
  const d = tmp(), now = Date.now();
  hist.record({ name: '吃粽子', label: '开心', V: 0.4, A: 0.5, credit: 1, brainId: 'b1', at: now - 1000 }, d);
  hist.record({ name: '吃粽子', label: '开心', V: 0.4, A: 0.5, credit: 0.1, brainId: 'b1', at: now - 500 }, d);
  hist.record({ name: '照镜子', label: '开心', V: 0, A: 0.3, credit: 1, brainId: 'b1', at: now - 500 }, d);
  const H = hist.histogram({ now, brainId: 'b1', dir: d });
  ok('A19 偏好直方图按 credit 加权', H['开心']['吃粽子'] > H['开心']['照镜子']);
  ok('A20 换脑降权', hist.histogram({ now, brainId: 'b2', dir: d })['开心']['吃粽子'] < H['开心']['吃粽子']);
  hist.noteGap({ label: '害羞', V: -0.2, A: 0.8, sig: ['shyness'], nearest: '点击回应-害羞惊讶', gap: 0.3, at: now }, d);
  hist.noteGap({ label: '害羞', V: -0.2, A: 0.8, sig: ['shyness'], nearest: '点击回应-害羞惊讶', gap: 0.3, at: now - 100 }, d);
  ok('A21 缺口按 (label,sig) 去重', hist.scanGaps({ now, dir: d }).length === 1);
  hist.noteOverlay({ id: '点击回应-害羞惊讶', brainId: 'b1', at: now }, d);
  ok('A22 overlay 不应期有记录', hist.lastFire(d, 'b1')['点击回应-害羞惊讶'] === now);
  ok('A23 abstain 不进账本', hist.record({ name: '__abstain__' }, d) === null);
}
if (sel) {
  ok('A24 五态降级逐条等同没发生', sel.degradeCases());
  const a1 = sel.appetite({ now: new Date('2026-01-15T12:00:00').getTime(), energy: 0.5, lastMealAt: 0 });
  const a2 = sel.appetite({ now: new Date('2026-01-15T15:00:00').getTime(), energy: 0.9, lastMealAt: Date.now() });
  ok('A25 饭点 appetite 更高', a1 > a2, a1 + '/' + a2);
  const T = sel.axesFromTraits(['talkative', 'playful', 'calm', 'warm']);
  ok('A26 性格轴封闭查表', T.playfulness > 0 && T.inhibition > 0 && T.warmth > 0);
  ok('A27 未知特质不产生 NaN', Object.values(sel.axesFromTraits(['__nope__'])).every(Number.isFinite));
}
if (ex) ok('A28 v0.8.0 expression 五态仍绿', ex.degradeCases());

// ── B 部署验收：--deployed 直接验当前目录，不造基线 ──────────────
if (DEPLOYED) {
  const checks = [
    ['B1 main 引入 4 个新模块', 'main.js', "require('./brain/relations')"],
    ['B2 opt:anim:next 已注册', 'main.js', "ipcMain.handle('opt:anim:next'"],
    ['B3 opt:relations:view 已注册', 'main.js', "ipcMain.handle('opt:relations:view'"],
    ['B4 opt:relations:clear 已注册', 'main.js', "ipcMain.handle('opt:relations:clear'"],
    ['B5 pet:state 落播放账本', 'main.js', 'animHistory81.record('],
    ['B6 /mind GET 返回 M', 'main.js', 'relations: (() =>'],
    ['B7 日结扫描缺口', 'main.js', 'animHistory81.scanGaps('],
    ['B8 preload 拉取 API', 'preload.js', 'nextAnim:'],
    ['B9 preload 关系只读', 'preload.js', 'relationsView:'],
    ['B10 renderer next 拉取', 'renderer/renderer.js', 'petApi.nextAnim(hint)'],
    ['B11 renderer 保留原降级', 'renderer/renderer.js', 'playChoice(pickWeighted())'],
    ['B12 WANT_OF 新增缺口', 'brain/proposals.js', "'missing-expression'"],
    ['B13 migrate 改读 dataDir', 'tools/migrate-data.js', "require('../brain/dataDir')"],
    ['B14 migrate 不再依赖 cwd', 'tools/migrate-data.js', 'process.cwd()', true],
    ['B15 verify 独立 APP/DATA', 'tools/verify-update.js', 'const DATA81'],
    ['B16 verify state 路径', 'tools/verify-update.js', "path.join(DATA81, '记忆库/state.json')"],
  ];
  for (const [n, f, s, neg] of checks) ok(n, neg ? !has(f, s) : has(f, s));
  // 位置比较而非换行匹配：CRLF 基线下也应成立（v0.8.0 的 check-update 用
  // 正则从 skillRequests: 起抽 400 字符，M 字段必须在它之前才不挤进窗口）。
  const mainTxt = (() => { try { return fs.readFileSync(P('main.js'), 'utf8'); } catch (_) { return ''; } })();
  const iRel = mainTxt.indexOf('relations: (() =>');
  const iSeg = mainTxt.indexOf('skillRequests: getProposals().openRequests(),');
  ok('B6b M 字段在抽取起点之前（不破坏 v0.8.0 验收）', iRel >= 0 && iSeg >= 0 && iRel < iSeg, iRel + '/' + iSeg);
  for (const f of ['brain/dataDir.js', 'brain/relations.js', 'brain/anims.resolve.js', 'brain/animHistory.js', 'brain/animSelect.js']) {
    ok('B17 文件存在 ' + f, fs.existsSync(P(f)));
    const r = cp.spawnSync(process.execPath, ['--check', P(f)], { encoding: 'utf8' });
    ok('B18 语法 ' + f, r.status === 0, (r.stderr || '').slice(0, 120));
  }
  for (const f of ['main.js', 'preload.js', 'renderer/renderer.js', 'brain/proposals.js', 'tools/migrate-data.js', 'tools/verify-update.js']) {
    const r = cp.spawnSync(process.execPath, ['--check', P(f)], { encoding: 'utf8' });
    ok('B19 补丁后语法 ' + f, r.status === 0, (r.stderr || '').slice(0, 120));
  }
}

// ── C 反证：从 .bak-81 还原 → --deployed 必须 FAIL ────────────────
if (!DEPLOYED) {
  const bak = P('main.js' + '.bak-81');
  if (fs.existsSync(bak)) {
    const d = tmp();
    const app = path.join(d, 'app');
    fs.mkdirSync(path.join(app, 'brain'), { recursive: true });
    fs.mkdirSync(path.join(app, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(app, 'renderer'), { recursive: true });
    for (const f of ['brain/dataDir.js', 'brain/relations.js', 'brain/anims.resolve.js',
      'brain/animHistory.js', 'brain/animSelect.js', 'brain/expression.js', 'brain/anims.meta.js',
      'brain/traitWeights.js', 'brain/proposals.js']) {
      if (fs.existsSync(P(f))) fs.copyFileSync(P(f), path.join(app, f));
    }
    for (const f of ['main.js', 'preload.js', 'renderer/renderer.js', 'brain/proposals.js',
      'tools/migrate-data.js', 'tools/verify-update.js']) {
      const b = P(f + '.bak-81');
      if (fs.existsSync(b)) fs.copyFileSync(b, path.join(app, f));
      else if (fs.existsSync(P(f))) fs.copyFileSync(P(f), path.join(app, f));
    }
    fs.copyFileSync(__filename, path.join(app, 'tools', 'check-81.js'));
    const r = cp.spawnSync(process.execPath, [path.join(app, 'tools', 'check-81.js'), '--deployed'], { encoding: 'utf8', cwd: app });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/CHECK-81:\s*(\d+)\s+PASS\s*\/\s*(\d+)\s+FAIL/);
    ok('C1 未打补丁目录 --deployed 确实 FAIL', r.status !== 0 && !!m, out.slice(-220));
    ok('C2 反证 FAIL 数 > 0', !!m && Number(m[2]) > 0, out.slice(-160));
  } else {
    console.log('  SKIP 反证段（无 .bak-81，尚未 apply）');
  }
}

console.log('CHECK-81: ' + pass + ' PASS / ' + fail + ' FAIL' + (DEPLOYED ? '  [deployed]' : '  [dev]'));
if (DEPLOYED && fail > 0) process.exit(1);
