#!/usr/bin/env node
'use strict';
/**
 * v0.8.4 · 本机出厂/换脑「真跑」辅助（在宿主自己的机器上执行）
 * 修订 r4（v0.8.5）：宿主拍板两处后的收口，全部零调用可完成
 *  ★ BUG6 env 耦合（宿主回执精确抓出）：PET_LOCAL_MODEL 被绑在
 *    if (process.env.PET_LOCAL_BASE) 分支内 —— 端点来自 config、只额外给
 *    MODEL 时整段跳过，主流程落回 'local'，modelMeta.model 写成占位值。
 *    r4 → BASE 与 MODEL 彼此独立覆盖，任一即可生效。
 *  ★ config 自检：model 仍为 local/unknown/空时打 WARN，不再静默落盘。
 *  ★ --tidy-meta：零调用订正已落盘 modelMeta.model（不调模型、不重采样
 *    δ / rows / brainId / deviation / promptHash），修本次脏元数据。
 *  ★ 报告头改 v0.8.5；TASK_PROMPT 示例换占位符并禁止照抄示例词。
 *
 * 修订 r3：真跑回执后修「写入侧」三处（只改本文件，回滚重跑即可整理已落盘数据）
 *  ★ BUG3 派生词写错字段 + 刷全组：写入用 row.text，但模板行字段是 label；
 *    且 find 取同 parent 第一条 → calm 的 2 行全被刷成同一个词，原 label 还在，
 *    每行多一个重复 text。r3 → 按 parent 分组一一分配、写 label、不新增 text。
 *  ★ BUG4 静态/运行时口径错配：r2 用「末尾追加 Object.assign 运行时覆盖」
 *    写 anims.meta.js，而 assetLedger 是静态扫源码 /source:\s*'...'/，
 *    命中文件里原有的 source: 'template' → 台账仍报 template。
 *    r3 → 直接改 META 字面为 'model' 并注入 modelMeta，不再追加末尾段。
 *  ★ BUG5 meta.note 旧模板文案「阈值仍是纯函数常量」未随 source=model 更新。
 *    r3 → apply 时显式重写 note（保留「阈值由代码钳制」这半句正确部分）。
 *  ★ 另：TASK_PROMPT 补 ε 语义（相对母词倍率，不是第二张方向票），
 *    防模型把 ε 当方向票造成「意图双计」。
 *
 * 修订 r2：修两处 8.4 首版真 bug（均未污染任何数据，单文件替换即可）
 *
 *  ★ BUG1 config 定位不同源：首版只找 app 根 /config.json，而真实
 *    config.json 在 %LOCALAPPDATA%\StandalonePet\config.json（8.2 回执实证）。
 *    结果 brainId 恒 'unknown'，若 --apply 会把 unknown 写进 modelMeta，
 *    破坏 8.3 刚落地的换脑账本可比较性。
 *    r2：多候选定位 + 打印来源；--apply 时 brainId 仍为 unknown 直接拒绝。
 *  ★ BUG2 超时按「探测负载」设的：--probe 只要 8 token / 4s 能过，
 *    但 --dry-run 要 700 token / 8s，qwen3.5-4b-q4 根本跑不完 → 连续 DEGRADE。
 *    「探测成功 ≠ 任务能跑」，和 8.2「测了分支没测接线」同族。
 *    r2：默认 60s、可 --timeout=MS / PET_REGROW_TIMEOUT_MS 覆盖、
 *    max_tokens 700→420、prompt 允许只给有意见的项（不再强制 12 项全输出）。
 *
 * 用法：
 *   node tools/regrow-local.js --probe
 *   node tools/regrow-local.js --dry-run [--timeout=120000]
 *   node tools/regrow-local.js --apply  [--timeout=120000]
 *
 * 安全：
 *   · 端点白名单：仅 127.0.0.1 / localhost / ::1 + 8090/11434/8080/8000
 *   · 五态降级：不可达 / 超时 / 非法 JSON / 全零 / 超幅 → 两表保持原状
 *   · 超幅 |δ|>0.25 直接拒不钳制；禁数值字段一律整份拒
 *   · --apply 前备份两张表为 .bak-regrow84
 *   · 落盘带 { source, modelMeta{brainId,model,version,promptHash}, deviation }
 *   · brainId 未解析到 → --apply 拒绝（宁可不跑，不写脏账本）
 */
'use strict';

const fs = require('fs'), path = require('path'), http = require('http'), https = require('https'), crypto = require('crypto'), os = require('os');

const A = process.argv.slice(2);
/* v0.8.6 */ const VERBOSE86 = A.includes('--verbose');
/* v0.8.6 */ const REBUILD86 = A.includes('--rebuild-assets');
const PROBE = A.includes('--probe'), DRY = A.includes('--dry-run'), APPLY = A.includes('--apply');
const TIDY = A.includes('--tidy-meta');   // r4：零调用订正已落盘 model 名
const LOCAL_PORTS = new Set([8090, 11434, 8080, 8000]);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function argNum(name, dflt) {
  const hit = A.find((x) => x.startsWith('--' + name + '='));
  if (hit) { const n = Number(hit.split('=')[1]); if (Number.isFinite(n) && n > 0) return n; }
  return dflt;
}
const TIMEOUT = argNum('timeout', Number(process.env.PET_REGROW_TIMEOUT_MS) || 60000);
const MAX_TOKENS = argNum('max-tokens', 420);

function appRoot() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up, 'main.js'))) return up;
  console.error('[regrow84] 未找到 app 根目录（缺 main.js）。cwd=' + cwd);
  process.exit(1);
}
const ROOT = appRoot();
const P = (f) => path.join(ROOT, f);

/** 多候选定位 config.json，返回 { cfg, source }。与 main.js 的 loadConfig 同源优先。 */
function resolveConfig() {
  const la = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const ra = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [
    ['PET_CONFIG', process.env.PET_CONFIG],
    ['app/config.json', P('config.json')],
    ['LOCALAPPDATA/StandalonePet', path.join(la, 'StandalonePet', 'config.json')],
    ['APPDATA/StandalonePet', path.join(ra, 'StandalonePet', 'config.json')],
    ['app/resources/app', P('resources/app/config.json')],
  ];
  let merged = {}, source = '(none)';
  for (const [tag, f] of candidates) {
    if (!f) continue;
    try {
      const o = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (o && typeof o === 'object') { merged = Object.assign({}, merged, o); source = tag + ' :: ' + f; }
    } catch (_) {}
  }
  // ★ r4：BASE 与 MODEL 彼此独立，不再耦合在一个 if 里。
  //   只给 MODEL（端点来自 config）也必须生效 —— 这正是 r3 回执抓出的 bug。
  //   两者都只覆盖 chat 子对象，绝不因给了 env 就丢掉 config 里的 brainId。
  if (process.env.PET_LOCAL_BASE || process.env.PET_LOCAL_MODEL) {
    const chat = Object.assign({}, merged.chat || {});
    if (process.env.PET_LOCAL_BASE) chat.baseURL = process.env.PET_LOCAL_BASE;
    if (process.env.PET_LOCAL_MODEL) chat.model = process.env.PET_LOCAL_MODEL;
    merged.chat = chat;
    if (source === '(none)') source = 'env(LOCAL_BASE/LOCAL_MODEL)';
  }
  return { cfg: merged, source };
}
function endpointOK(u) {
  try {
    const x = new URL(u);
    return LOCAL_HOSTS.has(x.hostname) && (LOCAL_PORTS.has(Number(x.port)) || (x.port === '' && x.protocol === 'http:'));
  } catch (_) { return false; }
}

function post(base, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(base.replace(/\/+$/, '') + '/chat/completions');
    const body = JSON.stringify(payload);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: timeoutMs || TIMEOUT,
    }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('非法 JSON')); } });
    });
    req.on('timeout', () => { req.destroy(new Error('超时（' + (timeoutMs || TIMEOUT) + 'ms，可用 --timeout= 调大）')); });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

function extractText(r) {
  try { return String(r.choices[0].message.content || ''); } catch (_) { return ''; }
}
function promptHash(s) { return crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16); }
function backup(f) {
  const b = f + '.bak-regrow84';
  // ★ 已存在则不覆盖：保住【首份 template 备份】。重复 --apply / 不回滚
  //   直接重跑时，若在这里覆盖就会把回滚链刷成 model 态，回不去了。
  if (fs.existsSync(P(b)) || !fs.existsSync(P(f))) return;
  fs.writeFileSync(P(b), fs.readFileSync(P(f)));
}
function writeJSON(f, obj) { fs.writeFileSync(P(f), JSON.stringify(obj, null, 2) + '\n'); }

// 精简：允许只给「有意见」的几项，不强制 12 项全输出，缩短生成时间。
const TASK_PROMPT = [
  '你是桌宠人格出厂归类器。只输出一行 JSON，不要解释、不要 markdown。',
  '给部分母特质（3-6 个即可，不必全列）一个权重偏移 delta（-0.25..0.25，默认参考 0.50）；',
  '再给 1-3 条子特质派生词（中文 2-6 字）及相对偏移 epsilon（-0.5..0.5）。',
  '禁止 weight/threshold/score 等任何其它数值字段。',
  '★ epsilon 是【子词相对母词的倍率】：w(子词)=w(母词)×(1+epsilon)，只决定子词比母词强/弱多少；',
  '母词整体已由 delta 调过，epsilon 不是第二张方向票，别为了「再压一点」重复给同向值。',
  '同一 parent 若给多条，请给不同的词，不要重复。',
  '★ 下面的 <子词> 是占位符，禁止照抄示例里的任何具体词，必须自己造新词。',
  '格式：{"deltas":{"<母特质id>":0.08,"<母特质id>":-0.05},"derived":[{"parent":"<母特质id>","text":"<子词>","epsilon":0.2}]}',
  '可选 id：talkative, calm, lively, emotional, playful, curious, gentle, restless, patient, witty, humorous, taciturn',
].join('\n');

function parseProposal(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch (_) { return null; }
  if (!o || typeof o !== 'object' || !o.deltas || typeof o.deltas !== 'object') return null;
  for (const k of Object.keys(o)) if (k !== 'deltas' && k !== 'derived') return null;
  const deltas = {};
  for (const k of Object.keys(o.deltas)) {
    const d = Number(o.deltas[k]);
    if (!Number.isFinite(d)) return null;
    if (Math.abs(d) > 0.25) return null;               // 超幅「直接拒」，不钳制
    deltas[k] = Number(d.toFixed(4));
  }
  const derived = [];
  if (Array.isArray(o.derived)) {
    for (const d of o.derived) {
      if (!d || typeof d.parent !== 'string' || typeof d.text !== 'string') return null;
      const e = Number(d.epsilon);
      if (!Number.isFinite(e) || Math.abs(e) > 0.5) return null;
      for (const k of Object.keys(d)) if (k !== 'parent' && k !== 'text' && k !== 'epsilon') return null;
      derived.push({ parent: d.parent, text: String(d.text).slice(0, 12), epsilon: Number(e.toFixed(4)) });
    }
  }
  if (!Object.keys(deltas).length && !derived.length) return null;   // 全零 = 什么都没发生
  return { deltas, derived };
}

/** r4 零调用订正：只把已落盘 modelMeta.model 从占位值改成真名。
 *  不动 δ / rows / brainId / deviation / promptHash / source / note。 */
function tidyMeta(model, brainId, report) {
  const real = String(process.env.PET_LOCAL_MODEL || model || '').trim();
  if (!real || real === 'local' || real === 'unknown') {
    report.push('  RESULT: SKIP —— 未拿到真模型名（用 PET_LOCAL_MODEL 给，或先把 config.chat.model 补成真名）');
    report.push('  两表保持原状，不写盘');
    return false;
  }
  let changed = 0;
  // ① derived.data.json
  try {
    const f = 'brain/derived.data.json';
    const d = JSON.parse(fs.readFileSync(P(f), 'utf8'));
    if (d.meta && d.meta.source === 'model' && d.meta.model !== real) {
      backup(f);
      d.meta.model = real;
      writeJSON(f, d);
      changed++;
      report.push('  derived.data.json -> model: ' + d.meta.model + '（仅此一栏）');
    } else report.push('  derived.data.json -> 无需订正');
  } catch (e) { report.push('  derived.data.json -> 订正失败：' + e.message); }
  // ② anims.meta.js 的 modelMeta 字面（r3 写成静态可读，直接替换该段里的 model 值）
  try {
    const f = 'brain/anims.meta.js';
    let t = fs.readFileSync(P(f), 'utf8');
    const re = /("model"\s*:\s*")([^"]*)(")/g;
    const before = t;
    t = t.replace(re, (all, a, old, c) => (old === 'local' || old === 'unknown') ? a + real + c : all);
    if (t !== before) { backup(f); fs.writeFileSync(P(f), t); changed++; report.push('  anims.meta.js -> modelMeta.model 已订正'); }
    else report.push('  anims.meta.js -> 无需订正');
  } catch (e) { report.push('  anims.meta.js -> 订正失败：' + e.message); }
  report.push('  RESULT: TIDIED —— 零模型调用、零重采样；' + changed + ' 处订正，brainId 仍 ' + brainId);
  return true;
}

(async function main() {
  const { cfg, source } = resolveConfig();
  const base = (cfg.chat && cfg.chat.baseURL) || '';
  const model = (cfg.chat && cfg.chat.model) || 'local';
  const brainId = String(process.env.PET_BRAIN_ID || cfg.brainId || 'unknown');
  const report = [];
  report.push('REGROW REPORT v0.8.5  mode=' + (TIDY ? 'tidy-meta' : APPLY ? 'apply' : DRY ? 'dry-run' : 'probe'));
  report.push('  brainId: ' + brainId + '  (source: ' + source + ')');
  report.push('  endpoint: ' + (base || '(未配置)') + '  model: ' + model);
  report.push('  timeout: ' + TIMEOUT + 'ms  max_tokens: ' + MAX_TOKENS);
  // ★ r4 config 自检：占位值不再静默落盘
  if (!model || model === 'local' || model === 'unknown') {
    report.push('  WARN  config.chat.model 仍是占位值 "' + model + '"；');
    report.push('        建议把 config.json 的 chat.model 补成真模型名，或显式给 PET_LOCAL_MODEL。');
  }

  /* v0.8.6 资产重建分支：子情绪换脑重跑 / AFFINITY 离线归类 / 原始输出存档。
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
      console.log(report.join('\n'));
      fs.writeFileSync(P('REBUILD86_REPORT.txt'), report.join('\n') + '\n');
      return;
    }
  }
  // ★ r4：零调用订正，优先于所有端点逻辑
  if (TIDY) {
    tidyMeta(model, brainId, report);
    console.log(report.join('\n'));
    fs.writeFileSync(P('REGROW84_REPORT.txt'), report.join('\n') + '\n');
    return;
  }

  // ★ 硬闸门：宁可不跑，也不把 unknown 写进 modelMeta 污染换脑账本
  if (APPLY && brainId === 'unknown') {
    report.push('  RESULT: REFUSE —— brainId 未解析到，禁止 --apply（会把 unknown 写进 modelMeta）。');
    report.push('  修复：确认 %LOCALAPPDATA%\\StandalonePet\\config.json 含 brainId，');
    report.push('        或用 PET_CONFIG=<config.json 绝对路径> / PET_BRAIN_ID=<b_xxx> 显式给。');
    report.push('  两表保持原状，不写盘');
    console.log(report.join('\n'));
    fs.writeFileSync(P('REGROW84_REPORT.txt'), report.join('\n') + '\n');
    return;
  }

  if (!base || !endpointOK(base)) {
    report.push('  RESULT: SKIP —— 端点未配置或非白名单；两表保持原状，逐条等同什么都没发生');
    report.push('  允许：127.0.0.1/localhost + 端口 ' + Array.from(LOCAL_PORTS).join('/'));
    console.log(report.join('\n'));
    if (APPLY) fs.writeFileSync(P('REGROW84_REPORT.txt'), report.join('\n') + '\n');
    return;
  }

  if (PROBE) {
    try {
      const r = await post(base, { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }, Math.min(TIMEOUT, 10000));
      report.push('  RESULT: OK —— 端点可达，choices=' + (Array.isArray(r.choices) ? r.choices.length : 0));
      report.push('  注意：probe 只验 8 token 的连通性，不代表 --dry-run 的真实负载能跑完。');
    } catch (e) {
      report.push('  RESULT: DEGRADE —— ' + String((e && e.message) || e) + '；两表保持原状');
    }
    console.log(report.join('\n'));
    return;
  }

  let proposal = null, degrade = '';
  try {
    const r = await post(base, { model, messages: [{ role: 'user', content: TASK_PROMPT }], temperature: 0.4, max_tokens: MAX_TOKENS });
    proposal = parseProposal(extractText(r));
    if (!proposal) degrade = '非法 JSON / 禁数值字段 / 超幅 / 全零';
  } catch (e) { degrade = String((e && e.message) || e); }

  if (!proposal) {
    report.push('  RESULT: DEGRADE —— ' + (degrade || '无有效提案') + '；两表保持原状，不写盘');
    report.push('  若原因是超时：加大 --timeout=120000；若模型输出不合格式，看上面原文判断。');
    console.log(report.join('\n'));
    if (APPLY) fs.writeFileSync(P('REGROW84_REPORT.txt'), report.join('\n') + '\n');
    return;
  }

  const deviation = Object.values(proposal.deltas).reduce((s, x) => s + Math.abs(x), 0) / Math.max(1, Object.keys(proposal.deltas).length);
  report.push('  proposal: deltas=' + Object.keys(proposal.deltas).length + ' derived=' + proposal.derived.length);
  report.push('  deviation: ' + deviation.toFixed(4));

  if (!APPLY) {
    report.push('  DRY-RUN：未写任何数据');
    console.log(report.join('\n'));
    return;
  }

  const meta = {
    brainId, model, version: 'v0.8.4', promptHash: promptHash(TASK_PROMPT),
    basedOn: 'g0=0.50', source: 'model', generatedAt: new Date().toISOString(),
  };

  // ① derived.data.json
  // ★ r3：按 parent 分组一一分配，写回模板行真实字段 label；不新增 text、
  //   不再让同 parent 的多行被 find 刷成同一个词。
  try {
    const f = 'brain/derived.data.json';
    backup(f);
    const d = JSON.parse(fs.readFileSync(P(f), 'utf8'));
    d.meta = Object.assign({}, d.meta, meta, {
      deviation: Number(deviation.toFixed(4)),
      note: '出厂/换脑归类产物；δ 以 g0 为参考一次固化，运行期只读；阈值仍由代码钳制。',
    });
    if (Array.isArray(d.rows)) {
      // 按 parent 把模型给的词排队，逐个分配给该 parent 的模板行
      const queue = {};
      for (const e of proposal.derived) (queue[e.parent] = queue[e.parent] || []).push(e);
      const used = [];
      for (const row of d.rows) {
        const q = queue[row.parent];
        if (!q || !q.length) continue;
        const e = q.shift();
        row.label = e.text;                    // ★ 用 label，不是 text
        row.epsilon = e.epsilon;
        row.source = 'model';
        delete row.text;                       // 清掉 r2 可能留下的重复字段
        used.push(e);
      }
      // 模型给多了、模板行不够 → 才补新行（带完整结构，不破坏下游校验）
      for (const parent of Object.keys(queue)) {
        for (const e of queue[parent]) {
          d.rows.push({
            id: 'd_' + parent + '_m' + (d.rows.length + 1),
            label: e.text, parent: e.parent, axis: parent, grade: 'mid',
            conflicts: [parent], synonyms: [], epsilon: e.epsilon, source: 'model',
          });
        }
      }
      report.push('  derived 分配: 模型 ' + proposal.derived.length + ' 条 → 覆盖 ' + used.length + ' 行 / 新增 ' +
        (proposal.derived.length - used.length) + ' 行');
    }
    d.meta.deltas = proposal.deltas;
    writeJSON(f, d);
    report.push('  derived.data.json -> source=model, rows=' + (d.rows ? d.rows.length : 0) + ', note 已更新');
  } catch (e) { report.push('  derived.data.json -> 写盘失败：' + e.message); }

  // ② anims.meta.js：★ r3 直接改 META 字面，不再追加运行时 Object.assign。
  //   assetLedger 是静态扫 /source:\s*'...'/，写「运行时覆盖」它读不到。
  try {
    const f = 'brain/anims.meta.js';
    backup(f);
    let t = fs.readFileSync(P(f), 'utf8');
    // 清掉 r2 留下的末尾段（若有），避免静态/运行时双口径
    const mark = '/* v0.8.4 regrow */';
    if (t.includes(mark)) t = t.slice(0, t.indexOf(mark)).replace(/\s*$/, '\n');
    const mm = JSON.stringify(meta);
    const line = t.match(/^(\s*)source:\s*'[^']*',/m);
    if (line) {
      const indent = line[1] || '  ';
      t = t.replace(line[0], line[0].replace(/source:\s*'[^']*'/, "source: 'model'") +
        '\n' + indent + 'modelMeta: ' + mm + ',');
      // 顺手把模板 note 也改掉
      t = t.replace(/note:\s*'模板降级产物[^']*'/,
        "note: '出厂/换脑归类产物；source/modelMeta 由 regrow 写入，静态可读。'");
    } else {
      // 兜底：没找到字面就在导出前插一段静态可读的声明
      t = t.replace(/module\.exports\s*=\s*\{/,
        "/* r3 静态可读 */\nconst META_R3 = " + mm + ";\nmodule.exports = {");
      t += "\n/* r3: source='model' */\n";
    }
    fs.writeFileSync(P(f), t);
    report.push("  anims.meta.js -> META.source='model'（字面，assetLedger 静态可读）");
  } catch (e) { report.push('  anims.meta.js -> 写盘失败：' + e.message); }

  report.push('  RESULT: APPLIED —— 模型贡献度 >0，旧版本可按 brainId 重放');
  report.push('  回滚：把 .bak-regrow84 两份改回原名即可');
  console.log(report.join('\n'));
  fs.writeFileSync(P('REGROW84_REPORT.txt'), report.join('\n') + '\n');
})().catch((e) => {
  console.error('[regrow84] ' + String((e && e.stack) || e));
  process.exit(1);
});
