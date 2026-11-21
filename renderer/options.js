'use strict';
const $ = (id) => document.getElementById(id);

document.querySelectorAll('header button[data-tab]').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('header button[data-tab]').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('section').forEach((s) => s.classList.toggle('active', s.id === b.dataset.tab));
  });
});
$('close').addEventListener('click', () => window.close());

// === 模型调用 ===
async function apiCall() {
  const prompt = $('mPrompt').value.trim();
  if (!prompt) { $('mOut').textContent = '先填提示词'; return; }
  $('mOut').textContent = '调用中…';
  const r = await window.optApi.chatApi({
    baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(),
    model: $('mModel').value.trim(), prompt,
  });
  $('mOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
}
$('mCall').addEventListener('click', apiCall);
$('mSave').addEventListener('click', async () => {
  const r = await window.optApi.saveChat({
    baseURL: $('mBase').value.trim(), apiKey: $('mKey').value.trim(), model: $('mModel').value.trim(),
  });
  $('mOut').textContent = r.ok ? '已存为默认' : ('保存失败：' + (r.error || ''));
});

async function scanModels() {
  $('mScanOut').textContent = '扫描中…';
  const r = await window.optApi.scanModels();
  $('mScanOut').textContent = '';
  const models = r.models || [];
  $('mModels').innerHTML = models.length
    ? models.map((m) => '<div class="model-item"><span class="badge">本地</span><span class="nm">' + esc(m.file) + '</span>' +
        '<button class="plain" data-use="' + esc(m.file) + '">选用</button></div>').join('')
    : '<div class="hint">未发现 gguf 模型：' + esc(r.error || '') + '</div>';
}
$('mScan').addEventListener('click', scanModels);
$('mModels').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-use]');
  if (!b) return;
  $('mLocalModel').value = b.dataset.use;
  $('mLocalOut').textContent = '已选用：' + b.dataset.use + '（确认服务已用该模型启动，再点直接调用）';
});
$('mProbe').addEventListener('click', async () => {
  $('mScanOut').textContent = '探测中…';
  const r = await window.optApi.probeLocal($('mLocalUrl').value.trim());
  $('mScanOut').textContent = r.ok ? ('服务在线，模型：' + (r.models || []).join('、')) : ('服务不可用：' + (r.error || ''));
});
$('mLocalCall').addEventListener('click', async () => {
  const prompt = $('mLocalPrompt').value.trim();
  if (!prompt) { $('mLocalOut').textContent = '先填提示词'; return; }
  $('mLocalOut').textContent = '调用中…';
  const r = await window.optApi.chatLocal({
    baseURL: $('mLocalUrl').value.trim(), model: $('mLocalModel').value.trim(), prompt,
  });
  $('mLocalOut').textContent = '';
  $('mResult').textContent = r.ok ? (r.text || '（空回复）') : ('失败：' + (r.error || ''));
});

// === 测试 ===
const TESTS = [
  { id: 'test-memory', name: '记忆库（44 项）' },
  { id: 'test-taxonomy', name: '第三层分类（18 项）' },
  { id: 'test-schedule', name: '班排表（31 项）' },
  { id: 'test-persona', name: '人格（31 项）' },
  { id: 'test-mind', name: '思维层（35 项）' },
  { id: 'verify-traits', name: '特质组合校验（576 组）' },
];
$('testList').innerHTML = TESTS.map((t) =>
  '<div class="model-item"><span class="nm">' + t.name + '</span><button class="plain" data-test="' + t.id + '">运行</button></div>'
).join('');
async function runTest(id) {
  $('tOut').textContent = '运行中：' + id;
  $('tResult').textContent = '正在运行 ' + id + ' …';
  const r = await window.optApi.runTest(id);
  $('tOut').textContent = r.ok ? '完成' : '失败';
  $('tResult').textContent = (r.output || '') + (r.error ? '\n错误：' + r.error : '');
}
$('testList').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-test]');
  if (b) runTest(b.dataset.test);
});
$('tRunAll').addEventListener('click', async () => {
  $('tResult').textContent = '';
  for (const t of TESTS) {
    $('tOut').textContent = '运行中：' + t.id;
    const r = await window.optApi.runTest(t.id);
    $('tResult').textContent += '\n===== ' + t.name + ' =====\n' + (r.output || '') + (r.error ? '\n错误：' + r.error : '');
  }
  $('tOut').textContent = '全部完成';
});

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

(async function init() {
  const cfg = await window.optApi.getChat();
  if (cfg) {
    $('mBase').value = cfg.baseURL || '';
    $('mModel').value = cfg.model || '';
  }
})();
