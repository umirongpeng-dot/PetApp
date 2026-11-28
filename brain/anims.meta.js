/**
 * 动画标注表骨架（v0.8.0 臂 B/E）· 模板降级版
 *
 * ★ 实证口径：webm 资产实测 106 个（MANIFEST.txt 同源，与 anims.resolve.js 口径一致）。
 *   本表以 renderer/anims.js 的 ANIM.categories 名单为准；
 *   source: model|template|mixed + 偏离度 + modelMeta。
 * ★ 端午是农历：seasonWindow 走 LUNAR_FESTIVALS，绝不用 getMonth()。
 * ★ 概率地板：所有门控改成 epsilon 乘法地板，任何动画 U(a) > 0。
 */
'use strict';

// v1.0：只有一个总地板 floor=0.02（expression.js 每动画 U 只用一次）；
// 其余字段仅为导出兼容保留，expression.js 已不再把它们当乘法地板。
const EPS = Object.freeze({ floor: 0.02, season: 0.02, recent: 0.02, cooled: 0.02, gate: 0.02, trans: 0.02 });

/** 农历/节气节日映射（示意：当年由离线脚本算出具体公历日期写入，运行期只读） */
const LUNAR_FESTIVALS = Object.freeze({
  '中秋赏月吃月饼': '中秋', '吃粽子': '端午', '吃腊八粥': '腊八', '插茱萸赏菊': '重阳',
  '穿针乞巧': '七夕', '收红包': '春节', '写福字': '春节', '舞狮头': '春节',
  '吃青团': '清明', '吃汤圆': '元宵', '吃饺子': '冬至', '放河灯': '中元',
  '放孔明灯': '元宵', '讨糖南瓜灯': '万圣', '装点圣诞树': '圣诞', '萌化小幽灵': '万圣',
  '吃年糕': '春节', '放烟花': '春节', '吃重阳糕': '重阳', '被落叶淹没': '秋',
  '堆雪人': '冬', '吃糖葫芦': '冬', '吃长寿面': '生日'
});

/** 需求签名 D(a)：回应什么内状态。稀疏；未登记动画返回空签名（仍 >0 概率）。 */
const DEMAND = Object.freeze({
  '吃粽子': { hunger: 1.0 }, '吃白饭': { hunger: 1 }, '大口吃零食': { hunger: 1 }, '吃Token': { hunger: 0.8 },
  '吃早餐': { hunger: 1 }, '吃午餐': { hunger: 1 }, '吃晚餐': { hunger: 1 },
  '吃冰淇淋融化': { hunger: 0.8 }, '吃大闸蟹': { hunger: 0.8 },
  '吃糖葫芦': { hunger: 0.7 }, '吃长寿面': { hunger: 0.7 },
  '吃西瓜': { hunger: 0.8 }, '涮火锅': { hunger: 0.9 },
  '哈欠连天': { lowEnergy: 1 }, '原地小憩沉眠': { lowEnergy: 1 }, '打瞌睡被惊醒': { lowEnergy: 0.8 },
  '悠闲哼歌': { valence: 0.6 }, '轻快摇摆舞': { arousal: 0.7 }, '可爱宅舞': { arousal: 0.7 },
  '被吓一跳': { arousal: 0.9 }, '照镜子': { shyness: 0.5 },
  '垂头叹气冒汗': { valence: -0.8 }, '雀跃庆祝': { valence: 0.9 },
  '深度思考碎碎念': { boredom: 0.6 }, '是啊，吃什么': { hunger: 0.5 }
});

/** 语境签名 K(a)：在什么外状态下合宜。 */
const CONTEXT = Object.freeze({
  '吃粽子': { festival: '端午' }, '中秋赏月吃月饼': { festival: '中秋' },
  '堆雪人': { season: '冬' }, '放烟花': { festival: '春节' },
  '吃早餐': { timeOfDay: 'morning' }, '吃午餐': { timeOfDay: 'noon' },
  '吃晚餐': { timeOfDay: 'evening' }, '晨间刷牙': { timeOfDay: 'morning' },
  '工作状态-忙碌点按': { segment: 'class' }, '深度思考碎碎念': { segment: 'free' }
});

/** 反射 overlay 表：确定性叠加，不进抽样池（「脸红」不是选出来的）。 */
const OVERLAY = Object.freeze([
  { id: '点击回应-害羞惊讶', when: 'shy', theta: 0.65, refractoryMs: 45000 },
  { id: '被吓一跳', when: 'startle', theta: 0.80, refractoryMs: 30000 },
  { id: '点击回应-开心跃动', when: 'joy', theta: 0.85, refractoryMs: 60000 }
]);

/** v1.0：转移权重已迁至 expressionPolicy87.TRANS；空表仅为导出兼容，expression.js 不再消费。 */
const TRANS = Object.freeze({});

const META = Object.freeze({
  generatedAt: 'V1.0',   // v1.0：替换伪时间戳 1970-01-01
  source: 'model',
  modelMeta: {"brainId":"b_dfaa050af6e8","model":"qwen3.5-4b-q4_k_m.gguf","version":"v0.8.4","promptHash":"9a20c84aa2e02117","basedOn":"g0=0.50","source":"model","generatedAt":"2026-11-23T21:33:03.813Z"},
  // v1.0 真实计数：DEMAND 登记项数（resolve 的默认签名不计入；dropped 由 regrow 实测填写）。
  validated: Object.keys(DEMAND).length, dropped: 0,
  note: '出厂/换脑归类产物；source/modelMeta 由 regrow 写入，静态可读。'
});

module.exports = { EPS, LUNAR_FESTIVALS, DEMAND, CONTEXT, OVERLAY, TRANS, META };
