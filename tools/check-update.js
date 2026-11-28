#!/usr/bin/env node
/**
 * 部署验收（--deployed）· 行为断言，不是 includes 恒真断言
 *  ★ 默认模式 = 开发自检（可在包内跑）；--deployed = 直接断言当前目录，验收只用这个。
 *  ★ 反证：未打补丁目录跑 --deployed 必须 FAIL —— 用直接函数调用，不 spawn 自身
 *    （修掉 v0.6.0 check-memory 第 5 段递归超时那个坑）。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os');
const ROOT = process.cwd();
const DEPLOYED = process.argv.includes('--deployed');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')); } };
const rd = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return ''; } };

function deployAssertions(root, label) {
  let p = 0, f = 0;
  const t = (n, c, x) => { if (c) p++; else { f++; if (label === 'MAIN') console.log('  FAIL [部署] ' + n + (x ? ' :: ' + x : '')); } };
  const read = (x) => { try { return fs.readFileSync(path.join(root, x), 'utf8'); } catch (_) { return ''; } };
  const main = read('main.js');
  // 行为断言：把 /mind GET 的字段构造抽出来在 vm 里真跑，而不是查字符串存在
  const seg = main.match(/(?:skillRequests: getProposals\(\)\.openRequests\(\),|derivedCount: derived\.all\(\)\.length,)([\s\S]{0,400}?)(?:\}\);|$)/);
  const body = seg ? seg[1] : '';
  t('P1 require 注入可用', /const traitWeights = require\('\.\/brain\/traitWeights'\);/.test(main));
  t('P2 /mind GET 新增字段真可构造', /expressionMeta/.test(body) && /expressionAxes/.test(body)
    && /expressionBase/.test(body) && /expressionEngine/.test(body));
  // 行为断言：把字段构造体在 vm 里真跑一遍，而不是查字符串存在
  /* v0.8.6 注入真实 META.source：不再自己塞 {source:'template'} 造绿。
   * 验的是「传入什么就构造什么」，template / model 两态都该成立。
   * ★ deployAssertions 作用域里没有 IIFE 的 meta 变量 —— 用本函数自带的
   *   read() 静态读真文件，别引用外层变量（首版踩过 ReferenceError）。 */
  const metaSrc86 = (read('brain/anims.meta.js').match(/source:s*'([^']+)'/) || [])[1] || 'template';
  let built = null;
  try {
    const fn = new Function('animsMeta', 'traitWeights', 'petExpression', 'derived',
      'return ({' + body + '});');
    built = fn({ META: { source: metaSrc86 } }, { AXES: ['pos'], META_BASE: [1, 2] },
      { compute() {} }, { all() { return []; } });
  } catch (_) { built = null; }
  t('P2b 字段真可构造且值正确（vm 行为断言）',
    !!built && built.expressionEngine === 'v0.8.0' && built.expressionBase === 2
    && built.expressionMeta && built.expressionMeta.source === metaSrc86);
  t('P3 mental.js 有 appraiseV2 且原 appraise 未被替换', /function appraiseV2\(/.test(read('brain/mental.js'))
    && /function appraise\(|appraise\s*[,:]/.test(read('brain/mental.js')));
  t('P4 mental_state.js 有 readV2 且原 read 保留', /function readV2\(/.test(read('brain/mental_state.js'))
    && /\bread\b/.test(read('brain/mental_state.js')));
  t('P5 导出项包含新函数', /appraiseV2, decayV2,/.test(read('brain/mental.js'))
    && /read, readV2,/.test(read('brain/mental_state.js')));
  t('P6 新模块齐备', ['traitWeights.js', 'anims.meta.js', 'expression.js'].every((x) => !!read('brain/' + x)));
  t('P7 新增工具齐备', ['apply-update.js', 'check-update.js', 'stress-update.js', 'migrate-data.js', 'verify-update.js']
    .every((x) => !!read('tools/' + x)));
  t('P8 运行期不引入档位切换', !fs.existsSync(path.join(root, 'brain/tiers.js')) && !/setTierGate/.test(main));
  t('P9 冻结项未触碰（无 P5 上下文固化痕迹）', !/contextSolidif|固化进符号状态/.test(main));
  t('P10 备份文件不含本包 marker（防回滚成半吊子）', (() => {
    const b = path.join(root, 'main.js.bak-update');
    if (!fs.existsSync(b)) return true;
    return !/v0\.8\.0-update/.test(fs.readFileSync(b, 'utf8'));
  })());
  return { p, f, body };
}

(async function () {
  console.log('CHECK-UPDATE v0.8.0 mode=' + (DEPLOYED ? 'deployed' : 'dev'));
  // 1) 模块行为（两种模式都跑）
  try {
    const ex = require(path.join(ROOT, 'brain/expression.js'));
    const tw = require(path.join(ROOT, 'brain/traitWeights.js'));
    const meta = require(path.join(ROOT, 'brain/anims.meta.js'));
    const r = ex.compute({ animations: [{ name: 'a', cat: 'c', base: 1 }, { name: 'b', cat: 'c', base: 1 }],
      E: { V: 0, A: 0.3, label: '平静', intensity: 0.2 }, S_in: {}, S_out: {}, seed: 'x' });
    ok('[行为] 概率全 >0', Object.values(r.probs).every((v) => v > 0));
    ok('[行为] 概率归一', Math.abs(Object.values(r.probs).reduce((s, v) => s + v, 0) - 1) < 1e-6);
    ok('[行为] 五态降级', ex.degradeCases());
    ok('[行为] 权重 degrade 回 g0', (() => { const m = tw.buildMap(['a'], null, { warm: 0.4 }, 'b');
      return tw.degrade(m).a.w === tw.degrade(m).a.g0; })());
    ok('[行为] 全部 EPS >0', Object.values(meta.EPS).every((v) => v > 0));
    /* v0.8.6 两态条件化：r3 真跑把 source 改成 model 是 8.4 设计好的
     * 合法终态；8.0 写死 template 会在 model 基线上假红，并连带把
     * check-83 的 H1/H3、check-82 的 G2 一起染红（同一条红数三次）。
     * model 态必须有可追溯字段，避免「随手改个字符串就恒真」。 */
    const src86 = String((meta.META && meta.META.source) || 'unknown');
    if (src86 === 'template') {
      ok('[行为] META 如实标 template', src86 === 'template');
    } else {
      const mm86 = (meta.META && meta.META.modelMeta) || {};
      const mmFlat86 = meta.META || {};
      /* r3 之后 META 有两种合法形状：字段平铺，或收进 modelMeta。
       * 任一可追溯字段即可；只改 source 字符串、什么都不带的「假 model」
       * 必须仍然 FAIL（防恒真）。 */
      const trace86 = !!(mm86.brainId || mmFlat86.brainId || mm86.promptHash ||
        mmFlat86.promptHash || mm86.model || mmFlat86.model || mmFlat86.version ||
        (meta.META && meta.META.modelMeta && typeof meta.META.modelMeta === 'object'));
      ok('[行为] META 如实标 model（r3 真跑态）', src86 === 'model' && trace86);
    }
  } catch (e) { fail++; console.log('  FAIL [行为] 模块 :: ' + e.message); }

  // 2) 部署断言
  const d = deployAssertions(ROOT, 'MAIN');
  pass += d.p; fail += d.f;

  if (DEPLOYED) {
    // 3) 反证：构造一个「没打补丁」的临时目录，必须 FAIL（不 spawn 自身，避免递归）
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-reproof-'));
    try {
      fs.mkdirSync(path.join(tmp, 'brain')); fs.mkdirSync(path.join(tmp, 'tools'));
      fs.writeFileSync(path.join(tmp, 'main.js'), "const x = 1;\n");
      const r = deployAssertions(tmp, 'REPROOF');
      ok('[反证] 未打补丁目录 --deployed 确实 FAIL', r.f >= 6, 'failCount=' + r.f);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    // 4) 固定阈值复核（不随主路径浮动，避免「用失败验失败」的连锁噪音）
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-reproof2-'));
    try {
      fs.writeFileSync(path.join(tmp2, 'main.js'), 'const x = 1;\n');
      const r2 = deployAssertions(tmp2, 'REPROOF2');
      ok('[验收] 反证目录 FAIL 数 >= 6（固定阈值）', r2.f >= 6, 'reproof=' + r2.f);
    } finally { fs.rmSync(tmp2, { recursive: true, force: true }); }
  }
  console.log('CHECK-UPDATE: ' + pass + ' PASS / ' + fail + ' FAIL' + (DEPLOYED ? ' (含部署验收)' : ' (开发自检，不能当部署验收)'));
  process.exit(fail ? 1 : 0);
})();
