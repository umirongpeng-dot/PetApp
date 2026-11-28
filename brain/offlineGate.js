'use strict';
/* offlineGate v3 — 对方闭合稿：改名 + allowEgress 硬条件 + 审计 */
const _audit = [];
function offlineGate(u, cfg) {
  let url;
  try { url = new URL(String(u || '')); } catch (_) { return { ok: false, reason: 'bad-url' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'bad-protocol' };
  const host = url.hostname.toLowerCase();
  if (host === '127.0.0.1' || host === '[::1]' || host === 'localhost' || host.endsWith('.localhost'))
    return { ok: true };
  if (cfg && cfg.localBase) {
    try {
      const lb = new URL(String(cfg.localBase));
      const lbH = lb.hostname.toLowerCase();
      const lbLoop = lbH === '127.0.0.1' || lbH === '[::1]' || lbH === 'localhost' || lbH.endsWith('.localhost');
      if (!lbLoop && cfg.allowEgress !== true)
        return { ok: false, reason: 'offline-not-authorized', detail: 'localBase 非回环且未显式 allowEgress' };
      // B-6：明确语义，不再假装有路径约束。
      // localBase 只写 host（pathname==='/'）= 显式 host 级授权，放行该 host 全部路径；
      // 要限定路径必须写完整 localBase（如 https://host/v1），此时做精确/前缀比对。
      // 审计行带 scope，宿主一眼能看出这次授权覆盖的是 host 还是 path。
      const hostOnly = lb.pathname === '/';
      const pathOk = hostOnly
        ? true
        : (url.pathname === lb.pathname || url.pathname.startsWith(lb.pathname.replace(/\/$/, '') + '/'));
      if (url.protocol === lb.protocol && url.host === lb.host && pathOk) {
        if (!lbLoop) _audit.push({ at: Date.now(), type: 'offline-egress-granted',
          host: lb.host, scope: hostOnly ? 'host' : 'path', by: 'cfg.allowEgress' });
        return { ok: true };
      }
    } catch (_) {}
  }
  return { ok: false, reason: 'offline-not-authorized' };
}
module.exports = { offlineGate, auditLog: () => _audit.slice() };
