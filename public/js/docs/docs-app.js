// 崇元福利社智慧核 — Univer Docs v1.7.0 完整開源文件工作區 (/docs)
// 內建圖片圖文混排、超連結、尋找取代、自動目錄大綱 (TOC)、段落批註留言、Word 表格編輯與浮水印，與 POS 首頁及 /labels 完全隔離。
import { createFullDocsUniver } from '../../vendor/univer/univer-docs-full.js?v=1.33.7';
import { auth, db, onAuthStateChanged, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where, limit, serverTimestamp, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.33.7';
import { BOOTSTRAP_ADMIN_EMAILS, computeEffectiveAccess } from '../config.js?v=1.33.7';
import { getTaipeiDateISO, uiConfirm, uiPrompt, safeLocalSave, safeLocalLoad } from '../utils.js?v=1.33.7';
import { buildDocumentDocxBlob, triggerBlobDownload } from '../labels/docx-export.js?v=1.33.7';
import { extractDocxParagraphs } from '../labels/docx-parser.js?v=1.33.7';
import { uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.33.7';
import { attachUniverTouchController } from '../office-touch.js?v=1.33.7';
import { createCollabController } from '../collab-engine.js?v=1.33.7';
import { initPWA } from '../pwa.js?v=1.33.7';

initPWA();

const DOCS_CACHE_KEY = 'fycd_univer_doc_v1';
const $ = id => document.getElementById(id);
let univerDocInstance = null;
let univerAPI = null;
let docCmdDisposable = null;
let toastTimer = null;
let reapplyKeyboardLockFn = null;
let docWatermarkEnabled = false;

// 即時共同編輯狀態
const initialDocRoom = (() => {
  try {
    const q = new URLSearchParams(window.location.search).get('doc');
    return (q && /^(docs_default|doc_[a-zA-Z0-9_-]{1,70})$/.test(q)) ? q : 'docs_default';
  } catch {
    return 'docs_default';
  }
})();
let activeDocRoomId = initialDocRoom;
let currentDocTitle = '崇元福利社共用公告';
let currentUser = null;
let currentUserApproved = false;
let currentUserCanEditDocs = false;
let currentUserIsAdmin = false;
let isApplyingRemoteDoc = false;
let lastLocalDocEditAt = 0;
let lastDocSnapshotDigest = '';
let localDocPushTimer = 0;
let docIdleEditingTimer = 0;
let pendingRemoteDoc = null;
let pendingRemoteDocTimer = 0;
let collab = null;

function toast(msg) {
  const el = $('doc-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function normalizeDocSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return snap;
  snap.tableSource = snap.tableSource || {};
  snap.drawings = snap.drawings || {};
  snap.drawingsOrder = Array.isArray(snap.drawingsOrder) ? snap.drawingsOrder : [];
  snap.body = snap.body || { dataStream: '\r\n', paragraphs: [{ startIndex: 0 }], sectionBreaks: [{ startIndex: 1 }] };
  snap.body.tables = Array.isArray(snap.body.tables) ? snap.body.tables : [];
  snap.body.customRanges = Array.isArray(snap.body.customRanges) ? snap.body.customRanges : [];
  snap.body.customBlocks = Array.isArray(snap.body.customBlocks) ? snap.body.customBlocks : [];
  return snap;
}

function buildDocSnapshotFromLines(title, lines, opts = {}) {
  const normalized = (lines || []).map(l => String(l ?? '').replace(/[\r\n]+/g, ' '));
  if (!normalized.length) normalized.push('');
  let stream = '';
  const paragraphs = [];
  for (let i = 0; i < normalized.length; i++) {
    stream += normalized[i] + '\r';
    paragraphs.push({
      startIndex: stream.length - 1,
      paragraphStyle: opts.firstBold && i === 0 ? { namedStyleType: 2, spaceBelow: { v: 6 } } : undefined
    });
  }
  stream += '\n';
  const sectionBreaks = [{ startIndex: stream.length - 1 }];
  const textRuns = [];
  if (opts.firstBold && normalized[0]) {
    textRuns.push({ st: 0, ed: normalized[0].length, ts: { fs: 20, bl: 1 } });
  }
  return {
    id: 'fycd_doc_' + Date.now(),
    title: title || `崇元福利社文件_${getTaipeiDateISO()}`,
    body: {
      dataStream: stream,
      textRuns,
      paragraphs,
      sectionBreaks
    },
    documentStyle: {
      pageSize: { width: 595, height: 842 },
      marginTop: 50,
      marginBottom: 50,
      marginLeft: 60,
      marginRight: 60
    }
  };
}

function buildInitialDocData() {
  const today = getTaipeiDateISO();
  return buildDocSnapshotFromLines(
    `崇元福利社文件_${today}`,
    [
      `崇元福利社公告_${today}`,
      '在此直接撰寫公告、會議紀錄、採購說明或福利社通知單（支援標題大綱目錄、圖片圖文混排、超連結、尋找取代、段落批註與表格）。',
      '',
      '若要製作「貨架價卡」或「條碼小貼紙」，請點上方「條碼標籤」。',
      ''
    ],
    { firstBold: true }
  );
}

function updateDocTitleBadge() {
  const txt = currentDocTitle || '崇元福利社共用公告';
  if ($('doc-cur-title-badge')) $('doc-cur-title-badge').textContent = `📄 ${txt}`;
  if ($('doc-cloud-cur-label')) $('doc-cloud-cur-label').textContent = txt;
}

function toShortDocSyncLabel(raw, tone) {
  const s = String(raw || '').trim();
  if (!s) return tone === 'busy' ? '同步中…' : tone === 'warn' ? '待處理' : '已同步';
  if (/失敗|錯誤/.test(s)) return '同步失敗';
  if (/衝突/.test(s)) return '已衝突';
  if (/待.*審核|核准/.test(s)) return '待審核';
  if (/尚未儲存/.test(s)) return '未儲存';
  if (/未變更/.test(s)) return '已儲存';
  if (/過大/.test(s)) return '過大';
  if (/無雲端|僅本機/.test(s)) return '僅本機';
  if (/本機多分頁/.test(s)) return '本機';
  if (/同步中/.test(s)) return '同步中…';
  if (/已載入/.test(s)) return '已載入';
  if (/已同步|共同編輯中/.test(s)) return '已同步';
  return s.length > 6 ? `${s.slice(0, 6)}…` : s;
}

function setDocSyncBadge(text, tone = 'ok') {
  const el = $('doc-sync-badge');
  if (!el) return;
  el.textContent = toShortDocSyncLabel(text, tone);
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

function setDocRoomUrl(roomId) {
  try {
    const u = new URL(window.location.href);
    if (roomId && roomId !== 'docs_default') u.searchParams.set('doc', roomId);
    else u.searchParams.delete('doc');
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  } catch {}
}

function disposeUniverDoc() {
  try {
    if (docCmdDisposable && typeof docCmdDisposable.dispose === 'function') {
      docCmdDisposable.dispose();
    }
  } catch {}
  docCmdDisposable = null;
  try {
    if (univerDocInstance && typeof univerDocInstance.dispose === 'function') {
      univerDocInstance.dispose();
    }
  } catch (err) {
    console.warn('[docs-app] dispose warning:', err);
  }
  univerDocInstance = null;
  univerAPI = null;
}

function scheduleDocCollabPush() {
  if (isApplyingRemoteDoc || !univerAPI || !currentUser || !currentUserApproved) return;
  clearTimeout(localDocPushTimer);
  const targetRoom = activeDocRoomId;
  localDocPushTimer = setTimeout(async () => {
    if (!univerAPI || isApplyingRemoteDoc || !currentUser || !currentUserApproved) return;
    try {
      const fDoc = univerAPI.getActiveDocument?.();
      const snap = fDoc?.save?.() || fDoc?.getSnapshot?.();
      if (!snap) return;
      const normalized = normalizeDocSnapshot(snap);
      const digest = JSON.stringify(normalized.body || '') + '|' + (normalized.title || '');
      if (digest === lastDocSnapshotDigest) {
        return;
      }
      const edit = collab?.markEdited();
      lastLocalDocEditAt = Date.now();
      if (collab) {
        collab.updateLocalState({ isEditing: true });
        clearTimeout(docIdleEditingTimer);
        docIdleEditingTimer = setTimeout(() => {
          collab?.updateLocalState({ isEditing: false });
        }, 1800);
      }
      setDocSyncBadge('⏳ 同步中…', 'busy');
      await safeLocalSave(DOCS_CACHE_KEY, JSON.stringify(normalized));
      if (collab && targetRoom === activeDocRoomId) {
        const res = await collab.pushSnapshot(normalized, { title: currentDocTitle || normalized.title || '共用文件' });
        if (targetRoom !== activeDocRoomId || res === 'stale') return;
        if (res === 'ok' || res === 'local') lastDocSnapshotDigest = digest;
        const timeTxt = new Date().toTimeString().slice(0, 8);
        if (res === 'ok') {
          setDocSyncBadge(`✓ 已同步至雲端（${timeTxt}）`, 'ok');
        } else if (res === 'too_large') {
          setDocSyncBadge('⚠ 文件過大，僅儲存於本機', 'warn');
        } else if (res === 'readonly') {
          setDocSyncBadge('僅本機儲存，無雲端編輯權限', 'warn');
        } else {
          setDocSyncBadge(`💾 本機多分頁即時同步（${timeTxt}）`, 'ok');
        }
      }
    } catch (err) {
      setDocSyncBadge('⚠ 同步失敗：' + (err?.message || err), 'warn');
    }
  }, 550);
}

function bindDocCommandSyncListener() {
  if (!univerAPI?.Event?.CommandExecuted) return;
  docCmdDisposable = univerAPI.addEvent(univerAPI.Event.CommandExecuted, cmd => {
    if (isApplyingRemoteDoc) return;
    const id = String(cmd?.id || '').toLowerCase();
    if (!id) return;
    // 略過純游標移動、點擊、選取、捲動、縮放與 UI 切換命令
    if (
      id.includes('.operation.')
      || id.includes('selection')
      || id.includes('move-cursor')
      || id.includes('caret')
      || id.includes('scroll')
      || id.includes('select-')
      || id.includes('focus')
      || id.includes('zoom')
      || id.includes('switch-')
      || id.includes('resize')
      || id.includes('toggle-')
      || id.includes('hover')
      || id.includes('click')
    ) {
      return;
    }
    if (
      id.startsWith('doc.mutation.')
      || id.startsWith('doc.table.')
      || id.includes('rich-text')
      || id.includes('insert-')
      || id.includes('delete-')
      || id.includes('remove-')
      || id.includes('replace')
      || id.includes('paste')
      || id.includes('cut')
      || id.includes('set-text')
      || id.includes('set-style')
      || id.includes('hyper-link')
      || id.includes('comment')
      || id.includes('table-of-contents')
    ) {
      scheduleDocCollabPush();
    }
  });
}

function initUniverDoc(initialData, opts = {}) {
  const container = $('univer-doc-container');
  if (typeof createFullDocsUniver !== 'function') {
    if (container) {
      container.innerHTML = `
        <div class="doc-fallback">
          <h3>⚠️ 目前無法載入 Univer Docs 資源</h3>
          <p>請確認網路連線正常，或前往 <a href="/labels" style="color:#0284c7;font-weight:700;">條碼標籤工作台</a> 繼續編輯與列印。</p>
        </div>`;
    }
    return;
  }

  try {
    disposeUniverDoc();
    container.innerHTML = '';

    const res = createFullDocsUniver({ container: 'univer-doc-container', toc: true });
    univerDocInstance = res.univer || null;
    univerAPI = res.univerAPI;

    const docData = normalizeDocSnapshot(initialData || buildInitialDocData());
    if (docData.title && !opts.keepTitle) {
      currentDocTitle = String(docData.title).slice(0, 200);
      updateDocTitleBadge();
    }
    lastDocSnapshotDigest = JSON.stringify(docData.body || '') + '|' + (docData.title || '');
    if (typeof univerAPI.createDocument === 'function') {
      univerAPI.createDocument(docData);
    } else if (typeof univerAPI.createUniverDoc === 'function') {
      univerAPI.createUniverDoc(docData);
    } else if (res.univer?.createUnit) {
      res.univer.createUnit(window.UniverCore?.UniverInstanceType?.UNIVER_DOC || 1, docData);
    }
    docWatermarkEnabled = false;
    syncDocWatermarkMenuLabel();
    bindDocCommandSyncListener();
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    if (!opts.silentToast) {
      toast('Univer Docs v1.7.0 文件編輯器已就緒（含即時協作鼠標、圖片、超連結、目錄大綱與批註）！');
    }
  } catch (err) {
    console.error('[docs-app] init error:', err);
    container.innerHTML = `<div class="doc-fallback"><h3>初始化失敗</h3><p>${String(err?.message || err)}</p><p><a href="/labels">← 返回條碼標籤工作台</a></p></div>`;
  }
}

$('doc-save-local').onclick = async () => {
  if (!univerAPI) return toast('文件編輯器尚未就緒');
  try {
    const doc = univerAPI.getActiveDocument?.();
    const snap = doc?.save?.() || doc?.getSnapshot?.();
    if (!snap) return toast('目前版本無法讀取快照');
    await safeLocalSave(DOCS_CACHE_KEY, JSON.stringify(snap));
    toast('已暫存文件至本機瀏覽器！');
  } catch (err) {
    toast('暫存失敗：' + (err?.message || err));
  }
};

$('doc-load-local').onclick = async () => {
  const raw = await safeLocalLoad(DOCS_CACHE_KEY);
  if (!raw) return toast('尚無暫存的文件');
  try {
    initUniverDoc(JSON.parse(raw));
    toast('已載入上次暫存的文件！');
  } catch {
    toast('暫存資料格式損毀');
  }
};

if ($('doc-import-file') && $('doc-file-input')) {
  $('doc-import-file').onclick = () => {
    $('doc-file-input').value = '';
    $('doc-file-input').click();
  };
  $('doc-file-input').onchange = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const name = file.name || '';
    const lower = name.toLowerCase();
    const baseTitle = name.replace(/\.(docx|txt|json)$/i, '');
    try {
      if (lower.endsWith('.json')) {
        const text = await file.text();
        const snap = JSON.parse(text);
        if (!snap || typeof snap !== 'object') throw new Error('JSON 格式無效');
        initUniverDoc(snap);
        toast(`已匯入文件「${name}」！`);
        return;
      }
      if (lower.endsWith('.txt')) {
        const text = await file.text();
        const lines = text.split(/\r?\n/);
        initUniverDoc(buildDocSnapshotFromLines(baseTitle, lines));
        toast(`已匯入純文字檔「${name}」（共 ${lines.length} 行）！`);
        return;
      }
      if (lower.endsWith('.docx')) {
        toast('正在解析 .docx 文件…');
        const buf = await file.arrayBuffer();
        const lines = await extractDocxParagraphs(buf);
        initUniverDoc(buildDocSnapshotFromLines(baseTitle, lines));
        toast(`已匯入「${name}」（共 ${lines.length} 段）！`);
        return;
      }
      toast('僅支援匯入 .docx / .txt / .json 檔案');
    } catch (err) {
      console.error('[docs-app] import error:', err);
      toast('匯入失敗：' + (err?.message || err));
    } finally {
      e.target.value = '';
    }
  };
}

$('doc-export-json').onclick = () => {
  if (!currentUserCanEditDocs) return toast('僅管理員與倉管可匯出或下載');
  if (!univerAPI) return toast('文件編輯器尚未就緒');
  const doc = univerAPI.getActiveDocument?.();
  const snap = doc?.getSnapshot?.() || doc?.save?.();
  if (!snap) return toast('目前無法匯出');
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `崇元文件_${getTaipeiDateISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

if ($('doc-export-docx')) {
  $('doc-export-docx').onclick = () => {
    if (!currentUserCanEditDocs) return toast('僅管理員與倉管可匯出或下載');
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    const doc = univerAPI.getActiveDocument?.();
    const snap = doc?.getSnapshot?.() || doc?.save?.();
    if (!snap) return toast('目前無法匯出');
    const blob = buildDocumentDocxBlob(snap);
    triggerBlobDownload(blob, `崇元文件_${getTaipeiDateISO()}.docx`);
    toast('已匯出原生 .docx 檔案！');
  };
}

if ($('doc-upload-gdocs')) {
  $('doc-upload-gdocs').onclick = async () => {
    if (!currentUserCanEditDocs) return toast('僅管理員與倉管可匯出或上傳');
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    const doc = univerAPI.getActiveDocument?.();
    const snap = doc?.getSnapshot?.() || doc?.save?.();
    if (!snap) return toast('目前無法匯出');
    try {
      const blob = buildDocumentDocxBlob(snap);
      toast('正在開啟 Google 授權並上傳至 Google Docs…');
      const res = await uploadToGoogleDriveAndOpen({
        blob,
        name: `崇元文件_${getTaipeiDateISO()}.docx`,
        targetMimeType: 'application/vnd.google-apps.document',
        GoogleAuthProvider,
        signInWithPopup,
        auth
      });
      toast(`已建立 Google Docs：「${res.name}」`);
    } catch (err) {
      toast(err?.message || String(err));
    }
  };
}

async function ensureDocCursorFocus() {
  const shield = $('doc-touch-shield');
  if (shield && !shield.classList.contains('hidden')) {
    shield.classList.add('hidden');
    const modeBtn = $('doc-mobile-mode-btn');
    if (modeBtn) {
      modeBtn.classList.add('is-edit');
      modeBtn.textContent = '✎ 編輯模式';
    }
  }
  const canvas = document.querySelector('#univer-doc-container canvas');
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  const pts = [
    [r.left + r.width * 0.35, r.top + Math.min(140, r.height * 0.25)],
    [r.left + r.width * 0.5, r.top + Math.min(200, r.height * 0.35)],
    [r.left + r.width * 0.25, r.top + Math.min(100, r.height * 0.2)]
  ];
  for (const [cx, cy] of pts) {
    const opts = { clientX: cx, clientY: cy, bubbles: true, cancelable: true, button: 0, buttons: 1 };
    canvas.dispatchEvent(new PointerEvent('pointerdown', opts));
    canvas.dispatchEvent(new MouseEvent('mousedown', opts));
    canvas.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
    canvas.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
    canvas.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
  }
  await new Promise(res => setTimeout(res, 70));
}

async function insertUniverTable(rowCount, colCount) {
  if (!univerAPI) return toast('文件編輯器尚未就緒');
  const rows = Math.max(1, Math.min(20, Number(rowCount) || 3));
  const cols = Math.max(1, Math.min(12, Number(colCount) || 3));
  try {
    let ok = await univerAPI.executeCommand?.('doc.command.create-table', { rowCount: rows, colCount: cols });
    if (ok === false) {
      await ensureDocCursorFocus();
      ok = await univerAPI.executeCommand?.('doc.command.create-table', { rowCount: rows, colCount: cols });
    }
    if (ok === false) {
      return toast('請先點一下文件內文游標位置後，再按「插入表格」');
    }
    toast(`已插入 ${rows}×${cols} 表格！`);
  } catch (err) {
    console.error('[docs-app] insert table error:', err);
    toast('插入表格失敗：' + (err?.message || err));
  }
}

function openDocTableModal() {
  const modal = $('doc-table-modal');
  const grid = $('doc-tbl-grid');
  const label = $('doc-tbl-grid-label');
  const rowsIn = $('doc-tbl-rows');
  const colsIn = $('doc-tbl-cols');
  if (!modal || !grid) return;

  const MAX_R = 6, MAX_C = 8;
  const paintGrid = (hr, hc) => {
    grid.querySelectorAll('[data-gr]').forEach(cell => {
      const r = Number(cell.dataset.gr);
      const c = Number(cell.dataset.gc);
      const on = r <= hr && c <= hc;
      cell.style.background = on ? '#e0e7ff' : '#f8fafc';
      cell.style.borderColor = on ? '#4f46e5' : '#cbd5e1';
    });
    if (label) label.textContent = `${hr} × ${hc} 表格`;
  };

  if (!grid.children.length) {
    for (let r = 1; r <= MAX_R; r++) {
      for (let c = 1; c <= MAX_C; c++) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.dataset.gr = String(r);
        cell.dataset.gc = String(c);
        cell.style.cssText = 'height:22px;border:1px solid #cbd5e1;border-radius:3px;background:#f8fafc;cursor:pointer;padding:0;';
        cell.onmouseenter = () => {
          if (rowsIn) rowsIn.value = String(r);
          if (colsIn) colsIn.value = String(c);
          paintGrid(r, c);
        };
        cell.onclick = () => {
          modal.style.display = 'none';
          insertUniverTable(r, c);
        };
        grid.appendChild(cell);
      }
    }
  }
  const curR = Math.max(1, Math.min(20, Number(rowsIn?.value) || 3));
  const curC = Math.max(1, Math.min(12, Number(colsIn?.value) || 3));
  paintGrid(Math.min(MAX_R, curR), Math.min(MAX_C, curC));
  modal.style.display = 'flex';
}

(() => {
  const modal = $('doc-table-modal');
  if (!modal) return;
  const close = () => { modal.style.display = 'none'; };
  $('doc-tbl-modal-x')?.addEventListener('click', close);
  $('doc-tbl-modal-cancel')?.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  $('doc-tbl-modal-ok')?.addEventListener('click', () => {
    const r = Number($('doc-tbl-rows')?.value) || 3;
    const c = Number($('doc-tbl-cols')?.value) || 3;
    close();
    insertUniverTable(r, c);
  });
  modal.querySelectorAll('[data-tbl-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [r, c] = btn.dataset.tblPreset.split('x').map(Number);
      if ($('doc-tbl-rows')) $('doc-tbl-rows').value = String(r);
      if ($('doc-tbl-cols')) $('doc-tbl-cols').value = String(c);
      close();
      insertUniverTable(r, c);
    });
  });
})();

if ($('doc-insert-table')) {
  $('doc-insert-table').onclick = openDocTableModal;
}

document.querySelectorAll('[data-doc-tbl]').forEach(btn => {
  btn.addEventListener('click', async () => {
    const act = btn.dataset.docTbl;
    if (act === 'insert') { openDocTableModal(); return; }
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    const cmdMap = {
      'row-above': 'doc.command.table-insert-row-above',
      'row-below': 'doc.command.table-insert-row-bellow',
      'col-left': 'doc.command.table-insert-column-left',
      'col-right': 'doc.command.table-insert-column-right',
      'del-row': 'doc.table.delete-rows',
      'del-col': 'doc.table.delete-columns',
      'del-table': 'doc.table.delete-table'
    };
    const cmd = cmdMap[act];
    if (!cmd) return;
    if (act === 'del-table') {
      const ok = await uiConfirm('確定要刪除整個表格嗎？', { danger: true, okText: '刪除表格' });
      if (!ok) return;
    }
    try {
      const res = await univerAPI.executeCommand?.(cmd);
      if (res === false) {
        toast('請先將游標點進表格內的任一儲存格，再執行表格操作');
      } else {
        toast('已執行表格操作');
      }
    } catch (err) {
      toast('表格操作失敗：' + (err?.message || err));
    }
  });
});

$('doc-print').onclick = () => window.print();

function handleRemoteDocSnapshot(remoteSnap, meta = {}) {
  if (!remoteSnap || typeof remoteSnap !== 'object') return;
  const normalized = normalizeDocSnapshot(remoteSnap);
  const digest = JSON.stringify(normalized.body || '') + '|' + (normalized.title || '');
  if (digest === lastDocSnapshotDigest) return meta.applied?.();

  const sinceEdit = Date.now() - lastLocalDocEditAt;
  if (sinceEdit < 1300) {
    pendingRemoteDoc = { snap: normalized, meta };
    clearTimeout(pendingRemoteDocTimer);
    pendingRemoteDocTimer = setTimeout(() => {
      const p = pendingRemoteDoc;
      pendingRemoteDoc = null;
      if (p) handleRemoteDocSnapshot(p.snap, p.meta);
    }, 1350 - sinceEdit);
    return;
  }

  pendingRemoteDoc = null;
  isApplyingRemoteDoc = true;
  try {
    if (meta.title) {
      currentDocTitle = String(meta.title).slice(0, 200);
      updateDocTitleBadge();
    }
    initUniverDoc(normalized, { silentToast: true, keepTitle: Boolean(meta.title) });
    meta.applied?.();
    safeLocalSave(DOCS_CACHE_KEY, JSON.stringify(normalized)).catch(() => {});
    const timeTxt = new Date().toTimeString().slice(0, 8);
    setDocSyncBadge(`✓ 已同步「${meta.updatedByName || '協作者'}」的編輯（${timeTxt}）`, 'ok');
  } finally {
    setTimeout(() => { isApplyingRemoteDoc = false; }, 220);
  }
}

collab = createCollabController({
  kind: 'doc',
  initialRoomId: activeDocRoomId,
  overlayHostEl: document.querySelector('.doc-touch-wrap'),
  barEl: $('doc-collab-bar'),
  onConflict: message => { setDocSyncBadge(message, 'warn'); toast(message); },
  onRemoteSnapshot: handleRemoteDocSnapshot
});

let docLoadId = 0;
async function loadCloudDocIntoEditor(roomId, switching = false) {
  const request = ++docLoadId;
  const user = currentUser;
  if (!currentUser || !currentUserApproved) return false;
  try {
    const snap = await getDoc(doc(db, 'collab_docs', roomId));
    if (request !== docLoadId || user !== currentUser || !currentUserApproved) return false;
    if (!snap.exists() && roomId !== 'docs_default') throw new Error('找不到共用文件');
    const data = snap.data() || {};
    const parsed = snap.exists() ? JSON.parse(data.snapshotJson) : buildInitialDocData();
    if (!parsed?.body) throw new Error('文件內容不完整');
    // Keep the original editor and room together until the next document is readable.
    if (switching) {
      clearTimeout(localDocPushTimer);
      clearTimeout(pendingRemoteDocTimer);
      pendingRemoteDoc = null;
      lastLocalDocEditAt = 0;
      activeDocRoomId = roomId;
      setDocRoomUrl(roomId);
      collab?.setRoom(roomId);
    }
    currentDocTitle = String(data.title || parsed?.title || '崇元福利社共用公告').slice(0, 200);
    updateDocTitleBadge();
    isApplyingRemoteDoc = true;
    try {
      initUniverDoc(parsed, { silentToast: true, keepTitle: true });
    } finally {
      setTimeout(() => { isApplyingRemoteDoc = false; }, 220);
    }
    if (!snap.exists()) setDocSyncBadge('新公告，尚未儲存至雲端', 'warn');
    else setDocSyncBadge(`✓ 已載入雲端共用文件（${data.updatedByName || '雲端'}）`, 'ok');
    return true;
  } catch (err) {
    if (request === docLoadId) toast('無法載入雲端文件：' + (err?.message || err));
    return false;
  }
}

function docTsToIso(v) {
  if (!v) return '';
  if (typeof v?.toDate === 'function') {
    try { return v.toDate().toISOString(); } catch { return ''; }
  }
  return String(v);
}

function switchDocRoom(roomId) {
  if (!/^(docs_default|doc_[a-zA-Z0-9_-]{1,70})$/.test(roomId)) return false;
  return loadCloudDocIntoEditor(roomId, true);
}

async function renderCloudDocsList() {
  const listEl = $('doc-cloud-list');
  if (!listEl) return;
  if (!currentUser || !currentUserApproved) {
    listEl.innerHTML = '<div style="padding:14px;text-align:center;color:#64748b;font-size:12.5px;background:#f8fafc;border-radius:8px;">請先回 <a href="/pos" style="color:#0284c7;font-weight:700;">POS 首頁</a> 登入已核准帳號，即可存取雲端共用文件庫並跨電腦即時共同編輯。</div>';
    return;
  }
  listEl.innerHTML = '<div style="padding:12px;text-align:center;color:#64748b;font-size:12px;">讀取雲端文件清單中…</div>';
  try {
    const q = query(collection(db, 'collab_docs'), where('kind', '==', 'doc'), limit(40));
    const snap = await getDocs(q);
    const docsList = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => docTsToIso(b.updatedAt).localeCompare(docTsToIso(a.updatedAt)));
    if (!docsList.some(d => d.id === 'docs_default')) {
      docsList.unshift({
        id: 'docs_default',
        title: '崇元福利社共用公告',
        updatedByName: '系統預設',
        updatedAt: '',
        createdBy: ''
      });
    }
    listEl.innerHTML = '';
    docsList.forEach(item => {
      const row = document.createElement('div');
      row.style.cssText = `display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid ${item.id === activeDocRoomId ? '#0284c7' : '#cbd5e1'};border-radius:8px;background:${item.id === activeDocRoomId ? '#eff6ff' : '#f8fafc'};`;
      const info = document.createElement('div');
      info.style.cssText = 'min-width:0;flex:1;';
      const titleEl = document.createElement('div');
      titleEl.style.cssText = 'font-size:13px;font-weight:800;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      titleEl.textContent = `${item.id === activeDocRoomId ? '🟢 ' : '📄 '}${item.title || item.id}`;
      const metaEl = document.createElement('div');
      metaEl.style.cssText = 'font-size:11px;color:#64748b;';
      const dt = docTsToIso(item.updatedAt).slice(0, 16).replace('T', ' ');
      metaEl.textContent = `最後編輯：${item.updatedByName || '—'}${dt ? ` · ${dt}` : ''}`;
      info.append(titleEl, metaEl);

      const btns = document.createElement('div');
      btns.style.cssText = 'display:flex;gap:5px;flex-shrink:0;';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'doc-btn doc-btn-primary';
      openBtn.textContent = item.id === activeDocRoomId ? '目前開啟' : '開啟共同編輯';
      openBtn.disabled = item.id === activeDocRoomId;
      openBtn.onclick = async () => {
        if ($('doc-cloud-modal')) $('doc-cloud-modal').style.display = 'none';
        if (!await switchDocRoom(item.id)) return;
        toast(`已切換至雲端共用文件「${item.title || item.id}」`);
      };
      btns.appendChild(openBtn);

      const canDel = item.id !== 'docs_default' && (currentUserIsAdmin || (item.createdBy && item.createdBy === currentUser?.uid));
      if (canDel) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'doc-btn';
        delBtn.style.color = '#dc2626';
        delBtn.textContent = '刪除';
        delBtn.onclick = async () => {
          if (!await uiConfirm(`確定要永久刪除雲端文件「${item.title || item.id}」嗎？`, { danger: true, okText: '刪除' })) return;
          try {
            await deleteDoc(doc(db, 'collab_docs', item.id));
            if (activeDocRoomId === item.id) await switchDocRoom('docs_default');
            renderCloudDocsList();
            toast('已刪除雲端共用文件');
          } catch (err) {
            toast('刪除失敗：' + (err?.message || err));
          }
        };
        btns.appendChild(delBtn);
      }

      row.append(info, btns);
      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<div style="padding:12px;text-align:center;color:#dc2626;font-size:12px;">讀取失敗：${String(err?.message || err)}</div>`;
  }
}

(() => {
  const modal = $('doc-cloud-modal');
  if (!modal) return;
  const close = () => { modal.style.display = 'none'; };
  const openCloudModal = () => {
    updateDocTitleBadge();
    renderCloudDocsList();
    modal.style.display = 'flex';
  };
  $('doc-cloud-btn')?.addEventListener('click', openCloudModal);
  $('doc-import-smartcore')?.addEventListener('click', openCloudModal);
  $('doc-export-smartcore')?.addEventListener('click', async () => {
    if (!currentUserCanEditDocs) return toast('僅管理員與倉管可儲存或匯出');
    if (!currentUser || !currentUserApproved) return toast('請先登入已核准帳號才能儲存至智慧核');
    if (!univerAPI || !collab) return toast('文件尚未就緒');
    try {
      const fDoc = univerAPI.getActiveDocument?.();
      const snap = fDoc?.save?.() || fDoc?.getSnapshot?.();
      if (!snap) return toast('目前沒有可儲存的文件內容');
      const normalized = normalizeDocSnapshot(snap);
      await safeLocalSave(DOCS_CACHE_KEY, JSON.stringify(normalized));
      const res = await collab.pushSnapshot(normalized, { title: currentDocTitle || normalized.title || '共用文件' });
      if (res === 'ok') {
        lastDocSnapshotDigest = JSON.stringify(normalized.body || '') + '|' + (normalized.title || '');
        setDocSyncBadge('✓ 已同步至雲端', 'ok');
        toast(`已儲存「${currentDocTitle || '共用文件'}」至智慧核！`);
      } else if (res === 'too_large') {
        setDocSyncBadge('⚠ 文件過大，僅儲存於本機', 'warn');
        toast('文件內容過大（超過雲端上限），僅儲存於本機瀏覽器');
      } else {
        openCloudModal();
      }
    } catch (err) {
      setDocSyncBadge('⚠ 同步失敗：' + (err?.message || err), 'warn');
      toast('儲存失敗：' + (err?.message || err));
    }
  });
  $('doc-cloud-modal-x')?.addEventListener('click', close);
  $('doc-cloud-modal-close')?.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });

  $('doc-create-cloud-btn')?.addEventListener('click', async () => {
    if (!currentUserCanEditDocs) return toast('僅管理員與倉管可新增雲端共用文件');
    if (!currentUser || !currentUserApproved) return toast('請先登入已核准帳號才能新增雲端共用文件');
    const rawTitle = $('doc-new-cloud-title')?.value?.trim() || `崇元共用文件_${getTaipeiDateISO()}`;
    const title = rawTitle.slice(0, 200);
    const newId = 'doc_' + Date.now();
    const initial = buildDocSnapshotFromLines(title, [title, '在此直接共同編輯內容（支援即時鼠標、圖片、超連結、目錄大綱、尋找取代、批註與表格）。', ''], { firstBold: true });
    try {
      const myName = $('doc-user-label')?.textContent?.split('（')[0] || currentUser.displayName || currentUser.email || '同仁';
      await setDoc(doc(db, 'collab_docs', newId), {
        kind: 'doc',
        title,
        snapshotJson: JSON.stringify(initial),
        rev: 1,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid,
        updatedAt: serverTimestamp(),
        updatedBy: currentUser.uid,
        updatedByName: String(myName).slice(0, 100),
        clientSessionId: (() => {
          const rawSid = collab?.getSessionId?.() || '';
          return rawSid.startsWith(currentUser.uid + '_') ? rawSid : `${currentUser.uid}_init`;
        })()
      });
      if ($('doc-new-cloud-title')) $('doc-new-cloud-title').value = '';
      close();
      if (!await switchDocRoom(newId)) return;
      toast(`已建立雲端共用文件「${title}」！`);
    } catch (err) {
      toast('建立失敗：' + (err?.message || err));
    }
  });

  $('doc-rename-cloud-btn')?.addEventListener('click', async () => {
    if (!currentUserCanEditDocs) return toast('僅管理員與倉管可重新命名文件');
    if (!currentUser || !currentUserApproved) return toast('請先登入已核准帳號');
    const nextTitle = await uiPrompt('請輸入新的文件標題', currentDocTitle);
    if (!nextTitle || !nextTitle.trim()) return;
    currentDocTitle = nextTitle.trim().slice(0, 200);
    updateDocTitleBadge();
    try {
      const fDoc = univerAPI?.getActiveDocument?.();
      const snap = normalizeDocSnapshot(fDoc?.save?.() || fDoc?.getSnapshot?.() || buildInitialDocData());
      snap.title = currentDocTitle;
      const result = await collab?.pushSnapshot(snap, { title: currentDocTitle });
      if (result !== 'ok') throw new Error('尚未同步至雲端，請確認檔案大小及編輯權限');
      toast(`已重新命名為「${currentDocTitle}」`);
      renderCloudDocsList();
    } catch (err) {
      toast('重新命名失敗：' + (err?.message || err));
    }
  });
})();

function updateDocAuthGate(mode, email = '') {
  const app = $('doc-app');
  const gate = $('doc-auth-gate');
  const icon = $('doc-auth-icon');
  const title = $('doc-auth-title');
  const desc = $('doc-auth-desc');
  const loginBtn = $('doc-auth-login-btn');
  const switchBtn = $('doc-auth-switch-btn');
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
    if (desc) desc.textContent = `${email ? `${email} ` : ''}尚未開通權限，核准後即可檢視與編輯文件。`;
    if (loginBtn) loginBtn.style.display = 'none';
    if (switchBtn) switchBtn.style.display = '';
  } else if (mode === 'forbidden') {
    if (icon) icon.textContent = '🚫';
    if (title) title.textContent = '無權限存取文件工作區';
    if (desc) desc.textContent = `${email ? `${email} ` : ''}僅限「管理員／倉管」編輯與匯出（會計僅可檢視）；如需使用請聯絡管理員開通權限。`;
    if (loginBtn) loginBtn.style.display = 'none';
    if (switchBtn) switchBtn.style.display = '';
  } else {
    if (icon) icon.textContent = '🔒';
    if (title) title.textContent = '請先登入崇元福利社智慧核';
    if (desc) desc.textContent = '未登入無法檢視或編輯文件內容。請使用 Google 帳號登入。';
    if (loginBtn) loginBtn.style.display = '';
    if (switchBtn) switchBtn.style.display = 'none';
  }
}

$('doc-auth-login-btn')?.addEventListener('click', async () => {
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    toast('登入失敗：' + (err?.message || err));
  }
});
$('doc-auth-switch-btn')?.addEventListener('click', async () => {
  try {
    await auth.signOut();
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    toast('切換帳號失敗：' + (err?.message || err));
  }
});

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const lbl = $('doc-user-label');
  if (!user) {
    currentUserApproved = false;
    currentUserCanEditDocs = false;
    currentUserIsAdmin = false;
    updateDocAuthGate('guest');
    if (lbl) lbl.textContent = '未登入';
    setDocSyncBadge('⚠ 尚未登入（登入後跨電腦雲端共編）', 'warn');
    collab?.setAuthContext({ user: null, profile: null, isApproved: false, canEditDoc: false });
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

  const approved = isBoot || (profile.status === 'approved' && profile.active === true);
  currentUserApproved = approved;
  currentUserIsAdmin = Boolean(computeEffectiveAccess(profile).isAdmin);
  if (!approved) {
    currentUserCanEditDocs = false;
    updateDocAuthGate('pending', user.email || '');
    if (lbl) lbl.textContent = `${user.email || '帳號'}（待審核）`;
    setDocSyncBadge('⚠ 帳號待管理員核准', 'warn');
    collab?.setAuthContext({ user, profile, isApproved: false, canEditDoc: false });
    return;
  }

  const acc = computeEffectiveAccess(profile);
  const canViewDocs = Boolean(acc.canManageStock || acc.canAuditFinance);
  const canEditDocs = Boolean(acc.canManageStock);
  currentUserCanEditDocs = canEditDocs;
  if (!canViewDocs) {
    updateDocAuthGate('forbidden', user.email || '');
    if (lbl) lbl.textContent = `${user.email || '帳號'}（無權限）`;
    setDocSyncBadge('無權限', 'warn');
    collab?.setAuthContext({ user, profile, isApproved: false, canEditDoc: false });
    return;
  }

  updateDocAuthGate(canEditDocs ? 'open' : 'readonly');
  const nameText = profile.displayName || user.displayName || user.email?.split('@')[0] || '同仁';
  if (lbl) lbl.textContent = `${nameText}${canEditDocs ? '（編輯）' : '（唯讀）'}`;
  setDocSyncBadge(canEditDocs ? '🔗 雲端即時共同編輯中' : '唯讀', canEditDocs ? 'ok' : 'warn');
  collab?.setAuthContext({ user, profile, isApproved: true, canEditDoc: canEditDocs });
  await loadCloudDocIntoEditor(activeDocRoomId);
});

(async () => {
  try {
    updateDocTitleBadge();
    const cached = await safeLocalLoad(DOCS_CACHE_KEY);
    initUniverDoc(cached ? JSON.parse(cached) : null);
  } catch {
    initUniverDoc(null);
  }
})();

// 手機版強化觸控與防鍵盤誤觸（單指拖動＋慣性、雙指縮放平移、長按/雙擊編輯）
reapplyKeyboardLockFn = attachUniverTouchController({
  containerSelector: '#univer-doc-container',
  shield: $('doc-touch-shield'),
  modeBtn: $('doc-mobile-mode-btn'),
  toast,
  targetLabel: '文件內容'
});

// 匯入 / 匯出 / 表格 / 進階工具 下拉選單控制（採用 fixed 定位避免手機橫向捲動容器裁切）
(() => {
  const pairs = [
    { btn: $('doc-dd-import-btn'), menu: $('doc-dd-import-menu') },
    { btn: $('doc-dd-export-btn'), menu: $('doc-dd-export-menu') },
    { btn: $('doc-dd-table-btn'), menu: $('doc-dd-table-menu') },
    { btn: $('doc-dd-tools-btn'), menu: $('doc-dd-tools-menu') }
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
    menu.querySelectorAll('.doc-dd-item').forEach(item => {
      item.addEventListener('click', () => closeAll());
    });
  });

  document.addEventListener('click', e => {
    if (!e.target.closest?.('.doc-dd')) closeAll();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeAll();
  });
  window.addEventListener('resize', closeAll);
  document.querySelector('.doc-actions')?.addEventListener('scroll', closeAll, { passive: true });
})();

// ---------------- Univer Docs v1.7.0 開源擴充工具快捷操作 ----------------
if ($('doc-tool-image') && $('doc-image-input')) {
  $('doc-tool-image').onclick = () => {
    $('doc-image-input').value = '';
    $('doc-image-input').click();
  };
  $('doc-image-input').onchange = e => {
    const file = e.target.files?.[0];
    if (!file || !univerAPI) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await ensureDocCursorFocus();
        const dataUrl = String(reader.result || '');
        const doc = univerAPI.getActiveDocument?.();
        if (doc && typeof doc.insertImage === 'function') {
          await doc.insertImage({
            source: dataUrl,
            imageSourceType: 'BASE64'
          });
          toast(`🖼 已插入圖片「${file.name}」（點擊圖片可縮放與切換文繞圖）！`);
        } else {
          await univerAPI.executeCommand?.('doc.command.insert-float-image');
        }
      } catch (err) {
        toast('插入圖片失敗：' + (err?.message || err));
      }
    };
    reader.readAsDataURL(file);
  };
}

if ($('doc-tool-link')) {
  $('doc-tool-link').onclick = async () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    try {
      let ok = await univerAPI.executeCommand?.('doc.operation.show-hyper-link-edit-popup');
      if (ok === false) {
        await ensureDocCursorFocus();
        ok = await univerAPI.executeCommand?.('doc.operation.show-hyper-link-edit-popup');
      }
      if (ok === false) toast('請先在文件內選取一段文字或點選游標位置，再插入超連結');
    } catch (err) {
      toast('開啟超連結視窗失敗：' + (err?.message || err));
    }
  };
}

if ($('doc-tool-find')) {
  $('doc-tool-find').onclick = async () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    try {
      await univerAPI.executeCommand?.('ui.operation.open-replace-dialog');
    } catch {
      try { await univerAPI.executeCommand?.('ui.operation.open-find-dialog'); } catch {}
    }
  };
}

if ($('doc-tool-toc')) {
  $('doc-tool-toc').onclick = async () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    try {
      await ensureDocCursorFocus();
      let ok = await univerAPI.executeCommand?.('doc.command.insert-table-of-contents');
      if (ok === false) {
        ok = await univerAPI.executeCommand?.('doc.operation.open-table-of-contents-dialog');
      }
      if (ok !== false) {
        toast('📑 已依文件內標題（H1～H3）生成目錄大綱！');
      } else {
        toast('請先將段落設為「標題 1 / 標題 2」並點擊插入位置，再插入目錄');
      }
    } catch (err) {
      toast('插入目錄大綱失敗：' + (err?.message || err));
    }
  };
}

if ($('doc-tool-comment')) {
  $('doc-tool-comment').onclick = async () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    try {
      await univerAPI.executeCommand?.('docs.operation.show-comment-panel');
      await univerAPI.executeCommand?.('docs.operation.start-add-comment');
      toast('💬 已開啟批註面板（選取文字後即可新增段落批註）');
    } catch {
      try {
        await univerAPI.executeCommand?.('docs.operation.toggle-comment-panel');
      } catch {}
    }
  };
}

function syncDocWatermarkMenuLabel() {
  const btn = $('doc-tool-watermark');
  if (btn) btn.textContent = `💧 文件浮水印（崇元福利社智慧核）：${docWatermarkEnabled ? '開' : '關'}`;
}

if ($('doc-tool-watermark')) {
  $('doc-tool-watermark').onclick = () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    docWatermarkEnabled = !docWatermarkEnabled;
    try {
      if (docWatermarkEnabled) {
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
        toast('💧 已開啟「崇元福利社智慧核」文件浮水印');
      } else {
        univerAPI.deleteWatermark?.();
        toast('已關閉文件浮水印');
      }
    } catch (err) {
      docWatermarkEnabled = !docWatermarkEnabled;
      toast('浮水印切換失敗：' + (err?.message || err));
    }
    syncDocWatermarkMenuLabel();
  };
}


