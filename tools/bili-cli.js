'use strict';
/* bili-cli.js — 真人确认的 B 站动作 CLI（宿主机运行）。
 *
 * 用法：
 *   node tools/bili-cli.js preview <action> --target <BV> --message "..."
 *   node tools/bili-cli.js go <action> --target <BV> --message "..." --confirm <token> --executor <模块路径>
 *
 * 安全：本 CLI 不内置任何 B 站网络实现、不读凭据、不自动登录。
 *       --executor 指向宿主机自己写的适配器（导出 async function(desc)->{ok,receipt,code,rpid}），
 *       由真人显式传入。没有 executor 时 --go 一律拒绝。凭据（credentials.json）只在该适配器里读，
 *       永不进入本包。风控码 10031/12051/12015 → 停止不重试。
 */
const path = require('path');
const actions = require('../brain/biliActions');

function argv() {
  const a = process.argv.slice(2), o = { _: [] };
  for (let i = 0; i < a.length; i++) {
    const s = a[i];
    if (s.startsWith('--')) { o[s.slice(2)] = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true; }
    else o._.push(s);
  }
  return o;
}
(async () => {
  const o = argv(), cmd = o._[0], action = o._[1];
  if (!['preview', 'go'].includes(cmd) || !action) {
    console.log('用法: bili-cli.js preview|go <action> --target <BV> [--message "..."] [--confirm <token>] [--executor <path>]');
    process.exit(2);
  }
  const params = { target: o.target, bvid: o.bvid, message: o.message, replyTo: o['reply-to'], via: o.via };
  if (cmd === 'preview') {
    const r = actions.preview(action, params);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 2);
  }
  // go：必须 --confirm；executor 显式注入
  let executor;
  if (o.executor) {
    try {
      const mod = require(path.resolve(process.cwd(), o.executor));
      executor = typeof mod === 'function' ? mod : mod.executor;
    } catch (e) { console.error('executor 加载失败:', e.message); process.exit(2); }
  }
  const r = await actions.execute(action, params, { confirm: o.confirm, executor });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
})();
