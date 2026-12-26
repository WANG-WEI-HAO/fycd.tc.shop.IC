// 崇元福利社智慧核 — Univer Sheets v1.7.0 完整開源試算表工作區 (/sheets)
// 內建篩選、排序、尋找取代、下拉資料驗證、條件式格式、結構化表格、圖片、超連結、備註留言、十字對帳高亮與浮水印，並與進銷存・條碼／貨價標籤雙向即時連動。
import { createFullSheetsUniver } from '../../vendor/univer/univer-sheets-full.js?v=1.34.6';
import { auth, db, onAuthStateChanged, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, runTransaction, query, where, limit, serverTimestamp, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.34.6';
import { PRODUCTS_CACHE_KEY, BOOTSTRAP_ADMIN_EMAILS, computeEffectiveAccess } from '../config.js?v=1.34.6';
import { getTaipeiDateISO, safeLocalSave, safeLocalLoad, uiConfirm } from '../utils.js?v=1.34.6';
import { buildXlsxBlob, downloadMatrixAsXlsx, parseSpreadsheetFileToMatrix, uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.34.6';
import { attachUniverTouchController } from '../office-touch.js?v=1.34.6';
import { createCollabController } from '../collab-engine.js?v=1.34.6';
import { initPWA, startNavProgress } from '../pwa.js?v=1.34.6';

initPWA();

const HANDOFF_KEY = 'fycd_label_handoff_v1';
const SHEETS_CACHE_KEY = 'fycd_univer_workbook_v1';
const SHEETS_ROW_PIDS_KEY = 'fycd_sheets_row_pids_v1';
const PRODUCT_LABEL_EXT_KEY = 'fycd_product_label_meta_v1';
const PRODUCTS_SYNC_CHANNEL = 'fycd_products_sync_v1';

const $ = id => document.getElementById(id);
let univerInstance = null;
let univerAPI = null;
let cmdDisposable = null;
let toastTimer = null;
let reapplyKeyboardLockFn = null;

// 雙向同步狀態
let currentUser = null;
let canSyncErpProducts = false;
let erpProductsList = [];
let erpProductsById = new Map();
let rowProductIds = {}; // rowIndex (1-based string/number) -> Firestore productId
let isApplyingRemoteSync = false;
let pendingRemoteSync = false;
let localEditSyncTimer = 0;
let lastAppliedErpDigest = '';
let displayedProducts = new Map();
let savingProducts = false;

function toast(msg) {
  const el = $('sh-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function toShortSyncLabel(raw, tone) {
  const s = String(raw || '').trim();
  if (!s) return tone === 'busy' ? '同步中…' : tone === 'warn' ? '待處理' : '已同步';
  if (/失敗|錯誤/.test(s)) return '同步失敗';
  if (/衝突/.test(s)) return '已衝突';
  if (/待.*審核|核准/.test(s)) return '待審核';
  if (/尚未登入|未登入/.test(s)) return '未登入';
  if (/唯讀/.test(s)) return '唯讀';
  if (/過大/.test(s)) return '過大';
  if (/準備同步|正在寫入|同步中/.test(s)) return '同步中…';
  if (/已載入/.test(s)) return '已載入';
  if (/已本機暫存|本機/.test(s)) return '僅本機';
  if (/已同步|保持一致|雙向同步中/.test(s)) return '已同步';
  return s.length > 6 ? `${s.slice(0, 6)}…` : s;
}

function setSyncBadge(text, tone = 'ok') {
  const el = $('sh-erp-sync-badge');
  if (!el) return;
  el.textContent = toShortSyncLabel(text, tone);
  el.title = String(text || '');
  if (tone === 'busy') {
    el.style.background = '#fef3c7';
    el.style.color = '#92400e';
    el.style.borderColor = '#fcd34d';
  } else if (tone === 'warn') {
    el.style.background = '#fff1f2';
    el.style.color = '#be123c';
    el.style.borderColor = '#fecdd3';
  } else {
    el.style.background = '#ecfdf5';
    el.style.color = '#065f46';
    el.style.borderColor = '#a7f3d0';
  }
}

function loadProductLabelMetaMap() {
  try {
    const raw = localStorage.getItem(PRODUCT_LABEL_EXT_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch {
    return {};
  }
}

function getProductExtMeta(p, mapOpt) {
  if (!p) return {};
  const map = mapOpt || loadProductLabelMetaMap();
  return (p.id && map[`id:${p.id}`])
    || (p.barcode && map[`bc:${String(p.barcode).trim()}`])
    || (p.name && map[`nm:${String(p.name).trim()}`])
    || {};
}

function broadcastProductsSync() {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
      bc.postMessage({ source: 'sheets', ts: Date.now() });
      bc.close();
    }
  } catch {}
}

function loadSavedRowPids() {
  try {
    const raw = localStorage.getItem(SHEETS_ROW_PIDS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch {
    return {};
  }
}

function saveRowPids(mapObj) {
  rowProductIds = mapObj || {};
  try {
    localStorage.setItem(SHEETS_ROW_PIDS_KEY, JSON.stringify(rowProductIds));
  } catch {}
}

rowProductIds = loadSavedRowPids();

const SMARTCORE_FILES_KEY = 'fycd_smartcore_sheets_files_v1';
let currentSmartFile = null; // { id, name, ext }
let currentUserProfile = null;
let currentUserApproved = false;
let currentUserIsAdmin = false;
let collab = null;
let collabEventDisposables = [];
let collabPushTimer = 0;
let pendingRemoteWorkbook = null;
let lastCollisionToastKey = '';
let lastCollisionToastAt = 0;

function getSheetRoomIdForCurrent() {
  return currentSmartFile?.id ? `sheet_${currentSmartFile.id}` : 'sheets_erp_main';
}

function setSheetRoomUrl(roomId) {
  try {
    const u = new URL(window.location.href);
    if (roomId && roomId !== 'sheets_erp_main') u.searchParams.set('sheet', roomId);
    else u.searchParams.delete('sheet');
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  } catch {}
}

function syncCollabAuthContext() {
  if (!collab) return;
  const acc = currentUserProfile ? computeEffectiveAccess(currentUserProfile) : null;
  const canReadCollab = Boolean(acc && (acc.canManageStock || acc.canAuditFinance));
  collab.setAuthContext({
    user: currentUser,
    profile: currentUserProfile,
    isApproved: Boolean(currentUserApproved && canReadCollab),
    canEditDoc: Boolean(canSyncErpProducts)
  });
}

function colToLetters(colIdx) {
  let n = Math.max(0, Math.floor(Number(colIdx) || 0));
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

function formatA1(r, c, er, ec) {
  if (!(r >= 0 && c >= 0)) return '';
  const start = `${colToLetters(c)}${r + 1}`;
  if (er > r || ec > c) {
    return `${start}:${colToLetters(Math.max(c, ec))}${Math.max(r, er) + 1}`;
  }
  return start;
}

function findPrimaryUniverCanvas() {
  const canvases = Array.from(document.querySelectorAll('#univer-container canvas'));
  if (!canvases.length) return null;
  let best = canvases[0];
  let bestArea = best.clientWidth * best.clientHeight;
  for (let i = 1; i < canvases.length; i++) {
    const a = canvases[i].clientWidth * canvases[i].clientHeight;
    if (a > bestArea) {
      best = canvases[i];
      bestArea = a;
    }
  }
  return best;
}

function getCellOverlayRect(peer) {
  if (!univerAPI || !peer || !(peer.row >= 0 && peer.col >= 0)) return null;
  try {
    const wb = univerAPI.getActiveWorkbook?.();
    const fSheet = wb?.getActiveSheet?.();
    if (!fSheet || !peer.sheetId || fSheet.getSheetId?.() !== peer.sheetId) return null;
    const canvas = findPrimaryUniverCanvas();
    const wrap = document.querySelector('.sh-touch-wrap');
    if (!canvas || !wrap) return null;
    const originRect = fSheet.getRange(0, 0).getCellRect();
    const scroll = fSheet.getScrollState?.() || { offsetX: 0, offsetY: 0, sheetViewStartRow: 0, sheetViewStartColumn: 0 };
    const tlRect = fSheet.getRange(scroll.sheetViewStartRow || 0, scroll.sheetViewStartColumn || 0).getCellRect();
    const startRect = fSheet.getRange(peer.row, peer.col).getCellRect();
    const endRect = (peer.endRow >= peer.row && peer.endCol >= peer.col)
      ? fSheet.getRange(peer.endRow, peer.endCol).getCellRect()
      : startRect;
    const rawZoom = Number(fSheet.getZoom?.()) || 1;
    const scale = rawZoom > 10 ? rawZoom / 100 : rawZoom;
    const totalScrollX = (tlRect.left - originRect.left) + (Number(scroll.offsetX) || 0);
    const totalScrollY = (tlRect.top - originRect.top) + (Number(scroll.offsetY) || 0);
    let x1 = (startRect.left - totalScrollX) * scale;
    let y1 = (startRect.top - totalScrollY) * scale;
    const x2 = (endRect.right - totalScrollX) * scale;
    const y2 = (endRect.bottom - totalScrollY) * scale;
    const minX = originRect.left * scale;
    const minY = originRect.top * scale;
    if (x2 <= minX || y2 <= minY) return null;
    if (x1 < minX) x1 = minX;
    if (y1 < minY) y1 = minY;
    const cRect = canvas.getBoundingClientRect();
    const wRect = wrap.getBoundingClientRect();
    return {
      left: (cRect.left - wRect.left) + x1,
      top: (cRect.top - wRect.top) + y1,
      width: Math.max(16, x2 - x1),
      height: Math.max(14, y2 - y1)
    };
  } catch {
    return null;
  }
}

function handleJumpToPeer(peer) {
  if (!univerAPI || !peer) return;
  try {
    const wb = univerAPI.getActiveWorkbook?.();
    if (!wb) return;
    if (peer.sheetId) {
      const targetSh = wb.getSheetBySheetId?.(peer.sheetId);
      if (targetSh && typeof wb.setActiveSheet === 'function') {
        wb.setActiveSheet(targetSh);
      }
      if (targetSh && peer.row >= 0 && peer.col >= 0 && typeof targetSh.scrollToCell === 'function') {
        targetSh.scrollToCell(peer.row, peer.col);
      }
    }
    setTimeout(() => collab?.refreshOverlays(), 90);
    toast(`已跳轉至「${peer.displayName || '協作者'}」所在的 ${peer.sheetName || ''} ${peer.cellA1 || ''}`);
  } catch {}
}

function checkSameCellCollision(sheetId, row, col) {
  if (!collab || !sheetId || !(row >= 0 && col >= 0)) return;
  const hit = collab.getPeers().find(p => p.isEditing && p.sheetId === sheetId && p.row === row && p.col === col);
  if (!hit) return;
  const key = `${hit.sessionId}:${sheetId}:${row}:${col}`;
  if (key === lastCollisionToastKey && Date.now() - lastCollisionToastAt < 4000) return;
  lastCollisionToastKey = key;
  lastCollisionToastAt = Date.now();
  toast(`⚠ 「${hit.displayName || '協作者'}」正在編輯 ${formatA1(row, col, row, col)}，請留意避免互相覆蓋！`);
}

function tryPatchWorkbookSnapshotInPlace(wb, remoteSnap) {
  try {
    const curSnap = wb?.save?.();
    if (!curSnap || !remoteSnap?.sheets) return false;
    const curOrder = Array.isArray(curSnap.sheetOrder) ? curSnap.sheetOrder : [];
    const remOrder = Array.isArray(remoteSnap.sheetOrder) ? remoteSnap.sheetOrder : [];
    if (curOrder.length !== remOrder.length || curOrder.some((id, i) => id !== remOrder[i])) return false;
    if (Object.keys(curSnap.drawings || {}).length !== Object.keys(remoteSnap.drawings || {}).length) return false;
    for (const sid of remOrder) {
      const cSh = curSnap.sheets?.[sid];
      const rSh = remoteSnap.sheets?.[sid];
      if (!cSh || !rSh) return false;
      if ((cSh.mergeData || []).length !== (rSh.mergeData || []).length) return false;
    }
    for (const sid of remOrder) {
      const fSh = wb.getSheetBySheetId?.(sid);
      if (!fSh || typeof fSh.getRange !== 'function') return false;
      // Patch only changed cells. Converting the whole grid to strings loses
      // formulas, number types and rich text even in unrelated columns.
      const before = curSnap.sheets[sid].cellData || {};
      const after = remoteSnap.sheets[sid].cellData || {};
      const changes = [];
      for (const row of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const oldRow = before[row] || {};
        const newRow = after[row] || {};
        for (const col of new Set([...Object.keys(oldRow), ...Object.keys(newRow)])) {
          if (JSON.stringify(oldRow[col]) === JSON.stringify(newRow[col])) continue;
          if (!/^\d+$/.test(row) || !/^\d+$/.test(col) || changes.length >= 100 ||
              !newRow[col] || oldRow[col]?.f || oldRow[col]?.p) return false;
          changes.push([Number(row), Number(col), newRow[col]]);
        }
      }
      for (const [row, col, cell] of changes) {
        fSh.getRange(row, col, 1, 1).setValues([[cell]]);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function applyRemoteWorkbookSnapshot(remoteSnap, meta = {}) {
  if (!remoteSnap || typeof remoteSnap !== 'object' || !univerAPI) return;
  if (isUserActivelyTypingInCell()) {
    pendingRemoteWorkbook = { snap: remoteSnap, meta };
    return;
  }
  pendingRemoteWorkbook = null;
  isApplyingRemoteSync = true;
  try {
    const wb = univerAPI.getActiveWorkbook?.();
    const activeSheetId = wb?.getActiveSheet?.()?.getSheetId?.() || remoteSnap.sheetOrder?.[0];
    // Background tabs may not have a mounted viewport. Scroll restoration is optional.
    let scrollState = null;
    try { scrollState = wb?.getActiveSheet?.()?.getScrollState?.(); } catch {}
    const patched = tryPatchWorkbookSnapshotInPlace(wb, remoteSnap);
    if (!patched) {
      initUniver(remoteSnap, { activeSheetId, silentToast: true });
      if (scrollState) {
        try {
          univerAPI?.getActiveWorkbook?.()?.getActiveSheet?.()?.scrollToCell?.(
            scrollState.sheetViewStartRow || 0,
            scrollState.sheetViewStartColumn || 0
          );
        } catch {}
      }
    }
    const latestSnap = univerAPI?.getActiveWorkbook?.()?.save?.();
    if (latestSnap) {
      lastSheetSnapshotDigest = computeWorkbookDigest(latestSnap);
      meta.applied?.();
    }
    if (latestSnap) safeLocalSave(SHEETS_CACHE_KEY, JSON.stringify(latestSnap)).catch(() => {});
    const timeTxt = new Date().toTimeString().slice(0, 8);
    setSyncBadge(`✓ 已同步「${meta.updatedByName || '協作者'}」的編輯（${timeTxt}）`, 'ok');
    setTimeout(() => collab?.refreshOverlays(), 80);
  } finally {
    setTimeout(() => { isApplyingRemoteSync = false; }, 160);
  }
}

function switchSheetRoom(roomId) {
  if (!collab || collab.getRoomId() === roomId) return;
  clearTimeout(collabPushTimer);
  clearTimeout(localEditSyncTimer);
  pendingRemoteWorkbook = null;
  collab.setRoom(roomId);
}

let lastSheetSnapshotDigest = '';
let lastCollabPushFailed = false;

function computeWorkbookDigest(snap) {
  try {
    return JSON.stringify(snap?.sheets || {});
  } catch {
    return '';
  }
}

function scheduleCollabWorkbookPush(precomputedSnap = null, precomputedDigest = '') {
  if (isApplyingRemoteSync || !collab || !currentUser || !currentUserApproved) return;
  clearTimeout(collabPushTimer);
  collabPushTimer = setTimeout(async () => {
    if (!univerAPI || isApplyingRemoteSync || !currentUser || !currentUserApproved) return;
    try {
      const wb = univerAPI.getActiveWorkbook?.();
      const snap = precomputedSnap || wb?.save?.();
      if (!snap) return;
      const digest = precomputedDigest || computeWorkbookDigest(snap);
      if (digest && digest === lastSheetSnapshotDigest) return;
      collab.markEdited();
      const sheetNames = (snap.sheetOrder || []).map(id => snap.sheets?.[id]?.name).filter(Boolean);
      const res = await collab.pushSnapshot(snap, {
        title: currentSmartFile?.name || snap.name || `崇元標籤工作簿_${getTaipeiDateISO()}`,
        ext: currentSmartFile?.ext || 'xlsx',
        sheetNames
      });
      if (res === 'ok' || res === 'local') {
        lastSheetSnapshotDigest = digest;
        lastCollabPushFailed = false;
      } else if (res === 'too_large') {
        toast('提醒：此工作簿含大型圖片超過雲端單檔上限（900KB），僅同步本機視窗');
      }
    } catch (err) {
      lastCollabPushFailed = true;
      setSyncBadge('雲端同步失敗：' + (err?.message || err), 'warn');
    }
  }, 650);
}

function updateCurFileBadge() {
  const b = $('sh-cur-file-badge');
  if (!b) return;
  if (currentSmartFile) {
    b.textContent = `📄 ${currentSmartFile.name}.${currentSmartFile.ext}（☁ 雲端共同編輯）`;
  } else {
    b.textContent = '📄 進銷存即時連動工作簿';
  }
}

function makeRowCells(arr, isHeader = false, bg = '#162847') {
  const row = {};
  arr.forEach((v, c) => {
    row[c] = isHeader
      ? { v, s: { bl: 1, cl: { rgb: '#ffffff' }, bg: { rgb: bg } } }
      : { v };
  });
  return row;
}

const BARCODE_HEADERS = ['公司', '品名', '條碼', '售價', '重量', '單位', '素別', '效期', '備註', '印張數'];
const SHELF_HEADERS = ['公司', '品名', '條碼', '售價', '重量', '單位', '素別', '效期', '備註', '印張數'];
const MASTER_HEADERS = ['供應商', '品名', '條碼', '分類', '成本', '售價', '庫存', '低庫存警戒', '啟用狀態', '重量', '單位', '素別', '效期', '備註', '印張數'];

function rowToBarcodeValues(r) {
  const sup = String(r.supplier || '').trim();
  const comp = r.company !== undefined && String(r.company).trim() !== ''
    ? String(r.company).trim()
    : ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '');
  return [
    comp,
    r.name || '',
    r.barcode || '',
    Number(r.price) || 0,
    r.weight || '',
    r.unit || '包',
    r.veget || '全素',
    r.validDate || '',
    r.note || '',
    Math.max(1, Number(r.print) || 1)
  ];
}

function rowToShelfValues(r) {
  return rowToBarcodeValues(r);
}

function rowToMasterValues(r) {
  return [
    r.supplier || r.company || '',
    r.name || '',
    r.barcode || '',
    r.category || '未分類',
    Number(r.cost) || 0,
    Number(r.price) || 0,
    Number(r.stock) || 0,
    Number(r.lowStock ?? 5) || 0,
    r.active === false ? '停用' : '啟用',
    r.weight || '',
    r.unit || '包',
    r.veget || '全素',
    r.validDate || '',
    r.note || '',
    Math.max(1, Number(r.print) || 1)
  ];
}

function buildBarcodeSheet(rows) {
  const cellData = {
    0: makeRowCells(BARCODE_HEADERS, true, '#162847')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells(rowToBarcodeValues(r));
  });
  return {
    id: 'sheet_barcode',
    name: '🏷 條碼標籤',
    rowCount: Math.max(120, (rows?.length || 0) + 40),
    columnCount: 16,
    cellData
  };
}

function buildShelfSheet(rows) {
  const cellData = {
    0: makeRowCells(SHELF_HEADERS, true, '#065f46')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells(rowToShelfValues(r));
  });
  return {
    id: 'sheet_shelf',
    name: '💲 貨價標籤',
    rowCount: Math.max(120, (rows?.length || 0) + 40),
    columnCount: 16,
    cellData
  };
}

function buildMasterSheet(rows) {
  const cellData = {
    0: makeRowCells(MASTER_HEADERS, true, '#1e293b')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells(rowToMasterValues(r));
  });
  return {
    id: 'sheet_products',
    name: '📦 商品主檔',
    rowCount: Math.max(120, (rows?.length || 0) + 40),
    columnCount: 20,
    cellData
  };
}

const DEFAULT_SAMPLE_ROWS = [
  { company: '崇元', supplier: '崇元', name: '範例素食商品', barcode: 'A091682503024', cost: 100, price: 150, stock: 24, lowStock: 5, active: true, weight: '300g', unit: '包', veget: '全素', validDate: '20261231', category: '一般類', note: '', print: 3 },
  { company: '崇元', supplier: '崇元', name: '雙棗夾核桃禮盒', barcode: 'A091682503099', cost: 180, price: 250, stock: 12, lowStock: 3, active: true, weight: '500g', unit: '盒', veget: '全素', validDate: '20270331', category: '禮盒類', note: '熱銷推薦', print: 2 }
];

function convertErpProductsToRows(products) {
  const metaMap = loadProductLabelMetaMap();
  const nextPids = {};
  const rows = (products || []).map((p, idx) => {
    const ext = getProductExtMeta(p, metaMap);
    const rawName = String(p.name || '').trim();
    let weight = String(ext.weight || p.weight || p.spec || '').trim();
    if (!weight && rawName) {
      const m = rawName.match(/[（(]\s*(\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cc|公克|公斤|毫升|台斤|兩|入|粒|包|盒|罐|瓶)[^）)]*)\s*[）)]\s*$/i);
      if (m) weight = m[1].trim();
    }
    const sup = String(p.supplier || '').trim();
    const company = ext.company !== undefined && String(ext.company).trim() !== ''
      ? String(ext.company).trim()
      : ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '');
    if (p.id) nextPids[idx + 1] = p.id;
    return {
      id: p.id || '',
      company,
      supplier: sup,
      name: rawName,
      barcode: p.barcode || '',
      category: p.category || '未分類',
      cost: Number(p.cost) || 0,
      price: Number(p.price) || 0,
      stock: Number(p.stock) || 0,
      lowStock: Number(p.lowStock ?? 5) || 0,
      active: p.active !== false,
      weight,
      unit: ext.unit || p.unit || '包',
      veget: ext.veget || p.veget || '全素',
      validDate: ext.validDate || '',
      note: ext.note || '',
      print: Math.max(1, Number(ext.print) || 1)
    };
  });
  return { rows, nextPids };
}

function computeProductsDigest(products) {
  if (!products || !products.length) return '__EMPTY_ERP__';
  const metaMap = loadProductLabelMetaMap();
  return products
    .map(p => {
      const ext = getProductExtMeta(p, metaMap);
      return `${p.id || ''}:${p.barcode || ''}:${p.name || ''}:${p.category || ''}:${p.supplier || ''}:${p.cost ?? 0}:${p.price ?? 0}:${p.stock ?? 0}:${p.lowStock ?? 5}:${p.active !== false ? 1 : 0}:${ext.weight || ''}:${ext.unit || ''}:${ext.veget || ''}:${ext.validDate || ''}:${ext.note || ''}:${ext.company || ''}:${ext.print || 1}`;
    })
    .join('\x1e');
}

function buildInitialWorkbookData(rows = DEFAULT_SAMPLE_ROWS) {
  return {
    id: 'fycd_wb_' + Date.now(),
    name: `崇元標籤工作簿_${getTaipeiDateISO()}`,
    sheetOrder: ['sheet_barcode', 'sheet_shelf', 'sheet_products'],
    sheets: {
      sheet_barcode: buildBarcodeSheet(rows),
      sheet_shelf: buildShelfSheet(rows),
      sheet_products: buildMasterSheet(rows)
    }
  };
}

function ensureLinkedLabelTabs(wbData) {
  if (!wbData || typeof wbData !== 'object') return buildInitialWorkbookData();
  wbData.sheets = wbData.sheets || {};
  wbData.sheetOrder = Array.isArray(wbData.sheetOrder) ? wbData.sheetOrder : Object.keys(wbData.sheets);
  if (!wbData.sheets.sheet_barcode && !Object.values(wbData.sheets).some(sh => String(sh?.name || '').includes('條碼標籤'))) {
    wbData.sheets.sheet_barcode = buildBarcodeSheet(DEFAULT_SAMPLE_ROWS);
    wbData.sheetOrder.push('sheet_barcode');
  }
  if (!wbData.sheets.sheet_shelf && !Object.values(wbData.sheets).some(sh => String(sh?.name || '').includes('貨價標籤'))) {
    wbData.sheets.sheet_shelf = buildShelfSheet(DEFAULT_SAMPLE_ROWS);
    wbData.sheetOrder.push('sheet_shelf');
  }
  if (!wbData.sheets.sheet_products && !Object.values(wbData.sheets).some(sh => String(sh?.name || '').includes('商品主檔'))) {
    wbData.sheets.sheet_products = buildMasterSheet(DEFAULT_SAMPLE_ROWS);
    wbData.sheetOrder.push('sheet_products');
  }
  return wbData;
}

function disposeUniver() {
  try {
    if (cmdDisposable && typeof cmdDisposable.dispose === 'function') {
      cmdDisposable.dispose();
    }
  } catch {}
  cmdDisposable = null;
  if (Array.isArray(collabEventDisposables)) {
    collabEventDisposables.forEach(d => {
      try { if (d && typeof d.dispose === 'function') d.dispose(); } catch {}
    });
  }
  collabEventDisposables = [];
  try {
    if (univerInstance && typeof univerInstance.dispose === 'function') {
      univerInstance.dispose();
    }
  } catch (err) {
    console.warn('[sheets-app] dispose warning:', err);
  }
  univerInstance = null;
  univerAPI = null;
}

let crosshairEnabled = localStorage.getItem('fycd_sheets_crosshair') !== '0';
let watermarkEnabled = false;

function syncCrosshairMenuLabel() {
  const btn = $('sh-tool-crosshair');
  if (btn) btn.textContent = `🎯 十字對帳光標：${crosshairEnabled ? '開' : '關'}`;
}

function syncWatermarkMenuLabel() {
  const btn = $('sh-tool-watermark');
  if (btn) btn.textContent = `💧 背景浮水印（崇元福利社智慧核）：${watermarkEnabled ? '開' : '關'}`;
}

function applySmartErpSheetEnhancements(options = {}) {
  if (!univerAPI) return { dvCount: 0, filterCount: 0, cfCount: 0 };
  const {
    onlyActive = false,
    enableFilter = true,
    enableDv = true,
    enableCf = true
  } = options;
  const wb = univerAPI.getActiveWorkbook?.();
  if (!wb) return { dvCount: 0, filterCount: 0, cfCount: 0 };

  const prevSync = isApplyingRemoteSync;
  isApplyingRemoteSync = true;
  let dvCount = 0;
  let filterCount = 0;
  let cfCount = 0;

  try {
    const snap = wb.save?.() || {};
    const targetSheets = onlyActive
      ? [wb.getActiveSheet?.()].filter(Boolean)
      : (wb.getSheets?.() || []);

    for (const fSheet of targetSheets) {
      const sid = fSheet.getSheetId?.();
      const rawSh = sid ? snap.sheets?.[sid] : null;
      const headerRowObj = rawSh?.cellData?.[0] || {};
      const colIndices = Object.keys(headerRowObj).map(Number).filter(Number.isFinite);
      if (!colIndices.length) continue;
      const maxHeaderCol = Math.max(...colIndices);
      const rowKeys = rawSh?.cellData ? Object.keys(rawSh.cellData).map(Number).filter(Number.isFinite) : [0, 1];
      const maxPopRow = Math.max(2, ...rowKeys);
      const dvEndRow = Math.max(60, maxPopRow + 30);

      // 1) 表頭自動篩選 (Filter)
      if (enableFilter && typeof fSheet.getFilter === 'function') {
        try {
          if (!fSheet.getFilter()) {
            const fRange = fSheet.getRange(0, 0, maxPopRow + 1, maxHeaderCol + 1);
            if (fRange?.createFilter?.()) filterCount++;
          }
        } catch {}
      }

      // 2) 素別 / 單位 / 啟用狀態 下拉選單資料驗證 (Data Validation)
      if (enableDv && typeof univerAPI.newDataValidation === 'function') {
        for (let c = 0; c <= maxHeaderCol; c++) {
          const hText = String(headerRowObj[c]?.v || '').trim();
          let listValues = null;
          if (hText === '素別' || hText === '素食') {
            listValues = ['全素', '奶素', '蛋奶素', '五辛素', '植物五辛素'];
          } else if (hText === '單位') {
            listValues = ['包', '盒', '罐', '瓶', '袋', '箱', '組', '條', '斤', '個'];
          } else if (hText === '啟用狀態' || hText === '啟用') {
            listValues = ['啟用', '停用'];
          }
          if (listValues) {
            try {
              const rule = univerAPI.newDataValidation()
                .requireValueInList(listValues, true)
                .setOptions({ allowBlank: true, showErrorMessage: false })
                .build();
              fSheet.getRange(1, c, dvEndRow, 1)?.setDataValidation?.(rule);
              dvCount++;
            } catch {}
          }
        }
      }

      // 3) 低庫存自動紅底警示 (Conditional Formatting)
      if (enableCf && typeof fSheet.newConditionalFormattingRule === 'function') {
        for (let c = 0; c <= maxHeaderCol; c++) {
          const hText = String(headerRowObj[c]?.v || '').trim();
          if (hText === '庫存') {
            try {
              const existingRules = fSheet.getConditionalFormattingRules?.() || [];
              if (!existingRules.length || options.forceCf) {
                const stockRange = fSheet.getRange(1, c, dvEndRow, 1);
                let builder = fSheet.newConditionalFormattingRule()
                  .whenNumberLessThanOrEqualTo(5)
                  .setBackground('#FEE2E2')
                  .setBold(true);
                if (typeof builder.setFontColor === 'function') builder = builder.setFontColor('#B91C1C');
                else if (typeof builder.setColor === 'function') builder = builder.setColor('#B91C1C');
                const cfRule = builder.setRanges([stockRange.getRange()]).build();
                fSheet.addConditionalFormattingRule?.(cfRule);
                cfCount++;
              }
            } catch {}
          }
        }
      }
    }
  } finally {
    isApplyingRemoteSync = prevSync;
  }
  return { dvCount, filterCount, cfCount };
}

function bindUniverCollabPresenceListeners() {
  if (!univerAPI || typeof univerAPI.addEvent !== 'function' || !univerAPI.Event) return;
  const evs = univerAPI.Event;
  const pushDisp = d => { if (d && typeof d.dispose === 'function') collabEventDisposables.push(d); };

  try {
    if (evs.SelectionChanged) {
      pushDisp(univerAPI.addEvent(evs.SelectionChanged, params => {
        const wb = univerAPI.getActiveWorkbook?.();
        const ws = params?.worksheet || wb?.getActiveSheet?.();
        const sheetId = ws?.getSheetId?.() || '';
        const sheetName = ws?.getSheetName?.() || '';
        const sel = Array.isArray(params?.selections) ? params.selections[0] : null;
        const r = Number(sel?.startRow ?? sel?.range?.startRow);
        const c = Number(sel?.startColumn ?? sel?.range?.startColumn);
        const er = Number(sel?.endRow ?? sel?.range?.endRow ?? r);
        const ec = Number(sel?.endColumn ?? sel?.range?.endColumn ?? c);
        if (Number.isFinite(r) && Number.isFinite(c) && r >= 0 && c >= 0) {
          const cellA1 = formatA1(r, c, er, ec);
          collab?.updateLocalState({
            sheetId,
            sheetName,
            row: r,
            col: c,
            endRow: Number.isFinite(er) ? er : r,
            endCol: Number.isFinite(ec) ? ec : c,
            cellA1,
            isEditing: false,
            editingPreview: ''
          });
          checkSameCellCollision(sheetId, r, c);
        }
        collab?.refreshOverlays();
      }));
    }
  } catch {}

  try {
    if (evs.SheetEditStarted) {
      pushDisp(univerAPI.addEvent(evs.SheetEditStarted, params => {
        const ws = params?.worksheet || univerAPI.getActiveWorkbook?.()?.getActiveSheet?.();
        const sheetId = ws?.getSheetId?.() || '';
        const sheetName = ws?.getSheetName?.() || '';
        const r = Number(params?.row ?? -1);
        const c = Number(params?.column ?? -1);
        if (r >= 0 && c >= 0) {
          collab?.updateLocalState({
            sheetId,
            sheetName,
            row: r,
            col: c,
            endRow: r,
            endCol: c,
            cellA1: formatA1(r, c, r, c),
            isEditing: true,
            editingPreview: ''
          }, { immediate: true });
          checkSameCellCollision(sheetId, r, c);
        }
      }));
    }
  } catch {}

  try {
    if (evs.SheetEditChanging) {
      pushDisp(univerAPI.addEvent(evs.SheetEditChanging, params => {
        const ws = params?.worksheet || univerAPI.getActiveWorkbook?.()?.getActiveSheet?.();
        const sheetId = ws?.getSheetId?.() || '';
        const sheetName = ws?.getSheetName?.() || '';
        const r = Number(params?.row ?? -1);
        const c = Number(params?.column ?? -1);
        const rawVal = params?.value;
        const preview = String(rawVal?.toPlainText?.() ?? (typeof rawVal === 'string' || typeof rawVal === 'number' ? rawVal : '')).slice(0, 80);
        if (r >= 0 && c >= 0) {
          collab?.updateLocalState({
            sheetId,
            sheetName,
            row: r,
            col: c,
            endRow: r,
            endCol: c,
            cellA1: formatA1(r, c, r, c),
            isEditing: true,
            editingPreview: preview
          });
        }
      }));
    }
  } catch {}

  try {
    if (evs.SheetEditEnded) {
      pushDisp(univerAPI.addEvent(evs.SheetEditEnded, () => {
        resumePendingSync();
        collab?.updateLocalState({ isEditing: false, editingPreview: '' }, { immediate: true });
      }));
    }
  } catch {}

  try {
    if (evs.Scroll) {
      pushDisp(univerAPI.addEvent(evs.Scroll, () => {
        collab?.refreshOverlays();
      }));
    }
  } catch {}
}

function bindUniverEditSyncListener() {
  if (!univerAPI?.Event?.CommandExecuted) return;
  cmdDisposable = univerAPI.addEvent(univerAPI.Event.CommandExecuted, cmd => {
    if (isApplyingRemoteSync) return;
    const id = String(cmd?.id || '');
    if (
      id.includes('set-range-values')
      || id.includes('clear-selection')
      || id.includes('paste')
      || id.endsWith('.cut')
      || id.includes('remove-row')
      || id.includes('insert-row')
      || id.includes('delete-range')
      || id.includes('replace')
      || id.includes('sort-range')
    ) {
      scheduleLocalSheetToErpSync();
    }
    if (id.includes('set-worksheet-active') || id.includes('set-zoom-ratio')) {
      setTimeout(() => {
        const ws = univerAPI?.getActiveWorkbook?.()?.getActiveSheet?.();
        if (ws) {
          collab?.updateLocalState({
            sheetId: ws.getSheetId?.() || '',
            sheetName: ws.getSheetName?.() || ''
          });
        }
        collab?.refreshOverlays();
      }, 60);
    }
  });
}

function initUniver(initialData, opts = {}) {
  const container = $('univer-container');
  if (typeof createFullSheetsUniver !== 'function') {
    if (container) {
      container.innerHTML = `
        <div class="sh-fallback">
          <h3>⚠️ 目前無法載入 Univer Sheets 資源</h3>
          <p>請確認網路連線正常，或先回到 <a href="/labels" style="color:#0284c7;font-weight:700;">條碼標籤工作台 → 📊 資料表</a> 使用免聯網輕量編輯表。</p>
        </div>`;
    }
    return;
  }

  try {
    disposeUniver();
    container.innerHTML = '';

    const res = createFullSheetsUniver({ container: 'univer-container' });
    univerInstance = res.univer || null;
    univerAPI = res.univerAPI;

    const wbData = ensureLinkedLabelTabs(initialData || buildInitialWorkbookData());
    if (typeof univerAPI.createWorkbook === 'function') {
      univerAPI.createWorkbook(wbData);
    } else if (typeof univerAPI.createUniverSheet === 'function') {
      univerAPI.createUniverSheet(wbData);
    }
    if (opts.activeSheetId) {
      try {
        const wb = univerAPI.getActiveWorkbook?.();
        const targetSh = wb?.getSheetBySheetId?.(opts.activeSheetId);
        if (targetSh && typeof wb.setActiveSheet === 'function') wb.setActiveSheet(targetSh);
      } catch {}
    }

    try {
      if (typeof univerAPI.setCrosshairHighlightEnabled === 'function') {
        univerAPI.setCrosshairHighlightEnabled(crosshairEnabled);
      }
    } catch {}
    syncCrosshairMenuLabel();
    watermarkEnabled = false;
    syncWatermarkMenuLabel();

    setTimeout(() => {
      try {
        applySmartErpSheetEnhancements({ enableFilter: true, enableDv: true, enableCf: true });
      } catch {}
    }, 80);

    lastSheetSnapshotDigest = computeWorkbookDigest(univerAPI.getActiveWorkbook?.()?.save?.());
    bindUniverEditSyncListener();
    bindUniverCollabPresenceListeners();
    try {
      const ws = univerAPI.getActiveWorkbook?.()?.getActiveSheet?.();
      if (ws) {
        collab?.updateLocalState({
          sheetId: ws.getSheetId?.() || '',
          sheetName: ws.getSheetName?.() || ''
        });
      }
    } catch {}
    updateCurFileBadge();
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    if (!opts.silentToast) {
      toast('試算表 v1.7.0 已就緒（含即時協作鼠標、篩選、排序、下拉驗證與進銷存雙向連動）！');
    }
  } catch (err) {
    console.error('[sheets-app] init error:', err);
    container.innerHTML = `<div class="sh-fallback"><h3>初始化失敗</h3><p>${String(err?.message || err)}</p><p><a href="/labels">← 返回條碼標籤工作台</a></p></div>`;
  }
}

function extractMatrixFromSheetSnapshot(sheet) {
  if (!sheet || !sheet.cellData) return [];
  const cellData = sheet.cellData;
  const rowKeys = Object.keys(cellData).map(Number).sort((a, b) => a - b);
  if (!rowKeys.length) return [];
  const maxR = Math.max(...rowKeys);
  let maxC = 0;
  rowKeys.forEach(r => {
    const colKeys = Object.keys(cellData[r] || {}).map(Number);
    if (colKeys.length) maxC = Math.max(maxC, ...colKeys);
  });

  const matrix = [];
  for (let r = 0; r <= maxR; r++) {
    const rowObj = cellData[r] || {};
    const arr = [];
    for (let c = 0; c <= maxC; c++) {
      const cell = rowObj[c];
      arr.push(cell && cell.v !== undefined && cell.v !== null ? String(cell.v) : '');
    }
    matrix.push(arr);
  }
  return matrix;
}

function getActiveSheetMatrix() {
  if (!univerAPI) return [];
  const wb = univerAPI.getActiveWorkbook();
  if (!wb) return [];
  const snap = wb.save();
  const activeSheetId = wb.getActiveSheet?.()?.getSheetId?.() || snap.sheetOrder?.[0];
  const rawMatrix = extractMatrixFromSheetSnapshot(snap.sheets?.[activeSheetId]);
  return rawMatrix.filter(arr => arr.some(v => v.trim() !== ''));
}

const COL_ALIAS = {
  '公司': 'company', '廠商': 'supplier', '供應商': 'supplier', 'company': 'company', 'supplier': 'supplier',
  '品名': 'name', '商品名稱': 'name', 'product_name': 'name', 'porduct_name': 'name', 'name': 'name',
  '條碼': 'barcode', 'code': 'barcode', 'barcode': 'barcode',
  '售價': 'price', '訂價': 'price', '單價': 'price', '價格': 'price', 'price': 'price',
  '重量': 'weight', '規格': 'weight', 'weight': 'weight', 'spec': 'weight',
  '單位': 'unit', 'unit': 'unit',
  '素別': 'veget', '素食': 'veget', 'vegetarian_type': 'veget', 'veget': 'veget',
  '效期': 'validDate', '有效日期': 'validDate', 'valid_date': 'validDate', 'validdate': 'validDate',
  '備註': 'note', '第3行': 'note', 'extra_line': 'note', 'note': 'note',
  '分類': 'category', 'category': 'category',
  '成本': 'cost', 'cost': 'cost',
  '庫存': 'stock', 'stock': 'stock',
  '低庫存': 'lowStock', '低庫存警戒': 'lowStock', 'lowstock': 'lowStock', 'lowStock': 'lowStock',
  '啟用': 'active', '啟用狀態': 'active', 'active': 'active',
  '印張數': 'print', '列印張數': 'print', '張數': 'print', '份數': 'print', '數量': 'print', 'print': 'print', 'count': 'print', 'qty': 'print'
};

$('sh-save-local').onclick = async () => {
  if (!univerAPI) return toast('試算表尚未就緒');
  try {
    const wb = univerAPI.getActiveWorkbook();
    const snap = wb?.save?.() || wb?.getSnapshot?.();
    if (!snap) return toast('目前無法讀取試算表快照');
    await safeLocalSave(SHEETS_CACHE_KEY, JSON.stringify(snap));
    toast('已暫存工作簿至本機瀏覽器！');
  } catch (err) {
    toast('暫存失敗：' + (err?.message || err));
  }
};

$('sh-load-local').onclick = async () => {
  const raw = await safeLocalLoad(SHEETS_CACHE_KEY);
  if (!raw) return toast('尚無暫存的工作簿');
  try {
    const snap = JSON.parse(raw);
    initUniver(snap);
    toast('已載入上次暫存的工作簿！');
  } catch {
    toast('暫存資料格式損毀');
  }
};

if ($('sh-import-file') && $('sh-file-input')) {
  $('sh-import-file').onclick = () => {
    $('sh-file-input').value = '';
    $('sh-file-input').click();
  };
  $('sh-file-input').onchange = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const name = file.name || '';
    const lower = name.toLowerCase();
    try {
      if (lower.endsWith('.json')) {
        const text = await file.text();
        const snap = JSON.parse(text);
        if (!snap || typeof snap !== 'object') throw new Error('JSON 格式無效');
        initUniver(snap);
        toast(`已匯入工作簿「${name}」！`);
        return;
      }
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
        toast('正在解析試算表檔案…');
        const { sheetName, matrix } = await parseSpreadsheetFileToMatrix(file);
        if (!matrix || !matrix.length) return toast('檔案內沒有可匯入的資料');
        const cellData = {};
        let maxCols = 20;
        matrix.forEach((row, r) => {
          const rObj = {};
          (row || []).forEach((val, c) => {
            if (val !== undefined && val !== null && val !== '') {
              rObj[c] = { v: typeof val === 'number' ? val : String(val) };
            }
            if (c + 1 > maxCols) maxCols = c + 1;
          });
          if (Object.keys(rObj).length) cellData[r] = rObj;
        });
        const wbData = buildInitialWorkbookData();
        wbData.name = name.replace(/\.(xlsx|xls|csv|tsv|ods|txt)$/i, '');
        const impKey = 'sheet_import';
        wbData.sheetOrder.unshift(impKey);
        wbData.sheets[impKey] = {
          id: impKey,
          name: (sheetName || '匯入工作表').slice(0, 31),
          rowCount: Math.max(100, matrix.length + 20),
          columnCount: Math.max(20, maxCols + 5),
          cellData
        };
        initUniver(wbData);
        toast(`已匯入「${name}」（共 ${matrix.length} 列）！`);
        return;
      }
      toast('僅支援匯入 .xlsx / .xls / .csv / .json 檔案');
    } catch (err) {
      console.error('[sheets-app] import error:', err);
      toast('匯入失敗：' + (err?.message || err));
    } finally {
      e.target.value = '';
    }
  };
}

$('sh-export-csv').onclick = () => {
  if (!canSyncErpProducts) return toast('僅管理員與倉管可匯出或下載');
  const matrix = getActiveSheetMatrix();
  if (!matrix.length) return toast('目前工作表沒有資料');
  const csv = matrix.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `崇元試算表_${getTaipeiDateISO()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

$('sh-export-json').onclick = () => {
  if (!canSyncErpProducts) return toast('僅管理員與倉管可匯出或下載');
  if (!univerAPI) return toast('試算表尚未就緒');
  const snap = univerAPI.getActiveWorkbook().save();
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `崇元試算表_${getTaipeiDateISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

function isUserActivelyTypingInCell() {
  // Univer keeps a hidden contenteditable focused even when no cell is being edited.
  const wb = univerAPI?.getActiveWorkbook?.();
  if (typeof wb?.isCellEditing === 'function') return wb.isCellEditing();
  const ae = document.activeElement;
  if (!ae) return false;
  const container = $('univer-container');
  if (!container || !container.contains(ae)) return false;
  const tag = (ae.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || ae.isContentEditable === true;
}

function updateSheetRangeInPlace(fWb, sheetId, headers, rowArrays) {
  try {
    const fSh = fWb?.getSheetBySheetId?.(sheetId);
    if (!fSh || typeof fSh.getRange !== 'function') return false;
    const totalCols = headers.length;
    const existingMax = Math.max(rowArrays.length + 1, Math.min(400, Object.keys(rowProductIds || {}).length + 10));
    const matrix2D = [headers];
    for (let i = 0; i < existingMax - 1; i++) {
      if (i < rowArrays.length) {
        matrix2D.push(rowArrays[i]);
      } else {
        matrix2D.push(Array(totalCols).fill(''));
      }
    }
    const rng = fSh.getRange(0, 0, matrix2D.length, totalCols);
    if (!rng || typeof rng.setValues !== 'function') return false;
    rng.setValues(matrix2D);
    return true;
  } catch {
    return false;
  }
}

function applyErpProductsToWorkbook(products, { forceReload = false, silent = true } = {}) {
  if (!products) return;
  if (currentSmartFile && !forceReload) return;
  const digest = computeProductsDigest(products);
  if (!forceReload && digest === lastAppliedErpDigest) return;

  if (!forceReload && (savingProducts || isUserActivelyTypingInCell())) {
    pendingRemoteSync = true;
    return;
  }
  pendingRemoteSync = false;
  lastAppliedErpDigest = digest;

  const { rows, nextPids } = convertErpProductsToRows(products);
  saveRowPids(nextPids);

  if (!univerAPI) return;
  isApplyingRemoteSync = true;
  try {
    const wb = univerAPI.getActiveWorkbook?.();
    const activeSheetId = wb?.getActiveSheet?.()?.getSheetId?.() || 'sheet_barcode';
    const snap = wb?.save?.();
    const maxSheetCap = Math.min(
      Number(snap?.sheets?.sheet_barcode?.rowCount) || 0,
      Number(snap?.sheets?.sheet_shelf?.rowCount) || 0,
      Number(snap?.sheets?.sheet_products?.rowCount) || 0
    );
    let patchedInPlace = false;
    if (!forceReload && wb && rows.length && maxSheetCap >= rows.length + 5) {
      const ok1 = updateSheetRangeInPlace(wb, 'sheet_barcode', BARCODE_HEADERS, rows.map(rowToBarcodeValues));
      const ok2 = updateSheetRangeInPlace(wb, 'sheet_shelf', SHELF_HEADERS, rows.map(rowToShelfValues));
      const ok3 = updateSheetRangeInPlace(wb, 'sheet_products', MASTER_HEADERS, rows.map(rowToMasterValues));
      patchedInPlace = ok1 && ok2 && ok3;
    }
    if (!patchedInPlace) {
      const wbData = buildInitialWorkbookData(rows);
      initUniver(wbData, { activeSheetId, silentToast: true });
    }
    const latestSnap = univerAPI?.getActiveWorkbook?.()?.save?.();
    if (latestSnap) safeLocalSave(SHEETS_CACHE_KEY, JSON.stringify(latestSnap)).catch(() => {});
    if (latestSnap) lastSheetSnapshotDigest = computeWorkbookDigest(latestSnap);
    displayedProducts = new Map(products.map(p => [p.id, p]));
    if (products.length === 0) {
      setSyncBadge('🟢 與進銷存雙向同步中（目前 0 項商品，已保留欄位表頭）', 'ok');
      if (!silent) {
        toast('目前進銷存商品庫為空，已將三頁簽重置為空白欄位表頭！');
      }
    } else {
      setSyncBadge(`🟢 與進銷存雙向同步中（共 ${products.length} 項商品）`, 'ok');
      if (!silent) {
        toast(`已從進銷存同步 ${products.length} 項商品至「條碼標籤 / 貨價標籤 / 商品主檔」三頁簽！`);
      }
    }
  } finally {
    setTimeout(() => { isApplyingRemoteSync = false; }, 120);
  }
}

document.addEventListener('focusout', resumePendingSync);
function resumePendingSync() {
  if (pendingRemoteSync || pendingRemoteWorkbook) {
    setTimeout(() => {
      if (isUserActivelyTypingInCell()) return;
      if (pendingRemoteWorkbook) {
        const p = pendingRemoteWorkbook;
        pendingRemoteWorkbook = null;
        applyRemoteWorkbookSnapshot(p.snap, p.meta);
      } else if (pendingRemoteSync && erpProductsList.length) {
        applyErpProductsToWorkbook(erpProductsList, { forceReload: false, silent: true });
      }
    }, 180);
  }
}

function parseSheetObjectRows(sheetSnap) {
  const rawMatrix = extractMatrixFromSheetSnapshot(sheetSnap);
  if (rawMatrix.length < 1) return [];
  const headers = (rawMatrix[0] || []).map(h => COL_ALIAS[h.trim().toLowerCase()] || COL_ALIAS[h.trim()] || h.trim());
  const parsed = [];
  for (let r = 1; r < rawMatrix.length; r++) {
    const arr = rawMatrix[r] || [];
    if (!arr.some(v => String(v ?? '').trim() !== '')) continue;
    const obj = { _rowIdx: r };
    headers.forEach((k, c) => {
      if (k) obj[k] = arr[c] ?? '';
    });
    parsed.push(obj);
  }
  return parsed;
}

function scheduleLocalSheetToErpSync() {
  if (isApplyingRemoteSync || !univerAPI || !currentUser || !currentUserApproved) return;
  clearTimeout(localEditSyncTimer);
  localEditSyncTimer = setTimeout(() => {
    if (!univerAPI || isApplyingRemoteSync || !currentUser || !currentUserApproved) return;
    const wb = univerAPI.getActiveWorkbook?.();
    const snap = wb?.save?.();
    if (!snap || !snap.sheets) return;
    const digest = computeWorkbookDigest(snap);
    if (digest && digest === lastSheetSnapshotDigest) {
      return;
    }
    setSyncBadge('⏳ 同步中…', 'busy');
    scheduleCollabWorkbookPush(snap, digest);
    syncActiveWorkbookToErp({ manual: false }).catch(err => {
      console.warn('[sheets-app] auto-sync warning:', err);
    });
  }, 750);
}

function productPatch(base, live, proposed) {
  if (!base || !live) throw new Error('商品已變更，請重新載入商品主檔');
  const patch = {};
  const value = (row, key) => row[key] ?? (key === 'active' ? true : key === 'category' ? '未分類' :
    key === 'lowStock' ? 5 : typeof proposed[key] === 'number' ? 0 : '');
  for (const [key, next] of Object.entries(proposed)) {
    const before = value(base, key);
    const current = value(live, key);
    if (next === before || next === current) continue;
    if (current !== before) throw new Error(`「${live.name}」同一欄位已被修改，請先匯出再重新載入`);
    patch[key] = next;
  }
  return patch;
}

async function commitProducts(items, uid) {
  return runTransaction(db, async tx => {
    const refs = items.map(item => doc(db, 'products', item.id));
    const snaps = await Promise.all(refs.map(ref => tx.get(ref)));
    return items.map(({ id, base, payload }, index) => {
      const live = snaps[index].exists() ? snaps[index].data() : null;
      const ref = refs[index];
      if (!base && live) throw new Error('商品代碼已存在，請重新載入');
      const patch = base ? productPatch(base, live, payload) : payload;
      if (Object.keys(patch).length) {
        const data = { ...patch, updatedAt: serverTimestamp(), updatedBy: uid };
        if (live) tx.update(ref, data);
        else tx.set(ref, data);
        const beforeStock = Number(live?.stock || 0);
        if (patch.stock !== undefined && patch.stock !== beforeStock) {
          tx.set(doc(collection(db, 'inventory_adjustments')), {
            productId: id, productName: patch.name || live.name, type: live ? '盤點調整' : '期初入帳',
            beforeStock, delta: patch.stock - beforeStock, afterStock: patch.stock,
            reason: '試算表同步', createdAt: serverTimestamp(), createdBy: uid
          });
        }
      }
      return { ...live, ...patch, id };
    });
  });
}

async function syncActiveWorkbookToErp({ manual = false } = {}) {
  if (!univerAPI) {
    if (manual) toast('試算表尚未就緒');
    return;
  }
  clearTimeout(localEditSyncTimer);
  const wb = univerAPI.getActiveWorkbook?.();
  const snap = wb?.save?.();
  if (!snap || !snap.sheets) return;

  const activeSheetId = wb.getActiveSheet?.()?.getSheetId?.() || snap.sheetOrder?.[0];
  const isLinkedTab = activeSheetId === 'sheet_barcode' || activeSheetId === 'sheet_shelf' || activeSheetId === 'sheet_products';
  if (!isLinkedTab && !manual) {
    await safeLocalSave(SHEETS_CACHE_KEY, JSON.stringify(snap));
    setSyncBadge('📄 自訂工作表已本機暫存（點「🔄 同步至進銷存」可寫入商品庫）', 'ok');
    return;
  }

  const sourceSheet = snap.sheets[activeSheetId];
  const editedRows = parseSheetObjectRows(sourceSheet);
  const masterRowsByIdx = new Map();
  parseSheetObjectRows(snap.sheets.sheet_products).forEach(mr => masterRowsByIdx.set(mr._rowIdx, mr));

  if (!editedRows.length) {
    if (manual) toast('目前工作表沒有有效商品列可同步');
    return;
  }

  const metaMap = loadProductLabelMetaMap();
  const byBarcode = new Map();
  const byName = new Map();
  erpProductsList.forEach(p => {
    if (p.barcode) byBarcode.set(String(p.barcode).trim(), p);
    if (p.name) byName.set(String(p.name).trim(), p);
  });

  const mergedRows = [];
  const nextRowPids = {};
  const firestoreWrites = []; // { id, isNew, payload }
  const nowIso = new Date().toISOString();

  editedRows.forEach((er, idx) => {
    const rIdx = er._rowIdx;
    const masterRow = masterRowsByIdx.get(rIdx) || {};
    const mappedPid = rowProductIds[rIdx] || '';
    const bcVal = String(er.barcode ?? masterRow.barcode ?? '').trim();
    const nmVal = String(er.name ?? masterRow.name ?? '').trim();
    if (!nmVal && !bcVal) return;

    const existing = (mappedPid && erpProductsById.get(mappedPid))
      || (bcVal && byBarcode.get(bcVal))
      || (nmVal && byName.get(nmVal))
      || null;
    const existingExt = existing ? getProductExtMeta(existing, metaMap) : {};

    const finalName = (nmVal || existing?.name || bcVal).slice(0, 200);
    const finalBarcode = (bcVal !== '' ? bcVal : (existing?.barcode || '')).slice(0, 100);
    const rawSup = er.supplier !== undefined ? String(er.supplier).trim()
      : (er.company !== undefined ? String(er.company).trim() : String(masterRow.supplier ?? existing?.supplier ?? '').trim());
    const finalSupplier = rawSup.slice(0, 150);
    const finalCompany = er.company !== undefined
      ? String(er.company).trim()
      : ((finalSupplier && finalSupplier !== '福利社' && finalSupplier !== '未指定') ? finalSupplier : (existingExt.company || ''));
    const finalCategory = String(er.category ?? masterRow.category ?? existing?.category ?? '未分類').trim().slice(0, 100) || '未分類';
    const rawCost = er.cost ?? masterRow.cost ?? existing?.cost ?? 0;
    const finalCost = Math.max(0, Math.min(100000000, Number(rawCost) || 0));
    const rawPrice = er.price ?? masterRow.price ?? existing?.price ?? 0;
    const finalPrice = Math.max(0, Math.min(100000000, Number(rawPrice) || 0));
    const rawStock = er.stock ?? masterRow.stock ?? existing?.stock ?? 0;
    const finalStock = Math.max(-1000000, Math.min(100000000, Number.isFinite(Number(rawStock)) ? Number(rawStock) : 0));
    const rawLow = er.lowStock ?? masterRow.lowStock ?? existing?.lowStock ?? 5;
    const finalLowStock = Math.max(0, Math.min(100000000, Number.isFinite(Number(rawLow)) ? Number(rawLow) : 5));
    const rawActive = er.active ?? masterRow.active;
    const finalActive = rawActive !== undefined && String(rawActive).trim() !== ''
      ? !/^(停用|false|0|no|否)$/i.test(String(rawActive).trim())
      : (existing ? existing.active !== false : true);

    const finalWeight = String(er.weight ?? masterRow.weight ?? existingExt.weight ?? '').trim();
    const finalUnit = String(er.unit ?? masterRow.unit ?? existingExt.unit ?? '包').trim() || '包';
    const finalVeget = String(er.veget ?? masterRow.veget ?? existingExt.veget ?? '全素').trim() || '全素';
    const finalValidDate = String(er.validDate ?? masterRow.validDate ?? existingExt.validDate ?? '').trim();
    const finalNote = String(er.note ?? masterRow.note ?? existingExt.note ?? '').trim();
    const finalPrint = Math.max(1, Number(er.print ?? masterRow.print ?? existingExt.print) || 1);

    let docId = existing?.id || mappedPid || '';
    const isNew = !existing;
    if (!docId && currentUser && canSyncErpProducts) {
      docId = doc(collection(db, 'products')).id;
    }
    if (docId) nextRowPids[idx + 1] = docId;

    const extRecord = {
      weight: finalWeight,
      unit: finalUnit,
      veget: finalVeget,
      validDate: finalValidDate,
      note: finalNote,
      company: finalCompany,
      print: finalPrint,
      updatedAt: nowIso
    };
    if (docId) metaMap[`id:${docId}`] = extRecord;
    if (finalBarcode) metaMap[`bc:${finalBarcode}`] = extRecord;
    if (finalName) metaMap[`nm:${finalName}`] = extRecord;

    const rowModel = {
      id: docId,
      company: finalCompany,
      supplier: finalSupplier,
      name: finalName,
      barcode: finalBarcode,
      category: finalCategory,
      cost: finalCost,
      price: finalPrice,
      stock: finalStock,
      lowStock: finalLowStock,
      active: finalActive,
      weight: finalWeight,
      unit: finalUnit,
      veget: finalVeget,
      validDate: finalValidDate,
      note: finalNote,
      print: finalPrint
    };
    mergedRows.push(rowModel);

    const changedInFirestore = isNew
      || existing.name !== finalName
      || (existing.barcode || '') !== finalBarcode
      || (existing.category || '') !== finalCategory
      || (existing.supplier || '') !== finalSupplier
      || Number(existing.cost || 0) !== finalCost
      || Number(existing.price || 0) !== finalPrice
      || Number(existing.stock || 0) !== finalStock
      || Number(existing.lowStock ?? 5) !== finalLowStock
      || (existing.active !== false) !== finalActive;

    if (changedInFirestore && docId && currentUser && canSyncErpProducts) {
      firestoreWrites.push({
        id: docId,
        base: displayedProducts.get(docId) || existing,
        payload: {
          barcode: finalBarcode,
          name: finalName,
          category: finalCategory,
          supplier: finalSupplier,
          cost: finalCost,
          price: finalPrice,
          stock: finalStock,
          lowStock: finalLowStock,
          active: finalActive
        }
      });
    }
  });

  // 1. 同步其餘兩個連動頁簽，確保「條碼標籤 / 貨價標籤 / 商品主檔」三頁簽完全一致
  saveRowPids(nextRowPids);
  try {
    localStorage.setItem(PRODUCT_LABEL_EXT_KEY, JSON.stringify(metaMap));
  } catch {}

  isApplyingRemoteSync = true;
  try {
    if (activeSheetId !== 'sheet_barcode') updateSheetRangeInPlace(wb, 'sheet_barcode', BARCODE_HEADERS, mergedRows.map(rowToBarcodeValues));
    if (activeSheetId !== 'sheet_shelf') updateSheetRangeInPlace(wb, 'sheet_shelf', SHELF_HEADERS, mergedRows.map(rowToShelfValues));
    if (activeSheetId !== 'sheet_products') updateSheetRangeInPlace(wb, 'sheet_products', MASTER_HEADERS, mergedRows.map(rowToMasterValues));
    const latestSnap = wb.save?.();
    if (latestSnap) await safeLocalSave(SHEETS_CACHE_KEY, JSON.stringify(latestSnap));
  } finally {
    setTimeout(() => { isApplyingRemoteSync = false; }, 100);
  }

  // 2. 寫回 Firestore products 集合（與進銷存管理雙向即時一致）
  if (firestoreWrites.length > 0 && currentUser && canSyncErpProducts && (!currentSmartFile || manual)) {
    setSyncBadge(`⏳ 正在寫入進銷存商品主檔（${firestoreWrites.length} 項變更）…`, 'busy');
    try {
      if (savingProducts) throw new Error('上次同步尚未完成，請稍後再同步');
      if (new Set(firestoreWrites.map(item => item.id)).size !== firestoreWrites.length) {
        throw new Error('商品重複，請先合併重複列');
      }
      const uid = currentUser.uid;
      savingProducts = true;
      try {
        const stockChanges = firestoreWrites.filter(it => it.base && it.payload.stock !== Number(it.base.stock || 0));
        if (stockChanges.length) {
          const preview = stockChanges.slice(0, 5).map(it => `${it.payload.name}：${it.base.stock || 0} → ${it.payload.stock}`).join('、');
          if (!await uiConfirm(`確認調整 ${stockChanges.length} 項庫存？${preview}`)) throw new Error('已取消庫存調整');
        }
        // Each adjustment reads the product before and after in Firestore rules.
        for (let i = 0; i < firestoreWrites.length; i += 6) {
          const chunk = firestoreWrites.slice(i, i + 6);
          const saved = await commitProducts(chunk, uid);
          saved.forEach(product => erpProductsById.set(product.id, product));
          for (const item of chunk) displayedProducts.set(item.id, { ...item.base, ...item.payload });
        }
      } finally {
        savingProducts = false;
      }
      erpProductsList = Array.from(erpProductsById.values());
      try { localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify(erpProductsList)); } catch {}
      broadcastProductsSync();
      if (pendingRemoteSync) resumePendingSync();
      const timeTxt = new Date().toTimeString().slice(0, 8);
      setSyncBadge(`✓ 已同步至進銷存（${firestoreWrites.length} 項更新 · ${timeTxt}）`, 'ok');
      if (manual) toast(`已成功同步 ${firestoreWrites.length} 項商品變更至進銷存商品主檔！`);
    } catch (err) {
      setSyncBadge(`⚠️ 同步進銷存失敗：${err?.message || err}`, 'warn');
      toast('同步中止，請核對已寫入項目：' + (err?.message || err));
      return false;
    }
  } else {
    broadcastProductsSync();
    const timeTxt = new Date().toTimeString().slice(0, 8);
    if (!currentUser) {
      setSyncBadge(`💾 已同步標籤欄位（登入管理／倉管帳號即可寫回雲端進銷存 · ${timeTxt}）`, 'warn');
      if (manual) toast('目前已更新本機與標籤欄位；請先登入管理員或倉管帳號以寫回雲端進銷存！');
    } else if (!canSyncErpProducts) {
      setSyncBadge(`🔒 唯讀權限：已同步標籤欄位（需倉管／管理員權限方可修改進銷存主檔）`, 'warn');
      if (manual) toast('目前帳號無庫存管理權限，已同步本機標籤欄位但未改動雲端進銷存主檔');
    } else if (!lastCollabPushFailed || manual) {
      setSyncBadge(`✓ 進銷存與試算表三頁簽已保持一致（${timeTxt}）`, 'ok');
      if (manual) toast('試算表與進銷存商品庫目前已完全一致！');
    }
  }
}

if ($('sh-sync-erp')) {
  $('sh-sync-erp').onclick = () => {
    syncActiveWorkbookToErp({ manual: true });
  };
}

$('sh-load-products').onclick = async () => {
  if (!univerAPI) return toast('試算表尚未就緒');
  try {
    const snap = await getDocs(collection(db, 'products'));
    const products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    erpProductsList = products;
    erpProductsById = new Map(products.map(p => [p.id, p]));
    try { localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify(products)); } catch {}
    currentSmartFile = null;
    setSheetRoomUrl('sheets_erp_main');
    switchSheetRoom('sheets_erp_main');
    syncCollabAuthContext();
    applyErpProductsToWorkbook(products, { forceReload: true, silent: false });
  } catch (err) {
    toast('匯入失敗（請確認已登入）：' + (err?.message || err));
  }
};

$('sh-send-labels').onclick = async () => {
  if (!canSyncErpProducts) return toast('僅管理員與倉管可拋轉標籤');
  const matrix = getActiveSheetMatrix();
  if (matrix.length < 2) return toast('工作表至少需要標題列與 1 筆資料');
  // 拋轉前先同步寫回進銷存與標籤擴充欄位，確保兩邊 100% 一致
  try {
    if (await syncActiveWorkbookToErp({ manual: false }) === false) return;
  } catch (err) { return toast(err.message); }
  const freshMatrix = getActiveSheetMatrix();
  const headers = freshMatrix[0].map(h => COL_ALIAS[h.trim().toLowerCase()] || COL_ALIAS[h.trim()] || h.trim());
  const items = [];
  for (let i = 1; i < freshMatrix.length; i++) {
    const row = freshMatrix[i];
    const obj = {};
    headers.forEach((k, c) => {
      if (k) obj[k] = row[c] ?? '';
    });
    if (!obj.name && !obj.barcode) continue;
    const sup = String(obj.supplier || obj.company || '').trim();
    const comp = obj.company !== undefined
      ? String(obj.company).trim()
      : ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '');
    items.push({
      company: comp,
      supplier: sup,
      name: obj.name || '',
      barcode: obj.barcode || '',
      price: obj.price ?? '',
      weight: obj.weight || '',
      unit: obj.unit || '',
      veget: obj.veget || '全素',
      validDate: obj.validDate || '',
      note: obj.note || obj['備註'] || obj['第3行'] || '',
      category: obj.category || '',
      qty: Math.max(1, Number(obj.print) || 1),
      print: Math.max(1, Number(obj.print) || 1)
    });
  }
  if (!items.length) return toast('沒有找到有效商品列（請確認第一列為「品名」「條碼」「售價」等標題）');
  const activeSheetName = univerAPI?.getActiveWorkbook?.()?.getActiveSheet?.()?.getSheetName?.() || '';
  const isShelfTab = activeSheetName.includes('貨價') || activeSheetName.includes('貨架');
  localStorage.setItem(HANDOFF_KEY, JSON.stringify({
    title: `試算表「${activeSheetName || '標籤'}」拋轉 (${items.length} 筆)`,
    presetKey: isShelfTab ? 'shelf_small' : '',
    items,
    createdAt: new Date().toISOString()
  }));
  startNavProgress();
  window.location.href = '/labels';
};

if ($('sh-export-xlsx')) {
  $('sh-export-xlsx').onclick = async () => {
    if (!canSyncErpProducts) return toast('僅管理員與倉管可匯出或下載');
    const matrix = getActiveSheetMatrix();
    if (!matrix.length) return toast('目前工作表沒有資料');
    try {
      await downloadMatrixAsXlsx(`崇元試算表_${getTaipeiDateISO()}.xlsx`, matrix, '工作表1');
      toast('已匯出原生 Excel (.xlsx) 檔案！');
    } catch (err) {
      toast('匯出 .xlsx 失敗：' + (err?.message || err));
    }
  };
}

if ($('sh-upload-gsheets')) {
  $('sh-upload-gsheets').onclick = async () => {
    if (!canSyncErpProducts) return toast('僅管理員與倉管可匯出或上傳');
    const matrix = getActiveSheetMatrix();
    if (!matrix.length) return toast('目前工作表沒有資料');
    try {
      const blob = await buildXlsxBlob(matrix, '工作表1');
      toast('正在開啟 Google 授權並上傳至 Google Sheets…');
      const res = await uploadToGoogleDriveAndOpen({
        blob,
        name: `崇元試算表_${getTaipeiDateISO()}.xlsx`,
        targetMimeType: 'application/vnd.google-apps.spreadsheet',
        GoogleAuthProvider,
        signInWithPopup,
        auth
      });
      toast(`已建立 Google Sheets：「${res.name}」`);
    } catch (err) {
      toast(err?.message || String(err));
    }
  };
}

const initialSheetRoom = (() => {
  try {
    const q = new URLSearchParams(window.location.search).get('sheet');
    return (q && /^(sheets_erp_main|sheet_[a-zA-Z0-9_-]{1,70})$/.test(q)) ? q : 'sheets_erp_main';
  } catch {
    return 'sheets_erp_main';
  }
})();

collab = createCollabController({
  kind: 'sheet',
  initialRoomId: initialSheetRoom,
  overlayHostEl: document.querySelector('.sh-touch-wrap'),
  barEl: $('sh-collab-bar'),
  getCellOverlayRect,
  onJumpToPeer: handleJumpToPeer,
  onConflict: message => { setSyncBadge(message, 'warn'); toast(message); },
  onRemoteSnapshot: applyRemoteWorkbookSnapshot
});

function updateShAuthGate(mode, email = '') {
  const app = $('sh-app');
  const gate = $('sh-auth-gate');
  const icon = $('sh-auth-icon');
  const title = $('sh-auth-title');
  const desc = $('sh-auth-desc');
  const loginBtn = $('sh-auth-login-btn');
  const switchBtn = $('sh-auth-switch-btn');
  if (!gate || !app) return;
  if (mode === 'open' || mode === 'readonly') {
    gate.classList.add('hidden');
    app.classList.remove('is-locked');
    app.classList.toggle('is-readonly', mode === 'readonly');
    return;
  }
  gate.classList.remove('hidden');
  app.classList.add('is-locked');
  app.classList.remove('is-readonly');
  if (mode === 'pending') {
    if (icon) icon.textContent = '⏳';
    if (title) title.textContent = '帳號待管理員審核開通';
    if (desc) desc.textContent = `${email ? `${email} ` : ''}尚未開通權限，核准後即可檢視與編輯試算表。`;
    if (loginBtn) loginBtn.style.display = 'none';
    if (switchBtn) switchBtn.style.display = '';
  } else if (mode === 'forbidden') {
    if (icon) icon.textContent = '🚫';
    if (title) title.textContent = '無權限存取試算表與資料庫';
    if (desc) desc.textContent = `${email ? `${email} ` : ''}僅限「管理員／倉管」編輯與匯出（會計僅可檢視）；如需使用請聯絡管理員開通權限。`;
    if (loginBtn) loginBtn.style.display = 'none';
    if (switchBtn) switchBtn.style.display = '';
  } else {
    if (icon) icon.textContent = '🔒';
    if (title) title.textContent = '請先登入崇元福利社智慧核';
    if (desc) desc.textContent = '未登入無法檢視或編輯試算表內容。請使用 Google 帳號登入。';
    if (loginBtn) loginBtn.style.display = '';
    if (switchBtn) switchBtn.style.display = 'none';
  }
}

$('sh-auth-login-btn')?.addEventListener('click', async () => {
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    toast('登入失敗：' + (err?.message || err));
  }
});
$('sh-auth-switch-btn')?.addEventListener('click', async () => {
  try {
    await auth.signOut();
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    toast('切換帳號失敗：' + (err?.message || err));
  }
});

let unsubProductsSnap = null;
onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (unsubProductsSnap) {
    try { unsubProductsSnap(); } catch {}
    unsubProductsSnap = null;
  }
  const lbl = $('sh-user-label');
  if (!user) {
    canSyncErpProducts = false;
    currentUserProfile = null;
    currentUserApproved = false;
    currentUserIsAdmin = false;
    syncCollabAuthContext();
    updateShAuthGate('guest');
    if (lbl) lbl.textContent = '未登入';
    setSyncBadge('⚠ 尚未登入（登入後自動與進銷存商品主檔雙向同步）', 'warn');
    return;
  }

  const isBoot = Boolean(user.email && BOOTSTRAP_ADMIN_EMAILS.includes(user.email.toLowerCase()) && user.emailVerified);
  let profile = { role: isBoot ? 'admin' : 'staff', roles: [isBoot ? 'admin' : 'staff'], status: isBoot ? 'approved' : 'pending', active: isBoot };
  try {
    const uSnap = await getDoc(doc(db, 'users', user.uid));
    if (uSnap.exists()) profile = uSnap.data();
    if (isBoot) {
      profile.role = 'admin';
      profile.roles = Array.from(new Set(['admin', ...(Array.isArray(profile.roles) ? profile.roles : [])]));
      profile.status = 'approved';
      profile.active = true;
    }
  } catch {}

  currentUserProfile = profile;
  const approved = isBoot || (profile.status === 'approved' && profile.active === true);
  currentUserApproved = approved;
  const acc = computeEffectiveAccess(profile);
  currentUserIsAdmin = Boolean(acc.isAdmin);

  if (!approved) {
    canSyncErpProducts = false;
    syncCollabAuthContext();
    updateShAuthGate('pending', user.email || '');
    if (lbl) lbl.textContent = `${user.email || '帳號'}（待審核）`;
    setSyncBadge('⚠ 帳號待管理員審核開通', 'warn');
    return;
  }

  const canViewWorkspace = Boolean(acc.canManageStock || acc.canAuditFinance);
  if (!canViewWorkspace) {
    canSyncErpProducts = false;
    syncCollabAuthContext();
    updateShAuthGate('forbidden', user.email || '');
    if (lbl) lbl.textContent = `${user.email || '帳號'}（無權限）`;
    setSyncBadge('唯讀', 'warn');
    return;
  }

  canSyncErpProducts = Boolean(acc.canManageStock);
  updateShAuthGate(canSyncErpProducts ? 'open' : 'readonly');
  if (lbl) lbl.textContent = `${profile.displayName || user.displayName || user.email || '已登入'}${canSyncErpProducts ? '（編輯）' : '（唯讀）'}`;
  syncCollabAuthContext();

  // 若網址指定雲端共用試算表（?sheet=sheet_...），自動載入該雲端活頁簿共同編輯
  if (initialSheetRoom && initialSheetRoom !== 'sheets_erp_main' && !currentSmartFile) {
    try {
      const cSnap = await getDoc(doc(db, 'collab_docs', initialSheetRoom));
      if (cSnap.exists()) {
        const cData = cSnap.data() || {};
        if (cData.snapshotJson) {
          const parsed = JSON.parse(cData.snapshotJson);
          const cleanId = initialSheetRoom.replace(/^sheet_/, '');
          currentSmartFile = { id: cleanId, name: cData.title || parsed.name || '共用試算表', ext: cData.ext || 'xlsx' };
          syncCollabAuthContext();
          isApplyingRemoteSync = true;
          try {
            initUniver(parsed, { silentToast: true });
          } finally {
            setTimeout(() => { isApplyingRemoteSync = false; }, 160);
          }
          setSyncBadge(`✓ 已載入雲端共用試算表「${currentSmartFile.name}」`, 'ok');
        }
      }
    } catch {}
  }

  unsubProductsSnap = onSnapshot(collection(db, 'products'), snap => {
    const products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    erpProductsList = products;
    erpProductsById = new Map(products.map(p => [p.id, p]));
    try { localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify(products)); } catch {}
    if (!currentSmartFile) {
      applyErpProductsToWorkbook(products, { forceReload: false, silent: true });
    }
  }, err => {
    console.warn('[sheets-app] products onSnapshot error:', err);
  });
});

window.addEventListener('storage', e => {
  if ((e.key === PRODUCT_LABEL_EXT_KEY || e.key === PRODUCTS_CACHE_KEY) && !isApplyingRemoteSync && !currentSmartFile) {
    if (e.key === PRODUCTS_CACHE_KEY) {
      try {
        const parsed = e.newValue ? JSON.parse(e.newValue) : [];
        if (Array.isArray(parsed)) {
          erpProductsList = parsed;
          erpProductsById = new Map(parsed.map(p => [p.id, p]));
        }
      } catch {}
    }
    applyErpProductsToWorkbook(erpProductsList, { forceReload: false, silent: true });
  }
});
try {
  if (typeof BroadcastChannel !== 'undefined') {
    const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
    bc.onmessage = msg => {
      if (msg?.data?.source === 'sheets') return;
      if (!isApplyingRemoteSync && !currentSmartFile) {
        try {
          const raw = localStorage.getItem(PRODUCTS_CACHE_KEY);
          if (raw !== null) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              erpProductsList = parsed;
              erpProductsById = new Map(parsed.map(p => [p.id, p]));
            }
          }
        } catch {}
        applyErpProductsToWorkbook(erpProductsList, { forceReload: false, silent: true });
      }
    };
  }
} catch {}

// 初始化 Univer（優先載入進銷存商品暖快取，含 0 筆空狀態；從未有快取時才讀暫存或範例）
(async () => {
  try {
    const rawWarm = localStorage.getItem(PRODUCTS_CACHE_KEY);
    if (rawWarm !== null) {
      const warmProds = JSON.parse(rawWarm);
      if (Array.isArray(warmProds)) {
        erpProductsList = warmProds;
        erpProductsById = new Map(warmProds.map(p => [p.id, p]));
        const { rows, nextPids } = convertErpProductsToRows(warmProds);
        saveRowPids(nextPids);
        displayedProducts = new Map(erpProductsById);
        lastAppliedErpDigest = computeProductsDigest(warmProds);
        initUniver(buildInitialWorkbookData(rows));
        setSyncBadge(
          warmProds.length
            ? `🟢 已載入進銷存商品主檔（共 ${warmProds.length} 項商品）`
            : '🟢 進銷存商品庫目前為空（已保留欄位表頭，可直接輸入新增）',
          'ok'
        );
        return;
      }
    }
    const cached = await safeLocalLoad(SHEETS_CACHE_KEY);
    initUniver(cached ? JSON.parse(cached) : null);
  } catch {
    initUniver(null);
  }
})();

// 手機版強化觸控與防鍵盤誤觸（單指拖動＋慣性、雙指縮放平移、長按/雙擊編輯）
reapplyKeyboardLockFn = attachUniverTouchController({
  containerSelector: '#univer-container',
  shield: $('sh-touch-shield'),
  modeBtn: $('sh-mobile-mode-btn'),
  toast,
  targetLabel: '儲存格'
});

// 匯入 / 匯出 / 進階工具 下拉選單控制（採用 fixed 定位避免手機橫向捲動容器裁切）
(() => {
  const pairs = [
    { btn: $('sh-dd-file-btn'), menu: $('sh-dd-file-menu') },
    { btn: $('sh-dd-import-btn'), menu: $('sh-dd-import-menu') },
    { btn: $('sh-dd-export-btn'), menu: $('sh-dd-export-menu') },
    { btn: $('sh-dd-tools-btn'), menu: $('sh-dd-tools-menu') }
  ].filter(p => p.btn && p.menu);

  function closeAll() {
    pairs.forEach(({ btn, menu }) => {
      menu.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function openMenu(btn, menu) {
    closeAll();
    const rect = btn.getBoundingClientRect();
    menu.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    const menuW = menu.offsetWidth || 220;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
  }

  pairs.forEach(({ btn, menu }) => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (menu.classList.contains('open')) closeAll();
      else openMenu(btn, menu);
    });
    menu.querySelectorAll('.sh-dd-item').forEach(item => {
      item.addEventListener('click', () => closeAll());
    });
  });

  document.addEventListener('click', e => {
    if (!e.target.closest?.('.sh-dd')) closeAll();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeAll();
  });
  window.addEventListener('resize', closeAll);
  document.querySelector('.sh-actions')?.addEventListener('scroll', closeAll, { passive: true });
})();

// ---------------- Univer v1.7.0 開源擴充工具快捷操作 ----------------
if ($('sh-tool-find')) {
  $('sh-tool-find').onclick = async () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    try {
      await univerAPI.executeCommand?.('ui.operation.open-replace-dialog');
    } catch {
      try { await univerAPI.executeCommand?.('ui.operation.open-find-dialog'); } catch {}
    }
  };
}

if ($('sh-tool-crosshair')) {
  $('sh-tool-crosshair').onclick = () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    crosshairEnabled = !crosshairEnabled;
    try {
      localStorage.setItem('fycd_sheets_crosshair', crosshairEnabled ? '1' : '0');
      univerAPI.setCrosshairHighlightEnabled?.(crosshairEnabled);
    } catch {}
    syncCrosshairMenuLabel();
    toast(crosshairEnabled ? '🎯 已開啟十字對帳光標（點選儲存格時高亮整列與整欄）' : '已關閉十字對帳光標');
  };
}

if ($('sh-tool-filter')) {
  $('sh-tool-filter').onclick = () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    try {
      const wb = univerAPI.getActiveWorkbook?.();
      const fSheet = wb?.getActiveSheet?.();
      if (!fSheet) return;
      const curFilter = fSheet.getFilter?.();
      if (curFilter) {
        curFilter.remove?.();
        toast('已移除目前頁簽的表頭篩選器');
      } else {
        applySmartErpSheetEnhancements({ onlyActive: true, enableFilter: true, enableDv: false, enableCf: false });
        toast('🔽 已於目前頁簽表頭開啟下拉篩選器！');
      }
    } catch (err) {
      toast('切換篩選器失敗：' + (err?.message || err));
    }
  };
}

if ($('sh-tool-dv')) {
  $('sh-tool-dv').onclick = () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    const { dvCount } = applySmartErpSheetEnhancements({ onlyActive: false, enableFilter: false, enableDv: true, enableCf: false });
    toast(dvCount ? `📋 已於 ${dvCount} 個欄位（素別／單位／啟用狀態）掛載下拉選單驗證！` : '目前工作表未偵測到「素別／單位／啟用」表頭，亦可使用工具列「資料驗證」自訂範圍');
  };
}

if ($('sh-tool-cf')) {
  $('sh-tool-cf').onclick = () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    const { cfCount } = applySmartErpSheetEnhancements({ onlyActive: false, enableFilter: false, enableDv: false, enableCf: true, forceCf: true });
    toast(cfCount ? '🚨 已為「庫存 ≤ 5」套用自動紅底粗體警示！' : '未偵測到「庫存」欄位，可先切至「📦 商品主檔」頁簽或由上方工具列設定條件式格式');
  };
}

if ($('sh-tool-image') && $('sh-image-input')) {
  $('sh-tool-image').onclick = () => {
    $('sh-image-input').value = '';
    $('sh-image-input').click();
  };
  $('sh-image-input').onchange = e => {
    const file = e.target.files?.[0];
    if (!file || !univerAPI) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const wb = univerAPI.getActiveWorkbook?.();
        const fSheet = wb?.getActiveSheet?.();
        if (!fSheet) return;
        const activeRange = fSheet.getActiveRange?.();
        const col = activeRange?.getColumn?.() ?? 1;
        const row = activeRange?.getRow?.() ?? 1;
        await fSheet.insertImage?.(dataUrl, col, row, 0, 0);
        toast(`🖼 已插入圖片「${file.name}」（可拖移與縮放）！`);
      } catch (err) {
        toast('插入圖片失敗：' + (err?.message || err));
      }
    };
    reader.readAsDataURL(file);
  };
}

if ($('sh-tool-watermark')) {
  $('sh-tool-watermark').onclick = () => {
    if (!univerAPI) return toast('試算表尚未就緒');
    watermarkEnabled = !watermarkEnabled;
    try {
      if (watermarkEnabled) {
        const tEnum = univerAPI.Enum?.IWatermarkTypeEnum?.Text ?? 'Text';
        univerAPI.addWatermark?.(tEnum, {
          content: '崇元福利社智慧核',
          fontSize: 16,
          color: 'rgba(15, 23, 42, 0.08)',
          rotate: -24,
          repeat: true,
          spacingX: 180,
          spacingY: 110
        });
        toast('💧 已開啟「崇元福利社智慧核」背景浮水印');
      } else {
        univerAPI.deleteWatermark?.();
        toast('已關閉背景浮水印');
      }
    } catch (err) {
      watermarkEnabled = !watermarkEnabled;
      toast('浮水印切換失敗：' + (err?.message || err));
    }
    syncWatermarkMenuLabel();
  };
}



// 重置預設三頁簽（🏷 條碼標籤 + 💲 貨價標籤 + 📦 商品主檔）
if ($('sh-reset-tabs')) {
  $('sh-reset-tabs').onclick = async () => {
    if (!await uiConfirm('確定要重置為預設三頁簽（🏷 條碼標籤、💲 貨價標籤、📦 商品主檔）嗎？')) return;
    currentSmartFile = null;
    setSheetRoomUrl('sheets_erp_main');
    switchSheetRoom('sheets_erp_main');
    syncCollabAuthContext();
    if (currentUser || localStorage.getItem(PRODUCTS_CACHE_KEY) !== null) {
      const { rows, nextPids } = convertErpProductsToRows(erpProductsList);
      saveRowPids(nextPids);
      lastAppliedErpDigest = computeProductsDigest(erpProductsList);
      initUniver(buildInitialWorkbookData(rows));
    } else {
      initUniver(buildInitialWorkbookData());
    }
  };
}

// ---------------- 智慧核檔案庫（存檔 / 另存新檔 / 開啟舊檔，支援所有副檔名與多儲存位置） ----------------
async function loadSmartCoreFiles() {
  try {
    const raw = await safeLocalLoad(SMARTCORE_FILES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function saveSmartCoreFiles(list) {
  await safeLocalSave(SMARTCORE_FILES_KEY, JSON.stringify(list));
}

function buildBlobForFormat(ext, matrix, snap) {
  const cleanExt = String(ext || 'xlsx').replace(/^\./, '').toLowerCase();
  if (cleanExt === 'json') {
    return new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json;charset=utf-8;' });
  }
  if (cleanExt === 'csv') {
    const csv = matrix.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    return new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  }
  if (cleanExt === 'tsv' || cleanExt === 'txt') {
    const tsv = matrix.map(r => r.map(v => String(v).replace(/\t|\n/g, ' ')).join('\t')).join('\n');
    return new Blob(['\uFEFF' + tsv], { type: 'text/plain;charset=utf-8;' });
  }
  if (cleanExt === 'html' || cleanExt === 'htm') {
    const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const rowsHtml = matrix.map((r, i) => `<tr>${r.map(v => i === 0 ? `<th>${esc(v)}</th>` : `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
    const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(snap?.name || '試算表')}</title><style>table{border-collapse:collapse;font-family:sans-serif}th,td{border:1px solid #cbd5e1;padding:6px 10px}th{background:#162847;color:#fff}</style></head><body><table>${rowsHtml}</table></body></html>`;
    return new Blob([html], { type: 'text/html;charset=utf-8;' });
  }
  return null;
}

async function performSave({ fileName, ext, loc, asNew = false }) {
  if (!univerAPI) return toast('試算表尚未就緒');
  const wb = univerAPI.getActiveWorkbook();
  const snap = wb?.save?.();
  if (!snap) return toast('無法讀取目前工作簿');
  const cleanName = String(fileName || `崇元試算表_${getTaipeiDateISO()}`).trim() || `崇元試算表_${getTaipeiDateISO()}`;
  const cleanExt = String(ext || 'xlsx').replace(/^\./, '').trim().toLowerCase() || 'xlsx';
  snap.name = cleanName;

  if (loc === 'smartcore') {
    const list = await loadSmartCoreFiles();
    const sheetNames = (snap.sheetOrder || []).map(id => snap.sheets?.[id]?.name).filter(Boolean);
    const now = new Date().toISOString();
    let targetId = (!asNew && currentSmartFile?.id) ? currentSmartFile.id : ('sc_sh_' + Date.now());
    const idx = list.findIndex(f => f.id === targetId);
    if (!asNew && idx >= 0) {
      list[idx] = { ...list[idx], name: cleanName, ext: cleanExt, sheetNames, updatedAt: now, snapshot: snap };
    } else {
      list.unshift({ id: targetId, name: cleanName, ext: cleanExt, sheetNames, updatedAt: now, snapshot: snap });
    }
    await saveSmartCoreFiles(list);
    currentSmartFile = { id: targetId, name: cleanName, ext: cleanExt };
    const nextRoomId = `sheet_${targetId}`;
    setSheetRoomUrl(nextRoomId);
    switchSheetRoom(nextRoomId);
    syncCollabAuthContext();
    let cloudMsg = '';
    if (currentUser && currentUserApproved && collab) {
      try {
        const res = await collab.pushSnapshot(snap, { title: cleanName, ext: cleanExt, sheetNames });
        if (res === 'ok') cloudMsg = '（已同步至雲端，其他電腦可開啟共同編輯）';
        else if (res === 'too_large') cloudMsg = '（檔案含大型圖片超過 900KB，僅存於本機）';
      } catch (err) {
        cloudMsg = '（雲端儲存失敗，僅存於本機）';
      }
    }
    updateCurFileBadge();
    toast(`已儲存「${cleanName}.${cleanExt}」至智慧核${cloudMsg}！`);
    return;
  }

  const matrix = getActiveSheetMatrix();
  if (loc === 'local') {
    if (cleanExt === 'xlsx' || cleanExt === 'ods' || cleanExt === 'xls') {
      if (!matrix.length) return toast('目前工作表沒有資料');
      const blob = await buildXlsxBlob(matrix, wb.getActiveSheet?.()?.getSheetName?.() || '工作表1');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${cleanName}.${cleanExt}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      toast(`已下載「${cleanName}.${cleanExt}」至本機電腦！`);
      return;
    }
    const customBlob = buildBlobForFormat(cleanExt, matrix, snap) || new Blob([JSON.stringify(snap, null, 2)], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(customBlob);
    a.download = `${cleanName}.${cleanExt}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast(`已下載「${cleanName}.${cleanExt}」至本機電腦！`);
    return;
  }

  if (loc === 'gdrive') {
    if (!matrix.length) return toast('目前工作表沒有資料');
    const blob = buildBlobForFormat(cleanExt, matrix, snap) || await buildXlsxBlob(matrix, wb.getActiveSheet?.()?.getSheetName?.() || '工作表1');
    toast('正在開啟 Google 授權並上傳至 Google 雲端…');
    const res = await uploadToGoogleDriveAndOpen({
      blob,
      name: `${cleanName}.${cleanExt === 'json' ? 'xlsx' : cleanExt}`,
      targetMimeType: 'application/vnd.google-apps.spreadsheet',
      GoogleAuthProvider,
      signInWithPopup,
      auth
    });
    toast(`已上傳至 Google 雲端：「${res.name}」`);
  }
}

function openSaveModal(asNew = false) {
  const modal = $('sh-save-modal');
  if (!modal) return;
  modal.dataset.asNew = asNew ? '1' : '0';
  if ($('sh-save-modal-title')) $('sh-save-modal-title').textContent = asNew ? '📑 另存新檔' : '💾 存檔';
  const defName = currentSmartFile?.name || `崇元標籤工作簿_${getTaipeiDateISO()}`;
  if ($('sh-save-name')) $('sh-save-name').value = defName;
  const extSel = $('sh-save-ext');
  const customWrap = $('sh-save-ext-custom-wrap');
  const curExt = currentSmartFile?.ext || 'xlsx';
  if (extSel) {
    const hasOpt = Array.from(extSel.options).some(o => o.value === curExt);
    extSel.value = hasOpt ? curExt : '__custom__';
    if (!hasOpt && $('sh-save-ext-custom')) $('sh-save-ext-custom').value = curExt;
    if (customWrap) customWrap.style.display = extSel.value === '__custom__' ? 'block' : 'none';
  }
  modal.style.display = 'flex';
  setTimeout(() => $('sh-save-name')?.focus(), 20);
}

(() => {
  const modal = $('sh-save-modal');
  if (!modal) return;
  const close = () => { modal.style.display = 'none'; };
  $('sh-save-modal-x')?.addEventListener('click', close);
  $('sh-save-modal-cancel')?.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  $('sh-save-ext')?.addEventListener('change', e => {
    if ($('sh-save-ext-custom-wrap')) {
      $('sh-save-ext-custom-wrap').style.display = e.target.value === '__custom__' ? 'block' : 'none';
    }
  });
  $('sh-save-modal-ok')?.addEventListener('click', async () => {
    const fileName = $('sh-save-name')?.value?.trim() || `崇元試算表_${getTaipeiDateISO()}`;
    const extSel = $('sh-save-ext')?.value || 'xlsx';
    const ext = extSel === '__custom__' ? ($('sh-save-ext-custom')?.value?.trim() || 'xlsx') : extSel;
    const loc = document.querySelector('input[name="sh-save-loc"]:checked')?.value || 'smartcore';
    const asNew = modal.dataset.asNew === '1';
    close();
    try {
      await performSave({ fileName, ext, loc, asNew });
    } catch (err) {
      toast('儲存失敗：' + (err?.message || err));
    }
  });
})();

if ($('sh-save-file')) {
  $('sh-save-file').onclick = async () => {
    if (!canSyncErpProducts) return toast('僅管理員與倉管可存檔');
    if (currentSmartFile?.id) {
      try {
        await performSave({ fileName: currentSmartFile.name, ext: currentSmartFile.ext, loc: 'smartcore', asNew: false });
      } catch (err) {
        toast('存檔失敗：' + (err?.message || err));
      }
    } else {
      openSaveModal(false);
    }
  };
}
if ($('sh-save-as-file')) {
  $('sh-save-as-file').onclick = () => { if (!canSyncErpProducts) return toast('僅管理員與倉管可另存新檔'); openSaveModal(true); };
}
if ($('sh-export-smartcore')) {
  $('sh-export-smartcore').onclick = () => { if (!canSyncErpProducts) return toast('僅管理員與倉管可儲存或匯出'); openSaveModal(false); };
}

async function renderSmartCoreFileList() {
  const listEl = $('sh-smartcore-file-list');
  if (!listEl) return;
  const localFiles = await loadSmartCoreFiles();
  const merged = new Map();
  localFiles.forEach(f => {
    if (!f?.id) return;
    merged.set(f.id, { ...f, source: 'local', roomId: `sheet_${f.id}` });
  });

  if (currentUser && currentUserApproved) {
    try {
      const q = query(collection(db, 'collab_docs'), where('kind', '==', 'sheet'), limit(40));
      const snap = await getDocs(q);
      snap.docs.forEach(d => {
        if (d.id === 'sheets_erp_main') return;
        const data = d.data() || {};
        const shortId = d.id.replace(/^sheet_/, '');
        let parsedSnap = null;
        try { if (data.snapshotJson) parsedSnap = JSON.parse(data.snapshotJson); } catch {}
        const prev = merged.get(shortId);
        const cloudIso = typeof data.updatedAt?.toDate === 'function'
          ? data.updatedAt.toDate().toISOString()
          : String(data.updatedAt || '');
        merged.set(shortId, {
          id: shortId,
          roomId: d.id,
          name: data.title || prev?.name || shortId,
          ext: data.ext || prev?.ext || 'xlsx',
          sheetNames: Array.isArray(data.sheetNames) ? data.sheetNames : (prev?.sheetNames || []),
          updatedAt: cloudIso || prev?.updatedAt || '',
          updatedByName: data.updatedByName || '',
          createdBy: data.createdBy || '',
          snapshot: parsedSnap || prev?.snapshot || null,
          source: 'cloud'
        });
      });
    } catch (err) {
      console.warn('[sheets-app] load cloud sheets warning:', err);
    }
  }

  const files = Array.from(merged.values()).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  if (!files.length) {
    listEl.innerHTML = '<div style="padding:14px;text-align:center;color:#64748b;font-size:12.5px;background:#f8fafc;border-radius:8px;">尚無儲存於智慧核的檔案，可按「📁 檔案 → 💾 存檔」建立。</div>';
    return;
  }

  listEl.innerHTML = '';
  files.forEach(f => {
    const isoStr = typeof f.updatedAt?.toDate === 'function' ? f.updatedAt.toDate().toISOString() : String(f.updatedAt || '');
    const dt = isoStr.slice(0, 16).replace('T', ' ');
    const tabs = (f.sheetNames || []).join('、') || '試算表';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;';
    const info = document.createElement('div');
    info.style.cssText = 'min-width:0;flex:1;';
    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-size:13px;font-weight:800;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    titleEl.textContent = `${f.source === 'cloud' ? '☁ ' : '📄 '}${f.name}.${f.ext || 'xlsx'}`;
    const metaEl = document.createElement('div');
    metaEl.style.cssText = 'font-size:11px;color:#64748b;';
    metaEl.textContent = `${f.source === 'cloud' ? '雲端共同編輯 · ' : '本機檔案 · '}頁簽：${tabs} · 更新：${dt}${f.updatedByName ? ` (${f.updatedByName})` : ''}`;
    info.append(titleEl, metaEl);

    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:5px;flex-shrink:0;';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'sh-btn sh-btn-primary';
    openBtn.textContent = '開啟';
    openBtn.onclick = () => {
      if (!f.snapshot) return toast('無法讀取此檔案內容');
      currentSmartFile = { id: f.id, name: f.name, ext: f.ext || 'xlsx' };
      const rId = f.roomId || `sheet_${f.id}`;
      setSheetRoomUrl(rId);
      switchSheetRoom(rId);
      syncCollabAuthContext();
      initUniver(f.snapshot);
      $('sh-open-modal').style.display = 'none';
      toast(`已開啟「${f.name}.${f.ext || 'xlsx'}」${f.source === 'cloud' ? '（雲端共同編輯中）' : ''}！`);
    };
    btns.appendChild(openBtn);

    const canDel = f.source === 'local' || currentUserIsAdmin || (f.createdBy && f.createdBy === currentUser?.uid);
    if (canDel) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'sh-btn';
      delBtn.style.color = '#dc2626';
      delBtn.textContent = '刪除';
      delBtn.onclick = async () => {
        if (!await uiConfirm(`確定要從智慧核刪除「${f.name}.${f.ext || 'xlsx'}」嗎？`, { danger: true, okText: '刪除' })) return;
        const nextLocal = localFiles.filter(x => x.id !== f.id);
        await saveSmartCoreFiles(nextLocal);
        if (f.source === 'cloud' && currentUser && currentUserApproved) {
          try { await deleteDoc(doc(db, 'collab_docs', f.roomId || `sheet_${f.id}`)); } catch {}
        }
        if (currentSmartFile?.id === f.id) {
          currentSmartFile = null;
          setSheetRoomUrl('sheets_erp_main');
          switchSheetRoom('sheets_erp_main');
          syncCollabAuthContext();
          updateCurFileBadge();
        }
        renderSmartCoreFileList();
      };
      btns.appendChild(delBtn);
    }

    row.append(info, btns);
    listEl.appendChild(row);
  });
}

if ($('sh-open-file-dlg')) {
  $('sh-open-file-dlg').onclick = () => {
    renderSmartCoreFileList();
    if ($('sh-open-modal')) $('sh-open-modal').style.display = 'flex';
  };
}
(() => {
  const modal = $('sh-open-modal');
  if (!modal) return;
  const close = () => { modal.style.display = 'none'; };
  $('sh-open-modal-x')?.addEventListener('click', close);
  $('sh-open-modal-close')?.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  $('sh-open-from-pc')?.addEventListener('click', () => {
    close();
    $('sh-import-file')?.click();
  });
  $('sh-open-from-cache')?.addEventListener('click', () => {
    close();
    $('sh-load-local')?.click();
  });
})();
