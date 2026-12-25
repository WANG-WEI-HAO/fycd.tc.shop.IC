// 崇元福利社智慧核 — Univer Docs 文件工作區 (/docs)
// 按需載入 @univerjs/preset-docs-core@0.15.5，與 POS 首頁及 /labels 條碼工作台完全隔離。
import { auth, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.24.5';
import { getTaipeiDateISO } from '../utils.js?v=1.24.5';
import { buildDocumentDocxBlob, triggerBlobDownload } from '../labels/docx-export.js?v=1.24.5';
import { extractDocxParagraphs } from '../labels/docx-parser.js?v=1.24.5';
import { uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.24.5';

const DOCS_CACHE_KEY = 'fycd_univer_doc_v1';
const $ = id => document.getElementById(id);
let univerDocInstance = null;
let univerAPI = null;
let toastTimer = null;
let reapplyKeyboardLockFn = null;

function toast(msg) {
  const el = $('doc-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function buildInitialDocData() {
  const title = `崇元福利社公告_${getTaipeiDateISO()}\r\n`;
  const body = '在此直接撰寫公告、會議紀錄、採購說明或福利社通知單（支援標題、字級、粗斜體、顏色與項目清單）。\r\n\r\n若要製作「貨架價卡」或「條碼小貼紙」，請點上方「條碼標籤」。\r\n';
  return {
    id: 'fycd_doc_' + Date.now(),
    title: `崇元福利社文件_${getTaipeiDateISO()}`,
    body: {
      dataStream: title + body + '\r\n',
      textRuns: [
        { st: 0, ed: title.length, ts: { fs: 20, bl: 1 } }
      ],
      paragraphs: [
        { startIndex: title.length - 1 }
      ]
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

function buildDocSnapshotFromLines(title, lines) {
  const normalized = (lines || []).map(l => String(l ?? '').replace(/\r?\n/g, ' '));
  if (!normalized.length) normalized.push('');
  let stream = '';
  const paragraphs = [];
  for (const line of normalized) {
    stream += line + '\r\n';
    paragraphs.push({ startIndex: stream.length - 2 });
  }
  if (!stream.endsWith('\r\n')) stream += '\r\n';
  const firstEnd = normalized[0] ? normalized[0].length + 2 : 0;
  const textRuns = firstEnd > 0 ? [{ st: 0, ed: Math.min(firstEnd, stream.length), ts: { fs: 18, bl: 1 } }] : [];
  return {
    id: 'fycd_doc_' + Date.now(),
    title: title || `崇元福利社文件_${getTaipeiDateISO()}`,
    body: {
      dataStream: stream,
      textRuns,
      paragraphs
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
  if (!window.UniverPresets || !window.UniverPresetDocsCore || !window.UniverCore || !window.UniverDesign) {
    if (container) {
      container.innerHTML = `
        <div class="doc-fallback">
          <h3>⚠️ 目前無法載入 Univer Docs CDN 資源</h3>
          <p>請確認網路連線正常，或前往 <a href="/labels" style="color:#0284c7;font-weight:700;">條碼標籤工作台</a> 繼續編輯與列印。</p>
        </div>`;
    }
    return;
  }

  try {
    disposeUniverDoc();
    container.innerHTML = '';
    const { createUniver } = window.UniverPresets;
    const { LocaleType, merge } = window.UniverCore;
    const { defaultTheme } = window.UniverDesign;
    const { UniverDocsCorePreset } = window.UniverPresetDocsCore;

    const hasZhTW = Boolean(window.UniverPresetDocsCoreZhTW && LocaleType.ZH_TW);
    const activeLocale = hasZhTW ? LocaleType.ZH_TW : LocaleType.EN_US;
    const activeBundle = hasZhTW
      ? merge({}, window.UniverPresetDocsCoreZhTW)
      : merge({}, window.UniverPresetDocsCoreEnUS || {});

    const res = createUniver({
      locale: activeLocale,
      locales: { [activeLocale]: activeBundle },
      theme: defaultTheme,
      presets: [
        UniverDocsCorePreset({ container: 'univer-doc-container' })
      ]
    });
    univerDocInstance = res.univer || null;
    univerAPI = res.univerAPI;

    const docData = initialData || buildInitialDocData();
    if (typeof univerAPI.createUniverDoc === 'function') {
      univerAPI.createUniverDoc(docData);
    } else if (res.univer?.createUnit) {
      res.univer.createUnit(window.UniverCore.UniverInstanceType?.UNIVER_DOC || 1, docData);
    }
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    toast('Univer Docs 文件編輯器已就緒！');
  } catch (err) {
    console.error('[docs-app] init error:', err);
    container.innerHTML = `<div class="doc-fallback"><h3>初始化失敗</h3><p>${String(err?.message || err)}</p><p><a href="/labels">← 返回條碼標籤工作台</a></p></div>`;
  }
}

$('doc-save-local').onclick = () => {
  if (!univerAPI) return toast('文件編輯器尚未就緒');
  try {
    const doc = univerAPI.getActiveDocument?.();
    const snap = doc?.getSnapshot?.() || doc?.save?.();
    if (!snap) return toast('目前版本無法讀取快照');
    localStorage.setItem(DOCS_CACHE_KEY, JSON.stringify(snap));
    toast('已暫存文件至本機瀏覽器！');
  } catch (err) {
    toast('暫存失敗：' + (err?.message || err));
  }
};

$('doc-load-local').onclick = () => {
  const raw = localStorage.getItem(DOCS_CACHE_KEY);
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

$('doc-print').onclick = () => window.print();

try {
  const cached = localStorage.getItem(DOCS_CACHE_KEY);
  initUniverDoc(cached ? JSON.parse(cached) : null);
} catch {
  initUniverDoc(null);
}

// 手機版防鍵盤誤觸保護（瀏覽模式 / 編輯模式切換）
(() => {
  const btn = $('doc-mobile-mode-btn');
  const shield = $('doc-touch-shield');
  if (!btn || !shield) return;
  const isTouchOrNarrow = window.innerWidth <= 900 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  let readMode = isTouchOrNarrow;

  function applyKeyboardLock() {
    shield.classList.toggle('hidden', !readMode);
    btn.classList.toggle('is-edit', !readMode);
    btn.textContent = readMode ? '👁 瀏覽模式（鎖鍵盤）' : '✎ 編輯模式（可打字）';
    document.querySelectorAll('#univer-doc-container [contenteditable], #univer-doc-container textarea, #univer-doc-container input').forEach(el => {
      if (readMode) {
        el.setAttribute('inputmode', 'none');
        el.blur?.();
      } else {
        el.removeAttribute('inputmode');
      }
    });
  }

  btn.onclick = () => {
    readMode = !readMode;
    applyKeyboardLock();
    toast(readMode ? '已切換為瀏覽模式（鍵盤已鎖定）' : '已切換為編輯模式（可點擊文件打字）');
  };
  shield.addEventListener('click', () => toast('滑動即可捲動文件；點兩下或點上方按鈕可開啟編輯'));

  // 手指滑動轉譯為 Univer Docs Canvas 的 wheel 捲動事件
  let lastX = 0;
  let lastY = 0;
  let moved = false;
  let lastTapAt = 0;
  shield.addEventListener('touchstart', e => {
    if (!readMode || e.touches.length !== 1) return;
    lastX = e.touches[0].clientX;
    lastY = e.touches[0].clientY;
    moved = false;
  }, { passive: true });
  shield.addEventListener('touchmove', e => {
    if (!readMode || e.touches.length !== 1) return;
    e.preventDefault();
    const t = e.touches[0];
    const dx = lastX - t.clientX;
    const dy = lastY - t.clientY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
    lastX = t.clientX;
    lastY = t.clientY;
    const canvas = document.querySelector('#univer-doc-container canvas');
    if (canvas) {
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaX: dx * 1.4,
        deltaY: dy * 1.4,
        clientX: t.clientX,
        clientY: t.clientY,
        bubbles: true,
        cancelable: true
      }));
    }
  }, { passive: false });
  shield.addEventListener('touchend', () => {
    if (!readMode || moved) return;
    const now = Date.now();
    if (now - lastTapAt < 320) {
      readMode = false;
      applyKeyboardLock();
      toast('已進入編輯模式（可點擊文件打字）');
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  });

  reapplyKeyboardLockFn = applyKeyboardLock;
  applyKeyboardLock();
  setTimeout(applyKeyboardLock, 1200);
})();

// 匯入 / 匯出 下拉選單控制（採用 fixed 定位避免手機橫向捲動容器裁切）
(() => {
  const pairs = [
    { btn: $('doc-dd-import-btn'), menu: $('doc-dd-import-menu') },
    { btn: $('doc-dd-export-btn'), menu: $('doc-dd-export-menu') }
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

