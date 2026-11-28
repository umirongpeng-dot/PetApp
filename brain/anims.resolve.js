'use strict';
/**
 * v0.8.1 · 动画标注表实存对齐层
 * ------------------------------------------------------------
 * webm 资产到位后实测：106 个 webm（MANIFEST.txt 同源），CRC 全好。
 * 该口径与 anims.meta.js 顶部注释统一（同为 106）。
 * v0.8.0 的 anims.meta.js 引用 49 项，其中 47 项实存；另 59 项实存
 * 完全没有 DEMAND/CONTEXT/节日/overlay 签名，在公式里是「盲的」。
 *
 * 本模块不覆盖 anims.meta.js（保护 v0.8.0 的 6 处补丁锚点），只做：
 *   1. 按实存清单动态过滤 —— 标注表里标了但文件不在的项自动剔除，
 *      绝不「标一批不存在的动画」（前面十次假绿里最常见的一种）。
 *   2. 修 2 处前缀不匹配：垂头叹气冒汗 / 雀跃庆祝 → 工作状态-*
 *   3. 给 59 项无标注动画补默认签名（按功能组给 cat / vCenter / aCenter / base）
 *   4. 农历节日表按实存名归一，季节/时刻/班排由调用方注入 S_out
 *
 * 纯函数：不读 fs（realNames 由调用方传入），可重放、可单测。
 */
const GROUP_RULES = [
  ['吃什么', /吃|涮|火锅|西瓜|糖葫芦|汤圆|粽子|月饼|腊八|年糕|长寿面|冰淇淋|零食|Token|大闸蟹|白饭|青团|饺子/],
  ['时节', /中秋|堆雪人|烟花|河灯|孔明灯|红包|福字|舞狮|茱萸|乞巧|圣诞|幽灵|南瓜灯|落叶|重阳|灯笼|春联/],
  ['余额', /^余额-/],
  ['工作', /^工作状态-/],
  ['点击', /^点击回应-/],
  ['碎碎念', /^碎碎念-|碎碎念/],
  ['情绪', /开心|害羞|生气|傲娇|笑|叹|哭|惊|恼|闷|委屈|垂头|雀跃|庆祝|皱眉|脸红|气急败坏|被吓/],
  ['小动作', /照镜|挠|伸|懒|哈欠|眨眼|抖|转|摸|趴|躺|刷牙|摇扇|哼歌|换装|记录|敲击|下蹲|踱步|悬浮|呼吸|待机/],
  ['玩耍', /玩|球|跳|跑|追|躲|藏|转圈|魔方|风筝|礼物|鸽子|扑克|陀螺|笛子|蝴蝶|撸猫|木马|毽子|五子棋|秋千|宅舞|女仆舞|摇摆舞|小提琴|泡泡|气球|动物环绕|鲸鱼|凭空生花|抛接|水枪|变魔术|吐泡泡/],
];

/** v0.8.0 标注表里的短名 → 实存全名（实测 2 项）。 */
const ALIAS = Object.freeze({
  '垂头叹气冒汗': '工作状态-垂头叹气冒汗',
  '雀跃庆祝': '工作状态-雀跃庆祝',
});
/** 反查：compute 里用「标注名」命中 DEMAND/CONTEXT/LUNAR，返回前再映射回实存名播放。 */
const REVERSE_ALIAS = Object.freeze(Object.fromEntries(Object.entries(ALIAS).map(([k, v]) => [v, k])));

const GROUP_DEFAULT = Object.freeze({
  '吃什么': { vCenter: 0.10, aCenter: 0.35, base: 1.0, express: 1.0, axis: 'playfulness' },
  '时节': { vCenter: 0.35, aCenter: 0.55, base: 0.9, express: 1.1, axis: 'expressivity' },
  '余额': { vCenter: 0.00, aCenter: 0.35, base: 0.8, express: 0.9, axis: 'expressivity' },
  '工作': { vCenter: -0.05, aCenter: 0.40, base: 0.9, express: 0.9, axis: 'inhibition' },
  '点击': { vCenter: 0.20, aCenter: 0.70, base: 1.0, express: 1.3, axis: 'expressivity' },
  '碎碎念': { vCenter: 0.00, aCenter: 0.28, base: 0.8, express: 0.8, axis: 'inhibition' },
  '情绪': { vCenter: 0.00, aCenter: 0.65, base: 1.0, express: 1.4, axis: 'expressivity' },
  '小动作': { vCenter: 0.00, aCenter: 0.25, base: 1.0, express: 0.7, axis: 'inhibition' },
  '玩耍': { vCenter: 0.30, aCenter: 0.65, base: 1.0, express: 1.2, axis: 'playfulness' },
  'misc': { vCenter: 0.00, aCenter: 0.35, base: 1.0, express: 1.0, axis: 'expressivity' },
});

function groupOf(name) {
  for (const [g, re] of GROUP_RULES) if (re.test(name)) return g;
  return 'misc';
}
function canonical(name) { return ALIAS[name] || name; }

/** 季节：公历月，示意分级；农历精确日期由离线脚本写进 S_out.festival，运行期只读。 */
function seasonOf(date) {
  const m = (date instanceof Date ? date : new Date(date)).getMonth() + 1;
  if (m === 12 || m <= 2) return '冬';
  if (m <= 5) return '春';
  if (m <= 8) return '夏';
  return '秋';
}
function timeOfDayOf(date) {
  const h = (date instanceof Date ? date : new Date(date)).getHours();
  if (h < 10) return 'morning';
  if (h < 15) return 'noon';
  if (h < 20) return 'evening';
  return 'night';
}

/**
 * @param {object} o { realNames:string[], meta:anims.meta, now?:number }
 * @returns {{ok:boolean, animations:Array, stats:object, festivalOf:object}}
 */
function buildCatalog(o) {
  const x = o || {};
  const real = Array.isArray(x.realNames) ? x.realNames.filter((n) => typeof n === 'string' && n.trim()) : [];
  const realSet = new Set(real);
  const meta = x.meta || {};
  const DEMAND = meta.DEMAND || {}, CONTEXT = meta.CONTEXT || {}, LUNAR = meta.LUNAR_FESTIVALS || {};
  // v1.0：meta.TRANS 保留为空表只为导出兼容，真实转移权重在 expressionPolicy87.TRANS。
  const TRANS = meta.TRANS || {}, OVERLAY = Array.isArray(meta.OVERLAY) ? meta.OVERLAY : [];
  const EPS = meta.EPS || {};

  // 标注表按「标注名」保留（compute 侧命中 DEMAND/CONTEXT/LUNAR 用的就是它）；
  // 只剔除「标注名经 ALIAS 映射后实存里也没有」的幽灵项。
  const ghosts = [];
  const exists = (k) => realSet.has(ALIAS[k] || k);
  const festivalOf = {}, demandOf = {}, contextOf = {};
  for (const k of Object.keys(LUNAR)) { if (exists(k)) festivalOf[k] = LUNAR[k]; else ghosts.push(k); }
  for (const k of Object.keys(DEMAND)) { if (exists(k)) demandOf[k] = DEMAND[k]; else ghosts.push(k); }
  for (const k of Object.keys(CONTEXT)) { if (exists(k)) contextOf[k] = CONTEXT[k]; else ghosts.push(k); }
  const overlay = OVERLAY.filter((v) => realSet.has(ALIAS[v.id] || v.id))
    .map((v) => Object.assign({}, v, { id: ALIAS[v.id] || v.id }));

  let annotated = 0, defaults = 0;
  const animations = real.map((realName) => {
    const name = REVERSE_ALIAS[realName] || realName;   // compute 侧用标注名
    const g = groupOf(realName);
    const d = GROUP_DEFAULT[g] || GROUP_DEFAULT.misc;
    const hasSig = !!(demandOf[name] || contextOf[name] || festivalOf[name]);
    if (hasSig) annotated++; else defaults++;
    return {
      name, real: realName, cat: g,
      vCenter: d.vCenter, aCenter: d.aCenter,
      base: d.base, express: d.express, axis: d.axis,
      signed: hasSig,
    };
  });

  return {
    ok: animations.length > 0,
    animations,
    stats: {
      real: animations.length, annotated, defaults,
      ghosts: Array.from(new Set(ghosts)).sort(),
      overlayFixed: overlay.length,
      aliasFixed: Object.keys(ALIAS).length,
      source: 'resolve-v0.8.1',
    },
    festivalOf, demandOf, contextOf, overlay, alias: ALIAS, trans: TRANS, eps: EPS,
  };
}

module.exports = {
  ALIAS, REVERSE_ALIAS, GROUP_DEFAULT, GROUP_RULES,
  groupOf, canonical, seasonOf, timeOfDayOf, buildCatalog,
};
