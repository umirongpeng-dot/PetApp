const params = new URLSearchParams(location.search);
const petId = params.get('pet') || 'pet-1';
const $ = (id) => document.getElementById(id);

let cfg = null;
let pet = null;
let pendingDelete = null;

// V1.0：本地 HTTP 写接口需要一次性 token；仅经 IPC 从主进程取，不落 localStorage。
let __httpTokenPromise = null;
async function petFetch(url, opt) {
  try {
    if (!__httpTokenPromise && petApi && typeof petApi.httpToken === 'function') {
      __httpTokenPromise = Promise.resolve(petApi.httpToken()).catch(() => '');
    }
    const token = __httpTokenPromise ? await __httpTokenPromise : '';
    const o = Object.assign({}, opt || {});
    o.headers = Object.assign({}, o.headers || {});
    if (token && !('x-pet-token' in o.headers)) o.headers['x-pet-token'] = token;
    return await window.fetch(url, o);
  } catch (e) {
    if (opt && opt.method === 'POST') throw e;
    return await window.fetch(url, opt);
  }
}

async function refreshAppVersion() {
  try {
    const port = (cfg && cfg.http && cfg.http.port) || 7340;
    const r = await petFetch('http://127.0.0.1:' + port + '/version', { cache: 'no-store' });
    const d = await r.json();
    if (!d || !d.ok || !d.version) return;
    document.title = d.label || ('桌宠面板 ' + d.version);
    const el = $('appVersion');
    if (el) el.textContent = d.detail || d.version;
  } catch (_) { /* 面板离线时保留上次显示 */ }
}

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
  // 模型字段已移至「模型」页，设置页不再读写 config.chat
  $('httpPort').value = cfg.http.port;
  $('httpEnabled').checked = cfg.http.enabled !== false;
}

$('save').addEventListener('click', async () => {
  const next = JSON.parse(JSON.stringify(cfg));
  const target = next.pets.find((p) => p.id === petId) || next.pets[0];
  target.size = Math.max(160, Math.min(600, Number($('petSize').value) || 320));
  target.fixed = $('petFixed').checked;
  // config.chat 只由「模型」页写入，避免两处保存互相覆盖
  next.http.port = Number($('httpPort').value) || cfg.http.port;
  next.http.enabled = $('httpEnabled').checked;
  cfg = await petApi.setConfig(next);
  window.__panelCfg = cfg; // 供 ui-theme 等注入脚本统一读取 cfg.http.port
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
const schBase = () => 'http://127.0.0.1:' + (cfg && cfg.http && cfg.http.port) + '/schedule';

async function schFetch(action, extra) {
  try {
    const opt = action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {};
    const r = await petFetch(schBase(), opt);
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
    '<div class="big">' + esc(now.segment.name) + ' · ' + (now.segment.kind === 'class' ? (now.phase === 'action' ? '上课中' : '课间休息') : '自由时段') + '</div>' +
    '<div class="sub">本阶段剩余 ' + now.remainMin + ' 分钟　|　宠物正在：' + (d.enabled ? esc(planName) : '（自动排程未开启）') +
    (plan && d.enabled ? '　<span class="sch-tag ' + (plan.kind === 'fixed' ? 'tag-fixed' : plan.kind === 'sleep' ? 'tag-sleepon' : 'tag-auto') + '">' + esc(kindLabel[plan.kind] || plan.kind) + '</span>' : '') + '</div>';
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
          return '<div class="sch-course rest"><span class="no">课间</span><span class="tm">' + esc(c.start) + '-' + esc(c.end) + '</span><span class="sk">桌宠自主 · 宿主无法干涉</span></div>';
        }
        const selected = c.hour === selHour;
        const isCur = isCurSeg && isCurCourse(c);
        const lesson = (d.lessons || {})[c.hour];
        let sk = '<span style="color:#99a">宠物自主</span>';
        if (lesson && lesson.kind === 'fixed') sk = '<span class="sch-tag tag-fixed">固定课</span> ' + esc(c.skillName || '');
        else if (lesson && lesson.kind === 'auto') sk = '<span class="sch-tag tag-auto">自由选课</span>';
        return '<div class="sch-course' + (selected ? ' sel' : '') + (isCur ? ' cur' : '') + '" data-hour="' + esc(c.hour) + '">' +
          '<span class="no">第' + esc(c.no) + '节</span><span class="tm">' + esc(c.start) + '-' + esc(c.end) + '</span>' +
          '<span class="sk">' + sk + '</span>' + (isCur ? '<span class="sch-nowflag">● 当前</span>' : '') + '</div>';
      }).join('');
      const fixedCount = s.courses.filter((c) => !c.rest && c.lesson && c.lesson.kind === 'fixed').length;
      const summary = folded && fixedCount ? ' · ' + fixedCount + '节固定课' : '';
      inner = '<div class="sch-seg-head" data-fold="' + esc(s.id) + '">' +
        '<span class="sch-caret">' + (folded ? '▶' : '▼') + '</span>' +
        '<span class="sch-name" style="font-weight:500">' + esc(s.name) + '</span>' + kindTag(s.kind) +
        '<span class="rng" style="margin-left:auto">' + esc(s.start) + ' - ' + esc(s.end) + '</span>' +
        (folded ? '<span class="sch-tag">' + s.courses.filter((c) => !c.rest).length + '节课' + summary + '</span>' : '') +
        (isCurSeg ? '<span class="sch-nowflag">● 当前段</span>' : '') + '</div>' +
        '<div class="sch-courses' + (folded ? ' collapsed' : '') + '">' + courseRows + '</div>';
    } else {
      const fsTag = s.forcedSleep ? '<span class="sch-tag tag-sleepon">已强制睡觉</span>' : '';
      inner = '<div class="sch-seg-head"><span class="sch-name" style="font-weight:500">' + esc(s.name) + '</span>' + kindTag(s.kind) +
        '<span class="rng" style="margin-left:auto">' + esc(s.start) + ' - ' + esc(s.end) + '</span>' +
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
  if (d.skills) $('schSkill').innerHTML = d.skills.map((s) => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join('');
  // 选中课节的排课状态
  const lesson = (d.lessons || {})[selHour];
  const skillSel = d.skills && d.skills.find((s) => s.id === (lesson && lesson.skillId));
  if (lesson && lesson.kind === 'fixed') {
    $('schSlotTag').className = 'sch-tag tag-fixed';
    $('schSlotTag').textContent = String(selHour).padStart(2, '0') + ':00 固定课：' + esc(skillSel ? skillSel.name : lesson.skillId);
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
const psBase = () => 'http://127.0.0.1:' + (cfg && cfg.http && cfg.http.port) + '/persona';
async function psFetch(action, extra) {
  try {
    const opt = action
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, extra || {})) }
      : {};
    const r = await petFetch(psBase(), opt);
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
  const labelOf = Object.create(null); (d.traits || []).forEach((t) => { labelOf[t.id] = t.label; });
  const zh = (id) => esc(labelOf[id] || id);
  $('psTraits').innerHTML = '<div style="color:#566;margin-bottom:4px">特质槽 ' + p.traits.length + '/9</div>' +
    p.traits.map((t) => '<span class="trait-chip ' + esc(cls[t.source] || '') + '">' + zh(t.id) + ' · ' + esc(src[t.source] || t.source) + '</span>').join('') +
    '<div class="hint">风格：' + esc(p.style || '—') + '<br>基调：' + esc(p.tone || '—') + '</div>';
  $('psMeta').textContent = '三重标签：' + p.origin.zodiac + '/' + p.origin.blood + '/' + p.origin.sign +
    '　二级库 ' + (p.origin.poolSize || (p.origin.pool || []).length) + ' 项' +
    '　创建于 ' + new Date(p.createdAt).toLocaleString();
  const inUse = new Set(p.traits.map((t) => t.id));
  $('psPool').innerHTML = (p.origin.pool || []).map((id) =>
    '<span class="trait-chip' + (inUse.has(id) ? ' trait-auto' : '') + '">' + (inUse.has(id) ? '● ' : '') + zh(id) + '</span>'
  ).join('') || '（空）';
  $('psLedger').innerHTML = p.ledger.map((l) => '<div>' + new Date(l.ts).toLocaleString() + ' · ' + esc(l.detail) + '</div>').join('');
  $('psReviseTrait').innerHTML = p.traits.map((t) => '<option value="' + esc(t.id) + '">' + zh(t.id) + '</option>').join('');
}
async function loadPersona() { renderPersona(await psFetch(null)); }
$('psRefresh').addEventListener('click', loadPersona);
$('psSearch').addEventListener('click', async () => {
  const kw = $('psKeyword').value.trim();
  const sel = { zodiac: $('psZodiac').value, blood: $('psBlood').value, sign: $('psSign').value };
  const r = await psFetch('search', Object.assign({ keyword: kw }, sel));
  const opts = (r.results || []).map((v) => '<option>' + esc(v) + '</option>').join('');
  $('psHostTrait').innerHTML = '<option value="">（不选，只按种子抽 3 个）</option><option value="random">池内随机挑一个</option>' +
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
const memBase = () => 'http://127.0.0.1:' + (cfg && cfg.http && cfg.http.port) + '/memory';
// 全局 HTML 转义：所有渲染入口共用（含 ui-theme.js / bili-addon.js 注入脚本）
const esc = window.__esc = (s) => String(s == null ? '' : s)
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
    const r = await petFetch(url, opt);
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
    badges.push('<span class="mem-badge' + (r.source === 'host' ? ' host' : r.source === 'dream' ? ' dream' : '') + '">' + esc(MEM_SRC[r.source] || r.source) + '</span>');
    badges.push('<span class="mem-badge">' + esc(MEM_KIND[r.kind] || r.kind) + '</span>');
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
    $('memList').insertAdjacentHTML('afterbegin', '<div class="hint" style="padding:8px">总库为原始账本·仅追加（append-only），同一条记忆会与活跃/遗忘层重复显示；对话带「双方对话」标记。</div>');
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
const mindBase = () => 'http://127.0.0.1:' + (cfg && cfg.http && cfg.http.port) + '/mind';
const SPEAK_TEXT = { 0: '不说', 1: '自言自语', 2: '对主人说' };
const REASON_TEXT = { reply: '应答宿主', seek: '主动找你', self: '自说自话', gate: '未过闸', below: '未到阈值', dice: '掷骰未中', quiet: '静默时段', freq: '频次已满', repeat: '同类冷却' };

async function mindFetch(action, extra) {
  try {
    const r = await petFetch(mindBase(), action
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

/* v0.8.2 */
// 折叠只读展示：只显示「我们之间」的聚合量，不展示任何内心/关窗后内容。
function renderRelations82(rel, mM) {
  const box = $('mindRel');
  if (!box) return;
  const M = mM || (rel && rel.M) || null;
  if (!M) { box.textContent = '（暂无数据：从启用日起算，旧数据不回填）'; return; }
  const mins = M.sinceLastTalkMs == null ? '—' : Math.round(M.sinceLastTalkMs / 60000) + ' 分钟';
  box.innerHTML = '惦记中的事：<b>' + esc(String(M.about || '无')) + '</b>'
    + '　｜　未闭合 <b>' + Number(M.pendingCount || 0) + '</b> 笔'
    + '　｜　亲密度 <b>' + Number(M.warmth || 0).toFixed(2) + '</b>'
    + '<br>距上次好好说话：<b>' + mins + '</b>　｜　未回应 <b>' + Number(M.unresponded || 0) + '</b> 次';
}
let relBound82 = false;
function bindRelations82() {
  if (relBound82) return;
  const rf = $('mindRelRefresh'), rc = $('mindRelClear');
  if (!rf || !rc || !window.petApi) return;
  relBound82 = true;
  rf.addEventListener('click', async () => {
    try { renderRelations82(await window.petApi.relationsView(), null); } catch (e) { /* 只读失败不抛 */ }
  });
  rc.addEventListener('click', async () => {
    if (!window.confirm || window.confirm('清空关系账本？这会追加一条墓碑，历史不物理删除。')) {
      try { await window.petApi.relationsClear(); renderRelations82(null, null); } catch (e) { /* 忽略 */ }
    }
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindRelations82);
else bindRelations82();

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
  /* v0.8.2 */
  renderRelations82(d.relations, (d.mental && d.mental.M) || null);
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
    $('mindVerdict').innerHTML = '说：<b>' + esc(SPEAK_TEXT[v.speak] || v.speak) + '</b>' +
      '　原因：<b>' + esc(REASON_TEXT[v.reason] || v.reason || '—') + '</b>' +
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
  $('mindVecRecall').checked = Boolean(d.cfg && d.cfg.vecRecall);
  $('mindTheta').value = d.cfg ? d.cfg.thetaVal : 0.4;
  $('mindQuiet').value = d.cfg ? d.cfg.quietFactor : 0.6;
}

let calData = null;
async function loadCalibration() {
  try {
    const r = await petFetch('http://127.0.0.1:' + (cfg && cfg.http && cfg.http.port) + '/calibration');
    calData = await r.json();
    const s = calData.stats || {};
    const q = s.quantiles || {};
    $('calStats').textContent = '当前 情绪阈值（θ_val）= ' + Number(calData.current).toFixed(2)
      + '　| 总采样 ' + (s.total || 0) + ' 条，有效情绪 ' + (s.effective || 0) + ' 条'
      + '\n分位数 |v|：P10 ' + q.p10 + ' · P25 ' + q.p25 + ' · P50 ' + q.p50
      + ' · P75 ' + q.p75 + ' · P90 ' + q.p90 + '　| 均值 ' + s.meanAbs;
    $('calStats').style.whiteSpace = 'pre-wrap';
    const rec = s.recommended;
    $('calRecommend').textContent = rec != null
      ? '建议 情绪阈值（θ_val）= ' + rec + '（' + s.reason + '）'
      : '样本不足：' + (s.reason || '继续积累');
    $('calApply').disabled = rec == null;
  } catch (e) { $('calStats').textContent = '读取失败：' + e.message; }
}

async function loadMind(preset) {
  const d = preset || await mindFetch(null); // 允许统一 tick 传入已抓取的数据，避免重复请求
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
      const ttlText = b.ttl ? (left > 0 ? '剩 ' + left + ' 小时（h）' : '已到期（失效）') : '永久';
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
  if (!confirm('按采样的 P75 分位数设置情绪阈值（θ_val）？会通过 /mind config 生效，影响情绪过闸频率。')) return;
  const d = await mindFetch('calibrate', { apply: true });
  $('calOut').textContent = d.applied
    ? ('已应用 情绪阈值（θ_val）= ' + d.thetaVal)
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
    vecRecall: $('mindVecRecall').checked,
    thetaVal: Number($('mindTheta').value) || 0.4,
    quietFactor: Number($('mindQuiet').value) || 0.6,
  });
  $('mindOut').textContent = r.ok ? '已保存，下一轮决策生效。' : (r.error || '保存失败');
  loadMind();
});
// V1.0：全页仅保留一个 5s tick，统一驱动「内心」与「总览」两个渲染入口
setInterval(async () => {
  const mindSec = document.getElementById('mind');
  const homeSec = document.getElementById('home');
  const wantMind = !!(mindSec && mindSec.classList.contains('active'));
  const wantHome = !!(homeSec && homeSec.classList.contains('active'));
  if (!wantMind && !wantHome) return; // 两页都不活跃时不发请求
  const d = await mindFetch(null);
  if (wantMind) await loadMind(d);
  if (wantHome && typeof window.__uiThemeTick === 'function') {
    try { window.__uiThemeTick(d); } catch (_) {}
  }
}, 5000);

(async function init() {
  const data = await petApi.getConfig();
  cfg = data.config;
  window.__panelCfg = cfg; // 供 ui-theme 等注入脚本统一读取 cfg.http.port
  await refreshAppVersion();
  setInterval(refreshAppVersion, 60000);
  window.UI_TESTS_AVAILABLE = data.availableTests || null;
  if (typeof renderTestList === 'function') renderTestList();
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
    loadCloudCfg();
  }
})();

// === 云端 API 配置（V1.0）：mode / cloudBase / cloudModel / cloudKey / budgetOffline ===
async function loadCloudCfg() {
  let c = null;
  try {
    if (petApi && typeof petApi.getConfig === 'function') { const d = await petApi.getConfig(); c = d && d.config; }
  } catch (_) {}
  const llm = (c && c.llm) || {};
  if ($('llmMode')) $('llmMode').value = llm.mode || 'auto';
  if ($('llmLocalBase')) $('llmLocalBase').value = llm.localBase || '';
  if ($('llmLocalModel')) $('llmLocalModel').value = llm.localModel || '';
  if ($('cloudBase')) $('cloudBase').value = llm.cloudBase || '';
  if ($('cloudModel')) $('cloudModel').value = llm.cloudModel || '';
  if ($('budgetOffline')) $('budgetOffline').value = llm.budgetOffline != null ? llm.budgetOffline : 8;
  // 脱敏值 '***' 代表主进程已有密钥：本地输入框（可能为空）不覆盖
  if ($('cloudKey') && llm.cloudKey && llm.cloudKey !== '***' && !$('cloudKey').value) $('cloudKey').value = llm.cloudKey;
  try {
    if (petApi && typeof petApi.llmPublic === 'function') {
      const pub = await petApi.llmPublic();
      const b = pub && (pub.budget || pub);
      if (b && $('llmBudget')) $('llmBudget').textContent = '云端预算 used/limit：' +
        (b.used != null ? b.used : '—') + ' / ' + (b.limit != null ? b.limit : '—') +
        '（mode ' + (b.mode || llm.mode || 'auto') + '）';
    }
  } catch (_) { if ($('llmBudget')) $('llmBudget').textContent = '预算信息不可用（兼容旧版主进程）'; }
}
if ($('llmSave')) $('llmSave').addEventListener('click', async () => {
  const llm = {
    mode: $('llmMode') ? $('llmMode').value : 'auto',
    localBase: $('llmLocalBase') ? $('llmLocalBase').value.trim() : '',
    localModel: $('llmLocalModel') ? $('llmLocalModel').value.trim() : '',
    cloudBase: $('cloudBase') ? $('cloudBase').value.trim() : '',
    cloudModel: $('cloudModel') ? $('cloudModel').value.trim() : '',
    budgetOffline: Number($('budgetOffline') && $('budgetOffline').value) || 8,
  };
  const key = $('cloudKey') ? $('cloudKey').value.trim() : '';
  if (key && key !== '***') llm.cloudKey = key; // 空值/脱敏值不回写，避免擦掉已存密钥
  try {
    let r = { ok: false };
    if (petApi && typeof petApi.setConfig === 'function') {
      const next = JSON.parse(JSON.stringify(cfg));
      next.llm = Object.assign({}, next.llm, llm);
      cfg = await petApi.setConfig(next);
      window.__panelCfg = cfg;
      r = { ok: true };
    }
    if ($('cloudKey')) $('cloudKey').value = ''; // 密钥保存后不回显
    $('llmOut').textContent = r && r.ok === false ? ('保存失败：' + (r.error || '')) : '已保存（密钥不回显）。';
    await loadCloudCfg();
  } catch (e) { $('llmOut').textContent = '保存失败：' + ((e && e.message) || e); }
});

// === 模型预设切换 ===
function isCurrentPreset(p, cur) {
  return p.baseURL === cur.baseURL && p.model === cur.model && p.apiKey === cur.apiKey;
}
/* v0.8.4 */
async function loadBrainGrowth() {
  /* v0.8.5 ledger：8.4 读的是 s.source / s.modelContribution / s.assets 顶层，
   * 但 opt:brain:status 返回的是 {ok,brainId,growth,ledger,note} —— 卡片一直
   * 显示 source=template / contribution=0.000 / brainId=unknown。改读嵌套。 */
  try {
    const s = await petApi.brainStatus();
    const L = (s && s.ledger) || s || {};       // 兼容两种形状
    const out = document.getElementById("bgOut");
    const meta = document.getElementById("bgMeta");
    if (!out || !meta) return;
    const d = (L.assets || []).find((a) => a.file === "derived.data.json") || {};
    const main = Number(L.rewritableContribution || 0).toFixed(3);
    const full = Number(L.modelContribution || 0).toFixed(3);
    out.textContent = "已重标 " + (L.rewritableContributed || 0) + "/" + (L.rewritableTotal || 0) +
      " · 主读数 " + main + " ｜ 资产全景 " + (L.contributed || 0) + "/" + (L.total || 0) +
      " = " + full + " · brainId=" + ((s && s.brainId) || "unknown");
    const mm = (d.modelMeta && typeof d.modelMeta === "object") ? d.modelMeta : {};
    const line = document.getElementById("bgModel");
    if (line) line.textContent = "source=" + (d.source || "template") +
      " · model=" + (mm.model || "—") + " · deviation=" + (d.deviation || 0);
    meta.textContent = JSON.stringify(L.assets || {}, null, 2);
  } catch (e) { const o = document.getElementById("bgOut"); if (o) o.textContent = "读取失败：" + e.message; }
}
document.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('bgRefresh'); if (b) b.addEventListener('click', loadBrainGrowth);
  loadBrainGrowth();   // 自动读一次；不碰 init()、不碰 refreshAppVersion
});
/* v0.8.6 regrow：只绑一次、只由宿主点击触发；不自动跑、不与 refreshAppVersion 抢位置 */
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('bgRegrow');
  const out = document.getElementById('bgRegrowOut');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (out) out.textContent = '已发起，等待本机端点…（请勿重复点击）';
    btn.disabled = true;
    try {
      const r = await petApi.brainRegrow();
      if (out) out.textContent = r && r.ok ? '重跑完成，请点「刷新状态」查看新台账'
        : '未完成：' + ((r && r.reason) || '端点不可达或降级');
      await loadBrainGrowth();
    } catch (e) { if (out) out.textContent = '失败：' + e.message; }
    btn.disabled = false;
  });
});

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

// === 调用返回参数（只读展示，不参与任何业务判断）===
const META_HINT = '<div class="hint" style="margin:0;grid-column:1/-1">点「调用」后，这里逐项显示模型返回的参数：HTTP 状态、耗时、请求/返回模型名、token 用量、finish_reason、请求 ID，以及可展开的原始 JSON。</div>';
const fmtInt = (n) => (n === null || n === undefined || n === '' || Number.isNaN(Number(n))) ? '—' : String(Number(n));
const fmtMs = (ms) => (!ms || ms < 0) ? '—' : (ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms');
function resetModelMeta() {
  if (!$('mMetaGrid')) return;
  $('mMetaGrid').innerHTML = META_HINT;
  const tag = $('mMetaTag');
  tag.className = 'opt-badge'; tag.textContent = '未调用';
  $('mMetaTime').textContent = '';
  $('mMetaRaw').textContent = '';
  $('mMetaRawWrap').hidden = true;
  $('mMetaRawWrap').open = false;
}
function renderModelMeta(r) {
  const grid = $('mMetaGrid');
  if (!grid) return;
  const m = (r && r.meta) || {};
  const ok = !!(r && r.ok);
  const tag = $('mMetaTag');
  tag.className = 'opt-badge ' + (ok ? 'ok' : 'bad');
  tag.textContent = ok ? '成功' : '失败';
  $('mMetaTime').textContent = new Date().toLocaleTimeString('zh-CN');
  const u = (m.usage && typeof m.usage === 'object') ? m.usage : null;
  const rows = [];
  const kv = (k, v, cls, full) => rows.push('<div class="mm-kv' + (full ? ' full' : '') + '">' +
    '<span class="k">' + esc(k) + '</span><span class="v' + (cls ? ' ' + cls : '') + '">' + esc(v == null || v === '' ? '—' : v) + '</span></div>');
  kv('HTTP 状态', m.httpStatus || (ok ? 200 : '—'), ok ? 'num' : 'bad');
  kv('耗时', fmtMs(m.latencyMs), 'num');
  if (m.notSent) kv('是否发出', '未发出（本地校验拦截）', 'bad', true);
  kv('请求模型', m.model);
  kv('返回模型', m.returnedModel);
  if (u) {
    kv('输入 tokens', fmtInt(u.prompt_tokens), 'num');
    kv('输出 tokens', fmtInt(u.completion_tokens), 'num');
    kv('合计 tokens', fmtInt(u.total_tokens), 'num');
    const rt = u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens;
    if (rt !== null && rt !== undefined) kv('其中推理 tokens', fmtInt(rt), 'num');
    const hit = u.prompt_cache_hit_tokens, miss = u.prompt_cache_miss_tokens;
    if (hit !== undefined || miss !== undefined) kv('缓存命中 / 未命中', fmtInt(hit) + ' / ' + fmtInt(miss), 'num');
  } else {
    kv('token 用量', ok ? '接口未返回 usage' : '—');
  }
  kv('finish_reason', m.finishReason);
  kv('回复字数', ok ? String(m.replyChars || 0) : '—', 'num');
  kv('created', m.createdAt ? new Date(m.createdAt * 1000).toLocaleString('zh-CN') : '—');
  kv('请求 ID', m.requestId, '', true);
  kv('响应 id', m.id, '', true);
  kv('端点', m.url, '', true);
  if (!ok) kv('错误', (r && r.error) || m.error, 'bad', true);
  grid.innerHTML = rows.join('');
  // 白名单拦截（https 主机未显式允许）：给一个「允许并重试」，避免用户以为是自己填错了
  if (r && r.needAllowHost) {
    const box = document.createElement('div');
    box.className = 'mm-allow';
    box.innerHTML = '<span>该 https 主机不在本地白名单里，请求没发出去。允许后写入配置并留审计，再自动重试。</span>' +
      '<button class="plain" data-allowhost="' + esc(r.needAllowHost) + '">允许 ' + esc(r.needAllowHost) + ' 并重试</button>';
    grid.appendChild(box);
  }
  // 调用成功后的全局切换结果：说清楚「换了什么」「哪些功能跟着换」「哪儿没跟着换」
  if (r && r.applied) {
    const ap = r.applied;
    const box = document.createElement('div');
    box.className = 'mm-applied' + (ap.ok ? '' : ' bad');
    box.innerHTML = ap.ok
      ? '<b>已设为全局模型：' + esc(ap.model || '（服务默认）') + '</b> <span class="dim">@ ' + esc(ap.baseURL || '') + '</span><br>' +
        '影响：' + esc((ap.changed || []).join('；')) +
        ((ap.notes || []).length ? '<br><span class="dim">注意：' + esc((ap.notes || []).join('；')) + '</span>' : '')
      : '<b>未能设为全局模型：' + esc(ap.error || '未知原因') + '</b>';
    grid.appendChild(box);
  }
  const raw = $('mMetaRaw'), wrap = $('mMetaRawWrap');
  if (m.raw) { raw.textContent = m.raw; wrap.hidden = false; }
  else { raw.textContent = ''; wrap.hidden = true; wrap.open = false; }
}
if ($('mMetaClear')) $('mMetaClear').addEventListener('click', resetModelMeta);
// 白名单拦截后的「允许该主机并重试」：命中 #mMetaGrid 上的 data-allowhost 按钮
if ($('mMetaGrid')) $('mMetaGrid').addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-allowhost]');
  if (!b) return;
  const host = b.dataset.allowhost;
  b.disabled = true;
  b.textContent = '正在允许…';
  let a;
  try { a = await petApi.allowChatHost(host); } catch (err) { a = { ok: false, error: String((err && err.message) || err) }; }
  if (!a || !a.ok) {
    b.disabled = false;
    b.textContent = '允许 ' + host + ' 并重试';
    $('mOut').textContent = '允许失败：' + ((a && a.error) || '未知错误');
    return;
  }
  $('mOut').textContent = '已允许 ' + host + '，正在重试…';
  await modelApiCall();
});

// === 模型调用（原独立选项窗口，已并入面板）===
async function modelApiCall() {
  $('mOut').textContent = '调用中…';
  $('mMetaTag').className = 'opt-badge busy';
  $('mMetaTag').textContent = '调用中…';
  let r;
  try {
    r = await petApi.chatApi({
      baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(),
      model: $('mModel').value.trim(),
      apply: !!($('mApply') && $('mApply').checked),
    });
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e), meta: {} };
  }
  $('mOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
  renderModelMeta(r);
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
$('mModels').addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-use]');
  if (!b) return;
  const file = b.dataset.use;
  $('mLocalModel').value = file;
  $('mLocalOut').textContent = '正在切换到：' + file + '（关闭其它本地模型，加载中约需几十秒）…';
  const r = await petApi.startLocal({ model: file, baseURL: $('mLocalUrl').value.trim() });
  if (r && r.ok) {
    $('mLocalUrl').value = r.baseURL;
    $('mLocalOut').textContent = '已启动并连接：' + file + '（服务 ' + r.baseURL +
      (r.killed && r.killed.length ? '，已关闭 ' + r.killed.length + ' 个旧模型进程' : '') + '）';
  } else {
    $('mLocalOut').textContent = '启动失败：' + ((r && r.error) || '未知错误');
  }
});
$('mProbe').addEventListener('click', async () => {
  $('mScanOut').textContent = '探测中…（若服务未启动会自动拉起本机模型）';
  const r = await petApi.probeLocal($('mLocalUrl').value.trim());
  if (r && r.ok) {
    $('mLocalUrl').value = r.baseURL;
    if (!$('mLocalModel').value.trim() && (r.models || []).length) $('mLocalModel').value = r.models[0];
    $('mScanOut').textContent = '服务在线：' + r.baseURL + '，模型：' + (r.models || []).join('、');
  } else {
    $('mScanOut').textContent = '服务不可用：' + ((r && r.error) || '未找到本地模型服务');
  }
});
$('mLocalStop').addEventListener('click', async () => {
  $('mLocalOut').textContent = '正在停止本机模型进程…';
  const r = await petApi.stopLocal();
  $('mLocalOut').textContent = r && r.ok ? ('已停止 ' + (r.killed || []).length + ' 个本地模型进程，已禁用自动启动') : ('停止失败：' + ((r && r.error) || '未知错误'));
});
$('mLocalCall').addEventListener('click', async () => {
  $('mLocalOut').textContent = '调用中…（必要时会自动切换并启动所选模型）';
  let r;
  try {
    r = await petApi.chatLocal({
      baseURL: $('mLocalUrl').value.trim(), model: $('mLocalModel').value.trim(),
      apply: !!($('mLocalApply') && $('mLocalApply').checked),
    });
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e), meta: {} };
  }
  $('mLocalOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
  renderModelMeta(r);
});

// === 当前调用的模型（只读）===
const PROVIDER_LABEL = {
  local: '本地模型服务',
  cloud: '云端（网关兜底）',
  'local-file': '本地 GGUF（待启动）',
  'chat-api': '方式一 · API 配置',
  none: '无可用模型',
};
function fmtSize(n) {
  const v = Number(n) || 0;
  if (!v) return '';
  return v >= 1073741824 ? (v / 1073741824).toFixed(2) + ' GB' : (v / 1048576).toFixed(0) + ' MB';
}
async function loadCurModel() {
  const out = $('curModelOut');
  const main = $('curModelMain');
  const det = $('curModelDetail');
  if (!main) return;
  if (out) out.textContent = '读取中…';
  let r = null;
  try {
    if (!petApi || typeof petApi.modelCurrent !== 'function') {
      if (out) out.textContent = '';
      main.textContent = '当前主进程版本不支持该查询（缺少 opt:model:current），请重启桌宠后再看。';
      if (det) det.textContent = '';
      return;
    }
    r = await petApi.modelCurrent();
  } catch (e) {
    if (out) out.textContent = '';
    main.textContent = '读取失败：' + ((e && e.message) || e);
    if (det) det.textContent = '';
    return;
  }
  const a = (r && r.actual) || {};
  const loc = (r && r.local) || {};
  const gw = (r && r.gateway) || {};
  if (out) out.textContent = '更新于 ' + new Date((r && r.at) || Date.now()).toLocaleTimeString();
  const provider = a.provider || 'none';
  const head = (PROVIDER_LABEL[provider] || provider) +
    (provider === 'none' ? '' : ' · ' + (a.model || '（模型名未知）'));
  main.textContent = head +
    (a.baseURL ? '\n服务地址：' + a.baseURL : '') + (a.reason ? '\n说明：' + a.reason : '');
  const lines = [];
  if (loc.running) lines.push('本地进程：PID ' + (loc.pid || '—') + '　端口 ' + (loc.port || '—'));
  else lines.push('本地进程：未在运行' + (loc.error ? '（' + loc.error + '）' : ''));
  if (loc.processModel) lines.push('进程加载的模型文件：' + loc.processModel);
  if ((loc.serviceModels || []).length) lines.push('服务回报的模型名：' + loc.serviceModels.join('、'));
  if ((loc.processes || []).length > 1) {
    lines.push('其它本地模型进程：' + loc.processes.slice(1)
      .map((p) => (p.name || '?') + '(' + p.pid + ')' + (p.model ? ' ' + p.model.split(/[\\/]/).pop() : '')).join('；'));
  }
  lines.push('网关：mode ' + (gw.mode || '—') + '　本地 ' + (gw.localBase || '—') +
    '　云端 ' + (gw.cloudBase ? (gw.cloudBase + (gw.cloudConfigured ? '（已配齐）' : '（未配齐，不会兜底）')) : '未配置'));
  if (det) det.textContent = lines.join('\n');
}
if ($('curModelRefresh')) $('curModelRefresh').addEventListener('click', loadCurModel);
// 进「测试」页时自动读一次（showTab 是纯 class 切换，这里追加监听不改变它原有行为）
document.querySelectorAll('header button[data-tab]').forEach((b) => {
  b.addEventListener('click', () => { if (b.dataset.tab === 'test') loadCurModel(); });
});
document.addEventListener('DOMContentLoaded', () => {
  const kind = params.get('kind') || '';
  if (kind === 'test') loadCurModel();
});

// === EXPERT-TOGGLE BEGIN (panel.js) ===
async function expertRefresh() {
  try {
    const r = await window.petApi.expertModeGet();
    if ($('expertEnabled')) $('expertEnabled').checked = Boolean(r.enabled);
    if ($('expertOut')) $('expertOut').textContent = r.enabled ? '当前：已启用' : '当前：已关闭';
  } catch (e) { if ($('expertOut')) $('expertOut').textContent = '读取失败：' + e.message; }
}
if ($('expertEnabled')) {
  expertRefresh();
  $('expertEnabled').addEventListener('change', async () => {
    const r = await window.petApi.expertModeSet($('expertEnabled').checked);
    $('expertOut').textContent = r.ok ? (r.enabled ? '已启用' : '已关闭') : '设置失败';
  });
  $('expertDiag').addEventListener('click', async () => {
    const r = await window.petApi.expertDiag();
    $('expertDetail').textContent = r.ok
      ? ('专家层诊断：\n' + JSON.stringify(r.diag, null, 2)
        + '\n\n会话档案尾部 · 第 0 验，看有没有被规则答案灌爆：\n' + (r.convTail || '（空）'))
      : ('失败：' + r.error);
  });
  $('expertPets').addEventListener('click', async () => {
    const r = await window.petApi.expertPets();
    $('expertDetail').textContent = (r.ok ? 'PASS ' : 'FAIL ') + (r.note || '') + '\n'
      + (r.steps || []).map((s) => s.step + '：' + (s.text || 'ABSTAIN') + '  [' + (s.source || '-') + ']').join('\n');
  });
}
// === EXPERT-TOGGLE END (panel.js) ===
// === 测试页 ===
const TESTS = [
  { id: 'test-memory', name: '记忆库（44 项）' },
  { id: 'test-taxonomy', name: '第三层分类（18 项）' },
  { id: 'test-schedule', name: '班排表（31 项）' },
  { id: 'test-persona', name: '人格（31 项）' },
  { id: 'test-mind', name: '思维层（35 项）' },
  { id: 'verify-traits', name: '特质组合校验（576 组）' },
];
// v0.5.5：入口全部保留；只隐藏主进程确认不存在的测试文件。
function visibleTests() {
  return TESTS.filter((t) => !window.UI_TESTS_AVAILABLE || window.UI_TESTS_AVAILABLE.includes(t.id));
}
function renderTestList() {
  $('testList').innerHTML = visibleTests().map((t) =>
    '<div class="opt-item"><span class="nm">' + t.name + '</span><button class="plain" data-test="' + t.id + '">运行</button></div>'
  ).join('');
}
renderTestList();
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
  for (const t of visibleTests()) {
    $('tOut').textContent = '运行中：' + t.id;
    const r = await petApi.runTest(t.id);
    $('tResult').textContent += '\n===== ' + t.name + ' =====\n' + (r.output || '') + (r.error ? '\n错误：' + r.error : '');
  }
  $('tOut').textContent = '全部完成';
});
