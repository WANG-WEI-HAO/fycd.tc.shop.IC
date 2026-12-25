// 崇元福利社智慧核 — Univer Docs 文件工作區 (/docs)
// 按需載入 @univerjs/preset-docs-core@0.15.5，與 POS 首頁及 /labels 條碼工作台完全隔離。
import { auth, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.26.4';
import { getTaipeiDateISO } from '../utils.js?v=1.26.4';
import { buildDocumentDocxBlob, triggerBlobDownload } from '../labels/docx-export.js?v=1.26.4';
import { extractDocxParagraphs } from '../labels/docx-parser.js?v=1.26.4';
import { uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.26.4';
import { attachUniverTouchController } from '../office-touch.js?v=1.26.4';
import { initPWA } from '../pwa.js?v=1.26.4';

initPWA();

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

function buildDocSnapshotFromLines(title, lines, opts = {}) {
  const normalized = (lines || []).map(l => String(l ?? '').replace(/[\r\n]+/g, ' '));
  if (!normalized.length) normalized.push('');
  let stream = '';
  const paragraphs = [];
  for (let i = 0; i < normalized.length; i++) {
    stream += normalized[i] + '\r';
    paragraphs.push({
      startIndex: stream.length - 1,
      paragraphStyle: opts.firstBold && i === 0 ? { spaceBelow: { v: 6 } } : undefined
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
      '在此直接撰寫公告、會議紀錄、採購說明或福利社通知單（支援標題、字級、粗斜體、顏色、項目清單與表格）。',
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

if ($('doc-insert-table')) {
  $('doc-insert-table').onclick = async () => {
    if (!univerAPI) return toast('文件編輯器尚未就緒');
    const raw = window.prompt('請輸入要插入的表格大小（格式：列數x欄數，例如 3x3）', '3x3');
    if (!raw) return;
    const m = raw.trim().match(/^(\d+)\s*[xX×*,，]\s*(\d+)$/);
    if (!m) return toast('格式不正確，請輸入例如 3x3 或 4x2');
    const rowCount = Math.max(1, Math.min(20, Number(m[1]) || 3));
    const colCount = Math.max(1, Math.min(12, Number(m[2]) || 3));
    try {
      // 若尚未點選文件內文，先將游標定位至開頭或第 1 行結尾，避免 create-table 因 getActiveTextRange() === null 而失敗
      const doc = univerAPI.getActiveDocument?.();
      try {
        const snap = doc?.getSnapshot?.() || doc?.save?.();
        const stream = snap?.body?.dataStream || '';
        const safeOffset = Math.max(0, Math.min(stream.length > 2 ? stream.length - 2 : 0, stream.indexOf('\r') > 0 ? stream.indexOf('\r') : 0));
        if (typeof doc?.setSelection === 'function') {
          doc.setSelection(safeOffset, safeOffset);
        }
        const ok = await univerAPI.executeCommand?.('doc.command.create-table', { rowCount, colCount });
        if (ok === false) {
          // 補點一下主畫布中央附近再重試一次
          const canvas = document.querySelector('#univer-doc-container canvas');
          if (canvas) {
            const r = canvas.getBoundingClientRect();
            const opts = { clientX: r.left + r.width * 0.4, clientY: r.top + Math.min(140, r.height * 0.3), bubbles: true, cancelable: true, button: 0, buttons: 1 };
            canvas.dispatchEvent(new PointerEvent('pointerdown', opts));
            canvas.dispatchEvent(new MouseEvent('mousedown', opts));
            canvas.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
            canvas.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
            canvas.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
          }
          await new Promise(res => setTimeout(res, 60));
          const retryOk = await univerAPI.executeCommand?.('doc.command.create-table', { rowCount, colCount });
          if (retryOk === false) {
            return toast('請先切換為「✎ 編輯模式」並點一下文件內文後，再按「插入表格」');
          }
        }
      } catch (innerErr) {
        console.warn('[docs-app] table cursor/exec retry:', innerErr);
        return toast('請先點一下文件內文游標位置後，再插入表格');
      }
      toast(`已插入 ${rowCount}×${colCount} 表格！`);
    } catch (err) {
      console.error('[docs-app] insert table error:', err);
      toast('插入表格失敗：' + (err?.message || err));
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

// 手機版強化觸控與防鍵盤誤觸（單指拖動＋慣性、雙指縮放平移、長按/雙擊編輯）
reapplyKeyboardLockFn = attachUniverTouchController({
  containerSelector: '#univer-doc-container',
  shield: $('doc-touch-shield'),
  modeBtn: $('doc-mobile-mode-btn'),
  toast,
  targetLabel: '文件內容'
});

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

