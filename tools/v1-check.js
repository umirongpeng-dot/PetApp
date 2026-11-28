'use strict';
/** V1.0 自检：静态契约 + 纯函数关键行为；不写用户数据目录。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra === undefined ? '' : String(extra).slice(0, 200)); }
}
function req(rel) { try { return require(path.join(ROOT, rel)); } catch (e) { return null; } }
function src(rel) { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (_) { return ''; } }

(async () => {
  const pkg = JSON.parse(src('package.json') || '{}');
  ok('version 1.0.0', pkg.version === '1.0.0', pkg.version);

  const mods = ['brain/llmGateway.js', 'brain/personConfig.js', 'brain/motivation.js', 'brain/attention.js',
    'brain/concept/semantic.js', 'brain/concept/consolidate.js', 'brain/concept/links.js'];
  for (const m of mods) ok('module ' + m, fs.existsSync(path.join(ROOT, m)));

  const gw = req('brain/llmGateway');
  ok('gateway exports', !!(gw && gw.chat && gw.budget && gw.publicConfig));
  ok('gateway decision local-only', !!(gw && gw._internal && !gw._internal.cloudAllowed({ cloudBase: 'http://evil.test/v1', cloudKey: 'k' })));
  ok('gateway local host allowed', !!(gw && gw._internal.localAllowed('http://127.0.0.1:8080/v1')));
  ok('gateway remote host blocked', !(gw && gw._internal.localAllowed('https://example.com/v1')));
  const pub = gw && gw.publicConfig(ROOT);
  ok('gateway no secret in publicConfig', !pub || !JSON.stringify(pub).includes('apiKey'));

  const pc = req('brain/personConfig');
  ok('personConfig axes', !!(pc && Array.isArray(pc.AXES) && pc.AXES.length === 5));
  ok('personConfig clamp', !!(pc && pc.CLAMP(9, 0, 1) === 1 && pc.CLAMP(-9, 0, 1) === 0));

  const mot = req('brain/motivation');
  if (mot) {
    const r = mot.compute({ boredom: 0.8, energy: 0.7, valence: 0.2, arousal: 0.4, intensity: 0.2, confidence: 0.9 });
    ok('motivation finite output', !!(r && Number.isFinite(r.value) && r.value >= 0 && r.value <= 1 && r.intent));
  } else ok('motivation finite output', false, 'module missing');

  const att = req('brain/attention');
  if (att) {
    const r = att.compete({ hostMessage: true, boredom: 0.9, novelty: 0.5 });
    ok('attention host priority', !!(r && r.focus === 'host'));
    const r2 = att.compete({ boredom: 0.7, novelty: 0.1 });
    const sumW = r2 ? Object.keys(r2.weights).reduce((s, k) => s + r2.weights[k], 0) : NaN;
    ok('attention weights finite', !!(r2 && r2.winner && Number.isFinite(sumW) && sumW > 0.99 && sumW < 1.01), sumW);
  } else ok('attention host priority', false, 'module missing');

  const affect = req('brain/affect');
  if (affect) {
    const neg = affect.matchWords('我不喜欢这个');
    const pos = affect.matchWords('我喜欢这个');
    ok('affect negation longest-match', !!neg && !!pos && neg.some(h => h.sign < 0) && !pos.some(h => h.sign < 0), JSON.stringify(neg));
  } else ok('affect negation longest-match', false, 'module missing');

  const sal = req('brain/salience');
  if (sal) {
    const a = sal.computeSalience({ boredom: 0.2, valence: 0, novelty: 0 });
    const b = sal.computeSalience({ boredom: 0.2, valence: 0, novelty: 1 });
    ok('salience novelty channel', !!(b.value > a.value), a.value + ' -> ' + b.value);
    ok('salience t1=0 guard', sal.computeSalience({ t1: 0, boredom: 0.5 }).parts && Number.isFinite(sal.computeSalience({ t1: 0, boredom: 0.5 }).value));
  } else ok('salience novelty channel', false, 'module missing');

  const mem = req('brain/memory');
  ok('memory exports weekKey/flushPending', !!(mem && typeof mem.weekKey === 'function'));
  if (mem && mem.Memory) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-v1-'));
    try {
      const m = new mem.Memory(dir);
      const w = m.weightOf({ initWeight: 1, halfLife: 0.01, lastUse: Date.now() - 86400000, uses: [], pin: false, hostBoost: 0 });
      ok('memory negative weight forgotten', !!(w && (w.forgotten || w.weight <= 0)), JSON.stringify(w));
      if (typeof m.flushPending === 'function') m.flushPending();
    } catch (e) { ok('memory negative weight forgotten', false, e.message); }
  }

  const rel = req('brain/relations');
  ok('relations EMA/ops', !!(rel && rel.KAPPA === 0.3 && typeof rel.interaction === 'function'));

  const ga = req('brain/growthAffinity');
  ok('growth AXIS_OPPOSITE present', !!(ga && ga.AXIS_OPPOSITE && ga.AXIS_OPPOSITE.sociability === 'taciturn'));

  const safety = req('brain/concept/safety');
  if (safety) {
    ok('safety arrays raw text blocked', !!safety.hasRawText({ cues: ['用户说了一段很长的原始对话内容文字用于出站测试'] }));
    ok('safety white payload ok', !!safety.ok({ positive: ['x'], negative: [], confidence: 0.6 }, 'proposal').ok);
  } else ok('safety arrays raw text blocked', false, 'module missing');

  const sem = req('brain/concept/semantic');
  const cons = req('brain/concept/consolidate');
  const links = req('brain/concept/links');
  ok('concept new modules exports', !!(sem && sem.proposeSemanticMerges && cons && cons.replay && links && links.proposeLinks));

  // 静态安全契约
  const mainSrc = src('main.js');
  ok('main http token gate', /x-pet-token/.test(mainSrc) && /HTTP_TOKEN_PATH/.test(mainSrc));
  ok('main debug gated', /PET_DEBUG/.test(mainSrc));
  ok('main before-quit cleanup', /before-quit/.test(mainSrc));
  ok('main secret redaction', /cloudKey[^\n]{0,60}'\*\*\*'/.test(mainSrc) || /apiKey[^\n]{0,60}'\*\*\*'/.test(mainSrc));
  ok('main no wildcard CORS', !/'access-control-allow-origin'\s*:\s*'\*'/.test(mainSrc));
  const preloadSrc = src('preload.js');
  ok('preload token/ipc', /httpToken/.test(preloadSrc) && /llmPublic/.test(preloadSrc));
  const panelSrc = src('renderer/panel.js');
  ok('panel sends token', /x-pet-token/.test(panelSrc) && /petFetch/.test(panelSrc));
  ok('panel no self-fetch recursion', !/return await petFetch\(url, o\)/.test(panelSrc));
  const html = src('renderer/panel.html') + src('renderer/index.html');
  ok('CSP installed', /Content-Security-Policy/.test(html));

  const biAct = src('brain/biliActions.js');
  ok('bili token nonce', /randomBytes\(12\)/.test(biAct) && /createdAt/.test(biAct));
  const biLogin = src('brain/biliLogin.js');
  ok('bili credentials backup', /\.bak/.test(biLogin) && !/C:\/Users\/Administrator/.test(biLogin));
  const biModel = src('brain/biliModel.js');
  ok('bili model gateway', /llmGateway/.test(biModel));

  // 全量语法
  let bad = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (f === '.v1-backup' || f === 'node_modules') continue;
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (f.endsWith('.js') && !f.endsWith('.bak')) {
        try { new (require('vm').Script)(fs.readFileSync(p, 'utf8'), { filename: p }); } catch (e) { bad.push(path.relative(ROOT, p)); }
      }
    }
  };
  walk(ROOT);
  ok('syntax all js', bad.length === 0, bad.join(','));

  console.log(`\nV1.0 CHECK: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('V1 CHECK CRASH', e); process.exit(2); });
