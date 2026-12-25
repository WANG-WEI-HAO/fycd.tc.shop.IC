// 崇元福利社智慧核 — Univer Docs v1.7.0 完整開源文件工作區 (/docs)
// 內建圖片圖文混排、超連結、尋找取代、自動目錄大綱 (TOC)、段落批註留言、Word 表格編輯與浮水印，與 POS 首頁及 /labels 完全隔離。
import { createFullDocsUniver } from '../../vendor/univer/univer-docs-full.js?v=1.32.2';
import { auth, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.32.2';
import { getTaipeiDateISO, uiConfirm, safeLocalSave, safeLocalLoad } from '../utils.js?v=1.32.2';
import { buildDocumentDocxBlob, triggerBlobDownload } from '../labels/docx-export.js?v=1.32.2';
import { extractDocxParagraphs } from '../labels/docx-parser.js?v=1.32.2';
import { uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.32.2';
import { attachUniverTouchController } from '../office-touch.js?v=1.32.2';
import { initPWA } from '../pwa.js?v=1.32.2';

initPWA();

const DOCS_CACHE_KEY = 'fycd_univer_doc_v1';
const $ = id => document.getElementById(id);
let univerDocInstance = null;
let univerAPI = null;
let toastTimer = null;
let reapplyKeyboardLockFn = null;
let docWatermarkEnabled = false;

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

function disposeUniverDoc() {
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

function initUniverDoc(initialData) {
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
    if (typeof univerAPI.createDocument === 'function') {
      univerAPI.createDocument(docData);
    } else if (typeof univerAPI.createUniverDoc === 'function') {
      univerAPI.createUniverDoc(docData);
    } else if (res.univer?.createUnit) {
      res.univer.createUnit(window.UniverCore?.UniverInstanceType?.UNIVER_DOC || 1, docData);
    }
    docWatermarkEnabled = false;
    syncDocWatermarkMenuLabel();
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    toast('Univer Docs v1.7.0 文件編輯器已就緒（含圖片、超連結、目錄大綱、尋找取代與批註）！');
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

(async () => {
  try {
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


