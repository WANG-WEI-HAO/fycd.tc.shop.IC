// 崇元福利社智慧核 — Univer Sheets 完整試算表工作區 (/sheets)
// 按需載入，與 POS 首頁及 /labels 條碼工作台完全隔離；完成後透過 localStorage 一鍵拋轉至 /labels 套印。
import { auth, db, onAuthStateChanged, collection, getDocs, GoogleAuthProvider, signInWithPopup } from '../firebase.js?v=1.28.2';
import { getTaipeiDateISO, safeLocalSave, safeLocalLoad, uiConfirm } from '../utils.js?v=1.28.2';
import { buildXlsxBlob, downloadMatrixAsXlsx, parseSpreadsheetFileToMatrix, uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.28.2';
import { attachUniverTouchController } from '../office-touch.js?v=1.28.2';
import { initPWA, startNavProgress } from '../pwa.js?v=1.28.2';

initPWA();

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

const SMARTCORE_FILES_KEY = 'fycd_smartcore_sheets_files_v1';
let currentSmartFile = null; // { id, name, ext }

function updateCurFileBadge() {
  const b = $('sh-cur-file-badge');
  if (!b) return;
  if (currentSmartFile) {
    b.textContent = `📄 ${currentSmartFile.name}.${currentSmartFile.ext}（智慧核）`;
  } else {
    b.textContent = '📄 未存檔工作簿';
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

function buildBarcodeSheet(rows) {
  const cellData = {
    0: makeRowCells(['公司', '品名', '條碼', '售價', '重量', '單位', '素別', '效期', '印張數'], true, '#162847')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells([
      r.company || r.supplier || '崇元',
      r.name || '',
      r.barcode || '',
      Number(r.price) || 0,
      r.weight || '',
      r.unit || '包',
      r.veget || '全素',
      r.validDate || '',
      Number(r.print) || 1
    ]);
  });
  return {
    id: 'sheet_barcode',
    name: '🏷 條碼標籤',
    rowCount: Math.max(100, (rows?.length || 0) + 20),
    columnCount: 16,
    cellData
  };
}

function buildShelfSheet(rows) {
  const cellData = {
    0: makeRowCells(['公司', '品名', '條碼', '售價', '重量', '單位', '素別', '效期', '備註', '印張數'], true, '#065f46')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells([
      r.company || r.supplier || '崇元',
      r.name || '',
      r.barcode || '',
      Number(r.price) || 0,
      r.weight || '',
      r.unit || '包',
      r.veget || '全素',
      r.validDate || '',
      r.note || '',
      Number(r.print) || 1
    ]);
  });
  return {
    id: 'sheet_shelf',
    name: '💲 貨價標籤',
    rowCount: Math.max(100, (rows?.length || 0) + 20),
    columnCount: 16,
    cellData
  };
}

function buildMasterSheet(rows) {
  const cellData = {
    0: makeRowCells(['供應商', '品名', '條碼', '分類', '成本', '售價', '庫存', '低庫存警戒', '啟用狀態', '重量', '單位', '素別', '效期', '印張數'], true, '#1e293b')
  };
  (rows || []).forEach((r, idx) => {
    cellData[idx + 1] = makeRowCells([
      r.supplier || r.company || '崇元',
      r.name || '',
      r.barcode || '',
      r.category || '',
      Number(r.cost) || 0,
      Number(r.price) || 0,
      Number(r.stock) || 0,
      Number(r.lowStock) || 0,
      r.active === false ? '停用' : '啟用',
      r.weight || '',
      r.unit || '包',
      r.veget || '全素',
      r.validDate || '',
      Number(r.print) || 1
    ]);
  });
  return {
    id: 'sheet_products',
    name: '📦 商品主檔',
    rowCount: Math.max(100, (rows?.length || 0) + 20),
    columnCount: 20,
    cellData
  };
}

const DEFAULT_SAMPLE_ROWS = [
  { company: '崇元', supplier: '崇元', name: '範例素食商品', barcode: 'A091682503024', cost: 100, price: 150, stock: 24, lowStock: 5, active: true, weight: '300g', unit: '包', veget: '全素', validDate: '20261231', category: '一般類', note: '', print: 3 },
  { company: '崇元', supplier: '崇元', name: '雙棗夾核桃禮盒', barcode: 'A091682503099', cost: 180, price: 250, stock: 12, lowStock: 3, active: true, weight: '500g', unit: '盒', veget: '全素', validDate: '20270331', category: '禮盒類', note: '熱銷推薦', print: 2 }
];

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
  return wbData;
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

    const wbData = ensureLinkedLabelTabs(initialData || buildInitialWorkbookData());
    univerAPI.createUniverSheet(wbData);
    updateCurFileBadge();
    if (typeof reapplyKeyboardLockFn === 'function') {
      setTimeout(reapplyKeyboardLockFn, 300);
    }
    toast('試算表已就緒（含「🏷 條碼標籤」與「💲 貨價標籤」連結頁簽）！');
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
  '備註': 'note', '第3行': 'note', 'note': 'note',
  '分類': 'category', 'category': 'category',
  '成本': 'cost', 'cost': 'cost',
  '庫存': 'stock', 'stock': 'stock',
  '低庫存': 'lowStock', '低庫存警戒': 'lowStock', 'lowStock': 'lowStock',
  '啟用': 'active', '啟用狀態': 'active', 'active': 'active',
  '印張數': 'print', '張數': 'print', '份數': 'print', 'print': 'print', 'count': 'print', 'qty': 'print'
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
    const rows = products.map(p => ({
      company: p.supplier || '崇元',
      supplier: p.supplier || '崇元',
      name: p.name || '',
      barcode: p.barcode || '',
      cost: Number(p.cost) || 0,
      price: Number(p.price) || 0,
      stock: Number(p.stock) || 0,
      lowStock: Number(p.lowStock) || 0,
      active: p.active !== false,
      weight: p.spec || p.weight || '',
      unit: p.unit || '包',
      veget: p.veget || '全素',
      validDate: '',
      category: p.category || '',
      note: '',
      print: 1
    }));
    const wbData = buildInitialWorkbookData(rows);
    initUniver(wbData);
    toast(`已將 ${products.length} 筆商品主檔同步至「條碼標籤 / 貨價標籤 / 商品主檔」三頁簽！`);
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
(async () => {
  try {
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

// 匯入 / 匯出 下拉選單控制（採用 fixed 定位避免手機橫向捲動容器裁切）
(() => {
  const pairs = [
    { btn: $('sh-dd-file-btn'), menu: $('sh-dd-file-menu') },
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



// 重置預設三頁簽（🏷 條碼標籤 + 💲 貨價標籤 + 📦 商品主檔）
if ($('sh-reset-tabs')) {
  $('sh-reset-tabs').onclick = async () => {
    if (!await uiConfirm('確定要重置為預設三頁簽（🏷 條碼標籤、💲 貨價標籤、📦 商品主檔）嗎？')) return;
    currentSmartFile = null;
    initUniver(buildInitialWorkbookData());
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
    if (!asNew && currentSmartFile?.id) {
      const idx = list.findIndex(f => f.id === currentSmartFile.id);
      if (idx >= 0) {
        list[idx] = { ...list[idx], name: cleanName, ext: cleanExt, sheetNames, updatedAt: now, snapshot: snap };
        await saveSmartCoreFiles(list);
        currentSmartFile = { id: list[idx].id, name: cleanName, ext: cleanExt };
        updateCurFileBadge();
        toast(`已存檔「${cleanName}.${cleanExt}」至智慧核！`);
        return;
      }
    }
    const id = 'sc_sh_' + Date.now();
    list.unshift({ id, name: cleanName, ext: cleanExt, sheetNames, updatedAt: now, snapshot: snap });
    await saveSmartCoreFiles(list);
    currentSmartFile = { id, name: cleanName, ext: cleanExt };
    updateCurFileBadge();
    toast(`已儲存「${cleanName}.${cleanExt}」至智慧核（下次可於「開啟舊檔」點開）！`);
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
  $('sh-save-as-file').onclick = () => openSaveModal(true);
}

async function renderSmartCoreFileList() {
  const listEl = $('sh-smartcore-file-list');
  if (!listEl) return;
  const files = await loadSmartCoreFiles();
  if (!files.length) {
    listEl.innerHTML = '<div style="padding:14px;text-align:center;color:#64748b;font-size:12.5px;background:#f8fafc;border-radius:8px;">尚無儲存於智慧核的檔案，可按「📁 檔案 → 💾 存檔」建立。</div>';
    return;
  }
  listEl.innerHTML = files.map(f => {
    const dt = (f.updatedAt || '').slice(0, 16).replace('T', ' ');
    const tabs = (f.sheetNames || []).join('、') || '試算表';
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;">
      <div style="min-width:0;flex:1;">
        <div style="font-size:13px;font-weight:800;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📄 ${f.name}.${f.ext || 'xlsx'}</div>
        <div style="font-size:11px;color:#64748b;">頁簽：${tabs} · 更新：${dt}</div>
      </div>
      <div style="display:flex;gap:5px;flex-shrink:0;">
        <button type="button" class="sh-btn sh-btn-primary" data-sc-open="${f.id}">開啟</button>
        <button type="button" class="sh-btn" style="color:#dc2626;" data-sc-del="${f.id}">刪除</button>
      </div>
    </div>`;
  }).join('');

  listEl.querySelectorAll('[data-sc-open]').forEach(btn => {
    btn.onclick = () => {
      const f = files.find(x => x.id === btn.dataset.scOpen);
      if (!f || !f.snapshot) return;
      currentSmartFile = { id: f.id, name: f.name, ext: f.ext || 'xlsx' };
      initUniver(f.snapshot);
      $('sh-open-modal').style.display = 'none';
      toast(`已開啟智慧核檔案「${f.name}.${f.ext || 'xlsx'}」！`);
    };
  });
  listEl.querySelectorAll('[data-sc-del]').forEach(btn => {
    btn.onclick = async () => {
      if (!await uiConfirm('確定要從智慧核刪除這個檔案嗎？', { danger: true, okText: '刪除' })) return;
      const next = files.filter(x => x.id !== btn.dataset.scDel);
      await saveSmartCoreFiles(next);
      if (currentSmartFile?.id === btn.dataset.scDel) {
        currentSmartFile = null;
        updateCurFileBadge();
      }
      renderSmartCoreFileList();
    };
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
