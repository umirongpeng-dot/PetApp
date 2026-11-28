/* biliParse.js — 把原项目 dsh-bili-whale 的纯文本产出解析成桌宠素材 JSON（纯函数，可离线验证） */
'use strict';

/** debrief 文本报告 → 六路素材（字幕/热评/弹幕热区/封面/简介/标题） */
function parseDebrief(text) {
  const s = String(text || '').slice(0, 20000); // 外部文本先限长，再做正则
  const m = {};
  m.title = ((s.match(/^标题:\s*(.{1,500})$/m) || [])[1] || '').trim();
  m.bvid = ((s.match(/\b(BV[0-9A-Za-z]{10})\b/) || [])[1] || '').trim();
  m.desc = ((s.match(/^简介:\s*(.{1,1000})$/m) || [])[1] || '').trim();
  const cover = (s.match(/^(.{1,500}\.(?:jpg|png|webp))\s*（交给/m) || [])[1];
  m.cover = cover || '';

  // 弹幕热区：抓所有「弹幕: xxx×n | yyy×m」行，桶序号近似 t（量词全部有上限，防 ReDoS）
  const danmaku = [];
  const hotRe = /弹幕:\s*(.{1,1000})$/gm; let hm, bucket = 0;
  while ((hm = hotRe.exec(s))) {
    for (const seg of hm[1].split('|')) {
      const p = seg.trim().match(/^(.{1,500}?)×(\d{1,9})$/);
      if (p && Number(p[2]) > 0) danmaku.push({ text: p[1].trim() + '×' + p[2], t: bucket });
    }
    bucket++;
  }
  m.danmakuHot = danmaku;

  // 热评：抓「👍   123  回复   4  uname: 正文」
  const comments = [];
  const cRe = /👍\s*(\d{1,9})\s*回复\s*\d{1,9}\s*\S{1,100}?:\s*(.{1,1000})$/gm; let cm;
  while ((cm = cRe.exec(s))) comments.push({ text: cm[2].trim(), like: Number(cm[1]) });
  m.hotComments = comments;

  // 字幕：优先「字幕: ♪ ... ♪」行；没有则从字幕文件外部注入
  const subs = [];
  const sRe = /字幕:\s*(.{1,1000})$/gm; let sm;
  while ((sm = sRe.exec(s))) if (sm[1].trim()) subs.push(sm[1].trim());
  m.subtitles = subs;
  m.frames = [];
  m.tastes = []; m.dislikes = []; m.seen = [];
  return m;
}

/** 字幕文件（可选 [时间] 前缀/序号/时间轴）→ 纯台词行 */
function parseSubs(text) {
  return String(text || '').slice(0, 20000).split(/\r?\n/)
    .map((l) => l.replace(/^\[[^\]]{0,200}\]\s*/, '').trim())
    .filter((l) => l && !/^\d+$/.test(l) && !l.includes('-->'));
}

/** feed 文本 → 候选 [{bvid,title,up,duration,danmaku,play}] */
function parseFeed(text) {
  const out = [];
  const s = String(text || '').slice(0, 20000);
  const re = /^\s*\d{1,6}\.\s*(BV[0-9A-Za-z]{10})\s+(\d{1,9})s\s+弹幕\s*(\d{1,9})\s+播放\s*(\d{1,12})\s+(.{1,300}?)\s+@([^\s]{1,100})/gm;
  let m;
  while ((m = re.exec(s))) {
    out.push({ bvid: m[1], duration: Number(m[2]), danmaku: Number(m[3]), play: Number(m[4]), title: m[5].trim(), up: m[6] });
  }
  // 兜底：只抓 BV + 标题
  if (!out.length) {
    const re2 = /\b(BV[0-9A-Za-z]{10})\b[^\n]{0,500}?\s{2,}([^\s@].{0,300}?)(?:\s+@|\s*$)/gm;
    while ((m = re2.exec(s))) out.push({ bvid: m[1], title: m[2].trim() });
  }
  return out;
}

/** 外部偏好/已看列表消毒：每项 60 字、最多 20 项 */
function cleanList(x) {
  return (Array.isArray(x) ? x : []).slice(0, 20)
    .map((v) => String(v == null ? '' : v).slice(0, 60)).filter(Boolean);
}

/** 把 debrief 素材 + 已有口味合并成 biliWhale.score 可吃的完整 material */
function toMaterial(parsed, opts = {}) {
  return Object.assign({}, parsed, {
    subtitles: Array.isArray(opts.subtitles) && opts.subtitles.length ? opts.subtitles : (parsed.subtitles || []),
    hotComments: parsed.hotComments || [],
    danmaku: parsed.danmakuHot || [],
    frames: parsed.frames || [],
    likes: cleanList(opts.likes),
    dislikes: cleanList(opts.dislikes),
    seen: cleanList(opts.seen),
    tastes: cleanList(opts.likes), // 修3/Q-1
  });
}

module.exports = { parseDebrief, parseSubs, parseFeed, toMaterial };
