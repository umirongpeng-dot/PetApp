#!/usr/bin/env node
'use strict';
/** v0.8.5 补丁：两个宿主拍板决定的落地 + 一处 8.4 真 bug 修复。
 *  P1 brainGrowth.js  决定 B：assetLedger 双读数（主 2/2、全景 2/5 并列）
 *  P2 panel.js        修 8.4 真 bug：loadBrainGrowth 读顶层 → 读 s.ledger
 *  P3 panel.html      卡片显示主读数 / 全景 / model 名 / brainId
 *  P4 regrow-local.js r4（文件覆盖，带备份）：env 解耦、WARN、--tidy-meta、
 *                     报告头、prompt 占位符
 *
 * 用法：node tools/apply-85.js [--dry-run|--revert|--report]
 * 幂等：二次 OK=0 SKIP=4。MISS 不算失败（该行被本机改过，按设计绕开）。
 * 回滚：.bak-85 四份，保留全部既有补丁与本机增量。
 */
'use strict';
const fs = require('fs'), path = require('path');

const A = process.argv.slice(2);
const DRY = A.includes('--dry-run'), REVERT = A.includes('--revert'), REPORT = A.includes('--report');
const ROOT = (function () {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  const up = path.resolve(__dirname, '..');
  return fs.existsSync(path.join(up, 'main.js')) ? up : cwd;
})();
const P = (f) => path.join(ROOT, f);
const read = (f) => { try { return fs.readFileSync(P(f), 'utf8'); } catch (_) { return ''; } };

const PATCHES = [
  {
    id: 'P1-assetLedger-dual',
    file: 'brain/brainGrowth.js',
    skipIf: /rewritableContribution/,
    find: `  const contributed = out.filter((a) => a.source === 'model').length;
  return { assets: out, contributed, total: out.length,
    modelContribution: contributed === 0 ? 0 : Number((contributed / out.length).toFixed(3)) };
}`,
    replace: `  const contributed = out.filter((a) => a.source === 'model').length;
  /* v0.8.5 决定 B：主读数按「可被模型重标的资产」算，全景 2/5 并列保留。
   * 后 3 张（冻结基表 / 代码定子情绪库 / 权重台账）永不为 model，
   * 用 5 做分母会永远卡 0.4 且看起来像「只做了 40%」。 */
  const REWRITABLE85 = ['derived.data.json', 'anims.meta.js'];
  const rw = out.filter((a) => REWRITABLE85.indexOf(a.file) >= 0);
  const rwContributed = rw.filter((a) => a.source === 'model').length;
  return { assets: out, contributed, total: out.length,
    modelContribution: contributed === 0 ? 0 : Number((contributed / out.length).toFixed(3)),
    rewritableTotal: rw.length, rewritableContributed: rwContributed,
    rewritableContribution: rwContributed === 0 ? 0 : Number((rwContributed / Math.max(1, rw.length)).toFixed(3)) };
}`,
  },
  {
    id: 'P2-paneljs-ledger',
    file: 'renderer/panel.js',
    skipIf: /v0\.8\.5 ledger/,
    find: `async function loadBrainGrowth() {
  try {
    const s = await petApi.brainStatus();
    const out = document.getElementById("bgOut");
    const meta = document.getElementById("bgMeta");
    if (!out || !meta) return;
    const src = (s && s.source) || "template";
    out.textContent = "source=" + src + " · contribution=" +
      ((s && Number(s.modelContribution)) || 0).toFixed(3) + " · brainId=" + ((s && s.brainId) || "unknown");
    meta.textContent = JSON.stringify((s && s.assets) || {}, null, 2);
  } catch (e) { const o = document.getElementById("bgOut"); if (o) o.textContent = "读取失败：" + e.message; }
}`,
    replace: `async function loadBrainGrowth() {
  /* v0.8.5 ledger：8.4 读的是 s.source / s.modelContribution / s.assets 顶层，
   * 但 opt:brain:status 返回的是 {ok,brainId,growth,ledger,note} —— 卡片一直
   * 显示 source=template / contribution=0.000 / brainId=unknown。改读嵌套。 */
  try {
    const s = await petApi.brainStatus();
    const L = (s && s.ledger) || s || {};       // 兼容两种形状
    const out = document.getElementById("bgOut");
    const meta = document.getElementById("bgMeta");
    if (!out || !meta) return;
    const d = (L.assets || []).find((a) => a.file === "derived.data.json") || {};
    const main = Number(L.rewritableContribution || 0).toFixed(3);
    const full = Number(L.modelContribution || 0).toFixed(3);
    out.textContent = "已重标 " + (L.rewritableContributed || 0) + "/" + (L.rewritableTotal || 0) +
      " · 主读数 " + main + " ｜ 资产全景 " + (L.contributed || 0) + "/" + (L.total || 0) +
      " = " + full + " · brainId=" + ((s && s.brainId) || "unknown");
    const mm = (d.modelMeta && typeof d.modelMeta === "object") ? d.modelMeta : {};
    const line = document.getElementById("bgModel");
    if (line) line.textContent = "source=" + (d.source || "template") +
      " · model=" + (mm.model || "—") + " · deviation=" + (d.deviation || 0);
    meta.textContent = JSON.stringify(L.assets || {}, null, 2);
  } catch (e) { const o = document.getElementById("bgOut"); if (o) o.textContent = "读取失败：" + e.message; }
}`,
  },
  {
    id: 'P3-panelhtml-dual',
    file: 'renderer/panel.html',
    skipIf: /id="bgModel"/,
    find: `          <div class="row"><button id="bgRefresh" class="plain">刷新状态</button>
            <span id="bgOut" class="hint">未读取</span></div>`,
    replace: `          <div class="row"><button id="bgRefresh" class="plain">刷新状态</button>
            <span id="bgOut" class="hint">未读取</span></div>
          <!-- v0.8.5 决定 B：主读数（可重标 2 张）与资产全景（5 张）并列，不混成一个数 -->
          <div id="bgModel" class="hint" style="margin-top:4px">source / model / deviation 显示在这里。</div>
          <div class="hint" style="margin-top:2px">主读数只算可被模型重标的表；资产全景含冻结基表等永不重标项。</div>`,
  },
];

const FILE_COPY = { id: 'P4-regrow-r4', file: 'tools/regrow-local.js', src: path.join(__dirname, 'regrow-local.r4.js'), skipIf: /修订 r4（v0\.8\.5）/ };
const ALL = PATCHES.concat([FILE_COPY]);
const BAK = '.bak-85';

function probe() {
  const m = read('main.js'), t = read('tools/verify-83.js');
  return {
    v080: /readV2M|arousalV2/.test(m) || /v0\.8\.0/.test(m),
    v081: /opt:relations:view/.test(m),
    v082: /relations81|readV2M/.test(m),
    v083: /brainGrowth83|opt:brain:status/.test(m),
    v084: /growthAffinity|diaryDream/.test(m),
    webm: fs.existsSync(P('brain/anims.meta.js')),
  };
}

function doRevert() {
  let n = 0;
  for (const p of ALL) {
    const b = P(p.file + BAK);
    if (!fs.existsSync(b)) { console.log('  SKIP ' + p.file + '（无备份）'); continue; }
    fs.writeFileSync(P(p.file), fs.readFileSync(b)); n++;
    console.log('  RESTORED ' + p.file);
  }
  console.log('revert: restored=' + n + '（保留全部既有补丁与本机增量）');
}

function main() {
  if (REVERT) return doRevert();
  const pr = probe();
  const lines = ['UPDATE85_PATCH_REPORT.txt', 'mode: ' + (DRY ? 'dry-run' : REPORT ? 'report' : 'apply'),
    'probe: ' + JSON.stringify(pr), ''];
  if (REPORT) { console.log(lines.join('\n')); return; }
  let ok = 0, skip = 0, miss = 0;
  for (const p of ALL) {
    const raw = read(p.file);
    // ★ CRLF 归一化：find 串是 LF，生产目录可能是 CRLF。
    //   匹配前归一成 \n，写回时按原风格还原（落盘保持原样，不混行）。
    const crlf = /\r\n/.test(raw);
    const cur = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    const restore = (s) => crlf ? s.replace(/\n/g, '\r\n') : s;
    if (p.skipIf.test(cur)) { lines.push('  SKIP ' + p.id + '（已存在）'); skip++; continue; }
    if (p.src) {
      // 文件覆盖：先备份，再写 r4（按目标原风格还原）
      if (!fs.existsSync(P(p.file + BAK)) && fs.existsSync(P(p.file))) {
        if (!DRY) fs.writeFileSync(P(p.file + BAK), fs.readFileSync(P(p.file)));
        lines.push('  BACKUP ' + p.file + ': created');
      }
      if (!fs.existsSync(p.src)) { lines.push('  MISS  ' + p.id + '（包内缺 r4 源文件）'); miss++; continue; }
      if (!DRY) fs.writeFileSync(P(p.file), restore(fs.readFileSync(p.src, 'utf8').replace(/\r\n/g, '\n')));
      lines.push('  OK    ' + p.id); ok++; continue;
    }
    if (!cur.includes(p.find)) { lines.push('  MISS  ' + p.id + '（锚点未命中，按设计绕开不覆盖）'); miss++; continue; }
    if (!fs.existsSync(P(p.file + BAK))) {
      if (!DRY) fs.writeFileSync(P(p.file + BAK), fs.readFileSync(P(p.file)));
      lines.push('  BACKUP ' + p.file + ': created');
    }
    if (!DRY) fs.writeFileSync(P(p.file), restore(cur.replace(p.find, p.replace)));
    lines.push('  OK    ' + p.id); ok++;
  }
  lines.push('', 'summary: OK=' + ok + ' SKIP=' + skip + ' MISS=' + miss + ' filesChanged=' + (ok + skip));
  if (!DRY) fs.writeFileSync(P('UPDATE85_PATCH_REPORT.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

main();
