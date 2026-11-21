'use strict';

// 一级特质总库：特质为主体、标签为属性（交接包 10.2 两级库方案）
// 每个特质挂三类标签：星座类 / 生肖类 / 血型类
// 二级库 = 在给定(星座,生肖,血型)下命中「至少两者(>=2/3)」的特质集合
// 硬性目标：任一二级库 >= 16 个特质，使 9 槽填满的组合数 C(16,9)=11440 > 10000
// 设计原则：宽特质(标签集合大)托底、中特质提供区分、窄特质提供棱角

const SIGNS = ['白羊', '金牛', '双子', '巨蟹', '狮子', '处女', '天秤', '天蝎', '射手', '摩羯', '水瓶', '双鱼'];
const ZODIACS = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];
const BLOODS = ['A', 'B', 'AB', 'O'];

const FIRE = ['白羊', '狮子', '射手'];
const EARTH = ['金牛', '处女', '摩羯'];
const AIR = ['双子', '天秤', '水瓶'];
const WATER = ['巨蟹', '天蝎', '双鱼'];
const G1 = ['鼠', '龙', '猴'];
const G2 = ['牛', '蛇', '鸡'];
const G3 = ['虎', '马', '狗'];
const G4 = ['兔', '羊', '猪'];

const TRAITS = [
  // ══ 宽档（两象星座 6 + 两组生肖 6 + 1~3 血型）：托底，决定二级库下限 ══
  { id: 'warm', label: '温和', synonyms: ['温柔', '和气', '友善', '亲切'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G1, ...G4], blood: ['A', 'O', 'AB'] } },
  { id: 'calm', label: '冷静', synonyms: ['镇定', '平静', '理智', '淡定'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G2, ...G1], blood: ['A', 'AB', 'O'] } },
  { id: 'lively', label: '活泼', synonyms: ['开朗', '外向', '好动', '元气'], tags: { sign: [...FIRE, ...AIR], zodiac: [...G3, ...G1], blood: ['B', 'O', 'AB'] } },
  { id: 'curious', label: '好奇', synonyms: ['求知', '探索', '爱问', '新鲜感'], tags: { sign: [...AIR, ...FIRE], zodiac: [...G1, ...G3], blood: ['B', 'AB', 'O'] } },
  { id: 'cautious', label: '谨慎', synonyms: ['小心', '沉稳', '慎重', '稳妥'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G2, ...G4], blood: ['A', 'AB'] } },
  { id: 'patient', label: '耐心', synonyms: ['耐性', '沉得住气', '不急', '从容'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G2, ...G4], blood: ['A', 'O', 'AB'] } },
  { id: 'independent', label: '独立', synonyms: ['自主', '自立', '独来独往', '有主见'], tags: { sign: [...AIR, ...FIRE], zodiac: [...G3, ...G1], blood: ['B', 'O', 'AB'] } },
  { id: 'loyal', label: '忠诚', synonyms: ['专一', '忠心', '可靠', '守诺'], tags: { sign: [...WATER, ...EARTH], zodiac: [...G4, ...G2], blood: ['A', 'O', 'AB'] } },
  { id: 'steady', label: '稳重', synonyms: ['靠得住', '不慌', '成熟', '踏实'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G2, ...G4], blood: ['A', 'AB'] } },
  { id: 'sincere', label: '真诚', synonyms: ['实在', '不虚伪', '实心眼', '诚恳'], tags: { sign: [...FIRE, ...WATER], zodiac: [...G3, ...G4], blood: ['O', 'A'] } },
  { id: 'talkative', label: '健谈', synonyms: ['话多', '能聊', '爱分享', '热闹'], tags: { sign: [...FIRE, ...AIR], zodiac: [...G1, ...G3], blood: ['B', 'O'] } },
  { id: 'taciturn', label: '寡言', synonyms: ['不爱讲', '闷', '话少', '惜字如金'], tags: { sign: [...EARTH, ...AIR], zodiac: [...G2, ...G1], blood: ['A', 'AB'] } },
  { id: 'adventurous', label: '爱冒险', synonyms: ['敢试', '折腾', '不安分', '闯劲'], tags: { sign: [...FIRE, ...AIR], zodiac: [...G3, ...G1], blood: ['B', 'O'] } },
  { id: 'diligent', label: '勤奋', synonyms: ['肯干', '不偷懒', '多干', '用功'], tags: { sign: [...EARTH, ...FIRE], zodiac: [...G2, ...G3], blood: ['A', 'O'] } },
  { id: 'lazy', label: '懒散', synonyms: ['不想动', '拖', '松散', '混着过'], tags: { sign: [...WATER, ...AIR], zodiac: [...G4, ...G1], blood: ['AB', 'B'] } },
  { id: 'playful', label: '爱玩', synonyms: ['顽皮', '爱闹', '有趣', '贪玩'], tags: { sign: [...AIR, ...FIRE], zodiac: [...G1, ...G4], blood: ['B', 'AB'] } },
  { id: 'forgiving', label: '宽容', synonyms: ['不计较', '放过', '不记仇', '大度'], tags: { sign: [...WATER, ...AIR], zodiac: [...G4, ...G2], blood: ['A', 'AB'] } },
  { id: 'ambitious', label: '有野心', synonyms: ['进取', '想往上走', '目标大', '要强'], tags: { sign: [...FIRE, ...EARTH], zodiac: [...G3, ...G2], blood: ['O', 'B'] } },
  { id: 'creative', label: '有创意', synonyms: ['点子多', '巧思', '会想新招', '脑洞'], tags: { sign: [...AIR, ...WATER], zodiac: [...G1, ...G3], blood: ['AB', 'B'] } },
  { id: 'open', label: '开放', synonyms: ['包容', '接受新事物', '不排外', '想得开'], tags: { sign: [...AIR, ...FIRE], zodiac: [...G1, ...G4], blood: ['B', 'AB'] } },
  { id: 'orderly', label: '有条理', synonyms: ['归位', '规划', '讲秩序', '整齐'], tags: { sign: [...EARTH, ...AIR], zodiac: [...G2, ...G1], blood: ['A', 'O'] } },
  { id: 'emotional', label: '情绪化', synonyms: ['起伏', '易上头', '感性', '一阵一阵'], tags: { sign: [...WATER, ...FIRE], zodiac: [...G4, ...G3], blood: ['A', 'AB'] } },
  { id: 'observant', label: '观察细', synonyms: ['眼尖', '看得见细节', '留意', '心里有数'], tags: { sign: [...WATER, ...EARTH], zodiac: [...G2, ...G3], blood: ['AB', 'A'] } },
  { id: 'flexible', label: '灵活', synonyms: ['会变通', '不死板', '转得快', '看情况'], tags: { sign: [...AIR, ...FIRE], zodiac: [...G1, ...G3], blood: ['O', 'B'] } },
  { id: 'aloof', label: '高冷', synonyms: ['疏离', '不好接近', '冷淡', '有距离'], tags: { sign: [...EARTH, ...AIR], zodiac: [...G2, ...G3], blood: ['A', 'AB'] } },
  { id: 'supportive', label: '爱支持', synonyms: ['打气', '陪伴', '站你这边', '捧场'], tags: { sign: [...WATER, ...FIRE], zodiac: [...G4, ...G3], blood: ['A', 'O'] } },
  { id: 'cynical', label: '世故多疑', synonyms: ['不信好话', '看破', '老练', '留心眼'], tags: { sign: [...EARTH, ...WATER], zodiac: [...G2, ...G3], blood: ['A', 'AB'] } },
  { id: 'tidy', label: '爱整洁', synonyms: ['干净', '收拾', '不乱', '讲究卫生'], tags: { sign: [...EARTH, ...AIR], zodiac: [...G2, ...G4], blood: ['A', 'O'] } },
  { id: 'restless', label: '不安分', synonyms: ['静不下来', '想动', '躁', '坐不住'], tags: { sign: [...FIRE, ...AIR], zodiac: [...G3, ...G4], blood: ['O', 'AB'] } },
  { id: 'moderate', label: '中庸', synonyms: ['不偏', '平衡', '折中', '不走极端'], tags: { sign: [...EARTH, ...AIR], zodiac: [...G4, ...G2], blood: ['AB', 'A'] } },

  // ══ 中档（3 星座 + 3 生肖 + 2 血型）：提供组合差异 ══
  { id: 'gentle', label: '体贴', synonyms: ['细腻', '细心', '暖心', '柔情'], tags: { sign: ['巨蟹', '双鱼', '天秤'], zodiac: ['兔', '羊', '猪'], blood: ['A', 'AB'] } },
  { id: 'decisive', label: '果断', synonyms: ['干脆', '决断', '利落', '敢做'], tags: { sign: ['白羊', '狮子', '天蝎'], zodiac: ['虎', '马', '狗'], blood: ['O', 'AB'] } },
  { id: 'witty', label: '机敏', synonyms: ['聪明', '灵巧', '机智', '反应快'], tags: { sign: ['双子', '处女', '水瓶'], zodiac: ['鼠', '猴', '蛇'], blood: ['AB', 'B'] } },
  { id: 'proud', label: '自信', synonyms: ['傲气', '自尊', '要强', '骄傲'], tags: { sign: ['狮子', '白羊', '摩羯'], zodiac: ['龙', '虎', '鸡'], blood: ['O', 'B'] } },
  { id: 'humorous', label: '幽默', synonyms: ['风趣', '逗趣', '会开玩笑', '诙谐'], tags: { sign: ['双子', '射手', '狮子'], zodiac: ['猴', '马', '鼠'], blood: ['B', 'O'] } },
  { id: 'blunt', label: '直率', synonyms: ['直接', '坦率', '不绕弯', '爽快'], tags: { sign: ['白羊', '射手', '狮子'], zodiac: ['虎', '马', '狗'], blood: ['O', 'B'] } },
  { id: 'sensitive', label: '敏感', synonyms: ['细腻', '易感', '共情', '心思细'], tags: { sign: ['巨蟹', '双鱼', '天蝎'], zodiac: ['兔', '羊', '蛇'], blood: ['A', 'AB'] } },
  { id: 'optimistic', label: '乐观', synonyms: ['积极', '往好处想', '阳光', '豁达'], tags: { sign: ['射手', '白羊', '狮子'], zodiac: ['马', '虎', '猴'], blood: ['O', 'B'] } },
  { id: 'stubborn', label: '固执', synonyms: ['犟', '认死理', '不妥协', '倔'], tags: { sign: ['金牛', '天蝎', '狮子'], zodiac: ['牛', '狗', '龙'], blood: ['A', 'O', 'B'] } },
  { id: 'easygoing', label: '随和', synonyms: ['好说话', '不较真', '随遇而安', '平和'], tags: { sign: ['天秤', '射手', '双鱼'], zodiac: ['猪', '羊', '兔'], blood: ['O', 'AB'] } },
  { id: 'passionate', label: '热情', synonyms: ['热忱', '投入', '有火气', '热烈'], tags: { sign: ['狮子', '白羊', '天蝎'], zodiac: ['马', '虎', '龙'], blood: ['O', 'B', 'A'] } },
  { id: 'reserved', label: '内敛', synonyms: ['含蓄', '不张扬', '话少', '沉静'], tags: { sign: ['摩羯', '处女', '天蝎'], zodiac: ['牛', '蛇', '鸡'], blood: ['A', 'AB'] } },
  { id: 'rigorous', label: '严谨', synonyms: ['讲规矩', '一丝不苟', '认真', '周密'], tags: { sign: ['处女', '摩羯', '金牛'], zodiac: ['牛', '鸡', '蛇'], blood: ['A', 'AB'] } },
  { id: 'romantic', label: '浪漫', synonyms: ['有情调', '幻想', '诗意', '多情'], tags: { sign: ['双鱼', '天秤', '狮子'], zodiac: ['兔', '猪', '羊'], blood: ['A', 'AB'] } },
  { id: 'pragmatic', label: '务实', synonyms: ['讲实际', '重结果', '踏实', '不虚'], tags: { sign: ['摩羯', '金牛', '处女'], zodiac: ['牛', '狗', '鸡'], blood: ['A', 'O', 'B'] } },
  { id: 'generous', label: '慷慨', synonyms: ['大方', '舍得', '豪爽', '不吝啬'], tags: { sign: ['狮子', '射手', '巨蟹'], zodiac: ['虎', '马', '猪'], blood: ['O', 'B'] } },
  { id: 'competitive', label: '好胜', synonyms: ['争强', '不服输', '比一比', '要赢'], tags: { sign: ['白羊', '狮子', '摩羯'], zodiac: ['虎', '马', '鸡'], blood: ['O', 'B', 'A'] } },
  { id: 'resilient', label: '坚韧', synonyms: ['扛得住', '耐磨', '不倒', '有韧性'], tags: { sign: ['摩羯', '天蝎', '金牛'], zodiac: ['牛', '狗', '龙'], blood: ['A', 'O'] } },
  { id: 'humble', label: '谦逊', synonyms: ['低调', '不炫耀', '虚心', '客气'], tags: { sign: ['处女', '双鱼', '天秤'], zodiac: ['羊', '兔', '猪'], blood: ['A', 'AB'] } },
  { id: 'profound', label: '深沉', synonyms: ['有城府', '想得深', '不外露', '厚重'], tags: { sign: ['天蝎', '摩羯', '双鱼'], zodiac: ['蛇', '牛', '鸡'], blood: ['AB', 'A'] } },
  { id: 'possessive', label: '占有欲', synonyms: ['想独享', '在意', '不放手', '盯着'], tags: { sign: ['天蝎', '金牛', '狮子'], zodiac: ['龙', '狗', '虎'], blood: ['A', 'O'] } },
  { id: 'sarcastic', label: '阴阳怪气', synonyms: ['话里带刺', '反讽', '嘴损', '挖苦'], tags: { sign: ['双子', '天蝎', '射手'], zodiac: ['蛇', '猴', '马'], blood: ['B', 'AB'] } },
  { id: 'trusting', label: '易信任', synonyms: ['相信人', '不设防', '放心', '纯善'], tags: { sign: ['双鱼', '巨蟹', '射手'], zodiac: ['兔', '猪', '羊'], blood: ['AB', 'O'] } },
  { id: 'suspicious', label: '多疑', synonyms: ['疑心', '防人', '不轻信', '留后手'], tags: { sign: ['天蝎', '处女', '摩羯'], zodiac: ['蛇', '鸡', '鼠'], blood: ['A', 'AB'] } },
  { id: 'assertive', label: '强势', synonyms: ['敢争', '说了算', '不含糊', '压得住'], tags: { sign: ['狮子', '白羊', '摩羯'], zodiac: ['虎', '龙', '鸡'], blood: ['O', 'B'] } },
  { id: 'submissive', label: '顺从', synonyms: ['听话', '不争', '让步', '随大流'], tags: { sign: ['双鱼', '巨蟹', '处女'], zodiac: ['羊', '兔', '牛'], blood: ['A', 'AB'] } },
  { id: 'cooperative', label: '爱合作', synonyms: ['配合', '不独', '齐心', '愿意搭手'], tags: { sign: ['天秤', '巨蟹', '双鱼'], zodiac: ['羊', '猪', '兔'], blood: ['A', 'O'] } },
  { id: 'imaginative', label: '想象力', synonyms: ['脑补', '爱幻想', '构想多', '天马行空'], tags: { sign: ['双鱼', '水瓶', '射手'], zodiac: ['猴', '鼠', '马'], blood: ['B', 'AB'] } },
  { id: 'absentminded', label: '心不在焉', synonyms: ['走神', '发呆', '飘', '魂不在此'], tags: { sign: ['双鱼', '双子', '射手'], zodiac: ['猪', '鼠', '马'], blood: ['AB', 'B'] } },
  { id: 'attentive', label: '专注', synonyms: ['专心', '不跑神', '沉进去', '盯得紧'], tags: { sign: ['处女', '摩羯', '天蝎'], zodiac: ['牛', '鸡', '狗'], blood: ['A', 'O'] } },
  { id: 'tasteful', label: '讲究品味', synonyms: ['有品', '挑剔审美', '精致', '看重格调'], tags: { sign: ['天秤', '金牛', '狮子'], zodiac: ['羊', '鸡', '龙'], blood: ['A', 'B'] } },
  { id: 'clumsy', label: '笨手笨脚', synonyms: ['不灵巧', '易出错', '手笨', '毛手毛脚'], tags: { sign: ['双鱼', '射手', '巨蟹'], zodiac: ['猪', '马', '兔'], blood: ['B', 'AB'] } },
  { id: 'graceful', label: '有分寸', synonyms: ['得体', '不越界', '会来事', '拿捏得当'], tags: { sign: ['天秤', '处女', '摩羯'], zodiac: ['羊', '兔', '蛇'], blood: ['A', 'AB'] } },
  { id: 'vindictive', label: '记仇', synonyms: ['不忘', '翻旧账', '记恨', '有账本'], tags: { sign: ['天蝎', '摩羯', '处女'], zodiac: ['蛇', '鼠', '鸡'], blood: ['A', 'O'] } },
  { id: 'idealistic', label: '理想主义', synonyms: ['追求高', '想得美', '讲原则', '不肯将就'], tags: { sign: ['双鱼', '射手', '水瓶'], zodiac: ['马', '猪', '猴'], blood: ['AB', 'B'] } },
  { id: 'forgetful', label: '健忘', synonyms: ['忘事', '丢三落四', '不记事', '转头就忘'], tags: { sign: ['双子', '射手', '双鱼'], zodiac: ['鼠', '猪', '马'], blood: ['B', 'AB'] } },

  // ══ 窄档（2 星座 + 2 生肖 + 1 血型）：小众棱角 ══
  { id: 'pessimistic', label: '悲观', synonyms: ['往坏处想', '忧虑', '丧', '不抱希望'], tags: { sign: ['天蝎', '摩羯'], zodiac: ['蛇', '牛'], blood: ['A'] } },
  { id: 'picky', label: '挑剔', synonyms: ['难伺候', '挑三拣四', '要求高', '看不上'], tags: { sign: ['处女', '天蝎'], zodiac: ['鸡', '蛇'], blood: ['A'] } },
  { id: 'carefree', label: '洒脱', synonyms: ['放得下', '不拘束', '随性', '看得开'], tags: { sign: ['射手', '水瓶'], zodiac: ['马', '猴'], blood: ['B'] } },
  { id: 'frugal', label: '节俭', synonyms: ['省着用', '不浪费', '会过日子', '俭朴'], tags: { sign: ['金牛', '摩羯'], zodiac: ['牛', '鸡'], blood: ['A'] } },
  { id: 'detached', label: '淡泊', synonyms: ['不争', '看得淡', '无欲无求', '清净'], tags: { sign: ['水瓶', '双鱼'], zodiac: ['猪', '兔'], blood: ['AB'] } },
  { id: 'naive', label: '天真', synonyms: ['单纯', '不设防', '孩子气', '少心眼'], tags: { sign: ['双鱼', '巨蟹'], zodiac: ['兔', '猪'], blood: ['AB'] } },
  { id: 'impatient', label: '急躁', synonyms: ['性急', '等不及', '火急', '没耐性'], tags: { sign: ['白羊', '狮子'], zodiac: ['马', '虎'], blood: ['O'] } },
  { id: 'flamboyant', label: '张扬', synonyms: ['高调', '爱表现', '显眼', '外放'], tags: { sign: ['狮子', '射手'], zodiac: ['龙', '马'], blood: ['B'] } },
  { id: 'stingy', label: '小气', synonyms: ['舍不得', '抠', '不愿给', '算计'], tags: { sign: ['金牛', '摩羯'], zodiac: ['鸡', '牛'], blood: ['A'] } },
  { id: 'punctual', label: '守时', synonyms: ['准时', '不迟到', '按点', '守约'], tags: { sign: ['处女', '摩羯'], zodiac: ['牛', '鸡'], blood: ['A'] } },
  { id: 'studious', label: '好学', synonyms: ['爱看书', '钻研', '记笔记', '追问'], tags: { sign: ['处女', '水瓶'], zodiac: ['鼠', '牛'], blood: ['AB'] } },
  { id: 'reflective', label: '多思', synonyms: ['爱琢磨', '复盘', '想很多', '内省'], tags: { sign: ['天蝎', '双鱼'], zodiac: ['蛇', '猪'], blood: ['A'] } },
  { id: 'hasty', label: '草率', synonyms: ['不细看', '先干再说', '粗糙', '上手快'], tags: { sign: ['白羊', '射手'], zodiac: ['马', '猴'], blood: ['O'] } },
  { id: 'jealous', label: '爱吃醋', synonyms: ['介意', '不放心', '较劲', '吃不了一点'], tags: { sign: ['天蝎', '巨蟹'], zodiac: ['蛇', '兔'], blood: ['A'] } },
  { id: 'ruthless', label: '狠得下心', synonyms: ['不心软', '下手稳', '斩断', '决绝'], tags: { sign: ['天蝎', '摩羯'], zodiac: ['蛇', '狗'], blood: ['A'] } },
  { id: 'merciful', label: '心软', synonyms: ['下不了手', '看不得', '容易原谅', '软'], tags: { sign: ['双鱼', '巨蟹'], zodiac: ['兔', '羊'], blood: ['AB'] } },
  { id: 'quirky', label: '古怪', synonyms: ['怪趣味', '不合群', '思路特别', '偏门'], tags: { sign: ['水瓶', '双子'], zodiac: ['猴', '鼠'], blood: ['AB'] } },
  { id: 'stoic', label: '能忍', synonyms: ['扛着不说', '憋得住', '不喊疼', '硬撑'], tags: { sign: ['摩羯', '天蝎'], zodiac: ['牛', '蛇'], blood: ['A'] } },
  { id: 'whimsical', label: '随心所欲', synonyms: ['想一出是一出', '看心情', '任性', '临时起意'], tags: { sign: ['射手', '水瓶'], zodiac: ['马', '猪'], blood: ['B'] } },
  { id: 'meticulous', label: '精细', synonyms: ['一点不差', '抠细节', '核对', '锱铢必较'], tags: { sign: ['处女', '摩羯'], zodiac: ['鸡', '牛'], blood: ['A'] } },
  { id: 'sly', label: '精明', synonyms: ['心里有算盘', '不吃亏', '会算', '机灵得很'], tags: { sign: ['天蝎', '双子'], zodiac: ['鼠', '蛇'], blood: ['AB'] } },
  { id: 'earnest', label: '认真', synonyms: ['上心', '当回事', '不含糊', '肯负责'], tags: { sign: ['处女', '摩羯'], zodiac: ['牛', '狗'], blood: ['A'] } },
  { id: 'sweet', label: '甜软', synonyms: ['甜', '软和', '好哄', '黏人'], tags: { sign: ['巨蟹', '双鱼'], zodiac: ['兔', '猪'], blood: ['AB'] } },
  { id: 'tough', label: '硬气', synonyms: ['不怕事', '顶着', '有骨气', '不好欺负'], tags: { sign: ['白羊', '狮子'], zodiac: ['虎', '龙'], blood: ['O'] } },
  { id: 'nimble', label: '手巧', synonyms: ['灵巧', '动手能力强', '学得快', '利索'], tags: { sign: ['双子', '处女'], zodiac: ['猴', '鼠'], blood: ['AB'] } },
  { id: 'cozy', label: '恋安逸', synonyms: ['图安稳', '不爱折腾', '求舒适', '恋家'], tags: { sign: ['金牛', '巨蟹'], zodiac: ['兔', '羊'], blood: ['B'] } },
  { id: 'unhurried', label: '慢条斯理', synonyms: ['节奏慢', '不着急', '缓缓来', '慢半拍'], tags: { sign: ['金牛', '双鱼'], zodiac: ['羊', '兔'], blood: ['B'] } },
  { id: 'hedonistic', label: '享乐', synonyms: ['爱吃爱玩', '图舒坦', '重视享受', '及时行乐'], tags: { sign: ['金牛', '狮子'], zodiac: ['羊', '猪'], blood: ['B'] } },
];

function traitById(id) { return TRAITS.find((t) => t.id === id) || null; }
function labelOf(id) { const t = traitById(id); return t ? t.label : id; }

// 二级库：命中至少两者（>=2/3）的特质 id 列表
function poolFor(sign, zodiac, blood) {
  const b = String(blood || '').toUpperCase();
  return TRAITS.filter((t) => {
    let c = 0;
    if (t.tags.sign.includes(sign)) c += 1;
    if (t.tags.zodiac.includes(zodiac)) c += 1;
    if (t.tags.blood.includes(b)) c += 1;
    return c >= 2;
  }).map((t) => t.id);
}

// 组合数：从 n 个里挑 k 个（无序）
function comb(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i += 1) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

module.exports = { SIGNS, ZODIACS, BLOODS, TRAITS, poolFor, traitById, labelOf, comb };
