'use strict';

const assert = require('node:assert');
const { Schedule, DEFAULT_BEDTIME } = require('./schedule');

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name); }
  catch (e) { console.log('  FAIL ' + name + ' -> ' + e.message); process.exitCode = 1; }
}
function prng(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function at(h, m) { const d = new Date(); d.setHours(h, m || 0, 0, 0); return d.getTime(); }
function tally(s, n) {
  const cnt = {}, seq = [];
  for (let i = 0; i < n; i++) { const p = s.pickSkill(i); cnt[p.id] = (cnt[p.id] || 0) + 1; seq.push(p.id); }
  return { cnt, seq };
}

console.log('== 1. 一日作息分段 ==');
ok('早八属于上午课程', () => {
  const s = new Schedule({ now: () => at(8, 0) });
  assert.strictEqual(s.segmentAt().id, 'morning');
  assert.strictEqual(s.segmentAt().kind, 'class');
});
ok('中午12-14点午休自由', () => {
  const s = new Schedule({ now: () => at(13, 0) });
  assert.strictEqual(s.segmentAt().id, 'noon');
  assert.strictEqual(s.segmentAt().kind, 'free');
});
ok('17-19点放学自由', () => assert.strictEqual(new Schedule({ now: () => at(18, 0) }).segmentAt().id, 'afterschool'));
ok('19点后晚自习', () => assert.strictEqual(new Schedule({ now: () => at(20, 0) }).segmentAt().id, 'evening'));
ok('23:00 就寝后跨午夜仍是就寝自由段', () => {
  assert.strictEqual(new Schedule({ now: () => at(23, 30) }).segmentAt().id, 'sleep');
  assert.strictEqual(new Schedule({ now: () => at(6, 0) }).segmentAt().id, 'sleep');
});
ok('23:00 就寝段kind为rest(自由非强制)', () => {
  assert.strictEqual(new Schedule({ now: () => at(23, 0) }).segmentAt().kind, 'rest');
});

console.log('== 2. 上课细化到每节课(50+10) ==');
ok('上午4节课，每节50分上课+10分课间', () => {
  const s = new Schedule();
  const seg = s.segments.find((x) => x.id === 'morning');
  const courses = s.coursesOf(seg);
  assert.strictEqual(courses.length, 8); // 4节×2行(上课+课间)
  assert.strictEqual(courses[0].hour, 8);
  assert.strictEqual(courses[0].no, 1);
  assert.strictEqual(courses[0].end, '08:50');
  assert.strictEqual(courses[1].rest, true);
  assert.strictEqual(courses[1].end, '09:00');
  assert.strictEqual(courses[2].hour, 9);
});
ok('下午3节课', () => {
  const s = new Schedule();
  const courses = s.coursesOf(s.segments.find((x) => x.id === 'afternoon'));
  assert.strictEqual(courses.length, 6);
  assert.strictEqual(courses[0].hour, 14);
  assert.strictEqual(courses[4].hour, 16);
});
ok('晚自习按就寝时间切课节(23点就寝=4节)', () => {
  const s = new Schedule();
  const courses = s.coursesOf(s.segments.find((x) => x.id === 'evening'));
  assert.strictEqual(courses.length, 8); // 19-22 四节 × (上课+课间)
  assert.strictEqual(courses[0].hour, 19);
});
ok('就寝改22:30晚自习变4节(末节22:00-22:30短课)', () => {
  const s = new Schedule({ bedtime: 22 * 60 + 30 });
  const courses = s.coursesOf(s.segments.find((x) => x.id === 'evening'));
  const lessons = courses.filter((c) => !c.rest);
  assert.strictEqual(lessons.length, 4); // 19,20,21 + 22点短课
  assert.strictEqual(lessons[3].start, '22:00');
  assert.strictEqual(lessons[3].end, '22:30');
});
ok('slotAt给出本地小时与phase', () => {
  const s = new Schedule();
  const a = s.slotAt(at(9, 49));
  const r = s.slotAt(at(9, 55));
  assert.strictEqual(a.hour, 9);
  assert.strictEqual(a.phase, 'action');
  assert.strictEqual(r.phase, 'rest');
});

console.log('== 3. 固定课：按小时排课，每天循环 ==');
ok('给8点这节排固定课，8点强制上该课', () => {
  const s = new Schedule({ now: () => at(8, 10), rand: prng(9) });
  assert.strictEqual(s.setLesson(8, 'fixed', 'work').ok, true);
  const p = s.planFor(at(8, 10));
  assert.strictEqual(p.kind, 'fixed');
  assert.strictEqual(p.skill.id, 'work');
});
ok('固定课忽略偏好与名单(桌宠不能改)', () => {
  const s = new Schedule({ now: () => at(8, 10), rand: () => 0 });
  s.setLesson(8, 'fixed', 'work');
  s.preferences = { music: 999 };
  s.blacklist = [{ kind: 'ban', skillId: 'work' }];
  assert.strictEqual(s.planFor(at(8, 10)).skill.id, 'work');
});
ok('9点同样是8点排的课(每天循环按小时)', () => {
  const s = new Schedule({ now: () => at(9, 10) });
  s.setLesson(8, 'fixed', 'work');
  assert.notStrictEqual(s.planFor(at(9, 10)).kind, 'fixed'); // 9点没排
  s.setLesson(9, 'fixed', 'music');
  assert.strictEqual(s.planFor(at(9, 10)).skill.id, 'music');
});
ok('上课节才可排课，课间小时与休息段拒绝', () => {
  const s = new Schedule();
  assert.strictEqual(s.setLesson(8, 'auto').ok, true);    // 上课
  assert.strictEqual(s.setLesson(13, 'auto').ok, false);  // 午休
  assert.strictEqual(s.setLesson(18, 'auto').ok, false);  // 放学后
  assert.strictEqual(s.setLesson(23, 'auto').ok, false);  // 就寝
  assert.strictEqual(s.setLesson(7, 'auto').ok, false);   // 上课前
});
ok('auto节桌宠自主，clear清除', () => {
  const s = new Schedule({ now: () => at(8, 10), rand: prng(4) });
  s.setLesson(8, 'auto');
  assert.strictEqual(s.planFor(at(8, 10)).kind, 'auto');
  s.setLesson(8, 'clear');
  assert.strictEqual(s.lessons[8], undefined);
});

console.log('== 4. 课间完全自主，宿主无法干涉 ==');
ok('课间不受固定课影响', () => {
  const s = new Schedule({ now: () => at(8, 55), rand: prng(2) });
  s.setLesson(8, 'fixed', 'work');
  const p = s.planFor(at(8, 55));
  assert.strictEqual(p.kind, 'break');
  assert.notStrictEqual(p.skill.id, 'work');
});
ok('课间强制睡觉请求被拒(不可干涉)', () => {
  const s = new Schedule({ now: () => at(8, 55) });
  assert.strictEqual(s.setForcedSleep('morning', true).ok, false);
});

console.log('== 5. 长休息：桌宠自主，宿主仅能强制睡觉 ==');
ok('午休强制睡觉生效，取消后恢复自由', () => {
  const s = new Schedule({ now: () => at(13, 0), rand: () => 0 });
  s.setForcedSleep('noon', true);
  assert.strictEqual(s.planFor().kind, 'sleep');
  s.setForcedSleep('noon', false);
  assert.notStrictEqual(s.planFor().kind, 'sleep');
});
ok('就寝默认自由，宿主可强制睡', () => {
  const s = new Schedule({ now: () => at(23, 0), rand: prng(6) });
  s.preferences = { music: 999 };
  assert.notStrictEqual(s.planFor().kind, 'sleep');
  s.setForcedSleep('sleep', true);
  assert.strictEqual(s.planFor().skill.id, 'sleep');
});
ok('仅午休/放学/就寝三段可强制', () => {
  const s = new Schedule();
  assert.strictEqual(s.setForcedSleep('noon', true).ok, true);
  assert.strictEqual(s.setForcedSleep('afterschool', true).ok, true);
  assert.strictEqual(s.setForcedSleep('sleep', true).ok, true);
  assert.strictEqual(s.setForcedSleep('morning', true).ok, false);
  assert.strictEqual(s.setForcedSleep('nope', true).ok, false);
});

console.log('== 6. 就寝时间权限 ==');
ok('就寝时间可设22:30且晚自习随之延长', () => {
  const s = new Schedule({});
  assert.strictEqual(s.setBedtime(22 * 60 + 30).ok, true);
  assert.strictEqual(s.segmentAt(at(23, 0)).id, 'sleep');
  assert.strictEqual(s.segmentAt(at(22, 45)).id, 'sleep');
});
ok('就寝时间超范围被拒', () => {
  const s = new Schedule({});
  assert.strictEqual(s.setBedtime(10 * 60).ok, false);
  assert.strictEqual(s.setBedtime(25 * 60).ok, false);
});

console.log('== 7. 选课：名单/偏好/新鲜度 ==');
ok('黑名单禁止的技能永不被选', () => {
  const s = new Schedule({ rand: () => 0 });
  s.blacklist = [{ kind: 'ban', skillId: 'idle' }];
  for (let i = 0; i < 30; i++) assert.notStrictEqual(s.pickSkill(i).id, 'idle');
});
ok('黑名单硬义务始终优先', () => {
  const s = new Schedule({ rand: () => 0.99 });
  s.blacklist = [{ kind: 'duty', skillId: 'music' }];
  for (let i = 0; i < 10; i++) assert.strictEqual(s.pickSkill(i).id, 'music');
});
ok('偏好权重生效(music最高)', () => {
  const s = new Schedule({ rand: prng(42) });
  s.preferences = { music: 100 };
  const { cnt } = tally(s, 200);
  assert.strictEqual(Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0], 'music', JSON.stringify(cnt));
});
ok('白名单提升选中率', () => {
  const s = new Schedule({ rand: prng(7) });
  s.whitelist = ['chat'];
  assert.ok(tally(s, 200).cnt.chat > 200 / s.skills.length);
});
ok('最近去重：相邻重复率低', () => {
  const s = new Schedule({ rand: prng(11) });
  const { seq } = tally(s, 200);
  let repeats = 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] === seq[i - 1]) repeats++;
  assert.ok(repeats < 20, 'repeats=' + repeats);
});
ok('久未使用权重回升', () => {
  const s = new Schedule({ rand: () => 0 });
  s.lastUsed = { idle: 100, walk: 0, play: 0, eat: 0, music: 0, chat: 0, work: 0, sleep: 0 };
  assert.strictEqual(s.pickSkill(110).id, 'idle');
});

console.log('== 8. 持久化 ==');
ok('snapshot含排课/强制睡觉/就寝且可还原', () => {
  const s1 = new Schedule({});
  s1.setBedtime(22 * 60);
  s1.setLesson(8, 'fixed', 'work');
  s1.setForcedSleep('noon', true);
  const s2 = new Schedule(s1.snapshot());
  assert.strictEqual(s2.bedtime, 22 * 60);
  assert.strictEqual(s2.lessons[8].skillId, 'work');
  assert.strictEqual(s2.forcedSleep.noon, true);
});
ok('timetable六段且上课段带courses', () => {
  const s = new Schedule({});
  const t = s.timetable();
  assert.strictEqual(t.length, 6);
  assert.ok(t[0].courses.length > 0);  // 上午课带课节
  assert.ok(t[1].courses.length === 0); // 午休无课节
});

console.log('\n' + pass + ' 项通过' + (process.exitCode ? '（有失败）' : '，全部通过'));
