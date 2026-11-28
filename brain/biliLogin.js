/* biliLogin.js — 桌宠面板内二维码登录（自包含 CJS，复用 B 站官方 QR 协议）
 *
 * 用户授权：允许桌宠弹二维码，解决"桌宠无法登录"的情况。
 * 安全纪律（沿用原项目 dsh-bili-whale 的约定）：
 *   · 一个短命挑战一次登录；qrcode_key 只留在主进程内存，不出 IPC 给渲染层。
 *   · 渲染层只拿 { id, status, image(dataURL), account }——永不拿 cookie/key。
 *   · 凭据写回原项目路径 ~/.bili-ai/credentials.json，格式严格校验，失败不动旧凭据。
 *   · 过期 3 分钟、轮询 2 秒、HTTP 超时 15 秒。
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PASSPORT = 'https://passport.bilibili.com';
const INTERVAL = 2000;
const TTL = 180000;
const TERMINAL = new Set(['success', 'expired', 'cancelled', 'error']);
const CRED_FILE = path.join(os.homedir(), '.bili-ai', 'credentials.json');

class AuthError extends Error {
  constructor(msg) { super(msg); this.name = 'AuthError'; }
}

/** 严格校验凭据（对齐原项目 credentials.js 的 parseManualCookie） */
function validateCredentials(input) {
  const pick = (raw, key) => {
    const value = String(raw == null ? '' : raw).trim();
    const m = value.match(new RegExp('(?:^|;)\\s*' + key + '=([^;]+)', 'i'));
    return (m ? m[1] : value.replace(new RegExp('^' + key + '\\s*=', 'i'), ''))
      .replace(/^["'\s]+|["';\s]+$/g, '').trim();
  };
  const c = {
    sessdata: pick(input.SESSDATA || input.sessdata, 'SESSDATA'),
    bili_jct: pick(input.bili_jct || input.biliJct, 'bili_jct'),
    buvid3: pick(input.buvid3 || input.buvid, 'buvid3'),
  };
  if (c.sessdata.length < 20 || c.sessdata.length > 8192) throw new AuthError('SESSDATA 格式无效');
  if (!/^[0-9a-fA-F]{32}$/.test(c.bili_jct)) throw new AuthError('bili_jct 格式无效');
  if (Object.values(c).some((v) => /[\r\n;\x00-\x1f\x7f]/.test(v) || v.length > 8192)) throw new AuthError('凭据含非法字符');
  return c;
}

/** 保存凭据到原项目路径；先备份旧文件→写临时文件→verify 通过才改名，失败恢复备份。返回账号名（由 verify 注入校验）。 */
async function saveCredentials(c, verify, opts = {}) {
  const valid = validateCredentials(c);
  const credFile = (opts && opts.dataDir) ? path.join(opts.dataDir, 'credentials.json') : CRED_FILE;
  const dir = path.dirname(credFile);
  fs.mkdirSync(dir, { recursive: true });
  const backup = credFile + '.bak';
  const tmp = path.join(dir, '.credentials.' + process.pid + '.' + Date.now() + '.tmp');

  // 旧凭据先备份到 .bak（只保留一份，失败可完整回滚）
  let hadOld = false;
  if (fs.existsSync(credFile)) {
    try { fs.copyFileSync(credFile, backup); hadOld = true; } catch (_) {}
  }
  let merged = valid;
  if (hadOld) {
    try { merged = Object.assign({}, JSON.parse(fs.readFileSync(backup, 'utf8')), valid); } catch (_) { merged = valid; }
  }
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });

  let account = null;
  for (let i = 0; i < 2 && !account; i++) {
    try { if (verify) account = await Promise.resolve(verify(valid)); } catch (_) {}
  }
  try {
    if (verify && !account) throw new AuthError('verify-failed');
    fs.renameSync(tmp, credFile);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    try {                                          // 失败恢复旧凭据
      if (hadOld) fs.copyFileSync(backup, credFile);
      else if (fs.existsSync(credFile)) fs.unlinkSync(credFile);
    } catch (_) {}
    throw new AuthError('登录态校验失败，凭据未采用（已恢复旧凭据）');
  }
  return account || null;
}

async function request(fetcher, url, { signal } = {}) {
  let res;
  try {
    res = await fetcher(url, {
      redirect: 'error',
      signal,
      headers: { 'user-agent': 'Mozilla/5.0', referer: PASSPORT + '/login' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const body = await res.json();
    if (body.code !== 0) throw new Error('code ' + body.code);
    return { data: body.data, res };
  } catch (e) {
    if (signal && signal.aborted) throw new AuthError('登录已取消。');
    throw new AuthError('B 站登录请求失败，请稍后重试。');
  }
}

/** 二维码登录会话管理器（单实例，一次一个挑战）
 *  opts: { fetch, now, render(url)->Promise<dataURL>, save(credentials)->account, credFile }
 */
class QrLogin {
  constructor(opts = {}) {
    this.fetch = opts.fetch || ((...a) => fetch(...a));
    this.now = opts.now || Date.now;
    this.render = opts.render || defaultRender;
    this.save = opts.save || ((c) => saveCredentials(c, opts.verify, opts) || null);
    this.credFile = opts.credFile || CRED_FILE;
    this.current = null;
    this.nextStart = 0;
  }
  state(s) {
    return {
      id: s.id, status: s.status, expiresAt: s.expiresAt,
      ...((s.status === 'waiting' || s.status === 'scanned') && s.image ? { image: s.image } : {}),
      ...(s.account ? { account: s.account } : {}),
      ...(s.error ? { error: s.error } : {}),
    };
  }
  check(s) {
    if (this.current !== s || (s.controller && s.controller.signal.aborted)) throw new AuthError('登录流程已失效，请重新扫码。');
    if (this.now() >= s.expiresAt) { s.status = 'expired'; throw new AuthError('二维码已过期，请重新生成。'); }
  }
  async start() {
    if (this.now() < this.nextStart) throw new AuthError('请稍等两秒后再生成二维码。');
    this.nextStart = this.now() + INTERVAL;
    this.cancel();
    const s = { id: crypto.randomUUID(), status: 'waiting', controller: new AbortController(), expiresAt: this.now() + TTL, nextPoll: this.now() + INTERVAL };
    this.current = s;
    try {
      const { data } = await request(this.fetch, PASSPORT + '/x/passport-login/web/qrcode/generate', { signal: s.controller.signal });
      this.check(s);
      let url;
      try { url = new URL(data && data.url); } catch (_) { throw new AuthError('二维码响应无效'); }
      if (![PASSPORT, 'https://account.bilibili.com'].includes(url.origin) || url.username || url.password ||
          typeof data.qrcode_key !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(data.qrcode_key))
        throw new AuthError('二维码响应无效');
      s.key = data.qrcode_key;
      s.image = await this.render(url.href);
      this.check(s);
      return this.state(s);
    } catch (e) {
      s.status = s.controller.signal.aborted ? 'cancelled' : 'error';
      delete s.key; delete s.image;
      throw e instanceof AuthError ? e : new AuthError('二维码生成失败，请重试。');
    }
  }
  async poll(id) {
    const s = this.current;
    if (!s || s.id !== id) throw new AuthError('登录流程已失效，请重新扫码。');
    if (TERMINAL.has(s.status)) return this.state(s);
    if (this.now() >= s.expiresAt) {
      s.status = 'expired'; s.controller.abort(); delete s.key; delete s.image;
      return this.state(s);
    }
    if (s.flight) return s.flight;
    if (this.now() < s.nextPoll) return this.state(s);
    s.nextPoll = this.now() + INTERVAL;
    s.flight = this.pollOnce(s).finally(() => { s.flight = null; });
    return s.flight;
  }
  async pollOnce(s) {
    try {
      const url = new URL('/x/passport-login/web/qrcode/poll', PASSPORT);
      url.searchParams.set('qrcode_key', s.key);
      const { data, res } = await request(this.fetch, url.href, { signal: s.controller.signal });
      this.check(s);
      const code = data && data.code;
      if (code === 86101) s.status = 'waiting';
      else if (code === 86090) s.status = 'scanned';
      else if (code === 86038) s.status = 'expired';
      else if (code === 0) {
        const values = {};
        const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() :
          (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
        for (const cookie of setCookies) {
          const pair = String(cookie).split(';', 1)[0], i = pair.indexOf('=');
          const name = pair.slice(0, i).trim();
          if (['SESSDATA', 'bili_jct', 'buvid3'].includes(name)) values[name] = pair.slice(i + 1).trim();
        }
        s.account = await this.save(values) || null;
        s.status = 'success';
      } else throw new AuthError('无法识别登录状态，请重新扫码。');
    } catch (e) {
      if (!TERMINAL.has(s.status)) {
        s.status = s.controller.signal.aborted ? 'cancelled' : 'error';
        s.error = e instanceof AuthError ? e.message : '登录未保存，请重新扫码。';
      }
    }
    if (TERMINAL.has(s.status)) { delete s.key; delete s.image; }
    return this.state(s);
  }
  cancel(id) {
    const s = this.current;
    if (!s || (id && s.id !== id)) return { status: 'cancelled' };
    if (!TERMINAL.has(s.status)) s.status = 'cancelled';
    try { s.controller.abort(); } catch (_) {}
    delete s.key; delete s.image;
    return this.state(s);
  }
}

/* 默认渲染：先按模块名 require('qrcode')，再逐个候选路径探测；全部失败则返回文本 URL 让面板自己渲染 */
async function defaultRender(url) {
  const candidates = ['qrcode'];
  const roots = [
    path.join(__dirname, '..'),                    // 应用根
    path.join(__dirname, '..', 'node_modules'),
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop'), // 原项目常见位置（不硬编码用户名）
  ];
  for (const root of roots) candidates.push(path.join(root, 'node_modules', 'qrcode'));
  for (const mod of candidates) {
    try {
      const QRCode = require(mod);
      if (QRCode && typeof QRCode.toDataURL === 'function')
        return await QRCode.toDataURL(url, { width: 220, margin: 2 });
    } catch (_) { /* 换下一个候选 */ }
  }
  return String(url || ''); // 无 qrcode 库时返回文本 URL，不返回 null
}

module.exports = { QrLogin, AuthError, validateCredentials, saveCredentials, CRED_FILE, defaultRender };
