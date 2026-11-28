#!/usr/bin/env node
'use strict';
/** v0.8.2 模块级单元验证（纯 require 真跑，不依赖 Electron） */
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = (() => {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'main.js'))) return cwd;
  return path.resolve(__dirname, '..');
})();
const M = (f) => require(path.join(ROOT, 'brain', f));
let P = 0, F = 0;
const t = (n, c, d) => { if (c) { P++; } else { F++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ver82-'));

const av = M('arousalV2.js'), rv = M('readV2M.js'), rh = M('relationsHooks.js');
const rel = M('relations.js'), dd = M('dataDir.js');

// A 轴
t('V1 静息 A = 0.3', av.fromSignals({ valence: 0 }) === 0.3);
t('V2 效价不再决定 A（同 V 不同信号）', av.independenceProbe(0.5).orthogonal);
t('V3 novelty 单调抬升', av.fromSignals({ novelty: 0.2 }) < av.fromSignals({ novelty: 0.9 }));
t('V4 urgency 单调抬升', av.fromSignals({ urgency: 0.1 }) < av.fromSignals({ urgency: 0.8 }));
t('V5 interruption 单调抬升', av.fromSignals({ interruption: 0 }) < av.fromSignals({ interruption: 1 }));
t('V6 startle 单调抬升', av.fromSignals({ startle: 0 }) < av.fromSignals({ startle: 1 }));
t('V7 A 上界钳制', av.fromSignals({ valence: 1, novelty: 1, urgency: 1, interruption: 1, startle: 1 }) === 1);
t('V8 A 下界钳制', av.fromSignals({ valence: -1, novelty: -5, urgency: -5 }) >= 0);
t('V9 双指数 0min 保持原值', Math.abs(av.decay({ at: 1000, arousal: 0.8 }, 1000) - 0.8) < 0.001);
t('V10 双指数 12h 后仍有慢残留', av.decay({ at: 0, arousal: 0.9 }, 12 * 3600000) > 0.3);
t('V11 双指数不超过单指数', av.decay({ at: 0, arousal: 0.9 }, 60 * 60000) >= 0.3);
t('V12 常量导出完整', av.FAST_HALF_MIN === 20 && av.SLOW_HALF_MIN === 240 && !!av.W);

// (V,A,M) 读数
const base = rv.read({ memory: null, now: 1000, eventState: null });
t('V13 三维齐备', ['V', 'A', 'M'].every((k) => k in base.axes));
t('V14 旧字段兼容', ['valence', 'label', 'origin', 'intensity', 'baseline', 'event', 'arousal'].every((k) => k in base));
t('V15 arousalIndependent', base.arousalIndependent === true);
t('V16 M 默认形状稳定', Object.keys(base.M).sort().join(',') === 'about,pendingCount,sinceLastTalkMs,unresponded,warmth');
t('V17 M 不影响 valence', rv.read({ memory: null, now: 1000, M: { warmth: 3 } }).valence === base.valence);
t('V18 M 不影响 arousal', rv.read({ memory: null, now: 1000, M: { warmth: 3 } }).arousal === base.arousal);
t('V19 signals 抬升 A', rv.read({ memory: null, now: 1000, signals: { novelty: 1 } }).arousal > base.arousal);
t('V20 empty() 与 read() 形状一致', Object.keys(rv.empty().axes).join(',') === Object.keys(base.axes).join(','));
t('V21 eventArousal 快分量优先', rv.read({ memory: null, now: 1000, eventArousal: 0.85 }).arousal >= 0.3);
t('V22 eventState 衰减不越界', (() => { const a = rv.read({ memory: null, now: 100000, eventState: { at: 0, arousal: 0.9 } }).arousal; return a >= 0.3 && a <= 0.9; })());
t('V23 非法输入不抛', (() => { try { rv.read(null); rv.read({ eventState: 'bad' }); return true; } catch (_) { return false; } })());

// M 账本
const d = tmp(), now = Date.now();
t('V24 空账本从启用日起算', rel.view({ now, dir: d, brainId: 'b1' }).pendingCount === 0);
const h = rh.onHostMessage({ now, brainId: 'b1' }, d);
t('V25 onHostMessage ok', h.ok === true);
t('V26 interaction 让 sinceLastTalkMs 有值', Number.isFinite(rel.view({ now: now + 1, dir: d, brainId: 'b1' }).M.sinceLastTalkMs));
rh.onPetInitiative({ now: now + 2, valence: -0.4, brainId: 'b1' }, d);
t('V27 主动开口 → pendingCount=1', rel.view({ now: now + 3, dir: d, brainId: 'b1' }).M.pendingCount === 1);
const h2 = rh.onHostMessage({ now: now + 4, brainId: 'b1' }, d);
t('V28 宿主回应 → closure', !!h2.closure && rel.view({ now: now + 5, dir: d, brainId: 'b1' }).M.pendingCount === 0);
t('V29 重复 open 不重复计数', (() => { rh.onPetInitiative({ now: now + 6, brainId: 'b1' }, d); rh.onPetInitiative({ now: now + 7, brainId: 'b1' }, d); return rel.view({ now: now + 8, dir: d, brainId: 'b1' }).M.pendingCount === 1; })());
t('V30 日结超时闭合', (() => { const d2 = tmp(); rh.onPetInitiative({ now: now - rh.STALE_MS - 1, brainId: 'b1' }, d2); const r = rh.onDayRoll({ now, brainId: 'b1' }, d2); return r.closed === 1 && r.view.M.pendingCount === 0; })());
t('V31 未超时不自动销账', (() => { const d2 = tmp(); rh.onPetInitiative({ now: now - 1000, brainId: 'b1' }, d2); return rh.onDayRoll({ now, brainId: 'b1' }, d2).view.M.pendingCount === 1; })());
t('V32 换脑 KAPPA 降权', rel.KAPPA === 0.3);
t('V33 reset 墓碑截断非物理删', (() => { rel.clear({ now, brainId: 'b1' }, d); return rel.view({ now: now + 9, dir: d, brainId: 'b1' }).events === 0 && fs.existsSync(path.join(d, 'relations.jsonl')); })());

// dataDir noConfig
t('V34 noConfig 抛 E_DATA_DIR', (() => { try { dd.resolveDataDir({ noConfig: true }); return false; } catch (e) { return e.code === 'E_DATA_DIR'; } })());
t('V35 noConfig=false 正常解析', (() => { const x = tmp(); fs.writeFileSync(path.join(x, 'persona.json'), '{}'); return dd.resolveDataDir({ dataDir: x, noConfig: false }) === x; })());
t('V36 candidates 仍含多来源', dd.candidates(ROOT, {}).length >= 4);

console.log('VERIFY-82: ' + P + ' PASS / ' + F + ' FAIL');
process.exit(F > 0 ? 1 : 0);
