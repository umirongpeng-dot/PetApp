const video = document.getElementById('pet');
const stage = document.getElementById('stage');
const bubbleEl = document.getElementById('bubble');
const gazeLayer = document.getElementById('gazeLayer');
const petId = new URLSearchParams(location.search).get('id') || 'pet-1';

let config = null;
let cfgPet = null;
let facing = 1;
let current = '';
let lastKind = '';
let sleeping = false;
let hit = false;
let down = null;
let bubbleTimer = null;
let whisperTimer = null;
let gaze = { x: 0.5, y: 0.5 };       // 归一化视线坐标
let blinkTimer = null;
let lastClickAt = 0;
let clickBusy = false;                // V5.0：点击动画并发闸门
let audioCtx = null;                  // beep 单例，不重复创建 AudioContext

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

/* V4.0：不再上屏假眼睛圆点（原实现把两个半透明圆摆到鼠标归一化位置，浮在桌宠脸上）。
   视线仍采集并上报给 brain 的 jointAttention；这里只维护容器状态，不产生可见像素。 */
function applyGaze() {
  if (!gazeLayer) return;
  gazeLayer.classList.toggle('tracking', true);
}

/* 情绪叠加：只调滤镜/眨眼/叠加层位移，不新建 AudioContext、不碰 webm src */
function applyEmotion(cmd) {
  const v = clamp01((Number(cmd.valence) + 1) / 2) * 2 - 1; // -1..1
  const a = clamp01(Number(cmd.arousal));
  const hue = Math.round(v * 16);
  const sat = 100 + Math.round(a * 20);
  const bright = 100 + Math.round(v * 6);
  video.style.filter = 'hue-rotate(' + hue + 'deg) saturate(' + sat + '%) brightness(' + bright + '%)';
  if (!gazeLayer) return;
  gazeLayer.classList.toggle('active', Math.abs(v) > 0.12 || a > 0.25);
  clearTimeout(blinkTimer);
  gazeLayer.classList.add('blink'); // 情绪到达时眨一次眼
  blinkTimer = setTimeout(() => gazeLayer.classList.remove('blink'), 130);
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// 走路/奔跑等移动类动作：播放时让窗口在屏幕上真正位移，而不是原地踏步
function moveConfigFor(name) {
  return ANIM.moves.find((m) => m.name === name) || null;
}

function startRoam(_m) {
  // 方向交给主进程按屏幕宽度决定：与 facing 同向，走到边缘自动掉头走回来
  const duration = (video.duration || 8) * 1000;
  petApi.roam(facing, duration);
}

function say(text, ms) {
  // 动态在场：按字数给阅读时间，长句自动延长；显式传值（睡/醒/工作）仍尊重调用方
  const len = Array.from(String(text || '')).length;
  const dynamic = Math.min(16000, 2600 + len * 170);
  const dur = Number.isFinite(ms) ? ms : dynamic;
  bubbleEl.textContent = text;
  bubbleEl.style.opacity = '1';
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => {
    bubbleEl.style.opacity = '0';
    petApi.reportState({ bubble: '' });
  }, dur);
  petApi.reportState({ bubble: text });
}

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx(); // 全会话单例，只建一次
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 680;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.07);
    osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (_) {} }; // 不关闭单例
  } catch (_) {
    /* 音效不可用则跳过 */
  }
}

function play(name, opts = {}) {
  if (!name) return;
  current = name;
  lastKind = opts.kind || 'action';
  video.loop = Boolean(opts.loop);
  video.style.transform = facing < 0 && !opts.noMirror ? 'scaleX(-1)' : '';
  const src = petApi.assetUrl(name);
  if (video.getAttribute('src') !== src) video.setAttribute('src', src);
  try {
    video.currentTime = 0;
  } catch (_) {
    /* 元数据未加载时忽略 */
  }
  video.play().catch(() => {});
  petApi.reportState({ anim: name });
}

// 动作选择：最近去重 + 同类冷却 + 新鲜度衰减
const RECENT_MAX = 5;       // 最近 N 个动作不重复
const CAT_COOLDOWN = 2;     // 同一类别至少间隔 N 次抽取
const recent = [];
const lastPickedAt = new Map(); // name -> 抽取序号
const lastCatAt = new Map();    // category -> 抽取序号
let pickTick = 0;

function buildPool() {
  const w = (config && config.animationWeights) || ANIM.weights;
  const fixed = cfgPet && cfgPet.fixed;
  const pool = [];
  const addGroup = (names, kind, groupWeight, cat, extra = {}) => {
    if (!names || !names.length || groupWeight <= 0) return;
    const each = groupWeight / names.length; // 组权重平分给组内动作，保持组整体概率
    names.forEach((n) => {
      const name = typeof n === 'string' ? n : n.name;
      pool.push({ name, kind, base: each, cat, move: typeof n === 'object' ? n : null, ...extra });
    });
  };
  addGroup(ANIM.idle, 'idle', w.idle ?? 10, 'idle');
  if (!fixed) {
    addGroup(ANIM.turn, 'turn', w.turn ?? 5, 'turn');
    addGroup(ANIM.moves, 'move', w.move ?? 5, 'move');
  }
  ANIM.categories.forEach((c) => addGroup(c.actions, 'action', c.weight, c.id, { noMirror: c.noMirror }));
  return pool;
}

function pickWeighted() {
  const pool = buildPool();
  if (!pool.length) return { name: '待机呼吸休闲', kind: 'idle' };

  // 计算每个候选的动态权重：新鲜度 + 同类冷却；最近 RECENT_MAX 个直接排除
  let chosen = null;
  let total = 0;
  const weighted = [];
  for (const item of pool) {
    if (recent.includes(item.name)) continue;
    const gap = pickTick - (lastPickedAt.get(item.name) ?? -999);
    const fresh = Math.min(1, 0.15 + gap * 0.15);          // 越久没播权重越高，刚播过降到 0.15
    const catGap = pickTick - (lastCatAt.get(item.cat) ?? -999);
    const cooled = catGap < CAT_COOLDOWN ? 0.12 : 1;        // 同类冷却期内大幅降权
    const weight = item.base * fresh * cooled;
    weighted.push({ item, weight });
    total += weight;
  }
  // 极端情况下（池子被 recent 掏空）退化为全池随机
  const source = weighted.length ? weighted : pool.map((item) => ({ item, weight: item.base }));
  total = source.reduce((s, e) => s + e.weight, 0);
  let r = Math.random() * total;
  for (const e of source) {
    if ((r -= e.weight) < 0) { chosen = e.item; break; }
  }
  if (!chosen) chosen = source[source.length - 1].item;

  // 提交本次选择记录
  pickTick += 1;
  lastPickedAt.set(chosen.name, pickTick);
  lastCatAt.set(chosen.cat, pickTick);
  recent.push(chosen.name);
  while (recent.length > RECENT_MAX) recent.shift();

  if (chosen.kind === 'move') return { move: chosen.move, kind: 'move' };
  return { name: chosen.name, kind: chosen.kind, noMirror: chosen.noMirror };
}

function playChoice(choice) {
  if (choice.kind === 'move') {
    const m = choice.move;
    play(m.name, { kind: 'move' });
    startRoam(m);
    return;
  }
  play(choice.name, { kind: choice.kind, noMirror: choice.noMirror });
}

function next() {
  if (sleeping) {
    play(ANIM.sleep, { loop: true, kind: 'sleep' });
    return;
  }
  /* v0.8.1 */ try {
    if (petApi && typeof petApi.nextAnim === 'function') {
      const hint = { pickTick, recent: recent.slice(), lastCatAt: Object.fromEntries(lastCatAt) };
      petApi.nextAnim(hint).then((r) => {
        if (!r || r.degraded || !r.chosen) { playChoice(pickWeighted()); return; }
        if (r.chosen === '__abstain__') { play(ANIM.idle[0], { kind: 'idle' }); return; }
        playChoice({ name: r.chosen, kind: 'action' });
      }).catch(() => playChoice(pickWeighted()));
      return;
    }
  } catch (_) { /* 拉取臂失败 → 原 pickWeighted，零影响 */ }
  playChoice(pickWeighted());
}

function setSleep(value) {
  if (sleeping === value) return;
  sleeping = value;
  petApi.reportState({ sleep: value });
  if (value) {
    say('呼……我先睡会儿', 3000);
    play(ANIM.sleep, { loop: true, kind: 'sleep' });
  } else {
    say('醒啦！', 2500);
    play('待机呼吸休闲', { kind: 'idle' });
  }
}

async function doWhisper(preset) {
  if (sleeping) return;
  // 思维层可以带话下来（一次决策只花一次模型调用）；没带才临时生成
  const text = preset ? String(preset) : (await petApi.nextWhisper()).text;
  say(text, 7000);
  play(pick(ANIM.events.whisper), { kind: 'action' });
}

async function resetWhisperTimer() {
  clearInterval(whisperTimer);
  let sec = 300;
  try {
    const v = await petApi.whisperInterval();
    if (Number.isFinite(v) && v > 0) sec = v;
  } catch (e) { /* 思维层不可用时退回基准值 */ }
  whisperTimer = setInterval(doWhisper, sec * 1000);
}

function applyConfig(next) {
  config = next;
  cfgPet = config.pets.find((p) => p.id === petId) || config.pets[0];
  resetWhisperTimer();
}

function handleCommand(cmd) {
  if (!cmd) return;
  if (cmd.type === 'anim') {
    const name = String(cmd.name);
    const m = moveConfigFor(name);
    play(name, { kind: m ? 'move' : 'action' });
    if (m) startRoam(m);
  }
  else if (cmd.type === 'emotion') applyEmotion(cmd);
  else if (cmd.type === 'bubble') say(String(cmd.text || ''));
  else if (cmd.type === 'whisper') doWhisper(cmd.text);
  else if (cmd.type === 'sleep') setSleep(true);
  else if (cmd.type === 'wake') setSleep(false);
  else if (cmd.type === 'work') {
    const level = Math.max(0, Math.min(5, Number(cmd.level) || 0));
    play(ANIM.events.workStatus[level], { kind: 'action' });
    say(ANIM.workTexts[level], 10000);
    petApi.reportState({ work: ANIM.workTexts[level] });
    setTimeout(() => petApi.reportState({ work: '' }), 10000);
  }
}

// V9.0：窗口尺寸锁死，无任何边缘缩放规则；宠物本体命中区即拖拽区。
function hitTest(event) {
  const rect = stage.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  return x > 0.28 && x < 0.72 && y > 0.1 && y < 0.97;
}



video.addEventListener('ended', () => {
  if (lastKind === 'turn') facing *= -1;
  next();
});

video.addEventListener('error', () => {
  if (current !== '待机呼吸休闲') play('待机呼吸休闲', { loop: true, kind: 'idle' });
});

document.addEventListener('mousemove', (event) => {
  // 视野内绝对坐标；叠加层与视线上报共用，告别固定视线
  const rect = stage.getBoundingClientRect();
  if (rect.width && rect.height) {
    gaze = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    applyGaze();
    try { petApi.reportState({ gaze: { x: gaze.x, y: gaze.y } }); } catch (_) {}
  }
  const nowHit = down ? true : hitTest(event);
  if (nowHit !== hit) {
    hit = nowHit;
    petApi.hit(hit);
  }
  if (down) {
    if (Math.abs(event.screenX - down.sx) + Math.abs(event.screenY - down.sy) > 5) down.moved = true;
    if (down.moved) petApi.dragMove({ x: event.screenX, y: event.screenY });
  }
});

document.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || !hit || down) return;
  petApi.checkSize();
  down = { sx: event.screenX, sy: event.screenY, moved: false };
  petApi.dragStart({ x: event.screenX, y: event.screenY });
});

window.addEventListener('mouseup', (event) => {
  if (!down) return;
  const moved = down.moved;
  const sx = down.sx, sy = down.sy;
  down = null;
  petApi.dragEnd();
  if (moved) {
    if (sleeping) play(ANIM.sleep, { loop: true, kind: 'sleep' });
    else {
      // V1.0 手势：位移方向 → drag 变体（同一素材按方向镜像/倾斜呈现）
      const dx = (event && event.clientX || sx) - sx;
      const dy = (event && event.clientY || sy) - sy;
      const dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'down' : 'up');
      const variants = ANIM.drag || [];
      const drag = variants.find((d) => d && d.dir === dir) || variants[0] || { name: '被鼠标拖拽悬空反馈' };
      play(drag.name || drag, { kind: 'drag', noMirror: dir !== 'left' });
      video.style.transform += dir === 'up' ? ' rotate(-5deg)' : dir === 'down' ? ' rotate(5deg)' : '';
    }
  } else if (sleeping) {
    setSleep(false);
  } else {
    const now = Date.now();
    // V5.0：双击判定优先（320ms 窗口），之后才看动画闸门——顺序颠倒会让双击永不触发。
    if (now - lastClickAt < 320) { lastClickAt = 0; doWhisper(); return; } // V1.0 双击 → 碎碎念
    // V5.0：连点闸门——上一次点击动画未结束就忽略，避免 nextAnim 并发堆积把渲染线程拖卡。
    if (clickBusy) return;
    lastClickAt = now;
    clickBusy = true;
    setTimeout(() => { clickBusy = false; }, 420);
    /* v0.8.2 */
    // 点击回应接入同一套 U（含 ε 地板 / overlay / 独立 A / M），失败退回纯随机。
    try {
      if (petApi && typeof petApi.nextAnim === 'function') {
        petApi.nextAnim({ forcedGroup: 'clicks', recent: recent.slice(), pickTick }).then((r) => {
          if (!r || r.degraded || !r.chosen || r.chosen === '__abstain__') {
            play(pick(ANIM.clicks), { kind: 'action' }); return;
          }
          play(r.chosen, { kind: 'action' });
        }).catch(() => play(pick(ANIM.clicks), { kind: 'action' }));
      } else { play(pick(ANIM.clicks), { kind: 'action' }); }
    } catch (_) { play(pick(ANIM.clicks), { kind: 'action' }); }
    beep();
  }
});

window.addEventListener('blur', () => {
  if (down) {
    down = null;
    petApi.dragEnd();
  }
});

document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (hit) petApi.openMenu(petId);
});

document.addEventListener('keydown', (event) => {
  if (event.repeat || !hit) return;
  const key = event.key.toLowerCase();
  if (key === 's') setSleep(!sleeping);
  else if (key === 't') petApi.openPanel('chat', petId);
  else if (key === 'd') petApi.openPanel('todo', petId);
});

(async function init() {
  const data = await petApi.getConfig();
  applyConfig(data.config);
  petApi.onConfigChanged(applyConfig);
  petApi.onCommand(handleCommand);
  petApi.onRoamDir((data) => {
    if (!data || !data.dir) return;
    facing = data.dir;
    if (current === '螃蟹走路' || lastKind === 'move') {
      video.style.transform = facing < 0 ? 'scaleX(-1)' : '';
    }
  });
  applyGaze();
  play('待机呼吸休闲', { loop: true, kind: 'idle' });
})();

