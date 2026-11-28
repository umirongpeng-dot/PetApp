module.exports = {
  ID: 'bili.howto',
  PRIORITY: 30,
  TOPIC: 'bili-howto',
  // 触发词刻意不含请求动词（帮我/看看/打开/搜索/评论/播放...），
  // 否则装载期表 A 守卫会拒装；「帮我看看B站」必须能弃权交回模型。
  WHEN: { any: ['怎么让你看视频', '视频怎么放', 'b站怎么用'], all: [], not: ['帮我看看'] },
  ANSWER: '在面板左边点 B站，登录之后挑一条视频，我陪你一起看。',
  FOLLOWUPS: { '然后呢': '看完你点一下想聊的片段，我再接话。' },
  VARIANTS: { '不要弹幕': '把弹幕关掉就行，画面清爽些，其它步骤一样。' },
  CANCEL: ['不看了算了', '不用放视频', '别放视频了'],
  /* 覆盖声明：moodClassOf 产出 6 格（pos/flat/neg × high/low），
     本包只备 pos-high / neg-high / flat-low 三格 + 7 个 label 精确档；
     未覆盖的格静默落到 default（audit S-13 有可见断言）。 */
  STYLES: {
    '开心':   { warm: '好耶！{{fact}}，这就来～', cool: '{{fact}}。嗯，顺手的事。' },
    '满足':   { warm: '嗯嗯，{{fact}}，这样就好啦。', cool: '{{fact}}。挺好。' },
    '平静':   { warm: '好呀，{{fact}}。', cool: '{{fact}}。' },
    '烦':     { warm: '……行吧，{{fact}}，别急哈。', cool: '{{fact}}。就这样。' },
    '生气':   { warm: '自己点：{{fact}}！', cool: '{{fact}}。' },
    '难过':   { warm: '（小声）{{fact}}……', cool: '{{fact}}。' },
    '担心':   { warm: '别担心，{{fact}}，我陪着你。', cool: '{{fact}}。留意一下。' },
    'pos-high': { warm: '太好啦！{{fact}}！', cool: '{{fact}}。' },
    'neg-high': { warm: '……{{fact}}，先这样吧。', cool: '{{fact}}。' },
    'flat-low':  { warm: '嗯，{{fact}}。', cool: '{{fact}}。' },
    default: '{{fact}}。',
    short: { warm: '{{fact}}，先这样～', mid: '{{fact}}。就这些。', cool: '{{fact}}。就这样。' },
    play: '铛铛～观影小课堂开课：{{fact}}。下课！'
  }
};
