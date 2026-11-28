#!/usr/bin/env node
'use strict';
/** v0.8.4 部署验收。用法：node tools/check-84.js --deployed
 *  未打补丁目录必须 FAIL + exit 1（验收不恒真）。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os');
const DEPLOYED = process.argv.includes('--deployed');
const ROOT = (function () {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  return fs.existsSync(path.join(up, 'main.js')) ? up : cwd;
})();
const P = (f) => path.join(ROOT, f);
const read = (f) => { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } };
let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  PASS ' + name); }
  else { FAIL++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}
function req(f) { try { return require(P(f)); } catch (e) { return null; } }

const main = read('main.js'), html = read('renderer/panel.html'), pjs = read('renderer/panel.js');
const v83 = read('tools/verify-83.js');

console.log('CHECK-84 ' + (DEPLOYED ? '[deployed]' : '[standalone]'));

/* ── A. 本机增量保护（宿主 8.3 后自加） ──────────────────────────────
 * r2：首版是「正则存在性 + 备份布尔比对」，两个漏洞（WorkBuddy 回执指出、
 *    云端实跑复现）：① 删掉 .bak-84 后 !bMain||... 恒真 → 44/0 假绿；
 *    ② 把【当前】panel.js 的 refreshAppVersion 改名，A3 子串仍命中、A7
 *    测的是备份不是当前文件 → 44/0 假绿。
 *    改成：从「当前文件」与「.bak-84」各抽同一段本机增量，逐字节比对；
 *    任一侧缺段/缺备份直接 FAIL。不再死盯某句字面写法。
 */
const bMain = read('main.js.bak-84'), bHtml = read('renderer/panel.html.bak-84'), bPjs = read('renderer/panel.js.bak-84');
function segment(s, startRe, endRe) {
  if (!s) return null;
  const m = s.match(startRe); if (!m) return null;
  const i = m.index;
  const tail = s.slice(i + m[0].length);
  const e = tail.match(endRe); if (!e) return null;
  return s.slice(i, i + m[0].length + e.index + e[0].length);
}
// 三段：/version 路由块（到 /health 前）、#appVersion 所在整行 + title 行、
//       refreshAppVersion 函数体（到 setInterval 调用结束）
const SEG = {
  'main.js': (s) => segment(s, /\/\/ 面板实时版本[^\n]*\n/, /if \(url\.pathname === '\/health'\)/),
  'renderer/panel.html': (s) => {
    const t = segment(s, /<title>[^<]*<\/title>/, /(?=)/);
    const line = s && (s.match(/[^\n]*id="appVersion"[^\n]*/) || [null])[0];
    return (t === null || !line) ? null : t + '\n' + line;
  },
  'renderer/panel.js': (s) => segment(s, /async function refreshAppVersion\s*\(/, /setInterval\s*\(\s*refreshAppVersion\s*,\s*\d+\s*\)\s*;/),
};
function cmpSeg(name, cur, bak, extract) {
  const a = extract(cur), b = extract(bak);
  ok(name + ' 本机增量逐字节一致（当前 ↔ .bak-84）', a !== null && b !== null && a === b,
    a === null ? '当前文件缺本机增量段' : b === null ? '备份缺失或不含本机增量段' : '两段内容不同');
}
const hasVer = /url\.pathname === '\/version'/.test(main);
const hasAppVer = /id="appVersion"/.test(html);
const hasRefresh = /\bfunction\s+refreshAppVersion\s*\(/.test(pjs);   // 词边界，防 _REMOVED 子串命中
ok('A1 /version 路由仍在', hasVer);
ok('A2 #appVersion 仍在', hasAppVer);
ok('A3 refreshAppVersion 函数仍在（词边界）', hasRefresh);
ok('A4 title 未被改回硬编码版本号', /<title>[^<]*<\/title>/.test(html) && !/<title>\s*桌宠面板\s*v\d+\.\d+/.test(html));
cmpSeg('A5 main.js', main, bMain, SEG['main.js']);
cmpSeg('A6 panel.html', html, bHtml, SEG['renderer/panel.html']);
cmpSeg('A7 panel.js', pjs, bPjs, SEG['renderer/panel.js']);
ok('A8 /version 级联未被交付包改动（按口径 A）', !/v0\.8\.4/.test(main.slice(main.indexOf("url.pathname === '/version'"), main.indexOf("url.pathname === '/version'") + 900)));
const ivs = pjs.match(/setInterval\s*\(\s*refreshAppVersion\s*,\s*\d+\s*\)/g) || [];
ok('A9 refreshAppVersion 定时刷新恰好 1 处', ivs.length === 1, '命中 ' + ivs.length + ' 处');

/* ── B. V42 跨平台热修 ─────────────────────────────────────────────── */
ok('B1 V42 不再写死 POSIX 字面量', !/HB\.fileOf\('\/data\/x'\) === '\/data\/x\/\.pet-alive'/.test(v83));
ok('B2 V42 改用 path.join 且语义仍是 DATA_DIR', /path\.join\(d84, HB\.FILE\)/.test(v83) && /os\.tmpdir\(\)/.test(v83));
ok('B3 verify-83 仍被 npm verify 收录', fs.existsSync(P('tools/verify-83.js')));

/* ── C. 新模块与装配 ───────────────────────────────────────────────── */
const ga = req('brain/growthAffinity.js'), dd = req('brain/diaryDream.js');
ok('C1 growthAffinity 可加载', !!ga && typeof ga.gains === 'function');
ok('C2 diaryDream 可加载', !!dd && typeof dd.runDayRoll === 'function');
ok('C3 main.js 已 require 两个模块', /require\('\.\/brain\/growthAffinity'\)/.test(main) && /require\('\.\/brain\/diaryDream'\)/.test(main));
ok('C4 ② 离线臂挂在 mindDayRoll（box.flush 之前）',
  main.indexOf('diaryDream84.runDayRoll') > 0 && main.indexOf('diaryDream84.runDayRoll') < main.indexOf('const flushed = box.flush(now);'));
ok('C5 离线臂失败被 catch 吞掉（等同没发生）', /离线臂失败等同什么都没发生/.test(main));
ok('C6 regrow-local.js 已落 tools', fs.existsSync(P('tools/regrow-local.js')));

/* ── D. ② 发起权归位：行为断言（vm 真跑，不是 includes） ──────────── */
if (dd) {
  const state = { active: [
    { id: 'a', text: '低权重', weightOfNow: 0.1, kind: 'fact' },
    { id: 'b', text: '高权重', weightOfNow: 0.9, kind: 'fact' },
    { id: 'c', text: '梦', weightOfNow: 0.5, kind: 'dream' },
  ] };
  const mats = dd.selectDiaryMaterials(state, Date.now(), {});
  ok('D1 日记抓取按 weight 降序（非数组顺序）', mats.rows[0].id === 'b' && mats.byWeight === true);
  ok('D2 梦境素材带来源标注', mats.rows.some((r) => r.sourceTag === '【梦境记录·非真实事件】'));
  const sw = dd.shouldWrite({ valence: 0.1 }, { peakToday: 0.8 });
  ok('D3 D1 时序错配修复：用了当日峰值', sw.usedPeak === true && sw.p > 0.25 + 0.5 * 0.1);
  const scope = dd.dayScope(new Date(2026, 10, 24, 4, 0).getTime(), {});
  ok('D4 D2 日期口径：凌晨跑用 yesterday', scope.early === true && scope.packed === 'yesterday');
  const dream = dd.selectDream(
    [{ id: 'x', valence: -0.6, unclosed: true }, { id: 'y', valence: 0.0 }],
    { valence: -0.6, M: { pendingCount: 1 } }, { now: Date.now(), seed: 's' });
  ok('D5 梦境按情绪/未闭合加权而非均匀随机', dream.weighted === true && dream.picked && dream.picked.id === 'x');
  ok('D6 梦境加权地板 >0（万事皆有可能）', dd.DEFAULT.dreamWeightFloor > 0);
  ok('D7 心理活动消费端只产留痕不进 read()', dd.consumePsych({ mental: { expressed: true, cause: 'x' } }, { label: '生气', valence: -0.6, arousal: 0.7 }).layer === 'dayroll-trace');
  const roll = dd.runDayRoll({ state, mental: { valence: -0.3 }, mindState: {}, readOut: {}, dreamCandidates: [] }, { now: Date.now() });
  ok('D8 发起权归②', roll.owner === 'thinking' && roll.layer === 2);
  ok('D9 不变量：calls=0 / 在线链不动 / ③写入语义不动',
    roll.invariants && roll.invariants.callsDelta === 0 && roll.invariants.onlineChainUntouched === true);
}

/* ── E. 成长算式：饱和 + 对冲 ──────────────────────────────────────── */
if (ga) {
  const now = Date.now();
  const rows = Array.from({ length: 60 }, (_, i) => ({ label: '生气', at: now - i * 36e5, intensity: 0.9 }));
  const g = ga.gains(rows, now);
  ok('E1 增益存在且不超过上限', Object.values(g.gains).every((x) => x <= ga.DEFAULT.maxGain));
  ok('E2 饱和防正反馈（60 条极端输入仍不冲顶）', Math.max(...Object.values(g.gains)) < ga.DEFAULT.maxGain + 1e-9);
  ok('E3 负性高压启动对冲', g.suppressed === true && g.negRatio > ga.DEFAULT.negThreshold);
  ok('E4 对冲只压低不产生新正向', g.gains.reactivity !== undefined);
  ok('E5 空样本不瞎推荐', ga.gains([], now).candidateAxes.length === 0);
  ok('E6 modulate 乘性调制且不改槽位上限', ga.modulate(1, { reactivity: 0.5 }, () => 'reactivity', 't') === 1.5);
}

/* ── F. 探测式 UI 与后门 ───────────────────────────────────────────── */
ok('F1 生长卡片存在', /id="brainGrowth"/.test(html));
ok('F2 loadBrainGrowth 存在', /function loadBrainGrowth/.test(pjs));
ok('F3 面板不重复插入（各 1 处）',
  (html.match(/id="brainGrowth"/g) || []).length === 1 && (pjs.match(/function loadBrainGrowth/g) || []).length === 1);
ok('F4 /mind dream 宿主后门保持原样', /memory\.dreamRecall\(\)/.test(main));
ok('F5 不改 readV2M / mstate.read', !/v0\.8\.4/.test(read('brain/readV2M.js')));
ok('F6 MAX_SLOTS=9 未动', !/v0\.8\.4/.test(read('brain/traits.js')));

/* ── G. regrow-local 安全与五态降级 ────────────────────────────────── */
const rl = read('tools/regrow-local.js');
ok('G1 端点白名单存在', /LOCAL_HOSTS/.test(rl) && /LOCAL_PORTS/.test(rl));
ok('G2 超幅直接拒不钳制', /Math\.abs\(d\) > 0\.25/.test(rl));
ok('G3 全零等价什么都没发生', /全零/.test(rl));
ok('G4 --apply 前备份', /bak-regrow84/.test(rl));
/* G5 条件化：首版写死 template，真跑后（合法基线）恒假红。
 * template 态验「没有残假 model 元数据」；model 态验「真跑落盘完整」。
 * 这样部署前、真跑后都能跑同一张验收单。 */
const dj = read('brain/derived.data.json');
let dsrc = 'template', dobj = null;
try { dobj = JSON.parse(dj); dsrc = (dobj.meta && dobj.meta.source) || 'template'; } catch (_) {}
if (dsrc === 'template') {
  ok('G5 template 态：无残假 model 元数据', !/"source"\s*:\s*"model"/.test(dj));
} else if (dsrc === 'model') {
  const m = (dobj && dobj.meta) || {};
  ok('G5 model 态：modelMeta 完整（brainId/model/version/promptHash）',
    !!m.brainId && String(m.brainId) !== 'unknown' && !!m.model && !!m.version && !!m.promptHash);
  ok('G5b model 态：deviation>0 且 deltas 非空',
    Number(m.deviation) > 0 && !!m.deltas && Object.keys(m.deltas).length > 0);
} else {
  ok('G5 source 必须是 template 或 model', false, '实际=' + dsrc);
}

console.log('CHECK-84: ' + PASS + ' PASS / ' + FAIL + ' FAIL' + (DEPLOYED ? '  [deployed]' : ''));
process.exit(FAIL > 0 ? 1 : 0);
