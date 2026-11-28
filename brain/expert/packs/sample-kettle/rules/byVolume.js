module.exports = {
  ID: 'kettle.byVolume',
  PRIORITY: 31,
  TOPIC: '水垢',
  MODE: 'strict',
  WHEN: { any: ['水垢', '升', '容量'], all: [], not: [] },
  respond(ctx) {
    const m = ctx.norm.match(/(\d+)\s*(升|l|L)/);
    if (!m) return null;                 // 空文本 → 不进 candidates（N-1 准入）
    const litres = Number(m[1]);
    if (litres > 2) return '大壶按每升水配 50 毫升白醋，其余步骤一样。';
    return '小壶用等量白醋和清水就行，煮开静置十分钟。';
  }
};
