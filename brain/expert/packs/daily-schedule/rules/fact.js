/* 日程 FACT 规则：真包层面验证 FACT 不再是死字段；不与 VARIANTS/FOLLOWUPS 同写 */
module.exports = {
  "ID": "daily.fact",
  "PRIORITY": 30,
  "TOPIC": "daily-fact",
  "WHEN": {
    "any": [
      "作息怎么排",
      "起床时间",
      "睡觉时间"
    ],
    "all": [],
    "not": []
  },
  "ANSWER": "作息按班排表走，起床和睡觉时间在「设置」那一页调。",
  "FACT": "作息按班排表走，起床和睡觉时间在「设置」那一页调。",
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
    "play": "铛铛～作息广播：{{fact}}。完毕！"
  }
};
