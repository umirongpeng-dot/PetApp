#!/usr/bin/env node
'use strict';
/**
 * v0.8.6 补丁 · 链路归位 + 成长收口 + 跨包假红条件化
 *
 *  P1/P2 tools/check-update.js  8.0 写死 template 的断言条件化（template/model 两态），
 *                              P2b 合成件改注入真实 META.source（不再塞 'template' 造绿）
 *  P3/P4 brain/growthAffinity.js gains 支持离线 AFFINITY 表；queueFromGains 接
 *                              pendingReplace 执行端（只提案、宿主确认、不动槽位上限）
 *  P5/P6 main.js                require dayRoll86 / assetRebuild86；日结挂候选入队、
 *                              抓取比例可配、心理活动留痕落盘
 *  P7 renderer/panel.html       面板「出厂/换脑重跑」按钮（探测式，不重复插）
 *  P8 renderer/panel.js         按钮绑定，绝不自动触发真模型
 *  P9 tools/regrow-local.js     --verbose 原始输出存档 + --rebuild-assets 分支
 *
 * ★ 本机增量纪律：/version 路由、#appVersion、refreshAppVersion、动态标题
 *   一律不碰。P5/P6 锚点在 require 区与 :945 日结区，与 :1160 的 /version
 *   物理隔离。P7/P8 用 skipIf 探测，已存在即 SKIP。
 * ★ 每个补丁读「当前磁盘内容」→ 同文件多补丁累积生效（8.1 那个各读原始
 *   快照互相覆盖的坑不再有）。CRLF 归一化后按原风格写回。
 * ★ --report 与无参数等价（8.5 r1 修掉空操作后，语义不再跨版本漂移）。
 *
 * 用法：node tools/apply-86.js [--dry-run|--revert|--report]
 * 幂等：二次 OK=0 SKIP=9。MISS 不算失败（该行被本机改过，按设计绕开）。
 * 回滚：.bak-86，保留全部既有补丁、本机增量与 .bak-regrow84 链。
 */
'use strict';
const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const BAK = '.bak-86';
const ROOT = (function () {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  return fs.existsSync(path.join(up, 'main.js')) ? up : cwd;
})();
const P = (f) => path.join(ROOT, f);
const read = (f) => { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } };
const restore = (s, crlf) => crlf ? s.replace(/\n/g, '\r\n') : s;

const PATCHES = [
  // ── ① 8.0 旧断言条件化（8.5 回执那条跨包假红的根） ─────────────────
  {
    id: 'P1-checkupdate-P2b-inject-real',
    file: 'tools/check-update.js',
    skipIf: /v0\.8\.6 注入真实 META\.source/,
    find: `  let built = null;
  try {
    const fn = new Function('animsMeta', 'traitWeights', 'petExpression', 'derived',
      'return ({' + body + '});');
    built = fn({ META: { source: 'template' } }, { AXES: ['pos'], META_BASE: [1, 2] },
      { compute() {} }, { all() { return []; } });
  } catch (_) { built = null; }
  t('P2b 字段真可构造且值正确（vm 行为断言）',
    !!built && built.expressionEngine === 'v0.8.0' && built.expressionBase === 2
    && built.expressionMeta && built.expressionMeta.source === 'template');`,
    replace: `  /* v0.8.6 注入真实 META.source：不再自己塞 {source:'template'} 造绿。
   * 验的是「传入什么就构造什么」，template / model 两态都该成立。
   * ★ deployAssertions 作用域里没有 IIFE 的 meta 变量 —— 用本函数自带的
   *   read() 静态读真文件，别引用外层变量（首版踩过 ReferenceError）。 */
  const metaSrc86 = (read('brain/anims.meta.js').match(/source:\s*'([^']+)'/) || [])[1] || 'template';
  let built = null;
  try {
    const fn = new Function('animsMeta', 'traitWeights', 'petExpression', 'derived',
      'return ({' + body + '});');
    built = fn({ META: { source: metaSrc86 } }, { AXES: ['pos'], META_BASE: [1, 2] },
      { compute() {} }, { all() { return []; } });
  } catch (_) { built = null; }
  t('P2b 字段真可构造且值正确（vm 行为断言）',
    !!built && built.expressionEngine === 'v0.8.0' && built.expressionBase === 2
    && built.expressionMeta && built.expressionMeta.source === metaSrc86);`,
  },
  {
    id: 'P2-checkupdate-template-or-model',
    file: 'tools/check-update.js',
    skipIf: /v0\.8\.6 两态条件化/,
    find: `    ok('[行为] META 如实标 template', meta.META.source === 'template');`,
    replace: `    /* v0.8.6 两态条件化：r3 真跑把 source 改成 model 是 8.4 设计好的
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
    }`,
  },
  // ── ② 成长算式：离线 AFFINITY + 接 pendingReplace ────────────────────
  {
    id: 'P3-growth-affinity-override',
    file: 'brain/growthAffinity.js',
    skipIf: /v0\.8\.6 离线归类表/,
    find: `    const aff = AFFINITY[label];`,
    replace: `    /* v0.8.6 离线归类表：模型给方向、代码校验固化到 affinity.model.json，
     * 运行期只读；无表或标签不在表里一律退回代码常量（127 项锚着它）。 */
    const aff = (o.affinity && o.affinity[label]) || AFFINITY[label];`,
  },
  {
    id: 'P4-growth-queueFromGains',
    file: 'brain/growthAffinity.js',
    skipIf: /function queueFromGains/,
    find: `module.exports = { AFFINITY, SUPPRESS, DEFAULT, histogram, gains, modulate, clamp };`,
    replace: `/* v0.8.6 · 成长算式接 pendingReplace 执行端。
 * 只投「候选」进既有队列，后面 revisePending → replaceTrait → ledger 一行不改；
 * 宿主提案优先（队列已有该 id 直接跳过）；不动 MAX_SLOTS=9、不动在线链。
 * AXIS_TRAIT 全取 traits.js 真实 id，杜绝「拿生产里不存在的对象造绿」。 */
const AXIS_TRAIT = Object.freeze({
  sociability: 'talkative', optimism: 'optimistic', playfulness: 'playful',
  calm: 'calm', patience: 'patient', sensitivity: 'emotional',
  attachment: 'loyal', reactivity: 'impatient', assertiveness: 'ambitious',
  restlessness: 'restless', caution: 'cautious', vindictiveness: 'vindictive',
});

function queueFromGains(profile, g, opts) {
  const o = opts || {};
  const out = { ok: true, queued: [], skipped: [], maxQueue: Math.max(1, Math.min(3, Number(o.maxQueue) || 1)) };
  if (!profile || !g || !g.ok) return Object.assign(out, { ok: false, reason: '输入非法' });
  if (!profile.pendingReplace || typeof profile.pendingReplace !== 'object') profile.pendingReplace = {};
  const slots = new Set((Array.isArray(profile.traits) ? profile.traits : []).map((t) => t.id));
  const minGain = Number(o.minGain) || 0.05;
  for (const axis of (g.candidateAxes || [])) {
    if (out.queued.length >= out.maxQueue) break;
    if (num(g.gains[axis]) < minGain) { out.skipped.push({ axis, why: '增益低于门槛' }); continue; }
    const id = AXIS_TRAIT[axis];
    if (!id) { out.skipped.push({ axis, why: '轴无封闭映射' }); continue; }
    if (!slots.has(id)) { out.skipped.push({ axis, id, why: '不在特质槽位中（不新增槽）' }); continue; }
    if (profile.pendingReplace[id]) { out.skipped.push({ axis, id, why: '已有提案（宿主优先）' }); continue; }
    profile.pendingReplace[id] = {
      at: Number(o.now) || Date.now(),
      reason: 'v0.8.6 情绪→特质成长候选：' + axis,
      status: 'pending', source: 'growthAffinity',
      axis, gain: Number(num(g.gains[axis]).toFixed(4)), blockedBy: [], evidenceIds: [],
    };
    out.queued.push(id);
  }
  out.invariants = { slotsUnchanged: true, onlineChainUntouched: true, callsDelta: 0 };
  return out;
}

module.exports = {
  AFFINITY, SUPPRESS, DEFAULT, AXIS_TRAIT,
  histogram, gains, modulate, queueFromGains, clamp,
};`,
  },
  // ── ③ main.js 日结挂点（避开 :1160 /version 本机增量） ───────────────
  {
    id: 'P5-main-require86',
    file: 'main.js',
    skipIf: /dayRoll86/,
    find: `const diaryDream84 = require('./brain/diaryDream');`,
    replace: `const diaryDream84 = require('./brain/diaryDream');
/* v0.8.6 */ const dayRoll86 = require('./brain/dayRoll86');
/* v0.8.6 */ const assetRebuild86 = require('./brain/assetRebuild');`,
  },
  {
    id: 'P6-main-dayroll86',
    file: 'main.js',
    skipIf: /dayRoll86\.run/,
    find: `      if (day84.ok && day84.psych) mindState.psychTrace84 = day84.psych;
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }`,
    replace: `      if (day84.ok && day84.psych) mindState.psychTrace84 = day84.psych;
      /* v0.8.6 链路归位剩余项：抓取比例可配（config.dayRoll）、kind 配额、
       * 心理活动留痕落盘、成长候选真正投进既有 pendingReplace。全部离线、
       * 失败等同什么都没发生；/mind dream 后门与③写入语义一行不动。 */
      try {
        const cfg86 = (config && config.dayRoll) || {};
        const day86 = dayRoll86.run({
          state: memory.state, mental: currentMental(), readOut: currentMental(),
          peakToday: (mindState.mentalHistory || []).slice(-40)
            .reduce((m, x) => Math.max(m, Math.abs(Number(x.valence) || 0)), 0),
        }, { now, seed: String((config && config.brainId) || "unknown"),
             ratios: cfg86, dir: DATA_DIR });
        if (day86.ok && mindState.growth84) {
          const q86 = growthAffinity84.queueFromGains(persona.profile, gh84, { now, maxQueue: cfg86.maxQueue || 1 });
          mindState.growth84.queued = q86.queued;
          mindState.growth84.dayRoll86 = { materials: day86.materials.rows.length, persisted: day86.persisted };
        }
      } catch (_) { /* 离线臂失败等同什么都没发生 */ }
    } catch (_) { /* 离线臂失败等同什么都没发生 */ }`,
  },
  // ── ④ 面板：生长按钮（探测式，绝不自动触发） ────────────────────────
  {
    id: 'P7-panelhtml-regrow-button',
    file: 'renderer/panel.html',
    skipIf: /id="bgRegrow"/,
    find: `          <div id="bgMeta" class="opt-out">source / contribution / deviation 显示在这里。</div>`,
    replace: `          <div id="bgMeta" class="opt-out">source / contribution / deviation 显示在这里。</div>
          <!-- v0.8.6：真模型重跑必须由宿主点一下，绝不自动触发 -->
          <div class="row" style="margin-top:6px"><button id="bgRegrow" class="plain">出厂 / 换脑重跑</button>
            <span id="bgRegrowOut" class="hint">需本机本地模型端点可达；点前请确认。</span></div>`,
  },
  {
    id: 'P8-paneljs-regrow-bind',
    file: 'renderer/panel.js',
    skipIf: /bgRegrow.*addEventListener|v0\.8\.6 regrow/,
    find: `document.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('bgRefresh'); if (b) b.addEventListener('click', loadBrainGrowth);
  loadBrainGrowth();   // 自动读一次；不碰 init()、不碰 refreshAppVersion
});`,
    replace: `document.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('bgRefresh'); if (b) b.addEventListener('click', loadBrainGrowth);
  loadBrainGrowth();   // 自动读一次；不碰 init()、不碰 refreshAppVersion
});
/* v0.8.6 regrow：只绑一次、只由宿主点击触发；不自动跑、不与 refreshAppVersion 抢位置 */
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('bgRegrow');
  const out = document.getElementById('bgRegrowOut');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (out) out.textContent = '已发起，等待本机端点…（请勿重复点击）';
    btn.disabled = true;
    try {
      const r = await petApi.brainRegrow();
      if (out) out.textContent = r && r.ok ? '重跑完成，请点「刷新状态」查看新台账'
        : '未完成：' + ((r && r.reason) || '端点不可达或降级');
      await loadBrainGrowth();
    } catch (e) { if (out) out.textContent = '失败：' + e.message; }
    btn.disabled = false;
  });
});`,
  },
  // ── ⑤ regrow-local：verbose 原始输出 + 资产重建分支 ──────────────────
  {
    id: 'P9-regrow-flags86',
    file: 'tools/regrow-local.js',
    skipIf: /REBUILD86|VERBOSE86/,
    find: `const A = process.argv.slice(2);`,
    replace: `const A = process.argv.slice(2);
/* v0.8.6 */ const VERBOSE86 = A.includes('--verbose');
/* v0.8.6 */ const REBUILD86 = A.includes('--rebuild-assets');`,
  },
  {
    id: 'P9b-regrow-branch86',
    file: 'tools/regrow-local.js',
    skipIf: /v0\.8\.6 资产重建分支/,
    find: `  // ★ r4：零调用订正，优先于所有端点逻辑
  if (TIDY) {`,
    replace: `  /* v0.8.6 资产重建分支：子情绪换脑重跑 / AFFINITY 离线归类 / 原始输出存档。
   * 全部走 brain/assetRebuild.js 的校验与五态降级；--verbose 把模型原文
   * append 到 regrow.raw.jsonl，供人拍板「词贴不贴」。 */
  if (REBUILD86 || VERBOSE86) {
    try {
      const ar86 = require(path.join(ROOT, 'brain', 'assetRebuild'));
      const se86 = require(path.join(ROOT, 'brain', 'subEmotions'));
      const dir86 = path.join(ROOT, 'brain');
      const inp86 = P('brain/rebuild.input.json');
      let payload86 = {};
      if (fs.existsSync(inp86)) { try { payload86 = JSON.parse(fs.readFileSync(inp86, 'utf8')); } catch (_) {} }
      const raw86 = typeof payload86.rawOutput === 'string' ? payload86.rawOutput
        : (fs.existsSync(P('regrow.raw.input.txt')) ? fs.readFileSync(P('regrow.raw.input.txt'), 'utf8') : '');
      const r86 = ar86.rebuildAll(
        { affinity: payload86.affinity || null, subRows: payload86.subRows || [], rawOutput: raw86 },
        { dir: dir86, subEmotions: se86, brainId, model,
          now: Date.now(), promptHash: String(payload86.promptHash || '') });
      report.push('  rebuild-assets: ' + (r86.ok ? 'APPLIED' : 'DEGRADE —— ' + r86.reason));
      if (VERBOSE86 && raw86) {
        const v86 = ar86.saveRaw(dir86, raw86, { brainId, model, now: Date.now() });
        report.push('  verbose: ' + (v86.ok ? v86.bytes + 'B -> ' + v86.file : 'SKIP ' + v86.reason));
      }
    } catch (e) { report.push('  rebuild-assets: DEGRADE —— ' + String((e && e.message) || e)); }
    if (REBUILD86) {
      console.log(report.join('\\n'));
      fs.writeFileSync(P('REBUILD86_REPORT.txt'), report.join('\\n') + '\\n');
      return;
    }
  }
  // ★ r4：零调用订正，优先于所有端点逻辑
  if (TIDY) {`,
  },
];

function doRevert() {
  let n = 0;
  const files = Array.from(new Set(PATCHES.map((p) => p.file)));
  for (const f of files) {
    const b = P(f + BAK);
    if (!fs.existsSync(b)) continue;
    if (!DRY) fs.writeFileSync(P(f), fs.readFileSync(b));
    n++;
  }
  console.log('revert: restored=' + n + '（保留全部既有补丁、本机增量与真跑台账）');
}

function probe() {
  const main = read('main.js');
  return {
    v080: /v0\.8\.0-update|traitWeights/.test(main),
    v081: /animHistory81/.test(main),
    v082: /relationsHooks82/.test(main),
    v083: /brainGrowth|subEmotions/.test(main) || fs.existsSync(P('brain/brainGrowth.js')),
    v084: /diaryDream84/.test(main),
    v085: /rewritableContribution/.test(read('brain/brainGrowth.js')),
    v086: /dayRoll86\.run/.test(main),
    webm: fs.existsSync(P('assets/webm')) || fs.existsSync(P('brain/anims.meta.js')),
  };
}

function main() {
  if (REVERT) return doRevert();
  const pr = probe();
  const lines = ['UPDATE86_PATCH_REPORT v0.8.6', 'mode: ' + (DRY ? 'dry-run' : 'apply'),
    'probe: ' + JSON.stringify(pr), ''];
  let ok = 0, skip = 0, miss = 0;
  for (const p of PATCHES) {
    const raw = read(p.file);
    const crlf = /\r\n/.test(raw);
    const cur = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    if (p.skipIf.test(cur)) { lines.push('  SKIP ' + p.id + '（已存在）'); skip++; continue; }
    if (!cur.includes(p.find)) { lines.push('  MISS  ' + p.id + '（锚点未命中，按设计绕开不覆盖）'); miss++; continue; }
    if (!fs.existsSync(P(p.file + BAK))) {
      if (!DRY) fs.writeFileSync(P(p.file + BAK), fs.readFileSync(P(p.file)));
      lines.push('  BACKUP ' + p.file + ': created');
    }
    if (!DRY) fs.writeFileSync(P(p.file), restore(cur.replace(p.find, p.replace), crlf));
    lines.push('  OK    ' + p.id); ok++;
  }
  lines.push('', 'summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + (ok + skip));
  if (!DRY) fs.writeFileSync(P('UPDATE86_PATCH_REPORT.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

main();
