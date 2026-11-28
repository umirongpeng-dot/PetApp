'use strict';
/** 9.x 完整包安装器 · 字段级插入 + 幂等 + 回滚
 *  契约引用：不覆盖宿主 / 锚点唯一 / ANCHOR-NOT-FOUND 停止 / 三次指纹一致。
 *  本审阅件交付的是源码，安装器在工程验收阶段才执行；此处提供可跑实现供核对。 */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const SRC=path.resolve(__dirname,'..');
const ANCHOR='out.sort(';
const INSERT="  applyConceptBias(out, o.concepts);   /* 9.x 唯一使用点 */\n";
const HEAD="const { applyConceptBias } = require('./concept/recallBias');\n";
/** R2-7：纯文本 split 会把注释里的 `// out.sort(` 也当锚点，插入块落进注释行，
 *  安装却报 ok:true。这里按「行首非注释 + 不在块注释内」筛有效锚点。 */
function anchorIndexes(src){
  const idxs=[];const A=ANCHOR;let i=0;
  while((i=src.indexOf(A,i))!==-1){
    const ls=src.lastIndexOf('\n',i-1)+1, before=src.slice(ls,i);
    const open=(src.slice(0,i).match(/\/\*/g)||[]).length;
    const close=(src.slice(0,i).match(/\*\//g)||[]).length;
    if(!before.includes('//') && open===close) idxs.push(i);
    i+=A.length;
  }
  return idxs;
}
const MANIFEST='_install-code9x.json';
const BAK='.bak-code9x-full';
const PAYLOAD=['brain/concept','tools','claims'];
const ROOT_FILES=['order.manifest.json','CONTRACT-AMENDMENT-9x.md','README-FULL.md'];
function digest(p){return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');}
function walk(d){let out=[];for(const f of fs.readdirSync(d)){const p=path.join(d,f);
  if(fs.statSync(p).isDirectory())out=out.concat(walk(p));else out.push(p);}return out.sort();}
function listPayload(){
  let out=[];
  for(const rel of PAYLOAD)for(const f of walk(path.join(SRC,rel)))
    out.push(path.relative(SRC,f).replace(/\\/g,'/'));
  for(const f of ROOT_FILES)if(fs.existsSync(path.join(SRC,f)))out.push(f);
  return out.sort();
}
function install(root,opts){
  const o=opts||{}, dry=!!o.dryRun;
  if(!root||!fs.existsSync(root))return {ok:false,reason:'ROOT-NOT-FOUND'};
  const mem=path.join(root,'brain','memory.js');
  let src='';try{src=fs.readFileSync(mem,'utf8');}catch(_){src='';}
  // 锚点唯一才插；缺失或重复一律停止，绝不整文件覆盖
  const idxs=anchorIndexes(src), n=idxs.length;
  if(n!==1)return {ok:false,reason:'ANCHOR-NOT-FOUND',anchorCount:n};
  if(src.includes('applyConceptBias('))return {ok:false,reason:'ALREADY-INSTALLED'};
  const bakDir=path.join(root,BAK);
  const mf=path.join(root,MANIFEST);
  if(dry)return {ok:true,dryRun:true,files:listPayload().length,anchorCount:n,written:0};
  if(!fs.existsSync(bakDir))fs.mkdirSync(bakDir,{recursive:true});
  const installed=[];
  for(const rel of listPayload()){
    const from=path.join(SRC,rel),to=path.join(root,rel);
    fs.mkdirSync(path.dirname(to),{recursive:true});
    if(fs.existsSync(to)){
      const b=path.join(bakDir,rel.replace(/\//g,'__'));
      fs.mkdirSync(path.dirname(b),{recursive:true});
      fs.copyFileSync(to,b);
    }
    fs.copyFileSync(from,to);installed.push(rel);
  }
  fs.copyFileSync(mem,path.join(bakDir,'memory.js'));
  // R2-7：按精确索引插入，不 replace 全文（保留 CRLF / 插入块之外逐字节一致）
  const i=idxs[0];
  const patched=HEAD+src.slice(0,i)+INSERT+src.slice(i);
  fs.writeFileSync(mem,patched,'utf8');
  fs.writeFileSync(mf,JSON.stringify({installed,memory:true,at:Date.now()},null,2)+'\n','utf8');
  return {ok:true,installed:installed.length,memory:true};
}
function revert(root){
  if(!root||!fs.existsSync(root))return {ok:false,reason:'ROOT-NOT-FOUND'};
  const mf=path.join(root,MANIFEST),bakDir=path.join(root,BAK);
  if(!fs.existsSync(mf))return {ok:false,reason:'NO-INSTALL-RECORD'};
  // R2-6：备份缺失时原实现会删掉新装文件、跳过 memory.js 恢复，却报 ok:true；
  // 宿主以为回滚干净，真机一启动就 MODULE_NOT_FOUND。缺备份必须**零改动**明确拒绝。
  if(!fs.existsSync(bakDir)||!fs.existsSync(path.join(bakDir,'memory.js')))
    return {ok:false,reason:'BACKUP-MISSING'};
  const r=JSON.parse(fs.readFileSync(mf,'utf8'));
  for(const rel of r.installed){
    const to=path.join(root,rel),b=path.join(bakDir,rel.replace(/\//g,'__'));
    if(fs.existsSync(b))fs.copyFileSync(b,to);else fs.rmSync(to,{force:true});
  }
  const mb=path.join(bakDir,'memory.js');
  if(fs.existsSync(mb))fs.copyFileSync(mb,path.join(root,'brain','memory.js'));
  fs.rmSync(mf,{force:true});
  return {ok:true,reverted:r.installed.length};
}
function fingerprint(root){
  const files=walk(root).filter(p=>!p.includes(BAK)&&!p.endsWith(MANIFEST));
  const h=crypto.createHash('sha256');
  for(const f of files){h.update(path.relative(root,f).replace(/\\/g,'/'));h.update(fs.readFileSync(f));}
  return h.digest('hex');
}
module.exports={install,revert,fingerprint,listPayload,ANCHOR,INSERT,HEAD,MANIFEST,BAK};
if(require.main===module){
  const a=(n)=>{const i=process.argv.indexOf(n);return i>=0?process.argv[i+1]:null;};
  const root=a('--root');
  if(process.argv.includes('--probe')){
    const mem=root&&fs.existsSync(path.join(root,'brain','memory.js'))
      ?fs.readFileSync(path.join(root,'brain','memory.js'),'utf8'):'';
    console.log(JSON.stringify({anchorCount:anchorIndexes(mem).length,
      layout:fs.existsSync(path.join(root,'brain','memory.js'))?'brain/memory.js':'unknown'}));
  }else if(process.argv.includes('--revert'))console.log(JSON.stringify(revert(root)));
  else console.log(JSON.stringify(install(root,{dryRun:process.argv.includes('--dry-run')})));
}
