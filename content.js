// content.js — chạy trên oa.zalo.me (same-origin). Fetch tự đính kèm cookie phiên.
// Encrypt param -> gọi API nội bộ -> decrypt response -> lưu vào IndexedDB (bền, chống trùng, query được).
// Crypto: tái hiện class Dq của OA bằng WebCrypto (AES-CBC, IV cố định, key = bytes UTF-8 của Ek).

(() => {
  if (window.__ZOA_EXPORTER__) return;   // tránh nạp 2 lần
  window.__ZOA_EXPORTER__ = true;

  const BASE = 'https://oa.zalo.me';
  const IV = new Uint8Array([11, 22, 33, 44, 99, 88, 77, 66, 11, 22, 33, 44, 99, 88, 77, 66]);
  const te = new TextEncoder(), td = new TextDecoder();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ================= base64 <-> bytes =================
  const b64encode = (buf) => {
    const b = new Uint8Array(buf); let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s);
  };
  const b64decode = (str) => {
    const s = atob(str); const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  };

  // ================= crypto (Dq.encrypt / Dq.decrypt) =================
  async function importKey(ek) {
    const raw = te.encode(ek);
    if (![16, 24, 32].includes(raw.length)) {
      throw new Error(`Ek dài ${raw.length} byte — AES cần 16/24/32. Kiểm tra lại Ek.`);
    }
    return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
  }
  async function oaEncrypt(obj, key) {
    const ct = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: IV }, key, te.encode(JSON.stringify(obj)));
    return b64encode(ct);
  }
  async function oaDecrypt(b64, key) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: IV }, key, b64decode(b64));
    return td.decode(pt);
  }

  // 1 lần gọi API: encrypt param -> POST raw "params=<b64>" -> decrypt field data
  async function apiCall(path, paramObj, key) {
    const enc = await oaEncrypt(paramObj, key);
    const res = await fetch(BASE + path, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'accept': 'application/json, text/plain, */*',
        'content-type': 'application/x-www-form-urlencoded',
        'withcredentials': 'true',
      },
      body: 'params=' + enc,   // base64 thô, giữ '+' như app
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 150)}`);
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`Response không phải JSON: ${text.slice(0, 150)}`); }
    if (json.data == null) return json;                 // vài response có thể trả thẳng
    const inner = await oaDecrypt(json.data, key);
    try { return JSON.parse(inner); } catch { return inner; }
  }

  // ================= IndexedDB =================
  const DB_NAME = 'zalo_oa_export', DB_VER = 1;
  let _db = null;
  function openDB() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('conversations')) db.createObjectStore('conversations', { keyPath: 'convId' });
        if (!db.objectStoreNames.contains('messages')) {
          const s = db.createObjectStore('messages', { keyPath: 'messageId' });
          s.createIndex('convId', 'convId');
          s.createIndex('timestamp', 'timestamp');
          s.createIndex('conv_ts', ['convId', 'timestamp']);
        }
        if (!db.objectStoreNames.contains('logs')) db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function db() { return _db || (_db = await openDB()); }

  async function putConversation(c) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('conversations', 'readwrite');
      t.objectStore('conversations').put(c);
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    });
  }
  async function putMessages(convId, msgs) {
    if (!msgs.length) return 0;
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('messages', 'readwrite');
      const s = t.objectStore('messages');
      for (const m of msgs) {
        m.convId = m.convId || convId;
        m.messageId = m.messageId || m.id || `${convId}.${m.timestamp}`;
        s.put(m);                                       // put = ghi đè theo messageId -> chống trùng
      }
      t.oncomplete = () => res(msgs.length); t.onerror = () => rej(t.error);
    });
  }
  async function countMessagesByConv(convId) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction('messages').objectStore('messages').index('convId').count(IDBKeyRange.only(convId));
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function getMessagesByConv(convId) {
    const d = await db();
    return new Promise((res, rej) => {
      const out = [];
      const r = d.transaction('messages').objectStore('messages').index('convId')
        .openCursor(IDBKeyRange.only(convId));
      r.onsuccess = () => { const c = r.result; if (c) { out.push(c.value); c.continue(); } else res(out); };
      r.onerror = () => rej(r.error);
    });
  }
  async function countStore(store) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction(store).objectStore(store).count();
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function addLog(level, message, extra) {
    const entry = { ts: Date.now(), level, message };
    if (extra) Object.assign(entry, extra);
    try { (level === 'error' ? console.warn : console.log)('[ZOA]', message, extra || ''); } catch (e) {}
    const d = await db();
    return new Promise((res) => {
      const t = d.transaction('logs', 'readwrite');
      t.objectStore('logs').add(entry);
      t.oncomplete = () => res(); t.onerror = () => res();
    });
  }
  async function cursorEach(store, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction(store).objectStore(store).openCursor();
      r.onsuccess = () => { const c = r.result; if (c) { fn(c.value); c.continue(); } else res(); };
      r.onerror = () => rej(r.error);
    });
  }

  // ================= tải file =================
  function downloadText(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  // ================= kéo dữ liệu =================
  async function fetchConversations(key, oaId, startOffset, maxCount, delayList, onProgress, stopped) {
    const all = [];
    for (let offset = startOffset; ; offset += 20) {
      if (stopped()) break;
      const r = await apiCall('/chat/api/v3/conversation/get-list?platform=web',
        { limit: 20, offset, oaId, flags: [], type: 2 }, key);
      const list = (r && r.conversations) || [];
      all.push(...list);
      onProgress({ convCount: all.length });
      if (list.length < 20) break;                       // hết (gồm conversations:[])
      if (maxCount && all.length >= maxCount) { all.length = maxCount; break; }
      await sleep(delayList);
    }
    return all;
  }
  async function fetchMessages(key, oaId, convId, delayMsg, onProgress, stopped) {
    const msgs = [];
    let cursor = null;                                    // null = lô ĐẦU: KHÔNG gửi cursorToken
    for (;;) {
      if (stopped()) break;
      const param = { limit: 20, oaId, convId, position: 'BEFORE' };
      if (cursor) param.cursorToken = cursor;
      const r = await apiCall('/chat/api/v3/message/get-list?platform=web', param, key);
      const batch = (r && r.messages) || [];
      msgs.push(...batch);
      onProgress({ msgBatch: msgs.length });
      if (r && r.isEnd) break;
      if (batch.length === 0) break;
      const next = batch[batch.length - 1].cursorToken;  // token của tin CŨ NHẤT trong lô
      if (!next || next === cursor) break;
      cursor = next;
      await sleep(delayMsg);
    }
    return msgs;
  }

  // ================= điều phối =================
  let running = false, stopFlag = false;
  const stopped = () => stopFlag;
  const report = (state) => {
    chrome.storage.local.set({ zoa_state: state });
    try { chrome.runtime.sendMessage({ type: 'zoa_progress', state }); } catch (e) {}
  };

  // ghi ra file NDJSON các tin của 1 batch hội thoại vừa xong
  async function flushBatch(convIds, fromIdx, toIdx) {
    const lines = [];
    for (const cid of convIds) {
      const msgs = await getMessagesByConv(cid);
      for (const m of msgs) lines.push(JSON.stringify(m));
    }
    if (!lines.length) { await addLog('info', `Batch ${fromIdx}-${toIdx} rỗng, bỏ ghi file`); return; }
    const name = `zoa_msgs_conv${fromIdx}-${toIdx}_${Date.now()}.ndjson`;
    downloadText(name, lines.join('\n') + '\n', 'application/x-ndjson');
    await addLog('info', `Ghi ${name}: ${lines.length} tin / ${convIds.length} hội thoại`, { file: name, count: lines.length });
  }

  async function run(config) {
    if (running) return;
    running = true; stopFlag = false;
    const { ek, oaId, maxConv, skipConv } = config;
    const delayMsg = config.delayMsg ?? 800;
    const delayConv = config.delayConv ?? 1500;
    const delayList = config.delayList ?? 1500;
    const flushEvery = config.flushEvery ?? 20;          // ghi file mỗi N hội thoại (0 = tắt auto)
    const skip = skipConv || 0;

    const state = { running: true, phase: 'start', convCount: 0, convDone: 0, msgTotal: 0, errCount: 0, skip, error: null, startedAt: Date.now() };
    report(state);
    await addLog('info', `Bắt đầu: skip=${skip}, max=${maxConv || '∞'}, delay(msg/conv/list)=${delayMsg}/${delayConv}/${delayList}`);

    try {
      const key = await importKey(ek);

      // 1) danh sách hội thoại của LÔ này
      state.phase = 'conversations'; report(state);
      const convs = await fetchConversations(key, oaId, skip, maxConv || 0, delayList,
        (p) => { state.convCount = p.convCount; report(state); }, stopped);
      state.convCount = convs.length;
      await addLog('info', `Lấy được ${convs.length} hội thoại (từ offset ${skip})`);
      for (const c of convs) await putConversation(c);

      // 2) tin nhắn từng hội thoại; đã có tin -> bỏ qua (idempotent)
      let pending = [], pendingFrom = skip;
      for (let i = 0; i < convs.length; i++) {
        if (stopped()) break;
        const c = convs[i];
        const gIdx = skip + i + 1;                        // số thứ tự toàn cục (1-based)
        state.phase = 'messages'; state.currentConv = c.displayName || c.convId; state.currentMsgBatch = 0;
        report(state);

        try {
          const have = await countMessagesByConv(c.convId);
          if (have > 0) {
            state.msgTotal += have;
            await addLog('info', `#${gIdx} ${c.displayName || c.convId}: đã có ${have} tin, bỏ qua`);
          } else {
            const msgs = await fetchMessages(key, oaId, c.convId, delayMsg,
              (p) => { state.currentMsgBatch = p.msgBatch; report(state); }, stopped);
            if (stopped()) break;                          // bỏ dở -> không lưu, lần sau kéo lại nguyên
            await putMessages(c.convId, msgs);
            state.msgTotal += msgs.length;
            await addLog('info', `#${gIdx} ${c.displayName || c.convId}: ${msgs.length} tin`);
          }
        } catch (e) {
          state.errCount++;
          await addLog('error', `#${gIdx} lỗi hội thoại ${c.convId}: ${e && e.message || e}`, { convId: c.convId });
          // không dừng cả run — bỏ qua hội thoại lỗi, đi tiếp
        }

        pending.push(c.convId);
        state.convDone = i + 1;
        report(state);

        // auto ghi file sau mỗi flushEvery hội thoại
        if (flushEvery > 0 && pending.length >= flushEvery) {
          await flushBatch(pending, pendingFrom + 1, gIdx);
          pending = []; pendingFrom = gIdx;
        }
        if (i < convs.length - 1) await sleep(delayConv);
      }
      // ghi nốt phần còn lại
      if (flushEvery > 0 && pending.length) await flushBatch(pending, pendingFrom + 1, skip + state.convDone);

      state.phase = stopFlag ? 'stopped' : 'done';
      state.running = false;
      report(state);
      await addLog('info', stopFlag ? `Đã dừng ở hội thoại ${state.convDone}` : `Hoàn tất: ${state.convDone} hội thoại, ${state.msgTotal} tin, ${state.errCount} lỗi`);
    } catch (e) {
      state.error = String(e && e.message || e);
      state.phase = 'error'; state.running = false;
      report(state);
      await addLog('error', `Run lỗi: ${state.error}`);
    } finally {
      running = false;
    }
  }

  // ================= export toàn bộ từ DB =================
  async function exportNDJSON() {
    const ts = Date.now();
    // file 1: danh sách hội thoại
    const convLines = [];
    await cursorEach('conversations', (c) => convLines.push(JSON.stringify(c)));
    downloadText(`zoa_conversations_${ts}.ndjson`, convLines.join('\n') + '\n', 'application/x-ndjson');
    // file 2: tin nhắn
    const msgLines = [];
    await cursorEach('messages', (m) => msgLines.push(JSON.stringify(m)));
    downloadText(`zoa_messages_${ts}.ndjson`, msgLines.join('\n') + '\n', 'application/x-ndjson');
    return { conversations: convLines.length, messages: msgLines.length };
  }
  function csvCell(v) {
    if (v == null) return '';
    const s = String(v).replace(/"/g, '""');
    return /[",\n]/.test(s) ? `"${s}"` : s;
  }
  function toCSV(cols, rowsData) {
    const out = [cols.join(',')];
    for (const r of rowsData) out.push(cols.map((k) => csvCell(r[k])).join(','));
    return out.join('\n') + '\n';
  }
  async function exportCSV() {
    const ts = Date.now();
    // file 1: hội thoại
    const convCols = ['convId', 'userId', 'convType', 'displayName', 'aliasName', 'timestamp', 'totalUnread', 'avatar'];
    const convs = [];
    await cursorEach('conversations', (c) => convs.push(c));
    downloadText(`zoa_conversations_${ts}.csv`, toCSV(convCols, convs), 'text/csv');
    // file 2: tin nhắn
    const msgCols = ['convId', 'messageId', 'timestamp', 'owner', 'ownerId', 'ownerType', 'type', 'isAdmin', 'message'];
    const msgs = [];
    await cursorEach('messages', (m) => msgs.push(m));
    downloadText(`zoa_messages_${ts}.csv`, toCSV(msgCols, msgs), 'text/csv');
    return { conversations: convs.length, messages: msgs.length };
  }
  async function exportLogs() {
    const lines = [];
    await cursorEach('logs', (l) => lines.push(JSON.stringify(l)));
    downloadText(`zoa_logs_${Date.now()}.ndjson`, lines.join('\n') + '\n', 'application/x-ndjson');
    return lines.length;
  }
  async function stats() {
    return { conversations: await countStore('conversations'), messages: await countStore('messages'), logs: await countStore('logs') };
  }
  async function resetAll() {
    if (_db) { _db.close(); _db = null; }
    await new Promise((res) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    await new Promise((r) => chrome.storage.local.remove(['zoa_state'], r));
  }

  // ================= lệnh từ popup =================
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.type) {
      case 'zoa_start': run(msg.config); sendResponse({ ok: true }); return true;
      case 'zoa_stop': stopFlag = true; sendResponse({ ok: true }); return true;
      case 'zoa_export_ndjson': exportNDJSON().then((r) => sendResponse({ ok: true, ...r })); return true;
      case 'zoa_export_csv': exportCSV().then((r) => sendResponse({ ok: true, ...r })); return true;
      case 'zoa_export_logs': exportLogs().then((n) => sendResponse({ ok: true, count: n })); return true;
      case 'zoa_reset': resetAll().then(() => sendResponse({ ok: true })); return true;
      case 'zoa_status':
        chrome.storage.local.get(['zoa_state'], async (r) => sendResponse({ state: r.zoa_state, stats: await stats().catch(() => null) }));
        return true;
    }
  });

  console.log('[Zalo OA Exporter] content script sẵn sàng trên', location.href);
})();
