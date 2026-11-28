'use strict';
/**
 * 阶段1 离线向量补齐器（写入链零模型：addEvent 不调用本模块）。
 *
 * 扫 state.active + forgetting 的 entry.text，用本地 bge-small-zh ONNX 生成向量，
 * 写入 <dir>/embeddings.json（独立文件，向量本体不进 state.json），
 * 并给有向量的 entry.meta 打 embeddingId 引用（纯 id，不含向量）。
 *
 * 用法: node tools/embed-build.js <memoryDir> [--limit N]
 * 缺失模型 / 依赖时打印 status 并退出，不改动任何数据。
 */
const fs = require('node:fs');
const path = require('node:path');
const { LocalEmbedder } = require('../brain/embed');

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--'))
  || path.join(process.env.USERPROFILE || process.env.HOME || '', 'Desktop', '桌宠记忆', '记忆库');
const li = args.indexOf('--limit');
const limit = li >= 0 ? Number(args[li + 1]) : Infinity;

(async () => {
  const embedder = new LocalEmbedder();
  const st = embedder.status();
  if (!st.available) {
    console.error('[embed-build] 嵌入器不可用:', st.reason);
    process.exit(2);
  }
  const statePath = path.join(dir, 'state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const entries = [...(state.active || []), ...(state.forgetting || [])]
    .filter((e) => e && e.id && e.text);
  const targets = entries.slice(0, limit);
  console.log(`[embed-build] 待嵌入 ${targets.length}/${entries.length} 条，模型 ${st.model}`);

  const outPath = path.join(dir, 'embeddings.json');
  let existing = { version: 1, model: st.model, dim: st.dim, vectors: {} };
  if (fs.existsSync(outPath)) {
    try { existing = JSON.parse(fs.readFileSync(outPath, 'utf8')); } catch {}
    existing.vectors = existing.vectors || {};
  }

  const BATCH = 32;
  let done = 0;
  for (let i = 0; i < targets.length; i += BATCH) {
    const batch = targets.slice(i, i + BATCH).filter((e) => !existing.vectors[e.id]);
    if (!batch.length) continue;
    const vecs = await embedder.embed(batch.map((e) => e.text));
    batch.forEach((e, j) => {
      existing.vectors[e.id] = Array.from(vecs[j], (x) => Number(x.toFixed(5)));
      e.meta = e.meta || {};
      e.meta.embeddingId = e.id;
      e.meta.embeddingPending = false;   // 补齐后清除，与 addEvent 置位配对
    });
    done += batch.length;
    console.log(`[embed-build] ${done}/${targets.length}`);
  }

  // 收尾对账：所有已有向量的条目统一清 pending、补 embeddingId（覆盖历史数据与重复运行）
  let reconciled = 0;
  for (const e of entries) {
    if (existing.vectors[e.id]) {
      e.meta = e.meta || {};
      if (e.meta.embeddingPending !== false || e.meta.embeddingId !== e.id) {
        e.meta.embeddingPending = false;
        e.meta.embeddingId = e.id;
        reconciled++;
      }
    } else if (e.meta && e.meta.embeddingId === e.id) {
      // 引用存在但向量缺失（如向量文件被删）→ 重新标 pending，等待下次补齐
      e.meta.embeddingPending = true;
      delete e.meta.embeddingId;
      reconciled++;
    }
  }
  if (reconciled) console.log(`[embed-build] 对账修正 ${reconciled} 条`);

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(existing));
  // state.json 只写 embeddingId 引用，不写向量本体
  fs.writeFileSync(statePath, JSON.stringify(state));
  console.log(`[embed-build] 完成：${outPath}，向量 ${Object.keys(existing.vectors).length} 条`);
})().catch((e) => { console.error('[embed-build] 失败:', e.message); process.exit(1); });
