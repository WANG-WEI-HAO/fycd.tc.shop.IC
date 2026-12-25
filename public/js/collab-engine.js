// 崇元福利社智慧核 — 即時協作引擎（線上人員、彩色遠端鼠標、儲存格選取高亮、雙向雲端與本機多分頁同步）
// 支援 Firestore (collab_docs/{docId} + presence/{sessionId}) 與 BroadcastChannel 雙軌通道。
import {
  db,
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from './firebase.js?v=1.33.3';

const PEER_COLORS = [
  '#2563eb', // 藍
  '#059669', // 翠綠
  '#d97706', // 琥珀
  '#db2777', // 桃紅
  '#7c3aed', // 紫
  '#0891b2', // 青
  '#dc2626', // 紅
  '#4f46e5'  // 靛藍
];

const PEER_STALE_MS = 45000;
const PRESENCE_THROTTLE_MS = 220;
const CLOUD_HEARTBEAT_MS = 15000;
const LOCAL_HEARTBEAT_MS = 4000;
const MAX_SNAPSHOT_BYTES = 820000;

function pickPeerColor(str) {
  let h = 2166136261;
  const s = String(str || 'peer');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return PEER_COLORS[Math.abs(h) % PEER_COLORS.length];
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#2563eb').replace('#', '');
  if (clean.length !== 6) return `rgba(37, 99, 235, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function clampNum(v, min, max, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeStr(v, maxLen) {
  return String(v ?? '').slice(0, maxLen);
}

function toIsoStr(val) {
  if (!val) return '';
  if (typeof val?.toDate === 'function') {
    try { return val.toDate().toISOString(); } catch { return ''; }
  }
  return String(val);
}

function toMs(val, fallbackMs = 0) {
  if (typeof val?.toMillis === 'function') {
    try { return val.toMillis(); } catch {}
  }
  const n = Number(fallbackMs);
  return Number.isFinite(n) ? n : 0;
}

function normalizeCollabRoomId(rawId, roomKind) {
  const s = safeStr(rawId || '', 120).trim();
  if (roomKind === 'doc') {
    return /^(docs_default|doc_[a-zA-Z0-9_-]{1,70})$/.test(s) ? s : 'docs_default';
  }
  return /^(sheets_erp_main|sheet_[a-zA-Z0-9_-]{1,70})$/.test(s) ? s : 'sheets_erp_main';
}

function getEffectiveRoomKind(rId, fallbackKind) {
  return rId === 'sheets_erp_main' ? 'erp_sheet' : fallbackKind;
}

function injectCollabStyles() {
  if (typeof document === 'undefined' || document.getElementById('fycd-collab-style')) return;
  const st = document.createElement('style');
  st.id = 'fycd-collab-style';
  st.textContent = `
    .fycd-collab-overlay {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      z-index: 65;
    }
    .fycd-remote-cell {
      position: absolute;
      box-sizing: border-box;
      border: 2px solid var(--peer-color, #2563eb);
      border-radius: 2px;
      pointer-events: none;
      transition: left 0.12s ease, top 0.12s ease, width 0.12s ease, height 0.12s ease;
      z-index: 66;
    }
    .fycd-remote-cell-tag {
      position: absolute;
      left: -2px;
      top: -20px;
      max-width: 240px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      background: var(--peer-color, #2563eb);
      color: #ffffff;
      font-size: 10.5px;
      font-weight: 700;
      line-height: 1;
      padding: 4px 6px;
      border-radius: 4px 4px 4px 0;
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.22);
    }
    .fycd-remote-cursor {
      position: absolute;
      left: 0;
      top: 0;
      display: inline-flex;
      align-items: flex-start;
      pointer-events: none;
      will-change: transform;
      transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
      z-index: 68;
    }
    .fycd-remote-cursor-svg {
      width: 18px;
      height: 18px;
      flex-shrink: 0;
      filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.38));
    }
    .fycd-remote-cursor-label {
      margin-left: -2px;
      margin-top: 12px;
      padding: 2px 7px;
      border-radius: 99px;
      background: var(--peer-color, #2563eb);
      color: #ffffff;
      font-size: 10.5px;
      font-weight: 700;
      white-space: nowrap;
      max-width: 210px;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.24);
    }
    .fycd-collab-bar {
      display: inline-flex;
      align-items: center;
      flex-wrap: nowrap;
      gap: 4px;
      height: 26px;
      flex-shrink: 0;
      white-space: nowrap;
    }
    .fycd-collab-count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      height: 22px;
      padding: 0 6px;
      border-radius: 99px;
      font-size: 11px;
      font-weight: 800;
      background: #e0f2fe;
      color: #075985;
      border: 1px solid #7dd3fc;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .fycd-collab-count.is-multi {
      background: #dcfce7;
      color: #166534;
      border-color: #86efac;
    }
    .fycd-collab-avatars {
      display: inline-flex;
      align-items: center;
      flex-wrap: nowrap;
    }
    .fycd-collab-avatar {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      margin-left: -5px;
      border-radius: 50%;
      font-size: 10.5px;
      font-weight: 800;
      line-height: 1;
      color: #ffffff;
      background: var(--peer-color, #2563eb);
      border: 2px solid #ffffff;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.18);
      cursor: pointer;
      flex-shrink: 0;
      transition: transform 0.12s ease;
    }
    .fycd-collab-avatar:first-child {
      margin-left: 0;
    }
    .fycd-collab-avatar:hover {
      transform: scale(1.12);
      z-index: 3;
    }
    .fycd-collab-avatar.is-self {
      cursor: default;
      opacity: 0.92;
    }
    .fycd-collab-avatar.is-editing {
      box-shadow: 0 0 0 2px var(--peer-color, #2563eb);
    }
    .fycd-collab-avatar.is-overflow {
      background: #475569;
      cursor: default;
      font-size: 9.5px;
    }
    .fycd-collab-edit-dot {
      position: absolute;
      right: -1px;
      bottom: -1px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #22c55e;
      border: 1.5px solid #ffffff;
    }
  `;
  document.head.appendChild(st);
}

export function createCollabController(opts = {}) {
  injectCollabStyles();

  const kind = opts.kind === 'doc' ? 'doc' : 'sheet';
  const overlayHostEl = opts.overlayHostEl || null;
  const barEl = opts.barEl || null;
  const getCellOverlayRect = typeof opts.getCellOverlayRect === 'function' ? opts.getCellOverlayRect : null;
  const onJumpToPeer = typeof opts.onJumpToPeer === 'function' ? opts.onJumpToPeer : null;
  const onRemoteSnapshot = typeof opts.onRemoteSnapshot === 'function' ? opts.onRemoteSnapshot : null;
  const onPeersChanged = typeof opts.onPeersChanged === 'function' ? opts.onPeersChanged : null;

  // 每個分頁載入產生獨立 sessionId，確保同一帳號雙開視窗也可分辨各自鼠標
  const tabId = `t_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
  let roomId = normalizeCollabRoomId(opts.initialRoomId, kind);

  let authCtx = {
    user: null,
    profile: null,
    isApproved: false,
    canEditDoc: false
  };

  let mySessionId = `guest_${tabId}`;
  let myUid = '';
  let myDisplayName = `訪客 ${tabId.slice(-4)}`;
  let myRoleText = '本機檢視';
  let myColor = pickPeerColor(mySessionId);

  const localState = {
    active: true,
    isEditing: false,
    sheetId: '',
    sheetName: '',
    row: -1,
    col: -1,
    endRow: -1,
    endCol: -1,
    cellA1: '',
    editingPreview: '',
    cursorXRatio: 0.5,
    cursorYRatio: 0.5,
    cursorVisible: false,
    scrollTop: 0,
    scrollLeft: 0
  };

  const peersMap = new Map(); // sessionId -> peer object
  const cloudPeerIds = new Set();
  let dirtyEdit = null;
  let conflict = false;
  const conflictMessage = '版本衝突，已暫停同步。請先匯出本機內容，再重新載入雲端版本。';
  function pauseSync() {
    conflict = true;
    opts.onConflict?.(conflictMessage);
  }
  let appliedRev = 0;

  let bc = null;
  let unsubPresence = null;
  let unsubDoc = null;
  let cloudThrottleTimer = 0;
  let lastCloudPushMs = 0;
  let cloudDirty = false;
  let cloudHeartbeatTimer = 0;
  let localHeartbeatTimer = 0;
  let pruneTimer = 0;
  let destroyed = false;

  // 建立遠端鼠標與選取格覆蓋層
  let overlayEl = null;
  if (overlayHostEl) {
    overlayEl = document.createElement('div');
    overlayEl.className = 'fycd-collab-overlay';
    overlayEl.setAttribute('aria-hidden', 'true');
    overlayHostEl.appendChild(overlayEl);
  }
  const cursorEls = new Map();
  const cellEls = new Map();

  function buildPresencePayload() {
    const nowMs = Date.now();
    const payload = {
      uid: safeStr(myUid || mySessionId, 128),
      sessionId: safeStr(mySessionId, 128),
      displayName: safeStr(myDisplayName || '協作者', 100),
      roleText: safeStr(myRoleText || '', 80),
      color: safeStr(myColor, 32),
      kind: getEffectiveRoomKind(roomId, kind),
      active: Boolean(localState.active && document.visibilityState !== 'hidden'),
      isEditing: Boolean(localState.isEditing),
      sheetId: safeStr(localState.sheetId, 120),
      sheetName: safeStr(localState.sheetName, 120),
      row: Math.round(clampNum(localState.row, -1, 100000, -1)),
      col: Math.round(clampNum(localState.col, -1, 10000, -1)),
      endRow: Math.round(clampNum(localState.endRow, -1, 100000, -1)),
      endCol: Math.round(clampNum(localState.endCol, -1, 10000, -1)),
      cellA1: safeStr(localState.cellA1, 40),
      editingPreview: safeStr(localState.editingPreview, 200),
      cursorXRatio: Number(clampNum(localState.cursorXRatio, 0, 1, 0.5).toFixed(4)),
      cursorYRatio: Number(clampNum(localState.cursorYRatio, 0, 1, 0.5).toFixed(4)),
      cursorVisible: Boolean(localState.cursorVisible),
      scrollTop: Math.round(clampNum(localState.scrollTop, 0, 10000000, 0)),
      scrollLeft: Math.round(clampNum(localState.scrollLeft, 0, 10000000, 0)),
      updatedAtMs: nowMs,
      updatedAt: new Date(nowMs).toISOString()
    };
    return payload;
  }

  function getActivePeers() {
    const now = Date.now();
    const list = [];
    for (const [sid, p] of peersMap.entries()) {
      if (sid === mySessionId) continue;
      if (!p || now - Number(p.updatedAtMs || 0) > PEER_STALE_MS) continue;
      list.push(p);
    }
    list.sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || ''), 'zh-Hant'));
    return list;
  }

  function buildPeerDisplayLabels(peers) {
    const labels = new Map();
    const counts = new Map();
    peers.forEach(p => {
      const k = p.uid || p.displayName || p.sessionId;
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    const seen = new Map();
    peers.forEach(p => {
      const k = p.uid || p.displayName || p.sessionId;
      const base = p.displayName || '協作者';
      const isSameAccount = Boolean(myUid && p.uid === myUid);
      if (isSameAccount) {
        const idx = (seen.get(k) || 0) + 1;
        seen.set(k, idx);
        labels.set(p.sessionId, counts.get(k) > 1 ? `${base}（另一視窗 ${idx}）` : `${base}（另一視窗）`);
      } else if ((counts.get(k) || 0) > 1) {
        const idx = (seen.get(k) || 0) + 1;
        seen.set(k, idx);
        labels.set(p.sessionId, `${base} #${idx}`);
      } else {
        labels.set(p.sessionId, base);
      }
    });
    return labels;
  }

  function avatarInitial(name) {
    const clean = String(name || '協').trim();
    return clean ? Array.from(clean)[0].toUpperCase() : '協';
  }

  function renderPresenceBar(peers, labels) {
    if (!barEl) return;
    barEl.className = 'fycd-collab-bar';
    barEl.innerHTML = '';

    const totalOnline = 1 + peers.length;
    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'fycd-collab-avatars';

    // 自己（固定 24px 圓形頭像）
    const selfAvatar = document.createElement('span');
    selfAvatar.className = 'fycd-collab-avatar is-self';
    selfAvatar.style.setProperty('--peer-color', myColor);
    selfAvatar.textContent = avatarInitial(myDisplayName || '我');
    selfAvatar.title = `我 · ${myDisplayName || '協作者'}`;
    avatarWrap.appendChild(selfAvatar);

    // 其他線上人員（最多顯示 4 位頭像，其餘合併 +N）
    const MAX_VISIBLE = 4;
    peers.slice(0, MAX_VISIBLE).forEach(p => {
      const lbl = labels.get(p.sessionId) || p.displayName || '協作者';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `fycd-collab-avatar${p.isEditing ? ' is-editing' : ''}`;
      btn.style.setProperty('--peer-color', p.color || '#2563eb');
      btn.textContent = avatarInitial(lbl);
      if (p.isEditing) {
        const dot = document.createElement('span');
        dot.className = 'fycd-collab-edit-dot';
        btn.appendChild(dot);
      }
      const loc = [p.sheetName, kind === 'sheet' ? p.cellA1 : ''].filter(Boolean).join(' ');
      const stateTxt = p.isEditing ? '編輯中' : '檢視中';
      btn.title = onJumpToPeer
        ? `${lbl}（${stateTxt}${loc ? ` · ${loc}` : ''}）— 點擊跳轉`
        : `${lbl}（${stateTxt}${loc ? ` · ${loc}` : ''}）`;
      btn.setAttribute('aria-label', btn.title);
      btn.onclick = () => {
        if (onJumpToPeer) onJumpToPeer(p);
      };
      avatarWrap.appendChild(btn);
    });

    if (peers.length > MAX_VISIBLE) {
      const extra = peers.length - MAX_VISIBLE;
      const more = document.createElement('span');
      more.className = 'fycd-collab-avatar is-overflow';
      more.textContent = `+${extra}`;
      more.title = `另有 ${extra} 位在線`;
      avatarWrap.appendChild(more);
    }

    barEl.appendChild(avatarWrap);

    const countEl = document.createElement('span');
    countEl.className = `fycd-collab-count${totalOnline > 1 ? ' is-multi' : ''}`;
    countEl.textContent = `${totalOnline}`;
    countEl.title = totalOnline > 1
      ? `共 ${totalOnline} 人在線`
      : '僅你在線';
    barEl.appendChild(countEl);
  }

  function renderOverlays(peers, labels) {
    if (!overlayEl || !overlayHostEl) return;
    const hostRect = overlayHostEl.getBoundingClientRect();
    const hostW = Math.max(1, hostRect.width);
    const hostH = Math.max(1, hostRect.height);

    const aliveIds = new Set();
    peers.forEach(p => {
      aliveIds.add(p.sessionId);
      const color = p.color || '#2563eb';
      const lbl = labels.get(p.sessionId) || p.displayName || '協作者';

      // 1) 遠端移動鼠標
      let cEl = cursorEls.get(p.sessionId);
      if (!cEl) {
        cEl = document.createElement('div');
        cEl.className = 'fycd-remote-cursor';
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('class', 'fycd-remote-cursor-svg');
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M4 2 L20 11.5 L12.5 13.5 L10 21 Z');
        path.setAttribute('stroke', '#ffffff');
        path.setAttribute('stroke-width', '1.8');
        path.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(path);
        const tag = document.createElement('span');
        tag.className = 'fycd-remote-cursor-label';
        cEl.append(svg, tag);
        overlayEl.appendChild(cEl);
        cursorEls.set(p.sessionId, cEl);
      }
      cEl.style.setProperty('--peer-color', color);
      cEl.querySelector('path')?.setAttribute('fill', color);
      const cursorTextParts = [lbl];
      if (kind === 'sheet' && p.cellA1) cursorTextParts.push(p.cellA1);
      if (p.isEditing) cursorTextParts.push('✎ 輸入中');
      const tagEl = cEl.querySelector('.fycd-remote-cursor-label');
      if (tagEl) tagEl.textContent = cursorTextParts.join(' · ');

      if (p.cursorVisible) {
        const px = Math.round(clampNum(p.cursorXRatio, 0, 1, 0.5) * hostW);
        const py = Math.round(clampNum(p.cursorYRatio, 0, 1, 0.5) * hostH);
        cEl.style.transform = `translate3d(${px}px, ${py}px, 0)`;
        cEl.style.opacity = p.active === false ? '0.45' : '1';
      } else {
        cEl.style.opacity = '0';
      }

      // 2) 試算表遠端選取格高亮外框
      let cellEl = cellEls.get(p.sessionId);
      const rect = (kind === 'sheet' && getCellOverlayRect) ? getCellOverlayRect(p) : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        if (!cellEl) {
          cellEl = document.createElement('div');
          cellEl.className = 'fycd-remote-cell';
          const cTag = document.createElement('div');
          cTag.className = 'fycd-remote-cell-tag';
          cellEl.appendChild(cTag);
          overlayEl.appendChild(cellEl);
          cellEls.set(p.sessionId, cellEl);
        }
        cellEl.style.display = 'block';
        cellEl.style.setProperty('--peer-color', color);
        cellEl.style.left = `${Math.round(rect.left)}px`;
        cellEl.style.top = `${Math.round(rect.top)}px`;
        cellEl.style.width = `${Math.round(rect.width)}px`;
        cellEl.style.height = `${Math.round(rect.height)}px`;
        cellEl.style.background = p.isEditing ? hexToRgba(color, 0.14) : hexToRgba(color, 0.05);
        const cTag = cellEl.querySelector('.fycd-remote-cell-tag');
        if (cTag) {
          const preview = p.isEditing && p.editingPreview ? `：${p.editingPreview}` : (p.isEditing ? ' ✎ 編輯中' : '');
          cTag.textContent = `${lbl}${preview}`;
          cTag.style.top = rect.top < 24 ? `${Math.round(rect.height + 2)}px` : '-20px';
        }
      } else if (cellEl) {
        cellEl.style.display = 'none';
      }
    });

    for (const [sid, el] of cursorEls.entries()) {
      if (!aliveIds.has(sid)) {
        el.remove();
        cursorEls.delete(sid);
      }
    }
    for (const [sid, el] of cellEls.entries()) {
      if (!aliveIds.has(sid)) {
        el.remove();
        cellEls.delete(sid);
      }
    }
  }

  function refreshAll() {
    if (destroyed) return;
    const peers = getActivePeers();
    const labels = buildPeerDisplayLabels(peers);
    renderPresenceBar(peers, labels);
    renderOverlays(peers, labels);
    if (onPeersChanged) onPeersChanged(peers);
  }

  function refreshOverlays() {
    if (destroyed) return;
    const peers = getActivePeers();
    const labels = buildPeerDisplayLabels(peers);
    renderOverlays(peers, labels);
  }

  function postLocalBroadcast(msg) {
    try {
      if (bc) bc.postMessage(msg);
    } catch {}
  }

  async function flushCloudPresence() {
    if (destroyed || !authCtx.user || !authCtx.isApproved) return;
    const payload = buildPresencePayload();
    lastCloudPushMs = Date.now();
    cloudDirty = false;
    try {
      await setDoc(doc(db, 'collab_docs', roomId, 'presence', mySessionId), {
        ...payload,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      // 略過網路短暫斷線或登出競態
      if (err?.code !== 'permission-denied') {
        console.debug('[collab] presence write skipped:', err?.message || err);
      }
    }
  }

  function schedulePresencePush(immediate = false) {
    if (destroyed) return;
    const payload = buildPresencePayload();
    postLocalBroadcast({ type: 'presence', payload });

    if (!authCtx.user || !authCtx.isApproved) return;
    if (document.visibilityState === 'hidden') return;
    // 只有自己 1 人在線時不寫入雲端鼠標（省 Firestore 寫入額度）；有人加入後立即恢復即時同步
    if (!immediate && cloudPeerIds.size === 0) return;
    const elapsed = Date.now() - lastCloudPushMs;
    if (immediate || elapsed >= PRESENCE_THROTTLE_MS) {
      if (cloudThrottleTimer) {
        clearTimeout(cloudThrottleTimer);
        cloudThrottleTimer = 0;
      }
      flushCloudPresence();
      return;
    }
    cloudDirty = true;
    if (!cloudThrottleTimer) {
      cloudThrottleTimer = setTimeout(() => {
        cloudThrottleTimer = 0;
        if (cloudDirty && document.visibilityState !== 'hidden' && cloudPeerIds.size > 0) {
          flushCloudPresence();
        }
      }, Math.max(60, PRESENCE_THROTTLE_MS - elapsed));
    }
  }

  function deleteOwnPresence(targetRoomId, targetSessionId) {
    if (!targetRoomId || !targetSessionId) return;
    if (authCtx.user && authCtx.isApproved) {
      deleteDoc(doc(db, 'collab_docs', targetRoomId, 'presence', targetSessionId)).catch(() => {});
    }
    postLocalBroadcast({ type: 'bye', sessionId: targetSessionId });
  }

  function detachRoomListeners() {
    if (unsubPresence) {
      try { unsubPresence(); } catch {}
      unsubPresence = null;
    }
    if (unsubDoc) {
      try { unsubDoc(); } catch {}
      unsubDoc = null;
    }
    if (bc) {
      try { bc.close(); } catch {}
      bc = null;
    }
    peersMap.clear();
    cloudPeerIds.clear();
    dirtyEdit = null;
    conflict = false;
    appliedRev = 0;
  }

  function attachRoomListeners() {
    detachRoomListeners();
    if (destroyed) return;

    // 1) 本機同電腦多分頁通道（含訪客模式下亦可即時顯示鼠標）
    try {
      if (!authCtx.isApproved && typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(`fycd_collab_v1_${roomId}`);
        bc.onmessage = ev => {
          const data = ev?.data;
          if (!data || data.sessionId === mySessionId) return;
          if (data.type === 'hello') {
            postLocalBroadcast({ type: 'presence', payload: buildPresencePayload() });
            return;
          }
          if (data.type === 'bye') {
            if (!cloudPeerIds.has(data.sessionId)) {
              peersMap.delete(data.sessionId);
            }
            refreshAll();
            return;
          }
          if (data.type === 'presence' && data.payload?.sessionId) {
            const p = data.payload;
            if (p.sessionId === mySessionId) return;
            peersMap.set(p.sessionId, p);
            refreshAll();
            return;
          }
          if (data.type === 'snapshot' && data.snapshotJson && onRemoteSnapshot) {
            try {
              const parsed = JSON.parse(data.snapshotJson);
              onRemoteSnapshot(parsed, {
                source: 'local',
                title: data.title,
                ext: data.ext,
                sheetNames: data.sheetNames,
                updatedByName: data.updatedByName || '另一視窗',
                updatedAt: data.updatedAt || new Date().toISOString(),
                clientSessionId: data.sessionId
              });
            } catch {}
          }
        };
        postLocalBroadcast({ type: 'hello', sessionId: mySessionId });
      }
    } catch {}

    // 2) Firestore 雲端即時共同編輯與跨電腦鼠標同步
    if (authCtx.user && authCtx.isApproved) {
      unsubPresence = onSnapshot(
        collection(db, 'collab_docs', roomId, 'presence'),
        snap => {
          const nextCloudIds = new Set();
          snap.docs.forEach(d => {
            const p = d.data();
            if (!p || !p.sessionId || p.sessionId === mySessionId) return;
            nextCloudIds.add(p.sessionId);
            const peerMs = toMs(p.updatedAt, p.updatedAtMs);
            const normalizedPeer = {
              ...p,
              updatedAtMs: peerMs,
              updatedAt: toIsoStr(p.updatedAt)
            };
            const cur = peersMap.get(p.sessionId);
            if (!cur || peerMs >= Number(cur.updatedAtMs || 0)) {
              peersMap.set(p.sessionId, normalizedPeer);
            }
          });
          // 清除已離線的雲端 session
          for (const oldId of cloudPeerIds) {
            if (!nextCloudIds.has(oldId)) peersMap.delete(oldId);
          }
          cloudPeerIds.clear();
          nextCloudIds.forEach(id => cloudPeerIds.add(id));
          refreshAll();
        },
        err => {
          console.debug('[collab] presence snapshot skipped:', err?.message || err);
        }
      );

      unsubDoc = onSnapshot(
        doc(db, 'collab_docs', roomId),
        snap => {
          if (conflict || !snap.exists()) return;
          const data = snap.data() || {};
          const rev = Number(data.rev) || 0;
          if (rev <= appliedRev || data.clientSessionId === mySessionId) return;
          if (dirtyEdit) return pauseSync();
          if (!data.snapshotJson || !onRemoteSnapshot) return;
          try {
            const parsed = JSON.parse(data.snapshotJson);
            onRemoteSnapshot(parsed, {
              source: 'cloud',
              rev,
              applied() {
                if (!conflict && !dirtyEdit) appliedRev = rev;
              },
              title: data.title || '',
              ext: data.ext || '',
              sheetNames: Array.isArray(data.sheetNames) ? data.sheetNames : [],
              updatedBy: data.updatedBy || '',
              updatedByName: data.updatedByName || '協作者',
              updatedAt: toIsoStr(data.updatedAt),
              clientSessionId: data.clientSessionId || ''
            });
          } catch (err) {
            console.warn('[collab] remote snapshot parse error:', err);
          }
        },
        err => {
          console.debug('[collab] doc snapshot skipped:', err?.message || err);
        }
      );

      schedulePresencePush(true);
    }

    refreshAll();
  }

  // 滑鼠移動與離開事件
  let lastLocalMoveEmit = 0;
  function onPointerMove(e) {
    if (!overlayHostEl) return;
    const rect = overlayHostEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rx = clampNum((e.clientX - rect.left) / rect.width, 0, 1, 0.5);
    const ry = clampNum((e.clientY - rect.top) / rect.height, 0, 1, 0.5);
    localState.cursorXRatio = rx;
    localState.cursorYRatio = ry;
    localState.cursorVisible = true;
    const now = Date.now();
    if (now - lastLocalMoveEmit >= 75) {
      lastLocalMoveEmit = now;
      schedulePresencePush(false);
    }
  }
  function onPointerLeave() {
    localState.cursorVisible = false;
    schedulePresencePush(false);
  }
  if (overlayHostEl) {
    overlayHostEl.addEventListener('pointermove', onPointerMove, { passive: true });
    overlayHostEl.addEventListener('pointerleave', onPointerLeave, { passive: true });
  }

  function onVisibilityChange() {
    localState.active = document.visibilityState !== 'hidden';
    schedulePresencePush(true);
  }
  function onPageHide() {
    deleteOwnPresence(roomId, mySessionId);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);
  window.addEventListener('resize', refreshOverlays, { passive: true });

  localHeartbeatTimer = setInterval(() => {
    if (destroyed || document.visibilityState === 'hidden') return;
    postLocalBroadcast({ type: 'presence', payload: buildPresencePayload() });
  }, LOCAL_HEARTBEAT_MS);

  cloudHeartbeatTimer = setInterval(() => {
    if (destroyed || !authCtx.user || !authCtx.isApproved) return;
    if (document.visibilityState === 'hidden') return;
    flushCloudPresence();
  }, CLOUD_HEARTBEAT_MS);

  pruneTimer = setInterval(() => {
    if (destroyed) return;
    const now = Date.now();
    let removed = false;
    for (const [sid, p] of peersMap.entries()) {
      if (now - Number(p?.updatedAtMs || 0) > PEER_STALE_MS) {
        peersMap.delete(sid);
        removed = true;
      }
    }
    if (removed) refreshAll();
  }, 8000);

  attachRoomListeners();

  return {
    getRoomId: () => roomId,
    getSessionId: () => mySessionId,
    getPeers: () => getActivePeers(),
    getPeerDisplayLabels: () => buildPeerDisplayLabels(getActivePeers()),
    refreshOverlays,
    setAuthContext(nextCtx = {}) {
      const prevRoomSession = `${mySessionId}`;
      const prevAuthed = Boolean(authCtx.user && authCtx.isApproved);
      authCtx = {
        user: nextCtx.user || null,
        profile: nextCtx.profile || null,
        isApproved: Boolean(nextCtx.isApproved),
        canEditDoc: Boolean(nextCtx.canEditDoc)
      };
      if (authCtx.user && authCtx.isApproved) {
        myUid = authCtx.user.uid;
        mySessionId = `${myUid}_${tabId}`;
        myDisplayName = safeStr(
          authCtx.profile?.displayName || authCtx.user.displayName || authCtx.user.email?.split('@')[0] || '同仁',
          100
        );
        myRoleText = safeStr(authCtx.canEditDoc ? '協作編輯' : '檢視中', 80);
      } else {
        myUid = '';
        mySessionId = `guest_${tabId}`;
        myDisplayName = `訪客 ${tabId.slice(-4)}`;
        myRoleText = '本機檢視';
      }
      myColor = pickPeerColor(mySessionId);

      const nextAuthed = Boolean(authCtx.user && authCtx.isApproved);
      if (prevRoomSession !== mySessionId || prevAuthed !== nextAuthed) {
        attachRoomListeners();
      } else {
        refreshAll();
      }
    },
    setRoom(nextRoomId) {
      const clean = normalizeCollabRoomId(nextRoomId, kind);
      if (clean === roomId) return;
      deleteOwnPresence(roomId, mySessionId);
      roomId = clean;
      attachRoomListeners();
    },
    updateLocalState(partial = {}, { immediate = false } = {}) {
      Object.assign(localState, partial);
      schedulePresencePush(immediate);
    },
    markEdited() {
      if (authCtx.isApproved && authCtx.canEditDoc) dirtyEdit = {};
      return dirtyEdit;
    },
    cancelUnchanged(edit) {
      if (edit === dirtyEdit) dirtyEdit = null;
    },
    async pushSnapshot(snapObj, meta = {}) {
      if (!snapObj || typeof snapObj !== 'object') return 'empty';
      const snapshotJson = JSON.stringify(snapObj);
      const nowIso = new Date().toISOString();
      const title = safeStr(meta.title || snapObj.name || snapObj.title || (kind === 'doc' ? '共用文件' : '崇元標籤工作簿'), 200) || '未命名';
      const SAFE_COLLAB_EXTS = new Set(['', 'xlsx', 'xls', 'xlsm', 'csv', 'tsv', 'json', 'ods', 'txt', 'dat', 'docx']);
      const rawExt = meta.ext !== undefined ? safeStr(String(meta.ext).replace(/^\./, '').toLowerCase(), 12) : undefined;
      const ext = rawExt !== undefined ? (SAFE_COLLAB_EXTS.has(rawExt) ? rawExt : 'xlsx') : undefined;
      const sheetNames = Array.isArray(meta.sheetNames)
        ? meta.sheetNames.map(s => safeStr(s, 120)).filter(Boolean).slice(0, 20)
        : undefined;

      if (destroyed || (authCtx.user && !authCtx.canEditDoc)) return 'readonly';
      postLocalBroadcast({
        type: 'snapshot',
        sessionId: mySessionId,
        snapshotJson,
        title,
        ext,
        sheetNames,
        updatedByName: myDisplayName,
        updatedAt: nowIso
      });

      if (!authCtx.user || !authCtx.isApproved || !authCtx.canEditDoc) return 'local';
      if (conflict) throw new Error(conflictMessage);
      const edit = dirtyEdit ||= {};
      const baseRev = appliedRev;
      const utf8Bytes = new TextEncoder().encode(snapshotJson).length;
      if (utf8Bytes > MAX_SNAPSHOT_BYTES || snapshotJson.length > 850000) return 'too_large';

      // Firestore may retry after navigation or an account change.
      const targetRoom = roomId;
      const session = mySessionId;
      const uid = authCtx.user.uid;
      const isCurrent = () => !destroyed && roomId === targetRoom && session === mySessionId &&
        authCtx.isApproved && authCtx.canEditDoc;
      const docRef = doc(db, 'collab_docs', roomId);
      const committedRev = await runTransaction(db, async tx => {
        const cur = await tx.get(docRef);
        if (!isCurrent()) throw new Error('文件或編輯權限已變更');
        // Keep the original base across Firestore retries.
        const currentRev = cur.exists() ? Number(cur.data()?.rev) : 0;
        if (conflict || currentRev !== baseRev || (cur.exists() && !baseRev)) {
          return null;
        }
        const commonFields = {
          title,
          ...(ext !== undefined ? { ext } : {}),
          ...(sheetNames !== undefined ? { sheetNames } : {}),
          snapshotJson,
          updatedBy: uid,
          updatedByName: safeStr(myDisplayName || '協作者', 100),
          clientSessionId: safeStr(mySessionId, 128)
        };
        if (cur.exists()) {
          const nextRev = (Number(cur.data()?.rev) || 0) + 1;
          tx.update(docRef, {
            ...commonFields,
            rev: nextRev,
            updatedAt: serverTimestamp()
          });
          return nextRev;
        }
        tx.set(docRef, {
          kind: getEffectiveRoomKind(targetRoom, kind),
          ...commonFields,
          rev: 1,
          createdAt: serverTimestamp(),
          createdBy: uid,
          updatedAt: serverTimestamp()
        });
        return 1;
      });
      if (!isCurrent()) return 'stale';
      if (committedRev === null) {
        pauseSync();
        throw new Error(conflictMessage);
      }
      if (edit === dirtyEdit) dirtyEdit = null;
      appliedRev = committedRev;
      return 'ok';
    },
    destroy() {
      destroyed = true;
      deleteOwnPresence(roomId, mySessionId);
      detachRoomListeners();
      if (cloudThrottleTimer) clearTimeout(cloudThrottleTimer);
      if (cloudHeartbeatTimer) clearInterval(cloudHeartbeatTimer);
      if (localHeartbeatTimer) clearInterval(localHeartbeatTimer);
      if (pruneTimer) clearInterval(pruneTimer);
      if (overlayHostEl) {
        overlayHostEl.removeEventListener('pointermove', onPointerMove);
        overlayHostEl.removeEventListener('pointerleave', onPointerLeave);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      window.removeEventListener('resize', refreshOverlays);
      if (overlayEl) overlayEl.remove();
    }
  };
}
