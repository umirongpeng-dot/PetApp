'use strict';
/**
 * v0.8.7 · 探测式部署（3 处补丁，只打非本机增量的既有文件）
 * ------------------------------------------------------------
 * 台账封住的 8 个文件一律不碰：main.js / renderer/panel.html /
 * renderer/panel.js / tools/check-86.js / tools/apply-81.js /
 * brain/anims.meta.js / brain/derived.data.json / config.json。
 * 包体成员守卫见 tools/member-guard-87.js（check-87 A 段真跑）。
 *
 * --report 与无参数完全等价（8.5 首版曾静默改义，此处不再跨版本漂移）。
 * --revert 只恢复 3 个 .bak-87，保留新模块（8.4 曾因删新模块造半吊子）。
 */
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const P = (f) => path.join(ROOT, f);
const argv = process.argv.slice(2);
const REVERT = argv.includes('--revert');
const REPORT = argv.includes('--report');
const DRY = argv.includes('--dry-run');

const PATCHES = [
  {
    id: 'P1-dayRoll86-shape87', file: 'brain/dayRoll86.js',
    skipIf: 'shape87 = appraiseShape87.settle',
    find: "    const persisted = persistPsych(o.dir, base.psych, { now, brainId: o.brainId });\n    return {\n      ok: true, layer: 2, owner: 'thinking',\n      scope: base.scope, materials, diary: base.diary, dream: base.dream,\n      psych: base.psych, persisted, ratios,",
    replace: "    const persisted = persistPsych(o.dir, base.psych, { now, brainId: o.brainId });\n    /* v0.8.7 情绪形状离线结算：只追加 shape87 字段，既有字段一字不动。\n     * 失败等同什么都没发生；不进在线链、不改 verdict、calls 增量恒 0。 */\n    let shape87 = { ok: false, reason: '未启用' };\n    try {\n      const appraiseShape87 = require('./appraiseShape87');\n      shape87 = appraiseShape87.settle({\n        mentalHistory: (i.mindState && i.mindState.mentalHistory) || (i.history) || [],\n        state: i.state, readOut: i.readOut, energy: i.energy, now,\n      }, { now, dir: o.dir, brainId: o.brainId || o.seed });\n    } catch (_) { /* 离线臂失败等同什么都没发生 */ }\n    return {\n      ok: true, layer: 2, owner: 'thinking',\n      scope: base.scope, materials, diary: base.diary, dream: base.dream,\n      psych: base.psych, persisted, ratios, shape87,",
  },
  {
    id: 'P2-animSelect-policy87', file: 'brain/animSelect.js',
    skipIf: 'expressionPolicy87.refine',
    find: "  return {\n    ok: true, mode: 'active', degraded: false,\n    chosen, probs: r.probs, rho: r.rho, tau: r.tau, maxMatch: r.maxMatch,\n    credit: r.credit, overlay, gapRequest: r.gapRequest || null,\n    M, stats: cat.stats, S_in, S_out,\n  };",
    replace: "  /* v0.8.7 表达策略后处理：转移语法 / abstain / 缺口分级 / 干预率埋点。\n   * 默认 enableTransition=false → 当轮 chosen 一字不动（只埋点）；\n   * 8.8 评测集标定后宿主可开 opts.enableTransition87 让转移语法真生效。 */\n  let policy87 = { ok: false, reason: '策略降级' };\n  try {\n    const expressionPolicy87 = require('./expressionPolicy87');\n    policy87 = expressionPolicy87.refine({\n      probs: r.probs, chosen: r.chosen, recent: x.recent,\n      gapRequest: r.gapRequest, catalog: { catOf: (n) => (cat.catOf ? cat.catOf(n) : ''),\n        realNames: cat.realNames || [], animations: cat.animations || [] },\n      H, lastCatAt: x.lastCatAt, now, brainId, dir: x.dir,\n      enableTransition: !!(x.opts && x.opts.enableTransition87),\n      abstainBase: (x.opts && x.opts.abstainBase87),\n      seed: String(x.seed || '87'),\n      events: (() => { try { return animHistory.readEvents(x.dir); } catch (_) { return []; } })(),\n    });\n  } catch (_) { /* 表达层失败等同什么都没发生 */ }\n\n  return {\n    ok: true, mode: 'active', degraded: false,\n    chosen, probs: r.probs, rho: r.rho, tau: r.tau, maxMatch: r.maxMatch,\n    credit: r.credit, overlay, gapRequest: r.gapRequest || null,\n    M, stats: cat.stats, S_in, S_out, policy87,\n  };",
  },
  {
    id: 'P3-animHistory-intervention', file: 'brain/animHistory.js',
    skipIf: 'function noteIntervention',
    find: "module.exports = {\n  FILE, KAPPA, HALF_LIFE_MS, GAP_COOLDOWN_MS, MAX_GAPS,\n  fileOf, readEvents, append, record, noteGap, noteOverlay, lastFire, histogram, scanGaps, clear,\n};",
    replace: "/** v0.8.7 宿主干预埋点：只 append，不判定、不定阈值、不触发动作。8.8 评测集消费。 */\nfunction noteIntervention(o, dir) {\n  const x = o || {};\n  return append({ op: 'intervention', source: 'host',\n    name: String(x.name || '').trim().slice(0, 80), label: String(x.label || ''),\n    brainId: String(x.brainId || 'unknown'), at: Number(x.at) || Date.now() }, dir);\n}\n/** 只读统计：返回事件列表，阈值与好坏判断一律留给 8.8。 */\nfunction interventions(dir, sinceMs) {\n  const cut = Date.now() - Math.max(0, Number(sinceMs) || 0);\n  try { return readEvents(dir).filter((r) => r.op === 'intervention' && (Number(r.at) || 0) >= cut); }\n  catch (_) { return []; }\n}\n\nmodule.exports = {\n  FILE, KAPPA, HALF_LIFE_MS, GAP_COOLDOWN_MS, MAX_GAPS,\n  fileOf, readEvents, append, record, noteGap, noteOverlay, lastFire, histogram, scanGaps, clear,\n  noteIntervention, interventions,\n};",
  },
];

function backup(f) {
  const src = P(f), dst = P(f + '.bak-87');
  if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
}
function probe() {
  const has = (f, s) => { try { return fs.readFileSync(P(f), 'utf8').includes(s); } catch (_) { return false; } };
  return { v080: has('UPDATE_PATCH_REPORT.txt', 'OK='), v081: has('UPDATE81_PATCH_REPORT.txt', 'OK='),
    v082: has('UPDATE82_PATCH_REPORT.txt', 'OK='), v083: has('UPDATE83_PATCH_REPORT.txt', 'OK='),
    v084: has('UPDATE84_PATCH_REPORT.txt', 'OK='), v085: has('UPDATE85_PATCH_REPORT.txt', 'OK='),
    v086: has('UPDATE86_PATCH_REPORT.txt', 'OK='), webm: fs.existsSync(P('assets/webm')),
    modules: ['brain/appraiseShape87.js', 'brain/expressionPolicy87.js'].every((f) => fs.existsSync(P(f))) };
}
function main() {
  if (REVERT) {
    let n = 0;
    for (const p of PATCHES) {
      const b = P(p.file + '.bak-87'), f = P(p.file);
      if (fs.existsSync(b)) { if (!DRY) fs.copyFileSync(b, f); n++; }
    }
    process.stdout.write('REVERT-87: restored ' + n + ' files (new modules kept)\n');
    return;
  }
  const lines = [], changed = new Set();
  let OK = 0, SKIP = 0, MISS = 0;
  for (const p of PATCHES) {
    const f = P(p.file);
    if (!fs.existsSync(f)) { lines.push('  MISS ' + p.id + ' :: 文件不存在'); MISS++; continue; }
    const raw = fs.readFileSync(f, 'utf8');
    /* ★ CRLF 归一化：find/replace 一律按 LF 字面量匹配，写回时恢复原换行风格。
     *  首版直接 raw.includes(find)，在 CRLF 基线上 3 处全 MISS —— 前面每个包
     *  都验过这条，8.7 首版漏了。 */
    const crlf = /\r\n/.test(raw);
    const norm = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    if (norm.includes(p.skipIf)) { lines.push('  SKIP ' + p.id + ' :: 已存在'); SKIP++; continue; }
    if (!norm.includes(p.find)) { lines.push('  MISS ' + p.id + ' :: 锚点未命中'); MISS++; continue; }
    if (!DRY) {
      backup(p.file);
      let out = norm.replace(p.find, p.replace);
      if (crlf) out = out.replace(/\n/g, '\r\n');
      fs.writeFileSync(f, out, 'utf8');
    }
    lines.push('  OK   ' + p.id); OK++; changed.add(p.file);
    lines.push('  BACKUP ' + p.file + ': created');
  }
  const rpt = ['UPDATE87 PATCH REPORT v0.8.7', 'mode: ' + (DRY ? 'dry-run' : 'apply'),
    'probe: ' + JSON.stringify(probe()), '', ...lines, '',
    'summary: OK=' + OK + ' SKIP=' + SKIP + ' MISS=' + MISS + ' filesChanged=' + changed.size, ''].join('\n');
  process.stdout.write(rpt);
  if (!DRY && (REPORT || !argv.length || true)) {
    try { fs.writeFileSync(P('UPDATE87_PATCH_REPORT.txt'), rpt, 'utf8'); } catch (_) {}
  }
  if (MISS) process.exitCode = 1;
}
main();
