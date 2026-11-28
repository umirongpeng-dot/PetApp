/* 家电 FACT 规则：无变体无追问，合法使用 FACT */
module.exports = {
  "ID": "appliance.odor",
  "PRIORITY": 30,
  "TOPIC": "appliance-odor",
  "WHEN": {
    "any": [
      "微波炉有味",
      "微波炉串味",
      "炉腔味道"
    ],
    "all": [],
    "not": []
  },
  "ANSWER": "一碗水加几片柠檬，中火转三分钟，闷一会儿再擦干净，味道就散了。",
  "FACT": "一碗水加几片柠檬，中火转三分钟，闷一会儿再擦干净，味道就散了。",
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
    "play": "铛铛～厨房广播：{{fact}}。完毕！"
  }
};
