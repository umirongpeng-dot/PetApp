'use strict';
/** 模型咨询支路状态面板 v3 · 只显示开关/预算/EMA，不打印 key
 *  第 9 条：data-dir 只走 resolvePaths；P3：回读 EMA；C-1：per-day used。 */
const fs=require('fs'),path=require('path');
const {resolveDataDir}=require('./resolvePaths');
const {loadCfg,DEFAULT_CFG,readTrace,dayKey,outboundAllowed}=require('../brain/concept/modelChannel');
const routing=require('../brain/concept/routing');
const argVal=(n)=>{const i=process.argv.indexOf(n);return i>=0?process.argv[i+1]:null;};
const d=resolveDataDir(argVal('--data-dir'));
if(!d){console.error('DATA-DIR-NOT-FOUND');process.exit(2);}
const c=loadCfg(), now=Date.now();
const used=readTrace(d,dayKey(now)).filter(t=>t.outbound===true).length;
const g=outboundAllowed(Object.assign({},c,{enabled:true}),d,now);
console.log('MODEL-CONSULT（咨询支路）');
console.log('  enabled        : '+c.enabled+'  (--provider-module / PET_CONCEPT_MODEL=1)');
console.log('  callsBudget    : '+c.callsBudget+'  per-DAY   used='+used+'  gate='+g.reason);
console.log('  timeoutMs      : '+c.timeoutMs+'   minConfidence='+c.minConfidence);
console.log('  apiKey         : '+(c.apiKey?'host-provided (not printed, not in pack)':'none'));
console.log('  apiEndpoint    : '+(c.apiEndpoint?c.apiEndpoint:'(unset)'));
console.log('  allowRawText   : '+c.allowRawText+'  ← 默认 false，原始文本不出站');
console.log('  routing EMA    : '+JSON.stringify(routing.emaByProvider(d)));
console.log('  trace schema   : 单次 resolve 一行 / hops[] / modelOutput / traceId');
console.log('NOTE: B-2 provider 只从 --provider-module 或 o.providers 注入，config 同名键不再生效。');
console.log('NOTE: 模型 confidence 只进 trace（5-2）；真机 4B/API 属宿主机验收项。');
