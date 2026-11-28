'use strict';
/**
 * 记忆库第三层「分类（标签 + 加权）」的标签体系（对应架构 3-第三层 / 8.4-⑤）
 *
 * 设计约束：
 * 1. 零模型调用——受控词表 + 子串命中，3B 环境也能跑。
 * 2. 两类标签：实体 entity（关于什么人或物）/ 主题 topic（关于什么事）。
 * 3. 只做"命中即打标"，不做语义推理；命中不了就留空，绝不猜。
 * 4. 词表是数据不是逻辑：新增词只加一条，不改算法。
 *
 * 标签用途：
 * - 召回：实体命中权重 > 主题命中 > 词面兜底
 * - 定位：实体 + 主题相同 → 视为同一件事，触发覆盖（去重/冲突消解）
 * - 展示：面板按标签分组、点标签筛选
 */

/**
 * 实体：具体的人 / 物 / 平台 / 身体部位。
 * syn 里不要放"我""你"这类高频代词，否则每条记忆都会被标成宿主。
 */
const ENTITIES = [
  { id: 'cat', label: '猫', syn: ['猫', '喵', '橘猫', '狸花'] },
  { id: 'dog', label: '狗', syn: ['狗', '汪', '柴犬', '柯基'] },
  { id: 'pet', label: '宠物', syn: ['宠物', '小动物'] },
  { id: 'coffee', label: '咖啡', syn: ['咖啡', '美式', '拿铁', '浓缩'] },
  { id: 'tea', label: '茶', syn: ['茶', '奶茶', '绿茶', '红茶'] },
  { id: 'milk', label: '牛奶', syn: ['牛奶', '奶'] },
  { id: 'alcohol', label: '酒', syn: ['酒', '啤酒', '白酒', '红酒', '喝醉'] },
  { id: 'smoke', label: '烟', syn: ['烟', '抽烟', '香烟'] },
  { id: 'peanut', label: '花生', syn: ['花生', '花生酱'] },
  { id: 'seafood', label: '海鲜', syn: ['海鲜', '虾', '蟹', '贝'] },
  { id: 'spicy', label: '辣', syn: ['辣', '辣椒', '麻辣'] },
  { id: 'sugar', label: '甜食', syn: ['甜', '糖', '蛋糕', '冰淇淋', '巧克力'] },
  { id: 'fruit', label: '水果', syn: ['水果', '苹果', '香蕉', '橘', '莓'] },
  { id: 'medicine', label: '药', syn: ['药', '吃药', '药片', '感冒药'] },
  { id: 'bilibili', label: 'B站', syn: ['b站', 'B站', '哔哩', 'bilibili'] },
  { id: 'qq', label: 'QQ', syn: ['qq', 'QQ', '企鹅'] },
  { id: 'tieba', label: '贴吧', syn: ['贴吧', '吧里'] },
  { id: 'wechat', label: '微信', syn: ['微信', '朋友圈'] },
  { id: 'game', label: '游戏', syn: ['游戏', '打游戏', '开黑', '手游'] },
  { id: 'video', label: '视频', syn: ['视频', '番', '剧', '直播'] },
  { id: 'music', label: '音乐', syn: ['音乐', '歌', '听歌', '耳机'] },
  { id: 'phone', label: '手机', syn: ['手机', '屏幕', '充电'] },
  { id: 'computer', label: '电脑', syn: ['电脑', '主机', '键盘', '显示器'] },
  { id: 'code', label: '代码', syn: ['代码', '编程', '程序', 'bug', '调试'] },
  { id: 'homework', label: '作业', syn: ['作业', '做题', '卷子'] },
  { id: 'book', label: '书', syn: ['书', '看书', '小说', '教材'] },
  { id: 'school', label: '学校', syn: ['学校', '上课', '教室', '老师', '同学'] },
  { id: 'work', label: '工作', syn: ['工作', '上班', '公司', '加班', '项目'] },
  { id: 'exam', label: '考试', syn: ['考试', '考', '成绩', '复习'] },
  { id: 'money', label: '钱', syn: ['钱', '工资', '花钱', '贵', '便宜', '存款'] },
  { id: 'head', label: '头', syn: ['头', '脑袋', '头疼', '头痛'] },
  { id: 'stomach', label: '胃', syn: ['胃', '肚子', '肠胃'] },
  { id: 'sleep_body', label: '睡眠', syn: ['睡眠', '睡', '熬夜', '失眠', '困'] },
  { id: 'eye', label: '眼睛', syn: ['眼睛', '眼', '视力'] },
  { id: 'tooth', label: '牙', syn: ['牙', '口腔'] },
  { id: 'weather', label: '天气', syn: ['天气', '下雨', '下雪', '热', '冷'] },
  { id: 'outing', label: '出门', syn: ['出门', '出去', '逛街', '旅游', '散步'] },
  { id: 'housework', label: '家务', syn: ['家务', '打扫', '洗碗', '洗衣', '收拾'] },
  { id: 'birthday', label: '生日', syn: ['生日', '出生'] },
  { id: 'holiday', label: '假期', syn: ['假期', '放假', '周末', '寒假', '暑假'] },
  { id: 'friend', label: '朋友', syn: ['朋友', '好友', '同学', '室友'] },
  { id: 'family', label: '家人', syn: ['家人', '爸', '妈', '父母', '哥哥', '姐姐', '弟弟', '妹妹'] },
];

/**
 * 主题：抽象类别，用于"关于什么事"的分类与召回。
 */
const TOPICS = [
  { id: 'allergy', label: '过敏', syn: ['过敏', '不能吃', '吃不了', '忌口'] },
  { id: 'diet', label: '饮食', syn: ['吃', '喝', '饭', '饿', '外卖', '做饭', '口味'] },
  { id: 'health', label: '健康', syn: ['健康', '身体', '生病', '感冒', '发烧', '不舒服', '医院'] },
  { id: 'sleep', label: '作息', syn: ['睡', '熬夜', '失眠', '起不来', '早睡', '午睡', '困'] },
  { id: 'habit', label: '习惯', syn: ['习惯', '每天', '总是', '老是', '平时', '一般'] },
  { id: 'prefer', label: '喜欢', syn: ['喜欢', '爱', '偏爱', '中意', '最爱'] },
  { id: 'dislike', label: '讨厌', syn: ['讨厌', '不喜欢', '烦', '受不了', '恶心'] },
  { id: 'emotion', label: '情绪', syn: ['开心', '高兴', '难过', '伤心', '累', '压力', '焦虑', '生气', '烦'] },
  { id: 'pact', label: '约定', syn: ['约定', '说好', '答应', '保证', '不许', '别再', '以后不'] },
  { id: 'remind', label: '提醒', syn: ['提醒', '记得提醒', '叫我', '提醒我'] },
  { id: 'plan', label: '计划', syn: ['计划', '打算', '准备', '明天', '后天', '下周'] },
  { id: 'study', label: '学习', syn: ['学习', '学', '复习', '背', '作业', '考试'] },
  { id: 'entertain', label: '娱乐', syn: ['玩', '看视频', '打游戏', '刷', '听歌', '追番'] },
  { id: 'social', label: '社交', syn: ['聊', '朋友', '社交', '陪', '一起'] },
  { id: 'money_t', label: '金钱', syn: ['钱', '花销', '省钱', '贵', '买'] },
  { id: 'body', label: '身体感觉', syn: ['疼', '痛', '酸', '麻', '头晕', '恶心'] },
  { id: 'memory_t', label: '记忆', syn: ['记得', '记住', '忘', '想起来', '忘记'] },
  { id: 'work_t', label: '工作学习', syn: ['工作', '上班', '加班', '项目', '任务', 'deadline'] },
  { id: 'temperature', label: '冷热', syn: ['冷', '热', '凉', '暖和', '空调'] },
  { id: 'time', label: '时间', syn: ['点', '准时', '迟到', '来不及', '一会儿'] },
];

/** 命中的规范化：中文场景不做大小写折叠，只去空白 */
function norm(s) {
  return String(s || '').replace(/\s+/g, '');
}

/** 单字词白名单：仅这些允许参与子串命中，避免「考」命中「思考」这类误伤。 */
const ALLOW_SHORT = Object.freeze(new Set([
  '猫', '狗', '茶', '酒', '烟', '糖', '奶', '虾', '蟹', '药', '书', '钱', '胃', '眼', '牙',
  // V1.0：恢复高频单字主题词（吃/睡/学/玩/聊/买/冷/热/痛/忘/累/烦等），
  // 仍禁止「考」这类会误伤「思考」的泛字。
  '吃', '喝', '睡', '学', '玩', '聊', '买', '冷', '热', '疼', '痛', '忘', '烦', '累', '爱', '困', '饿',
]));
const _prepared = new WeakMap();
/** 预规范化词表：一次规范化 + 长度过滤，避免每次 hit 对每个 syn 重算 norm。 */
function preparedOf(list) {
  let p = _prepared.get(list);
  if (!p) {
    p = [];
    for (const item of (Array.isArray(list) ? list : [])) {
      const words = (Array.isArray(item.syn) ? item.syn : [])
        .map(norm)
        .filter((w) => w && (w.length >= 2 || ALLOW_SHORT.has(w)));
      p.push({ label: item.label, words });
    }
    _prepared.set(list, p);
  }
  return p;
}

function hit(text, list) {
  const t = norm(text);
  if (!t) return [];
  const out = [];
  for (const item of preparedOf(list)) {
    for (const w of item.words) {
      if (t.includes(w)) { out.push(item.label); break; }
    }
  }
  return out;
}

/**
 * 给一段文本打标签。
 * @returns {{entities: string[], topics: string[], labels: Array<{type:'entity'|'topic', label:string}>}}
 */
function tagOf(text) {
  const entities = hit(text, ENTITIES);
  const topics = hit(text, TOPICS);
  return {
    entities,
    topics,
    labels: entities.map((v) => ({ type: 'entity', label: v }))
      .concat(topics.map((v) => ({ type: 'topic', label: v }))),
  };
}

/** 合并多段文本的标签（用于"同一实体的历史记忆"这类聚合） */
function unionTags(items) {
  const e = new Set();
  const t = new Set();
  for (const it of items || []) {
    for (const x of it.entities || []) e.add(x);
    for (const x of it.topics || []) t.add(x);
  }
  return { entities: Array.from(e), topics: Array.from(t) };
}

/** 两组标签的相似度（用于判断"是不是同一件事"）：实体交集为主，主题交集为辅 */
function sameAbout(a, b) {
  const ae = new Set(a && a.entities || []);
  const be = new Set(b && b.entities || []);
  const at = new Set(a && a.topics || []);
  const bt = new Set(b && b.topics || []);
  const eHit = [...ae].filter((x) => be.has(x)).length;
  const tHit = [...at].filter((x) => bt.has(x)).length;
  if (!eHit) return 0;
  return eHit / Math.max(ae.size, be.size) * 0.7 + tHit / Math.max(1, Math.min(at.size, bt.size)) * 0.3;
}

module.exports = { ENTITIES, TOPICS, tagOf, unionTags, sameAbout, norm, ALLOW_SHORT, preparedOf };
