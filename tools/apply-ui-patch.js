#!/usr/bin/env node
/*
 * 桌宠 UI v0.5.5 幂等补丁
 * ------------------------------------------------------------
 * 在 resources\app\ 根目录运行：  node tools/apply-ui-patch.js
 * 可选：  --dry-run   只看会改什么，不写文件
 *         --revert    从 *.bak-ui 恢复（回滚到打补丁前）
 *
 * 为什么是「文本补丁」而不是「替换整份 panel.html / panel.js」：
 * 宿主本机的 renderer/ 可能已经有自己做的改动（例如 v0.5.1 心情卡加了
 * 唤醒 / 强度 / 归属 baseline / 死区中）。整文件覆盖会把那些改动冲掉。
 * 本脚本只做精确子串替换，锚点找不到就跳过并写进报告，绝不破坏文件。
 *
 * 所有替换都幂等：已打过的补丁不会重复插入；备份只保留第一次的原始版本。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DRY = process.argv.includes('--dry-run');
const REVERT = process.argv.includes('--revert');
const BACKUP_SUFFIX = '.bak-ui';

const FILES = {
  html: path.join(ROOT, 'renderer', 'panel.html'),
  js: path.join(ROOT, 'renderer', 'panel.js'),
  main: path.join(ROOT, 'main.js'),
};

/* [文件, 名称, 原串, 新串, 已打补丁的判据(可选)] */
const PATCHES = [
  ['html', '注入 ui-addons.js',
    '  <script src="panel.js"></script>',
    '  <script src="panel.js"></script>\n  <script src="ui-addons.js"></script>',
    'ui-addons.js'],

  ['html', '修正「同生日必得同一性格」',
    '；同生日必得同一性格',
    '；种子 = 出生日期 + 实例暗记，同生日也可能不同'],

  ['html', '修正「只按生日抽 3 个」',
    '（不选，只按生日抽 3 个）',
    '（不选，只按种子抽 3 个）'],

  ['html', '修正「出生日期作种子」',
    '出生日期作种子在二级库内确定性抽 3 个',
    '出生日期 + 实例暗记作种子，在发牌池内确定性抽 3 个'],

  ['html', '修正「姓名改为成长中新增性格的赋权种子」',
    '姓名改为成长中新增性格的赋权种子。',
    '姓名不参与首次抽牌，只影响销账补位时的候选权重。'],

  ['html', '修正「名字仅在首次生成时作种子」',
    '名字仅在首次生成时作种子',
    '名字不参与首次抽牌，只影响销账补位时的候选权重'],

  ['html', '修正「二级库」标题',
    '二级库（命名固化，历史修正只在此池内补位）',
    '发牌池（冻结根 + 已登记派生词，销账补位只在此池内取）'],

  ['js', '修复 /calibration 相对路径（file:// 下 Failed to fetch）',
    "const r = await fetch('/calibration');",
    "const r = await fetch('http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/calibration');"],

  ['js', '修正检索框「只按生日抽 3 个」',
    '（不选，只按生日抽 3 个）',
    '（不选，只按种子抽 3 个）'],

  ['main', '测试 IPC 放行 verify-offline',
    "|verify-traits)$/.test(String(id || ''))",
    "|verify-traits|verify-offline)$/.test(String(id || ''))",
    'verify-traits|verify-offline'],

  ['main', '测试 IPC 指向 tools/verify-offline.js',
    "const file = path.join(ROOT, 'brain', id + '.js');",
    "const file = String(id) === 'verify-offline'\n        ? path.join(ROOT, 'tools', 'verify-offline.js')\n        : path.join(ROOT, 'brain', id + '.js');",
    "String(id) === 'verify-offline'"],

  // v0.5.5：独立一处，专治「补丁内容升级但 marker 命中直接 SKIP」。
  // v0.5.4 打过的目录里已有上一处的长短串，但没有 existsSync 保护；
  // 若把保护内嵌进上一处，marker 会让它永远补不上（升级路径实测 FAIL）。
  ['main', 'opt:test:run 补文件存在性保护（兼容 v0.5.4 升级）',
    "const file = String(id) === 'verify-offline'\n" +
    "        ? path.join(ROOT, 'tools', 'verify-offline.js')\n" +
    "        : path.join(ROOT, 'brain', id + '.js');",
    "const file = String(id) === 'verify-offline'\n" +
    "        ? path.join(ROOT, 'tools', 'verify-offline.js')\n" +
    "        : path.join(ROOT, 'brain', id + '.js');\n" +
    "      // v0.5.5：文件不存在时给清晰提示（有文件就照常跑，绝不误删入口）\n" +
    "      if (!fs.existsSync(file)) return { ok: false, error: '该测试文件未随当前包提供：' + path.basename(file) };",
    '该测试文件未随当前包提供'],

  // v0.5.3：补完 v0.5.1 那个没走完的「顺手修」。
  // think.result() 顶层有 accDetail，但 main.js 手工挑字段构造 mindState.lastResult
  // 时漏了它 → 面板 /mind GET 永远读不到，UI 的截断详情卡片是空转。
  // 锚点在 main.js 恰好出现 2 次（自动 tick / 手动 think），一次替换两处都补上。
  ['main', 'lastResult 补 accDetail（两处）',
    'salience: r.salience, gateOpen: r.gateOpen, calls: r.calls,',
    "salience: r.salience, gateOpen: r.gateOpen, calls: r.calls, accDetail: r.accDetail || '',",
    'accDetail: r.accDetail'],

  // ── v0.5.4：真删 / 真合并，不再只贴警告卡 ──
  // 13 设置页三个模型字段与「模型」页 mBase/mKey/mModel 写同一份 config.chat，
  //    且 save() 每次都会把它们写回 → 模型页刚改的配置被设置页保存覆盖。
  //    三处一起删（DOM + fillSettings + save），缺一处就会让 panel.js 顶层抛 TypeError。
  ['html', '设置页移除重复的 3 个模型字段',
    '        <label class="field"><span>模型 Base URL</span><input id="baseURL" type="text" /></label>\n' +
    '        <label class="field"><span>API Key</span><input id="apiKey" type="password" /></label>\n' +
    '        <label class="field"><span>模型名</span><input id="model" type="text" /></label>',
    '        <!-- 模型配置统一在「模型」页：Base URL / API Key / 模型名 已从本页移除 -->',
    '模型配置统一在「模型」页'],

  ['js', 'fillSettings 不再读写 config.chat',
    "  $('baseURL').value = cfg.chat.baseURL || '';\n" +
    "  $('apiKey').value = cfg.chat.apiKey || '';\n" +
    "  $('model').value = cfg.chat.model || '';",
    '  // 模型字段已移至「模型」页，设置页不再读写 config.chat',
    '设置页不再读写 config.chat'],

  ['js', 'save() 不再覆盖 config.chat',
    "  next.chat.baseURL = $('baseURL').value.trim();\n" +
    "  next.chat.apiKey = $('apiKey').value.trim();\n" +
    "  next.chat.model = $('model').value.trim();",
    '  // config.chat 只由「模型」页写入，避免两处保存互相覆盖',
    'config.chat 只由「模型」页写入'],

  // 16a' 升级路径自愈：已打过 v0.5.4 的目录里，TESTS 那 5 行已被剪掉。
  //     v0.5.5「不再删」不会把它们加回来 → 必须显式恢复，否则本机有文件
  //     却没入口，正是 WorkBuddy 指出的误删。干净基线里 5 行本来就在，
  //     靠 marker 直接 SKIP，不产生 MISS。
  ['js', '恢复被 v0.5.4 误删的 5 组测试入口',
    '  // v0.4 分模块套件（44/18/31/31/35）未随当前包提供，已移除；统一用离线回归（85 项）',
    "  { id: 'test-memory', name: '记忆库（44 项）' },\n" +
    "  { id: 'test-taxonomy', name: '第三层分类（18 项）' },\n" +
    "  { id: 'test-schedule', name: '班排表（31 项）' },\n" +
    "  { id: 'test-persona', name: '人格（31 项）' },\n" +
    "  { id: 'test-mind', name: '思维层（35 项）' },",
    "id: 'test-memory'"],

  // 16 v0.5.5：撤销 v0.5.4 的无条件剪枝。WorkBuddy 实测本机生产目录里
  //    这 5 个 brain/test-*.js 全部存在（taxonomy 18/18、schedule 31/31 通过），
  //    云端包缺文件只是环境差异。入口一律保留，改由主进程按文件存在性下发，
  //    前端只隐藏「确实不存在」的项；检测失败(null)时降级为全显示，绝不误删。
  ['main', 'config:get 下发可用测试列表',
    "  ipcMain.handle('config:get', () => ({\n" +
    "    config,\n" +
    "    animations: allAnimations,\n" +
    "    petId: null,\n" +
    "  }));",
    "  ipcMain.handle('config:get', () => ({\n" +
    "    config,\n" +
    "    animations: allAnimations,\n" +
    "    petId: null,\n" +
    "    // v0.5.5：按文件存在性下发可用测试；null = 检测失败，前端降级为全显示\n" +
    "    availableTests: (() => {\n" +
    "      try {\n" +
    "        const ids = ['test-memory', 'test-taxonomy', 'test-schedule', 'test-persona',\n" +
    "          'test-mind', 'verify-traits', 'verify-offline'];\n" +
    "        return ids.filter((id) => fs.existsSync(id === 'verify-offline'\n" +
    "          ? path.join(ROOT, 'tools', 'verify-offline.js') : path.join(ROOT, 'brain', id + '.js')));\n" +
    "      } catch { return null; }\n" +
    "    })(),\n" +
    "  }));",
    'availableTests:'],

  ['js', '初始化时接收可用测试列表',
    "  const data = await petApi.getConfig();\n" +
    "  cfg = data.config;",
    "  const data = await petApi.getConfig();\n" +
    "  cfg = data.config;\n" +
    "  window.UI_TESTS_AVAILABLE = data.availableTests || null;\n" +
    "  if (typeof renderTestList === 'function') renderTestList();",
    'window.UI_TESTS_AVAILABLE'],

  ['js', '测试入口按文件存在性渲染（不误删）',
    "];\n" +
    "$('testList').innerHTML = TESTS.map((t) =>\n" +
    "  '<div class=\"opt-item\"><span class=\"nm\">' + t.name + '</span><button class=\"plain\" data-test=\"' + t.id + '\">运行</button></div>'\n" +
    ").join('');",
    "];\n" +
    "// v0.5.5：入口全部保留；只隐藏主进程确认不存在的测试文件。\n" +
    "function visibleTests() {\n" +
    "  return TESTS.filter((t) => !window.UI_TESTS_AVAILABLE || window.UI_TESTS_AVAILABLE.includes(t.id));\n" +
    "}\n" +
    "function renderTestList() {\n" +
    "  $('testList').innerHTML = visibleTests().map((t) =>\n" +
    "    '<div class=\"opt-item\"><span class=\"nm\">' + t.name + '</span><button class=\"plain\" data-test=\"' + t.id + '\">运行</button></div>'\n" +
    "  ).join('');\n" +
    "}\n" +
    "renderTestList();",
    'function visibleTests()'],

  ['js', '全部跑一遍也走可见列表',
    '  for (const t of TESTS) {',
    '  for (const t of visibleTests()) {',
    'for (const t of visibleTests())'],

  // 17 多宠物是伪功能：persona / memory / mind 全是全局单实例，
  //    addPet 只是复制 pets[0].persona，第二只会共用同一个她与同一份记忆库。
  //    隐藏按钮但保留 id（panel.js 顶层还绑着 addEventListener，删 DOM 会抛错）。
  ['html', '隐藏伪功能「添加 / 删除宠物」',
    '          <button id="addPet" class="plain">添加一只宠物</button>\n' +
    '          <button id="removePet" class="plain">删除当前宠物</button>',
    '          <button id="addPet" class="plain" hidden data-uiadd-legacy-pets>添加一只宠物</button>\n' +
    '          <button id="removePet" class="plain" hidden data-uiadd-legacy-pets>删除当前宠物</button>\n' +
    '          <div class="hint" data-uiadd-legacy-pets>多宠物为实验功能：人格 / 记忆 / 思维层目前是全局单实例，' +
    '添加的第二只会共用同一个她与同一份记忆库，已隐藏。</div>',
    'data-uiadd-legacy-pets'],
];

// v0.5.4：Windows 下 panel.html / panel.js 是 CRLF，多行锚点若写 \n 会全部 MISS。
// 读入统一成 \n 做匹配，落盘按原文件风格还原，备份 / 回滚仍是原始字节。
const CRLF = Object.create(null);
function read(file) {
  const t = fs.readFileSync(file, 'utf8');
  CRLF[file] = t.includes('\r\n');
  return t.replace(/\r\n/g, '\n');
}
function write(file, text) {
  if (!DRY) fs.writeFileSync(file, CRLF[file] ? text.replace(/\n/g, '\r\n') : text, 'utf8');
}

function doRevert() {
  const out = [];
  for (const [key, file] of Object.entries(FILES)) {
    const bak = file + BACKUP_SUFFIX;
    if (!fs.existsSync(bak)) { out.push('SKIP   ' + key + ' 无备份'); continue; }
    if (DRY) { out.push('WOULD  ' + key + ' 从备份恢复'); continue; }
    fs.copyFileSync(bak, file);
    out.push('OK     ' + key + ' 已从 ' + path.basename(bak) + ' 恢复');
  }
  return out;
}

function backup(file) {
  const bak = file + BACKUP_SUFFIX;
  if (!fs.existsSync(bak) && !DRY) fs.copyFileSync(file, bak);
  return bak;
}

function main() {
  const report = [];
  report.push('桌宠 UI v0.5.5 补丁报告（v0.5.3 的 12 处 + v0.5.4 的 4 处 + 本版 4 处存在性过滤）');
  report.push('时间：' + new Date().toLocaleString('zh-CN'));
  report.push('模式：' + (REVERT ? '回滚' : DRY ? '预演（不写文件）' : '应用'));
  report.push('根目录：' + ROOT);
  report.push('');

  for (const [key, file] of Object.entries(FILES)) {
    if (!fs.existsSync(file)) {
      report.push('ERROR  ' + key + ' 文件不存在：' + file);
      return report.concat(['', '已中止：请先确认在 resources\\app\\ 下运行。']);
    }
  }
  // v0.5.3：回滚只依赖 *.bak-ui 备份，与包内是否还有 ui-addons.js 无关。
  // 用户删掉 addon 后想靠 --revert 清场，不该被这个前置检查无谓中止。
  if (REVERT) {
    report.push(...doRevert());
    return report;
  }

  if (!fs.existsSync(path.join(ROOT, 'renderer', 'ui-addons.js'))) {
    report.push('ERROR  renderer/ui-addons.js 不在包内，无法注入。');
    return report.concat(['', '已中止：请把 UI 包完整解压覆盖后再跑。']);
  }

  const cache = {};
  for (const [key, file] of Object.entries(FILES)) cache[key] = read(file);
  let changed = 0, skipped = 0, missing = 0;

  for (const [key, name, from, to, marker] of PATCHES) {
    const text = cache[key];
    if (marker && text.includes(marker)) { report.push('SKIP   [' + key + '] ' + name + '（已打过）'); skipped++; continue; }
    if (!text.includes(from)) {
      // v0.5.3：原串没了但新串已在 → 确实已打过（文案替换没写 marker），
      // 应报 SKIP 而不是 MISS。MISS 只保留给「本机真的把那行改成了别的内容」。
      if (text.includes(to)) {
        report.push('SKIP   [' + key + '] ' + name + '（已打过 · 新文案在位）');
        skipped++;
        continue;
      }
      report.push('MISS   [' + key + '] ' + name + '（锚点未命中，本机文件可能已改过；未改动此行）');
      missing++;
      continue;
    }
    const next = text.split(from).join(to);
    cache[key] = next;
    report.push('OK     [' + key + '] ' + name + (next === text ? '（无变化）' : ''));
    if (next !== text) changed++;
  }

  if (!DRY) {
    for (const [key, file] of Object.entries(FILES)) {
      if (cache[key] !== read(file)) { backup(file); write(file, cache[key]); }
    }
  }

  report.push('');
  report.push('汇总：应用 ' + changed + ' 处，跳过 ' + skipped + ' 处，锚点未命中 ' + missing + ' 处。');
  report.push('');
  report.push('备份：首次运行时生成 renderer/panel.html.bak-ui / panel.js.bak-ui / main.js.bak-ui');
  report.push('回滚：node tools/apply-ui-patch.js --revert');
  report.push('验收：node tools/check-ui.js --deployed  （直接验当前目录，不造临时基线）');
  report.push('开发自检：node tools/check-ui.js');
  report.push('回归：npm run verify（85 项，与 UI 补丁无关，用于确认后端未被破坏）');
  report.push('');
  report.push('MISS 不算失败：说明本机那一行已被你自己改过，脚本按设计绕开，不覆盖。');
  return report;
}

const lines = main();
const text = lines.join('\n') + '\n';
console.log(text);
if (!REVERT && !DRY) {
  try { fs.writeFileSync(path.join(ROOT, 'UI_PATCH_REPORT.txt'), text, 'utf8'); }
  catch (e) { console.error('报告写入失败：' + e.message); }
}
