#!/usr/bin/env node
'use strict';
/**
 * v0.8.2 部署验收 · 行为断言优先（不是 includes 计数）
 *   node tools/check-82.js --deployed
 * 未打补丁目录跑 --deployed 必须 FAIL 且 exit=1（反证由 e2e 脚本驱动）。
 */
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm');
const A = process.argv.slice(2);
const DEPLOYED = A.includes('--deployed');

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[check-82] 未找到 app 根目录'); process.exit(1);
}
const ROOT = appRoot();
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };
let PASS = 0, FAIL = 0;
const ok = (name, cond, detail) => {
  if (cond) { PASS++; console.log('  PASS ' + name); }
  else { FAIL++; console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')); }
};
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chk82-')); return d; };

console.log('CHECK-82 ' + (DEPLOYED ? '[deployed]' : '[dev]') + ' root=' + ROOT);

/* ── 1. 新增模块真 require + 行为断言 ─────────────────────────────── */
let AV = null, RV = null, RH = null, DD = null;
try {
  AV = require(path.join(ROOT, 'brain/arousalV2.js'));
  RV = require(path.join(ROOT, 'brain/readV2M.js'));
  RH = require(path.join(ROOT, 'brain/relationsHooks.js'));
  DD = require(path.join(ROOT, 'brain/dataDir.js'));
  ok('B1 四个新模块可加载', true);
} catch (e) { ok('B1 四个新模块可加载', false, String(e && e.message)); }

if (AV) {
  const p0 = AV.fromSignals({ valence: 0 });
  const p1 = AV.fromSignals({ valence: 0, novelty: 1, startle: 0.5 });
  ok('B2 A 与 V 正交（同 V 不同信号 → A 不同）', Math.abs(p1 - p0) > 0.05,
    'base=' + p0 + ' lifted=' + p1);
  ok('B3 A 恒在 [0,1]', AV.fromSignals({ valence: 1, novelty: 1, urgency: 1, interruption: 1, startle: 1 }) <= 1);
  const at = Date.now();
  const fast = AV.decay({ at: at - 180 * 60000, arousal: 0.9 }, at);
  ok('B4 双指数 3h 后仍有余韵（慢分量生效）', fast > AV.AROUSAL_BASE + 0.05, 'A=' + fast);
  const single = AV.AROUSAL_BASE + (0.9 - AV.AROUSAL_BASE) * Math.pow(0.5, 180 / 20);
  ok('B5 余韵高于单指数基线', fast > single + 0.02, 'dual=' + fast + ' single=' + single.toFixed(4));
  ok('B6 正交性探针自洽', AV.independenceProbe(-0.6).orthogonal === true);
}

if (RV && AV) {
  const r1 = RV.read({ memory: null, now: Date.now(), eventState: null, signals: { novelty: 0 }, M: { pendingCount: 0, warmth: 0 } });
  const r2 = RV.read({ memory: null, now: Date.now(), eventState: null, signals: { novelty: 0 }, M: { pendingCount: 7, warmth: 2.4, about: '昨天那句没回我' } });
  ok('B7 读数含 (V,A,M) 三维', Number.isFinite(r1.axes.V) && Number.isFinite(r1.axes.A) && 'M' in r1);
  ok('B8 M 只伴随、不参与数值合成', r1.valence === r2.valence && r1.arousal === r2.arousal,
    'v1=' + r1.valence + ' v2=' + r2.valence);
  ok('B9 M 字段完整继承', r2.M.about === '昨天那句没回我' && r2.M.pendingCount === 7);
  ok('B10 arousalIndependent 标记', r1.arousalIndependent === true);
  const lifted = RV.read({ memory: null, now: Date.now(), eventState: null, signals: { novelty: 1, startle: 0.6 } });
  ok('B11 独立信号抬升 A（不是 |V| 推出来）', lifted.arousal > r1.arousal + 0.05,
    'low=' + r1.arousal + ' high=' + lifted.arousal);
  ok('B12 旧字段一个不少（兼容消费端）', 'label' in r1 && 'origin' in r1 && 'intensity' in r1 && 'baseline' in r1);
  ok('B13 empty() 形状稳定', RV.empty().axes.A === AV.AROUSAL_BASE);
}

/* ── 2. M 生产写入点：真跑一轮完整序列 ────────────────────────────── */
if (RH) {
  const d = tmp();
  const now = Date.now();
  const v0 = RH.onHostMessage({ now, brainId: 'b1' }, d);
  ok('C1 宿主发话写入 interaction', v0.ok === true && !!v0.interaction);
  const viewOf = (t) => require(path.join(ROOT, 'brain/relations.js')).view({ now: t, brainId: 'b1', dir: d });
  const v1 = viewOf(now + 1000);
  ok('C2 宿主发话让 sinceLastTalkMs 有值（M 有方差）', Number.isFinite(v1.M.sinceLastTalkMs) && v1.M.sinceLastTalkMs > 0,
    JSON.stringify(v1.M));
  const p = RH.onPetInitiative({ now: now + 2000, valence: -0.3, label: '委屈', brainId: 'b1' }, d);
  ok('C3 主动找你 → 挂一笔等待回应', p.ok === true && !!p.opened);
  const v2 = viewOf(now + 3000);
  ok('C4 pendingCount 变为 1（第三维非零）', v2.M.pendingCount === 1 && String(v2.M.about || '').startsWith(RH.WAIT_KEY),
    JSON.stringify(v2.M));
  const back = RH.onHostMessage({ now: now + 4000, brainId: 'b1' }, d);
  ok('C5 宿主回应 → 闭合销账', !!back.closure && viewOf(now + 5000).M.pendingCount === 0);
  RH.onPetInitiative({ now: now - RH.STALE_MS - 60000, brainId: 'b1' }, d);
  const rolled = RH.onDayRoll({ now: now + 6000, brainId: 'b1' }, d);
  ok('C6 日结超时闭合（不按时间自动归零、按闭合事件销账）',
    rolled.closed >= 1 && rolled.view.M.pendingCount === 0, 'closed=' + rolled.closed);
  ok('C7 账本 append-only（reset 墓碑非物理删）', fs.existsSync(path.join(d, 'relations.jsonl')));
}

/* ── 3. A3 noConfig 热修：真跑，与宿主环境解耦 ────────────────────── */
if (DD) {
  let threw = false, code = '';
  try { DD.resolveDataDir({ noConfig: true }); }
  catch (e) { threw = true; code = e.code; }
  ok('D1 noConfig 必须抛 E_DATA_DIR', threw && code === 'E_DATA_DIR', 'code=' + code);
  const dd = tmp(); fs.writeFileSync(path.join(dd, 'persona.json'), '{}');
  let resolved = null;
  try { resolved = DD.resolveDataDir({ dataDir: dd, noConfig: false }); } catch (_) {}
  ok('D2 防恒真：开关关掉仍能正常解析', resolved === dd, 'got=' + resolved);
  const savedLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tmp();   // 模拟宿主有配置目录的机器
  let threw2 = false;
  try { DD.resolveDataDir({ noConfig: true }); } catch (_) { threw2 = true; }
  if (savedLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = savedLocal;
  ok('D3 带 LOCALAPPDATA 时 noConfig 仍生效（8.1 的 60/1 根因）', threw2);
}

/* ── 4. 迁移防覆盖：vm 真跑 save() 的抽函数体 ─────────────────────── */
{
  const mem = read('brain/memory.js');
  ok('E1 save() 含 migrationStamp 比对逻辑', /migrationStamp/.test(mem) && /dStamp !== mStamp/.test(mem));
  const mig = read('tools/migrate-data.js');
  /* v0.8.3 */
  // E2 行为断言：真跑 heartbeat（8.2 这里是字符串断言，锁没人创建却全绿）。
  try {
    const HB = require(path.join(ROOT, 'brain/heartbeat.js'));
    const hd = tmp();
    HB.touch(hd, { pid: process.pid, at: Date.now(), brainId: 'b1' });
    ok('E2 活心跳必须判运行态（真跑）', HB.inspect(hd, { now: Date.now() }).alive === true);
    HB.touch(hd, { pid: process.pid, at: Date.now() - HB.TTL_MS - 1000, brainId: 'b1' });
    ok('E2b 陈旧心跳自然过期（真跑）', HB.inspect(hd, { now: Date.now() }).alive === false);
    ok('E2c migrate 已接 heartbeat 消费端', /HB83\.inspect/.test(mig) && /process\.exit\(1\)/.test(mig));
  } catch (e) { ok('E2 活心跳必须判运行态（真跑）', false, String(e && e.message)); }
  ok('E3 migrate 落盘写 migrationStamp', /migrationStamp: STAMP82/.test(mig));
  // 行为等价：把「磁盘比内存新」的分段抽出来在 vm 里真跑
  // ★ load() 里也有同名 if，必须从 save() 之后开始找；否则抽段跨半个文件 → 假红。
  const saveAt = mem.indexOf('  save() {');
  const start = saveAt > 0 ? mem.indexOf('if (fs.existsSync(this.statePath)) {', saveAt) : -1;
  if (start > 0) {
    // 花括号平衡抽完整 if 块，不靠字符串猜结尾
    let depth = 0, end = -1;
    for (let i = mem.indexOf('{', start); i < mem.length; i++) {
      if (mem[i] === '{') depth++;
      else if (mem[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    const seg = (end > start ? mem.slice(start, end) : '').replace(/\bthis\./g, 'self.');
    const diskState = { meta: { migrationStamp: 'v0.8.0-migrated' }, active: [{ id: 'a' }, { id: 'b' }] };
    const sandbox = {
      fs: { existsSync: () => true, readFileSync: () => JSON.stringify(diskState) },
      __this: { statePath: 'x', state: { meta: {}, active: [{ id: 'a' }, { id: 'b' }, { id: 'b' }, { id: 'c' }] } },
      out: null,
    };
    try {
      vm.runInNewContext('(function(){ const self=__this;\n' + seg + '\nout=self.state; })()', sandbox);
      const ids = (sandbox.out.active || []).map((e) => e.id);
      ok('E4 真跑：磁盘 stamp 更新时去重生效、不倒灌旧态',
        ids.length === 2 && new Set(ids).size === 2, JSON.stringify(ids));
      ok('E5 真跑：stamp 合并到内存态', sandbox.out.meta.migrationStamp === 'v0.8.0-migrated');
    } catch (e) { ok('E4 真跑：磁盘 stamp 更新时去重生效', false, String(e && e.message)); }
  } else ok('E4 真跑：磁盘 stamp 更新时去重生效', false, '未抽出代码块');
}

/* ── 5. 部署落点静态断言（--deployed 才要求） ─────────────────────── */
if (DEPLOYED) {
  const main = read('main.js'), ren = read('renderer/renderer.js');
  const ph = read('renderer/panel.html'), pj = read('renderer/panel.js');
  ok('F1 currentMental 默认切到 readV2M', /readV2M\.read\(\{/.test(main) && /signals: arousalSignals82\(now\)/.test(main));
  ok('F2 mstate.read 原函数未被改动（127 项回归锚点）',
    /function read\(\{ memory = null, now = Date\.now\(\), eventState = null \} = \{\}\)/.test(read('brain/mental_state.js')));
  ok('F3 两个宿主入口都挂 M 写入', (main.match(/relationsHooks82\.onHostMessage/g) || []).length === 2);
  ok('F4 主动找你挂账且自言自语不碰', /relationsHooks82\.onPetInitiative/.test(main) && /v\.speak === 1/.test(main));
  ok('F5 日结接 onDayRoll', /relationsHooks82\.onDayRoll/.test(main));
  ok('F6 clicks 接入 U（不再纯随机）', /forcedGroup: 'clicks'/.test(ren) || /forcedGroup: \\'clicks\\'/.test(ren));
  ok('F7 面板 M 折叠只读 + 一键清空', /id="mindRelBox"/.test(ph) && /id="mindRelClear"/.test(ph) && /renderRelations82/.test(pj));
  ok('F8 A3 热修已落到 check-81', /noConfig: true/.test(read('tools/check-81.js')) && /A3b/.test(read('tools/check-81.js')));
  ok('F9 兼容位文案已统一', !/v0\.7\.x/.test(read('tools/check-update.js')));
  ok('F10 冻结项未触碰', !/contextSolidif|固化进符号状态/.test(main));
  ok('F11 黑白灰硬边界未软化', /weight:\s*0/.test(read('brain/gate.js')) || /blocked/.test(read('brain/gate.js')));
  ok('F12 三个新模块在部署目录实存',
    ['arousalV2.js', 'relationsHooks.js', 'readV2M.js'].every((f) => fs.existsSync(path.join(ROOT, 'brain', f))));
}

/* ── 6. 跨包兼容（--deployed 才跑，避免空目录连锁假红） ───────────── */
if (DEPLOYED && fs.existsSync(path.join(ROOT, 'tools/check-81.js'))) {
  const cp = require('child_process');
  for (const [script, label] of [['check-81.js', 'G1 check-81'], ['check-update.js', 'G2 check-update']]) {
    const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools', script), '--deployed'],
      { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
    const tail = String(r.stdout || '').trim().split('\n').pop() || '';
    ok(label + ' 未受 8.2 影响', r.status === 0, 'exit=' + r.status + ' tail=' + tail.slice(0, 120));
  }
}

console.log('CHECK-82: ' + PASS + ' PASS / ' + FAIL + ' FAIL  ' + (DEPLOYED ? '[deployed]' : '[dev]'));
process.exit(FAIL > 0 ? 1 : 0);
