const params = new URLSearchParams(location.search);
const petId = params.get('pet') || 'pet-1';
const $ = (id) => document.getElementById(id);

let cfg = null;
let pet = null;
let pendingDelete = null;

function showTab(name) {
  document.querySelectorAll('header button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('main section').forEach((s) => s.classList.toggle('active', s.id === name));
}

document.querySelectorAll('header button[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('close').addEventListener('click', () => petApi.closePanel());

function appendMsg(who, text) {
  const div = document.createElement('div');
  div.className = 'msg' + (who === '你' ? ' me' : '');
  div.textContent = who + '：' + text;
  $('messages').appendChild(div);
  $('messages').scrollTop = $('messages').scrollHeight;
}

async function sendChat() {
  const text = $('chatInput').value.trim();
  if (!text) return;
  $('chatInput').value = '';
  appendMsg('你', text);
  const result = await petApi.sendChat(text, petId);
  appendMsg('宠物', result.reply);
  petApi.speakToPet(result.reply, petId);
}

$('send').addEventListener('click', sendChat);
$('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
});

function todoKey() {
  return 'standalone-pet-todos-' + petId;
}

function loadTodos() {
  try {
    return JSON.parse(localStorage.getItem(todoKey()) || '[]');
  } catch {
    return [];
  }
}

function saveTodos(list) {
  localStorage.setItem(todoKey(), JSON.stringify(list));
  renderTodos();
}

function renderTodos() {
  const list = loadTodos().sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return (a.due || '9999').localeCompare(b.due || '9999');
  });
  $('todos').innerHTML = '';
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'todo' + (item.done ? ' done' : '');
    const span = document.createElement('span');
    span.textContent = item.text + (item.due ? '（' + item.due.replace('T', ' ') + '）' : '');
    const done = document.createElement('button');
    done.className = 'plain';
    done.textContent = item.done ? '撤销' : '完成';
    done.onclick = () => {
      item.done = !item.done;
      saveTodos(list);
    };
    const del = document.createElement('button');
    del.className = 'plain';
    del.textContent = pendingDelete === item.id ? '确认删除' : '删除';
    del.onclick = () => {
      if (pendingDelete === item.id) {
        pendingDelete = null;
        saveTodos(list.filter((t) => t.id !== item.id));
      } else {
        pendingDelete = item.id;
        renderTodos();
      }
    };
    row.append(span, done, del);
    $('todos').appendChild(row);
  }
}

$('addTodo').addEventListener('click', () => {
  const text = $('todoText').value.trim();
  if (!text) return;
  const list = loadTodos();
  list.push({ id: String(Date.now()), text, due: $('todoDue').value || '', done: false, reminded: false });
  saveTodos(list);
  $('todoText').value = '';
  $('todoDue').value = '';
});

setInterval(() => {
  const now = Date.now();
  for (const item of loadTodos()) {
    if (item.done || item.reminded || !item.due) continue;
    const diff = new Date(item.due).getTime() - now;
    if (diff <= 5 * 60 * 1000) {
      petApi.speakToPet('提醒一下：' + item.text, petId);
      item.reminded = true;
      const list = loadTodos();
      const target = list.find((t) => t.id === item.id);
      if (target) target.reminded = true;
      saveTodos(list);
    }
  }
}, 30000);

function fillSettings() {
  $('petSize').value = pet.size || 320;
  $('petFixed').checked = Boolean(pet.fixed);
  $('baseURL').value = cfg.chat.baseURL || '';
  $('apiKey').value = cfg.chat.apiKey || '';
  $('model').value = cfg.chat.model || '';
  $('httpPort').value = cfg.http.port || 7340;
  $('httpEnabled').checked = cfg.http.enabled !== false;
}

$('save').addEventListener('click', async () => {
  const next = JSON.parse(JSON.stringify(cfg));
  const target = next.pets.find((p) => p.id === petId) || next.pets[0];
  target.size = Math.max(160, Math.min(600, Number($('petSize').value) || 320));
  target.fixed = $('petFixed').checked;
  next.chat.baseURL = $('baseURL').value.trim();
  next.chat.apiKey = $('apiKey').value.trim();
  next.chat.model = $('model').value.trim();
  next.http.port = Number($('httpPort').value) || 7340;
  next.http.enabled = $('httpEnabled').checked;
  cfg = await petApi.setConfig(next);
  pet = cfg.pets.find((p) => p.id === petId) || cfg.pets[0];
  $('status').textContent = '已保存。HTTP 端口改动需重启应用生效。';
});

$('addPet').addEventListener('click', async () => {
  const next = JSON.parse(JSON.stringify(cfg));
  const id = 'pet-' + Date.now();
  next.pets.push({
    id,
    name: '新宠物 ' + (next.pets.length + 1),
    size: 320,
    x: null,
    y: null,
    fixed: false,
    persona: next.pets[0].persona,
  });
  cfg = await petApi.setConfig(next);
  $('status').textContent = '已添加宠物，窗口已创建。';
});

$('removePet').addEventListener('click', async () => {
  if (cfg.pets.length <= 1) {
    $('status').textContent = '至少保留一只宠物。';
    return;
  }
  const next = JSON.parse(JSON.stringify(cfg));
  next.pets = next.pets.filter((p) => p.id !== petId);
  await petApi.setConfig(next);
  petApi.closePanel();
});

// === 班排表（课程表 UI，走本地 HTTP /schedule）===
let schState = null;
const schBase = () => 'http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/schedule';

async function schFetch(action, extra) {
  try {
    const opt = action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {};
    const r = await fetch(schBase(), opt);
    return await r.json();
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function kindTag(kind) {
  if (kind === 'class') return '<span class="sch-tag tag-class">上课</span>';
  if (kind === 'free') return '<span class="sch-tag tag-free">自由</span>';
  return '<span class="sch-tag tag-sleep">就寝</span>';
}
const REST_SEGS = [
  { id: 'noon', name: '午休' },
  { id: 'afterschool', name: '放学后' },
  { id: 'sleep', name: '就寝' },
];
let selHour = null; // 当前选中的课节(本地小时)
const schCollapsed = new Set(); // 被折叠的上课段 id（默认全部展开）

async function renderSchedule() {
  const d = await schFetch(null);
  if (!d.ok) { $('schNow').textContent = '读取失败：' + (d.error || '请确认 HTTP API 已开启'); return; }
  schState = d;
  const now = d.now;
  const curId = now.segment.id;
  const plan = d.previewPlan || d.plan;
  const planName = plan && plan.skill ? plan.skill.name : '—';
  const kindLabel = { fixed: '固定课', auto: '自由选课', break: '课间自主', free: '自由时间', sleep: '强制睡觉' };

  $('schClock').textContent = '现在 ' + new Date().toTimeString().slice(0, 5);
  $('schNow').innerHTML =
    '<div class="big">' + now.segment.name + ' · ' + (now.segment.kind === 'class' ? (now.phase === 'action' ? '上课中' : '课间休息') : '自由时段') + '</div>' +
    '<div class="sub">本阶段剩余 ' + now.remainMin + ' 分钟　|　宠物正在：' + (d.enabled ? planName : '（自动排程未开启）') +
    (plan && d.enabled ? '　<span class="sch-tag ' + (plan.kind === 'fixed' ? 'tag-fixed' : plan.kind === 'sleep' ? 'tag-sleepon' : 'tag-auto') + '">' + (kindLabel[plan.kind] || plan.kind) + '</span>' : '') + '</div>';
  $('schToggle').textContent = d.enabled ? '关闭自动排程' : '开启自动排程';
  $('schBedtime').value = d.bedtime || '21:00';

  // 课表：按段分组，上课段展开每节课(上课行+课间行)
  if (selHour === null) selHour = now.hour;
  const isCurCourse = (c) => c.hour === now.hour && now.segment.kind === 'class';
  $('schTable').innerHTML = d.timetable.map((s) => {
    const isCurSeg = s.id === curId;
    let inner;
    if (s.kind === 'class') {
      const folded = schCollapsed.has(s.id);
      const courseRows = s.courses.map((c) => {
        if (c.rest) {
          return '<div class="sch-course rest"><span class="no">课间</span><span class="tm">' + c.start + '-' + c.end + '</span><span class="sk">桌宠自主 · 宿主无法干涉</span></div>';
        }
        const selected = c.hour === selHour;
        const isCur = isCurSeg && isCurCourse(c);
        const lesson = (d.lessons || {})[c.hour];
        let sk = '<span style="color:#99a">宠物自主</span>';
        if (lesson && lesson.kind === 'fixed') sk = '<span class="sch-tag tag-fixed">固定课</span> ' + (c.skillName || '');
        else if (lesson && lesson.kind === 'auto') sk = '<span class="sch-tag tag-auto">自由选课</span>';
        return '<div class="sch-course' + (selected ? ' sel' : '') + (isCur ? ' cur' : '') + '" data-hour="' + c.hour + '">' +
          '<span class="no">第' + c.no + '节</span><span class="tm">' + c.start + '-' + c.end + '</span>' +
          '<span class="sk">' + sk + '</span>' + (isCur ? '<span class="sch-nowflag">● 当前</span>' : '') + '</div>';
      }).join('');
      const fixedCount = s.courses.filter((c) => !c.rest && c.lesson && c.lesson.kind === 'fixed').length;
      const summary = folded && fixedCount ? ' · ' + fixedCount + '节固定课' : '';
      inner = '<div class="sch-seg-head" data-fold="' + s.id + '">' +
        '<span class="sch-caret">' + (folded ? '▶' : '▼') + '</span>' +
        '<span class="sch-name" style="font-weight:500">' + s.name + '</span>' + kindTag(s.kind) +
        '<span class="rng" style="margin-left:auto">' + s.start + ' - ' + s.end + '</span>' +
        (folded ? '<span class="sch-tag">' + s.courses.filter((c) => !c.rest).length + '节课' + summary + '</span>' : '') +
        (isCurSeg ? '<span class="sch-nowflag">● 当前段</span>' : '') + '</div>' +
        '<div class="sch-courses' + (folded ? ' collapsed' : '') + '">' + courseRows + '</div>';
    } else {
      const fsTag = s.forcedSleep ? '<span class="sch-tag tag-sleepon">已强制睡觉</span>' : '';
      inner = '<div class="sch-seg-head"><span class="sch-name" style="font-weight:500">' + s.name + '</span>' + kindTag(s.kind) +
        '<span class="rng" style="margin-left:auto">' + s.start + ' - ' + s.end + '</span>' +
        (isCurSeg ? '<span class="sch-nowflag">● 当前段</span>' : '') + '</div>' +
        '<div class="sch-free-note">' + (s.forcedSleep ? '宿主强制睡觉' : '桌宠自由决定做什么') + ' ' + fsTag + '</div>';
    }
    return '<div class="sch-seg">' + inner + '</div>';
  }).join('');

  // 课节点击选中
  $('schTable').querySelectorAll('.sch-course[data-hour]').forEach((el) => {
    el.onclick = () => { selHour = Number(el.dataset.hour); renderSchedule(); };
  });
  // 上课段头部点击折叠/展开
  $('schTable').querySelectorAll('.sch-seg-head[data-fold]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.fold;
      if (schCollapsed.has(id)) schCollapsed.delete(id); else schCollapsed.add(id);
      renderSchedule();
    };
  });

  // 技能下拉
  if (d.skills) $('schSkill').innerHTML = d.skills.map((s) => '<option value="' + s.id + '">' + s.name + '</option>').join('');
  // 选中课节的排课状态
  const lesson = (d.lessons || {})[selHour];
  const skillSel = d.skills && d.skills.find((s) => s.id === (lesson && lesson.skillId));
  if (lesson && lesson.kind === 'fixed') {
    $('schSlotTag').className = 'sch-tag tag-fixed';
    $('schSlotTag').textContent = String(selHour).padStart(2, '0') + ':00 固定课：' + (skillSel ? skillSel.name : lesson.skillId);
    if (skillSel) $('schSkill').value = skillSel.id;
  } else if (lesson && lesson.kind === 'auto') {
    $('schSlotTag').className = 'sch-tag tag-auto';
    $('schSlotTag').textContent = String(selHour).padStart(2, '0') + ':00 自由选课';
  } else {
    $('schSlotTag').className = 'sch-tag tag-auto';
    $('schSlotTag').textContent = String(selHour).padStart(2, '0') + ':00 未排课（默认自主）';
  }

  // 强制睡觉按钮（仅午休/放学后/就寝）
  const fs = d.forcedSleep || {};
  $('schSleepBtns').innerHTML = REST_SEGS.map((r) =>
    '<button class="plain ' + (fs[r.id] ? 'btn-on' : '') + '" data-seg="' + r.id + '">' + r.name + (fs[r.id] ? ' · 睡觉中' : ' · 自由') + '</button>'
  ).join('');
  $('schSleepBtns').querySelectorAll('button[data-seg]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.seg;
      await schFetch('setForcedSleep', { segmentId: id, value: !Boolean(fs[id]) });
      renderSchedule();
    };
  });
}

$('schRefresh').addEventListener('click', renderSchedule);
$('schToggle').addEventListener('click', async () => {
  if (!schState) return;
  await schFetch(schState.enabled ? 'disable' : 'enable');
  renderSchedule();
});
$('schSetBedtime').addEventListener('click', async () => {
  const r = await schFetch('setBedtime', { value: $('schBedtime').value });
  if (!r.ok) { $('schNow').textContent = '设置失败：' + (r.error || ''); return; }
  renderSchedule();
});
function setSelLesson(kind, skillId) {
  if (selHour === null) return;
  const payload = { hour: selHour, kind };
  if (skillId !== undefined) payload.skillId = skillId;
  schFetch('setLesson', payload).then((r) => {
    if (!r.ok) $('schNow').textContent = '排课失败：' + (r.error || '');
    renderSchedule();
  });
}
$('schSetFixed').addEventListener('click', () => setSelLesson('fixed', $('schSkill').value));
$('schSetAuto').addEventListener('click', () => setSelLesson('auto'));
$('schClearLesson').addEventListener('click', () => setSelLesson('clear'));

// === 人格档案 ===
let psState = null;
const psBase = () => 'http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/persona';
async function psFetch(action, extra) {
  try {
    const opt = action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {};
    const r = await fetch(psBase(), opt);
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}
function renderPersona(d) {
  psState = d;
  const p = d.profile;
  $('psState').textContent = d.exists ? '已固化 · 运行期只读' : '未生成';
  $('psEmpty').style.display = d.exists ? 'none' : 'block';
  $('psBody').style.display = d.exists ? 'block' : 'none';
  if (!d.exists || !p) return;
  $('psName').value = p.identity.name || '';
  const cls = { auto: 'trait-auto', host: 'trait-host', revise: 'trait-revise' };
  const src = { auto: '自动', host: '宿主自选', revise: '历史修正' };
  const labelOf = {}; (d.traits || []).forEach((t) => { labelOf[t.id] = t.label; });
  const zh = (id) => labelOf[id] || id;
  $('psTraits').innerHTML = '<div style="color:#566;margin-bottom:4px">特质槽 ' + p.traits.length + '/9</div>' +
    p.traits.map((t) => '<span class="trait-chip ' + (cls[t.source] || '') + '">' + zh(t.id) + ' · ' + (src[t.source] || t.source) + '</span>').join('') +
    '<div class="hint">风格：' + (p.style || '—') + '<br>基调：' + (p.tone || '—') + '</div>';
  $('psMeta').textContent = '三重标签：' + p.origin.zodiac + '/' + p.origin.blood + '/' + p.origin.sign +
    '　二级库 ' + (p.origin.poolSize || (p.origin.pool || []).length) + ' 项' +
    '　创建于 ' + new Date(p.createdAt).toLocaleString();
  const inUse = new Set(p.traits.map((t) => t.id));
  $('psPool').innerHTML = (p.origin.pool || []).map((id) =>
    '<span class="trait-chip' + (inUse.has(id) ? ' trait-auto' : '') + '">' + (inUse.has(id) ? '● ' : '') + zh(id) + '</span>'
  ).join('') || '（空）';
  $('psLedger').innerHTML = p.ledger.map((l) => '<div>' + new Date(l.ts).toLocaleString() + ' · ' + l.detail + '</div>').join('');
  $('psReviseTrait').innerHTML = p.traits.map((t) => '<option value="' + t.id + '">' + zh(t.id) + '</option>').join('');
}
async function loadPersona() { renderPersona(await psFetch(null)); }
$('psRefresh').addEventListener('click', loadPersona);
$('psSearch').addEventListener('click', async () => {
  const kw = $('psKeyword').value.trim();
  const sel = { zodiac: $('psZodiac').value, blood: $('psBlood').value, sign: $('psSign').value };
  const r = await psFetch('search', Object.assign({ keyword: kw }, sel));
  const opts = (r.results || []).map((v) => '<option>' + v + '</option>').join('');
  $('psHostTrait').innerHTML = '<option value="">（不选，只按生日抽 3 个）</option><option value="random">池内随机挑一个</option>' +
    (opts || '<option value="" disabled>（二级库内无匹配）</option>');
});
$('psGenerate').addEventListener('click', async () => {
  const name = $('psName0').value.trim();
  if (!name) { $('psState').textContent = '请先填名字（身份字段）'; return; }
  const birthDate = $('psBirth').value;
  if (!birthDate) { $('psState').textContent = '请先填出生日期（初始特质的抽取种子）'; return; }
  $('psState').textContent = '生成中…';
  const r = await psFetch('generate', {
    name, birthDate,
    zodiac: $('psZodiac').value, blood: $('psBlood').value, sign: $('psSign').value,
    hostTrait: $('psHostTrait').value || '',
  });
  if (!r.ok) { $('psState').textContent = '生成失败：' + (r.error || ''); return; }
  loadPersona();
});
$('psSetName').addEventListener('click', async () => {
  const r = await psFetch('setName', { value: $('psName').value });
  if (!r.ok) $('psState').textContent = '保存失败：' + (r.error || '');
  loadPersona();
});
$('psRevise').addEventListener('click', async () => {
  const id = $('psReviseTrait').value;
  await psFetch('noteBlocked', { traitId: id });
  const r = await psFetch('revise', { traitId: id });
  if (!r.ok) $('psState').textContent = '销账失败：' + (r.error || '（未达阈值，需累计3次被拦）');
  loadPersona();
});

// === 记忆库 ===
const memBase = () => 'http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/memory';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MEM_SRC = { host: '宿主说的', agent: '我自己', journal: '日记', dream: '梦', system: '系统', diary: '日记存档', mental: '心理活动存档' };
const MEM_KIND = { fact: '事实', pact: '约定', episode: '经历', mood: '情绪', dream: '梦境', chat: '事实', action: '经历', note: '约定', journal: '日记', dialogue: '对话', mental: '心理活动' };
let memTag = ''; // 当前标签筛选（第三层）
const MEM_PAGE_SIZE = 15;
let memPage = 1;
let memRowsCache = [];

function paintMemPage() {
  const total = memRowsCache.length;
  const pages = Math.max(1, Math.ceil(total / MEM_PAGE_SIZE));
  memPage = Math.min(Math.max(1, memPage), pages);
  const start = (memPage - 1) * MEM_PAGE_SIZE;
  const slice = memRowsCache.slice(start, start + MEM_PAGE_SIZE);
  $('memList').innerHTML = slice.length && typeof slice[0] === 'string' ? slice.join('') : renderMemRows(slice);
  $('memPage').textContent = total ? ('第 ' + memPage + ' / ' + pages + ' 页 · 共 ' + total + ' 条') : '—';
}

async function memFetch(action, extra, qs) {
  try {
    const url = memBase() + (qs ? '?' + new URLSearchParams(qs).toString() : '');
    const opt = action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {};
    const r = await fetch(url, opt);
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

function renderMemStat(s) {
  if (!s) return;
  $('memStat').textContent = '活跃 ' + s.active + ' · 遗忘 ' + s.forgetting +
    ' · 白/灰 ' + s.bias.white + '/' + s.bias.gray + ' · 已打包 ' + s.packedDays + ' 天';
}

function renderMemRows(rows) {
  if (!rows.length) return '<div class="hint" style="padding:10px">（这一层还是空的）</div>';
  return rows.map((r) => {
    const badges = [];
    const isTotalNow = r.layer === 'total';
    badges.push(r.layer === 'index' ? '<span class="mem-badge">二级库 · 周档</span>'
      : (isTotalNow ? '<span class="mem-badge">原始账本</span>'
        : (r.pin ? '<span class="mem-badge pin">永不遗忘</span>' : '<span class="mem-badge">权重 ' + Number(r.weight).toFixed(2) + '</span>')));
    badges.push('<span class="mem-badge' + (r.source === 'host' ? ' host' : r.source === 'dream' ? ' dream' : '') + '">' + (MEM_SRC[r.source] || r.source) + '</span>');
    badges.push('<span class="mem-badge">' + (MEM_KIND[r.kind] || r.kind) + '</span>');
    if (r.dialogue) badges.push('<span class="mem-badge host">双方对话</span>');
    const lbls = (r.entities || []).map((x) => '<span class="lbl ent">' + esc(x) + '</span>').join('') + (r.topics || []).map((x) => '<span class="lbl top">' + esc(x) + '</span>').join('');
    const isForget = r.layer === 'forgetting';
    const isTotal = r.layer === 'total' || r.layer === 'index';
    const text = esc(String(r.text || '')).replace(/\n/g, '<br>');
    const acts = r.layer === 'index' ? '<span class="hint">二级库 · ' + esc(r.week || '') + '</span>'
      : (isTotal ? '<span class="hint">总库只读</span>' :
      '<button class="plain" data-mem-pin="' + esc(r.id) + '" data-pin="' + (r.pin ? '0' : '1') + '">' + (r.pin ? '解钉' : '置顶') + '</button>' +
      '<button class="plain" data-mem-weight="' + esc(r.id) + '">调权</button>' +
      (isForget ? '<button class="plain" data-mem-recover="' + esc(r.id) + '">召回</button>' : '') +
      '<button class="plain" data-mem-del="' + esc(r.id) + '">删</button>');
    return '<div class="mem-row">' +
      '<div class="mtext">' + badges.join('') + lbls + text + '</div>' +
      '<div class="mmeta">' + new Date(r.at).toLocaleString() + (r.count > 1 ? '<br>重复 ×' + r.count : '') + '</div>' +
      '<div class="mact">' + acts + '</div></div>';
  }).join('');
}

function renderMemTags(t) {
  const box = $('memTags');
  if (!t) { box.innerHTML = ''; return; }
  const chip = (x, cls) => '<span class="mem-tag ' + cls + (memTag === x.label ? ' on' : '') + '" data-tag="' + esc(x.label) + '">' + esc(x.label) + '<small>' + x.n + '</small></span>';
  const parts = [];
  if (memTag) parts.push('<span class="mem-tag on" data-tag="">× 取消筛选</span>');
  (t.entities || []).slice(0, 12).forEach((x) => parts.push(chip(x, 'ent')));
  (t.topics || []).slice(0, 12).forEach((x) => parts.push(chip(x, 'top')));
  box.innerHTML = parts.join('') || '<span class="hint">（这一层还没有标签）</span>';
}

document.addEventListener('click', (e) => {
  const el = e.target.closest && e.target.closest('#memTags [data-tag]');
  if (!el) return;
  const v = el.getAttribute('data-tag');
  memTag = v === memTag ? '' : v;
  loadMemory();
});

async function loadMemory() {
  const layer = $('memLayer').value;
  if (layer === 'audit') {
    const d = await memFetch(null);
    if (!d.ok) { $('memList').innerHTML = '<div class="hint" style="padding:10px">' + esc(d.error || '读取失败') + '</div>'; return; }
    renderMemStat(d.stats);
    paintFormula(d.formula);
    const rows = d.audits || [];
    memRowsCache = rows.map((a) => '<div class="mem-row"><div class="mtext">' + esc(a.text) + '</div><div class="mmeta">' +
      new Date(a.at).toLocaleString() + '<br>由 ' + esc(a.by) + (a.reason ? ' · ' + esc(a.reason) : '') + '</div></div>');
    memPage = 1;
    paintMemPage();
    if (!rows.length) $('memList').innerHTML = '<div class="hint" style="padding:10px">还没有销账记录（任何删除都会留痕）</div>';
    return;
  }
  const q = $('memQuery').value.trim();
  const isIndexLayer = layer === 'diary' || layer === 'mental';
  const d = await memFetch(null, null, {
    layer, q,
    tag: isIndexLayer ? '' : memTag,
    kind: layer === 'total' ? $('memKind').value : '',
  });
  if (!d.ok) { $('memList').innerHTML = '<div class="hint" style="padding:10px">' + esc(d.error || '读取失败') + '</div>'; return; }
  renderMemStat(d.stats);
  renderMemTags(d.tags);
  paintFormula(d.formula);
  memRowsCache = d.rows || [];
  memPage = 1;
  paintMemPage();
  if (layer === 'total' || layer === 'conversation') {
    $('memList').insertAdjacentHTML('afterbegin', '<div class="hint" style="padding:8px">总库为原始账本（append-only），同一条记忆会与活跃/遗忘层重复显示；对话带「双方对话」标记。</div>');
  }
  if (isIndexLayer) {
    $('memList').insertAdjacentHTML('afterbegin', '<div class="hint" style="padding:8px">'
      + (layer === 'diary'
        ? '日记来源：二级库\日记\<周>.md（正文 + 触发方式 + 当时心情），与 桌面\桌宠记忆\diary\ 的可读副本同源。'
        : '心理活动来源：二级库\心理活动\<周>.md（心情 / 效价 / 唤醒 / 强度 / 归属 / 念头）。话题型只留念头，不改心情。')
      + '</div>');
  }
  if (layer === 'forgetting') {
    $('memList').insertAdjacentHTML('afterbegin', '<div class="hint" style="padding:8px">遗忘层：可「召回」（重置衰减、不限次数、留审计）或「删」（留销账痕迹）。</div>');
  }
}

$('memPrev').addEventListener('click', () => { memPage--; paintMemPage(); });
$('memNext').addEventListener('click', () => { memPage++; paintMemPage(); });

$('memRefresh').addEventListener('click', loadMemory);
$('memLayer').addEventListener('change', loadMemory);
$('memSearch').addEventListener('click', loadMemory);
$('memQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadMemory(); });
$('memRecall').addEventListener('click', async () => {
  const text = $('memQuery').value.trim();
  if (!text) { $('memRecallOut').textContent = '先在上面的输入框里写一句话'; return; }
  const d = await memFetch('recall', { text, k: 6, markUse: false });
  const rows = d.rows || [];
  $('memRecallOut').innerHTML = rows.length
    ? '召回 ' + rows.length + ' 条：' + rows.map((r) => '「' + esc(String(r.text).slice(0, 20)) + '」' + Number(r.score).toFixed(2)).join('　')
    : '没命中：不在活跃层，或标签对不上（正常，说明它该被忘了）';
});
$('memList').addEventListener('click', async (e) => {
  const pinBtn = e.target.closest('[data-mem-pin]');
  if (pinBtn) {
    await memFetch('pin', { id: pinBtn.dataset.memPin, value: pinBtn.dataset.pin === '1', boost: 2 });
    return loadMemory();
  }
  const recBtn = e.target.closest('[data-mem-recover]');
  if (recBtn) {
    const d = await memFetch('recover', { id: recBtn.dataset.memRecover, reason: '宿主在面板召回' });
    $('memOut').textContent = d.ok ? '已召回，衰减计时重置（审计已留痕）' : '召回失败：' + (d.error || '条目不存在');
    return loadMemory();
  }
  const wBtn = e.target.closest('[data-mem-weight]');
  if (wBtn) {
    const initW = prompt('初始权重（0.05 ~ 10，越大越不易遗忘）：', '1');
    if (initW == null) return;
    const hl = prompt('半衰期（小时，1 ~ 8760，越大衰减越慢）：', '168');
    if (hl == null) return;
    const d = await memFetch('setWeight', { id: wBtn.dataset.memWeight, initWeight: Number(initW), halfLife: Number(hl) });
    $('memOut').textContent = d.ok ? '已调整单条权重（审计已留痕）' : '调整失败：' + (d.error || '');
    return loadMemory();
  }
  const delBtn = e.target.closest('[data-mem-del]');
  if (delBtn) {
    if (!confirm('删除这条记忆？会留下销账记录，宿主可查。')) return;
    await memFetch('remove', { id: delBtn.dataset.memDel, by: 'host', reason: '宿主在面板删除' });
    return loadMemory();
  }
});
$('memAdd').addEventListener('click', async () => {
  const t = $('memNew').value.trim();
  if (!t) return;
  const d = await memFetch('add', { text: t, kind: 'note', source: 'host', initWeight: 1.8, halfLife: 720 });
  $('memOut').textContent = d.ok ? '已记下：' + t : '失败：' + (d.error || '');
  $('memNew').value = '';
  loadMemory();
});
$('memPack').addEventListener('click', async () => {
  const d = await memFetch('pack', {});
  $('memOut').textContent = d.ok ? '日结完成：新增 ' + (d.result.added || 0) + ' 条，活跃 ' + d.result.active + ' / 遗忘 ' + d.result.forgetting : ('失败：' + (d.error || ''));
  loadMemory();
});
$('memForget').addEventListener('click', async () => {
  const d = await memFetch('forgetTick', { ratio: 0.15 });
  $('memOut').textContent = d.ok ? '推移一轮：删除 ' + d.result.removed + ' 条，剩 ' + d.result.left + ' 条' : ('失败：' + (d.error || ''));
  loadMemory();
});
$('memDream').addEventListener('click', async () => {
  const d = await memFetch('dream', {});
  $('memOut').textContent = d.recalled ? '梦见了：「' + d.recalled.text.slice(0, 30) + '」→ 已追回活跃层' : '这一觉没梦见什么（概率事件）';
  loadMemory();
});
$('memJournal').addEventListener('click', async () => {
  const words = Math.max(0, Math.min(3000, Number($('memDiaryWords').value) || 0));
  $('memOut').textContent = '正在生成日记（0 表示默认两三句）…';
  const d = await memFetch('journal', { words });
  $('memOut').textContent = d.ok
    ? '日记已写入：' + String((d.result && d.result.event && d.result.event.text) || '').slice(0, 80)
    : '生成失败：' + (d.error || '');
});
$('memKind').addEventListener('change', loadMemory);

// === 权重公式面板 ===
const FORMULA_KEYS = ['decayCap', 'forgetK', 'recentStep', 'recentCap', 'biasCap'];
function paintFormula(f) {
  if (!f) return;
  for (const k of FORMULA_KEYS) { const el = $('f' + k[0].toUpperCase() + k.slice(1)); if (el) el.value = f[k]; }
}
function readFormulaPatch() {
  const p = {};
  for (const k of FORMULA_KEYS) { const el = $('f' + k[0].toUpperCase() + k.slice(1)); if (el) p[k] = el.value; }
  return p;
}
if ($('fPreview')) $('fPreview').addEventListener('click', async () => {
  const d = await memFetch('formula', { preview: true, patch: readFormulaPatch() });
  if (!d.ok) { $('fOut').textContent = '预览失败：' + (d.error || ''); return; }
  $('fOut').textContent = '影响预览：活跃层中将被判遗忘 ' + d.before.activeForgotten + ' → ' + d.after.activeForgotten
    + ' 条；遗忘层中将被救回 ' + d.before.forgettingSaved + ' → ' + d.after.forgettingSaved + ' 条。';
});
if ($('fApply')) $('fApply').addEventListener('click', async () => {
  if (!confirm('应用新公式？会影响所有记忆的遗忘判定，操作将记入审计。')) return;
  const d = await memFetch('formula', { patch: readFormulaPatch(), reason: '宿主在面板调整公式' });
  $('fOut').textContent = d.ok ? '已应用：' + JSON.stringify(d.formula) : '应用失败：' + (d.error || '');
});
if ($('fReset')) $('fReset').addEventListener('click', async () => {
  const d = await memFetch('formula', { patch: { decayCap: -2, forgetK: -0.5, recentStep: 0.15, recentCap: 0.6, biasCap: 0.2 }, reason: '宿主恢复默认公式' });
  if (d.ok) { paintFormula(d.formula); $('fOut').textContent = '已恢复默认。'; }
});

// === 程序与数据（安装级） ===
async function loadEnv() {
  const e = await petApi.envInfo();
  if (!e || e.error) return;
  $('envInstall').value = e.installRoot || '';
  $('envData').value = e.dataDir || '';
  $('envAutostart').checked = Boolean(e.autostart);
  $('envRecordQ').checked = Boolean(e.recordQuestions);
  if (!e.isPackaged) $('envOut').textContent = '当前为开发模式：开机自启会在打包后生效。';
  return e;
}
$('envOpenInstall').addEventListener('click', () => petApi.openInstallDir());
$('envOpenData').addEventListener('click', () => petApi.openDataDir());
$('envChooseData').addEventListener('click', async () => {
  $('envOut').textContent = '选择中…';
  const r = await petApi.chooseDataDir();
  if (r.canceled) { $('envOut').textContent = '已取消'; return; }
  if (!r.ok) { $('envOut').textContent = '切换失败：' + (r.error || ''); return; }
  $('envOut').textContent = '已切换到 ' + r.dataDir + (r.inherited ? '（继承旧数据 ' + r.inherited + ' 项）' : '（新地址为空）') + ' · 活跃记忆 ' + r.active + ' 条';
  loadEnv();
});
$('envResetData').addEventListener('click', async () => {
  const r = await petApi.resetDataDir();
  $('envOut').textContent = r.ok ? '已恢复默认：' + r.dataDir : ('失败：' + (r.error || ''));
  loadEnv();
});
$('envMove').addEventListener('click', async () => {
  if (!confirm('将把整个程序（约 400MB）复制到新位置。\n复制完成后请关闭当前桌宠，从新位置的 桌宠.exe 启动；确认无误后再删除旧目录。\n继续？')) return;
  $('envOut').textContent = '复制中，请稍候…';
  const r = await petApi.chooseInstallDir();
  if (!r.ok) { $('envOut').textContent = r.canceled ? '已取消' : ('失败：' + (r.error || '')); return; }
  $('envOut').textContent = '已复制到 ' + r.target + '。请关闭当前桌宠，双击 ' + r.exe + ' 启动。';
});
$('envAutostart').addEventListener('change', async () => {
  const r = await petApi.setAutostart($('envAutostart').checked);
  $('envOut').textContent = r.ok
    ? ('开机自启：' + (r.autostart ? '已开启' : '已关闭') + (r.packaged ? '' : '（开发模式不生效）'))
    : '设置失败';
});

$('envRecordQ').addEventListener('change', async () => {
  const r = await petApi.setRecordQuestions($('envRecordQ').checked);
  $('envOut').textContent = r.ok
    ? ('问句入账：' + (r.recordQuestions ? '已开启' : '已关闭'))
    : '设置失败';
});

// === 内心状态（思维层 v0.4） ===
const mindBase = () => 'http://127.0.0.1:' + ((cfg && cfg.http && cfg.http.port) || 7340) + '/mind';
const SPEAK_TEXT = { 0: '不说', 1: '自言自语', 2: '对主人说' };
const REASON_TEXT = { reply: '应答宿主', seek: '主动找你', self: '自说自话', gate: '未过闸', below: '未到阈值', dice: '掷骰未中', quiet: '静默时段', freq: '频次已满', repeat: '同类冷却' };

async function mindFetch(action, extra) {
  try {
    const r = await fetch(mindBase(), action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {});
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

function barSet(id, v, hot) {
  const box = $(id);
  if (!box) return;
  box.classList.toggle('hot', Boolean(hot));
  const fill = box.querySelector('i');
  if (fill) fill.style.width = Math.max(0, Math.min(100, (Number(v) || 0) * 100)) + '%';
}

function renderMind(d) {
  const out = $('mindOut');
  if (!d || !d.ok) {
    if (out) out.textContent = (d && d.error) || '思维层未就绪';
    return;
  }
  const p = d.params || {};
  $('mindAt').textContent = new Date(d.now).toLocaleTimeString('zh-CN') + (d.inDeadzone ? ' · 死区中' : '');
  $('mindBoredom').textContent = Number(d.boredom).toFixed(2);
  $('mindT1').textContent = Number(p.t1).toFixed(2);
  $('mindT2').textContent = Number(p.t2).toFixed(2);
  barSet('mindBoredomBar', d.boredom, d.boredom > p.t2);
  $('mindEnergy').textContent = Number(d.energy).toFixed(2);
  $('mindFloor').textContent = Number(p.floor).toFixed(2);
  $('mindPhase').textContent = d.energyPhase === 'sleep' ? '睡眠期' : '清醒期';
  barSet('mindEnergyBar', d.energy, d.energy < 0.3);
  $('mindMental').textContent = d.mental ? d.mental.label : '—';
  $('mindValence').textContent = d.mental ? Number(d.mental.valence).toFixed(2) : '—';
  const mNote = $('mindMentalNote');
  if (mNote) {
    mNote.textContent = d.mental
      ? ('唤醒 ' + Number(d.mental.arousal || 0).toFixed(2) + ' · 强度 ' + Number(d.mental.intensity || 0).toFixed(2)
        + (d.mental.kind ? ' · 归属 ' + ({ self: '她说', directed: '冲她', empathy: '感染', topic: '话题' }[d.mental.kind] || d.mental.kind) : '')
        + (d.mental.note ? ' · ' + d.mental.note : ''))
      : '';
  }
  $('mindSalience').textContent = d.salience ? Number(d.salience.value).toFixed(2) : '—';
  $('mindGate').textContent = d.gateOpen ? '开' : '关';
  $('mindIdle').textContent = Number(d.idleH).toFixed(1);
  $('mindRate').textContent = Number(d.speakRatePerHour).toFixed(2);
  $('mindC1').textContent = p.counts ? p.counts.talk : 0;
  $('mindC2').textContent = p.counts ? p.counts.calm : 0;
  $('mindC3').textContent = p.counts ? p.counts.lively : 0;
  $('mindSeg').textContent = d.schedule && d.schedule.segment ? d.schedule.segment.name : '—';

  const lr = d.lastResult;
  if (lr && lr.verdict) {
    const v = lr.verdict;
    $('mindVerdict').innerHTML = '说：<b>' + (SPEAK_TEXT[v.speak] || v.speak) + '</b>' +
      '　原因：<b>' + (REASON_TEXT[v.reason] || v.reason || '—') + '</b>' +
      '　技能：<b>' + esc(v.skill || '—') + '</b>' +
      (v.line ? '　「' + esc(v.line) + '」' : '') +
      '<br><small>' + new Date(lr.at).toLocaleTimeString('zh-CN') +
      '　模型调用 ' + (lr.calls || 0) + ' 次　显著性 ' + (lr.salience ? lr.salience.value : '—') +
      (lr.manual ? '　（手动触发）' : '') + '</small>';
  } else {
    $('mindVerdict').textContent = '还没有决策记录（启动后 15 秒会跑第一轮）。';
  }

  const pending = d.pendingReplace || {};
  const ids = Object.keys(pending);
  if (!ids.length) {
    $('mindPending').textContent = '（无待替换特质）';
  } else {
    const labelOfId = (id) => {
      const t = d.persona && d.persona.traits ? d.persona.traits.find((x) => x.id === id) : null;
      return t ? t.label : id;
    };
    $('mindPending').innerHTML = ids.map((id) => {
      const r = pending[id];
      const tag = r.status === 'manual' ? '<span class="mem-badge dream">待人工</span>' : '<span class="mem-badge">待替换</span>';
      return tag + ' ' + esc(labelOfId(id)) + ' <small>（' + esc(r.reason || '') + '）</small>';
    }).join('<br>');
  }
  const led = (d.ledger || []).slice(-3).map((l) => '· ' + esc(l.detail || l.type)).join('<br>');
  $('mindLedger').innerHTML = led || '';

  $('mindEnabled').checked = Boolean(d.cfg && d.cfg.enabled);
  $('mindUseModel').checked = Boolean(d.cfg && d.cfg.useModel);
  $('mindTheta').value = d.cfg ? d.cfg.thetaVal : 0.4;
  $('mindQuiet').value = d.cfg ? d.cfg.quietFactor : 0.6;
}

let calData = null;
async function loadCalibration() {
  try {
    const r = await fetch('/calibration');
    calData = await r.json();
    const s = calData.stats || {};
    const q = s.quantiles || {};
    $('calStats').textContent = '当前 θ_val = ' + Number(calData.current).toFixed(2)
      + '　| 总采样 ' + (s.total || 0) + ' 条，有效情绪 ' + (s.effective || 0) + ' 条'
      + '\n分位数 |v|：P10 ' + q.p10 + ' · P25 ' + q.p25 + ' · P50 ' + q.p50
      + ' · P75 ' + q.p75 + ' · P90 ' + q.p90 + '　| 均值 ' + s.meanAbs;
    $('calStats').style.whiteSpace = 'pre-wrap';
    const rec = s.recommended;
    $('calRecommend').textContent = rec != null
      ? '建议 θ_val = ' + rec + '（' + s.reason + '）'
      : '样本不足：' + (s.reason || '继续积累');
    $('calApply').disabled = rec == null;
  } catch (e) { $('calStats').textContent = '读取失败：' + e.message; }
}

async function loadMind() {
  const d = await mindFetch(null);
  renderMind(d);
  await loadCalibration();
  await loadBias();
  let sec = null;
  try { sec = await petApi.whisperInterval(); } catch (e) {}
  const kv = $('mindKvExtra');
  if (kv) kv.textContent = sec ? '碎碎念周期（性格加权）：约 ' + sec + ' 秒' : '';
  return d;
}

// === 白 / 灰名单（走 /memory 的 bias 通道，不碰 gate.js 技能名单）===
let biasData = { white: [], gray: [] };
function renderBias() {
  const rows = [];
  const now = Date.now();
  for (const [kind, label] of [['white', '白'], ['gray', '灰']]) {
    for (const b of (biasData[kind] || [])) {
      const left = b.ttl ? Math.round((b.at + b.ttl * 3600000 - now) / 3600000 * 10) / 10 : null;
      const ttlText = b.ttl ? (left > 0 ? '剩 ' + left + ' h' : '已到期（失效）') : '永久';
      rows.push('<div class="row" style="margin:3px 0"><span class="mem-badge' + (kind === 'white' ? ' host' : ' dream') + '">' + label + '</span>' +
        '<span style="flex:1">' + esc(b.tag) + '</span><small>' + ttlText + ' · ' + esc(b.by) + '</small>' +
        '<button class="plain" data-bias-del="' + esc(kind) + '" data-tag="' + esc(b.tag) + '">销账</button></div>');
    }
  }
  $('biasList').innerHTML = rows.join('') || '（无名单项）';
}
async function loadBias() {
  const d = await memFetch(null);
  if (d && d.ok && d.bias) { biasData = d.bias; renderBias(); }
}
async function saveBias(white, gray) {
  const d = await memFetch('bias', { white, gray });
  if (!d.ok) { $('biasOut').textContent = '保存失败：' + (d.error || ''); return false; }
  biasData = d.bias;
  renderBias();
  return true;
}
$('biasAdd').addEventListener('click', async () => {
  const tag = $('biasTag').value.trim();
  if (!tag) { $('biasOut').textContent = '先填关键词'; return; }
  const kind = $('biasKind').value;
  const ttl = Number($('biasTtl').value) || null;
  const next = { white: biasData.white.slice(), gray: biasData.gray.slice() };
  next[kind] = next[kind].filter((b) => b.tag !== tag).concat([{ tag, by: 'host', at: Date.now(), ttl }]);
  if (await saveBias(next.white, next.gray)) {
    $('biasTag').value = ''; $('biasTtl').value = '';
    $('biasOut').textContent = '已加入' + (kind === 'white' ? '白' : '灰') + '名单。';
  }
});
$('biasList').addEventListener('click', async (e) => {
  const btn = e.target.closest && e.target.closest('[data-bias-del]');
  if (!btn) return;
  const kind = btn.dataset.biasDel;
  const tag = btn.dataset.tag;
  if (!confirm('销账「' + tag + '」？会写审计，宿主可查。')) return;
  const next = { white: biasData.white.slice(), gray: biasData.gray.slice() };
  next[kind] = next[kind].filter((b) => b.tag !== tag);
  if (await saveBias(next.white, next.gray)) $('biasOut').textContent = '已销账「' + tag + '」。';
});

$('mindRefresh').addEventListener('click', loadMind);
if ($('calRefresh')) $('calRefresh').addEventListener('click', async () => {
  await loadCalibration();
  $('calOut').textContent = calData && calData.stats && calData.stats.reason || '';
});
if ($('calApply')) $('calApply').addEventListener('click', async () => {
  if (!confirm('按采样的 P75 分位数设置 θ_val？会通过 /mind config 生效，影响情绪过闸频率。')) return;
  const d = await mindFetch('calibrate', { apply: true });
  $('calOut').textContent = d.applied
    ? ('已应用 θ_val = ' + d.thetaVal)
    : ('未应用：' + (d.error || d.stats.reason || '未知原因'));
  await loadCalibration();
  if (d.applied) { $('mindTheta').value = d.thetaVal; }
});
$('mindThink').addEventListener('click', async () => {
  $('mindOut').textContent = '正在决策…';
  const r = await mindFetch('think', { force: true });
  $('mindOut').textContent = r.ok
    ? '本轮：' + (SPEAK_TEXT[r.verdict.speak] || '') + (r.verdict.line ? '「' + r.verdict.line + '」' : '') +
      '（模型调用 ' + r.calls + ' 次）'
    : (r.error || '失败');
  loadMind();
});
$('mindReset').addEventListener('click', async () => {
  await mindFetch('reset');
  $('mindOut').textContent = '互动计时已重置：重新开始算空闲。';
  loadMind();
});
$('mindRoll').addEventListener('click', async () => {
  const r = await mindFetch('roll');
  $('mindOut').textContent = r.ok
    ? '日结：替换 ' + (r.revised || []).length + ' 项，待人工 ' + (r.manual || []).length + ' 项'
    : (r.error || '失败');
  loadMind();
});
$('mindSaveCfg').addEventListener('click', async () => {
  const r = await mindFetch('config', {
    enabled: $('mindEnabled').checked,
    useModel: $('mindUseModel').checked,
    thetaVal: Number($('mindTheta').value) || 0.4,
    quietFactor: Number($('mindQuiet').value) || 0.6,
  });
  $('mindOut').textContent = r.ok ? '已保存，下一轮决策生效。' : (r.error || '保存失败');
  loadMind();
});
setInterval(() => {
  const sec = document.getElementById('mind');
  if (sec && sec.classList.contains('active')) loadMind();
}, 5000);

(async function init() {
  const data = await petApi.getConfig();
  cfg = data.config;
  const info = await petApi.getInfo(petId);
  pet = info.config || cfg.pets.find((p) => p.id === petId) || cfg.pets[0];
  fillSettings();
  loadEnv();
  renderTodos();
  const kind = params.get('kind') || 'chat';
  showTab(kind);
  if (kind === 'schedule') renderSchedule();
  if (kind === 'persona') loadPersona();
  if (kind === 'memory') loadMemory();
  if (kind === 'mind') loadMind();
  if (kind === 'model') {
    $('mBase').value = cfg.chat.baseURL || '';
    $('mModel').value = cfg.chat.model || '';
    renderPresets();
  }
})();

// === 模型预设切换 ===
function isCurrentPreset(p, cur) {
  return p.baseURL === cur.baseURL && p.model === cur.model && p.apiKey === cur.apiKey;
}
async function renderPresets() {
  const r = await petApi.presetList();
  const list = r.presets || [];
  const cur = r.current || {};
  const matched = list.find((p) => isCurrentPreset(p, cur));
  $('pCurrent').textContent = matched ? matched.name : ((cur.model || '未设置') + (cur.baseURL ? ' @ ' + cur.baseURL.replace(/^https?:\/\//, '') : ''));
  $('pList').innerHTML = list.length
    ? list.map((p) => {
        const active = matched && p.id === matched.id;
        return '<div class="opt-item"><span class="opt-badge">' + (active ? '当前' : '预设') + '</span>' +
          '<span class="nm">' + esc(p.name) + ' <span class="hint">' + esc(p.model || '') + (p.baseURL ? ' @ ' + esc(p.baseURL.replace(/^https?:\/\//, '')) : '') + '</span></span>' +
          '<button class="plain" data-use="' + esc(p.id) + '">切换</button>' +
          '<button class="plain" data-del="' + esc(p.id) + '">删除</button></div>';
      }).join('')
    : '<div class="hint">还没有预设。填好下方配置后点「保存当前为预设」。</div>';
}
$('pList').addEventListener('click', async (e) => {
  const use = e.target.closest && e.target.closest('[data-use]');
  const del = e.target.closest && e.target.closest('[data-del]');
  if (use) {
    const r = await petApi.presetUse(use.dataset.use);
    $('pCurrent').textContent = r.ok ? ('已切换到：' + r.name) : ('切换失败：' + (r.error || ''));
    // 同步下方表单，避免显示与生效配置不一致
    if (r.ok && r.chat) { $('mBase').value = r.chat.baseURL || ''; $('mModel').value = r.chat.model || ''; }
    cfg = (await petApi.getConfig()).config;
    await renderPresets();
  } else if (del) {
    await petApi.presetDelete(del.dataset.del);
    await renderPresets();
  }
});
$('pAdd').addEventListener('click', async () => {
  const name = $('pName').value.trim() || ('预设 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
  const r = await petApi.presetSave({
    name,
    baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(), model: $('mModel').value.trim(),
  });
  $('pName').value = '';
  $('pCurrent').textContent = '已保存：' + name + '（保存预设不会切换当前模型，点「切换」才生效）';
  await renderPresets();
});

// === 模型调用（原独立选项窗口，已并入面板）===
async function modelApiCall() {
  $('mOut').textContent = '调用中…';
  const r = await petApi.chatApi({
    baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(),
    model: $('mModel').value.trim(),
  });
  $('mOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
}
$('mCall').addEventListener('click', modelApiCall);
$('mSave').addEventListener('click', async () => {
  const r = await petApi.saveChat({
    baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(), model: $('mModel').value.trim(),
  });
  $('mOut').textContent = r.ok ? '已存为默认' : ('保存失败：' + (r.error || ''));
});
$('mScan').addEventListener('click', async () => {
  $('mScanOut').textContent = '扫描中…';
  const r = await petApi.scanModels();
  $('mScanOut').textContent = '';
  const models = r.models || [];
  $('mModels').innerHTML = models.length
    ? models.map((m) => '<div class="opt-item"><span class="opt-badge">本地</span><span class="nm">' + esc(m.file) + '</span>' +
        '<button class="plain" data-use="' + esc(m.file) + '">选用</button></div>').join('')
    : '<div class="hint">未发现 gguf 模型：' + esc(r.error || '') + '</div>';
});
$('mModels').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-use]');
  if (!b) return;
  $('mLocalModel').value = b.dataset.use;
  $('mLocalOut').textContent = '已选用：' + b.dataset.use + '（确认服务已用该模型启动，再点直接调用）';
});
$('mProbe').addEventListener('click', async () => {
  $('mScanOut').textContent = '探测中…';
  const r = await petApi.probeLocal($('mLocalUrl').value.trim());
  $('mScanOut').textContent = r.ok ? ('服务在线，模型：' + (r.models || []).join('、')) : ('服务不可用：' + (r.error || ''));
});
$('mLocalCall').addEventListener('click', async () => {
  $('mLocalOut').textContent = '调用中…';
  const r = await petApi.chatLocal({
    baseURL: $('mLocalUrl').value.trim(), model: $('mLocalModel').value.trim(),
  });
  $('mLocalOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
});

// === 测试页 ===
const TESTS = [
  { id: 'test-memory', name: '记忆库（44 项）' },
  { id: 'test-taxonomy', name: '第三层分类（18 项）' },
  { id: 'test-schedule', name: '班排表（31 项）' },
  { id: 'test-persona', name: '人格（31 项）' },
  { id: 'test-mind', name: '思维层（35 项）' },
  { id: 'verify-traits', name: '特质组合校验（576 组）' },
];
$('testList').innerHTML = TESTS.map((t) =>
  '<div class="opt-item"><span class="nm">' + t.name + '</span><button class="plain" data-test="' + t.id + '">运行</button></div>'
).join('');
async function runOneTest(id) {
  $('tOut').textContent = '运行中：' + id;
  $('tResult').textContent = '正在运行 ' + id + ' …';
  const r = await petApi.runTest(id);
  $('tOut').textContent = r.ok ? '完成' : '失败';
  $('tResult').textContent = (r.output || '') + (r.error ? '\n错误：' + r.error : '');
}
$('testList').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-test]');
  if (b) runOneTest(b.dataset.test);
});
$('tRunAll').addEventListener('click', async () => {
  $('tResult').textContent = '';
  for (const t of TESTS) {
    $('tOut').textContent = '运行中：' + t.id;
    const r = await petApi.runTest(t.id);
    $('tResult').textContent += '\n===== ' + t.name + ' =====\n' + (r.output || '') + (r.error ? '\n错误：' + r.error : '');
  }
  $('tOut').textContent = '全部完成';
});
