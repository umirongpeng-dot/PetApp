module.exports = {
  ID: 'identity.recall',
  PRIORITY: 20,
  TOPIC: '名字',
  MODE: 'strict',
  WHEN: { any: ['我叫什么', '我的名字', '我是谁'], all: [], not: [] },
  ANSWER: '你叫{{session.name}}。',
  FOLLOWUPS: {}
};
