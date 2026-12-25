// 崇元福利社智慧核 — Univer Sheets 完整試算表工作區 (/sheets)
// 按需載入，與 POS 首頁及 /labels 條碼工作台完全隔離；完成後透過 localStorage 一鍵拋轉至 /labels 套印。
import { auth, db, onAuthStateChanged, collection, getDocs, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.24.5';
import { getTaipeiDateISO } from '../utils.js?v=1.24.5';
import { buildXlsxBlob, downloadMatrixAsXlsx, parseSpreadsheetFileToMatrix, uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.24.5';

const HANDOFF_KEY = 'fycd_label_handoff_v1';
const SHEETS_CACHE_KEY = 'fycd_univer_workbook_v1';

const $ = id => document.getElementById(id);
let univerInstance = null;
let univerAPI = null;
let toastTimer = null;
let reapplyKeyboardLockFn = null;

function toast(msg) {
  const el = $('sh-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function buildInitialWorkbookData() {
  return {
    id: 'fycd_wb_' + Date.now(),
    name: `崇元福利社工作表_${getTaipeiDateISO()}`,
    sheetOrder: ['sheet_1'],
    sheets: {
      sheet_1: {
        id: 'sheet_1',
        name: '標籤與價卡清單',
        rowCount: 100,
        columnCount: 20,
        cellData: {
          0: {
            0: { v: '公司' },
            1: { v: '品名' },
            2: { v: '條碼' },
            3: { v: '售價' },
            4: { v: '重量' },
            5: { v: '單位' },
            6: { v: '素別' },
            7: { v: '效期' },
            8: { v: '分類' },
            9: { v: '印張數' }
          },
          1: {
            0: { v: '崇元' },
            1: { v: '範例素食商品' },
            2: { v: 'A091682503024' },
            3: { v: 150 },
            4: { v: '300g' },
            5: { v: '包' },
            6: { v: '全素' },
            7: { v: '20261231' },
            8: { v: '一般類' },
            9: { v: 3 }
          },
          2: {
            0: { v: '崇元' },
            1: { v: '雙棗夾核桃禮盒' },
            2: { v: 'A091682503099' },
            3: { v: 250 },
            4: { v: '500g' },
            5: { v: '盒' },
            6: { v: '全素' },
            7: { v: '20270331' },
            8: { v: '禮盒類' },
            9: { v: 2 }
          }
        }
      }
    }
  };
}

function disposeUniver() {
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

function initUniver(initialData) {
  const container = $('univer-container');
  if (!window.UniverPresets || !window.UniverPresetSheetsCore || !window.UniverCore || !window.UniverDesign) {
    if (container) {
      container.innerHTML = `
        <div class="sh-fallback">
          <h3>⚠️ 目前無法載入 Univer Sheets CDN 資源</h3>
          <p>請確認網路連線正常，或先回到 <a href="/labels" style="color:#0284c7;font-weight:700;">條碼標籤工作台 → 📊 資料表</a> 使用免聯網輕量編輯表。</p>
        </div>`;
    }
    return;
  }

  try {
    disposeUniver();
    container.innerHTML = '';
    const { createUniver } = window.UniverPresets;
    const { LocaleType, merge } = window.UniverCore;
    const { defaultTheme } = window.UniverDesign;
    const { UniverSheetsCorePreset } = window.UniverPresetSheetsCore;

    const hasZhTW = Boolean(window.UniverPresetSheetsCoreZhTW && LocaleType.ZH_TW);
    const activeLocale = hasZhTW ? LocaleType.ZH_TW : LocaleType.EN_US;
    const activeBundle = hasZhTW
      ? merge({}, window.UniverPresetSheetsCoreZhTW)
      : merge({}, window.UniverPresetSheetsCoreEnUS || {});

    const res = createUniver({
      locale: activeLocale,
      locales: { [activeLocale]: activeBundle },
      theme: defaultTheme,
      presets: [
        UniverSheetsCorePreset({ container: 'univer-container' })
      ]
    });
    univerInstance = res.univer || null;
    univerAPI = res.univerAPI;

    const wbData = initialData || buildInitialWorkbookData();
    univerAPI.createUniverSheet(wbData);
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    toast('Univer Sheets 試算表已就緒！');
  } catch (err) {
    console.error('[sheets-app] init error:', err);
    container.innerHTML = `<div class="sh-fallback"><h3>初始化失敗</h3><p>${String(err?.message || err)}</p><p><a href="/labels">← 返回條碼標籤工作台</a></p></div>`;
  }
}

function getActiveSheetMatrix() {
  if (!univerAPI) return [];
  const wb = univerAPI.getActiveWorkbook();
  if (!wb) return [];
  const snap = wb.save();
  const activeSheetId = wb.getActiveSheet?.()?.getSheetId?.() || snap.sheetOrder?.[0];
  const sheet = snap.sheets?.[activeSheetId];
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
    if (arr.some(v => v.trim() !== '')) matrix.push(arr);
  }
  return matrix;
}

const COL_ALIAS = {
  '公司': 'company', '廠商': 'company', '供應商': 'company', 'company': 'company', 'supplier': 'company',
  '品名': 'name', '商品名稱': 'name', 'product_name': 'name', 'porduct_name': 'name', 'name': 'name',
  '條碼': 'barcode', 'barcode': 'barcode',
  '售價': 'price', '訂價': 'price', '價格': 'price', 'price': 'price',
  '重量': 'weight', '規格': 'weight', 'weight': 'weight', 'spec': 'weight',
  '單位': 'unit', 'unit': 'unit',
  '素別': 'veget', '素食': 'veget', 'veget': 'veget',
  '效期': 'validDate', '有效日期': 'validDate', 'valid_date': 'validDate',
  '分類': 'category', 'category': 'category',
  '印張數': 'print', '張數': 'print', '份數': 'print', 'print': 'print', 'count': 'print', 'qty': 'print'
};

$('sh-save-local').onclick = () => {
  if (!univerAPI) return toast('試算表尚未就緒');
  try {
    const wb = univerAPI.getActiveWorkbook();
    const snap = wb.save();
    localStorage.setItem(SHEETS_CACHE_KEY, JSON.stringify(snap));
    toast('已暫存工作簿至本機瀏覽器！');
  } catch (err) {
    toast('暫存失敗：' + (err?.message || err));
  }
};

$('sh-load-local').onclick = () => {
  const raw = localStorage.getItem(SHEETS_CACHE_KEY);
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
        wbData.name = name.replace(/\.(xlsx|xls|csv)$/i, '');
        wbData.sheets.sheet_1.name = (sheetName || '匯入工作表').slice(0, 31);
        wbData.sheets.sheet_1.rowCount = Math.max(100, matrix.length + 20);
        wbData.sheets.sheet_1.columnCount = Math.max(20, maxCols + 5);
        wbData.sheets.sheet_1.cellData = cellData;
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
  if (!univerAPI) return toast('試算表尚未就緒');
  const snap = univerAPI.getActiveWorkbook().save();
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `崇元試算表_${getTaipeiDateISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

$('sh-load-products').onclick = async () => {
  if (!univerAPI) return toast('試算表尚未就緒');
  try {
    const snap = await getDocs(collection(db, 'products'));
    const products = snap.docs.map(d => d.data());
    if (!products.length) return toast('商品主檔目前沒有資料');
    const cellData = {
      0: {
        0: { v: '公司' }, 1: { v: '品名' }, 2: { v: '條碼' }, 3: { v: '售價' },
        4: { v: '重量' }, 5: { v: '單位' }, 6: { v: '素別' }, 7: { v: '效期' },
        8: { v: '分類' }, 9: { v: '印張數' }
      }
    };
    products.forEach((p, idx) => {
      cellData[idx + 1] = {
        0: { v: p.supplier || '崇元' },
        1: { v: p.name || '' },
        2: { v: p.barcode || '' },
        3: { v: Number(p.price) || 0 },
        4: { v: p.spec || p.weight || '' },
        5: { v: p.unit || '包' },
        6: { v: p.veget || '全素' },
        7: { v: '' },
        8: { v: p.category || '' },
        9: { v: 1 }
      };
    });
    const wbData = buildInitialWorkbookData();
    wbData.sheets.sheet_1.name = '智慧核商品主檔';
    wbData.sheets.sheet_1.rowCount = Math.max(100, products.length + 20);
    wbData.sheets.sheet_1.cellData = cellData;
    initUniver(wbData);
    toast(`已匯入 ${products.length} 筆商品主檔！`);
  } catch (err) {
    toast('匯入失敗（請確認已登入）：' + (err?.message || err));
  }
};

$('sh-send-labels').onclick = () => {
  const matrix = getActiveSheetMatrix();
  if (matrix.length < 2) return toast('工作表至少需要標題列與 1 筆資料');
  const headers = matrix[0].map(h => COL_ALIAS[h.trim().toLowerCase()] || COL_ALIAS[h.trim()] || h.trim());
  const items = [];
  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    const obj = {};
    headers.forEach((k, c) => {
      if (k) obj[k] = row[c] ?? '';
    });
    if (!obj.name && !obj.barcode) continue;
    items.push({
      company: obj.company || '崇元',
      name: obj.name || '',
      barcode: obj.barcode || '',
      price: obj.price ?? '',
      weight: obj.weight || '',
      unit: obj.unit || '',
      veget: obj.veget || '',
      validDate: obj.validDate || '',
      category: obj.category || '',
      qty: Math.max(1, Number(obj.print) || 1),
      print: Math.max(1, Number(obj.print) || 1)
    });
  }
  if (!items.length) return toast('沒有找到有效商品列（請確認第一列為「品名」「條碼」「售價」等標題）');
  localStorage.setItem(HANDOFF_KEY, JSON.stringify({
    title: `試算表拋轉 (${items.length} 筆)`,
    items,
    createdAt: new Date().toISOString()
  }));
  window.location.href = '/labels';
};

if ($('sh-export-xlsx')) {
  $('sh-export-xlsx').onclick = async () => {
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

onAuthStateChanged(auth, user => {
  const lbl = $('sh-user-label');
  if (!lbl) return;
  lbl.textContent = user ? (user.displayName || user.email || '已登入') : '訪客模式（登入後可匯入商品主檔）';
});

// 初始化 Univer（若有暫存優先載入）
try {
  const cached = localStorage.getItem(SHEETS_CACHE_KEY);
  initUniver(cached ? JSON.parse(cached) : null);
} catch {
  initUniver(null);
}

// 手機版防鍵盤誤觸保護（瀏覽模式 / 編輯模式切換）
(() => {
  const btn = $('sh-mobile-mode-btn');
  const shield = $('sh-touch-shield');
  if (!btn || !shield) return;
  const isTouchOrNarrow = window.innerWidth <= 900 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  let readMode = isTouchOrNarrow;

  function applyKeyboardLock() {
    shield.classList.toggle('hidden', !readMode);
    btn.classList.toggle('is-edit', !readMode);
    btn.textContent = readMode ? '👁 瀏覽模式（鎖鍵盤）' : '✎ 編輯模式（可打字）';
    document.querySelectorAll('#univer-container [contenteditable], #univer-container textarea, #univer-container input').forEach(el => {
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
    toast(readMode ? '已切換為瀏覽模式（鍵盤已鎖定）' : '已切換為編輯模式（可點擊儲存格打字）');
  };
  shield.addEventListener('click', () => toast('滑動即可捲動試算表；點兩下或點上方按鈕可開啟編輯'));

  // 手指滑動轉譯為 Univer Canvas 的 wheel 捲動事件（解決瀏覽模式滑不動、瀏覽器搶捲動問題）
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
    const canvas = document.querySelector('#univer-container canvas');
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
      toast('已進入編輯模式（可點擊儲存格打字）');
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  });

  reapplyKeyboardLockFn = applyKeyboardLock;
  applyKeyboardLock();
  // Univer 非同步建立內部編輯器後再補套一次
  setTimeout(applyKeyboardLock, 1200);
})();

// 匯入 / 匯出 下拉選單控制（採用 fixed 定位避免手機橫向捲動容器裁切）
(() => {
  const pairs = [
    { btn: $('sh-dd-import-btn'), menu: $('sh-dd-import-menu') },
    { btn: $('sh-dd-export-btn'), menu: $('sh-dd-export-menu') }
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

