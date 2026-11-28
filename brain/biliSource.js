'use strict';
/* biliSource.js — P0 不阻碍地基 + 裁决 v2 / O6（parseSubs 接线）
 *
 * 纪律：零 B站网络实现、不读凭据；只 spawn 宿主机既有 tools/bili.mjs。
 * 任何失败一律结构化返回 { ok:false, degraded:true }，绝不 throw 到主进程。
 * v2：debrief(bvid, { subsText }) 支持外部字幕文件，经 biliParse.parseSubs 合入六路素材，
 *     parseSubs 由此获得真实调用点（原「接线或删除」二选一，取接线）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BV_RE = /^BV[0-9A-Za-z]{10}$/;
const DEFAULTS = Object.freeze({
  cliDir: process.env.PET_BILI_CLI_DIR || path.join(__dirname, '..', '..'),
  cliRel: 'tools/bili.mjs',
  feedTimeoutMs: 90 * 1000,
  debriefTimeoutMs: 120 * 1000,
  maxBytes: 8 * 1024 * 1024,
  cacheTtlMs: 30 * 60 * 1000,
  failThreshold: 3,
  coolDownMs: 10 * 60 * 1000,
});

function tryRequire(rel) { try { return require(rel); } catch (_) { return null; } }
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d || 0); }

function createSource(opts = {}) {
  const cfg = Object.assign({}, DEFAULTS, opts.cfg || {});
  const deps = opts.deps || {};
  const P = deps.parse || tryRequire('./biliParse');
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const cliPath = path.join(cfg.cliDir, cfg.cliRel);
  let fails = 0, openUntil = 0;
  const cache = new Map();

  function circuit() {
    if (now() < openUntil) return { ok: false, degraded: true, reason: 'circuit-open', retryAt: openUntil };
    return { ok: true };
  }
  function probe() {
    const c = circuit();
    if (!c.ok) return c;
    if (!fs.existsSync(cliPath)) {
      return { ok: false, degraded: true, reason: 'cli-missing', detail: cliPath,
        hint: '保持现有手动 JSON 评分 / 落库链路可用；不阻塞对话、心跳与日结' };
    }
    return { ok: true, cliPath };
  }

  function run(args, timeoutMs) {
    return new Promise((resolve) => {
      const t = Math.max(1000, num(timeoutMs, cfg.feedTimeoutMs));
      let out = '', err = '', done = false, killed = false, timer = null, cp = null;
      const finish = (r) => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(r); };
      timer = setTimeout(() => {
        killed = true; try { cp && cp.kill(); } catch (_) {}
        finish({ status: -1, out, err: err + '\n超时', timedOut: true });
      }, t);
      try {
        cp = spawn(process.execPath, [cfg.cliRel].concat(args.map(String)), {
          cwd: cfg.cliDir, windowsHide: true,
          env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
        });
      } catch (e) {
        return finish({ status: -1, out: '', err: String(e && e.message || e), spawnFailed: true });
      }
      cp.stdout && cp.stdout.on('data', (d) => {
        out += String(d);
        if (out.length > cfg.maxBytes) { killed = true; try { cp.kill(); } catch (_) {} }
      });
      cp.stderr && cp.stderr.on('data', (d) => { err += String(d); });
      cp.on('error', (e) => finish({ status: -1, out, err: String(e && e.message || e), spawnFailed: true }));
      cp.on('close', (code) => finish({ status: code, out, err, truncated: killed }));
    });
  }

  function onOk() { fails = 0; openUntil = 0; }
  function onFail(reason, r) {
    fails += 1;
    if (fails >= cfg.failThreshold) openUntil = now() + cfg.coolDownMs;
    return { ok: false, degraded: true, reason,
      detail: String((r && (r.err || r.out)) || '').slice(0, 400),
      fails, circuitOpen: now() < openUntil, fallback: 'manual' };
  }

  async function feed(n) {
    const p = probe();
    if (!p.ok) return Object.assign({ candidates: [], raw: '' }, p);
    const cnt = Math.max(1, Math.min(10, Math.round(num(n, 6))));
    const r = await run(['feed', '--n', String(cnt)], cfg.feedTimeoutMs);
    if (r.status !== 0) return onFail('feed-failed', r);
    onOk();
    let candidates = [];
    if (P && typeof P.parseFeed === 'function') {
      try { candidates = P.parseFeed(r.out) || []; } catch (_) { candidates = []; }
    }
    return { ok: true, degraded: false, source: 'cli', raw: r.out.slice(0, 4000), candidates };
  }

  async function debrief(bvid, o = {}) {
    const bv = String(bvid || '').trim();
    if (!BV_RE.test(bv)) return { ok: false, degraded: true, reason: 'bad-bvid', bvid: bv };
    const hit = cache.get(bv);
    if (hit && now() - hit.at < cfg.cacheTtlMs && !o.subsText) {
      return { ok: true, degraded: false, source: 'cache', cached: true, bvid: bv, raw: hit.out, parsed: hit.parsed };
    }
    const p = probe();
    if (!p.ok) return Object.assign({ bvid: bv, parsed: null, raw: '' }, p);
    const r = await run(['debrief', bv, '--no-frames'], cfg.debriefTimeoutMs);
    if (r.status !== 0) return Object.assign(onFail('debrief-failed', r), { bvid: bv, parsed: null });
    onOk();
    let parsed = null;
    if (P && typeof P.parseDebrief === 'function') {
      try { parsed = P.parseDebrief(r.out); } catch (_) { parsed = null; }
    }
    // O6：外部字幕文件 → 纯台词行；仅在 debrief 未自带字幕时合入，不覆盖已有素材
    let subsInjected = false;
    if (o.subsText && P && typeof P.parseSubs === 'function') {
      try {
        const lines = P.parseSubs(o.subsText) || [];
        if (lines.length && parsed && !(parsed.subtitles || []).length) {
          parsed.subtitles = lines.slice(0, 2000);
          subsInjected = true;
        }
      } catch (_) {}
    }
    cache.set(bv, { at: now(), out: r.out.slice(0, 6000), parsed });
    return { ok: true, degraded: false, source: 'cli', bvid: bv,
      raw: r.out.slice(0, 6000), parsed, subsInjected };
  }

  function toMaterial(parsed, o = {}) {
    const base = parsed || {};
    const clean = (x) => (Array.isArray(x) ? x : []).slice(0, 20)
      .map((v) => String(v == null ? '' : v).slice(0, 60)).filter(Boolean);
    if (P && typeof P.toMaterial === 'function') {
      try { return P.toMaterial(base, o); } catch (_) {}
    }
    return Object.assign({}, base, {
      subtitles: Array.isArray(o.subtitles) && o.subtitles.length ? o.subtitles : (base.subtitles || []),
      hotComments: base.hotComments || [],
      danmaku: base.danmakuHot || base.danmaku || [],
      frames: base.frames || [],
      likes: clean(o.likes), dislikes: clean(o.dislikes), seen: clean(o.seen),
      tastes: clean(o.likes),
    });
  }

  function stats() { return { fails, circuitOpen: now() < openUntil, retryAt: openUntil, cacheSize: cache.size, cliPath }; }
  return { probe, run, feed, debrief, toMaterial, stats, parse: P, cfg };
}

module.exports = { createSource, BV_RE, DEFAULTS };
