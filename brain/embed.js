'use strict';
/**
 * 本地嵌入器（阶段1）：bge-small-zh-v1.5 ONNX，CPU 离线。
 *
 * 设计纪律：
 *  - 纯数值运算，不产生语义结论、不做决策、零云端调用。
 *  - 惰性加载：模型缺失 / 加载失败时 available()=false，recall 自动退回词表模式。
 *  - 分词与 Python 侧 tokenizers 对齐：BertNormalizer(lowercase=false) + BertPreTokenizer + WordPiece。
 *  - 池化 = last_hidden_state 的 attention-mask 均值（Xenova bge 未导出 pooler_output）。
 */
const fs = require('node:fs');
const path = require('node:path');

const CLS = '[CLS]', SEP = '[SEP]', PAD = '[PAD]', UNK = '[UNK]';
const MAX_LEN = 128;
// V1.0：中文标点恢复进词表单字（BGE vocab 含这些 token），不按分隔符丢弃。
const PUNCT = new Set(Array.from('，。！？、；：“”‘’（）'));

class LocalEmbedder {
  constructor(opts = {}) {
    this.modelDir = opts.modelDir || path.join(__dirname, '..', 'embed-model');
    this.maxLen = opts.maxLen || MAX_LEN;
    this._session = null;
    this._vocab = null;
    this._ort = null;
    this._failed = false;
    this._failReason = '';
    this._dim = null;   // V1.0：真实 tensor dim，未加载时 status() 报 'unknown'
  }

  available() {
    if (this._failed) return false;
    const onnx = fs.existsSync(path.join(this.modelDir, 'onnx', 'model.onnx'))
      || fs.existsSync(path.join(this.modelDir, 'onnx', 'model_quantized.onnx'));
    const vocab = fs.existsSync(path.join(this.modelDir, 'vocab.txt'));
    return onnx && vocab;
  }

  async _ensure() {
    if (this._session) return true;
    if (this._failed) return false;
    if (!this.available()) {
      this._failed = true;
      this._failReason = 'model or vocab missing at ' + this.modelDir;
      return false;
    }
    try {
      this._ort = require('onnxruntime-node');
      const modelPath = fs.existsSync(path.join(this.modelDir, 'onnx', 'model.onnx'))
        ? path.join(this.modelDir, 'onnx', 'model.onnx')
        : path.join(this.modelDir, 'onnx', 'model_quantized.onnx');
      // 不显式指定 provider：onnxruntime-node 默认即 CPU，显式 'CPUExecutionProvider' 在部分构建下反而报 backend not found
      this._session = await this._ort.InferenceSession.create(modelPath);
      const lines = fs.readFileSync(path.join(this.modelDir, 'vocab.txt'), 'utf8').split(/\r?\n/);
      this._vocab = new Map();
      lines.forEach((t, i) => { if (t) this._vocab.set(t, i); });
      this._idCls = this._vocab.get(CLS);
      this._idSep = this._vocab.get(SEP);
      this._idPad = this._vocab.get(PAD) ?? 0;
      this._idUnk = this._vocab.get(UNK) ?? 100;
      return true;
    } catch (e) {
      this._failed = true;
      this._failReason = e.message;
      return false;
    }
  }

  // BertNormalizer(clean_text, handle_chinese_chars, lowercase=false) + BertPreTokenizer
  _basicTokens(text) {
    const out = [];
    let buf = '';
    const flush = () => { if (buf) { out.push(buf); buf = ''; } };
    for (const ch of String(text)) {
      const code = ch.codePointAt(0);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { flush(); continue; }
      // CJK 统一表意文字：两侧加空格（handle_chinese_chars）
      if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0x3400 && code <= 0x4DBF)) {
        flush(); out.push(ch); continue;
      }
      // V1.0：中文标点作为单字 token 进词表；其余非字母数字仍视为分隔。
      if (PUNCT.has(ch)) { flush(); out.push(ch); continue; }
      if (/[\p{L}\p{N}]/u.test(ch)) { buf += ch; } else { flush(); }
    }
    flush();
    return out;
  }

  _wordpiece(token) {
    const chars = Array.from(token);
    const pieces = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let found = null;
      while (end > start) {
        const sub = chars.slice(start, end).join('');
        const cand = start === 0 ? sub : '##' + sub;
        if (this._vocab.has(cand)) { found = cand; break; }
        end--;
      }
      if (!found) { pieces.push(this._idUnk); start++; continue; }
      pieces.push(this._vocab.get(found));
      start = end;
    }
    return pieces;
  }

  _encode(text) {
    const ids = [this._idCls];
    for (const t of this._basicTokens(text)) {
      const p = this._wordpiece(t);
      if (ids.length + p.length + 1 > this.maxLen) break;
      ids.push(...p);
    }
    if (ids.length + 1 > this.maxLen) ids.length = this.maxLen - 1;
    ids.push(this._idSep);
    const mask = new Array(ids.length).fill(1);
    while (ids.length < this.maxLen) { ids.push(this._idPad); mask.push(0); }
    return { ids, mask };
  }

  /** 批量嵌入，返回 Float32Array[]（已 L2 归一化） */
  async embed(texts) {
    if (!await this._ensure()) throw new Error('embedder unavailable: ' + this._failReason);
    const enc = texts.map((t) => this._encode(t));
    const ids = new BigInt64Array(enc.flatMap((e) => e.ids).map(BigInt));
    const mask = new BigInt64Array(enc.flatMap((e) => e.mask).map(BigInt));
    const tt = new BigInt64Array(ids.length);
    const shape = [enc.length, this.maxLen];
    const feeds = {
      input_ids: new this._ort.Tensor('int64', ids, shape),
      attention_mask: new this._ort.Tensor('int64', mask, shape),
      token_type_ids: new this._ort.Tensor('int64', tt, shape),
    };
    const out = await this._session.run(feeds);
    const h = out.last_hidden_state.data;
    const dim = out.last_hidden_state.dims[2];
    this._dim = dim;   // V1.0：记录真实维度供 status() 读取
    const result = [];
    for (let b = 0; b < enc.length; b++) {
      const v = new Float32Array(dim);
      let cnt = 0;
      for (let i = 0; i < this.maxLen; i++) {
        if (enc[b].mask[i] !== 1) continue;
        cnt++;
        for (let d = 0; d < dim; d++) v[d] += h[b * this.maxLen * dim + i * dim + d];
      }
      if (cnt) for (let d = 0; d < dim; d++) v[d] /= cnt;
      let norm = 0; for (let d = 0; d < dim; d++) norm += v[d] * v[d];
      norm = Math.sqrt(norm) || 1;
      for (let d = 0; d < dim; d++) v[d] /= norm;
      result.push(v);
    }
    return result;
  }

  /** 同步可用性诊断 */
  status() {
    return {
      available: this.available(),
      modelDir: this.modelDir,
      failed: this._failed,
      reason: this._failReason,
      model: 'bge-small-zh-v1.5',
      // V1.0：真实 tensor dim；未加载/不可用时明确 'unknown'，不谎报 512。
      dim: this._dim || 'unknown',
    };
  }
}

/**
 * V1.0：新记忆 embeddingPending 的内部重算入口（供宿主显式调用，零云端）。
 * 默认只返回重算结果，directWrite:false；只有 o.directWrite===true 且给 dir 时才落 embeddings.json。
 */
async function recomputePending(input, opts) {
  const o = opts || {};
  const entries = Array.isArray(input) ? input
    : (Array.isArray(input && input.entries) ? input.entries
    : (Array.isArray(input && input.active) ? input.active : []));
  const pending = entries.filter((e) => e && e.id && e.meta && e.meta.embeddingPending === true);
  if (!pending.length) return { ok:true, count:0, vectors:{}, entries:[], directWrite:false };
  const emb = o.embedder || new LocalEmbedder();
  let vecs;
  try { vecs = await emb.embed(pending.map((x) => String(x.text || ''))); }
  catch (e) { return { ok:false, count:0, vectors:{}, entries:[], reason:String((e && e.message) || e) }; }
  const vectors = {}, updated = [];
  pending.forEach((entry, i) => {
    if (!vecs[i]) return;
    vectors[entry.id] = Array.from(vecs[i], (x) => Number(x.toFixed(5)));
    updated.push({ id: entry.id, embeddingId: entry.id, embeddingPending: false, vector: vectors[entry.id] });
  });
  if (o.directWrite === true && o.dir && updated.length) {
    try {
      const p = path.join(o.dir, 'embeddings.json');
      let store = { version:1, model:'bge-small-zh-v1.5', dim:updated[0].vector.length, vectors:{} };
      if (fs.existsSync(p)) {
        try { const d = JSON.parse(fs.readFileSync(p, 'utf8')); if (d && typeof d === 'object') store = Object.assign(store, d); }
        catch (_) {}
      }
      store.vectors = Object.assign(store.vectors || {}, vectors);
      fs.writeFileSync(p, JSON.stringify(store, null, 2) + '\n', 'utf8');
    } catch (_) { /* S5：写失败不影响返回的重算结果 */ }
  }
  return { ok:true, count:updated.length, dim:updated.length ? updated[0].vector.length : 'unknown',
    vectors, entries:updated, directWrite:false };
}

module.exports = { LocalEmbedder, recomputePending };
