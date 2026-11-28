/* 家电主规则：六类 selftest 覆盖 */
module.exports = {
  "ID": "appliance.frost",
  "PRIORITY": 30,
  "TOPIC": "appliance-frost",
  "WHEN": {
    "any": [
      "冰箱结霜",
      "冰箱结冰",
      "冷冻室霜",
      "除霜"
    ],
    "all": [],
    "not": [
      "冰箱价格"
    ]
  },
  "ANSWER": "先断电，把抽屉拿出来，让霜自然化掉，擦干再通电；别用尖锐东西去撬。",
  "FOLLOWUPS": {
    "多久化完": "大概两三个小时，开着门等就行，别急。"
  },
  "VARIANTS": {
    "不想断电": "那就只清冷藏室，冷冻室留到下次，其它步骤一样。"
  },
  "CANCEL": [
    "不用除霜了",
    "不弄了算了"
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
    "play": "铛铛～家务小课堂开课：{{fact}}。下课！"
  }
};
