'use strict';
/*
 * 接线脚本（契约 v0.3.1 第 9 章）：只在 main.js 的 v1Chat 函数体开头插一处。
 *   --status / --dry-run / --apply / --revert
 * 不在锚点行首、非唯一、块注释内 → 一律停止，绝不整文件覆盖。
 * 备份只此 1 份：.bak-expert-wire/main.js
 *
 * v1.6.1 修订（代码评审 P2）：
 *   - config 改 typeof 守卫：宿主 v1Chat 作用域若无 config，原裸引用会抛
 *     ReferenceError 被最外层 try 吞掉，且 require('./brain/expert') 还在
 *     if 内部 —— 连 warn 都写不了，整个专家层静默永久哑。现 config 不存在
 *     视为默认开，符合「显式 false 才关」语义。
 *   - 申报 5 的变量假设补列 config，真机探针由三项扩为四项：
 *     gate 变量名 / classify 二参 / 插入点 / config 可达性。
 *
 * v1.6 修订（阶段 2 / 用户新需求）：
 *   - PATCH 升 v1.1：加「专家模式自选开关」检查（config.expert.enabled===false
 *     时整层不跑，等同没装）；并把宿主已有的性格特质 + 心情读数作为
 *     style 上下文传给专家层，供风格层选模板。**不新增 IPC、不写盘、不调模型**。
 *   - revert 升三级：先按 BEGIN/END 标记块切除（兼容任意小版本），
 *     再精确匹配当前 PATCH，再精确匹配 v1.0 的 LEGACY_PATCH（给已装机的
 *     用户平滑升级），三样都不中才回退整份备份并如实申报。
 *     这避免「新版 PATCH 找不到旧块 → backup-fallback 吞掉装机后无关改动」。
 */
const fs = require('fs');
const path = require('path');

const APP = path.resolve(__dirname, '..', '..');   // brain/expert → resources/app
const MAIN = path.join(APP, 'main.js');
const BAK_DIR = path.join(APP, '.bak-expert-wire');
const BAK = path.join(BAK_DIR, 'main.js');
const ANCHOR = 'async function v1Chat(messages, opts) {';
const MARK_RE = /expert-framework v1\.\d+\s*(BEGIN|：显式调用一层)/;

const HINT = '请把改动包解压到 D:\\PetApp\\resources\\app（main.js 所在目录），'
  + '不要解压到 D:\\PetApp\\tools，也不要多套一层目录。';

/* v1.0 已装机用户的旧补丁原文，仅供 revert 精确切除，绝不再用于 apply */
const LEGACY_PATCH = [
  '  /* === expert-framework v1.0：显式调用一层（A 档 / 未命中弃权） === */',
  '  try {',
  "    const ex = require('./brain/expert');",
  '    const u = ex.lastUserText(messages);',
  '    let blocked = false;',
  '    try {',
  "      if (typeof gate === 'undefined' || !gate || typeof gate.classify !== 'function') {",
  "        ex.warn('GATE-UNAVAILABLE: 宿主 gate 变量名或 classify 签名与 15:26 快照不同，专家层保守弃权');",
  '        blocked = true;',
  '      } else {',
  '        const lists = {',
  "          blacklist: (typeof scheduler !== 'undefined' && scheduler.blacklist) || [],",
  "          whitelist: (typeof scheduler !== 'undefined' && scheduler.whitelist) || [],",
  "          greylist: (typeof mindState !== 'undefined' && Array.isArray(mindState.greylist)) ? mindState.greylist : []",
  '        };',
  "        const cls = gate.classify({ id: 'reply', skillId: 'chat', text: u }, lists);",
  '        blocked = !!(cls && (cls.blocked || cls.duty));   // 结构化布尔，不依赖中文文案',
  '      }',
  "    } catch (_) { ex.warn('GATE-THROW: gate.classify 抛错，专家层保守弃权'); blocked = true; }",
  '    const hit = ex.answer(u, {',
  "      petId: (opts && opts.petId) || 'default',",
  '      history: messages,',
  '      boundaryBlocked: blocked',
  '    });',
  "    if (hit && hit.ok && typeof hit.text === 'string' && hit.text.trim()) return hit.text.trim();",
  '  } catch (_) { /* fail-closed：专家层失败等同没接，保持原行为 */ }',
].join('\n');

const PATCH = [
  '  /* === expert-framework v1.1 BEGIN === */',
  '  try {',
  '    /* 自选开关：关掉时整层不跑，行为与未装专家层逐字一致 */',
  '    if (!((typeof config !== \'undefined\') && config && config.expert && config.expert.enabled === false)) {',
  "      const ex = require('./brain/expert');",
  '      const u = ex.lastUserText(messages);',
  '      let blocked = false;',
  '      try {',
  "        if (typeof gate === 'undefined' || !gate || typeof gate.classify !== 'function') {",
  "          ex.warn('GATE-UNAVAILABLE: 宿主 gate 变量名或 classify 签名与 15:26 快照不同，专家层保守弃权');",
  '          blocked = true;',
  '        } else {',
  '          const lists = {',
  "            blacklist: (typeof scheduler !== 'undefined' && scheduler.blacklist) || [],",
  "            whitelist: (typeof scheduler !== 'undefined' && scheduler.whitelist) || [],",
  "            greylist: (typeof mindState !== 'undefined' && Array.isArray(mindState.greylist)) ? mindState.greylist : []",
  '          };',
  "          const cls = gate.classify({ id: 'reply', skillId: 'chat', text: u }, lists);",
  '          blocked = !!(cls && (cls.blocked || cls.duty));   // 结构化布尔，不依赖中文文案',
  '        }',
  "      } catch (_) { ex.warn('GATE-THROW: gate.classify 抛错，专家层保守弃权'); blocked = true; }",
  '      /* 阶段 2 风格上下文：只读宿主已有的性格特质 / 心情读数，零新增 IPC */',
  '      let styleCtx = null;',
  '      try {',
  "        const traits = (persona && persona.profile && Array.isArray(persona.profile.traits))",
  "          ? persona.profile.traits.map((t) => String((t && t.id) || '')).filter(Boolean) : [];",
  '        let mood = null;',
  "        try { const m = currentMental(); if (m) mood = { label: m.label, valence: m.valence, arousal: m.arousal }; } catch (_) {}",
  '        styleCtx = { traits, mood };',
  '      } catch (_) { styleCtx = null; }',
  '      const hit = ex.answer(u, {',
  "        petId: (opts && opts.petId) || 'default',",
  '        history: messages,',
  '        boundaryBlocked: blocked,',
  '        style: styleCtx',
  '      });',
  "      if (hit && hit.ok && typeof hit.text === 'string' && hit.text.trim()) return hit.text.trim();",
  '    }',
  '  } catch (_) { /* fail-closed：专家层失败等同没接，保持原行为 */ }',
  '  /* === expert-framework v1.1 END === */',
].join('\n');

function anchorIndexes(src) {
  const out = [];
  let i = 0, inBlock = false;
  while (i < src.length) {
    if (!inBlock && src.startsWith('/*', i)) { inBlock = true; i += 2; continue; }
    if (inBlock && src.startsWith('*/', i)) { inBlock = false; i += 2; continue; }
    if (!inBlock && src.startsWith(ANCHOR, i)) {
      const lineStart = src.lastIndexOf('\n', i) + 1;
      const lineHead = src.slice(lineStart, i);
      if (!/^\s*\/\//.test(lineHead)) out.push(i);
    }
    i++;
  }
  return out;
}

function installed(src) { return MARK_RE.test(src); }

function status() {
  if (!fs.existsSync(MAIN)) return { ok: false, reason: 'MAIN-NOT-FOUND', hint: HINT };
  const src = fs.readFileSync(MAIN, 'utf8');
  return {
    ok: true, installed: installed(src), version: src.includes('v1.1 BEGIN') ? 'v1.1' : (installed(src) ? 'v1.0' : 'none'),
    anchorCount: anchorIndexes(src).length, backup: fs.existsSync(BAK), main: MAIN,
  };
}

function revert() {
  if (!fs.existsSync(MAIN)) return { ok: false, reason: 'MAIN-NOT-FOUND', hint: HINT };
  let src = fs.readFileSync(MAIN, 'utf8');

  // ① BEGIN/END 标记块：兼容任意小版本
  const blockRe = /^ *\/\* === expert-framework v1\.\d+ BEGIN === \*\/\r?\n[\s\S]*?^ *\/\* === expert-framework v1\.\d+ END === \*\/\r?\n?/m;
  if (blockRe.test(src)) {
    fs.writeFileSync(MAIN, src.replace(blockRe, ''), 'utf8');
    return { ok: true, reverted: 'mark-block', note: '按 BEGIN/END 标记切除，apply 后的无关改动全部保留' };
  }
  // ② 当前 PATCH 精确切除
  const cur = '\n' + PATCH;
  if (src.includes(cur)) {
    fs.writeFileSync(MAIN, src.replace(cur, ''), 'utf8');
    return { ok: true, reverted: 'exact-current', note: '只移除当前补丁块，无关改动保留' };
  }
  // ③ v1.0 旧补丁精确切除（给已装机用户平滑升级用）
  const legacy = '\n' + LEGACY_PATCH;
  if (src.includes(legacy)) {
    fs.writeFileSync(MAIN, src.replace(legacy, ''), 'utf8');
    return { ok: true, reverted: 'exact-legacy', note: '已切除 v1.0 旧补丁，可用 --apply 打 v1.1' };
  }
  // ④ 都没有：才回退整份备份，并如实申报代价
  if (!fs.existsSync(BAK)) return { ok: false, reason: 'PATCH-NOT-FOUND-NO-BACKUP' };
  fs.writeFileSync(MAIN, fs.readFileSync(BAK, 'utf8'), 'utf8');
  return {
    ok: true, reverted: 'backup-fallback',
    note: '补丁块已被人工改过，回退整份备份；此路径会吞掉 apply 之后的无关改动（已申报）',
  };
}

function apply(dry) {
  if (!fs.existsSync(path.join(APP, 'brain', 'expert', 'index.js'))) {
    return { ok: false, reason: 'PAYLOAD-MISSING', hint: HINT };
  }
  if (!fs.existsSync(MAIN)) return { ok: false, reason: 'MAIN-NOT-FOUND', hint: HINT };
  let src = fs.readFileSync(MAIN, 'utf8');
  let upgradedFrom = null;
  if (src.includes('v1.1 BEGIN')) {
    if (src.includes('\n' + PATCH)) return { ok: true, reason: 'ALREADY-INSTALLED', version: 'v1.1', written: 0 };
    /* v1.6.1：PATCH 内容改过（typeof config 守卫）但标记仍是 v1.1 ——
       必须按标记块切除旧内容再打新块，否则「ALREADY-INSTALLED」会把
       修好的守卫永远挡在门外。 */
    const blockRe = /^ *\/\* === expert-framework v1\.\d+ BEGIN === \*\/\r?\n[\s\S]*?^ *\/\* === expert-framework v1\.\d+ END === \*\/\r?\n?/m;
    if (!blockRe.test(src)) return { ok: false, reason: 'V11-BLOCK-UNREMOVABLE' };
    src = src.replace(blockRe, '');
    upgradedFrom = 'v1.1-old';
  }

  // 已装 v1.0 → 先精确切除旧块，再打新块（不回退整份备份）
  const legacy = '\n' + LEGACY_PATCH;
  if (installed(src)) {
    if (src.includes(legacy)) { src = src.replace(legacy, ''); upgradedFrom = 'v1.0'; }
    else {
      const blockRe = /^ *\/\* === expert-framework v1\.\d+ BEGIN === \*\/\r?\n[\s\S]*?^ *\/\* === expert-framework v1\.\d+ END === \*\/\r?\n?/m;
      if (blockRe.test(src)) { src = src.replace(blockRe, ''); upgradedFrom = 'marked-block'; }
      else return { ok: false, reason: 'OLD-PATCH-UNREMOVABLE', note: '检测到旧补丁但无法安全切除，请先人工检查 main.js' };
    }
  }
  const idxs = anchorIndexes(src);
  if (idxs.length !== 1) return { ok: false, reason: 'ANCHOR-NOT-FOUND', anchorCount: idxs.length };
  const next = src.slice(0, idxs[0] + ANCHOR.length) + '\n' + PATCH + src.slice(idxs[0] + ANCHOR.length);
  if (dry) return { ok: true, dryRun: true, anchorCount: 1, written: 0, upgradedFrom };
  if (!fs.existsSync(BAK_DIR)) fs.mkdirSync(BAK_DIR, { recursive: true });
  if (!fs.existsSync(BAK)) fs.writeFileSync(BAK, fs.readFileSync(MAIN, 'utf8'), 'utf8');
  fs.writeFileSync(MAIN, next, 'utf8');
  return { ok: true, anchorCount: 1, written: 1, upgradedFrom, backup: '.bak-expert-wire/main.js' };
}

function main() {
  const a = process.argv.slice(2);
  let r, mode;
  if (a.indexOf('--revert') >= 0) { r = revert(); mode = 'revert'; }
  else if (a.indexOf('--status') >= 0) { r = status(); mode = 'status'; }
  else { r = apply(a.indexOf('--dry-run') >= 0); mode = a.indexOf('--dry-run') >= 0 ? 'dry-run' : 'apply'; }
  console.log('WIRE expert-framework v1.1  [' + mode + ']');
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}

main();
