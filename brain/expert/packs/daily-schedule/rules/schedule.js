/* 日程主规则：六类 selftest 覆盖（命中 / 多轮 / 变体 / 取消 / 弃权 / 形近） */
module.exports = {
  "ID": "daily.schedule",
  "PRIORITY": 30,
  "TOPIC": "daily-schedule",
  "WHEN": {
    "any": [
      "几点上课",
      "课程表",
      "什么时候有课",
      "哪天有课",
      "作息表"
    ],
    "all": [],
    "not": [
      "课程价格"
    ]
  },
  "ANSWER": "课表在面板左边「班排表」那一页，按星期排好了；要改时间也在那页改。",
  "FOLLOWUPS": {
    "周末呢": "周末那两列也在同一页，往右拉就能看到。"
  },
  "VARIANTS": {
    "想改时间": "在「班排表」页点那一格改，改完会自动存下来。"
  },
  "CANCEL": [
    "不看了算了",
    "不用排课了"
  ],
  "STYLES": {
    "开心": {
      "warm": "好耶！{{fact}}，这就来～",
      "cool": "{{fact}}。嗯，顺手的事。"
    },
    "满足": {
      "warm": "嗯嗯，{{fact}}，这样就好啦。",
      "cool": "{{fact}}。挺好。"
    },
    "平静": {
      "warm": "好呀，{{fact}}。",
      "cool": "{{fact}}。"
    },
    "烦": {
      "warm": "……行吧，{{fact}}，别急哈。",
      "cool": "{{fact}}。就这样。"
    },
    "生气": {
      "warm": "自己办：{{fact}}！",
      "cool": "{{fact}}。"
    },
    "难过": {
      "warm": "（小声）{{fact}}……",
      "cool": "{{fact}}。"
    },
    "担心": {
      "warm": "别担心，{{fact}}，我陪着你。",
      "cool": "{{fact}}。留意一下。"
    },
    "pos-high": {
      "warm": "太好啦！{{fact}}！",
      "cool": "{{fact}}。"
    },
    "neg-high": {
      "warm": "……{{fact}}，先这样吧。",
      "cool": "{{fact}}。"
    },
    "flat-low": {
      "warm": "嗯，{{fact}}。",
      "cool": "{{fact}}。"
    },
    "default": "{{fact}}。",
    "short": {
      "warm": "{{fact}}，先这样～",
      "mid": "{{fact}}。就这些。",
      "cool": "{{fact}}。就这样。"
    },
    "play": "铛铛～课表小管家上线：{{fact}}。下课！"
  }
};
