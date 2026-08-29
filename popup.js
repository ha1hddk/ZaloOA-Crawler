// popup.js — UI điều khiển. Gửi lệnh cho content script trên tab oa.zalo.me.
const $ = (id) => document.getElementById(id);
let tabId = null;

function send(msg) {
  return new Promise((resolve) => {
    if (tabId == null) return resolve(null);
    chrome.tabs.sendMessage(tabId, msg, (resp) => {
      void chrome.runtime.lastError;   // nuốt lỗi nếu content script chưa sẵn
      resolve(resp);
    });
  });
}

function render(state) {
  if (!state) return;
  $('phase').textContent = ({
    start: 'đang khởi động', conversations: 'đang lấy danh sách', messages: 'đang kéo tin',
    done: '✓ xong', stopped: 'đã dừng', error: '✗ lỗi',
  })[state.phase] || (state.phase || '—');
  $('conv').textContent = state.convCount || 0;
  $('done').textContent = state.convDone || 0;
  $('msgs').textContent = state.msgTotal || 0;
  $('errc').textContent = state.errCount || 0;
  if (state.currentConv && state.running) {
    $('curLine').style.display = '';
    $('cur').textContent = `${state.currentConv} (${state.currentMsgBatch || 0})`;
  } else {
    $('curLine').style.display = 'none';
  }
  $('errLine').style.display = state.error ? '' : 'none';
  $('errLine').textContent = state.error || '';

  const running = !!state.running;
  $('start').disabled = running;
  $('stop').disabled = !running;
}

function renderStats(s) {
  if (!s) return;
  $('dbStats').textContent = `${s.conversations} hội thoại · ${s.messages} tin · ${s.logs} log`;
}

async function refresh() {
  const st = await send({ type: 'zoa_status' });
  if (st) { render(st.state); renderStats(st.stats); }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const onOa = tab && tab.url && tab.url.startsWith('https://oa.zalo.me/');
  if (!onOa) { $('notOa').style.display = ''; return; }
  tabId = tab.id;

  try {
    const oaid = new URL(tab.url).searchParams.get('oaid');
    if (oaid) $('oaId').value = oaid;
  } catch (e) {}

  chrome.storage.local.get(['zoa_config'], (r) => {
    const c = r.zoa_config || {};
    if (c.ek) $('ek').value = c.ek;
    if (c.oaId && !$('oaId').value) $('oaId').value = c.oaId;
    if (c.delayMsg != null) $('delayMsg').value = c.delayMsg;
    if (c.delayConv != null) $('delayConv').value = c.delayConv;
    if (c.delayList != null) $('delayList').value = c.delayList;
    if (c.maxConv != null) $('maxConv').value = c.maxConv;
    if (c.skipConv != null) $('skipConv').value = c.skipConv;
    if (c.flushEvery != null) $('flushEvery').value = c.flushEvery;
  });

  refresh();
  setInterval(refresh, 3000);   // cập nhật trạng thái + số liệu DB định kỳ
}

$('start').onclick = async () => {
  const ek = $('ek').value.trim();
  const oaId = $('oaId').value.trim();
  if (!ek) return alert('Chưa nhập Ek.');
  if (!oaId) return alert('Chưa có oaId.');
  const num = (id, def) => Math.max(0, parseInt($(id).value || String(def), 10));
  const config = {
    ek, oaId,
    delayMsg: num('delayMsg', 800),
    delayConv: num('delayConv', 1500),
    delayList: num('delayList', 1500),
    maxConv: num('maxConv', 0),
    skipConv: num('skipConv', 0),
    flushEvery: num('flushEvery', 20),
  };
  chrome.storage.local.set({ zoa_config: config });
  await send({ type: 'zoa_start', config });
  render({ running: true, phase: 'start' });
};

$('stop').onclick = async () => { await send({ type: 'zoa_stop' }); };

$('ndjson').onclick = async () => {
  const r = await send({ type: 'zoa_export_ndjson' });
  if (r && r.ok) $('phase').textContent = `↓ NDJSON: ${r.conversations} hội thoại, ${r.messages} tin`;
};
$('csv').onclick = async () => {
  const r = await send({ type: 'zoa_export_csv' });
  if (r && r.ok) $('phase').textContent = `↓ CSV: ${r.conversations} hội thoại, ${r.messages} tin`;
};
$('logs').onclick = async () => {
  const r = await send({ type: 'zoa_export_logs' });
  if (r && r.ok) $('phase').textContent = `↓ log ${r.count} dòng`;
};

$('reset').onclick = async () => {
  if (!confirm('Xoá toàn bộ dữ liệu đã thu (DB) để chạy lại từ đầu?')) return;
  await send({ type: 'zoa_reset' });
  render({ running: false, phase: '—', convCount: 0, convDone: 0, msgTotal: 0, errCount: 0 });
  $('dbStats').textContent = '—';
};

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'zoa_progress') render(msg.state);
});

init();
