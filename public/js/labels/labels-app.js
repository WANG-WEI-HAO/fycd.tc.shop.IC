import {
  BOOTSTRAP_ADMIN_EMAILS,
  PRODUCTS_CACHE_KEY,
  computeEffectiveAccess,
  formatProfileRolesText
} from '../config.js?v=1.34.6';
import {
  auth,
  db,
  onAuthStateChanged,
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  increment,
  serverTimestamp,
  GoogleAuthProvider,
  signInWithPopup
} from '../firebase.js?v=1.34.6';
import { fmtTime, toIsoString, getTaipeiDateISO, uiAlert, uiConfirm, uiPrompt, escHtml } from '../utils.js?v=1.34.6';
import { initPWA, triggerViewEnter } from '../pwa.js?v=1.34.6';
import { renderBarcodeSVG } from './barcode-engine.js?v=1.34.6';
import { parseBtwFile } from './btw-parser.js?v=1.34.6';
import { parseDocxFile } from './docx-parser.js?v=1.34.6';
import { buildLabelTableDocxBlob, triggerBlobDownload } from './docx-export.js?v=1.34.6';
import { buildXlsxBlob, downloadMatrixAsXlsx, uploadToGoogleDriveAndOpen } from '../office-export.js?v=1.34.6';
import {
  DEFAULT_PRINTER_NAME,
  DEFAULT_PRINTER_DPI,
  DEFAULT_PRINTER_LANG,
  PRINTER_PRESETS,
  inferPrinterSpecFromName,
  isUSBPrinterConnected,
  connectWebUSBPrinter,
  getConnectedUSBPrinterName,
  getConnectedUSBVendorLangHint,
  sendRawBytesToUSB,
  sendRawBytesToWifiHttp,
  isSafeLanPrinterUrl,
  isSafeDataImageUrl,
  preloadTemplateImages,
  buildESCPOSRowPayload,
  buildPrinterRowPayload,
  generateReadableTSPL2
} from './tspl-webusb.js?v=1.34.6';

const $ = id => document.getElementById(id);
const BASE_PX_PER_MM = 3.7795275591; // 96 CSS px / 25.4 mm
const HANDOFF_KEY = 'fycd_label_handoff_v1';
const LAST_TPL_CACHE_KEY = 'fycd_last_label_tpl_v1';
const WIFI_URL_CACHE_KEY = 'fycd_wifi_printer_url_v1';
const PRODUCT_LABEL_EXT_KEY = 'fycd_product_label_meta_v1';
const PRODUCTS_SYNC_CHANNEL = 'fycd_products_sync_v1';

// 欄位別名雙向相容表（相容原版 .btw 的 porduct_name 歷史拼字、試算表中文欄位與進銷存商品主檔）
const FIELD_ALIASES = {
  porduct_name: ['porduct_name', 'product_name', 'name', '品名', '商品名稱'],
  product_name: ['product_name', 'porduct_name', 'name', '品名', '商品名稱'],
  name: ['name', 'product_name', 'porduct_name', '品名', '商品名稱'],
  '品名': ['product_name', 'porduct_name', 'name', '品名', '商品名稱'],
  valid_date: ['valid_date', 'validDate', 'exp_date', 'expiry_date', '效期', '有效日期'],
  validDate: ['validDate', 'valid_date', 'exp_date', 'expiry_date', '效期', '有效日期'],
  '效期': ['valid_date', 'validDate', 'exp_date', 'expiry_date', '效期', '有效日期'],
  price: ['price', '售價', '單價', '訂價', '價格'],
  '售價': ['price', '售價', '單價', '訂價', '價格'],
  barcode: ['barcode', 'code', '條碼'],
  '條碼': ['barcode', 'code', '條碼'],
  veget: ['veget', 'vegetarian_type', '素別', '素食'],
  vegetarian_type: ['vegetarian_type', 'veget', '素別', '素食'],
  '素別': ['veget', 'vegetarian_type', '素別', '素食'],
  unit: ['unit', '單位'],
  '單位': ['unit', '單位'],
  company: ['company', 'supplier', '公司', '廠商', '供應商'],
  supplier: ['supplier', 'company', '供應商', '廠商', '公司'],
  '公司': ['company', 'supplier', '公司', '供應商', '廠商'],
  '供應商': ['supplier', 'company', '供應商', '公司', '廠商'],
  weight: ['weight', 'spec', '重量', '規格'],
  spec: ['spec', 'weight', '規格', '重量'],
  '重量': ['weight', 'spec', '重量', '規格'],
  note: ['note', 'extra_line', '備註', '第3行'],
  extra_line: ['extra_line', 'note', '備註', '第3行'],
  '備註': ['note', 'extra_line', '備註', '第3行'],
  category: ['category', '分類'],
  '分類': ['category', '分類'],
  cost: ['cost', '成本'],
  '成本': ['cost', '成本'],
  stock: ['stock', '庫存'],
  '庫存': ['stock', '庫存'],
  lowStock: ['lowStock', 'lowstock', '低庫存警戒', '低庫存'],
  '低庫存警戒': ['lowStock', 'lowstock', '低庫存警戒', '低庫存'],
  active: ['active', '啟用狀態', '啟用'],
  '啟用狀態': ['active', '啟用狀態', '啟用'],
  print: ['print', 'count', 'copies', 'qty', '印張數', '列印張數', '張數', '份數'],
  count: ['count', 'print', 'copies', 'qty', '數量', '印張數'],
  '印張數': ['print', 'count', 'copies', 'qty', '印張數', '列印張數', '張數']
};

const FIELD_DISPLAY_ZH = {
  porduct_name: '品名',
  product_name: '品名',
  name: '品名',
  barcode: '條碼',
  code: '條碼',
  price: '售價',
  valid_date: '效期',
  validdate: '效期',
  exp_date: '效期',
  expiry_date: '效期',
  veget: '素別',
  vegetarian_type: '素別',
  unit: '單位',
  weight: '重量',
  spec: '重量',
  company: '公司',
  supplier: '供應商',
  category: '分類',
  note: '備註',
  extra_line: '備註',
  print: '印張數',
  copies: '印張數',
  count: '印張數',
  qty: '印張數',
  cost: '成本',
  stock: '庫存',
  lowstock: '低庫存警戒',
  active: '啟用狀態'
};

// 將同義／歷史拼字欄位折疊為唯一標準鍵（避免「品名」「備註」「印張數」重複出現，同時維持與試算表頁簽欄位一致）
const CANONICAL_FIELD_MAP = {
  porduct_name: 'product_name',
  product_name: 'product_name',
  name: 'product_name',
  '品名': 'product_name',
  '商品名稱': 'product_name',
  barcode: 'barcode',
  code: 'barcode',
  '條碼': 'barcode',
  price: 'price',
  '售價': 'price',
  '單價': 'price',
  '訂價': 'price',
  '價格': 'price',
  weight: 'weight',
  spec: 'weight',
  '重量': 'weight',
  '規格': 'weight',
  unit: 'unit',
  '單位': 'unit',
  veget: 'veget',
  vegetarian_type: 'veget',
  '素別': 'veget',
  '素食': 'veget',
  valid_date: 'valid_date',
  validdate: 'valid_date',
  exp_date: 'valid_date',
  expiry_date: 'valid_date',
  '效期': 'valid_date',
  '有效日期': 'valid_date',
  note: 'note',
  extra_line: 'note',
  '備註': 'note',
  '第3行': 'note',
  company: 'company',
  '公司': 'company',
  supplier: 'supplier',
  '供應商': 'supplier',
  '廠商': 'supplier',
  category: 'category',
  '分類': 'category',
  cost: 'cost',
  '成本': 'cost',
  stock: 'stock',
  '庫存': 'stock',
  lowstock: 'lowStock',
  low_stock: 'lowStock',
  '低庫存': 'lowStock',
  '低庫存警戒': 'lowStock',
  active: 'active',
  '啟用': 'active',
  '啟用狀態': 'active',
  print: 'print',
  count: 'print',
  copies: 'print',
  qty: 'print',
  '印張數': 'print',
  '列印張數': 'print',
  '張數': 'print',
  '份數': 'print',
  '數量': 'print'
};

const PREFERRED_FIELD_ORDER = [
  'product_name', 'barcode', 'price', 'weight', 'unit', 'veget',
  'valid_date', 'note', 'company', 'supplier', 'category',
  'cost', 'stock', 'lowStock', 'active', 'print'
];

function canonicalizeFieldKey(col) {
  const raw = String(col || '').trim();
  if (!raw) return '';
  return CANONICAL_FIELD_MAP[raw.toLowerCase()] || CANONICAL_FIELD_MAP[raw] || raw;
}

function dedupeCanonicalColumns(cols) {
  const seenKeys = new Set();
  const seenLabels = new Set();
  const out = [];
  for (const raw of (cols || [])) {
    const canon = canonicalizeFieldKey(raw);
    if (!canon || canon === 'id' || canon === 'productId' || canon === 'fullName') continue;
    const lowerKey = canon.toLowerCase();
    const labelKey = formatFieldLabel(canon).toLowerCase();
    if (seenKeys.has(lowerKey) || seenLabels.has(labelKey)) continue;
    seenKeys.add(lowerKey);
    seenLabels.add(labelKey);
    out.push(canon);
  }
  out.sort((a, b) => {
    const ia = PREFERRED_FIELD_ORDER.indexOf(a);
    const ib = PREFERRED_FIELD_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return 0;
  });
  return out;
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

function getProductExtMeta(p, metaMap) {
  if (!p) return {};
  const map = metaMap || loadProductLabelMetaMap();
  return (p.id && map[`id:${p.id}`])
    || (p.barcode && map[`bc:${String(p.barcode).trim()}`])
    || (p.name && map[`nm:${String(p.name).trim()}`])
    || {};
}

function formatFieldLabel(col, withKey = false) {
  const raw = String(col || '');
  const zh = FIELD_DISPLAY_ZH[raw.toLowerCase()];
  if (!zh || zh === raw) return raw;
  return withKey ? `${zh}（${raw}）` : zh;
}

// 預編譯全小寫別名查找表（O(1) 取得候選鍵陣列，避免每次查詢重複 toLowerCase）
const ALIAS_LOOKUP_TABLE = new Map(
  Object.entries(FIELD_ALIASES).map(([k, arr]) => [k.toLowerCase(), arr.map(a => a.toLowerCase())])
);

// 畫布預覽與實際列印共用同一套置中邊距計算，避免螢幕位置與印出位置跑掉
function computeSheetMargins(p, cols, pageRows, labelW, labelH, gapH, gapV, forceCenter = null) {
  const pageW = Number(p?.pageWidth) || 99;
  const pageH = Number(p?.pageHeight) || 15;
  const rawML = Number(p?.marginLeft) || 0;
  const rawMT = Number(p?.marginTop) || 0;
  const alignCenter = forceCenter !== null ? Boolean(forceCenter) : Boolean(p?.alignSheetCenter);
  const totalGridW = cols * labelW + Math.max(0, cols - 1) * gapH;
  const totalGridH = pageRows * labelH + Math.max(0, pageRows - 1) * gapV;
  const effML = alignCenter ? Math.max(0, (pageW - totalGridW) / 2) : rawML;
  const effMT = alignCenter ? Math.max(0, (pageH - totalGridH) / 2) : rawMT;
  return { effML, effMT, totalGridW, totalGridH };
}

function createBlankTemplate() {
  const tpl = createStarterTemplate();
  tpl.name = '新空白標籤';
  tpl.objects = [];
  tpl.referencePreview = '';
  tpl.page.guidesX = [];
  tpl.page.guidesY = [];
  return tpl;
}

function createStarterTemplate() {
  return {
    id: null,
    name: '範例標籤範本',
    categoryMap: '',
    sourceFileName: '',
    printerName: DEFAULT_PRINTER_NAME,
    printerLang: DEFAULT_PRINTER_LANG,
    wifiEndpoint: '',
    dpi: DEFAULT_PRINTER_DPI,
    page: {
      unit: 'mm',
      stockType: 'Roll',
      mediaType: 'gap',
      pageWidth: 99.0,
      pageHeight: 15.0,
      rows: 1,
      cols: 3,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 1.0,
      marginRight: 1.0,
      manualSize: true,
      labelWidth: 31.0,
      labelHeight: 15.0,
      manualGap: true,
      gapHorz: 2.0,
      gapVert: 3.0,
      shape: 'round-rect',
      cornerRadius: 1.5,
      startCorner: 'top-left',
      flowDir: 'horizontal',
      promptStartCell: true,
      offsetX: 0,
      offsetY: 0,
      copiesMode: 'field',
      copiesField: 'print',
      speed: 3.0,
      density: 8
    },
    objects: [
      {
        id: 'obj_title',
        type: 'text',
        name: '商品名稱',
        x: 1.2, y: 1.0, w: 28.6, h: 4.0, rotation: 0,
        fontFamily: 'Microsoft JhengHei', fontPt: 7.5, bold: true, italic: false, underline: false, inverse: false,
        widthScale: 100, align: 'left', autoFit: true, doNotPrint: false,
        subStrings: [{ id: 'ss_1', type: 'db_field', field: 'porduct_name', sample: '請匯入 .btw 或點選商品', prefix: '', suffix: '' }]
      },
      {
        id: 'obj_barcode',
        type: 'barcode',
        name: '條碼',
        x: 1.2, y: 5.3, w: 20.5, h: 8.8, rotation: 0,
        symbology: 'Code 128', subset: 'Auto', xDots: 2, barHeightMm: 5.8,
        humanPos: 'below', humanAlign: 'justify', humanFont: 'Microsoft JhengHei', humanPt: 5.0, humanBold: false, doNotPrint: false,
        subStrings: [{ id: 'ss_2', type: 'db_field', field: 'barcode', sample: 'CY-0001', prefix: '', suffix: '' }]
      },
      {
        id: 'obj_price',
        type: 'text',
        name: '售價',
        x: 21.5, y: 5.4, w: 8.5, h: 4.0, rotation: 0,
        fontFamily: 'Microsoft JhengHei', fontPt: 7.5, bold: true, italic: false, underline: false, inverse: false,
        widthScale: 92, align: 'right', autoFit: true, doNotPrint: false,
        subStrings: [{ id: 'ss_3', type: 'db_field', field: 'price', sample: '150', prefix: '$', suffix: '元' }]
      },
      {
        id: 'obj_date',
        type: 'text',
        name: '有效日期',
        x: 20.5, y: 10.2, w: 9.5, h: 3.6, rotation: 0,
        fontFamily: 'Microsoft JhengHei', fontPt: 5.5, bold: false, italic: false, underline: false, inverse: false,
        widthScale: 69.2, align: 'right', autoFit: false, doNotPrint: false,
        subStrings: [{ id: 'ss_4', type: 'db_field', field: 'valid_date', sample: '20261231', prefix: '', suffix: '' }]
      }
    ],
    namedSources: [
      { name: 'product_name', value: '範例商品' },
      { name: 'valid_date', value: '20261231' },
      { name: 'price', value: '150' },
      { name: 'vegetarian_type', value: '全素' }
    ],
    formFields: [
      { label: '商品名稱', bindField: 'porduct_name', type: 'text' },
      { label: '商品條碼', bindField: 'barcode', type: 'text' },
      { label: '售價 (NT$)', bindField: 'price', type: 'number' },
      { label: '有效日期', bindField: 'valid_date', type: 'text' },
      { label: '列印張數', bindField: 'print', type: 'number' }
    ],
    dbConfig: {},
    referencePreview: ''
  };
}

// 全域狀態
let currentUser = null;
let currentUserProfile = null;
let template = createStarterTemplate();
let selectedObjId = null;
let selectedObjIds = new Set();
let activeTableCell = null; // { objId, r, c } 單一選取表格儲存格
let tableCellRange = null; // { objId, r1, c1, r2, c2 } 框選多格範圍
let pendingToggleDeselectTimer = null;

function clearAllSelection() {
  if (pendingToggleDeselectTimer) {
    clearTimeout(pendingToggleDeselectTimer);
    pendingToggleDeselectTimer = null;
  }
  selectedObjId = null;
  selectedObjIds.clear();
  activeTableCell = null;
  tableCellRange = null;
  if (typeof hideObjContextMenu === 'function') hideObjContextMenu();
  if (typeof hideTableCellQuickMenu === 'function') hideTableCellQuickMenu();
  document.querySelectorAll('#view-design td[data-cell-r][data-cell-c]').forEach(cellEl => {
    cellEl.style.boxShadow = '';
    cellEl.style.outline = '';
    cellEl.style.outlineOffset = '';
    cellEl.style.backgroundImage = '';
  });
  if (typeof syncMultiSelectUI === 'function') syncMultiSelectUI();
}

function getNormalizedCellRange(objId) {
  if (!objId || selectedObjId !== objId) return null;
  if (tableCellRange && tableCellRange.objId === objId) {
    const rMin = Math.min(tableCellRange.r1, tableCellRange.r2);
    const rMax = Math.max(tableCellRange.r1, tableCellRange.r2);
    const cMin = Math.min(tableCellRange.c1, tableCellRange.c2);
    const cMax = Math.max(tableCellRange.c1, tableCellRange.c2);
    return { rMin, rMax, cMin, cMax, count: (rMax - rMin + 1) * (cMax - cMin + 1) };
  }
  if (activeTableCell && activeTableCell.objId === objId) {
    const { r, c } = activeTableCell;
    return { rMin: r, rMax: r, cMin: c, cMax: c, count: 1 };
  }
  return null;
}

function isCellInSelectedRange(objId, r, c) {
  const rng = getNormalizedCellRange(objId);
  if (!rng) return false;
  return r >= rng.rMin && r <= rng.rMax && c >= rng.cMin && c <= rng.cMax;
}

function paintTableCellSelection(el, objId) {
  const rng = getNormalizedCellRange(objId);
  el.querySelectorAll('td[data-cell-r][data-cell-c]').forEach(cellEl => {
    const rr = Number(cellEl.dataset.cellR);
    const cc = Number(cellEl.dataset.cellC);
    const inRange = rng && rr >= rng.rMin && rr <= rng.rMax && cc >= rng.cMin && cc <= rng.cMax;
    cellEl.style.boxShadow = inRange ? 'inset 0 0 0 2px #0284c7' : '';
    cellEl.style.outline = inRange ? '1px solid #0284c7' : '';
    cellEl.style.outlineOffset = inRange ? '-1px' : '';
    cellEl.style.backgroundImage = inRange ? 'linear-gradient(rgba(2,132,199,0.16), rgba(2,132,199,0.16))' : '';
  });
  if (rng && $('insp-tbl-target-cell')) {
    $('insp-tbl-target-cell').value = `${rng.rMin},${rng.cMin}`;
  }
  document.querySelectorAll('#insp-tbl-cells [data-tbl-r]').forEach(inp => {
    const rr = Number(inp.dataset.tblR);
    const cc = Number(inp.dataset.tblC);
    const inRange = rng && rr >= rng.rMin && rr <= rng.rMax && cc >= rng.cMin && cc <= rng.cMax;
    inp.style.borderColor = inRange ? '#0284c7' : '';
    inp.style.background = inRange ? '#e0f2fe' : '';
  });
}
let zoomMode = window.innerWidth <= 1100 ? 'fit' : '3';
let zoomFactor = 3; // 300%
let showFieldPlaceholders = false;
let activeView = 'design'; // 'design' | 'form' | 'preview'

// 復原 / 重做堆疊
const undoStack = [];
const redoStack = [];

// 雲端同步資料與記憶體快取版本號（Dirty-Flag 追蹤，避免重複配置與重繪）
let cloudTemplates = [];
let printJobs = [];
let sysProducts = [];
let sysProductsVersion = 0;
let sysBatches = [];

// 商品規格拆解記憶體分配表：key -> { rawName, cleanName, weight, unit, veget, supplier, company }
const SYS_PRODUCT_SHELF_TABLE = new Map();
// 紀錄物件小寫鍵名映射表：WeakMap<record, { count: number, map: Map<lowerKey, actualKey> }>（GC 自動回收零洩漏，且直接讀最新屬性值不髒讀）
const RECORD_KEY_LUT = new WeakMap();
// 預編譯儲存格合併欄位權杖表：Map<rawTemplateText, { plain: string|null, parts: Array }>
const COMPILED_CELL_TPL_TABLE = new Map();
// 字串視覺字寬 (em) 快取表：Map<text, number>（上限 4096 筆 LRU）
const VISUAL_EM_TABLE = new Map();

// 目前連接之資料表紀錄（Excel / CSV / 商品庫 / 試算表 / 進貨拋轉）
let dbSourceLabel = '預設範例 (1 筆)';
let dbColumns = ['product_name', 'barcode', 'price', 'weight', 'unit', 'veget', 'valid_date', 'note', 'company', 'print'];
let dbRecords = [
  { company: '崇元', product_name: '範例素食商品', barcode: 'A091682503024', price: '150', weight: '300g', unit: '包', veget: '全素', valid_date: '20261231', note: '', print: 3 }
];
let dbRecordsVersion = 1;
let curRecIdx = 0;
let curSheetIdx = 0;
let activeWorkbook = null; // SheetJS workbook
let activeHandoffBatchIds = [];
let activeHandoffReceiptNo = '';
let lastBcWarnSig = '';
let worstBcOverflowRecIdx = -1;
let leftFieldSearchQuery = '';

// 列印設定狀態與快取世代計數
let startCell = 1; // 1..cols
let recordSelectedSet = new Set([0]);
let recordCopiesOverride = new Map();
let packStateVersion = 1;
const bumpPackVersion = () => { packStateVersion += 1; };

function toast(type, msg) {
  const box = $('bt-toast-box');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `bt-toast ${type === 'ok' ? 'ok' : type === 'err' ? 'err' : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function pushUndo() {
  undoStack.push(clone(template));
  if (undoStack.length > 40) undoStack.shift();
  redoStack.length = 0;
}

// 非同步防抖草稿寫入：避免每次點選或微調都同步 JSON.stringify + localStorage I/O 阻塞主執行緒；關閉頁面前自動保底沖刷
let draftSaveTimer = 0;
let draftDirty = false;
function flushLocalDraftSync() {
  if (!draftDirty) return;
  draftDirty = false;
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = 0;
  }
  try {
    localStorage.setItem(LAST_TPL_CACHE_KEY, JSON.stringify(template));
  } catch {}
}
function saveLocalDraft(immediate = false) {
  draftDirty = true;
  if (immediate === true) {
    flushLocalDraftSync();
    return;
  }
  if (draftSaveTimer) return;
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = 0;
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => flushLocalDraftSync(), { timeout: 600 });
    } else {
      flushLocalDraftSync();
    }
  }, 260);
}
window.addEventListener('pagehide', flushLocalDraftSync);
window.addEventListener('beforeunload', flushLocalDraftSync);

function pxPerMm() {
  return BASE_PX_PER_MM * zoomFactor;
}

function computeFitZoom() {
  const scrollEl = $('bt-canvas-scroll');
  const isPhone = window.innerWidth <= 560;
  let padX = isPhone ? 32 : 76;
  let padY = isPhone ? 76 : 112;
  if (scrollEl) {
    const cs = window.getComputedStyle(scrollEl);
    const pt = parseFloat(cs.paddingTop) || 16;
    const pb = parseFloat(cs.paddingBottom) || 40;
    const pl = parseFloat(cs.paddingLeft) || 24;
    const pr = parseFloat(cs.paddingRight) || 24;
    const tipEl = scrollEl.querySelector('.bt-canvas-tip');
    const nudgeEl = $('bt-pack-nudge-bar');
    const tipH = (tipEl && tipEl.offsetParent !== null) ? (tipEl.offsetHeight + 10) : 0;
    const nudgeH = (nudgeEl && !nudgeEl.classList.contains('hidden') && nudgeEl.offsetParent !== null) ? (nudgeEl.offsetHeight + 10) : 0;
    // 加上 stage-wrap padding (12px) + stock-backing margin/border (24px) + 視覺留白 (12px)
    padX = pl + pr + 28;
    padY = pt + pb + tipH + nudgeH + 48;
  }
  const availW = Math.max(180, (scrollEl?.clientWidth || (window.innerWidth - 32)) - padX);
  const availH = Math.max(140, (scrollEl?.clientHeight || (window.innerHeight * 0.55)) - padY);
  const p = template.page || {};
  const cols = Math.max(1, Number(p.cols) || 1);
  const rows = Math.max(1, Number(p.rows) || 1);
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const labelW = Number(p.labelWidth) || (pageW / cols);
  const labelH = Number(p.labelHeight) || (pageH / rows);
  // 手機窄螢幕若為單列多排小貼紙（如 1x3 99mm），優先讓單張編輯區放大至清晰可觸控；A4/A5 文件或多列拼版紙則完整容納整張紙
  const targetW = (isPhone && cols > 1 && rows === 1 && pageW <= 120)
    ? Math.min(pageW, Math.max(labelW * 1.32, labelW + 10))
    : pageW;
  const zx = availW / (targetW * BASE_PX_PER_MM);
  const zy = availH / (Math.max(pageH, labelH) * BASE_PX_PER_MM);
  const minFloor = (pageW >= 130 || pageH >= 130) ? 0.16 : 0.72;
  return Math.max(minFloor, Math.min(4, Math.floor(Math.min(zx, zy) * 100) / 100));
}

function openMobileDrawer(which) {
  const left = $('bt-left-pane');
  const right = $('bt-right-pane');
  const bd = $('bt-drawer-backdrop');
  if (!left || !right || !bd) return;
  const openLeft = which === 'left' && !left.classList.contains('drawer-open');
  const openRight = which === 'right' && !right.classList.contains('drawer-open');
  left.classList.toggle('drawer-open', openLeft);
  right.classList.toggle('drawer-open', openRight);
  bd.classList.toggle('hidden', !openLeft && !openRight);
  $('btn-toggle-left-drawer')?.classList.toggle('active', openLeft);
  $('btn-toggle-right-drawer')?.classList.toggle('active', openRight);
}

function closeMobileDrawers() {
  $('bt-left-pane')?.classList.remove('drawer-open');
  $('bt-right-pane')?.classList.remove('drawer-open');
  $('bt-drawer-backdrop')?.classList.add('hidden');
  $('btn-toggle-left-drawer')?.classList.remove('active');
  $('btn-toggle-right-drawer')?.classList.remove('active');
}

// 避免 Excel 數字型態日期或長條碼出現 .0 或科學記號
function normalizeCellValue(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    if (Number.isInteger(val)) return String(val);
    const fixed = val.toFixed(6).replace(/\.?0+$/, '');
    return fixed;
  }
  const s = String(val).trim();
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, '');
  return s;
}

function getRecordKeyLut(record) {
  const keys = Object.keys(record);
  let entry = RECORD_KEY_LUT.get(record);
  if (!entry || entry.count !== keys.length) {
    const map = new Map();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      map.set(k.toLowerCase(), k);
    }
    entry = { count: keys.length, map };
    RECORD_KEY_LUT.set(record, entry);
  }
  return entry.map;
}

function lookupRecordField(record, fieldName) {
  if (!record || !fieldName) return undefined;
  if (fieldName in record && record[fieldName] !== undefined) return record[fieldName];
  const lower = fieldName.toLowerCase();
  const keyMap = getRecordKeyLut(record);
  const directKey = keyMap.get(lower);
  if (directKey !== undefined && record[directKey] !== undefined) return record[directKey];
  const aliases = ALIAS_LOOKUP_TABLE.get(lower);
  if (aliases) {
    for (let i = 0; i < aliases.length; i++) {
      const ak = keyMap.get(aliases[i]);
      if (ak !== undefined && record[ak] !== undefined) return record[ak];
    }
  }
  return undefined;
}

function formatClock(format = 'YYYYMMDD', offsetDays = 0) {
  const d = new Date(Date.now() + (Number(offsetDays) || 0) * 86400 * 1000);
  const iso = getTaipeiDateISO(d.toISOString()); // YYYY-MM-DD
  const [y, m, day] = iso.split('-');
  if (format === 'YYYY/MM/DD') return `${y}/${m}/${day}`;
  if (format === 'ROC') return `${Number(y) - 1911}.${m}.${day}`;
  return `${y}${m}${day}`;
}

function formatSerial(startVal = '1', step = 1, serialIdx = 0, base36 = false) {
  const s = String(startVal || '1');
  if (base36) {
    const n = parseInt(s, 36);
    if (Number.isNaN(n)) return s;
    return (n + serialIdx * (Number(step) || 1)).toString(36).toUpperCase().padStart(s.length, '0');
  }
  const match = s.match(/^(.*?)(\d+)$/);
  if (!match) return String((Number(s) || 0) + serialIdx * (Number(step) || 1));
  const [, prefix, numPart] = match;
  const next = Math.max(0, parseInt(numPart, 10) + serialIdx * (Number(step) || 1));
  return prefix + String(next).padStart(numPart.length, '0');
}

/**
 * 解析物件的多子字串 (Multi-SubStrings) 串接結果 (F4-01 ~ F4-03)
 */
export function resolveObjectValue(obj, record, serialIdx = 0) {
  const subs = Array.isArray(obj.subStrings) && obj.subStrings.length
    ? obj.subStrings
    : [{ id: 'ss_def', type: 'embedded', value: obj.text || '' }];

  return subs.map(ss => {
    let raw = '';
    if (ss.type === 'embedded') {
      raw = ss.value ?? '';
    } else if (ss.type === 'db_field') {
      const v = lookupRecordField(record, ss.field);
      raw = (v !== undefined && v !== '') ? normalizeCellValue(v) : (ss.sample ?? '');
    } else if (ss.type === 'clock') {
      raw = formatClock(ss.clockFormat || 'YYYYMMDD', ss.offsetDays || 0);
    } else if (ss.type === 'serial') {
      raw = formatSerial(ss.serialStart || '001', ss.serialStep || 1, serialIdx, Boolean(ss.base36));
    } else if (ss.type === 'named') {
      const found = (template.namedSources || []).find(n => n.name === ss.namedKey);
      const fromRec = lookupRecordField(record, ss.namedKey);
      raw = (fromRec !== undefined && fromRec !== '') ? normalizeCellValue(fromRec) : (found?.value ?? ss.sample ?? '');
    }
    raw = String(raw ?? '');
    if (ss.trim) raw = raw.trim();
    if (ss.maxLen && Number(ss.maxLen) > 0) raw = raw.slice(0, Number(ss.maxLen));
    if (!raw) return '';
    return `${ss.prefix || ''}${raw}${ss.suffix || ''}`;
  }).join('');
}

// ---------------- 尺規、參考線與畫布渲染 (Region 3) ----------------
let lastTouchTap = { key: '', time: 0, x: 0, y: 0 };

function bindDoubleActivate(el, tapKey, handler) {
  if (!el) return;
  el.addEventListener('dblclick', handler);
  let downX = 0, downY = 0;
  el.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    downX = e.clientX;
    downY = e.clientY;
  }, { passive: true });
  el.addEventListener('pointerup', e => {
    if (e.pointerType !== 'touch') return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 12) return;
    const now = Date.now();
    if (
      lastTouchTap.key === tapKey &&
      (now - lastTouchTap.time) < 350 &&
      Math.hypot(e.clientX - lastTouchTap.x, e.clientY - lastTouchTap.y) < 28
    ) {
      lastTouchTap = { key: '', time: 0, x: 0, y: 0 };
      handler(e);
    } else {
      lastTouchTap = { key: tapKey, time: now, x: e.clientX, y: e.clientY };
    }
  });
}

function roundMm(val, step = 0.1) {
  return Math.round(val / step) * step;
}

function ensureGuides() {
  if (!template.page) template.page = {};
  if (!Array.isArray(template.page.guidesX)) template.page.guidesX = [];
  if (!Array.isArray(template.page.guidesY)) template.page.guidesY = [];
  template.page.guidesX = [...new Set(template.page.guidesX.map(v => Number(Number(v).toFixed(1))).filter(Number.isFinite))].sort((a, b) => a - b);
  template.page.guidesY = [...new Set(template.page.guidesY.map(v => Number(Number(v).toFixed(1))).filter(Number.isFinite))].sort((a, b) => a - b);
  return { guidesX: template.page.guidesX, guidesY: template.page.guidesY };
}

let lastRulerSig = '';

function renderRulers() {
  const ppm = pxPerMm();
  const topR = $('bt-ruler-top');
  const leftR = $('bt-ruler-left');
  const stage = $('bt-label-stage');
  if (!topR || !leftR || !stage) return;

  const topRect = topR.getBoundingClientRect();
  const leftRect = leftR.getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();

  // 以單張標籤左上角 (0, 0) 為尺規 0 mm 原點，捲動與縮放皆 1:1 對齊
  const originX = stageRect.width > 0 ? (stageRect.left - topRect.left) : 32;
  const originY = stageRect.height > 0 ? (stageRect.top - leftRect.top) : 34;

  const { guidesX, guidesY } = ensureGuides();
  const p = template.page || {};
  const stepMm = ppm < 2.2 ? 5 : (ppm < 4.5 ? 2 : 1);
  const rulerSig = `${Math.round(originX)}|${Math.round(originY)}|${Math.round(topRect.width)}|${Math.round(leftRect.height)}|${ppm.toFixed(3)}|${stepMm}|${p.pageWidth}|${p.pageHeight}|${p.marginLeft}|${p.marginRight}|${p.marginTop}|${p.marginBottom}|${guidesX.join(',')}|${guidesY.join(',')}`;
  if (rulerSig === lastRulerSig && topR.childElementCount > 0 && leftR.childElementCount > 0) return;
  lastRulerSig = rulerSig;

  const minMmX = Math.floor((Math.floor(-originX / ppm) - 1) / stepMm) * stepMm;
  const maxMmX = Math.ceil(((topRect.width || 900) - originX) / ppm) + stepMm;
  const minMmY = Math.floor((Math.floor(-originY / ppm) - 1) / stepMm) * stepMm;
  const maxMmY = Math.ceil(((leftRect.height || 640) - originY) / ppm) + stepMm;

  let topHtml = '';
  for (let mm = minMmX; mm <= maxMmX; mm += stepMm) {
    const x = Math.round(originX + mm * ppm);
    const is10 = mm % 10 === 0;
    const is5 = mm % 5 === 0;
    const h = is10 ? 12 : is5 ? 8 : 4;
    const col = mm === 0 ? '#0284c7' : '#64748b';
    topHtml += `<div style="position:absolute;left:${x}px;bottom:0;width:1px;height:${h}px;background:${col};pointer-events:none;"></div>`;
    if (is10) topHtml += `<span style="position:absolute;left:${x + 2}px;top:1px;pointer-events:none;${mm === 0 ? 'color:#0284c7;font-weight:700;' : ''}">${mm}</span>`;
  }
  for (const gx of guidesX) {
    const x = Math.round(originX + gx * ppm);
    topHtml += `<div class="bt-ruler-guide-tick-x" style="left:${x}px;"></div>`;
  }
  topHtml += `<div id="bt-ruler-hair-x" class="bt-ruler-hair-x hidden"></div>`;
  topR.innerHTML = topHtml;

  let leftHtml = '';
  for (let mm = minMmY; mm <= maxMmY; mm += stepMm) {
    const y = Math.round(originY + mm * ppm);
    const is10 = mm % 10 === 0;
    const is5 = mm % 5 === 0;
    const w = is10 ? 12 : is5 ? 8 : 4;
    const col = mm === 0 ? '#0284c7' : '#64748b';
    leftHtml += `<div style="position:absolute;top:${y}px;right:0;height:1px;width:${w}px;background:${col};pointer-events:none;"></div>`;
    if (is10) leftHtml += `<span style="position:absolute;top:${y + 1}px;left:1px;pointer-events:none;${mm === 0 ? 'color:#0284c7;font-weight:700;' : ''}">${mm}</span>`;
  }
  for (const gy of guidesY) {
    const y = Math.round(originY + gy * ppm);
    leftHtml += `<div class="bt-ruler-guide-tick-y" style="top:${y}px;"></div>`;
  }
  leftHtml += `<div id="bt-ruler-hair-y" class="bt-ruler-hair-y hidden"></div>`;
  leftR.innerHTML = leftHtml;
  if (typeof mountRulerMarginSliders === 'function') mountRulerMarginSliders();
}

function getGuideStageOrigin() {
  const mount = $('bt-guides-mount');
  const stage = $('bt-label-stage');
  if (!mount || !stage) return { ox: 0, oy: 0 };
  const mr = mount.getBoundingClientRect();
  const sr = stage.getBoundingClientRect();
  return {
    ox: sr.width > 0 ? (sr.left - mr.left) : 32,
    oy: sr.height > 0 ? (sr.top - mr.top) : 34
  };
}

function syncGuidesPosition() {
  const mount = $('bt-guides-mount');
  if (!mount) return;
  const ppm = pxPerMm();
  const { ox, oy } = getGuideStageOrigin();
  mount.querySelectorAll('.bt-guide-x[data-mm]').forEach(el => {
    el.style.left = `${ox + Number(el.dataset.mm) * ppm}px`;
  });
  mount.querySelectorAll('.bt-guide-y[data-mm]').forEach(el => {
    el.style.top = `${oy + Number(el.dataset.mm) * ppm}px`;
  });
}

function renderGuides() {
  const mount = $('bt-guides-mount');
  if (!mount) return;
  const ppm = pxPerMm();
  const { ox, oy } = getGuideStageOrigin();
  const { guidesX, guidesY } = ensureGuides();
  mount.innerHTML = '';

  const totalGuides = guidesX.length + guidesY.length;
  const clearBtn = $('tb-clear-guides');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', totalGuides === 0);
    if (totalGuides > 0) clearBtn.textContent = `📏 清除參考線 (${totalGuides})`;
  }

  guidesX.forEach((gx, idx) => {
    const el = document.createElement('div');
    el.className = 'bt-guide-x';
    el.dataset.mm = String(gx);
    el.style.left = `${ox + gx * ppm}px`;
    el.title = `垂直參考線 X = ${gx.toFixed(1)} mm（拖曳移動 · 點兩下或拖回左側尺規移除）`;
    el.innerHTML = `<span class="bt-guide-badge">X ${gx.toFixed(1)}</span>`;
    attachExistingGuideInteractions(el, 'x', idx);
    mount.appendChild(el);
  });

  guidesY.forEach((gy, idx) => {
    const el = document.createElement('div');
    el.className = 'bt-guide-y';
    el.dataset.mm = String(gy);
    el.style.top = `${oy + gy * ppm}px`;
    el.title = `水平參考線 Y = ${gy.toFixed(1)} mm（拖曳移動 · 點兩下或拖回上方尺規移除）`;
    el.innerHTML = `<span class="bt-guide-badge">Y ${gy.toFixed(1)}</span>`;
    attachExistingGuideInteractions(el, 'y', idx);
    mount.appendChild(el);
  });
}

function attachExistingGuideInteractions(el, axis, idx) {
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ppm = pxPerMm();
    const stageRect = $('bt-label-stage').getBoundingClientRect();
    const topRect = $('bt-ruler-top').getBoundingClientRect();
    const leftRect = $('bt-ruler-left').getBoundingClientRect();
    const { ox, oy } = getGuideStageOrigin();
    const tip = $('bt-snap-tooltip');
    const badge = el.querySelector('.bt-guide-badge');
    const arr = axis === 'x' ? template.page.guidesX : template.page.guidesY;
    let curVal = arr[idx];
    let moved = false;
    let undoSaved = false;
    let willRemove = false;
    el.classList.add('active');

    const onMove = ev => {
      if (!undoSaved) { pushUndo(); undoSaved = true; }
      moved = true;
      const step = ev.shiftKey ? 0.5 : 0.1;
      if (axis === 'x') {
        willRemove = ev.clientX <= leftRect.right + 2;
        curVal = Number(roundMm((ev.clientX - stageRect.left) / ppm, step).toFixed(1));
        el.dataset.mm = String(curVal);
        el.style.left = `${ox + curVal * ppm}px`;
        el.style.opacity = willRemove ? '0.35' : '1';
        if (badge) badge.textContent = willRemove ? '✕ 移除' : `X ${curVal.toFixed(1)}`;
        tip.textContent = willRemove ? '放開滑鼠以移除此垂直參考線' : `垂直參考線 X: ${curVal.toFixed(1)} mm（拖回左側尺規移除）`;
      } else {
        willRemove = ev.clientY <= topRect.bottom + 2;
        curVal = Number(roundMm((ev.clientY - stageRect.top) / ppm, step).toFixed(1));
        el.dataset.mm = String(curVal);
        el.style.top = `${oy + curVal * ppm}px`;
        el.style.opacity = willRemove ? '0.35' : '1';
        if (badge) badge.textContent = willRemove ? '✕ 移除' : `Y ${curVal.toFixed(1)}`;
        tip.textContent = willRemove ? '放開滑鼠以移除此水平參考線' : `水平參考線 Y: ${curVal.toFixed(1)} mm（拖回上方尺規移除）`;
      }
      tip.style.left = `${ev.clientX + 12}px`;
      tip.style.top = `${ev.clientY + 12}px`;
      tip.classList.remove('hidden');
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      el.classList.remove('active');
      tip.classList.add('hidden');
      if (!moved) return;
      if (willRemove) {
        arr.splice(idx, 1);
      } else {
        arr[idx] = curVal;
      }
      ensureGuides();
      renderGuides();
      renderRulers();
      saveLocalDraft();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  const removeSelf = e => {
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    const arr = axis === 'x' ? template.page.guidesX : template.page.guidesY;
    arr.splice(idx, 1);
    ensureGuides();
    renderGuides();
    renderRulers();
    saveLocalDraft();
  };
  bindDoubleActivate(el, `guide:${axis}:${idx}`, removeSelf);
  el.addEventListener('contextmenu', removeSelf);
}

function classifyCellTokenKind(rawKey) {
  const key = rawKey.trim();
  if (key === 'company' || key === '公司' || key === 'supplier' || key === '供應商' || key === '品牌') return { kind: 1, key };
  if (key === 'product_name' || key === 'porduct_name' || key === '品名' || key === '商品名稱' || key === '名稱') return { kind: 2, key };
  if (key === 'weight' || key === '重量' || key === 'spec' || key === '規格' || key === '容量') return { kind: 3, key };
  if (key === 'unit' || key === '單位' || key === '包裝') return { kind: 4, key };
  if (key === 'veget' || key === '素食' || key === '素別' || key === '素食別') return { kind: 5, key };
  if (key === 'price' || key === '售價' || key === '訂價' || key === '價格' || key === '單價') return { kind: 6, key };
  if (key === 'barcode' || key === '條碼' || key === '商品條碼') return { kind: 7, key };
  if (key === 'category' || key === '分類') return { kind: 8, key };
  if (key === 'valid_date' || key === '效期' || key === '有效日期') return { kind: 9, key };
  if (key === 'note' || key === 'extra_line' || key === '備註' || key === '第3行' || key === '第三行' || key === '產地') return { kind: 10, key };
  return { kind: 0, key };
}

function getCompiledCellTemplate(rawStr) {
  let compiled = COMPILED_CELL_TPL_TABLE.get(rawStr);
  if (compiled) return compiled;
  if (!rawStr.includes('{{') && !rawStr.includes('«')) {
    compiled = { plain: rawStr, parts: null };
  } else {
    const parts = [];
    const re = /\{\{\s*([^}]+?)\s*\}\}|«\s*([^»]+?)\s*»/g;
    let lastIdx = 0;
    let m;
    while ((m = re.exec(rawStr)) !== null) {
      if (m.index > lastIdx) parts.push({ isToken: false, lit: rawStr.slice(lastIdx, m.index) });
      const info = classifyCellTokenKind(m[1] || m[2] || '');
      parts.push({ isToken: true, kind: info.kind, key: info.key });
      lastIdx = re.lastIndex;
    }
    if (lastIdx < rawStr.length) parts.push({ isToken: false, lit: rawStr.slice(lastIdx) });
    compiled = { plain: null, parts };
  }
  if (COMPILED_CELL_TPL_TABLE.size > 1024) COMPILED_CELL_TPL_TABLE.clear();
  COMPILED_CELL_TPL_TABLE.set(rawStr, compiled);
  return compiled;
}

function measureVisualEmCached(str) {
  const s = String(str || '');
  if (!s) return 0;
  const hit = VISUAL_EM_TABLE.get(s);
  if (hit !== undefined) return hit;
  let em = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) || 0;
    if (code > 0x2E7F || (code >= 0xFF01 && code <= 0xFF60)) {
      em += 1.04;
    } else if (code === 0x57 || code === 0x4D || code === 0x40 || code === 0x25 || code === 0x26) {
      em += 0.92; // W, M, @, %, &
    } else if (code >= 0x41 && code <= 0x5A) {
      em += 0.76; // A-Z
    } else if ((code >= 0x30 && code <= 0x39) || code === 0x24 || code === 0x2B || code === 0x3D) {
      em += 0.68; // 0-9, $, +, =
    } else if (code === 0x20 || code === 0x2E || code === 0x2C || code === 0x3A || code === 0x3B || code === 0x21 || code === 0x7C) {
      em += 0.38; // space & narrow punctuation
    } else {
      em += 0.60;
    }
  }
  if (VISUAL_EM_TABLE.size >= 4096) {
    const firstKey = VISUAL_EM_TABLE.keys().next().value;
    if (firstKey !== undefined) VISUAL_EM_TABLE.delete(firstKey);
  }
  VISUAL_EM_TABLE.set(s, em);
  return em;
}

function resolveTableCellText(rawText, rec) {
  const rawStr = String(rawText ?? '');
  if (!rawStr) return '';
  const compiled = getCompiledCellTemplate(rawStr);
  if (compiled.plain !== null) return compiled.plain;

  const r = rec || {};
  let hasRealRec = false;
  for (const _k in r) { hasRealRec = true; break; }
  let hadEmptyToken = false;
  const pick = (val, fallback) => {
    const out = val !== undefined && val !== null ? String(val).trim() : (hasRealRec ? '' : fallback);
    if (!out) hadEmptyToken = true;
    return out;
  };

  let out = '';
  const parts = compiled.parts;
  for (let i = 0; i < parts.length; i++) {
    const pt = parts[i];
    if (!pt.isToken) {
      out += pt.lit;
      continue;
    }
    switch (pt.kind) {
      case 1: out += pick(r.company ?? r.supplier, '崇元'); break;
      case 2: out += pick(r.porduct_name ?? r.product_name ?? r.name, '示範商品'); break;
      case 3: out += pick(r.weight ?? r.spec, '300g'); break;
      case 4: out += pick(r.unit, '包'); break;
      case 5: out += pick(r.veget, '全素'); break;
      case 6: out += pick(r.price, '250'); break;
      case 7: out += pick(r.barcode, '471000000001'); break;
      case 8: out += pick(r.category, '一般類'); break;
      case 9: out += pick(r.valid_date, ''); break;
      case 10: out += pick(r.note ?? r.extra_line, ''); break;
      default: out += pick(lookupRecordField(r, pt.key), ''); break;
    }
  }
  // 若有佔位符為空值，自動收合多餘斜線分隔符（例：150g//全素 → 150g/全素）；若整段僅剩換行或斜線則收合為空字串避免空白行
  if (hadEmptyToken) {
    if (out.replace(/[\s/]+/g, '') === '') return '';
    out = out
      .split(/\r?\n/)
      .map(line => line.replace(/\/{2,}/g, '/').replace(/^\s*\/\s*|\s*\/\s*$/g, '').trim())
      .join('\n');
  }
  return out;
}

function getStrokeMm(obj, def) {
  const raw = obj ? obj.strokeMm : undefined;
  if (raw === undefined || raw === null || raw === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : def;
}
function isNoStroke(obj, def) {
  return getStrokeMm(obj, def) <= 0 || obj.strokeStyle === 'none';
}
let activeRectSides = new Set(['all']);
let activeTblSides = new Set(['all']);
let objectClipboard = null;

function getRectSideSpec(obj, side) {
  const defMm = getStrokeMm(obj, 0.25);
  const defStyle = obj?.strokeStyle || 'solid';
  const defColor = obj?.strokeColor || '#000000';
  const b = obj?.borders?.[side];
  if (!b) return { widthMm: defMm, style: defStyle, color: defColor };
  const w = (b.widthMm === undefined || b.widthMm === null || b.widthMm === '' || !Number.isFinite(Number(b.widthMm))) ? defMm : Math.max(0, Number(b.widthMm));
  return { widthMm: w, style: b.style || defStyle, color: b.color || defColor };
}

function formatRectSideCss(spec, isPrint, ppm) {
  if (!spec || spec.widthMm <= 0 || spec.style === 'none') return 'none';
  const unit = isPrint ? `${spec.widthMm.toFixed(3)}mm` : `${Math.max(1, spec.widthMm * ppm)}px`;
  return `${unit} ${spec.style} ${spec.color}`;
}

function syncRectSideUI(obj) {
  if (!obj || obj.type !== 'rect') return;
  const isAll = activeRectSides.has('all') || activeRectSides.size === 0;
  document.querySelectorAll('#insp-rect-sides [data-rect-side]').forEach(btn => {
    const side = btn.dataset.rectSide;
    btn.classList.toggle('active', side === 'all' ? isAll : (!isAll && activeRectSides.has(side)));
  });
  const pv = $('insp-rect-preview');
  if (pv) {
    const cssSide = side => {
      const sp = getRectSideSpec(obj, side);
      if (sp.widthMm <= 0 || sp.style === 'none') return '1px dashed #e2e8f0';
      return `${Math.max(1, Math.min(4, Math.round(sp.widthMm * 2.5)))}px ${sp.style} ${sp.color}`;
    };
    pv.style.borderTop = cssSide('t');
    pv.style.borderRight = cssSide('r');
    pv.style.borderBottom = cssSide('b');
    pv.style.borderLeft = cssSide('l');
  }
  const refSide = isAll ? null : Array.from(activeRectSides)[0];
  const spec = refSide ? getRectSideSpec(obj, refSide) : {
    widthMm: getStrokeMm(obj, 0.3),
    style: obj.strokeStyle || 'solid',
    color: obj.strokeColor || '#000000'
  };
  if ($('insp-stroke-mm')) $('insp-stroke-mm').value = spec.widthMm;
  if ($('insp-stroke-style')) $('insp-stroke-style').value = spec.style;
  if ($('insp-stroke-color')) $('insp-stroke-color').value = spec.color;
}

function applyRectStrokePatch(obj, patch) {
  if (!obj || obj.type !== 'rect') return;
  const isAll = activeRectSides.has('all') || activeRectSides.size === 0;
  if (isAll) {
    if (patch.widthMm !== undefined) obj.strokeMm = patch.widthMm;
    if (patch.style !== undefined) obj.strokeStyle = patch.style;
    if (patch.color !== undefined) obj.strokeColor = patch.color;
    if (obj.borders) {
      ['t', 'r', 'b', 'l'].forEach(side => {
        const cur = getRectSideSpec(obj, side);
        obj.borders[side] = {
          widthMm: patch.widthMm !== undefined ? patch.widthMm : cur.widthMm,
          style: patch.style !== undefined ? patch.style : cur.style,
          color: patch.color !== undefined ? patch.color : cur.color
        };
      });
    }
  } else {
    if (!obj.borders) obj.borders = {};
    ['t', 'r', 'b', 'l'].forEach(side => {
      if (!obj.borders[side]) obj.borders[side] = getRectSideSpec(obj, side);
    });
    activeRectSides.forEach(side => {
      if (side === 'all') return;
      const cur = obj.borders[side] || getRectSideSpec(obj, side);
      obj.borders[side] = {
        widthMm: patch.widthMm !== undefined ? patch.widthMm : cur.widthMm,
        style: patch.style !== undefined ? patch.style : cur.style,
        color: patch.color !== undefined ? patch.color : cur.color
      };
    });
  }
  syncRectSideUI(obj);
}

function getActiveTableTargetCells(obj) {
  const rng = getNormalizedCellRange(obj.id);
  if (rng && rng.count > 0) {
    const list = [];
    for (let r = rng.rMin; r <= rng.rMax; r++) {
      for (let c = rng.cMin; c <= rng.cMax; c++) list.push({ r, c });
    }
    return list;
  }
  if (activeTableCell && activeTableCell.objId === obj.id) return [{ r: activeTableCell.r, c: activeTableCell.c }];
  return [{ r: 0, c: 0 }];
}

function ensureInlineCellObj(obj, r, c) {
  obj.cells = Array.isArray(obj.cells) ? obj.cells : [];
  if (!Array.isArray(obj.cells[r])) obj.cells[r] = [];
  let raw = obj.cells[r][c];
  if (!raw || typeof raw !== 'object') {
    raw = {
      vAlign: 'middle',
      hAlign: 'left',
      paddingMm: 1.5,
      runs: [{ text: String(raw ?? ''), font: 'Microsoft JhengHei', weight: 400, sizePt: Number(obj.fontPt) || 8, color: '#000000' }]
    };
    obj.cells[r][c] = raw;
  }
  if (!Array.isArray(raw.runs) || !raw.runs.length) {
    raw.runs = [{ text: String(raw.text ?? ''), font: 'Microsoft JhengHei', weight: 400, sizePt: Number(obj.fontPt) || 8, color: '#000000' }];
  }
  return raw;
}

let activeInlineRunIdx = 0; // number index or 'all'

function renderInlineRunsBar(obj, cell) {
  const bar = $('insp-cell-runs-bar');
  if (!bar) return;
  const runs = Array.isArray(cell?.runs) ? cell.runs : [];
  if (runs.length <= 1) {
    activeInlineRunIdx = 0;
  } else if (activeInlineRunIdx !== 'all' && (typeof activeInlineRunIdx !== 'number' || activeInlineRunIdx < 0 || activeInlineRunIdx >= runs.length)) {
    activeInlineRunIdx = 0;
  }
  const pills = [];
  if (runs.length > 1) {
    runs.forEach((rn, i) => {
      const labelTxt = String(rn.text ?? '').replace(/\r?\n/g, '↵').trim() || `第${i + 1}段`;
      const short = labelTxt.length > 10 ? labelTxt.slice(0, 10) + '…' : labelTxt;
      pills.push(`<button type="button" class="bt-run-pill${activeInlineRunIdx === i ? ' active' : ''}" data-run-idx="${i}" title="僅調整此段：${labelTxt.replace(/"/g, '&quot;')}">${i + 1}. ${short}</button>`);
    });
    pills.push(`<button type="button" class="bt-run-pill${activeInlineRunIdx === 'all' ? ' active' : ''}" data-run-idx="all" title="一次套用全部段落">全部</button>`);
  }
  pills.push(`<button type="button" class="bt-run-pill is-util" data-run-act="add" title="在此格新增一個獨立樣式段落">＋分段</button>`);
  const rawCombined = runs.map(x => x.text ?? '').join('');
  if (rawCombined.includes('\n')) {
    pills.push(`<button type="button" class="bt-run-pill is-util" data-run-act="split" title="依換行拆成獨立段落，每行可個別調字級與顏色">✂拆行</button>`);
  }
  bar.innerHTML = pills.join('');

  bar.querySelectorAll('[data-run-idx]').forEach(btn => {
    btn.onclick = () => {
      const v = btn.dataset.runIdx;
      activeInlineRunIdx = v === 'all' ? 'all' : Number(v);
      syncCellInlineRichUI(obj);
    };
  });
  bar.querySelector('[data-run-act="add"]')?.addEventListener('click', () => {
    pushUndo();
    const targets = getActiveTableTargetCells(obj);
    targets.forEach(({ r, c }) => {
      const cObj = ensureInlineCellObj(obj, r, c);
      cObj.runs.push({ text: '新文字', font: cObj.runs[0]?.font || 'Microsoft JhengHei', weight: 400, sizePt: Number(obj.fontPt) || 14, color: '#000000' });
      activeInlineRunIdx = cObj.runs.length - 1;
    });
    syncCellInlineRichUI(obj);
    renderCanvasKeepFocus();
  });
  bar.querySelector('[data-run-act="split"]')?.addEventListener('click', () => {
    pushUndo();
    const targets = getActiveTableTargetCells(obj);
    targets.forEach(({ r, c }) => {
      const cObj = ensureInlineCellObj(obj, r, c);
      const nextRuns = [];
      cObj.runs.forEach(rn => {
        const parts = String(rn.text ?? '').split(/(\r?\n)/);
        let buf = '';
        for (let i = 0; i < parts.length; i++) {
          buf += parts[i];
          if (parts[i] === '\n' || parts[i] === '\r\n' || i === parts.length - 1) {
            if (buf.length) nextRuns.push({ ...rn, text: buf });
            buf = '';
          }
        }
      });
      if (nextRuns.length) cObj.runs = nextRuns;
    });
    activeInlineRunIdx = 0;
    syncCellInlineRichUI(obj);
    renderCanvasKeepFocus();
    toast('ok', '已依換行拆成獨立段落，點上方膠囊即可個別調整！');
  });
}

function syncCellInlineRichUI(obj) {
  if (!obj || obj.type !== 'table') return;
  const target = getActiveTableTargetCells(obj)[0] || { r: 0, c: 0 };
  if ($('insp-cell-badge')) $('insp-cell-badge').textContent = `R${target.r + 1} C${target.c + 1}`;
  const raw = obj.cells?.[target.r]?.[target.c];
  const isObj = raw && typeof raw === 'object';
  const runs = isObj && Array.isArray(raw.runs) ? raw.runs : null;
  renderInlineRunsBar(obj, isObj ? raw : { runs: [{ text: String(raw ?? '') }] });
  const isSingleRun = runs && activeInlineRunIdx !== 'all' && runs[activeInlineRunIdx];
  const refRun = isSingleRun ? runs[activeInlineRunIdx] : (runs?.[0] || null);
  const displayText = isSingleRun
    ? String(refRun.text ?? '')
    : (runs ? runs.map(x => x.text ?? '').join('') : String(isObj ? (raw.text ?? '') : (raw ?? '')));
  if ($('insp-cell-text') && document.activeElement !== $('insp-cell-text')) $('insp-cell-text').value = displayText;
  if ($('insp-cell-font')) $('insp-cell-font').value = refRun?.font || 'Microsoft JhengHei';
  if ($('insp-cell-pt') && document.activeElement !== $('insp-cell-pt')) $('insp-cell-pt').value = refRun?.sizePt ?? Number(obj.fontPt) ?? 10;
  if ($('insp-cell-bold')) $('insp-cell-bold').classList.toggle('active', Boolean((Number(refRun?.weight) || 400) >= 700 || refRun?.bold));
  if ($('insp-cell-italic')) $('insp-cell-italic').classList.toggle('active', Boolean(refRun?.italic));
  if ($('insp-cell-under')) $('insp-cell-under').classList.toggle('active', Boolean(refRun?.underline));
  if ($('insp-cell-color')) $('insp-cell-color').value = refRun?.color || '#000000';
  if ($('insp-cell-bg')) $('insp-cell-bg').value = (isObj && raw.bgColor) ? raw.bgColor : '#ffffff';
  if ($('insp-cell-halign')) $('insp-cell-halign').value = (isObj && (raw.hAlign || raw.align)) || 'left';
  if ($('insp-cell-valign')) $('insp-cell-valign').value = (isObj && raw.vAlign) || 'middle';
}

function syncTblSideUI(obj) {
  if (!obj || obj.type !== 'table') return;
  const isAll = activeTblSides.has('all') || activeTblSides.size === 0;
  document.querySelectorAll('#insp-tbl-sides [data-tbl-side]').forEach(btn => {
    const side = btn.dataset.tblSide;
    btn.classList.toggle('active', side === 'all' ? isAll : (!isAll && activeTblSides.has(side)));
  });
  if (isAll) {
    if ($('insp-tbl-stroke')) $('insp-tbl-stroke').value = getStrokeMm(obj, 0.25);
    if ($('insp-tbl-style')) $('insp-tbl-style').value = obj.strokeStyle || 'solid';
    if ($('insp-tbl-color')) $('insp-tbl-color').value = obj.strokeColor || '#334155';
  } else {
    const refSide = Array.from(activeTblSides)[0];
    const target = getActiveTableTargetCells(obj)[0];
    const raw = obj.cells?.[target.r]?.[target.c];
    const b = (raw && typeof raw === 'object' && raw.borders?.[refSide]) || null;
    if ($('insp-tbl-stroke')) $('insp-tbl-stroke').value = b ? (b.widthMm ?? 0) : getStrokeMm(obj, 0.25);
    if ($('insp-tbl-style')) $('insp-tbl-style').value = b ? (b.style || 'solid') : (obj.strokeStyle || 'solid');
    if ($('insp-tbl-color')) $('insp-tbl-color').value = b ? (b.color || '#334155') : (obj.strokeColor || '#334155');
  }
}

function applyTblStrokePatch(obj, patch) {
  if (!obj || obj.type !== 'table') return;
  const isAll = activeTblSides.has('all') || activeTblSides.size === 0;
  if (isAll) {
    if (patch.widthMm !== undefined) obj.strokeMm = patch.widthMm;
    if (patch.style !== undefined) obj.strokeStyle = patch.style;
    if (patch.color !== undefined) obj.strokeColor = patch.color;
  } else {
    obj.cells = Array.isArray(obj.cells) ? obj.cells : [];
    const targets = getActiveTableTargetCells(obj);
    targets.forEach(({ r, c }) => {
      if (!Array.isArray(obj.cells[r])) obj.cells[r] = [];
      let raw = obj.cells[r][c];
      if (!raw || typeof raw !== 'object') {
        raw = { text: String(raw ?? '') };
        obj.cells[r][c] = raw;
      }
      if (!raw.borders) raw.borders = {};
      activeTblSides.forEach(side => {
        if (side === 'all') return;
        const prev = raw.borders[side] || {
          widthMm: getStrokeMm(obj, 0.25),
          style: obj.strokeStyle || 'solid',
          color: obj.strokeColor || '#334155'
        };
        const nextStyle = patch.style !== undefined ? patch.style : prev.style;
        const nextWidth = patch.widthMm !== undefined ? patch.widthMm : (nextStyle === 'none' ? 0 : prev.widthMm);
        raw.borders[side] = {
          widthMm: nextStyle === 'none' ? 0 : nextWidth,
          style: nextWidth <= 0 && patch.style === undefined ? 'none' : nextStyle,
          color: patch.color !== undefined ? patch.color : prev.color
        };
      });
    });
  }
  syncTblSideUI(obj);
}

function buildTableHtml(obj, rec, isPrint, ppm, showSelection = false, interactive = false) {
  const rows = Math.max(1, Number(obj.rows) || 3);
  const cols = Math.max(1, Number(obj.cols) || 2);
  const cells = Array.isArray(obj.cells) ? obj.cells : [];
  const ptToMm = 25.4 / 72;
  const strokeNum = getStrokeMm(obj, 0.25);
  const tblNoStroke = isNoStroke(obj, 0.25);
  const strokeUnit = isPrint ? `${strokeNum.toFixed(3)}mm` : `${Math.max(1, strokeNum * ppm)}px`;
  const strokeStyle = obj.strokeStyle || 'solid';
  const strokeColor = obj.strokeColor || '#334155';
  const defaultFontMm = (Number(obj.fontPt) || 8) * ptToMm;
  const defaultFontSize = isPrint ? `${defaultFontMm.toFixed(3)}mm` : `${Math.max(6, defaultFontMm * ppm)}px`;
  const headerRow = Boolean(obj.headerRow);
  const hBg = obj.headerBg || '#1e293b';
  const hFg = obj.headerColor || '#ffffff';
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const totalW = Number(obj.w) || 80;
  const totalH = Number(obj.h) || 28;
  const colWidths = Array.isArray(obj.colWidthsMm) && obj.colWidthsMm.length === cols
    ? obj.colWidthsMm
    : null;
  const rowHeights = Array.isArray(obj.rowHeightsMm) && obj.rowHeightsMm.length === rows
    ? obj.rowHeightsMm
    : null;
  const sumColW = colWidths ? colWidths.reduce((s, v) => s + (Number(v) || 0), 0) : totalW;
  const sumRowH = rowHeights ? rowHeights.reduce((s, v) => s + (Number(v) || 0), 0) : totalH;

  // 追蹤被 colspan / rowspan 蓋住的儲存格
  const skip = Array.from({ length: rows }, () => Array(cols).fill(false));

  const formatBorder = (bSpec, fallback) => {
    if (!bSpec) return fallback;
    if (bSpec.style === 'none' || !Number(bSpec.widthMm)) return 'none';
    const w = isPrint ? `${Number(bSpec.widthMm).toFixed(3)}mm` : `${Math.max(1, Number(bSpec.widthMm) * ppm)}px`;
    return `${w} ${bSpec.style || 'solid'} ${bSpec.color || strokeColor}`;
  };

  const measureVisualEm = measureVisualEmCached;

  // 自動計算儲存格縮字比例與不折行旗標：避免三位數／四位數售價把「元」擠到第二行，並避免長品名換行裁切
  const computeCellFitLayout = (segRuns, availWmm, availHmm) => {
    if (!segRuns.length || availWmm <= 0 || availHmm <= 0) return { scale: 1, noWrap: false };
    const logicalLines = [[]];
    for (const sr of segRuns) {
      const parts = String(sr.text ?? '').split(/\r?\n/);
      parts.forEach((part, idx) => {
        if (idx > 0) logicalLines.push([]);
        if (part.length > 0) {
          logicalLines[logicalLines.length - 1].push({
            ems: measureVisualEm(part),
            sizeMm: sr.sizeMm
          });
        }
      });
    }
    const nonEmptyLines = logicalLines.filter(ln => ln.length > 0);
    if (!nonEmptyLines.length) return { scale: 1, noWrap: false };

    const evalLayout = sc => {
      let maxLineW = 0;
      let totalNoWrapH = 0;
      let totalWrappedH = 0;
      for (const ln of nonEmptyLines) {
        let lineW = 0;
        let lineMaxMm = 0;
        for (const seg of ln) {
          lineW += seg.ems * seg.sizeMm * sc;
          if (seg.sizeMm * sc > lineMaxMm) lineMaxMm = seg.sizeMm * sc;
        }
        if (lineW > maxLineW) maxLineW = lineW;
        const lh = lineMaxMm * 1.18;
        totalNoWrapH += lh;
        const wraps = Math.max(1, Math.ceil(lineW / Math.max(2, availWmm * 0.96)));
        totalWrappedH += wraps * lh;
      }
      return { maxLineW, totalNoWrapH, totalWrappedH };
    };

    const base = evalLayout(1);
    if (base.maxLineW <= availWmm * 0.94 && base.totalNoWrapH <= availHmm * 0.94) {
      return { scale: 1, noWrap: true };
    }

    // 單行儲存格（如 380元、1280元）或微幅縮字（>= 0.62x）即可單行放下的品名，強制維持邏輯行不自動折行
    const noWrapWScale = (availWmm * 0.94) / Math.max(0.1, base.maxLineW);
    const noWrapHScale = (availHmm * 0.92) / Math.max(0.1, base.totalNoWrapH);
    const cleanNoWrapScale = Math.min(1, noWrapWScale, noWrapHScale);
    if (cleanNoWrapScale >= 0.62 || nonEmptyLines.length === 1) {
      return { scale: Math.max(0.25, cleanNoWrapScale), noWrap: true };
    }

    // 超長多行文字允許自動折行，逐步縮小字級直到折行後總高度完全容納於儲存格內不溢位
    for (let sc = 0.90; sc >= 0.25; sc -= 0.04) {
      const st = evalLayout(sc);
      if (st.totalWrappedH <= availHmm * 0.88) return { scale: sc, noWrap: false };
    }
    return { scale: 0.25, noWrap: false };
  };

  let html = `<table style="width:100%;height:100%;margin:0;box-sizing:border-box;border-collapse:collapse;table-layout:fixed;font-family:&quot;Noto Sans TC&quot;,&quot;Microsoft JhengHei&quot;,sans-serif;font-size:${defaultFontSize};line-height:1.14;">`;
  if (colWidths) {
    html += '<colgroup>' + colWidths.map(cw => {
      const pct = sumColW > 0 ? ((Number(cw) || 0) / sumColW) * 100 : (100 / cols);
      return `<col style="width:${pct.toFixed(3)}%;" />`;
    }).join('') + '</colgroup>';
  }

  for (let r = 0; r < rows; r++) {
    const rhStyle = rowHeights && sumRowH > 0 ? ` style="height:${(((Number(rowHeights[r]) || 0) / sumRowH) * 100).toFixed(3)}%;"` : '';
    html += `<tr${rhStyle}>`;
    for (let c = 0; c < cols; c++) {
      if (skip[r][c]) continue;
      const cell = (cells[r] && cells[r][c] !== undefined) ? cells[r][c] : '';
      const isObj = cell && typeof cell === 'object';
      const colspan = isObj ? Math.max(1, Math.min(cols - c, Number(cell.colspan) || 1)) : 1;
      const rowspan = isObj ? Math.max(1, Math.min(rows - r, Number(cell.rowspan) || 1)) : 1;
      for (let rr = r; rr < r + rowspan; rr++) {
        for (let cc = c; cc < c + colspan; cc++) {
          if (rr !== r || cc !== c) skip[rr][cc] = true;
        }
      }

      let cellWmm = 0;
      for (let cc = c; cc < c + colspan; cc++) {
        cellWmm += colWidths ? (Number(colWidths[cc]) || 0) : (totalW / cols);
      }
      let cellHmm = 0;
      for (let rr = r; rr < r + rowspan; rr++) {
        cellHmm += rowHeights ? (Number(rowHeights[rr]) || 0) : (totalH / rows);
      }

      const isHead = headerRow && r === 0;
      const bg = isHead ? hBg : (isObj && cell.bgColor ? cell.bgColor : '#ffffff');
      const fg = isHead ? hFg : (isObj && cell.color ? cell.color : '#0f172a');
      const fw = isHead || (isObj && cell.bold) ? '700' : '400';
      const ta = (isObj && (cell.hAlign || cell.align)) ? (cell.hAlign || cell.align) : (c === cols - 1 && cols > 1 ? 'right' : 'left');
      const va = (isObj && cell.vAlign) ? cell.vAlign : 'middle';
      const padMm = isObj && cell.paddingMm !== undefined ? Number(cell.paddingMm) : 1.0;
      const availWmm = Math.max(3, cellWmm - padMm * 2 - getStrokeMm(obj, 0.35));
      const availHmm = Math.max(2.0, cellHmm - padMm * 2 - getStrokeMm(obj, 0.35));
      const pad = isPrint ? `${padMm.toFixed(2)}mm` : `${Math.max(1, padMm * ppm).toFixed(1)}px`;
      const maxInnerH = isPrint ? `${availHmm.toFixed(2)}mm` : `${Math.max(5, availHmm * ppm).toFixed(1)}px`;
      const defaultBorder = tblNoStroke ? 'none' : `${strokeUnit} ${strokeStyle} ${strokeColor}`;
      const borders = isObj && cell.borders ? cell.borders : null;
      const bCss = borders
        ? `border-top:${formatBorder(borders.t, defaultBorder)};border-right:${formatBorder(borders.r, defaultBorder)};border-bottom:${formatBorder(borders.b, defaultBorder)};border-left:${formatBorder(borders.l, defaultBorder)};`
        : `border:${defaultBorder};`;

      let contentHtml = '';
      let forceNoWrap = false;
      if (isObj && Array.isArray(cell.runs) && cell.runs.length) {
        const resolvedRuns = cell.runs.map(run => ({
          run,
          rawText: (!isPrint && showFieldPlaceholders) ? String(run.text || '') : resolveTableCellText(run.text || '', rec),
          sizeMm: (Number(run.sizePt) || Number(obj.fontPt) || 12) * ptToMm
        }));
        const fit = computeCellFitLayout(
          resolvedRuns.map(x => ({ text: x.rawText, sizeMm: x.sizeMm })),
          availWmm,
          availHmm
        );
        forceNoWrap = fit.noWrap;
        contentHtml = resolvedRuns.map(({ run, rawText, sizeMm }) => {
          const txt = esc(rawText).replace(/\r?\n/g, '<br/>');
          const rSizeMm = sizeMm * fit.scale;
          const rSize = isPrint ? `${rSizeMm.toFixed(3)}mm` : `${Math.max(4.5, rSizeMm * ppm).toFixed(2)}px`;
          const rFont = run.font ? `&quot;${esc(run.font)}&quot;,&quot;Microsoft JhengHei&quot;,sans-serif` : 'inherit';
          const rWeight = run.weight || (run.bold ? 700 : fw);
          const rStyle = run.italic ? 'italic' : 'normal';
          const rDeco = run.underline ? 'underline' : 'none';
          const rColor = run.color || fg;
          return `<span style="font-family:${rFont};font-size:${rSize};line-height:1.14;font-weight:${rWeight};font-style:${rStyle};text-decoration:${rDeco};color:${rColor};">${txt}</span>`;
        }).join('');
      } else {
        const raw = isObj ? (cell.text || '') : String(cell || '');
        const resolvedText = (!isPrint && showFieldPlaceholders) ? raw : resolveTableCellText(raw, rec);
        const baseMm = (Number(obj.fontPt) || 8) * ptToMm;
        const fit = computeCellFitLayout([{ text: resolvedText, sizeMm: baseMm }], availWmm, availHmm);
        forceNoWrap = fit.noWrap;
        const spanSize = isPrint
          ? `${(baseMm * fit.scale).toFixed(3)}mm`
          : `${Math.max(4.5, baseMm * fit.scale * ppm).toFixed(2)}px`;
        contentHtml = `<span style="font-size:${spanSize};line-height:1.14;">${esc(resolvedText).replace(/\r?\n/g, '<br/>')}</span>`;
      }

      const spanAttrs = `${colspan > 1 ? ` colspan="${colspan}"` : ''}${rowspan > 1 ? ` rowspan="${rowspan}"` : ''}`;
      const isActiveCell = !isPrint && Boolean(showSelection) && isCellInSelectedRange(obj.id, r, c);
      const cellDataAttrs = (!isPrint && interactive) ? ` data-cell-r="${r}" data-cell-c="${c}"` : '';
      const activeCellCss = isActiveCell ? 'box-shadow:inset 0 0 0 2px #0284c7;outline:1px solid #0284c7;outline-offset:-1px;background-image:linear-gradient(rgba(2,132,199,0.16),rgba(2,132,199,0.16));' : '';
      const wrapCss = forceNoWrap ? 'white-space:nowrap;' : 'word-break:break-word;';
      html += `<td${spanAttrs}${cellDataAttrs} style="${bCss}${activeCellCss}box-sizing:border-box;padding:${pad};background-color:${bg};color:${fg};font-weight:${fw};text-align:${ta};vertical-align:${va};overflow:hidden;cursor:${(!isPrint && interactive) ? 'cell' : 'default'};"><div style="box-sizing:border-box;max-height:${maxInnerH};overflow:hidden;font-size:0;line-height:1;${wrapCss}">${contentHtml}</div></td>`;
    }
    html += '</tr>';
  }
  html += '</table>';
  return html;
}

function renderObjectDOM(obj, record, ppm, interactive = true) {
  let val = resolveObjectValue(obj, record, 0);
  if (showFieldPlaceholders && obj.type === 'text' && Array.isArray(obj.subStrings) && obj.subStrings.some(s => s.type === 'db_field')) {
    val = obj.subStrings.map(s => {
      if (s.type === 'db_field') return `{{${formatFieldLabel(s.field)}}}`;
      if (s.type === 'embedded') return s.value ?? '';
      if (s.type === 'clock') return `[日期:${s.clockFormat || 'YYYYMMDD'}]`;
      if (s.type === 'serial') return `[序號:${s.serialStart || '001'}]`;
      return '';
    }).join('');
  }
  const el = document.createElement('div');
  el.className = 'bt-obj' + (interactive && obj.id === selectedObjId ? ' selected' : '') + (obj.doNotPrint ? ' do-not-print' : '');
  el.dataset.objId = obj.id;
  el.style.left = `${(Number(obj.x) || 0) * ppm}px`;
  el.style.top = `${(Number(obj.y) || 0) * ppm}px`;
  el.style.width = `${Math.max(1, Number(obj.w) || 10) * ppm}px`;
  el.style.height = `${Math.max(0.5, Number(obj.h) || 4) * ppm}px`;
  if (obj.rotation) el.style.transform = `rotate(${Number(obj.rotation)}deg)`;

  if (obj.type === 'barcode') {
    const res = renderBarcodeSVG({
      value: val || '0000',
      symbology: obj.symbology || 'Code 128',
      subset: obj.subset || 'Auto',
      xDots: obj.xDots || 2,
      dpi: template.dpi || 300,
      barHeightMm: obj.barHeightMm || 6,
      humanPos: obj.humanPos || 'below',
      humanAlign: obj.humanAlign || 'center',
      humanFont: obj.humanFont || 'Microsoft JhengHei',
      humanPt: obj.humanPt || 5,
      humanBold: Boolean(obj.humanBold)
    });
    // 將 SVG 的 mm 轉為當前縮放 px，確保設計畫布與實際比例 1:1
    const wPx = res.widthMm * ppm;
    const hPx = res.heightMm * ppm;
    el.style.width = `${wPx}px`;
    el.style.height = `${hPx}px`;
    obj.w = Math.round(res.widthMm * 100) / 100;
    obj.h = Math.round(res.heightMm * 100) / 100;
    el.innerHTML = res.svg.replace(/style="[^"]*"/, `style="width:${wPx}px;height:${hPx}px;display:block;shape-rendering:crispEdges;overflow:visible;"`);
  } else if (obj.type === 'rect') {
    el.style.border = 'none';
    el.style.borderTop = formatRectSideCss(getRectSideSpec(obj, 't'), false, ppm);
    el.style.borderRight = formatRectSideCss(getRectSideSpec(obj, 'r'), false, ppm);
    el.style.borderBottom = formatRectSideCss(getRectSideSpec(obj, 'b'), false, ppm);
    el.style.borderLeft = formatRectSideCss(getRectSideSpec(obj, 'l'), false, ppm);
    el.style.borderRadius = `${(Number(obj.radiusMm) || 0) * ppm}px`;
    el.style.boxSizing = 'border-box';
    el.style.background = obj.filled ? (obj.fillColor || '#000000') : 'transparent';
  } else if (obj.type === 'line') {
    const noStroke = isNoStroke(obj, 0.25);
    const strokePx = noStroke ? 0 : Math.max(1, getStrokeMm(obj, 0.25) * ppm);
    const strokeStyle = obj.strokeStyle || 'solid';
    const strokeColor = obj.strokeColor || '#000000';
    const isVert = obj.orientation === 'v' || (obj.orientation !== 'h' && (Number(obj.h) || 0) > (Number(obj.w) || 0) * 1.5);
    el.style.background = 'transparent';
    el.style.border = 'none';
    if (isVert) {
      el.style.width = `${strokePx}px`;
      el.style.borderLeft = `${strokePx}px ${strokeStyle === 'double' ? 'solid' : strokeStyle} ${strokeColor}`;
    } else {
      el.style.height = `${strokePx}px`;
      el.style.borderTop = `${strokePx}px ${strokeStyle === 'double' ? 'solid' : strokeStyle} ${strokeColor}`;
    }
  } else if (obj.type === 'table') {
    const rec = record || dbRecords[curRecIdx] || {};
    el.style.boxSizing = 'border-box';
    el.innerHTML = `<div class="bt-tbl-clip" style="width:100%;height:100%;overflow:hidden;box-sizing:border-box;">${buildTableHtml(obj, rec, false, ppm, Boolean(interactive && obj.id === selectedObjId), Boolean(interactive))}</div>`;
    if (interactive && typeof attachTableDragGrips === 'function') {
      attachTableDragGrips(el, obj, ppm);
    }
  } else if (obj.type === 'image' && obj.dataUrl) {
    const fit = obj.fit || 'contain';
    const radiusPx = (Number(obj.radiusMm) || 0) * ppm;
    const opacity = Math.max(0.1, Math.min(1, (Number(obj.opacity ?? 100)) / 100));
    el.style.borderRadius = `${radiusPx}px`;
    el.style.overflow = 'hidden';
    el.style.opacity = String(opacity);
    if (Number(obj.borderMm) > 0) {
      el.style.boxSizing = 'border-box';
      el.style.border = `${Math.max(1, Number(obj.borderMm) * ppm)}px solid ${obj.borderColor || '#000000'}`;
    }
    if (isSafeDataImageUrl(obj.dataUrl)) {
      const imgEl = document.createElement('img');
      imgEl.src = obj.dataUrl;
      imgEl.alt = '';
      imgEl.style.cssText = `width:100%;height:100%;object-fit:${fit};pointer-events:none;display:block;`;
      el.appendChild(imgEl);
    }
  } else {
    // 文字物件 (支援多行、微軟正黑體、Width Scale % 如 69.2%、反白、彩印色彩/外框、Auto-Fit)
    const ptToMm = 25.4 / 72;
    let fontPx = Math.max(6, (Number(obj.fontPt) || 8) * ptToMm * ppm);
    const scaleX = Math.max(0.1, Math.min(2.0, (Number(obj.widthScale) || 100) / 100));
    const boxW = Math.max(4, (Number(obj.w) || 10) * ppm);

    if (obj.autoFit && val) {
      const longest = Math.max(...String(val).split(/\r?\n/).map(l => l.length));
      const estW = longest * fontPx * 0.88 * scaleX;
      if (estW > boxW) fontPx = Math.max(6, fontPx * (boxW / estW));
    }

    const inner = document.createElement('div');
    inner.className = 'bt-obj-text-inner';
    inner.style.fontFamily = `"${obj.fontFamily || 'Microsoft JhengHei'}", sans-serif`;
    inner.style.fontSize = `${fontPx}px`;
    inner.style.fontWeight = obj.bold ? '700' : '400';
    inner.style.fontStyle = obj.italic ? 'italic' : 'normal';
    inner.style.textDecoration = obj.underline ? 'underline' : 'none';
    inner.style.textAlign = obj.align || 'left';
    inner.style.width = `${100 / scaleX}%`;
    inner.style.transform = `scaleX(${scaleX})`;
    el.style.boxSizing = 'border-box';
    if (Number(obj.borderMm) > 0) {
      el.style.border = `${Math.max(1, Number(obj.borderMm) * ppm)}px solid ${obj.borderColor || '#000000'}`;
    }
    if (obj.inverse) {
      el.style.background = '#000';
      inner.style.color = '#fff';
      inner.style.padding = '0 2px';
    } else {
      if (obj.bgColor) {
        el.style.background = obj.bgColor;
        inner.style.padding = '0 2px';
      }
      inner.style.color = obj.textColor || '#000';
    }
    inner.textContent = val;
    el.appendChild(inner);
  }

  if (interactive && obj.id === selectedObjId) {
    if (obj.type === 'table') {
      const moveGrip = document.createElement('div');
      moveGrip.className = 'bt-tbl-move-grip';
      moveGrip.dataset.tblMove = '1';
      moveGrip.title = '拖曳此處移動整個表格（在格子內拖曳可框選多格）';
      moveGrip.textContent = '⠿ 移動表格';
      el.appendChild(moveGrip);
    }
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(dir => {
      const h = document.createElement('div');
      h.className = `bt-handle ${dir}`;
      h.dataset.handle = dir;
      el.appendChild(h);
    });
  }
  return el;
}

function renderCanvas() {
  syncToolbarPaperSelect();
  const p = template.page;
  const cols = Math.max(1, Number(p.cols) || 1);
  const pageRows = Math.max(1, Number(p.rows) || 1);
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const labelW = Number(p.labelWidth) || ((pageW - (p.marginLeft || 0) - (p.marginRight || 0) - (cols - 1) * (p.gapHorz || 0)) / cols);
  const labelH = Number(p.labelHeight) || (pageRows > 1 ? ((pageH - (p.marginTop || 0) - (p.marginBottom || 0) - (pageRows - 1) * (p.gapVert || 0)) / pageRows) : pageH);
  const gapH = Number(p.gapHorz) || 0;
  const gapV = pageRows > 1 ? (Number(p.gapVert) || 0) : 0;
  const orientLabel = pageW > pageH ? '橫印' : (pageH > pageW ? '直印' : '正方');

  const isLargeSheet = pageW >= 130 || pageH >= 130;
  $('bt-doc-title-badge').textContent = template.name || '未命名範本';
  $('prop-tpl-name').value = template.name || '';
  $('prop-tpl-cat').value = template.categoryMap || '';
  $('prop-page-summary').textContent = `紙張：${pageW} × ${pageH} mm（${orientLabel} · ${pageRows}×${cols}＝${pageRows * cols}張/頁，單格 ${labelW}×${labelH} mm）`;

  const propPackBar = $('prop-a4-pack-bar');
  if (propPackBar) {
    propPackBar.classList.toggle('hidden', !isLargeSheet);
    if (isLargeSheet) {
      if ($('prop-grid-rows') && document.activeElement !== $('prop-grid-rows')) $('prop-grid-rows').value = pageRows;
      if ($('prop-grid-cols') && document.activeElement !== $('prop-grid-cols')) $('prop-grid-cols').value = cols;
    }
  }
  if ($('bt-float-pack-btn')) {
    $('bt-float-pack-btn').classList.toggle('hidden', !isLargeSheet);
  }

  const objs = template.objects || [];
  const isMultiSlot = pageRows * cols > 1;
  const previewPack = buildPhysicalRows();
  if (isMultiSlot && previewPack.rows.length > 0) {
    curSheetIdx = Math.max(0, Math.min(previewPack.rows.length - 1, curSheetIdx));
  } else {
    curSheetIdx = 0;
  }
  const previewSheet = isMultiSlot
    ? (previewPack.rows[curSheetIdx] || [])
    : (previewPack.rows[curRecIdx] || previewPack.rows[0] || []);
  const firstSheetHit = isMultiSlot ? previewSheet.find(Boolean) : null;
  if (isMultiSlot && firstSheetHit && Number.isFinite(firstSheetHit.recordIndex)) {
    curRecIdx = firstSheetHit.recordIndex;
  }

  // 智慧偵測是否尚未排滿 A4 紙張或僅有單筆範例商品（在計算 fit 縮放前先決定橫幅顯隱，避免橫幅撐高擠出紙張介面）
  const nudgeBar = $('bt-pack-nudge-bar');
  if (nudgeBar) {
    let showNudge = false;
    let nudgeMsg = '';
    if (isLargeSheet && objs.length > 0) {
      const bbox = computeTemplateObjectsBounds();
      const bW = bbox ? bbox.w : labelW;
      const bH = bbox ? bbox.h : labelH;
      const isSingleUnpacked = pageRows === 1 && cols === 1 && (bW < pageW * 0.84 || bH < pageH * 0.84);
      const singleTbl = objs.length === 1 && objs[0].type === 'table' ? objs[0] : null;
      const hasTableMismatch = Boolean(singleTbl && (Math.abs((Number(singleTbl.w) || 0) - labelW) > 2 || Math.abs((Number(singleTbl.h) || 0) - labelH) > 2));
      const fitCols = Math.max(1, Math.floor((pageW - 10 + gapH + 0.05) / (bW + gapH)));
      const fitRows = Math.max(1, Math.floor((pageH - 10 + gapV + 0.05) / (bH + gapV)));
      const canPackMore = fitCols > cols || fitRows > pageRows || (cols === 1 && bW >= 55 && bW <= pageW * 0.68);
      const needsMoreProducts = isMultiSlot && previewPack.totalStickers <= (p.duplicatePerRecord ? 2 : 1);

      if (isSingleUnpacked || hasTableMismatch || canPackMore) {
        showNudge = true;
        nudgeMsg = `💡 目前單格 ${Math.round(bW * 10) / 10}×${Math.round(bH * 10) / 10} mm 尚未排滿這張紙！點右側按鈕自動排滿整頁並讓所有商品依序遞補：`;
      } else if (needsMoreProducts) {
        showNudge = true;
        nudgeMsg = `💡 本頁可排 ${pageRows * cols} 張，目前僅帶入 1 項商品；點右側讓其它商品一起遞補進來排版：`;
      }
    }
    nudgeBar.classList.toggle('hidden', !showNudge);
    if (showNudge && $('bt-pack-nudge-text')) {
      $('bt-pack-nudge-text').textContent = nudgeMsg;
    }
  }

  if (zoomMode === 'fit') {
    zoomFactor = computeFitZoom();
  }
  if ($('tb-zoom')) {
    $('tb-zoom').value = zoomMode === 'fit' ? 'fit' : String(zoomMode);
  }
  const ppm = pxPerMm();
  const radiusPx = p.shape === 'round-rect' ? (Number(p.cornerRadius ?? 1.5) * ppm) : (p.shape === 'ellipse' ? 999 : 0);

  const backing = $('bt-stock-backing');
  backing.style.width = `${pageW * ppm}px`;
  backing.style.height = `${pageH * ppm}px`;

  const { effML, effMT } = computeSheetMargins(p, cols, pageRows, labelW, labelH, gapH, gapV);
  // 同頁多格即時遞補預覽（採簽章差異比對 + DocumentFragment 批次掛載：點擊選取或開啟屬性時 0ms 跳過重建，切換頁面時第 1..N 格整頁同步換新）
  const expectedGhosts = Math.max(0, pageRows * cols - 1);
  const sheetRecordsDigest = expectedGhosts > 0
    ? previewSheet.slice(1, pageRows * cols).map(c => (c && c.record) ? Object.values(c.record).join('\x1f') : '~').join('\x1e')
    : '';
  const ghostSig = `${pageRows}x${cols}|${ppm.toFixed(4)}|${effML.toFixed(2)}|${effMT.toFixed(2)}|${labelW}|${labelH}|${gapH}|${gapV}|${radiusPx.toFixed(2)}|${curSheetIdx}|${startCell}|${previewPack.cacheId}|${previewPack.rows.length}|${Number(template.dpi) || 300}|${showFieldPlaceholders ? 1 : 0}|${JSON.stringify(objs)}|${sheetRecordsDigest}`;

  if (ghostSig !== lastGhostRenderSig || backing.querySelectorAll('.bt-ghost-label').length !== expectedGhosts) {
    lastGhostRenderSig = ghostSig;
    backing.querySelectorAll('.bt-ghost-label').forEach(g => g.remove());
    if (expectedGhosts > 0) {
      const ghostFrag = document.createDocumentFragment();
      for (let r = 0; r < pageRows; r++) {
        for (let c = 0; c < cols; c++) {
          if (r === 0 && c === 0) continue;
          const slotIdx = r * cols + c;
          const slotNo = slotIdx + 1;
          const slotCell = previewSheet[slotIdx] || null;
          const ghost = document.createElement('div');
          ghost.className = 'bt-ghost-label';
          ghost.style.left = `${(effML + c * (labelW + gapH)) * ppm}px`;
          ghost.style.top = `${(effMT + r * (labelH + gapV)) * ppm}px`;
          ghost.style.width = `${labelW * ppm}px`;
          ghost.style.height = `${labelH * ppm}px`;
          ghost.style.borderRadius = `${radiusPx}px`;
          if (slotCell && slotCell.record && objs.length > 0) {
            ghost.classList.add('has-live-preview');
            for (let oi = 0; oi < objs.length; oi++) {
              const o = objs[oi];
              if (o.doNotPrint) continue;
              const objCopy = o.type === 'barcode' ? { ...o } : o;
              ghost.appendChild(renderObjectDOM(objCopy, slotCell.record, ppm, false));
            }
            const badge = document.createElement('span');
            badge.className = 'bt-ghost-slot-badge';
            badge.textContent = `#${slotNo}`;
            ghost.appendChild(badge);
          } else if (previewPack.rows.length > 0) {
            ghost.textContent = (curSheetIdx === 0 && slotIdx < startCell - 1) ? `#${slotNo} 起印前跳過` : `#${slotNo} 空白格`;
          } else {
            ghost.textContent = pageRows === 1 ? `第 ${slotNo} 格同步套印` : `#${slotNo} 待遞補商品格`;
          }
          ghostFrag.appendChild(ghost);
        }
      }
      backing.appendChild(ghostFrag);
    }
  }

  const stage = $('bt-label-stage');
  stage.style.left = `${effML * ppm}px`;
  stage.style.top = `${effMT * ppm}px`;
  stage.style.width = `${labelW * ppm}px`;
  stage.style.height = `${labelH * ppm}px`;
  stage.style.borderRadius = `${radiusPx}px`;

  const grid = $('bt-stage-grid');
  grid.style.backgroundSize = `${ppm * 2}px ${ppm * 2}px`;
  grid.style.borderRadius = `${radiusPx}px`;

  // 原版 .btw 內嵌預覽底圖對位層
  const refImg = $('bt-ref-backdrop');
  const refWrap = $('tb-ref-wrap');
  if (template.referencePreview && isSafeDataImageUrl(template.referencePreview)) {
    refWrap.classList.remove('hidden');
    refImg.src = template.referencePreview;
    refImg.style.opacity = String((Number($('tb-ref-opacity').value) || 42) / 100);
    refImg.classList.toggle('hidden', !$('tb-show-ref').checked);
  } else {
    refWrap.classList.add('hidden');
    refImg.classList.add('hidden');
  }

  // 多格拼版模式下，第 1 格主編輯區與第 2..N 格完全同步對應目前所在頁 (curSheetIdx) 的第 1 格資料
  const isSlot1SkippedOnSheet = isMultiSlot && previewPack.rows.length > 0 && !previewSheet[0];
  const curRecord = isMultiSlot
    ? (previewSheet[0]?.record || firstSheetHit?.record || dbRecords[curRecIdx] || dbRecords[0] || {})
    : (dbRecords[curRecIdx] || dbRecords[0] || {});
  const mount = $('bt-objects-mount');
  mount.innerHTML = '';
  mount.style.opacity = isSlot1SkippedOnSheet ? '0.45' : '1';
  if (!objs.length && !template.referencePreview) {
    const emptyHint = document.createElement('div');
    emptyHint.style.cssText = 'position:absolute;inset:3px;border:1px dashed rgba(100,116,139,0.45);border-radius:4px;display:flex;align-items:center;justify-content:center;text-align:center;padding:4px;color:#64748b;font-size:11px;pointer-events:none;user-select:none;';
    emptyHint.textContent = '空白標籤頁 · 點「🧰 元件/欄位」新增文字或條碼';
    mount.appendChild(emptyHint);
  }
  const stageFrag = document.createDocumentFragment();
  objs.forEach(obj => {
    const el = renderObjectDOM(obj, curRecord, ppm, true);
    attachObjectInteractions(el, obj);
    stageFrag.appendChild(el);
  });
  if (isSlot1SkippedOnSheet) {
    const skipHint = document.createElement('span');
    skipHint.className = 'bt-ghost-slot-badge';
    skipHint.textContent = '#1 起印跳過（主範本編輯區）';
    stageFrag.appendChild(skipHint);
  }
  mount.appendChild(stageFrag);

  renderGuides();
  renderRulers();
  renderLeftTrees(curRecord);
  renderInspector();
  updateRecNavUI(previewPack);
  saveLocalDraft();
}

// ---------------- 左側資料來源樹與圖層樹 (Region 2) ----------------
let lastGhostRenderSig = '';
let lastFieldsTreeSig = '';
let lastObjectsTreeSig = '';

function renderLeftTrees(sampleRecordOpt) {
  $('bt-db-source-badge').textContent = dbSourceLabel;
  const canonCols = dedupeCanonicalColumns(dbColumns);
  if (canonCols.length && canonCols.join('\x01') !== dbColumns.join('\x01')) {
    dbColumns = canonCols;
  }
  if ($('bt-fields-count-badge')) {
    $('bt-fields-count-badge').textContent = `${dbColumns.length} 欄`;
  }
  const sampleRec = sampleRecordOpt || dbRecords[curRecIdx] || {};
  const q = leftFieldSearchQuery.trim().toLowerCase();
  const visibleCols = q
    ? dbColumns.filter(col => formatFieldLabel(col).toLowerCase().includes(q) || col.toLowerCase().includes(q))
    : dbColumns;
  const sampleValues = visibleCols.map(col => normalizeCellValue(lookupRecordField(sampleRec, col) ?? ''));
  const fieldsSig = `${q}\x02${visibleCols.join('\x01')}\x02${sampleValues.join('\x01')}`;

  const fTree = $('bt-db-fields-tree');
  if (fTree && fieldsSig !== lastFieldsTreeSig) {
    lastFieldsTreeSig = fieldsSig;
    fTree.innerHTML = visibleCols.length
      ? visibleCols.map((col, idx) => {
          const sample = sampleValues[idx];
          const zhLabel = formatFieldLabel(col);
          return `<li class="bt-tree-item bt-field-pill" draggable="true" data-drag-field="${col}" title="拖曳至畫布或點選 ＋ 建立欄位（對應試算表「${zhLabel}」／{{${col}}}）">
            <span class="bt-field-pill-main">
              <span class="bt-field-pill-dot"></span>
              <strong>${zhLabel}</strong>
            </span>
            <span class="bt-field-pill-right">
              <span class="bt-field-pill-sample">${sample || '—'}</span>
              <button type="button" class="bt-btn bt-btn-outline bt-field-add-btn" data-tap-add-field="${col}" title="新增「${zhLabel}」至畫布">＋</button>
            </span>
          </li>`;
        }).join('')
      : `<li style="padding:10px 6px;text-align:center;color:#94a3b8;font-size:11.5px;">找不到符合「${q}」的欄位</li>`;

    fTree.querySelectorAll('[data-drag-field]').forEach(li => {
      li.addEventListener('dragstart', e => {
        e.dataTransfer.setData('text/bt-field', li.dataset.dragField);
      });
      li.addEventListener('dblclick', () => {
        addFieldObjectToCanvas(li.dataset.dragField, 2, 2);
      });
    });
    fTree.querySelectorAll('[data-tap-add-field]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        addFieldObjectToCanvas(btn.dataset.tapAddField, 2, 2);
        if (window.innerWidth <= 1100) closeMobileDrawers();
      };
    });
  }

  const oTree = $('bt-objects-tree');
  const objs = template.objects || [];
  if ($('bt-layers-count-badge')) {
    $('bt-layers-count-badge').textContent = `${objs.length}`;
  }
  const objsSig = `${selectedObjId || ''}|${objs.map(o => `${o.id}:${o.type}:${o.name || ''}:${Number(o.x).toFixed(1)},${Number(o.y).toFixed(1)}`).join('\x01')}`;
  if (oTree && objsSig !== lastObjectsTreeSig) {
    lastObjectsTreeSig = objsSig;
    oTree.innerHTML = objs.map(obj => {
      const icon = obj.type === 'barcode' ? '║█║' : obj.type === 'rect' ? '▭' : obj.type === 'line' ? '─' : obj.type === 'image' ? '🖼' : obj.type === 'table' ? '▦' : '🔤';
      return `<li class="bt-tree-item ${obj.id === selectedObjId ? 'selected' : ''}" data-sel-obj="${obj.id}">
        <span>${icon} ${obj.name || obj.type}</span>
        <span style="font-size:10.5px;color:#64748b;">(${Number(obj.x).toFixed(1)}, ${Number(obj.y).toFixed(1)})</span>
      </li>`;
    }).join('');
    oTree.querySelectorAll('[data-sel-obj]').forEach(li => {
      li.onclick = () => {
        selectedObjId = li.dataset.selObj;
        renderCanvas();
        if (window.innerWidth <= 1100) closeMobileDrawers();
      };
      li.ondblclick = () => {
        selectedObjId = li.dataset.selObj;
        renderCanvas();
        closeMobileDrawers();
        openObjectPropsModal();
      };
    });
  }
}

function addFieldObjectToCanvas(field, xMm, yMm) {
  pushUndo();
  const isBc = /barcode|code|條碼/i.test(field);
  const newObj = isBc
    ? {
        id: 'obj_' + Date.now(), type: 'barcode', name: `條碼 (${field})`,
        x: xMm, y: yMm, w: 20, h: 8, rotation: 0,
        symbology: 'Code 128', subset: 'Auto', xDots: 2, barHeightMm: 5.8,
        humanPos: 'below', humanAlign: 'justify', humanFont: 'Microsoft JhengHei', humanPt: 5, humanBold: false, doNotPrint: false,
        subStrings: [{ id: 'ss_' + Date.now(), type: 'db_field', field, sample: 'CY-0001', prefix: '', suffix: '' }]
      }
    : {
        id: 'obj_' + Date.now(), type: 'text', name: field,
        x: xMm, y: yMm, w: 18, h: 4, rotation: 0,
        fontFamily: 'Microsoft JhengHei', fontPt: 7.5, bold: true, italic: false, underline: false, inverse: false,
        widthScale: /date|效期/i.test(field) ? 69.2 : 100, align: 'left', autoFit: true, doNotPrint: false,
        subStrings: [{ id: 'ss_' + Date.now(), type: 'db_field', field, sample: field, prefix: '', suffix: '' }]
      };
  template.objects.push(newObj);
  selectedObjId = newObj.id;
  renderCanvas();
}

// ---------------- 畫布物件拖曳、縮放、智慧吸附、單擊原地編輯、雙擊屬性 ----------------
function cancelPendingToggleDeselect() {
  if (pendingToggleDeselectTimer) {
    clearTimeout(pendingToggleDeselectTimer);
    pendingToggleDeselectTimer = null;
  }
}
function scheduleToggleDeselect(objId) {
  cancelPendingToggleDeselect();
  pendingToggleDeselectTimer = setTimeout(() => {
    pendingToggleDeselectTimer = null;
    if (selectedObjId === objId) {
      clearAllSelection();
      renderCanvas();
    }
  }, 220);
}

function attachObjectInteractions(el, obj) {
  let clickWasAlreadySelected = false;
  let wasDoubleClickPending = false;

  el.addEventListener('pointerdown', e => {
    if (e.button === 2) return; // 右鍵交給 contextmenu 處理
    if (e.ctrlKey || e.metaKey) return; // Ctrl+滑鼠拖曳保留給建立參考線
    hideObjContextMenu();
    hideTableCellQuickMenu();
    wasDoubleClickPending = Boolean(pendingToggleDeselectTimer);
    cancelPendingToggleDeselect();
    e.stopPropagation();
    const handle = e.target.closest?.('.bt-handle')?.dataset?.handle;
    const isTblMoveGrip = Boolean(e.target.closest?.('.bt-tbl-move-grip'));
    const clickedTd = (!handle && !isTblMoveGrip && obj.type === 'table') ? e.target.closest?.('td[data-cell-r][data-cell-c]') : null;

    if (e.shiftKey && clickedTd && activeTableCell && activeTableCell.objId === obj.id) {
      const rr = Number(clickedTd.dataset.cellR);
      const cc = Number(clickedTd.dataset.cellC);
      if (Number.isFinite(rr) && Number.isFinite(cc)) {
        tableCellRange = { objId: obj.id, r1: activeTableCell.r, c1: activeTableCell.c, r2: rr, c2: cc };
        paintTableCellSelection(el, obj.id);
        const rng = getNormalizedCellRange(obj.id);
        if (rng && rng.count > 1) {
          toast('info', `已多選 R${rng.rMin + 1}C${rng.cMin + 1}～R${rng.rMax + 1}C${rng.cMax + 1}（共 ${rng.count} 格）`);
        }
        return;
      }
    }

    let wasSameCell = false;
    if (clickedTd) {
      const rr = Number(clickedTd.dataset.cellR);
      const cc = Number(clickedTd.dataset.cellC);
      if (Number.isFinite(rr) && Number.isFinite(cc)) {
        wasSameCell = Boolean(activeTableCell && activeTableCell.objId === obj.id && activeTableCell.r === rr && activeTableCell.c === cc);
        activeTableCell = { objId: obj.id, r: rr, c: cc };
        tableCellRange = { objId: obj.id, r1: rr, c1: cc, r2: rr, c2: cc };
      }
    }
    if (e.shiftKey) {
      if (selectedObjId && !selectedObjIds.size) selectedObjIds.add(selectedObjId);
      if (selectedObjIds.has(obj.id)) selectedObjIds.delete(obj.id);
      else selectedObjIds.add(obj.id);
      selectedObjId = obj.id;
      if (typeof syncMultiSelectUI === 'function') syncMultiSelectUI();
      return;
    }
    clickWasAlreadySelected = (selectedObjId === obj.id) && !handle && !isTblMoveGrip && (!clickedTd || wasSameCell);
    if (selectedObjId !== obj.id || selectedObjIds.size > 1) {
      selectedObjIds.clear();
      selectedObjIds.add(obj.id);
      selectedObjId = obj.id;
      if (typeof syncMultiSelectUI === 'function') syncMultiSelectUI();
      renderCanvas();
      return;
    }

    // 在已選取的表格儲存格內拖曳：改為「多格框選」，不再誤拖整個表格（要移動整張表請拖曳左上角「⠿ 移動表格」把手）
    if (clickedTd && activeTableCell && e.button !== 2) {
      e.preventDefault();
      paintTableCellSelection(el, obj.id);
      const sx = e.clientX;
      const sy = e.clientY;
      let cellMoved = false;
      let lpTimer = setTimeout(() => {
        lpTimer = null;
        if (cellMoved) return;
        try { navigator.vibrate?.(25); } catch {}
        window.removeEventListener('pointermove', onCellDragMove);
        window.removeEventListener('pointerup', onCellDragUp);
        if (typeof showTableCellQuickMenu === 'function') {
          showTableCellQuickMenu(obj, activeTableCell.r, activeTableCell.c, sx, sy);
        }
      }, 420);

      const onCellDragMove = ev => {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
          cellMoved = true;
          if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
        }
        const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('td[data-cell-r][data-cell-c]');
        if (hit && el.contains(hit)) {
          const rr = Number(hit.dataset.cellR);
          const cc = Number(hit.dataset.cellC);
          if (Number.isFinite(rr) && Number.isFinite(cc)) {
            if (!tableCellRange || tableCellRange.r2 !== rr || tableCellRange.c2 !== cc) {
              tableCellRange = {
                objId: obj.id,
                r1: activeTableCell.r,
                c1: activeTableCell.c,
                r2: rr,
                c2: cc
              };
              paintTableCellSelection(el, obj.id);
            }
          }
        }
      };

      const onCellDragUp = () => {
        if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
        window.removeEventListener('pointermove', onCellDragMove);
        window.removeEventListener('pointerup', onCellDragUp);
        const rng = getNormalizedCellRange(obj.id);
        if (rng && rng.count > 1) {
          toast('info', `已框選 R${rng.rMin + 1}C${rng.cMin + 1}～R${rng.rMax + 1}C${rng.cMax + 1}（共 ${rng.count} 格），按「合併選取」或長按即可操作`);
        } else if (!cellMoved && clickWasAlreadySelected && !wasDoubleClickPending) {
          scheduleToggleDeselect(obj.id);
        } else if (!cellMoved) {
          if (typeof syncTblSideUI === 'function') syncTblSideUI(obj);
          if (typeof syncCellInlineRichUI === 'function') syncCellInlineRichUI(obj);
        }
      };

      window.addEventListener('pointermove', onCellDragMove);
      window.addEventListener('pointerup', onCellDragUp);
      return;
    }

    if (handle || isTblMoveGrip) {
      e.preventDefault();
    }
    try {
      if (e.pointerId !== undefined) el.setPointerCapture?.(e.pointerId);
    } catch {}
    const capturedPointerId = e.pointerId;

    const ppm = pxPerMm();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origX = Number(obj.x) || 0;
    const origY = Number(obj.y) || 0;
    const origW = Number(obj.w) || 10;
    const origH = Number(obj.h) || 4;
    const origXDots = Number(obj.xDots) || 2;
    const origBarH = Number(obj.barHeightMm) || 6;
    const origHumanPt = Number(obj.humanPt) || 5;
    const origFontPt = Number(obj.fontPt) || 8;
    const origColWidths = Array.isArray(obj.colWidthsMm) ? obj.colWidthsMm.map(Number) : null;
    const origRowHeights = Array.isArray(obj.rowHeightsMm) ? obj.rowHeightsMm.map(Number) : null;
    let moved = false;
    let undoSaved = false;

    const tip = $('bt-snap-tooltip');
    const snapXEl = $('bt-snap-x');
    const snapYEl = $('bt-snap-y');
    const { guidesX, guidesY } = ensureGuides();
    const lw = Number(template.page.labelWidth) || 31;
    const lh = Number(template.page.labelHeight) || 15;
    const mL = Number(template.page.marginLeft) || 0;
    const mR = Number(template.page.marginRight) || 0;
    const mT = Number(template.page.marginTop) || 0;
    const mB = Number(template.page.marginBottom) || 0;

    // 預先建立所有磁鐵吸附目標點（標籤邊界/中心、邊界安全線、參考線、其他物件的左/中/右與上/中/下）
    const targetsX = [
      { v: 0, label: '標籤左緣' },
      { v: lw / 2, label: '標籤置中' },
      { v: lw, label: '標籤右緣' }
    ];
    const targetsY = [
      { v: 0, label: '標籤上緣' },
      { v: lh / 2, label: '垂直置中' },
      { v: lh, label: '標籤下緣' }
    ];
    if (mL > 0) targetsX.push({ v: mL, label: '左邊界' });
    if (mR > 0) targetsX.push({ v: lw - mR, label: '右邊界' });
    if (mT > 0) targetsY.push({ v: mT, label: '上邊界' });
    if (mB > 0) targetsY.push({ v: lh - mB, label: '下邊界' });
    guidesX.forEach(gx => targetsX.push({ v: gx, label: `參考線 X:${gx.toFixed(1)}` }));
    guidesY.forEach(gy => targetsY.push({ v: gy, label: `參考線 Y:${gy.toFixed(1)}` }));
    for (const other of template.objects) {
      if (other.id === obj.id) continue;
      const ox = Number(other.x) || 0;
      const oy = Number(other.y) || 0;
      const ow = Number(other.w) || 0;
      const oh = Number(other.h) || 0;
      targetsX.push({ v: ox, label: '物件左緣' });
      targetsX.push({ v: ox + ow / 2, label: '物件置中' });
      targetsX.push({ v: ox + ow, label: '物件右緣' });
      targetsY.push({ v: oy, label: '物件上緣' });
      targetsY.push({ v: oy + oh / 2, label: '物件垂直中' });
      targetsY.push({ v: oy + oh, label: '物件下緣' });
    }

    const findNearestSnap = (anchors, targets, radius) => {
      if (radius <= 0) return null;
      let best = null;
      for (const a of anchors) {
        for (const t of targets) {
          const dist = Math.abs(a.val - t.v);
          if (dist <= radius && (!best || dist < best.dist)) {
            best = { dist, target: t.v, label: t.label, offset: a.offset };
          }
        }
      }
      return best;
    };

    let lockedWarned = false;
    const onMove = ev => {
      const dxMm = (ev.clientX - startClientX) / ppm;
      const dyMm = (ev.clientY - startClientY) / ppm;
      if (Math.abs(dxMm) < 0.08 && Math.abs(dyMm) < 0.08 && !moved) return;
      if (obj.locked) {
        if (!lockedWarned) {
          lockedWarned = true;
          toast('info', '此物件已鎖定位置，請右鍵或長按解除鎖定');
        }
        return;
      }
      if (!undoSaved) { pushUndo(); undoSaved = true; }
      moved = true;

      // 依縮放比例動態計算磁鐵吸附半徑（螢幕約 8px 皆有明顯吸附感；按住 Alt 可暫停吸附）
      const snapRadius = ev.altKey ? 0 : Math.max(0.65, Math.min(2.8, 8 / Math.max(0.5, ppm)));
      const snapLabels = [];

      if (!handle) {
        let nx = Math.round((origX + dxMm) * 10) / 10;
        let ny = Math.round((origY + dyMm) * 10) / 10;
        let snappedX = null, snappedY = null;

        const bestX = findNearestSnap([
          { val: nx, offset: 0 },
          { val: nx + origW / 2, offset: origW / 2 },
          { val: nx + origW, offset: origW }
        ], targetsX, snapRadius);
        if (bestX) {
          nx = Math.round((bestX.target - bestX.offset) * 10) / 10;
          snappedX = bestX.target;
          snapLabels.push(bestX.label);
        }

        const bestY = findNearestSnap([
          { val: ny, offset: 0 },
          { val: ny + origH / 2, offset: origH / 2 },
          { val: ny + origH, offset: origH }
        ], targetsY, snapRadius);
        if (bestY) {
          ny = Math.round((bestY.target - bestY.offset) * 10) / 10;
          snappedY = bestY.target;
          snapLabels.push(bestY.label);
        }

        obj.x = nx;
        obj.y = ny;
        el.style.left = `${nx * ppm}px`;
        el.style.top = `${ny * ppm}px`;

        if (snappedX !== null) { snapXEl.style.left = `${snappedX * ppm}px`; snapXEl.classList.remove('hidden'); }
        else snapXEl.classList.add('hidden');
        if (snappedY !== null) { snapYEl.style.top = `${snappedY * ppm}px`; snapYEl.classList.remove('hidden'); }
        else snapYEl.classList.add('hidden');
      } else {
        let nx = origX, ny = origY, nw = origW, nh = origH;
        let snappedX = null, snappedY = null;
        if (handle.includes('e')) {
          nw = Math.max(1, Math.round((origW + dxMm) * 10) / 10);
          const best = findNearestSnap([{ val: nx + nw, offset: 0 }], targetsX, snapRadius);
          if (best && best.target - nx >= 1) {
            nw = Math.round((best.target - nx) * 10) / 10;
            snappedX = best.target;
            snapLabels.push(best.label);
          }
        }
        if (handle.includes('s')) {
          nh = Math.max(0.8, Math.round((origH + dyMm) * 10) / 10);
          const best = findNearestSnap([{ val: ny + nh, offset: 0 }], targetsY, snapRadius);
          if (best && best.target - ny >= 0.8) {
            nh = Math.round((best.target - ny) * 10) / 10;
            snappedY = best.target;
            snapLabels.push(best.label);
          }
        }
        if (handle.includes('w')) {
          nw = Math.max(1, Math.round((origW - dxMm) * 10) / 10);
          nx = Math.round((origX + origW - nw) * 10) / 10;
          const best = findNearestSnap([{ val: nx, offset: 0 }], targetsX, snapRadius);
          if (best && (origX + origW - best.target) >= 1) {
            nx = best.target;
            nw = Math.round((origX + origW - best.target) * 10) / 10;
            snappedX = best.target;
            snapLabels.push(best.label);
          }
        }
        if (handle.includes('n')) {
          nh = Math.max(0.8, Math.round((origH - dyMm) * 10) / 10);
          ny = Math.round((origY + origH - nh) * 10) / 10;
          const best = findNearestSnap([{ val: ny, offset: 0 }], targetsY, snapRadius);
          if (best && (origY + origH - best.target) >= 0.8) {
            ny = best.target;
            nh = Math.round((origY + origH - best.target) * 10) / 10;
            snappedY = best.target;
            snapLabels.push(best.label);
          }
        }
        const hasH = handle.includes('e') || handle.includes('w');
        const hasV = handle.includes('n') || handle.includes('s');
        const isCorner = hasH && hasV;
        if (isCorner && ev.shiftKey && origW > 0 && origH > 0) {
          const rW = nw / origW;
          const rH = nh / origH;
          const scale = Math.max(rW, rH);
          const lockedW = Math.max(1, Math.round(origW * scale * 10) / 10);
          const lockedH = Math.max(0.8, Math.round(origH * scale * 10) / 10);
          if (handle.includes('w')) nx = Math.round((origX + origW - lockedW) * 10) / 10;
          if (handle.includes('n')) ny = Math.round((origY + origH - lockedH) * 10) / 10;
          nw = lockedW;
          nh = lockedH;
        }
        obj.x = nx; obj.y = ny; obj.w = nw; obj.h = nh;
        if (obj.type === 'table') {
          const wRatio = nw / Math.max(0.5, origW);
          const hRatio = nh / Math.max(0.5, origH);
          if (origColWidths && origColWidths.length) {
            const sumOrig = origColWidths.reduce((s, v) => s + (v > 0 ? v : 0), 0) || origW;
            obj.colWidthsMm = origColWidths.map(v => Math.max(1, Math.round(((v || sumOrig / origColWidths.length) / sumOrig) * nw * 100) / 100));
          }
          if (origRowHeights && origRowHeights.length) {
            const sumOrig = origRowHeights.reduce((s, v) => s + (v > 0 ? v : 0), 0) || origH;
            obj.rowHeightsMm = origRowHeights.map(v => Math.max(1, Math.round(((v || sumOrig / origRowHeights.length) / sumOrig) * nh * 100) / 100));
          }
          if (isCorner) {
            const avgRatio = Math.sqrt(Math.max(0.05, wRatio * hRatio));
            obj.fontPt = Math.min(120, Math.max(4, Math.round(origFontPt * avgRatio * 2) / 2));
          }
        } else if (obj.type === 'text' && isCorner) {
          const wRatio = nw / Math.max(0.5, origW);
          const hRatio = nh / Math.max(0.5, origH);
          const uRatio = Math.min(wRatio, hRatio);
          obj.fontPt = Math.min(200, Math.max(3, Math.round(origFontPt * uRatio * 2) / 2));
        } else if (obj.type === 'barcode') {
          if (/QR|MATRIX/i.test(obj.symbology || '')) {
            const side = isCorner ? Math.min(nw, nh) : (hasH ? nw : nh);
            obj.barHeightMm = Math.min(260, Math.max(4, Math.round(side * 10) / 10));
          } else {
            if (hasH) {
              obj.xDots = Math.max(1, Math.min(100, Math.round(origXDots * (nw / Math.max(1, origW)))));
            }
            if (hasV) {
              const hRatio = nh / Math.max(1, origH);
              obj.barHeightMm = Math.min(260, Math.max(1.5, Math.round(origBarH * hRatio * 10) / 10));
              if (hasH) {
                const uRatio = Math.min(nw / Math.max(1, origW), hRatio);
                obj.humanPt = Math.min(120, Math.max(2.5, Math.round(origHumanPt * uRatio * 2) / 2));
              }
            }
          }
        }
        el.style.left = `${nx * ppm}px`;
        el.style.top = `${ny * ppm}px`;
        el.style.width = `${nw * ppm}px`;
        el.style.height = `${nh * ppm}px`;

        if (snappedX !== null) { snapXEl.style.left = `${snappedX * ppm}px`; snapXEl.classList.remove('hidden'); }
        else snapXEl.classList.add('hidden');
        if (snappedY !== null) { snapYEl.style.top = `${snappedY * ppm}px`; snapYEl.classList.remove('hidden'); }
        else snapYEl.classList.add('hidden');
      }

      const snapHint = snapLabels.length ? ` · 🧲 ${snapLabels.join(' / ')}` : (ev.altKey ? ' · 自由微調' : '');
      tip.textContent = `X: ${obj.x.toFixed(1)} mm, Y: ${obj.y.toFixed(1)} mm (${obj.w.toFixed(1)}×${obj.h.toFixed(1)})${snapHint}`;
      tip.style.left = `${ev.clientX + 12}px`;
      tip.style.top = `${ev.clientY + 12}px`;
      tip.classList.remove('hidden');
    };

    let longPressTimer = null;
    if (clickedTd && activeTableCell) {
      const lpR = activeTableCell.r;
      const lpC = activeTableCell.c;
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (moved) return;
        try { navigator.vibrate?.(25); } catch {}
        window.removeEventListener('pointermove', onMoveWrapped);
        window.removeEventListener('pointerup', onUp);
        if (typeof showTableCellQuickMenu === 'function') {
          showTableCellQuickMenu(obj, lpR, lpC, startClientX, startClientY);
        }
      }, 420);
    } else if (!handle) {
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (moved) return;
        try { navigator.vibrate?.(25); } catch {}
        window.removeEventListener('pointermove', onMoveWrapped);
        window.removeEventListener('pointerup', onUp);
        showObjContextMenu(obj, startClientX, startClientY);
      }, 460);
    }

    const onMoveWrapped = ev => {
      if (longPressTimer && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) > 7) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      onMove(ev);
    };

    const onUp = () => {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      window.removeEventListener('pointermove', onMoveWrapped);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      try {
        if (capturedPointerId !== undefined && el.hasPointerCapture?.(capturedPointerId)) {
          el.releasePointerCapture(capturedPointerId);
        }
      } catch {}
      tip.classList.add('hidden');
      snapXEl.classList.add('hidden');
      snapYEl.classList.add('hidden');
      if (moved) {
        renderCanvas();
      } else if (clickWasAlreadySelected && !wasDoubleClickPending) {
        scheduleToggleDeselect(obj.id);
      }
    };

    window.addEventListener('pointermove', onMoveWrapped);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // 滑鼠右鍵：表格儲存格顯示儲存格選單，其餘物件（或表格外框）顯示物件自定義選單
  el.addEventListener('contextmenu', e => {
    e.preventDefault();
    e.stopPropagation();
    selectedObjId = obj.id;
    selectedObjIds.clear();
    selectedObjIds.add(obj.id);
    if (obj.type === 'table') {
      const td = e.target.closest?.('td[data-cell-r][data-cell-c]');
      if (td) {
        const rr = Number(td.dataset.cellR);
        const cc = Number(td.dataset.cellC);
        if (Number.isFinite(rr) && Number.isFinite(cc)) {
          activeTableCell = { objId: obj.id, r: rr, c: cc };
          renderCanvas();
          if (typeof showTableCellQuickMenu === 'function') {
            showTableCellQuickMenu(obj, rr, cc, e.clientX, e.clientY);
          }
          return;
        }
      }
    }
    renderCanvas();
    showObjContextMenu(obj, e.clientX, e.clientY);
  });

  // 雙擊（或手機觸控連點兩下）物件：表格直接開啟該儲存格富文字/加行編輯器，其餘開啟樹狀屬性視窗
  bindDoubleActivate(el, `obj:${obj.id}`, e => {
    cancelPendingToggleDeselect();
    e.stopPropagation();
    selectedObjId = obj.id;
    if (obj.type === 'table') {
      const td = e?.target?.closest?.('td[data-cell-r][data-cell-c]');
      if (td) {
        const rr = Number(td.dataset.cellR);
        const cc = Number(td.dataset.cellC);
        if (Number.isFinite(rr) && Number.isFinite(cc)) {
          activeTableCell = { objId: obj.id, r: rr, c: cc };
        }
      }
      $('btn-tbl-edit-rich')?.click();
      return;
    }
    openObjectPropsModal();
  });

  // 拖曳欄位直接放置於條碼或文字物件上：浮出「取代欄位」／「接在後面（子字串）」選擇
  el.addEventListener('dragover', e => e.preventDefault());
  el.addEventListener('drop', e => {
    const field = e.dataTransfer.getData('text/bt-field');
    if (!field) return;
    e.preventDefault();
    e.stopPropagation();
    showFieldDropChoiceMenu(obj, field, e.clientX, e.clientY);
  });
}

function showFieldDropChoiceMenu(obj, field, clientX, clientY) {
  document.getElementById('bt-drop-choice-menu')?.remove();
  const zh = formatFieldLabel(field);
  const menu = document.createElement('div');
  menu.id = 'bt-drop-choice-menu';
  menu.className = 'bt-more-popover';
  menu.style.zIndex = '9600';
  menu.style.left = `${Math.max(8, Math.min(clientX + 6, window.innerWidth - 224))}px`;
  menu.style.top = `${Math.max(8, Math.min(clientY + 6, window.innerHeight - 120))}px`;
  menu.innerHTML = `
    <div style="font-size:11px;font-weight:700;color:#64748b;padding:3px 8px;">放入欄位「${zh}」</div>
    <button type="button" class="bt-more-item" data-drop-mode="replace">🔁 取代原欄位</button>
    <button type="button" class="bt-more-item" data-drop-mode="append" style="color:#0369a1;font-weight:700;">➕ 接在後面（子字串）</button>
  `;
  const cleanup = () => {
    menu.remove();
    document.removeEventListener('pointerdown', onOut);
  };
  const onOut = ev => {
    if (!menu.contains(ev.target)) cleanup();
  };
  menu.querySelector('[data-drop-mode="replace"]').onclick = () => {
    cleanup();
    pushUndo();
    obj.subStrings = [{ id: 'ss_' + Date.now(), type: 'db_field', field, sample: zh, prefix: '', suffix: '' }];
    selectedObjId = obj.id;
    renderCanvas();
    toast('ok', `已將「${obj.name}」取代綁定為「${zh}」`);
  };
  menu.querySelector('[data-drop-mode="append"]').onclick = () => {
    cleanup();
    pushUndo();
    if (!Array.isArray(obj.subStrings)) obj.subStrings = [];
    obj.subStrings.push({ id: 'ss_' + Date.now(), type: 'db_field', field, sample: zh, prefix: '', suffix: '' });
    selectedObjId = obj.id;
    renderCanvas();
    toast('ok', `已將「${zh}」接在「${obj.name}」後面（子字串）`);
  };
  document.body.appendChild(menu);
  setTimeout(() => document.addEventListener('pointerdown', onOut), 0);
}

// ---------------- 右側屬性檢查器與多子字串編輯 (Region 4) ----------------
function getSelectedObj() {
  return (template.objects || []).find(o => o.id === selectedObjId) || null;
}

function renderInspector() {
  const obj = getSelectedObj();
  $('prop-inspector-empty').classList.toggle('hidden', Boolean(obj));
  $('prop-inspector-body').classList.toggle('hidden', !obj);
  const floatBar = $('bt-floating-obj-bar');
  if (floatBar) {
    floatBar.classList.toggle('hidden', !obj);
    if (obj && $('bt-float-edit-btn')) {
      const shortName = (obj.name || obj.type || '物件').slice(0, 10);
      $('bt-float-edit-btn').textContent = `⚙ 屬性：${shortName}`;
    }
  }
  if (!obj) return;

  $('insp-name').value = obj.name || '';
  $('insp-x').value = obj.x ?? 0;
  $('insp-y').value = obj.y ?? 0;
  $('insp-w').value = obj.w ?? 10;
  $('insp-h').value = obj.h ?? 4;
  $('insp-rot').value = String(obj.rotation || 0);
  $('insp-donotprint').checked = Boolean(obj.doNotPrint);

  const isText = obj.type === 'text';
  const isBc = obj.type === 'barcode';
  const isRect = obj.type === 'rect';
  const isLine = obj.type === 'line';
  const isShape = isRect || isLine;
  const isTable = obj.type === 'table';
  const isImage = obj.type === 'image';
  $('insp-text-sec').classList.toggle('hidden', !isText);
  $('insp-bc-sec').classList.toggle('hidden', !isBc);
  $('insp-shape-sec')?.classList.toggle('hidden', !isShape);
  $('insp-table-sec')?.classList.toggle('hidden', !isTable);
  $('insp-image-sec')?.classList.toggle('hidden', !isImage);
  $('insp-ds-sec').classList.toggle('hidden', !(isText || isBc));

  if (isText) {
    $('insp-font').value = obj.fontFamily || 'Microsoft JhengHei';
    $('insp-pt').value = obj.fontPt ?? 8;
    $('insp-wscale').value = obj.widthScale ?? 100;
    $('insp-autofit').checked = Boolean(obj.autoFit);
    if ($('insp-text-color')) $('insp-text-color').value = obj.textColor || '#000000';
    if ($('insp-text-bg-on')) $('insp-text-bg-on').checked = Boolean(obj.bgColor);
    if ($('insp-text-bg')) $('insp-text-bg').value = obj.bgColor || '#fef08a';
    if ($('insp-text-border-mm')) $('insp-text-border-mm').value = Number(obj.borderMm) || 0;
    if ($('insp-text-border-color')) $('insp-text-border-color').value = obj.borderColor || '#000000';
    // 同步頂部工具列
    $('tb-font-family').value = obj.fontFamily || 'Microsoft JhengHei';
    $('tb-font-pt').value = obj.fontPt ?? 8;
    $('tb-width-scale').value = obj.widthScale ?? 100;
    $('tb-bold').classList.toggle('active', Boolean(obj.bold));
    $('tb-inverse').classList.toggle('active', Boolean(obj.inverse));
  }
  if (isBc) {
    $('insp-sym').value = obj.symbology || 'Code 128';
    $('insp-subset').value = obj.subset || 'Auto';
    $('insp-xdots').value = obj.xDots ?? 2;
    $('insp-bh').value = obj.barHeightMm ?? 6;
    $('insp-hr-pos').value = obj.humanPos || 'below';
    $('insp-hr-align').value = obj.humanAlign || 'center';
    $('insp-hr-pt').value = obj.humanPt ?? 5;
  }
  if (isShape) {
    if ($('insp-shape-title')) $('insp-shape-title').textContent = isRect ? '矩形外框樣式與底色' : '線條粗細、樣式與方向';
    $('insp-rect-sides-wrap')?.classList.toggle('hidden', !isRect);
    $('insp-rect-only')?.classList.toggle('hidden', !isRect);
    $('insp-line-only')?.classList.toggle('hidden', !isLine);
    if (isRect) {
      syncRectSideUI(obj);
      if ($('insp-radius-mm')) $('insp-radius-mm').value = Number(obj.radiusMm) || 0;
      if ($('insp-filled')) $('insp-filled').checked = Boolean(obj.filled);
      if ($('insp-fill-color')) $('insp-fill-color').value = obj.fillColor || '#f1f5f9';
    } else {
      if ($('insp-stroke-mm')) $('insp-stroke-mm').value = getStrokeMm(obj, 0.3);
      if ($('insp-stroke-style')) $('insp-stroke-style').value = obj.strokeStyle || 'solid';
      if ($('insp-stroke-color')) $('insp-stroke-color').value = obj.strokeColor || '#000000';
    }
  }
  if (isTable) {
    const rows = Math.max(1, Number(obj.rows) || 3);
    const cols = Math.max(1, Number(obj.cols) || 2);
    if ($('insp-tbl-rows')) $('insp-tbl-rows').value = rows;
    if ($('insp-tbl-cols')) $('insp-tbl-cols').value = cols;
    syncTblSideUI(obj);
    syncCellInlineRichUI(obj);
    if ($('insp-tbl-pt')) $('insp-tbl-pt').value = Number(obj.fontPt) || 8;
    if ($('insp-tbl-header')) $('insp-tbl-header').checked = Boolean(obj.headerRow);
    if ($('insp-tbl-hbg')) $('insp-tbl-hbg').value = obj.headerBg || '#1e293b';
    if ($('insp-tbl-hfg')) $('insp-tbl-hfg').value = obj.headerColor || '#ffffff';
    if ($('insp-tbl-colwidths')) $('insp-tbl-colwidths').value = Array.isArray(obj.colWidthsMm) ? obj.colWidthsMm.join(', ') : '';
    if ($('insp-tbl-rowheights')) $('insp-tbl-rowheights').value = Array.isArray(obj.rowHeightsMm) ? obj.rowHeightsMm.join(', ') : '';
    if (typeof syncTableTargetCellSelect === 'function') syncTableTargetCellSelect(obj);
    const cellsBox = $('insp-tbl-cells');
    if (cellsBox) {
      obj.cells = Array.isArray(obj.cells) ? obj.cells : [];
      const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let html = '';
      for (let r = 0; r < rows; r++) {
        if (!Array.isArray(obj.cells[r])) obj.cells[r] = [];
        html += `<div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:4px;">`;
        for (let c = 0; c < cols; c++) {
          const cur = obj.cells[r][c];
          const hasRuns = cur && typeof cur === 'object' && Array.isArray(cur.runs) && cur.runs.length > 0;
          const val = hasRuns
            ? cur.runs.map(rn => rn.text || '').join('')
            : (typeof cur === 'string' ? cur : (cur?.text || ''));
          const lineCnt = Math.min(4, Math.max(2, String(val).split(/\r?\n/).length));
          html += `<textarea rows="${lineCnt}" class="bt-input-sm" data-tbl-r="${r}" data-tbl-c="${c}" placeholder="R${r + 1}C${c + 1}（可按 Enter 多加一行）" style="width:100%;font-size:11px;padding:3px 5px;line-height:1.35;resize:vertical;height:auto;">${escHtml(val)}</textarea>`;
        }
        html += '</div>';
      }
      cellsBox.innerHTML = html;
      cellsBox.querySelectorAll('[data-tbl-r]').forEach(inp => {
        inp.onfocus = e => {
          const r = Number(e.target.dataset.tblR);
          const c = Number(e.target.dataset.tblC);
          activeTableCell = { objId: obj.id, r, c };
          if ($('insp-tbl-target-cell')) $('insp-tbl-target-cell').value = `${r},${c}`;
        };
        inp.oninput = e => {
          const r = Number(e.target.dataset.tblR);
          const c = Number(e.target.dataset.tblC);
          const nextText = e.target.value;
          if (!Array.isArray(obj.cells[r])) obj.cells[r] = [];
          const prev = obj.cells[r][c];
          if (typeof prev === 'object' && prev !== null) {
            prev.text = nextText;
            if (Array.isArray(prev.runs) && prev.runs.length) {
              // 若為售價格混排（如 {{price}} + 元，同行不同字級），保留尾綴片段樣式
              if (prev.runs.length === 2 && !String(prev.runs[0].text || '').includes('\n') && prev.runs[1].text && nextText.endsWith(prev.runs[1].text)) {
                prev.runs[0].text = nextText.slice(0, nextText.length - prev.runs[1].text.length);
              } else {
                const lines = nextText.split('\n');
                prev.runs = lines.map((ln, idx) => {
                  const base = prev.runs[Math.min(idx, prev.runs.length - 1)] || prev.runs[0];
                  return {
                    ...clone(base),
                    text: idx < lines.length - 1 ? `${ln}\n` : ln
                  };
                });
              }
            }
          } else {
            obj.cells[r][c] = nextText;
          }
          renderCanvasKeepFocus();
        };
      });
    }
  }
  if (isImage) {
    if ($('insp-img-fit')) $('insp-img-fit').value = obj.fit || 'contain';
    if ($('insp-img-radius')) $('insp-img-radius').value = Number(obj.radiusMm) || 0;
    if ($('insp-img-opacity')) $('insp-img-opacity').value = Number(obj.opacity ?? 100);
    if ($('insp-img-border-mm')) $('insp-img-border-mm').value = Number(obj.borderMm) || 0;
    if ($('insp-img-border-color')) $('insp-img-border-color').value = obj.borderColor || '#000000';
  }

  if (isText || isBc) {
    renderSubStringsEditor(obj, $('insp-substrings-list'));
  }
}

function renderSubStringsEditor(obj, containerEl) {
  if (!Array.isArray(obj.subStrings) || !obj.subStrings.length) {
    obj.subStrings = [{ id: 'ss_' + Date.now(), type: 'embedded', value: '文字', prefix: '', suffix: '' }];
  }
  containerEl.innerHTML = obj.subStrings.map((ss, idx) => {
    const fieldOpts = dbColumns.map(c => `<option value="${c}" ${ss.field === c ? 'selected' : ''}>${formatFieldLabel(c, true)}</option>`).join('');
    const extraField = ss.field && !dbColumns.includes(ss.field) ? `<option value="${ss.field}" selected>${formatFieldLabel(ss.field, true)}</option>` : '';
    let detailHtml = '';
    if (ss.type === 'embedded') {
      detailHtml = `<input type="text" data-ss-val="${idx}" class="bt-input-sm" style="width:100%;" value="${(ss.value || '').replace(/"/g, '&quot;')}" placeholder="輸入固定常數文字（如：元、全素）" />`;
    } else if (ss.type === 'db_field') {
      detailHtml = `
        <div class="bt-prop-2col" style="margin-bottom:4px;">
          <select data-ss-field="${idx}" class="bt-select-sm" style="width:100%;">${extraField}${fieldOpts}</select>
          <input type="text" data-ss-sample="${idx}" class="bt-input-sm" style="width:100%;" value="${(ss.sample || '').replace(/"/g, '&quot;')}" placeholder="預設範例值" />
        </div>`;
    } else if (ss.type === 'clock') {
      detailHtml = `
        <div class="bt-prop-2col" style="margin-bottom:4px;">
          <select data-ss-clkfmt="${idx}" class="bt-select-sm">
            <option value="YYYYMMDD" ${ss.clockFormat === 'YYYYMMDD' ? 'selected' : ''}>YYYYMMDD</option>
            <option value="YYYY/MM/DD" ${ss.clockFormat === 'YYYY/MM/DD' ? 'selected' : ''}>YYYY/MM/DD</option>
            <option value="ROC" ${ss.clockFormat === 'ROC' ? 'selected' : ''}>民國年</option>
          </select>
          <input type="number" data-ss-clkoff="${idx}" class="bt-input-sm" value="${ss.offsetDays || 0}" placeholder="+保存天數" title="加上保存期限天數" />
        </div>`;
    } else if (ss.type === 'serial') {
      detailHtml = `
        <div class="bt-prop-2col" style="margin-bottom:4px;">
          <input type="text" data-ss-serstart="${idx}" class="bt-input-sm" value="${ss.serialStart || '001'}" placeholder="起始序號" />
          <input type="number" data-ss-serstep="${idx}" class="bt-input-sm" value="${ss.serialStep || 1}" placeholder="遞增步進" />
        </div>`;
    } else if (ss.type === 'named') {
      detailHtml = `<input type="text" data-ss-named="${idx}" class="bt-input-sm" style="width:100%;margin-bottom:4px;" value="${ss.namedKey || 'product_name'}" placeholder="具名變數名稱" />`;
    }

    return `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;padding:6px;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;gap:4px;">
          <span style="font-size:11px;font-weight:700;color:#334155;">#${idx + 1}</span>
          <select data-ss-type="${idx}" class="bt-select-sm" style="flex:1;">
            <option value="db_field" ${ss.type === 'db_field' ? 'selected' : ''}>資料庫欄位</option>
            <option value="embedded" ${ss.type === 'embedded' ? 'selected' : ''}>內嵌固定文字</option>
            <option value="clock" ${ss.type === 'clock' ? 'selected' : ''}>時鐘 / 有效日期</option>
            <option value="serial" ${ss.type === 'serial' ? 'selected' : ''}>序列化遞增序號</option>
            <option value="named" ${ss.type === 'named' ? 'selected' : ''}>具名資料來源</option>
          </select>
          ${obj.subStrings.length > 1 ? `<button type="button" data-ss-del="${idx}" class="bt-btn" style="height:20px;padding:0 5px;color:#dc2626;">✕</button>` : ''}
        </div>
        ${detailHtml}
        <div class="bt-prop-2col" style="margin-top:4px;">
          <input type="text" data-ss-pre="${idx}" class="bt-input-sm" value="${(ss.prefix || '').replace(/"/g, '&quot;')}" placeholder="前綴 (如 $)" />
          <input type="text" data-ss-suf="${idx}" class="bt-input-sm" value="${(ss.suffix || '').replace(/"/g, '&quot;')}" placeholder="後綴 (如 元)" />
        </div>
      </div>`;
  }).join('');

  containerEl.querySelectorAll('[data-ss-type]').forEach(sel => sel.onchange = () => {
    pushUndo();
    const ss = obj.subStrings[Number(sel.dataset.ssType)];
    ss.type = sel.value;
    if (ss.type === 'db_field' && !ss.field) ss.field = dbColumns[0] || 'porduct_name';
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-del]').forEach(b => b.onclick = () => {
    pushUndo();
    obj.subStrings.splice(Number(b.dataset.ssDel), 1);
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-val]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssVal)].value = inp.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-field]').forEach(sel => sel.onchange = () => {
    obj.subStrings[Number(sel.dataset.ssField)].field = sel.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-sample]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssSample)].sample = inp.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-clkfmt]').forEach(sel => sel.onchange = () => {
    obj.subStrings[Number(sel.dataset.ssClkfmt)].clockFormat = sel.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-clkoff]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssClkoff)].offsetDays = Number(inp.value) || 0;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-serstart]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssSerstart)].serialStart = inp.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-serstep]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssSerstep)].serialStep = Number(inp.value) || 1;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-named]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssNamed)].namedKey = inp.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-pre]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssPre)].prefix = inp.value;
    renderCanvas();
  });
  containerEl.querySelectorAll('[data-ss-suf]').forEach(inp => inp.oninput = () => {
    obj.subStrings[Number(inp.dataset.ssSuf)].suffix = inp.value;
    renderCanvas();
  });
}

// ---------------- 原版雙擊樹狀屬性對話框 (Property Page Dialog) ----------------
let activePropTab = 'general';
function openObjectPropsModal() {
  const obj = getSelectedObj();
  if (!obj) return;
  $('obj-modal-title').textContent = `${obj.type === 'barcode' ? '條碼屬性' : '文字／物件屬性'} — ${obj.name || obj.id}`;
  renderObjectPropTabContent();
  $('modal-obj-props').classList.remove('hidden');
}

function renderObjectPropTabContent() {
  const obj = getSelectedObj();
  const box = $('obj-prop-content');
  if (!obj || !box) return;
  document.querySelectorAll('#obj-prop-tree button').forEach(b => b.classList.toggle('active', b.dataset.ptab === activePropTab));

  if (activePropTab === 'general') {
    box.innerHTML = `
      <h4 style="margin:0 0 10px;color:#162847;">一般與精確毫米位置</h4>
      <div class="bt-prop-row"><label>物件名稱</label><input id="mp-name" class="bt-input-sm" value="${obj.name || ''}" /></div>
      <div class="bt-prop-2col" style="margin-bottom:8px;">
        <div><label>X 座標 (mm)</label><input id="mp-x" type="number" step="0.05" class="bt-input-sm" style="width:100%;" value="${obj.x}" /></div>
        <div><label>Y 座標 (mm)</label><input id="mp-y" type="number" step="0.05" class="bt-input-sm" style="width:100%;" value="${obj.y}" /></div>
      </div>
      <div class="bt-prop-2col" style="margin-bottom:8px;">
        <div><label>寬度 (mm)</label><input id="mp-w" type="number" step="0.05" class="bt-input-sm" style="width:100%;" value="${obj.w}" /></div>
        <div><label>高度 (mm)</label><input id="mp-h" type="number" step="0.05" class="bt-input-sm" style="width:100%;" value="${obj.h}" /></div>
      </div>`;
    box.querySelector('#mp-name').oninput = e => { obj.name = e.target.value; renderCanvas(); };
    box.querySelector('#mp-x').oninput = e => { obj.x = Number(e.target.value) || 0; renderCanvas(); };
    box.querySelector('#mp-y').oninput = e => { obj.y = Number(e.target.value) || 0; renderCanvas(); };
    box.querySelector('#mp-w').oninput = e => { obj.w = Number(e.target.value) || 1; renderCanvas(); };
    box.querySelector('#mp-h').oninput = e => { obj.h = Number(e.target.value) || 1; renderCanvas(); };
  } else if (activePropTab === 'font') {
    box.innerHTML = `
      <h4 style="margin:0 0 10px;color:#162847;">字型與水平字寬縮放比例（Width Scale %）</h4>
      <div class="bt-prop-row"><label>字型名稱</label>
        <select id="mp-font" class="bt-select-sm">
          <option value="Microsoft JhengHei" ${obj.fontFamily === 'Microsoft JhengHei' ? 'selected' : ''}>Microsoft JhengHei (微軟正黑體)</option>
          <option value="PMingLiU" ${obj.fontFamily === 'PMingLiU' ? 'selected' : ''}>新細明體</option>
          <option value="DFKai-SB" ${obj.fontFamily === 'DFKai-SB' ? 'selected' : ''}>標楷體</option>
          <option value="Arial" ${obj.fontFamily === 'Arial' ? 'selected' : ''}>Arial</option>
        </select>
      </div>
      <div class="bt-prop-2col" style="margin-bottom:8px;">
        <div><label>字級大小 (pt)</label><input id="mp-pt" type="number" step="0.5" value="${obj.fontPt || 8}" class="bt-input-sm" style="width:100%;" /></div>
        <div><label>水平字寬縮放 (%)</label><input id="mp-ws" type="number" step="0.1" value="${obj.widthScale || 100}" class="bt-input-sm" style="width:100%;" /></div>
      </div>
      <div style="display:flex;gap:6px;margin-bottom:10px;">
        <button type="button" class="bt-btn bt-btn-outline" data-ws-preset="69.2">套用原版 69.2% 窄體效期比例</button>
        <button type="button" class="bt-btn bt-btn-outline" data-ws-preset="100">恢復 100% 標準字寬</button>
      </div>`;
    box.querySelector('#mp-font').onchange = e => { obj.fontFamily = e.target.value; renderCanvas(); };
    box.querySelector('#mp-pt').oninput = e => { obj.fontPt = Number(e.target.value) || 8; renderCanvas(); };
    box.querySelector('#mp-ws').oninput = e => { obj.widthScale = Number(e.target.value) || 100; renderCanvas(); };
    box.querySelectorAll('[data-ws-preset]').forEach(b => b.onclick = () => {
      obj.widthScale = Number(b.dataset.wsPreset);
      box.querySelector('#mp-ws').value = obj.widthScale;
      renderCanvas();
    });
  } else if (activePropTab === 'barcode') {
    box.innerHTML = `
      <h4 style="margin:0 0 10px;color:#162847;">條碼幾何與人眼可讀字元對齊</h4>
      <div class="bt-prop-row"><label>條碼碼制</label>
        <select id="mp-sym" class="bt-select-sm">
          ${['Code 128','EAN-13','EAN-8','UPC-A','Code 39','ITF-14','QR Code','Data Matrix'].map(s => `<option ${obj.symbology === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="bt-prop-2col" style="margin-bottom:8px;">
        <div><label>X 維度窄條 (dots)</label><input id="mp-dots" type="number" min="1" max="20" value="${obj.xDots || 2}" class="bt-input-sm" style="width:100%;" /></div>
        <div><label>條碼線高 (mm)</label><input id="mp-bh" type="number" step="0.2" value="${obj.barHeightMm || 6}" class="bt-input-sm" style="width:100%;" /></div>
      </div>
      <div class="bt-prop-row"><label>可讀碼對齊</label>
        <select id="mp-hralign" class="bt-select-sm">
          <option value="center" ${obj.humanAlign === 'center' ? 'selected' : ''}>置中一般字距</option>
          <option value="justify" ${obj.humanAlign === 'justify' ? 'selected' : ''}>隨條碼寬度左右分散對齊</option>
        </select>
      </div>`;
    box.querySelector('#mp-sym').onchange = e => { obj.symbology = e.target.value; renderCanvas(); };
    box.querySelector('#mp-dots').oninput = e => { obj.xDots = Number(e.target.value) || 2; renderCanvas(); };
    box.querySelector('#mp-bh').oninput = e => { obj.barHeightMm = Number(e.target.value) || 6; renderCanvas(); };
    box.querySelector('#mp-hralign').onchange = e => { obj.humanAlign = e.target.value; renderCanvas(); };
  } else {
    box.innerHTML = `<h4 style="margin:0 0 10px;color:#162847;">多子字串串接清單（SubStrings）</h4><div id="mp-ss-mount"></div>`;
    renderSubStringsEditor(obj, box.querySelector('#mp-ss-mount'));
  }
}

document.querySelectorAll('#obj-prop-tree button').forEach(b => b.onclick = () => {
  activePropTab = b.dataset.ptab;
  renderObjectPropTabContent();
});

// ---------------- F5: Excel / CSV / 智慧核商品庫 資料庫連線精靈 ----------------
function setActiveRecords(label, rows, opts = {}) {
  dbSourceLabel = label;
  const cleanRows = rows.filter(r => Object.values(r).some(v => String(v ?? '').trim() !== ''));
  dbRecords = cleanRows.length ? cleanRows : [{ product_name: '無資料列', barcode: '0000', price: '0', valid_date: '', print: 1 }];
  const colSet = new Set();
  dbRecords.slice(0, 50).forEach(r => Object.keys(r).forEach(k => colSet.add(k)));
  ['product_name', 'barcode', 'price', 'weight', 'unit', 'veget', 'valid_date', 'note', 'company', 'print'].forEach(k => colSet.add(k));
  dbColumns = dedupeCanonicalColumns([...colSet]);
  dbRecordsVersion += 1;
  curRecIdx = 0;
  curSheetIdx = 0;
  recordSelectedSet = new Set(dbRecords.map((_, idx) => idx));
  recordCopiesOverride = new Map();
  bumpPackVersion();
  if (!$('modal-db-setup')?.classList.contains('hidden')) {
    renderDbPreviewTable();
  }
  if (!opts.skipRender) {
    renderCanvas();
    if (activeView === 'preview') renderBackingPreviewView();
  }
}

function renderDbPreviewTable() {
  const tbl = $('db-preview-table');
  if (!tbl) return;
  const cols = dbColumns.slice(0, 9);
  const head = `<thead><tr><th>#</th>${cols.map(c => `<th title="${c}">${formatFieldLabel(c)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${dbRecords.slice(0, 40).map((r, i) => `<tr><td>${i + 1}</td>${cols.map(c => `<td>${normalizeCellValue(lookupRecordField(r, c) ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
  tbl.innerHTML = head + body;
}

function rebuildFromWorkbook() {
  if (!activeWorkbook || !window.XLSX) return;
  const mainSheet = $('db-sheet-select').value;
  const joinSheet = $('db-join-sheet-select').value;
  const ws = activeWorkbook.Sheets[mainSheet];
  if (!ws) return;

  const rawRows = window.XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
  let rows = rawRows.map(r => {
    const out = {};
    for (const [k, v] of Object.entries(r)) out[String(k).trim()] = normalizeCellValue(v);
    return out;
  });

  if (joinSheet && activeWorkbook.Sheets[joinSheet]) {
    const jRaw = window.XLSX.utils.sheet_to_json(activeWorkbook.Sheets[joinSheet], { defval: '', raw: true });
    const joinMap = new Map();
    jRaw.forEach(jr => {
      const clean = {};
      for (const [k, v] of Object.entries(jr)) clean[String(k).trim()] = normalizeCellValue(v);
      const key = clean['no.'] || clean['no'] || clean['barcode'] || clean['id'];
      if (key) joinMap.set(key, clean);
    });
    rows = rows.map(r => {
      const key = r['no.'] || r['no'] || r['barcode'] || r['id'];
      return key && joinMap.has(key) ? { ...joinMap.get(key), ...r } : r;
    });
  }

  if ($('db-filter-print-gt0').checked) {
    rows = rows.filter(r => Number(lookupRecordField(r, 'print') || 0) > 0);
  }
  if ($('db-filter-status-empty').checked) {
    rows = rows.filter(r => !String(lookupRecordField(r, 'status') || '').trim());
  }

  setActiveRecords(`Excel: ${mainSheet} (${rows.length} 筆)`, rows);
}

async function handleExcelUpload(file) {
  if (!file) return;
  if (!window.XLSX) return toast('err', 'Excel 解析元件載入中，請稍候 1 秒再試');
  const buf = await file.arrayBuffer();
  activeWorkbook = window.XLSX.read(buf, { type: 'array' });
  const names = activeWorkbook.SheetNames || [];
  if (!names.length) return toast('err', '此檔案內沒有工作表');
  $('db-sheet-select').innerHTML = names.map(n => `<option value="${n}">${n}</option>`).join('');
  $('db-join-sheet-select').innerHTML = `<option value="">（不關聯其他工作表）</option>` + names.map(n => `<option value="${n}">${n}</option>`).join('');
  $('db-xlsx-sheet-box').classList.remove('hidden');

  // 若目前範本有指定工作表名稱則自動選中
  const pref = template.dbConfig?.sheetName;
  if (pref && names.includes(pref)) $('db-sheet-select').value = pref;
  rebuildFromWorkbook();
  toast('ok', `已載入 ${file.name}（共 ${names.length} 個工作表）`);
}

// ---------------- F7: 三排拼版計算、記憶體分配快取表、Ctrl+P 列印對話框、CSS @page 與 WebUSB 出紙 ----------------
const OBJ_UID_MAP = new WeakMap();
let nextObjUid = 1;
function getObjUid(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  let id = OBJ_UID_MAP.get(obj);
  if (!id) {
    id = nextObjUid++;
    OBJ_UID_MAP.set(obj, id);
  }
  return id;
}

const PACK_MEMO_CACHE = { key: '', hash: 0, cacheId: 0, result: null };
let nextPackCacheId = 1;

function getRecordCopies(rec, idx) {
  if (recordCopiesOverride.has(idx)) return Math.max(0, Number(recordCopiesOverride.get(idx)) || 0);
  const mode = $('pr-copies-mode')?.value || template.page.copiesMode || 'field';
  if (mode === 'fixed') return Math.max(1, Number($('pr-copies-fixed')?.value) || 1);
  const col = $('pr-copies-field')?.value || template.page.copiesField || 'print';
  const raw = lookupRecordField(rec, col);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function parseRangeIndices(rangeStr, maxLen) {
  const s = String(rangeStr || '').trim();
  if (!s) return null;
  const set = new Set();
  for (const part of s.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = Math.max(1, parseInt(m[1], 10));
      const b = Math.min(maxLen, parseInt(m[2], 10));
      for (let i = a; i <= b; i++) set.add(i - 1);
    } else if (/^\d+$/.test(t)) {
      const idx = parseInt(t, 10) - 1;
      if (idx >= 0 && idx < maxLen) set.add(idx);
    }
  }
  return set;
}

/**
 * 將選取的商品紀錄與份數拼成實體底紙列／整頁紙張（內建 O(1) FNV-1a 記憶體分配快取表，避免每次畫布互動重複配置分頁陣列）
 */
function buildPhysicalRows() {
  const cols = Math.max(1, Number(template.page.cols) || 1);
  const pageRows = Math.max(1, Number(template.page.rows) || 1);
  const perSheet = pageRows * cols;
  const safeStart = Math.min(Math.min(50, perSheet), Math.max(1, startCell));
  const serialGroups = Math.max(1, Number($('pr-serial-count')?.value) || 1);
  const dupPerRec = $('pr-duplicate-per-rec') ? $('pr-duplicate-per-rec').checked : Boolean(template.page?.duplicatePerRecord);
  const continuous = $('pr-continuous-pack') ? $('pr-continuous-pack').checked : true;
  const rangeRaw = String($('pr-range-input')?.value || '').trim();
  const copiesMode = $('pr-copies-mode')?.value || template.page.copiesMode || 'field';
  const copiesField = $('pr-copies-field')?.value || template.page.copiesField || 'print';
  const copiesFixed = Number($('pr-copies-fixed')?.value) || 1;

  const cacheKey = `${cols}|${pageRows}|${safeStart}|${serialGroups}|${dupPerRec ? 1 : 0}|${continuous ? 1 : 0}|${copiesMode}|${copiesField}|${copiesFixed}|${rangeRaw}|${dbRecords.length}|${dbRecordsVersion}|${packStateVersion}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < dbRecords.length; i++) {
    const rec = dbRecords[i];
    const sel = recordSelectedSet.has(i) ? 1 : 0;
    const cp = sel ? getRecordCopies(rec, i) : 0;
    h = Math.imul(h ^ getObjUid(rec), 16777619) >>> 0;
    h = Math.imul(h ^ ((sel << 16) | (cp & 0xffff)), 16777619) >>> 0;
  }
  if (PACK_MEMO_CACHE.result && PACK_MEMO_CACHE.key === cacheKey && PACK_MEMO_CACHE.hash === h) {
    return PACK_MEMO_CACHE.result;
  }

  const rangeSet = parseRangeIndices(rangeRaw, dbRecords.length);
  const cells = [];
  // 起始貼紙格偏移（例如從第 2 格開始印，則第 1 格填 null 空白跳過）
  for (let s = 1; s < safeStart; s++) cells.push(null);

  let totalStickers = 0;
  const jobSummaryRecords = [];

  dbRecords.forEach((rec, idx) => {
    if (rangeSet ? !rangeSet.has(idx) : !recordSelectedSet.has(idx)) return;
    const baseCopies = getRecordCopies(rec, idx);
    if (baseCopies <= 0) return;
    const copies = dupPerRec ? baseCopies * 2 : baseCopies;

    if (!continuous && cells.length % perSheet !== 0) {
      while (cells.length % perSheet !== 0) cells.push(null);
    }
    for (let sr = 0; sr < serialGroups; sr++) {
      for (let c = 0; c < copies; c++) {
        cells.push({ record: rec, recordIndex: idx, serialIndex: sr });
        totalStickers++;
      }
    }
    jobSummaryRecords.push({
      name: String(lookupRecordField(rec, 'porduct_name') || '未命名').slice(0, 120),
      barcode: String(lookupRecordField(rec, 'barcode') || '').slice(0, 80),
      price: String(lookupRecordField(rec, 'price') || '').slice(0, 30),
      valid_date: String(lookupRecordField(rec, 'valid_date') || '').slice(0, 30),
      copies: copies * serialGroups
    });
  });

  const rows = [];
  for (let i = 0; i < cells.length; i += perSheet) {
    const slice = cells.slice(i, i + perSheet);
    if (slice.some(Boolean)) {
      while (slice.length < perSheet) slice.push(null);
      rows.push(slice);
    }
  }
  const lastRowUsed = rows.length ? rows[rows.length - 1].reduce((acc, c, i) => (c ? i + 1 : acc), 0) : 0;
  const result = { rows, totalStickers, lastRowUsed, cols, pageRows, perSheet, jobSummaryRecords, cacheId: ++nextPackCacheId };
  PACK_MEMO_CACHE.key = cacheKey;
  PACK_MEMO_CACHE.hash = h;
  PACK_MEMO_CACHE.cacheId = result.cacheId;
  PACK_MEMO_CACHE.result = result;
  return result;
}

function renderStartCellButtons(containerEl) {
  if (!containerEl) return;
  const cols = Math.max(1, Number(template.page.cols) || 1);
  const pageRows = Math.max(1, Number(template.page.rows) || 1);
  const perSheet = Math.min(50, pageRows * cols);
  if (startCell > perSheet) startCell = 1;
  const labels = ['(1) 左', '(2) 中', '(3) 右'];

  if (perSheet > 9) {
    containerEl.innerHTML = `<span style="font-size:12px;color:#334155;">從第 <input type="number" min="1" max="${perSheet}" value="${startCell}" data-scell-input="1" class="bt-input-sm" style="width:54px;text-align:center;" /> / ${perSheet} 格起印</span>`;
    const inp = containerEl.querySelector('[data-scell-input]');
    if (inp) {
      inp.onchange = () => {
        startCell = Math.min(perSheet, Math.max(1, parseInt(inp.value, 10) || 1));
        bumpPackVersion();
        renderStartCellButtons($('pr-start-cells'));
        renderStartCellButtons($('preview-start-cells'));
        updatePrintPackSummary();
        if (activeView === 'design') renderCanvas();
        if (activeView === 'preview') renderBackingPreviewView();
      };
    }
    return;
  }

  containerEl.innerHTML = Array.from({ length: perSheet }, (_, i) => {
    const n = i + 1;
    const text = (perSheet === 3 && pageRows === 1) ? labels[i] : `第 ${n} 格`;
    return `<button type="button" class="bt-start-cell-btn ${startCell === n ? 'active' : ''}" data-scell="${n}">${text}</button>`;
  }).join('');
  containerEl.querySelectorAll('[data-scell]').forEach(b => b.onclick = () => {
    startCell = Number(b.dataset.scell);
    bumpPackVersion();
    renderStartCellButtons($('pr-start-cells'));
    renderStartCellButtons($('preview-start-cells'));
    updatePrintPackSummary();
    if (activeView === 'design') renderCanvas();
    if (activeView === 'preview') renderBackingPreviewView();
  });
}

function updatePrintPackSummary() {
  const { rows, totalStickers, lastRowUsed, perSheet, pageRows } = buildPhysicalRows();
  const el = $('pr-pack-summary');
  if (el) {
    const unitName = pageRows > 1 || Number(template.page.pageWidth) >= 130 || Number(template.page.pageHeight) >= 130 ? '頁紙張' : '排底紙';
    el.textContent = `本次共印 ${totalStickers} 格 · 共 ${rows.length} ${unitName}（每頁 ${perSheet} 格，最後一頁停在第 ${lastRowUsed || 0} 格）`;
  }
}

function populatePrinterPresetControls() {
  const dl = $('printer-presets-datalist');
  if (dl && !dl.children.length) {
    dl.innerHTML = PRINTER_PRESETS.map(p => `<option value="${p.name}">${p.label}</option>`).join('');
  }
  const optsHtml = PRINTER_PRESETS.map(p => `<option value="${p.id}">${p.label}</option>`).join('')
    + `<option value="__custom__">✍️ 自訂其他廠牌／型號名稱…</option>`;
  if ($('ps-printer-preset') && !$('ps-printer-preset').children.length) $('ps-printer-preset').innerHTML = optsHtml;
  if ($('pr-printer-preset') && !$('pr-printer-preset').children.length) $('pr-printer-preset').innerHTML = optsHtml;
}

function matchPresetIdByName(name) {
  const s = String(name || '').trim().toLowerCase();
  const hit = PRINTER_PRESETS.find(p => p.name.toLowerCase() === s);
  return hit ? hit.id : '__custom__';
}

function syncWifiHttpButtonUI() {
  const url = ($('pr-wifi-url')?.value || '').trim();
  $('btn-pr-wifi-http')?.classList.toggle('hidden', !url);
}

function syncPrintModalSettingsToTemplate() {
  const pName = ($('pr-printer')?.value || '').trim() || DEFAULT_PRINTER_NAME;
  template.printerName = pName;
  template.printerLang = $('pr-lang')?.value || DEFAULT_PRINTER_LANG;
  template.dpi = Number($('pr-dpi')?.value) || DEFAULT_PRINTER_DPI;
  template.page.speed = Number($('pr-speed')?.value) || 3.0;
  template.page.density = Number($('pr-density')?.value) || 8;
  const wifiUrl = ($('pr-wifi-url')?.value || '').trim();
  template.wifiEndpoint = wifiUrl;
  try {
    if (wifiUrl) localStorage.setItem(WIFI_URL_CACHE_KEY, wifiUrl);
    else localStorage.removeItem(WIFI_URL_CACHE_KEY);
  } catch {}
}

function openPrintDialog() {
  populatePrinterPresetControls();
  const pName = template.printerName || DEFAULT_PRINTER_NAME;
  const inferred = inferPrinterSpecFromName(pName, template.dpi || DEFAULT_PRINTER_DPI, template.printerLang || '');
  const lang = template.printerLang || inferred.lang || DEFAULT_PRINTER_LANG;
  const dpi = Number(template.dpi) || inferred.dpi || DEFAULT_PRINTER_DPI;

  $('pr-printer').value = pName;
  $('pr-printer-preset').value = matchPresetIdByName(pName);
  $('pr-lang').value = lang;
  $('pr-dpi').value = String(dpi);
  $('pr-speed').value = template.page.speed || 3.0;
  $('pr-density').value = template.page.density || 8;
  let savedWifi = template.wifiEndpoint || '';
  if (!savedWifi) {
    try { savedWifi = localStorage.getItem(WIFI_URL_CACHE_KEY) || ''; } catch {}
  }
  if ($('pr-wifi-url')) $('pr-wifi-url').value = savedWifi;
  syncWifiHttpButtonUI();

  const cfSel = $('pr-copies-field');
  cfSel.innerHTML = dbColumns.map(c => `<option value="${c}">${formatFieldLabel(c, true)}</option>`).join('');
  const preferredCol = dbColumns.find(c => /^(print|count|copies)$/i.test(c)) || dbColumns[0];
  cfSel.value = preferredCol;

  // 若所有紀錄該欄皆為 0 或無此欄，自動切換為固定張數 1 張方便立即列印
  const anyPositiveField = dbRecords.some(r => Number(lookupRecordField(r, preferredCol)) > 0);
  $('pr-copies-mode').value = anyPositiveField ? 'field' : 'fixed';
  if ($('pr-duplicate-per-rec')) $('pr-duplicate-per-rec').checked = Boolean(template.page?.duplicatePerRecord);
  if ($('pr-align-center')) $('pr-align-center').checked = Boolean(template.page?.alignSheetCenter);
  if ($('pr-cut-line')) $('pr-cut-line').value = template.page?.cutLineStyle || 'none';
  syncCopiesModeUI();
  renderStartCellButtons($('pr-start-cells'));
  renderPrintRecordsTable();
  updatePrintPackSummary();
  $('modal-print').classList.remove('hidden');
}

function syncCopiesModeUI() {
  const isField = $('pr-copies-mode').value === 'field';
  $('pr-copies-field-wrap').classList.toggle('hidden', !isField);
  $('pr-copies-fixed-wrap').classList.toggle('hidden', isField);
}

function bindPrintRecordsDelegation(tb) {
  if (!tb || tb.dataset.delegatedBound) return;
  tb.dataset.delegatedBound = '1';
  tb.addEventListener('change', e => {
    const chk = e.target.closest?.('input[data-pr-chk]');
    if (!chk) return;
    const i = Number(chk.dataset.prChk);
    if (chk.checked) recordSelectedSet.add(i);
    else recordSelectedSet.delete(i);
    bumpPackVersion();
    const allChks = tb.querySelectorAll('input[data-pr-chk]');
    const chkAll = $('pr-check-all');
    if (chkAll && allChks.length) {
      chkAll.checked = Array.from(allChks).every(c => c.checked);
    }
    updatePrintPackSummary();
    if (activeView === 'design') renderCanvas();
  });
  tb.addEventListener('input', e => {
    const inp = e.target.closest?.('input[data-pr-qty]');
    if (!inp) return;
    const idx = Number(inp.dataset.prQty);
    recordCopiesOverride.set(idx, Math.max(0, Number(inp.value) || 0));
    if (!recordSelectedSet.has(idx)) {
      recordSelectedSet.add(idx);
      const rowChk = inp.closest('tr')?.querySelector('input[data-pr-chk]');
      if (rowChk) rowChk.checked = true;
    }
    bumpPackVersion();
    updatePrintPackSummary();
    if (activeView === 'design') renderCanvas();
  });
}

function renderPrintRecordsTable() {
  const q = ($('pr-search-rec')?.value || '').trim().toLowerCase();
  const tb = $('pr-records-tbody');
  if (!tb) return;
  bindPrintRecordsDelegation(tb);
  tb.innerHTML = dbRecords.map((rec, idx) => {
    const name = normalizeCellValue(lookupRecordField(rec, 'porduct_name') ?? '');
    const bc = normalizeCellValue(lookupRecordField(rec, 'barcode') ?? '');
    const price = normalizeCellValue(lookupRecordField(rec, 'price') ?? '');
    const vdate = normalizeCellValue(lookupRecordField(rec, 'valid_date') ?? '');
    if (q && !name.toLowerCase().includes(q) && !bc.toLowerCase().includes(q)) return '';
    const checked = recordSelectedSet.has(idx);
    const copies = getRecordCopies(rec, idx);
    return `
      <tr>
        <td><input type="checkbox" data-pr-chk="${idx}" ${checked ? 'checked' : ''} /></td>
        <td>${idx + 1}</td>
        <td><strong>${name || '—'}</strong></td>
        <td style="font-family:monospace;">${bc || '—'}</td>
        <td>${price ? `$${price}` : '—'}</td>
        <td>${vdate || '—'}</td>
        <td><input type="number" min="0" data-pr-qty="${idx}" value="${copies}" class="bt-input-sm" style="width:70px;text-align:right;" /></td>
      </tr>`;
  }).join('');
  const visibleChks = tb.querySelectorAll('input[data-pr-chk]');
  if ($('pr-check-all')) {
    $('pr-check-all').checked = visibleChks.length > 0 && Array.from(visibleChks).every(c => c.checked);
  }
}

// 渲染「列印預覽（1x3 底紙或 A4/A5 整頁真實拼版）」頁籤（採分幀漸進式 DocumentFragment 掛載，首屏零卡頓）
let previewChunkRafId = 0;
function renderBackingPreviewView() {
  if (previewChunkRafId) {
    cancelAnimationFrame(previewChunkRafId);
    previewChunkRafId = 0;
  }
  renderStartCellButtons($('preview-start-cells'));
  const pack = buildPhysicalRows();
  const { rows, totalStickers, lastRowUsed, cols, pageRows, perSheet } = pack;
  const p = template.page;
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const unitName = pageRows > 1 || pageW >= 130 || pageH >= 130 ? '頁紙張' : '排底紙';
  const orientTag = pageW > pageH ? '橫印' : '直印';
  $('preview-summary-title').textContent = `真實拼版預覽（${pageW}×${pageH}mm ${orientTag} · 共 ${totalStickers} 格 / ${rows.length} ${unitName}）`;
  $('preview-summary-sub').textContent = rows.length
    ? `起始於第 ${startCell} 格，最後一頁停在第 ${lastRowUsed} / ${perSheet} 格${rows.length > 60 ? '（預覽顯示前 60 頁，實際列印將完整輸出全部頁數）' : ''}`
    : '目前選取紀錄之列印張數為 0（請開啟 Ctrl+P 列印設定調整份數）';

  const strip = $('bt-preview-strip');
  strip.innerHTML = '';
  const availW = Math.max(240, ($('view-preview')?.clientWidth || window.innerWidth) - 36);
  const ppm = Math.min(BASE_PX_PER_MM * 2.4, availW / pageW);
  const labelW = Number(p.labelWidth) || (pageW / cols);
  const labelH = Number(p.labelHeight) || (pageRows > 1 ? (pageH / pageRows) : pageH);
  const gapH = Number(p.gapHorz) || 0;
  const gapV = pageRows > 1 ? (Number(p.gapVert) || 0) : 0;
  const marginL = Number(p.marginLeft) || 0;
  const marginT = Number(p.marginTop) || 0;
  const radiusPx = p.shape === 'round-rect' ? (Number(p.cornerRadius ?? 1.5) * ppm) : 0;
  const visibleObjects = (template.objects || []).filter(obj => !obj.doNotPrint);
  const maxSheets = Math.min(60, rows.length);

  const buildSheetElement = (sheetCells, sIdx) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'bt-preview-row';
    rowEl.dataset.sheetIdx = String(sIdx);
    rowEl.style.width = `${pageW * ppm}px`;
    rowEl.style.height = `${pageH * ppm}px`;

    const pageTag = document.createElement('span');
    pageTag.style.cssText = 'position:absolute;right:4px;top:3px;z-index:8;background:rgba(15,23,42,0.72);color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;pointer-events:none;';
    pageTag.textContent = `第 ${sIdx + 1} / ${rows.length} 頁`;
    rowEl.appendChild(pageTag);

    sheetCells.forEach((cell, slotIdx) => {
      const rIdx = Math.floor(slotIdx / cols);
      const cIdx = slotIdx % cols;
      const cellEl = document.createElement('div');
      cellEl.style.position = 'absolute';
      cellEl.style.left = `${(marginL + cIdx * (labelW + gapH)) * ppm}px`;
      cellEl.style.top = `${(marginT + rIdx * (labelH + gapV)) * ppm}px`;
      cellEl.style.width = `${labelW * ppm}px`;
      cellEl.style.height = `${labelH * ppm}px`;
      cellEl.style.borderRadius = `${radiusPx}px`;

      if (!cell) {
        cellEl.style.border = '1px dashed #94a3b8';
        cellEl.style.background = 'rgba(255,255,255,0.35)';
        cellEl.style.display = 'flex';
        cellEl.style.alignItems = 'center';
        cellEl.style.justifyContent = 'center';
        cellEl.style.fontSize = '10px';
        cellEl.style.color = '#64748b';
        cellEl.textContent = sIdx === 0 && slotIdx < startCell - 1 ? '（起印前跳過）' : '（空白格）';
      } else {
        cellEl.style.background = '#fff';
        cellEl.style.border = '1px solid #64748b';
        cellEl.style.overflow = 'hidden';
        for (let oi = 0; oi < visibleObjects.length; oi++) {
          const obj = visibleObjects[oi];
          cellEl.appendChild(renderObjectDOM(obj.type === 'barcode' ? { ...obj } : obj, cell.record, ppm, false));
        }
      }
      rowEl.appendChild(cellEl);
    });
    return rowEl;
  };

  const initialEnd = Math.min(maxSheets, Math.max(4, curSheetIdx + 2));
  const firstFrag = document.createDocumentFragment();
  for (let i = 0; i < initialEnd; i++) {
    firstFrag.appendChild(buildSheetElement(rows[i], i));
  }
  strip.appendChild(firstFrag);

  let nextIdx = initialEnd;
  const pumpChunk = () => {
    previewChunkRafId = 0;
    if (activeView !== 'preview' || nextIdx >= maxSheets) return;
    const frag = document.createDocumentFragment();
    const chunkEnd = Math.min(maxSheets, nextIdx + 3);
    for (; nextIdx < chunkEnd; nextIdx++) {
      frag.appendChild(buildSheetElement(rows[nextIdx], nextIdx));
    }
    strip.appendChild(frag);
    if (nextIdx < maxSheets) {
      previewChunkRafId = requestAnimationFrame(pumpChunk);
    }
  };
  if (nextIdx < maxSheets) {
    previewChunkRafId = requestAnimationFrame(pumpChunk);
  }
}

// 記錄列印歷史與回寫進貨單列印狀態 (F8-02)
async function recordPrintJob(channel, packInfo) {
  if (!currentUser || !packInfo.totalStickers) return;
  const now = new Date().toISOString();
  const opName = currentUserProfile?.displayName || currentUser.displayName || currentUser.email?.split('@')[0] || '系統人員';
  const lang = ['TSPL', 'ZPL', 'ESCPOS', 'DRIVER'].includes(template.printerLang) ? template.printerLang : DEFAULT_PRINTER_LANG;
  try {
    await addDoc(collection(db, 'label_print_jobs'), {
      ...(template.id && cloudTemplates.some(t => t.id === template.id) ? { templateId: template.id } : {}),
      templateName: (template.name || '未命名範本').slice(0, 150),
      printerName: (template.printerName || DEFAULT_PRINTER_NAME).slice(0, 120),
      printerLang: lang,
      channel,
      totalLabels: packInfo.totalStickers,
      totalRows: packInfo.rows.length,
      startCell,
      ...(activeHandoffReceiptNo ? { batchReceiptNo: activeHandoffReceiptNo.slice(0, 60) } : {}),
      records: packInfo.jobSummaryRecords.slice(0, 500),
      operatorName: opName,
      terminalId: localStorage.getItem('fycd_active_terminal') || 'POS-1',
      createdAt: serverTimestamp(),
      createdBy: currentUser.uid
    });

    // 若本次是由進貨單拋轉而來，自動回寫列印狀態至 batches
    if (activeHandoffBatchIds.length) {
      const shortTime = fmtTime(now).slice(5);
      const statusText = `${shortTime} 已印 ${packInfo.totalStickers} 張`;
      await Promise.all(activeHandoffBatchIds.map(bid =>
        updateDoc(doc(db, 'batches', bid), {
          printStatus: statusText,
          printedAt: serverTimestamp(),
          printedCount: increment(packInfo.totalStickers),
          printedBy: currentUser.uid
        }).catch(() => {})
      ));
    }
  } catch (err) {
    console.warn('Record print job warning:', err);
  }
}

function buildCssPageSizeRule(pageW, pageH) {
  const near = (a, b) => Math.abs(a - b) <= 1.2;
  if (near(pageW, 210) && near(pageH, 297)) return 'A4 portrait';
  if (near(pageW, 297) && near(pageH, 210)) return 'A4 landscape';
  if (near(pageW, 148) && near(pageH, 210)) return 'A5 portrait';
  if (near(pageW, 210) && near(pageH, 148)) return 'A5 landscape';
  if (near(pageW, 176) && near(pageH, 250)) return 'B5 portrait';
  if (near(pageW, 250) && near(pageH, 176)) return 'B5 landscape';
  return `${pageW}mm ${pageH}mm`;
}

// 通道 1：精確毫米 CSS @page 瀏覽器標準列印（支援熱感貼紙、A4/A5/B5 直印／橫印與 PDF 匯出）
async function executeBrowserPrint() {
  const pack = buildPhysicalRows();
  if (!pack.totalStickers) return toast('err', '目前沒有列印張數 > 0 的選取商品');

  const p = template.page;
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const cols = pack.cols;
  const pageRows = pack.pageRows;
  const labelW = Number(p.labelWidth) || (pageW / cols);
  const labelH = Number(p.labelHeight) || (pageRows > 1 ? (pageH / pageRows) : pageH);
  const gapH = Number(p.gapHorz) || 0;
  const gapV = pageRows > 1 ? (Number(p.gapVert) || 0) : 0;
  const marginL = Number(p.marginLeft) || 0;
  const marginT = Number(p.marginTop) || 0;
  const offX = Number(p.offsetX) || 0;
  const offY = Number(p.offsetY) || 0;
  const alignCenter = $('pr-align-center') ? $('pr-align-center').checked : Boolean(p.alignSheetCenter);
  const cutLineStyle = $('pr-cut-line')?.value || p.cutLineStyle || 'none';
  const { effML: effectiveMarginL, effMT: effectiveMarginT } = computeSheetMargins(
    p, cols, pageRows, labelW, labelH, gapH, gapV, alignCenter
  );
  // 大紙張（A4/A5/B5）內縮 0.6mm 防止瀏覽器 mm→px 小數進位導致單頁內容被擠出空白第二頁
  const isLargeSheet = pageW >= 130 || pageH >= 130;
  const safePageW = isLargeSheet ? Math.max(10, pageW - 0.6) : pageW;
  const safePageH = isLargeSheet ? Math.max(10, pageH - 0.6) : pageH;

  $('bt-dynamic-page-style').textContent = `@page { size: ${buildCssPageSizeRule(pageW, pageH)}; margin: 0; }
@media print { html, body, #bt-print-mount { width: ${safePageW.toFixed(2)}mm !important; margin: 0 !important; padding: 0 !important; } }`;

  const mount = $('bt-print-mount');
  mount.innerHTML = '';
  const ptToMm = 25.4 / 72;

  pack.rows.forEach(sheetCells => {
    const rowDiv = document.createElement('div');
    rowDiv.className = 'bt-print-page-row';
    rowDiv.style.width = `${safePageW.toFixed(2)}mm`;
    rowDiv.style.height = `${safePageH.toFixed(2)}mm`;
    rowDiv.style.maxWidth = `${safePageW.toFixed(2)}mm`;
    rowDiv.style.maxHeight = `${safePageH.toFixed(2)}mm`;

    sheetCells.forEach((cell, slotIdx) => {
      if (!cell) return;
      const rIdx = Math.floor(slotIdx / cols);
      const cIdx = slotIdx % cols;
      const baseLeftMm = effectiveMarginL + cIdx * (labelW + gapH) + offX;
      const baseTopMm = effectiveMarginT + rIdx * (labelH + gapV) + offY;

      if (cutLineStyle === 'dashed' || cutLineStyle === 'solid') {
        const cutBox = document.createElement('div');
        cutBox.style.position = 'absolute';
        cutBox.style.left = `${baseLeftMm.toFixed(3)}mm`;
        cutBox.style.top = `${baseTopMm.toFixed(3)}mm`;
        cutBox.style.width = `${labelW.toFixed(3)}mm`;
        cutBox.style.height = `${labelH.toFixed(3)}mm`;
        cutBox.style.boxSizing = 'border-box';
        cutBox.style.pointerEvents = 'none';
        cutBox.style.border = cutLineStyle === 'dashed'
          ? '0.2mm dashed #94a3b8'
          : '0.25mm solid #64748b';
        rowDiv.appendChild(cutBox);
      }

      // 若為跨分類混批且同紙張規格，依商品分類動態切換雲端對應子範本
      const recCat = String(cell.record?.category || '').trim();
      const matchedCatTpl = (recCat && cloudTemplates.length)
        ? cloudTemplates.find(t => inventoryLabelKind !== 'shelf' && t.categoryMap === recCat
            && (inventoryLabelKind !== 'barcode' || isBarcodeLayout(t))
            && Math.abs((Number(t.page?.pageWidth) || 0) - pageW) < 1.5
            && Math.abs((Number(t.page?.pageHeight) || 0) - pageH) < 1.5)
        : null;
      const slotTpl = matchedCatTpl || template;

      for (const obj of (slotTpl.objects || [])) {
        if (obj.doNotPrint) continue;
        const val = resolveObjectValue(obj, cell.record, cell.serialIndex);
        const wrap = document.createElement('div');
        wrap.style.position = 'absolute';
        wrap.style.left = `${(baseLeftMm + (Number(obj.x) || 0)).toFixed(3)}mm`;
        wrap.style.top = `${(baseTopMm + (Number(obj.y) || 0)).toFixed(3)}mm`;
        wrap.style.width = `${(Number(obj.w) || 10).toFixed(3)}mm`;
        wrap.style.height = `${(Number(obj.h) || 4).toFixed(3)}mm`;
        if (obj.rotation) wrap.style.transform = `rotate(${Number(obj.rotation)}deg)`;

        if (obj.type === 'barcode') {
          const res = renderBarcodeSVG({
            value: val || '0000',
            symbology: obj.symbology || 'Code 128',
            subset: obj.subset || 'Auto',
            xDots: obj.xDots || 2,
            dpi: template.dpi || 300,
            barHeightMm: obj.barHeightMm || 6,
            humanPos: obj.humanPos || 'below',
            humanAlign: obj.humanAlign || 'center',
            humanFont: obj.humanFont || 'Microsoft JhengHei',
            humanPt: obj.humanPt || 5,
            humanBold: Boolean(obj.humanBold)
          });
          wrap.style.width = `${res.widthMm.toFixed(3)}mm`;
          wrap.style.height = `${res.heightMm.toFixed(3)}mm`;
          wrap.innerHTML = res.svg;
        } else if (obj.type === 'rect') {
          wrap.style.boxSizing = 'border-box';
          wrap.style.border = 'none';
          wrap.style.borderTop = formatRectSideCss(getRectSideSpec(obj, 't'), true, 0);
          wrap.style.borderRight = formatRectSideCss(getRectSideSpec(obj, 'r'), true, 0);
          wrap.style.borderBottom = formatRectSideCss(getRectSideSpec(obj, 'b'), true, 0);
          wrap.style.borderLeft = formatRectSideCss(getRectSideSpec(obj, 'l'), true, 0);
          wrap.style.borderRadius = `${(Number(obj.radiusMm) || 0).toFixed(3)}mm`;
          if (obj.filled) wrap.style.background = obj.fillColor || '#000000';
        } else if (obj.type === 'line') {
          const strokeMm = isNoStroke(obj, 0.25) ? 0 : getStrokeMm(obj, 0.25);
          const strokeStyle = obj.strokeStyle || 'solid';
          const strokeColor = obj.strokeColor || '#000000';
          const isVert = obj.orientation === 'v' || (obj.orientation !== 'h' && (Number(obj.h) || 0) > (Number(obj.w) || 0) * 1.5);
          wrap.style.background = 'transparent';
          if (isVert) {
            wrap.style.width = `${strokeMm.toFixed(3)}mm`;
            wrap.style.borderLeft = `${strokeMm.toFixed(3)}mm ${strokeStyle === 'double' ? 'solid' : strokeStyle} ${strokeColor}`;
          } else {
            wrap.style.height = `${strokeMm.toFixed(3)}mm`;
            wrap.style.borderTop = `${strokeMm.toFixed(3)}mm ${strokeStyle === 'double' ? 'solid' : strokeStyle} ${strokeColor}`;
          }
        } else if (obj.type === 'table') {
          wrap.style.boxSizing = 'border-box';
          wrap.style.overflow = 'hidden';
          wrap.innerHTML = buildTableHtml(obj, cell.record, true, 1);
        } else if (obj.type === 'image' && isSafeDataImageUrl(obj.dataUrl)) {
          const imgEl = document.createElement('img');
          imgEl.src = obj.dataUrl;
          imgEl.style.cssText = 'width:100%;height:100%;object-fit:contain;';
          wrap.appendChild(imgEl);
        } else {
          const scaleX = Math.max(0.1, Math.min(2.0, (Number(obj.widthScale) || 100) / 100));
          let fontMm = (Number(obj.fontPt) || 8) * ptToMm;
          if (obj.autoFit && val) {
            const longest = Math.max(...String(val).split(/\r?\n/).map(l => l.length));
            const estMm = longest * fontMm * 0.88 * scaleX;
            if (estMm > obj.w) fontMm = Math.max(1.2, fontMm * (obj.w / estMm));
          }
          const inner = document.createElement('div');
          inner.style.fontFamily = `"${obj.fontFamily || 'Microsoft JhengHei'}", sans-serif`;
          inner.style.fontSize = `${fontMm.toFixed(3)}mm`;
          inner.style.fontWeight = obj.bold ? '700' : '400';
          inner.style.fontStyle = obj.italic ? 'italic' : 'normal';
          inner.style.textDecoration = obj.underline ? 'underline' : 'none';
          inner.style.textAlign = obj.align || 'left';
          inner.style.lineHeight = '1.15';
          inner.style.whiteSpace = 'pre-line';
          inner.style.width = `${100 / scaleX}%`;
          inner.style.transformOrigin = 'left top';
          inner.style.transform = `scaleX(${scaleX})`;
          wrap.style.boxSizing = 'border-box';
          if (Number(obj.borderMm) > 0) {
            wrap.style.border = `${Number(obj.borderMm).toFixed(3)}mm solid ${obj.borderColor || '#000000'}`;
          }
          if (obj.inverse) {
            wrap.style.background = '#000';
            inner.style.color = '#fff';
          } else {
            if (obj.bgColor) wrap.style.background = obj.bgColor;
            inner.style.color = obj.textColor || '#000';
          }
          inner.textContent = val;
          wrap.appendChild(inner);
        }
        rowDiv.appendChild(wrap);
      }
    });
    mount.appendChild(rowDiv);
  });

  syncPrintModalSettingsToTemplate();
  saveLocalDraft();
  $('modal-print').classList.add('hidden');
  await recordPrintJob('css', pack);
  if (document.fonts?.ready) {
    await Promise.race([document.fonts.ready, new Promise(res => setTimeout(res, 250))]);
  }
  setTimeout(() => window.print(), 60);
}

// 通道 2：Chrome/Edge/Android OTG WebUSB 多廠牌免彈窗直印（預設 TSC TTP-345 TSPL2，亦支援 Zebra/Godex/Argox ZPL II 與 ESC/POS）
async function executeWebUSBPrint() {
  const pack = buildPhysicalRows();
  if (!pack.totalStickers) return toast('err', '目前沒有列印張數 > 0 的選取商品');

  syncPrintModalSettingsToTemplate();
  saveLocalDraft();
  const activeLang = template.printerLang === 'DRIVER'
    ? (getConnectedUSBVendorLangHint() || DEFAULT_PRINTER_LANG)
    : (template.printerLang || DEFAULT_PRINTER_LANG);
  try {
    await preloadTemplateImages(template);
    for (const rowCells of pack.rows) {
      const payload = buildPrinterRowPayload(template, rowCells, resolveObjectValue, activeLang);
      await sendRawBytesToUSB(payload);
    }
    const name = getConnectedUSBPrinterName();
    if (name) {
      $('bt-usb-badge').textContent = `USB: ${name}`;
      $('bt-usb-badge').classList.remove('hidden');
    }
    $('modal-print').classList.add('hidden');
    await recordPrintJob('webusb', pack);
    toast('ok', `已透過 WebUSB (${activeLang}) 直傳 ${pack.totalStickers} 張標籤（${pack.rows.length} 排）至 ${name || template.printerName}！`);
  } catch (err) {
    toast('err', 'WebUSB 直印失敗：' + (err?.message || err));
  }
}

// 通道 3：區網 Wi-Fi 印表機 HTTP 直傳（如 Zebra Wi-Fi http://<IP>/pstprnt 或本機橋接器）
async function executeWifiHttpPrint() {
  const pack = buildPhysicalRows();
  if (!pack.totalStickers) return toast('err', '目前沒有列印張數 > 0 的選取商品');

  syncPrintModalSettingsToTemplate();
  saveLocalDraft();
  const url = (template.wifiEndpoint || '').trim();
  if (!url) return toast('err', '請先於「Wi-Fi IP 網址」填入印表機接收網址');
  const activeLang = template.printerLang === 'DRIVER' ? DEFAULT_PRINTER_LANG : (template.printerLang || DEFAULT_PRINTER_LANG);
  try {
    await preloadTemplateImages(template);
    for (const rowCells of pack.rows) {
      const payload = buildPrinterRowPayload(template, rowCells, resolveObjectValue, activeLang);
      await sendRawBytesToWifiHttp(url, payload);
    }
    $('modal-print').classList.add('hidden');
    await recordPrintJob('wifi_http', pack);
    toast('ok', `已透過 Wi-Fi (${activeLang}) 傳送 ${pack.totalStickers} 張標籤至 ${url}！`);
  } catch (err) {
    toast('err', 'Wi-Fi IP 直傳失敗：' + (err?.message || err));
  }
}

// 通道 4：📡 店內雲端／Wi-Fi 列印主機無線轉發（手機／平板／其他 POS 免接線一鍵秒印至櫃台標籤機）
let relayHostActive = false;
let unsubRelayQueue = null;
const processedRelayJobIds = new Set();

async function executeRelayQueuePrint() {
  if (!currentUser) return toast('err', '請先登入系統後再使用店內列印主機轉發');
  const pack = buildPhysicalRows();
  if (!pack.totalStickers) return toast('err', '目前沒有列印張數 > 0 的選取商品');
  if (pack.rows.length > 300) return toast('err', '單次無線轉發上限為 300 排底紙，請分批傳送');

  syncPrintModalSettingsToTemplate();
  saveLocalDraft();
  const activeLang = ['TSPL', 'ZPL', 'ESCPOS'].includes(template.printerLang) ? template.printerLang : DEFAULT_PRINTER_LANG;
  const dpi = Number(template.dpi) || DEFAULT_PRINTER_DPI;
  const now = new Date().toISOString();
  const opName = currentUserProfile?.displayName || currentUser.displayName || currentUser.email?.split('@')[0] || '系統人員';

  const templateSnapshot = {
    name: (template.name || '未命名範本').slice(0, 150),
    printerName: (template.printerName || DEFAULT_PRINTER_NAME).slice(0, 120),
    printerLang: activeLang,
    dpi,
    page: template.page,
    objects: (template.objects || []).filter(o => !o.doNotPrint)
  };
  const rowsData = pack.rows.map(cells => ({
    cells: cells.map(c => (c ? { record: c.record, serialIndex: c.serialIndex || 0 } : null))
  }));

  try {
    const qRef = await addDoc(collection(db, 'label_print_queue'), {
      templateName: templateSnapshot.name,
      printerName: templateSnapshot.printerName,
      printerLang: activeLang,
      dpi,
      totalLabels: pack.totalStickers,
      totalRows: pack.rows.length,
      startCell,
      ...(activeHandoffReceiptNo ? { batchReceiptNo: activeHandoffReceiptNo.slice(0, 60) } : {}),
      templateSnapshot,
      rowsData,
      status: 'queued',
      operatorName: opName.slice(0, 100),
      terminalId: (localStorage.getItem('fycd_active_terminal') || 'POS-1').slice(0, 50),
      createdAt: serverTimestamp(),
      createdBy: currentUser.uid
    });
    $('modal-print').classList.add('hidden');
    await recordPrintJob('relay', pack);
    toast('ok', `📡 已傳送 ${pack.totalStickers} 張標籤至店內列印佇列，等待列印主機接單出紙…`);

    // 監聽主機接單與出紙回報（12 秒內自動回報結果並清理佇列）
    let resolved = false;
    const stopWatch = onSnapshot(qRef, snap => {
      if (!snap.exists() || resolved) return;
      const d = snap.data();
      if (d.status === 'printed') {
        resolved = true;
        stopWatch();
        toast('ok', `✅ 店內列印主機（${d.hostName || '櫃台標籤機'}）已完成出紙 ${pack.totalStickers} 張！`);
        setTimeout(() => deleteDoc(qRef).catch(() => {}), 3000);
      } else if (d.status === 'failed') {
        resolved = true;
        stopWatch();
        toast('err', `列印主機出紙失敗：${d.errorMsg || '請檢查標籤機連線'}`);
      }
    }, () => {});
    setTimeout(() => {
      if (!resolved) {
        stopWatch();
        toast('err', '尚未偵測到列印主機接單 — 請確認接有標籤機的櫃台電腦已點選上方選單開啟「📡 店內列印主機」');
      }
    }, 10000);
  } catch (err) {
    toast('err', '傳送列印主機失敗：' + (err?.message || err));
  }
}

async function toggleRelayHostMode() {
  if (!currentUser) return toast('err', '請先登入系統後再開啟店內列印主機模式');
  const relayAcc = computeEffectiveAccess(currentUserProfile);
  if (!relayAcc.isAdmin && !relayAcc.canDesignLabels && !relayAcc.roles.includes('pos')) {
    return toast('err', '僅管理員、倉管或櫃台收銀帳號可開啟店內列印主機模式');
  }
  if (relayHostActive) {
    relayHostActive = false;
    if (unsubRelayQueue) { try { unsubRelayQueue(); } catch {} unsubRelayQueue = null; }
    $('bt-relay-host-badge')?.classList.add('hidden');
    if ($('menu-toggle-relay-host')) $('menu-toggle-relay-host').textContent = '📡 店內列印主機：關';
    toast('ok', '已關閉店內列印主機模式');
    return;
  }

  let savedWifi = '';
  try {
    const localWifi = (localStorage.getItem(WIFI_URL_CACHE_KEY) || '').trim();
    if (localWifi && isSafeLanPrinterUrl(localWifi)) savedWifi = localWifi;
  } catch {}
  if (!isUSBPrinterConnected() && !savedWifi) {
    try {
      const usbName = await connectWebUSBPrinter();
      $('bt-usb-badge').textContent = `USB: ${usbName}`;
      $('bt-usb-badge').classList.remove('hidden');
    } catch (err) {
      return toast('err', '開啟列印主機需先連線 USB 標籤機（或於列印設定填入 Wi-Fi IP 網址）：' + (err?.message || err));
    }
  }

  relayHostActive = true;
  const hostStartMs = Date.now() - 60 * 1000; // 接聽最近 1 分鐘內與之後的新列印任務
  const hostLabel = getConnectedUSBPrinterName() || template.printerName || DEFAULT_PRINTER_NAME;
  $('bt-relay-host-badge')?.classList.remove('hidden');
  if ($('menu-toggle-relay-host')) $('menu-toggle-relay-host').textContent = `📡 店內列印主機：開 (${hostLabel})`;
  toast('ok', `📡 已啟動店內列印主機（${hostLabel}）！全店手機／平板點「📡 傳送列印主機」即可自動從本機出紙`);

  unsubRelayQueue = onSnapshot(query(collection(db, 'label_print_queue'), orderBy('createdAt', 'asc')), async snap => {
    if (!relayHostActive) return;
    for (const dSnap of snap.docs) {
      if (processedRelayJobIds.has(dSnap.id)) continue;
      const job = dSnap.data({ serverTimestamps: 'estimate' });
      if (job.status !== 'queued') continue;
      const createdMs = typeof job.createdAt?.toMillis === 'function' ? job.createdAt.toMillis() : (Date.parse(job.createdAt || '') || 0);
      if (createdMs && createdMs < hostStartMs) continue;

      processedRelayJobIds.add(dSnap.id);
      const curHostName = (getConnectedUSBPrinterName() || template.printerName || DEFAULT_PRINTER_NAME).slice(0, 100);
      try {
        await updateDoc(doc(db, 'label_print_queue', dSnap.id), {
          status: 'printing',
          hostName: curHostName,
          hostUid: currentUser.uid,
          updatedAt: serverTimestamp()
        });
        const snapTpl = job.templateSnapshot || template;
        await preloadTemplateImages(snapTpl);
        const outLang = getConnectedUSBVendorLangHint()
          || (['TSPL', 'ZPL', 'ESCPOS'].includes(template.printerLang) ? template.printerLang : '')
          || job.printerLang
          || DEFAULT_PRINTER_LANG;
        const rows = (job.rowsData || []).map(r => r.cells || []);
        for (const rowCells of rows) {
          const bytes = buildPrinterRowPayload({ ...snapTpl, printerLang: outLang }, rowCells, resolveObjectValue, outLang);
          if (isUSBPrinterConnected()) {
            await sendRawBytesToUSB(bytes);
          } else if (savedWifi) {
            await sendRawBytesToWifiHttp(savedWifi, bytes);
          } else {
            await sendRawBytesToUSB(bytes);
          }
        }
        await updateDoc(doc(db, 'label_print_queue', dSnap.id), {
          status: 'printed',
          hostName: curHostName,
          hostUid: currentUser.uid,
          updatedAt: serverTimestamp()
        });
        toast('ok', `📡 已為「${job.operatorName}」自動印出 ${job.totalLabels} 張標籤！`);
      } catch (err) {
        await updateDoc(doc(db, 'label_print_queue', dSnap.id), {
          status: 'failed',
          hostName: curHostName,
          hostUid: currentUser.uid,
          errorMsg: String(err?.message || err).slice(0, 280),
          updatedAt: serverTimestamp()
        }).catch(() => {});
        toast('err', `遠端列印任務出紙失敗：${err?.message || err}`);
      }
    }
  }, err => {
    console.warn('Relay host listener warning:', err);
  });
}

// ---------------- 雲端範本儲存與載入 (F1-03) ----------------
function stripUndefinedDeep(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(v => stripUndefinedDeep(v));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = stripUndefinedDeep(v);
  }
  return out;
}

function serializeObjectsForFirestore(objects) {
  return (objects || []).map(obj => {
    const copy = stripUndefinedDeep(obj);
    if (copy && Array.isArray(copy.cells)) {
      copy.cellsJson = JSON.stringify(copy.cells);
      delete copy.cells;
    }
    return copy;
  });
}

function hydrateTemplateFromCloud(tpl) {
  if (!tpl || typeof tpl !== 'object') return tpl;
  if (Array.isArray(tpl.objects)) {
    tpl.objects = tpl.objects.map(obj => {
      if (obj && typeof obj.cellsJson === 'string' && !Array.isArray(obj.cells)) {
        try {
          obj.cells = JSON.parse(obj.cellsJson);
        } catch {}
      }
      return obj;
    });
  }
  return tpl;
}

async function saveTemplateToCloud() {
  if (!currentUser) return toast('err', '請先於主系統完成 Google 登入');
  if (!computeEffectiveAccess(currentUserProfile).canDesignLabels) {
    return toast('err', '目前帳號僅開放載入範本與套印標籤（需倉管／管理者或授權方可儲存雲端範本）');
  }
  template.name = ($('prop-tpl-name').value || template.name || '未命名範本').trim();
  template.categoryMap = $('prop-tpl-cat').value || '';
  const now = new Date().toISOString();
  const lang = ['TSPL', 'ZPL', 'ESCPOS', 'DRIVER'].includes(template.printerLang) ? template.printerLang : DEFAULT_PRINTER_LANG;
  const isAdm = computeEffectiveAccess(currentUserProfile).isAdmin;
  const existingCloudTpl = template.id ? cloudTemplates.find(t => t.id === template.id) : null;
  const rawWifi = String(template.wifiEndpoint || '').trim();
  const safeCloudWifi = isAdm
    ? (rawWifi && isSafeLanPrinterUrl(rawWifi) ? rawWifi.slice(0, 250) : '')
    : String(existingCloudTpl?.wifiEndpoint || '');
  const safeRefPreview = isSafeDataImageUrl(template.referencePreview)
    ? template.referencePreview.slice(0, 340000)
    : '';
  const payload = stripUndefinedDeep({
    name: template.name.slice(0, 150),
    categoryMap: (template.categoryMap || '').slice(0, 100),
    sourceFileName: (template.sourceFileName || '').slice(0, 200),
    printerName: (template.printerName || DEFAULT_PRINTER_NAME).slice(0, 120),
    printerLang: lang,
    wifiEndpoint: safeCloudWifi,
    dpi: Number(template.dpi) || DEFAULT_PRINTER_DPI,
    page: template.page || { labelWidth: 99, labelHeight: 15, cols: 1, rows: 3 },
    objects: serializeObjectsForFirestore(template.objects || []),
    namedSources: template.namedSources || [],
    formFields: template.formFields || [],
    dbConfig: template.dbConfig || {},
    referencePreview: safeRefPreview,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.uid
  });
  try {
    if (template.id) {
      try {
        await updateDoc(doc(db, 'label_templates', template.id), payload);
      } catch (upErr) {
        if (upErr?.code === 'not-found' || /No document to update/i.test(upErr?.message || '')) {
          const ref = await addDoc(collection(db, 'label_templates'), {
            ...payload,
            createdAt: serverTimestamp(),
            createdBy: currentUser.uid
          });
          template.id = ref.id;
        } else {
          throw upErr;
        }
      }
    } else {
      const ref = await addDoc(collection(db, 'label_templates'), {
        ...payload,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      template.id = ref.id;
    }
    saveLocalDraft();
    renderCanvas();
    toast('ok', `已儲存雲端範本「${template.name}」！`);
  } catch (err) {
    toast('err', '儲存雲端範本失敗：' + (err?.message || err));
  }
}

function renderCloudLibraryModal() {
  const tb = $('cloud-lib-tbody');
  if (!tb) return;
  if (!cloudTemplates.length) {
    tb.innerHTML = `<tr><td colspan="6" class="text-center" style="padding:22px;color:#64748b;">尚無已儲存的雲端範本 — 請先匯入 .btw 或調整畫布後點擊「儲存雲端範本 (Ctrl+S)」慢慢累積紀錄！</td></tr>`;
    return;
  }
  const canDel = computeEffectiveAccess(currentUserProfile).isAdmin;
  tb.innerHTML = cloudTemplates.map(t => `
    <tr>
      <td><strong>${escHtml(t.name)}</strong></td>
      <td style="color:#64748b;">${escHtml(t.sourceFileName || '網頁新建')}</td>
      <td>${escHtml(t.page?.pageWidth)}×${escHtml(t.page?.pageHeight)} (${escHtml(t.page?.rows || 1)}×${escHtml(t.page?.cols || 1)})</td>
      <td>${t.categoryMap ? `<span style="background:#e0f2fe;color:#0369a1;padding:2px 6px;border-radius:99px;">${escHtml(t.categoryMap)}</span>` : '—'}</td>
      <td style="color:#64748b;">${fmtTime(t.updatedAt || t.createdAt)}</td>
      <td style="white-space:nowrap;">
        <button type="button" class="bt-btn bt-btn-primary" style="height:22px;font-size:11px;" data-load-tpl="${t.id}">載入</button>
        ${canDel ? `<button type="button" class="bt-btn" style="height:22px;font-size:11px;color:#dc2626;" data-del-tpl="${t.id}">刪</button>` : ''}
      </td>
    </tr>`).join('');

  tb.querySelectorAll('[data-load-tpl]').forEach(b => b.onclick = () => {
    const found = cloudTemplates.find(x => x.id === b.dataset.loadTpl);
    if (!found) return;
    pushUndo();
    template = hydrateTemplateFromCloud(clone(found));
    clearAllSelection();
    $('modal-cloud-lib').classList.add('hidden');
    renderCanvas();
    toast('ok', `已載入雲端範本「${template.name}」`);
  });
  tb.querySelectorAll('[data-del-tpl]').forEach(b => b.onclick = async () => {
    if (!await uiConfirm('確定要刪除此雲端範本？', { danger: true, okText: '刪除' })) return;
    await deleteDoc(doc(db, 'label_templates', b.dataset.delTpl));
    toast('ok', '已刪除範本');
  });
}

// ---------------- 重印主控台 (Reprint Console, F8-02) ----------------
function renderReprintModal() {
  const tb = $('reprint-tbody');
  if (!tb) return;
  if (!printJobs.length) {
    tb.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:22px;color:#64748b;">尚無歷史列印紀錄</td></tr>`;
    return;
  }
  const channelLabel = ch => {
    if (ch === 'webusb') return '⚡ WebUSB';
    if (ch === 'relay') return '📡 列印主機';
    if (ch === 'wifi_http') return '🌐 Wi-Fi 直傳';
    return '🖨 驅動/Wi-Fi';
  };
  tb.innerHTML = printJobs.map(j => `
    <tr>
      <td>${escHtml(fmtTime(j.createdAt))}</td>
      <td>${escHtml(j.operatorName || '—')}</td>
      <td><strong>${escHtml(j.templateName)}</strong></td>
      <td>${channelLabel(j.channel)} · ${escHtml(j.printerName || DEFAULT_PRINTER_NAME)}${j.printerLang ? ` (${escHtml(j.printerLang)})` : ''}</td>
      <td><strong>${escHtml(j.totalLabels)} 張</strong> (${escHtml(j.totalRows || 1)} 排)</td>
      <td>${escHtml(j.batchReceiptNo || '—')}</td>
      <td><button type="button" class="bt-btn bt-btn-outline" style="height:22px;font-size:11px;" data-reprint-job="${j.id}">原樣重印</button></td>
    </tr>`).join('');

  tb.querySelectorAll('[data-reprint-job]').forEach(b => b.onclick = () => {
    const job = printJobs.find(x => x.id === b.dataset.reprintJob);
    if (!job) return;
    if (job.templateId) {
      const tpl = cloudTemplates.find(t => t.id === job.templateId);
      if (tpl) template = clone(tpl);
    }
    const rows = (job.records || []).map(r => ({
      porduct_name: r.name,
      barcode: r.barcode,
      price: r.price,
      valid_date: r.valid_date,
      print: r.copies
    }));
    setActiveRecords(`重印批次 (${fmtTime(job.createdAt)})`, rows);
    $('modal-reprint').classList.add('hidden');
    openPrintDialog();
  });
}

// ---------------- F6: 資料輸入表 (Data Entry Form，依範本欄位動態生成) ----------------
function renderDataEntryForm() {
  const wrap = $('bt-prompt-fields');
  if (!wrap) return;
  const cur = dbRecords[curRecIdx] || {};
  const fieldLabels = {
    company: '公司 / 供應商',
    porduct_name: '商品名稱 (支援多行)',
    product_name: '商品名稱 (支援多行)',
    barcode: '商品條碼 (Code 128 / EAN)',
    price: '售價 / 訂價 (NT$)',
    valid_date: '有效日期 (如 20261231)',
    weight: '重量 / 規格',
    spec: '規格備註',
    unit: '單位 (包/瓶/盒)',
    veget: '素別標示',
    category: '商品分類',
    supplier: '供應商',
    print: '列印張數'
  };
  const tokenAlias = {
    '公司': 'company', '品名': 'porduct_name', '商品名稱': 'porduct_name',
    '重量': 'weight', '規格': 'spec', '單位': 'unit', '素食': 'veget',
    '素別': 'veget', '訂價': 'price', '售價': 'price', '條碼': 'barcode',
    'product_name': 'porduct_name'
  };

  const foundKeys = new Set();
  for (const obj of (template.objects || [])) {
    if (Array.isArray(obj.subStrings)) {
      for (const ss of obj.subStrings) {
        if (ss.type === 'db_field' && ss.field) foundKeys.add(tokenAlias[ss.field] || ss.field);
        if (ss.type === 'named' && ss.name) foundKeys.add(tokenAlias[ss.name] || ss.name);
      }
    }
    if (obj.type === 'table' && Array.isArray(obj.cells)) {
      for (const row of obj.cells) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          const texts = (cell && typeof cell === 'object' && Array.isArray(cell.runs))
            ? cell.runs.map(rn => rn.text || '')
            : [typeof cell === 'string' ? cell : (cell?.text || '')];
          for (const t of texts) {
            for (const m of String(t).matchAll(/\{\{\s*([^}]+?)\s*\}\}|«\s*([^»]+?)\s*»/g)) {
              const rawK = (m[1] || m[2] || '').trim();
              if (rawK) foundKeys.add(tokenAlias[rawK] || rawK);
            }
          }
        }
      }
    }
  }
  if (!foundKeys.size) {
    ['porduct_name', 'barcode', 'price', 'valid_date', 'veget'].forEach(k => foundKeys.add(k));
  }
  foundKeys.add('print');

  const fields = [...foundKeys].map(key => ({
    key,
    label: fieldLabels[key] || key,
    value: key === 'print' ? (lookupRecordField(cur, 'print') || 3) : (lookupRecordField(cur, key) || '')
  }));

  wrap.innerHTML = fields.map(f => `
    <div style="margin-bottom:10px;">
      <label style="display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:4px;">${f.label}</label>
      <input type="text" data-prompt-key="${f.key}" value="${String(f.value).replace(/"/g, '&quot;')}" class="bt-input-sm" style="width:100%;height:32px;font-size:13px;" />
    </div>`).join('');
  const firstInp = wrap.querySelector('input');
  if (firstInp) setTimeout(() => firstInp.focus(), 50);
}

$('bt-prompt-form').onsubmit = e => {
  e.preventDefault();
  const rec = {};
  document.querySelectorAll('[data-prompt-key]').forEach(inp => {
    rec[inp.dataset.promptKey] = inp.value.trim();
  });
  rec.print = Math.max(1, Number(rec.print) || 1);
  setActiveRecords('現場資料輸入表 (1 筆)', [rec]);
  openPrintDialog();
};

// ---------------- F1-01: 匯入 .btw / .docx / JSON 處理流程 ----------------
async function handleBtwFileImport(file) {
  if (!file) return;
  try {
    if (file.name.toLowerCase().endsWith('.docx')) {
      const { template: imported, report } = await parseDocxFile(file);
      pushUndo();
      template = imported;
      clearAllSelection();
      zoomMode = 'fit';
      renderCanvas();
      toast('ok', `已匯入 Word 貨架價卡「${report.fileName}」（${report.rows}×${report.cols} 表格，單卡 ${report.labelWidth}×${report.labelHeight} mm${report.isTwoUpFourCol ? '，自動開啟雙卡同品' : ''}）`);
      return;
    }
    const { template: imported, report } = await parseBtwFile(file);
    const spec = inferPrinterSpecFromName(imported.printerName || DEFAULT_PRINTER_NAME, imported.dpi || DEFAULT_PRINTER_DPI, imported.printerLang || '');
    imported.printerName = imported.printerName || DEFAULT_PRINTER_NAME;
    imported.printerLang = imported.printerLang || spec.lang;
    imported.dpi = Number(imported.dpi) || spec.dpi;
    pushUndo();
    template = imported;
    clearAllSelection();
    if (imported.dbConfig?.detectedFields?.length) {
      dbColumns = dedupeCanonicalColumns([...dbColumns, ...imported.dbConfig.detectedFields]);
    }
    renderCanvas();
    const geoLabel = report.geometrySource === 'binary' ? '二進位座標還原' : '啟發式推斷';
    const detail = report.type === 'btw'
      ? `已解包 ${report.fileName}（${geoLabel}，印表機：${report.detectedPrinter} [${template.printerLang}]、內嵌預覽：${report.previewPixelSize}、擷取欄位：${report.detectedFields.join(', ') || '自動對應'}）。按 Ctrl+S 儲存至雲端範本庫！`
      : `已載入 JSON 範本「${template.name}」`;
    toast('ok', detail);
  } catch (err) {
    toast('err', '解析檔案失敗：' + (err?.message || err));
  }
}

// ---------------- F8-01: 接收來自進銷存「商品總表 / 進貨入庫單 / 試算表」之一鍵拋轉套印 ----------------
const INVENTORY_BARCODE_DRAFT = 'fycd_inventory_barcode_draft';
let inventoryLabelKind = '';
function isBarcodeLayout(layout) {
  return layout?.objects?.some(obj => obj.type === 'barcode' && !obj.doNotPrint) && !/^貨架[大小]卡/.test(layout.name);
}

function consumeInboundHandoffIfPresent() {
  try {
    const raw = localStorage.getItem(HANDOFF_KEY);
    if (!raw) return;
    localStorage.removeItem(HANDOFF_KEY);
    const payload = JSON.parse(raw);
    if (!payload || !Array.isArray(payload.items) || !payload.items.length) return;

    inventoryLabelKind = payload.labelKind || '';
    if (inventoryLabelKind === 'shelf' && isBarcodeLayout(template)) {
      try { sessionStorage.setItem(INVENTORY_BARCODE_DRAFT, JSON.stringify(template)); } catch {}
    }
    // A cached shelf card can itself contain a barcode. It is not a sticker layout.
    if (inventoryLabelKind === 'barcode' && !isBarcodeLayout(template)) {
      let previous;
      try { previous = JSON.parse(sessionStorage.getItem(INVENTORY_BARCODE_DRAFT)); } catch {}
      template = isBarcodeLayout(previous) ? previous : createStarterTemplate();
      clearAllSelection();
      zoomMode = 'fit';
    }
    activeHandoffBatchIds = Array.isArray(payload.batchIds) ? payload.batchIds : [];
    activeHandoffReceiptNo = payload.receiptNo || '';

    const rows = payload.items.map(it => ({
      company: it.company ?? '',
      supplier: it.supplier ?? it.company ?? '',
      product_name: it.name || it.product_name || '',
      barcode: it.barcode || '',
      price: normalizeCellValue(it.price ?? ''),
      weight: it.weight ?? it.spec ?? '',
      unit: it.unit || '',
      veget: it.veget ?? '全素',
      valid_date: it.validDate || it.valid_date || '',
      note: it.note || '',
      category: it.category || '',
      print: Number(it.print ?? it.qty) || 1
    }));
    setActiveRecords(payload.title || `進銷存拋轉 (${rows.length} 筆)`, rows, { skipRender: Boolean(payload.presetKey) });

    // 若由庫存明確指定「印貨架小卡 / 印貨架大卡」等版型，直接套用該貨架卡套板！
    if (payload.presetKey) {
      applyShelfPreset(payload.presetKey, { silent: true, skipUndo: true });
      saveLocalDraft();
      toast('ok', `已載入 ${rows.length} 項已選商品並套用「${template.name}」`);
      setTimeout(() => {
        openPrintDialog();
        $('pr-multijob-banner')?.classList.add('hidden');
      }, 160);
      return;
    }

    // 跨分類混批偵測：同紙張自動逐格切換子範本，不同紙張則提示分批換紙列印
    const paperGroups = new Map();
    const matchedCats = new Set();
    for (const r of rows) {
      const cat = String(r.category || '').trim();
      const matched = (cat && cloudTemplates.length) ? cloudTemplates.find(t => t.categoryMap === cat) : null;
      if (matched) matchedCats.add(cat);
      const pw = Math.round((Number(matched?.page?.pageWidth) || Number(template.page?.pageWidth) || 99) * 10) / 10;
      const ph = Math.round((Number(matched?.page?.pageHeight) || Number(template.page?.pageHeight) || 15) * 10) / 10;
      const key = `${pw}×${ph}`;
      const g = paperGroups.get(key) || { key, pw, ph, count: 0, cats: new Set(), firstTpl: matched || null };
      g.count += Number(r.print) || 1;
      if (cat) g.cats.add(cat);
      paperGroups.set(key, g);
    }

    const firstCat = payload.items[0]?.category;
    if (firstCat && cloudTemplates.length) {
      const matched = cloudTemplates.find(t => t.categoryMap === firstCat);
      if (matched) {
        template = clone(matched);
        renderCanvas();
        toast('ok', `已依分類「${firstCat}」自動掛載雲端範本「${matched.name}」${matchedCats.size > 1 ? `（同紙張將動態切換 ${matchedCats.size} 類子範本）` : ''}`);
      }
    }

    setTimeout(() => {
      openPrintDialog();
      const banner = $('pr-multijob-banner');
      if (banner) {
        if (paperGroups.size > 1) {
          const parts = [...paperGroups.values()].map((g, i) => `<strong>工作 ${i + 1}：${g.key} mm</strong>（${[...g.cats].join('、') || '預設'} · 共 ${g.count} 張）`);
          banner.innerHTML = `⚠️ <strong>偵測到不同紙張規格混批</strong>：${parts.join(' ／ ')}。請先印出目前規格，換紙後再切換範本印出其餘分類。`;
          banner.classList.remove('hidden');
        } else if (matchedCats.size > 1) {
          banner.innerHTML = `✅ <strong>同紙張跨分類混批已啟用</strong>：將依每筆分類動態切換 ${[...matchedCats].join('、')} 對應範本連排。`;
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }
    }, 180);
  } catch {}
}

// ---------------- 事件綁定與快捷鍵 ----------------
function isMultiSlotSheetPager(pack) {
  return activeView !== 'grid' && activeView !== 'form' && Boolean(pack && pack.perSheet > 1 && pack.rows.length > 0);
}

function updateRecNavUI(packOpt) {
  const pack = packOpt || buildPhysicalRows();
  if (typeof updateBarcodeOverflowWarn === 'function') updateBarcodeOverflowWarn();
  if (isMultiSlotSheetPager(pack)) {
    curSheetIdx = Math.max(0, Math.min(pack.rows.length - 1, curSheetIdx));
    $('rec-cur-input').value = curSheetIdx + 1;
    $('rec-total-label').textContent = String(pack.rows.length);
    if ($('rec-unit-suffix')) $('rec-unit-suffix').textContent = ' 頁';
    if ($('rec-sub-count')) $('rec-sub-count').textContent = `（共 ${dbRecords.length} 筆／${pack.totalStickers} 張）`;
  } else {
    curRecIdx = Math.max(0, Math.min(Math.max(0, dbRecords.length - 1), curRecIdx));
    $('rec-cur-input').value = curRecIdx + 1;
    $('rec-total-label').textContent = String(dbRecords.length);
    if ($('rec-unit-suffix')) $('rec-unit-suffix').textContent = ' 筆';
    if ($('rec-sub-count')) $('rec-sub-count').textContent = '';
  }
}

function stepPagerTo(targetZeroIdx) {
  const pack = buildPhysicalRows();
  if (isMultiSlotSheetPager(pack)) {
    curSheetIdx = Math.max(0, Math.min(pack.rows.length - 1, targetZeroIdx));
    const firstHit = (pack.rows[curSheetIdx] || []).find(Boolean);
    if (firstHit && Number.isFinite(firstHit.recordIndex)) {
      curRecIdx = firstHit.recordIndex;
    }
    renderCanvas();
    if (activeView === 'preview') {
      const sheetEl = $('bt-preview-strip')?.querySelector(`.bt-preview-row[data-sheet-idx="${curSheetIdx}"]`);
      sheetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } else {
    curRecIdx = Math.max(0, Math.min(Math.max(0, dbRecords.length - 1), targetZeroIdx));
    renderCanvas();
    if (activeView === 'form') renderDataEntryForm();
  }
}

$('rec-first').onclick = () => stepPagerTo(0);
$('rec-prev').onclick = () => {
  const pack = buildPhysicalRows();
  stepPagerTo(isMultiSlotSheetPager(pack) ? curSheetIdx - 1 : curRecIdx - 1);
};
$('rec-next').onclick = () => {
  const pack = buildPhysicalRows();
  stepPagerTo(isMultiSlotSheetPager(pack) ? curSheetIdx + 1 : curRecIdx + 1);
};
$('rec-last').onclick = () => {
  const pack = buildPhysicalRows();
  stepPagerTo(isMultiSlotSheetPager(pack) ? pack.rows.length - 1 : dbRecords.length - 1);
};
$('rec-cur-input').onchange = e => {
  const raw = Math.max(1, parseInt(e.target.value, 10) || 1);
  stepPagerTo(raw - 1);
};

// 底部四大檢視頁籤切換
document.querySelectorAll('[data-bt-view]').forEach(btn => btn.onclick = () => {
  const prevView = activeView;
  activeView = btn.dataset.btView;
  closeMobileDrawers();
  document.querySelectorAll('[data-bt-view]').forEach(b => b.classList.toggle('active', b === btn));
  $('view-design').classList.toggle('hidden', activeView !== 'design');
  $('view-form').classList.toggle('hidden', activeView !== 'form');
  if ($('view-grid')) $('view-grid').classList.toggle('hidden', activeView !== 'grid');
  $('view-preview').classList.toggle('hidden', activeView !== 'preview');
  if (activeView === 'design') {
    renderCanvas();
  }
  if (activeView === 'form') renderDataEntryForm();
  if (activeView === 'grid' && typeof renderInlineGridView === 'function') renderInlineGridView();
  if (activeView === 'preview') renderBackingPreviewView();
  updateRecNavUI();
  if (prevView !== activeView) {
    triggerViewEnter($('view-' + activeView));
  }
});

// 工具箱新增物件
document.querySelectorAll('[data-add-obj]').forEach(card => card.onclick = () => {
  const t = card.dataset.addObj;
  if (t === 'image') { $('img-file-input').click(); return; }
  pushUndo();
  let obj;
  if (t === 'barcode') {
    obj = {
      id: 'obj_' + Date.now(), type: 'barcode', name: '新增條碼',
      x: 2, y: 4, w: 20, h: 8, rotation: 0,
      symbology: 'Code 128', subset: 'Auto', xDots: 2, barHeightMm: 5.8,
      humanPos: 'below', humanAlign: 'justify', humanFont: 'Microsoft JhengHei', humanPt: 5, humanBold: false, doNotPrint: false,
      subStrings: [{ id: 'ss_' + Date.now(), type: 'db_field', field: 'barcode', sample: 'CY-0001', prefix: '', suffix: '' }]
    };
  } else if (t === 'table') {
    obj = {
      id: 'obj_' + Date.now(), type: 'table', name: '資訊表格',
      x: 2, y: 2, w: 60, h: 24,
      rows: 3, cols: 2,
      strokeMm: 0.25, strokeStyle: 'solid', strokeColor: '#334155',
      headerRow: true, headerBg: '#162847', headerColor: '#ffffff', fontPt: 8,
      cells: [
        ['商品資訊', '內容'],
        ['品名', '{{product_name}}'],
        ['售價', 'NT$ {{price}}']
      ]
    };
  } else if (t === 'rect') {
    obj = { id: 'obj_' + Date.now(), type: 'rect', name: '矩形框', x: 1, y: 1, w: 15, h: 8, strokeMm: 0.3, radiusMm: 0.8, filled: false };
  } else if (t === 'line') {
    obj = { id: 'obj_' + Date.now(), type: 'line', name: '分隔線', x: 1, y: 7, w: 24, h: 0.3, strokeMm: 0.3 };
  } else {
    obj = {
      id: 'obj_' + Date.now(), type: 'text', name: '新增文字',
      x: 2, y: 2, w: 18, h: 4, rotation: 0,
      fontFamily: 'Microsoft JhengHei', fontPt: 8, bold: true, italic: false, underline: false, inverse: false,
      widthScale: 100, align: 'left', autoFit: true, doNotPrint: false,
      subStrings: [{ id: 'ss_' + Date.now(), type: 'embedded', value: '雙擊編輯文字', prefix: '', suffix: '' }]
    };
  }
  template.objects.push(obj);
  selectedObjId = obj.id;
  renderCanvas();
  if (window.innerWidth <= 1100) closeMobileDrawers();
});

$('img-file-input').onchange = e => {
  const f = e.target.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    pushUndo();
    const obj = { id: 'obj_' + Date.now(), type: 'image', name: f.name, x: 2, y: 2, w: 10, h: 10, dataUrl: reader.result };
    template.objects.push(obj);
    selectedObjId = obj.id;
    renderCanvas();
    if (window.innerWidth <= 1100) closeMobileDrawers();
  };
  reader.readAsDataURL(f);
  e.target.value = '';
};

// 尺規點兩下 / Ctrl+滑鼠拖曳建立參考線、游標紅線追蹤與畫布空白點擊
function clearAllGuides() {
  const { guidesX, guidesY } = ensureGuides();
  if (!guidesX.length && !guidesY.length) return;
  pushUndo();
  template.page.guidesX = [];
  template.page.guidesY = [];
  renderGuides();
  renderRulers();
  saveLocalDraft();
  toast('ok', '已清除所有參考線（可按 Ctrl+Z 復原）');
}

if ($('tb-clear-guides')) $('tb-clear-guides').onclick = clearAllGuides;
if ($('bt-ruler-corner')) $('bt-ruler-corner').onclick = clearAllGuides;

function startNewGuideDrag(e, source) {
  if (e.button !== 0) return;
  const mount = $('bt-guides-mount');
  const stage = $('bt-label-stage');
  const topR = $('bt-ruler-top');
  const leftR = $('bt-ruler-left');
  if (!mount || !stage || !topR || !leftR) return;

  const startX = e.clientX;
  const startY = e.clientY;
  const ppm = pxPerMm();
  const stageRect = stage.getBoundingClientRect();
  const topRect = topR.getBoundingClientRect();
  const leftRect = leftR.getBoundingClientRect();
  const { ox, oy } = getGuideStageOrigin();
  const tip = $('bt-snap-tooltip');

  let previewEl = null;
  let axis = null; // 'x' (垂直參考線) | 'y' (水平參考線)
  let curVal = 0;
  let canceled = false;

  const ensurePreview = nextAxis => {
    if (previewEl && axis === nextAxis) return;
    if (previewEl) previewEl.remove();
    axis = nextAxis;
    previewEl = document.createElement('div');
    previewEl.className = axis === 'x' ? 'bt-guide-x active' : 'bt-guide-y active';
    previewEl.innerHTML = `<span class="bt-guide-badge"></span>`;
    mount.appendChild(previewEl);
  };

  const onMove = ev => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!previewEl && Math.hypot(dx, dy) < 4) return;

    let targetAxis = axis;
    if (source === 'top-ruler') {
      // 從上方尺規往下拉入畫布 → 水平參考線 (Y)；在上方尺規內橫向拖曳 → 垂直參考線 (X)
      targetAxis = ev.clientY > topRect.bottom + 3 ? 'y' : 'x';
    } else if (source === 'left-ruler') {
      // 從左側尺規往右拉入畫布 → 垂直參考線 (X)；在左側尺規內縱向拖曳 → 水平參考線 (Y)
      targetAxis = ev.clientX > leftRect.right + 3 ? 'x' : 'y';
    } else if (!targetAxis) {
      // 在畫布按住 Ctrl + 滑鼠拖曳：依拖曳方向拉出水平或垂直參考線
      targetAxis = Math.abs(dx) >= Math.abs(dy) ? 'y' : 'x';
    }

    ensurePreview(targetAxis);
    const step = ev.shiftKey ? 0.5 : 0.1;
    const badge = previewEl.querySelector('.bt-guide-badge');

    if (axis === 'x') {
      canceled = source !== 'top-ruler' && ev.clientX <= leftRect.right;
      curVal = Number(roundMm((ev.clientX - stageRect.left) / ppm, step).toFixed(1));
      previewEl.style.left = `${ox + curVal * ppm}px`;
      previewEl.style.opacity = canceled ? '0.35' : '1';
      if (badge) badge.textContent = canceled ? '✕ 取消' : `X ${curVal.toFixed(1)}`;
      tip.textContent = canceled ? '放開以取消建立參考線' : `新增垂直參考線 X: ${curVal.toFixed(1)} mm`;
    } else {
      canceled = source !== 'left-ruler' && ev.clientY <= topRect.bottom;
      curVal = Number(roundMm((ev.clientY - stageRect.top) / ppm, step).toFixed(1));
      previewEl.style.top = `${oy + curVal * ppm}px`;
      previewEl.style.opacity = canceled ? '0.35' : '1';
      if (badge) badge.textContent = canceled ? '✕ 取消' : `Y ${curVal.toFixed(1)}`;
      tip.textContent = canceled ? '放開以取消建立參考線' : `新增水平參考線 Y: ${curVal.toFixed(1)} mm`;
    }
    tip.style.left = `${ev.clientX + 12}px`;
    tip.style.top = `${ev.clientY + 12}px`;
    tip.classList.remove('hidden');
  };

  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    tip.classList.add('hidden');
    if (!previewEl) return;
    previewEl.remove();
    if (canceled) return;
    pushUndo();
    ensureGuides();
    if (axis === 'x') template.page.guidesX.push(curVal);
    else template.page.guidesY.push(curVal);
    ensureGuides();
    renderGuides();
    renderRulers();
    saveLocalDraft();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

// 1) 上方水平尺規：點兩下（含手機觸控連點兩下）新增垂直參考線 (X)，或手指／(Ctrl+)滑鼠拖曳拉出參考線
bindDoubleActivate($('bt-ruler-top'), 'ruler-top', e => {
  e.preventDefault();
  e.stopPropagation();
  const ppm = pxPerMm();
  const stageRect = $('bt-label-stage').getBoundingClientRect();
  const xMm = Number(roundMm((e.clientX - stageRect.left) / ppm, e.shiftKey ? 0.5 : 0.1).toFixed(1));
  pushUndo();
  ensureGuides();
  template.page.guidesX.push(xMm);
  ensureGuides();
  renderGuides();
  renderRulers();
  saveLocalDraft();
});
$('bt-ruler-top').addEventListener('pointerdown', e => {
  e.preventDefault();
  startNewGuideDrag(e, 'top-ruler');
});

// 2) 左側垂直尺規：點兩下（含手機觸控連點兩下）新增水平參考線 (Y)，或手指／(Ctrl+)滑鼠拖曳拉出參考線
bindDoubleActivate($('bt-ruler-left'), 'ruler-left', e => {
  e.preventDefault();
  e.stopPropagation();
  const ppm = pxPerMm();
  const stageRect = $('bt-label-stage').getBoundingClientRect();
  const yMm = Number(roundMm((e.clientY - stageRect.top) / ppm, e.shiftKey ? 0.5 : 0.1).toFixed(1));
  pushUndo();
  ensureGuides();
  template.page.guidesY.push(yMm);
  ensureGuides();
  renderGuides();
  renderRulers();
  saveLocalDraft();
});
$('bt-ruler-left').addEventListener('pointerdown', e => {
  e.preventDefault();
  startNewGuideDrag(e, 'left-ruler');
});

// 3) 尺規游標即時紅線追蹤 & 捲動/視窗縮放同步尺規與全幅參考線
$('view-design').addEventListener('pointermove', e => {
  const topR = $('bt-ruler-top');
  const leftR = $('bt-ruler-left');
  const hx = $('bt-ruler-hair-x');
  const hy = $('bt-ruler-hair-y');
  if (topR && hx) {
    const tr = topR.getBoundingClientRect();
    const x = e.clientX - tr.left;
    if (x >= 0 && x <= tr.width) { hx.style.left = `${x}px`; hx.classList.remove('hidden'); }
    else hx.classList.add('hidden');
  }
  if (leftR && hy) {
    const lr = leftR.getBoundingClientRect();
    const y = e.clientY - lr.top;
    if (y >= 0 && y <= lr.height) { hy.style.top = `${y}px`; hy.classList.remove('hidden'); }
    else hy.classList.add('hidden');
  }
});
$('view-design').addEventListener('pointerleave', () => {
  $('bt-ruler-hair-x')?.classList.add('hidden');
  $('bt-ruler-hair-y')?.classList.add('hidden');
});
$('bt-guides-mount')?.addEventListener('wheel', e => {
  if (e.ctrlKey || e.metaKey) return;
  $('bt-canvas-scroll')?.scrollBy(e.deltaX, e.deltaY);
}, { passive: true });
$('bt-canvas-scroll')?.addEventListener('scroll', () => {
  renderRulers();
  syncGuidesPosition();
}, { passive: true });
window.addEventListener('resize', () => {
  if (window.innerWidth > 1100) closeMobileDrawers();
  if (activeView === 'design') {
    if (zoomMode === 'fit') renderCanvas();
    else {
      renderRulers();
      syncGuidesPosition();
    }
  } else if (activeView === 'preview') {
    renderBackingPreviewView();
  }
});

// 手機／平板滑出式抽屜與選取物件懸浮操作膠囊綁定
// 桌面左右面板收合 + 所有彈跳視窗 ICON 收合按鈕
(() => {
  const mainEl = document.querySelector('.bt-main');
  const syncCollapseTabs = () => {
    if (!mainEl) return;
    $('btn-expand-left')?.classList.toggle('hidden', !mainEl.classList.contains('is-left-collapsed'));
    $('btn-expand-right')?.classList.toggle('hidden', !mainEl.classList.contains('is-right-collapsed'));
    requestAnimationFrame(() => {
      if (zoomMode === 'fit') renderCanvas();
      else { renderRulers(); syncGuidesPosition(); }
    });
  };
  $('btn-desktop-collapse-left')?.addEventListener('click', () => {
    mainEl?.classList.add('is-left-collapsed');
    syncCollapseTabs();
  });
  $('btn-expand-left')?.addEventListener('click', () => {
    mainEl?.classList.remove('is-left-collapsed');
    syncCollapseTabs();
  });
  $('btn-desktop-collapse-right')?.addEventListener('click', () => {
    mainEl?.classList.add('is-right-collapsed');
    syncCollapseTabs();
  });
  $('btn-expand-right')?.addEventListener('click', () => {
    mainEl?.classList.remove('is-right-collapsed');
    syncCollapseTabs();
  });

  document.querySelectorAll('.bt-dialog').forEach(dlg => {
    const head = dlg.querySelector('.bt-dialog-head');
    if (!head || head.querySelector('.bt-modal-collapse-btn')) return;
    const closeBtn = head.querySelector('[data-close-modal], button');
    const colBtn = document.createElement('button');
    colBtn.type = 'button';
    colBtn.className = 'bt-modal-collapse-btn';
    colBtn.title = '收合／展開視窗';
    colBtn.setAttribute('aria-label', '收合／展開視窗');
    colBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
    colBtn.onclick = e => {
      e.stopPropagation();
      dlg.classList.toggle('is-collapsed');
    };
    if (closeBtn) {
      const wrap = document.createElement('span');
      wrap.className = 'bt-dialog-head-actions';
      closeBtn.parentNode.insertBefore(wrap, closeBtn);
      wrap.appendChild(colBtn);
      wrap.appendChild(closeBtn);
    } else {
      head.appendChild(colBtn);
    }
  });
})();

$('btn-toggle-left-drawer')?.addEventListener('click', () => openMobileDrawer('left'));
$('btn-toggle-right-drawer')?.addEventListener('click', () => openMobileDrawer('right'));
$('btn-close-left-drawer')?.addEventListener('click', closeMobileDrawers);
$('btn-close-right-drawer')?.addEventListener('click', closeMobileDrawers);
$('bt-drawer-backdrop')?.addEventListener('click', closeMobileDrawers);
$('bt-float-edit-btn')?.addEventListener('click', () => openMobileDrawer('right'));
$('bt-float-full-btn')?.addEventListener('click', () => { closeMobileDrawers(); openObjectPropsModal(); });
$('bt-float-del-btn')?.addEventListener('click', deleteSelectedObject);

// 4) 畫布區：Ctrl + 滑鼠拖曳直接拉出參考線；一般點擊空白取消選取；雙擊（含觸控連點兩下）空白開啟頁面設定
const isCanvasBlankTarget = t => {
  if (!t || !t.closest) return false;
  if (t.closest('#bt-label-stage .bt-obj, .bt-handle, .bt-stage-handle, .bt-margin-line, .bt-guide-line, #bt-pack-nudge-bar, button, input, select, textarea, a')) return false;
  return Boolean(t.closest('#bt-canvas-scroll, #view-design'));
};

function getCanvasMmAtClient(clientX, clientY) {
  const stage = $('bt-label-stage');
  if (!stage) return { x: 2, y: 2 };
  const rect = stage.getBoundingClientRect();
  const ppm = pxPerMm();
  return {
    x: Math.max(0, (clientX - rect.left) / ppm),
    y: Math.max(0, (clientY - rect.top) / ppm)
  };
}

$('bt-canvas-scroll').addEventListener('pointerdown', e => {
  if (e.button === 2) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    startNewGuideDrag(e, 'canvas-ctrl');
    return;
  }
  if (isCanvasBlankTarget(e.target)) {
    clearAllSelection();
    renderCanvas();
    const sx = e.clientX;
    const sy = e.clientY;
    let movedBlank = false;
    let blankLp = setTimeout(() => {
      blankLp = null;
      if (movedBlank) return;
      try { navigator.vibrate?.(25); } catch {}
      showObjContextMenu(null, sx, sy, getCanvasMmAtClient(sx, sy));
    }, 480);
    const onMoveBlank = ev => {
      if (blankLp && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 7) {
        clearTimeout(blankLp);
        blankLp = null;
        movedBlank = true;
      }
    };
    const onUpBlank = () => {
      if (blankLp) { clearTimeout(blankLp); blankLp = null; }
      window.removeEventListener('pointermove', onMoveBlank);
      window.removeEventListener('pointerup', onUpBlank);
      window.removeEventListener('pointercancel', onUpBlank);
    };
    window.addEventListener('pointermove', onMoveBlank);
    window.addEventListener('pointerup', onUpBlank);
    window.addEventListener('pointercancel', onUpBlank);
  }
});
$('bt-canvas-scroll').addEventListener('contextmenu', e => {
  if (!isCanvasBlankTarget(e.target)) return;
  e.preventDefault();
  showObjContextMenu(null, e.clientX, e.clientY, getCanvasMmAtClient(e.clientX, e.clientY));
});
bindDoubleActivate($('bt-canvas-scroll'), 'canvas-blank', e => {
  if (isCanvasBlankTarget(e.target)) {
    openPageSetupModal();
  }
});
$('bt-label-stage').addEventListener('dragover', e => e.preventDefault());
$('bt-label-stage').addEventListener('drop', e => {
  const field = e.dataTransfer.getData('text/bt-field');
  if (!field) return;
  e.preventDefault();
  const rect = $('bt-label-stage').getBoundingClientRect();
  const ppm = pxPerMm();
  const xMm = Math.max(0, Math.round(((e.clientX - rect.left) / ppm) * 10) / 10);
  const yMm = Math.max(0, Math.round(((e.clientY - rect.top) / ppm) * 10) / 10);
  addFieldObjectToCanvas(field, xMm, yMm);
});

// 全畫面拖放 .btw 或 .xlsx
$('bt-drop-zone').addEventListener('dragover', e => e.preventDefault());
$('bt-drop-zone').addEventListener('drop', e => {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  e.preventDefault();
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.btw') || lower.endsWith('.docx') || lower.endsWith('.json')) handleBtwFileImport(file);
  else if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) handleExcelUpload(file);
});

// 右側面板即時更新綁定
$('prop-tpl-name').oninput = e => { template.name = e.target.value; $('bt-doc-title-badge').textContent = template.name || '未命名'; saveLocalDraft(); };
$('prop-tpl-cat').onchange = e => { template.categoryMap = e.target.value; saveLocalDraft(); };
$('insp-name').oninput = e => { const o = getSelectedObj(); if (o) { o.name = e.target.value; renderLeftTrees(); } };
$('insp-x').oninput = e => { const o = getSelectedObj(); if (o) { o.x = Number(e.target.value) || 0; renderCanvas(); } };
$('insp-y').oninput = e => { const o = getSelectedObj(); if (o) { o.y = Number(e.target.value) || 0; renderCanvas(); } };
$('insp-w').oninput = e => { const o = getSelectedObj(); if (o) { o.w = Math.max(0.5, Number(e.target.value) || 1); renderCanvas(); } };
$('insp-h').oninput = e => { const o = getSelectedObj(); if (o) { o.h = Math.max(0.5, Number(e.target.value) || 1); renderCanvas(); } };
$('insp-rot').onchange = e => { const o = getSelectedObj(); if (o) { pushUndo(); o.rotation = Number(e.target.value) || 0; renderCanvas(); } };
$('insp-donotprint').onchange = e => { const o = getSelectedObj(); if (o) { o.doNotPrint = e.target.checked; renderCanvas(); } };
$('insp-font').onchange = e => { const o = getSelectedObj(); if (o) { pushUndo(); o.fontFamily = e.target.value; renderCanvas(); } };
$('insp-pt').oninput = e => { const o = getSelectedObj(); if (o) { o.fontPt = Number(e.target.value) || 8; renderCanvas(); } };
$('insp-wscale').oninput = e => { const o = getSelectedObj(); if (o) { o.widthScale = Number(e.target.value) || 100; renderCanvas(); } };
$('insp-autofit').onchange = e => { const o = getSelectedObj(); if (o) { o.autoFit = e.target.checked; renderCanvas(); } };
if ($('insp-text-color')) $('insp-text-color').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.textColor = e.target.value; renderCanvas(); } };
if ($('insp-text-bg-on')) $('insp-text-bg-on').onchange = e => { const o = getSelectedObj(); if (o && o.type === 'text') { pushUndo(); o.bgColor = e.target.checked ? ($('insp-text-bg')?.value || '#fef08a') : ''; renderCanvas(); } };
if ($('insp-text-bg')) $('insp-text-bg').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.bgColor = e.target.value; if ($('insp-text-bg-on')) $('insp-text-bg-on').checked = true; renderCanvas(); } };
if ($('insp-text-border-mm')) $('insp-text-border-mm').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.borderMm = Math.max(0, Number(e.target.value) || 0); renderCanvas(); } };
if ($('insp-text-border-color')) $('insp-text-border-color').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.borderColor = e.target.value; renderCanvas(); } };

document.querySelectorAll('#insp-rect-sides [data-rect-side]').forEach(btn => btn.onclick = () => {
  const side = btn.dataset.rectSide;
  if (side === 'all') {
    activeRectSides = new Set(['all']);
  } else {
    if (activeRectSides.has('all')) activeRectSides.clear();
    if (activeRectSides.has(side)) {
      if (activeRectSides.size > 1) activeRectSides.delete(side);
    } else {
      activeRectSides.add(side);
    }
    if (activeRectSides.size === 4) activeRectSides = new Set(['all']);
  }
  const o = getSelectedObj();
  if (o && o.type === 'rect') syncRectSideUI(o);
});
if ($('insp-stroke-mm')) $('insp-stroke-mm').oninput = e => {
  const o = getSelectedObj();
  if (!o || (o.type !== 'rect' && o.type !== 'line')) return;
  const val = Math.max(0, Number(e.target.value) || 0);
  if (o.type === 'rect') applyRectStrokePatch(o, { widthMm: val });
  else o.strokeMm = val;
  renderCanvas();
};
if ($('insp-stroke-style')) $('insp-stroke-style').onchange = e => {
  const o = getSelectedObj();
  if (!o || (o.type !== 'rect' && o.type !== 'line')) return;
  pushUndo();
  if (o.type === 'rect') applyRectStrokePatch(o, { style: e.target.value });
  else o.strokeStyle = e.target.value;
  renderCanvas();
};
if ($('insp-stroke-color')) $('insp-stroke-color').oninput = e => {
  const o = getSelectedObj();
  if (!o || (o.type !== 'rect' && o.type !== 'line')) return;
  if (o.type === 'rect') applyRectStrokePatch(o, { color: e.target.value });
  else o.strokeColor = e.target.value;
  renderCanvas();
};
document.querySelectorAll('[data-stroke-preset]').forEach(btn => btn.onclick = () => {
  const o = getSelectedObj();
  if (!o || (o.type !== 'rect' && o.type !== 'line')) return;
  pushUndo();
  const val = Number.isFinite(Number(btn.dataset.strokePreset)) ? Number(btn.dataset.strokePreset) : 0.3;
  if (o.type === 'rect') applyRectStrokePatch(o, { widthMm: val });
  else o.strokeMm = val;
  if ($('insp-stroke-mm')) $('insp-stroke-mm').value = val;
  renderCanvas();
});
document.querySelectorAll('[data-stroke-color]').forEach(btn => btn.onclick = () => {
  const o = getSelectedObj();
  if (!o || (o.type !== 'rect' && o.type !== 'line')) return;
  pushUndo();
  if (o.type === 'rect') applyRectStrokePatch(o, { color: btn.dataset.strokeColor });
  else o.strokeColor = btn.dataset.strokeColor;
  if ($('insp-stroke-color')) $('insp-stroke-color').value = btn.dataset.strokeColor;
  renderCanvas();
});
document.querySelectorAll('[data-fill-color]').forEach(btn => btn.onclick = () => {
  const o = getSelectedObj();
  if (!o || o.type !== 'rect') return;
  pushUndo();
  o.filled = true;
  o.fillColor = btn.dataset.fillColor;
  if ($('insp-filled')) $('insp-filled').checked = true;
  if ($('insp-fill-color')) $('insp-fill-color').value = o.fillColor;
  renderCanvas();
});
if ($('insp-radius-mm')) $('insp-radius-mm').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'rect') { o.radiusMm = Math.max(0, Number(e.target.value) || 0); renderCanvas(); } };
if ($('insp-filled')) $('insp-filled').onchange = e => { const o = getSelectedObj(); if (o && o.type === 'rect') { pushUndo(); o.filled = e.target.checked; if (o.filled && !o.fillColor) o.fillColor = $('insp-fill-color')?.value || '#f1f5f9'; renderCanvas(); } };
if ($('insp-fill-color')) $('insp-fill-color').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'rect') { o.filled = true; o.fillColor = e.target.value; if ($('insp-filled')) $('insp-filled').checked = true; renderCanvas(); } };
if ($('insp-line-flip')) $('insp-line-flip').onclick = () => {
  const o = getSelectedObj();
  if (!o || o.type !== 'line') return;
  pushUndo();
  const currentlyVert = o.orientation === 'v' || (o.orientation !== 'h' && (Number(o.h) || 0) > (Number(o.w) || 0) * 1.5);
  const len = Math.max(Number(o.w) || 0, Number(o.h) || 0, 10);
  const thick = Math.max(0.2, Number(o.strokeMm) || 0.3);
  if (currentlyVert) { o.orientation = 'h'; o.w = len; o.h = thick; }
  else { o.orientation = 'v'; o.w = thick; o.h = len; }
  renderCanvas();
};

function renderCanvasKeepFocus() {
  const mount = $('bt-objects-mount');
  if (!mount) return;
  const ppm = pxPerMm();
  const rec = dbRecords[curRecIdx] || {};
  mount.innerHTML = '';
  for (const obj of (template.objects || [])) {
    const el = renderObjectDOM(obj, rec, ppm, true);
    attachObjectInteractions(el, obj);
    mount.appendChild(el);
  }
  saveLocalDraft();
}

// 複製與圖層順序（置頂 / 上移 / 下移 / 置底）
if ($('btn-obj-dup')) $('btn-obj-dup').onclick = () => {
  const o = getSelectedObj();
  if (!o) return;
  pushUndo();
  const copy = clone(o);
  copy.id = 'obj_' + Date.now() + '_' + Math.floor(Math.random() * 100);
  copy.name = `${o.name || o.type} (複本)`;
  copy.x = Math.round(((Number(o.x) || 0) + 2) * 10) / 10;
  copy.y = Math.round(((Number(o.y) || 0) + 2) * 10) / 10;
  template.objects.push(copy);
  selectedObjId = copy.id;
  renderCanvas();
  toast('ok', `已複製物件：${copy.name}`);
};
function moveSelectedLayer(dir) {
  const arr = template.objects || [];
  const idx = arr.findIndex(x => x.id === selectedObjId);
  if (idx < 0) return;
  pushUndo();
  const [item] = arr.splice(idx, 1);
  if (dir === 'front') arr.push(item);
  else if (dir === 'back') arr.unshift(item);
  else if (dir === 'up') arr.splice(Math.min(arr.length, idx + 1), 0, item);
  else if (dir === 'down') arr.splice(Math.max(0, idx - 1), 0, item);
  renderCanvas();
}
if ($('btn-obj-front')) $('btn-obj-front').onclick = () => moveSelectedLayer('front');
if ($('btn-obj-back')) $('btn-obj-back').onclick = () => moveSelectedLayer('back');
if ($('btn-obj-up')) $('btn-obj-up').onclick = () => moveSelectedLayer('up');
if ($('btn-obj-down')) $('btn-obj-down').onclick = () => moveSelectedLayer('down');

// 表格屬性監聽
if ($('insp-tbl-rows')) $('insp-tbl-rows').onchange = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  pushUndo();
  const rows = Math.max(1, Math.min(12, Number(e.target.value) || 3));
  o.rows = rows;
  o.cells = Array.isArray(o.cells) ? o.cells : [];
  while (o.cells.length < rows) o.cells.push(Array(o.cols || 2).fill(''));
  renderCanvas();
};
if ($('insp-tbl-cols')) $('insp-tbl-cols').onchange = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  pushUndo();
  const cols = Math.max(1, Math.min(8, Number(e.target.value) || 2));
  o.cols = cols;
  o.cells = Array.isArray(o.cells) ? o.cells : [];
  for (let r = 0; r < (o.rows || 3); r++) {
    if (!Array.isArray(o.cells[r])) o.cells[r] = [];
    while (o.cells[r].length < cols) o.cells[r].push('');
  }
  renderCanvas();
};
document.querySelectorAll('#insp-tbl-sides [data-tbl-side]').forEach(btn => btn.onclick = () => {
  const side = btn.dataset.tblSide;
  if (side === 'all') {
    activeTblSides = new Set(['all']);
  } else {
    if (activeTblSides.has('all')) activeTblSides.clear();
    if (activeTblSides.has(side)) {
      if (activeTblSides.size > 1) activeTblSides.delete(side);
    } else {
      activeTblSides.add(side);
    }
    if (activeTblSides.size === 4) activeTblSides = new Set(['all']);
  }
  const o = getSelectedObj();
  if (o && o.type === 'table') syncTblSideUI(o);
});
if ($('insp-tbl-stroke')) $('insp-tbl-stroke').oninput = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  applyTblStrokePatch(o, { widthMm: Math.max(0, Number(e.target.value) || 0) });
  renderCanvasKeepFocus();
};
if ($('insp-tbl-style')) $('insp-tbl-style').onchange = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  pushUndo();
  applyTblStrokePatch(o, { style: e.target.value });
  renderCanvasKeepFocus();
};
if ($('insp-tbl-color')) $('insp-tbl-color').oninput = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  applyTblStrokePatch(o, { color: e.target.value });
  renderCanvasKeepFocus();
};
if ($('insp-tbl-pt')) $('insp-tbl-pt').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'table') { o.fontPt = Math.max(4, Number(e.target.value) || 8); renderCanvasKeepFocus(); } };
if ($('insp-tbl-header')) $('insp-tbl-header').onchange = e => { const o = getSelectedObj(); if (o && o.type === 'table') { pushUndo(); o.headerRow = e.target.checked; renderCanvasKeepFocus(); } };
if ($('insp-tbl-hbg')) $('insp-tbl-hbg').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'table') { o.headerBg = e.target.value; renderCanvasKeepFocus(); } };
if ($('insp-tbl-hfg')) $('insp-tbl-hfg').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'table') { o.headerColor = e.target.value; renderCanvasKeepFocus(); } };

// 右側面板：儲存格即時文字／富文字樣式監聽（無須另外開彈跳視窗）
function updateActiveCellsStyle(fn) {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  const targets = getActiveTableTargetCells(o);
  targets.forEach(({ r, c }) => {
    const cell = ensureInlineCellObj(o, r, c);
    fn(cell, o);
  });
  syncCellInlineRichUI(o);
  renderCanvasKeepFocus();
}
function forEachTargetRun(cell, fn) {
  if (activeInlineRunIdx !== 'all' && typeof activeInlineRunIdx === 'number' && cell.runs[activeInlineRunIdx]) {
    fn(cell.runs[activeInlineRunIdx], activeInlineRunIdx);
  } else {
    cell.runs.forEach((rn, i) => fn(rn, i));
  }
}
function getRefRun(cell) {
  if (activeInlineRunIdx !== 'all' && typeof activeInlineRunIdx === 'number' && cell.runs[activeInlineRunIdx]) {
    return cell.runs[activeInlineRunIdx];
  }
  return cell.runs[0];
}
if ($('insp-cell-text')) $('insp-cell-text').oninput = e => {
  const o = getSelectedObj();
  if (!o || o.type !== 'table') return;
  const val = e.target.value;
  const targets = getActiveTableTargetCells(o);
  targets.forEach(({ r, c }) => {
    const cell = ensureInlineCellObj(o, r, c);
    if (activeInlineRunIdx !== 'all' && typeof activeInlineRunIdx === 'number' && cell.runs[activeInlineRunIdx]) {
      cell.runs[activeInlineRunIdx] = { ...cell.runs[activeInlineRunIdx], text: val };
    } else if (cell.runs.length <= 1) {
      cell.runs[0] = { ...cell.runs[0], text: val };
    } else {
      const styleRef = { ...cell.runs[0] };
      cell.runs = [{ ...styleRef, text: val }];
    }
    delete cell.text;
  });
  renderCanvasKeepFocus();
};
if ($('insp-cell-font')) $('insp-cell-font').onchange = e => { pushUndo(); updateActiveCellsStyle(c => forEachTargetRun(c, rn => { rn.font = e.target.value; })); };
if ($('insp-cell-pt')) $('insp-cell-pt').oninput = e => { const pt = Math.max(4, Number(e.target.value) || 10); updateActiveCellsStyle(c => forEachTargetRun(c, rn => { rn.sizePt = pt; })); };
if ($('insp-cell-bold')) $('insp-cell-bold').onclick = () => { pushUndo(); updateActiveCellsStyle(c => { const ref = getRefRun(c); const isB = (Number(ref?.weight) || 400) >= 700 || ref?.bold; forEachTargetRun(c, rn => { rn.weight = isB ? 400 : 800; rn.bold = !isB; }); }); };
if ($('insp-cell-italic')) $('insp-cell-italic').onclick = () => { pushUndo(); updateActiveCellsStyle(c => { const next = !getRefRun(c)?.italic; forEachTargetRun(c, rn => { rn.italic = next; }); }); };
if ($('insp-cell-under')) $('insp-cell-under').onclick = () => { pushUndo(); updateActiveCellsStyle(c => { const next = !getRefRun(c)?.underline; forEachTargetRun(c, rn => { rn.underline = next; }); }); };
if ($('insp-cell-color')) $('insp-cell-color').oninput = e => updateActiveCellsStyle(c => forEachTargetRun(c, rn => { rn.color = e.target.value; }));
if ($('insp-cell-bg')) $('insp-cell-bg').oninput = e => updateActiveCellsStyle(c => { c.bgColor = e.target.value; });
if ($('insp-cell-bg-clear')) $('insp-cell-bg-clear').onclick = () => { pushUndo(); updateActiveCellsStyle(c => { delete c.bgColor; }); };
if ($('insp-cell-halign')) $('insp-cell-halign').onchange = e => { pushUndo(); updateActiveCellsStyle(c => { c.hAlign = e.target.value; c.align = e.target.value; }); };
if ($('insp-cell-valign')) $('insp-cell-valign').onchange = e => { pushUndo(); updateActiveCellsStyle(c => { c.vAlign = e.target.value; }); };

// 圖片樣式屬性監聽
if ($('insp-img-fit')) $('insp-img-fit').onchange = e => { const o = getSelectedObj(); if (o && o.type === 'image') { pushUndo(); o.fit = e.target.value; renderCanvas(); } };
if ($('insp-img-radius')) $('insp-img-radius').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'image') { o.radiusMm = Math.max(0, Number(e.target.value) || 0); renderCanvas(); } };
if ($('insp-img-opacity')) $('insp-img-opacity').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'image') { o.opacity = Math.max(10, Math.min(100, Number(e.target.value) || 100)); renderCanvas(); } };
if ($('insp-img-border-mm')) $('insp-img-border-mm').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'image') { o.borderMm = Math.max(0, Number(e.target.value) || 0); renderCanvas(); } };
if ($('insp-img-border-color')) $('insp-img-border-color').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'image') { o.borderColor = e.target.value; renderCanvas(); } };

// 內建貨架標籤套板庫（以小卡／大卡與尺寸命名，不列年份）
function applyShelfPreset(key, opts = {}) {
  if (!opts.skipUndo) pushUndo();
  const ts = Date.now();
  const wifiPreset = PRINTER_PRESETS.find(p => p.id === 'wifi_driver');
  const basePrinter = wifiPreset ? { printerName: wifiPreset.name, dpi: wifiPreset.dpi, printerLang: wifiPreset.lang } : {};
  const txtObj = (id, name, x, y, w, h, text, o = {}) => ({
    id: `${id}_${ts}`, type: 'text', name, x, y, w, h, rotation: 0,
    fontFamily: o.fontFamily || 'Microsoft JhengHei', fontPt: o.fontPt || 12,
    bold: o.bold !== false, italic: false, underline: false, inverse: Boolean(o.inverse),
    widthScale: o.widthScale || 100, align: o.align || 'left', autoFit: o.autoFit !== false,
    textColor: o.textColor || '#0f172a', bgColor: o.bgColor || '', borderMm: o.borderMm || 0, borderColor: o.borderColor || '#000000',
    subStrings: o.field
      ? [{ id: `ss_${id}_${ts}`, type: 'db_field', field: o.field, sample: o.sample || '', prefix: o.prefix || '', suffix: o.suffix || '' }]
      : [{ id: `ss_${id}_${ts}`, type: 'embedded', value: text, prefix: '', suffix: '' }]
  });
  const bcObj = (id, x, y, w, h, xDots, barHeightMm, humanPt = 8) => ({
    id: `${id}_${ts}`, type: 'barcode', name: '商品條碼', x, y, w, h, rotation: 0,
    symbology: 'Code 128', subset: 'Auto', xDots, barHeightMm,
    humanPos: 'below', humanAlign: 'center', humanFont: 'Microsoft JhengHei', humanPt, humanBold: true,
    subStrings: [{ id: `ss_${id}_${ts}`, type: 'db_field', field: 'barcode', sample: '471000000001', prefix: '', suffix: '' }]
  });
  const rectObj = (id, name, x, y, w, h, strokeMm, strokeStyle, strokeColor, radiusMm, filled, fillColor) => ({
    id: `${id}_${ts}`, type: 'rect', name, x, y, w, h, strokeMm, strokeStyle, strokeColor, radiusMm, filled, fillColor
  });

  if (key === 'shelf_small' || key === 'shelf_115_compact') {
    template = {
      name: '貨架小卡（130.7×27.8mm · A4橫14張）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 297, heightMm: 210, pageHeight: 210, orientation: 'landscape', rows: 7, cols: 2, labelWidth: 130.7, labelHeight: 27.8, gapHorz: 0, gapVert: 0, marginLeft: 17.8, marginRight: 17.8, marginTop: 7.7, marginBottom: 7.7, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: true, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        {
          id: `tbl_small_${ts}`, type: 'table', name: '貨架小卡表 (130.7×27.8mm)', x: 0, y: 0, w: 130.7, h: 27.8,
          rows: 1, cols: 2, colWidthsMm: [82.3, 48.4], rowHeightsMm: [27.8],
          strokeMm: 0.353, strokeStyle: 'solid', strokeColor: '#000000', headerRow: false, fontPt: 24,
          cells: [[
            {
              vAlign: 'middle', hAlign: 'left', paddingMm: 2.2,
              runs: [
                { text: '{{company}}{{product_name}}\n', font: 'Noto Sans TC', weight: 900, sizePt: 24, color: '#000000' },
                { text: '{{weight}}/{{unit}}/{{veget}}', font: 'Noto Sans TC', weight: 900, sizePt: 24, color: '#000000' }
              ]
            },
            {
              vAlign: 'middle', hAlign: 'right', paddingMm: 2.2,
              runs: [
                { text: '{{price}}', font: 'Noto Sans TC', weight: 900, sizePt: 48, color: '#000000' },
                { text: '元', font: 'Noto Sans TC', weight: 900, sizePt: 20, color: '#000000' }
              ]
            }
          ]]
        }
      ]
    };
  } else if (key === 'shelf_small_p') {
    template = {
      name: '貨架小卡（100×28.7mm · A4直20張）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, heightMm: 297, pageHeight: 297, orientation: 'portrait', rows: 10, cols: 2, labelWidth: 100.0, labelHeight: 28.7, gapHorz: 0, gapVert: 0, marginLeft: 5.0, marginRight: 5.0, marginTop: 5.0, marginBottom: 5.0, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: true, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        {
          id: `tbl_small_p_${ts}`, type: 'table', name: '貨架小卡直印表 (100×28.7mm)', x: 0, y: 0, w: 100.0, h: 28.7,
          rows: 1, cols: 2, colWidthsMm: [63.0, 37.0], rowHeightsMm: [28.7],
          strokeMm: 0.353, strokeStyle: 'solid', strokeColor: '#000000', headerRow: false, fontPt: 19.5,
          cells: [[
            {
              vAlign: 'middle', hAlign: 'left', paddingMm: 2.0,
              runs: [
                { text: '{{company}}{{product_name}}\n', font: 'Noto Sans TC', weight: 900, sizePt: 19.5, color: '#000000' },
                { text: '{{weight}}/{{unit}}/{{veget}}', font: 'Noto Sans TC', weight: 900, sizePt: 19.5, color: '#000000' }
              ]
            },
            {
              vAlign: 'middle', hAlign: 'right', paddingMm: 2.0,
              runs: [
                { text: '{{price}}', font: 'Noto Sans TC', weight: 900, sizePt: 42, color: '#000000' },
                { text: '元', font: 'Noto Sans TC', weight: 900, sizePt: 18, color: '#000000' }
              ]
            }
          ]]
        }
      ]
    };
  } else if (key === 'shelf_large' || key === 'shelf_114_tall') {
    template = {
      name: '貨架大卡（130.7×40.75mm · A4橫10張）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 297, heightMm: 210, pageHeight: 210, orientation: 'landscape', rows: 5, cols: 2, labelWidth: 130.7, labelHeight: 40.0, gapHorz: 0, gapVert: 0, marginLeft: 17.8, marginRight: 17.8, marginTop: 5.0, marginBottom: 5.0, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: true, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        {
          id: `tbl_large_${ts}`, type: 'table', name: '貨架大卡表 (130.7×40mm)', x: 0, y: 0, w: 130.7, h: 40.0,
          rows: 1, cols: 2, colWidthsMm: [64.8, 65.9], rowHeightsMm: [40.0],
          strokeMm: 0.353, strokeStyle: 'solid', strokeColor: '#000000', headerRow: false, fontPt: 20,
          cells: [[
            {
              vAlign: 'middle', hAlign: 'left', paddingMm: 2.2,
              runs: [
                { text: '{{company}}{{product_name}}\n', font: 'Microsoft JhengHei', weight: 700, sizePt: 20, color: '#000000' },
                { text: '{{weight}}/{{unit}}/{{veget}}', font: 'Microsoft JhengHei', weight: 700, sizePt: 20, color: '#000000' }
              ]
            },
            {
              vAlign: 'middle', hAlign: 'right', paddingMm: 2.2,
              runs: [
                { text: '{{price}}', font: 'Microsoft JhengHei', weight: 700, sizePt: 72, color: '#000000' },
                { text: '元', font: 'Microsoft JhengHei', weight: 700, sizePt: 20, color: '#000000' }
              ]
            }
          ]]
        }
      ]
    };
  } else if (key === 'shelf_large_p') {
    template = {
      name: '貨架大卡（100×41mm · A4直14張）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, heightMm: 297, pageHeight: 297, orientation: 'portrait', rows: 7, cols: 2, labelWidth: 100.0, labelHeight: 41.0, gapHorz: 0, gapVert: 0, marginLeft: 5.0, marginRight: 5.0, marginTop: 5.0, marginBottom: 5.0, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: true, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        {
          id: `tbl_large_p_${ts}`, type: 'table', name: '貨架大卡直印表 (100×41mm)', x: 0, y: 0, w: 100.0, h: 41.0,
          rows: 1, cols: 2, colWidthsMm: [49.6, 50.4], rowHeightsMm: [41.0],
          strokeMm: 0.353, strokeStyle: 'solid', strokeColor: '#000000', headerRow: false, fontPt: 18.5,
          cells: [[
            {
              vAlign: 'middle', hAlign: 'left', paddingMm: 2.0,
              runs: [
                { text: '{{company}}{{product_name}}\n', font: 'Microsoft JhengHei', weight: 700, sizePt: 18.5, color: '#000000' },
                { text: '{{weight}}/{{unit}}/{{veget}}', font: 'Microsoft JhengHei', weight: 700, sizePt: 18.5, color: '#000000' }
              ]
            },
            {
              vAlign: 'middle', hAlign: 'right', paddingMm: 2.0,
              runs: [
                { text: '{{price}}', font: 'Microsoft JhengHei', weight: 700, sizePt: 58, color: '#000000' },
                { text: '元', font: 'Microsoft JhengHei', weight: 700, sizePt: 18, color: '#000000' }
              ]
            }
          ]]
        }
      ]
    };
  } else if (key === 'classic_90x38') {
    template = {
      name: '經典標價卡（90×38mm）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, pageHeight: 297, rows: 7, cols: 2, labelWidth: 90, labelHeight: 38, gapHorz: 2, gapVert: 2, marginLeft: 14, marginTop: 9.5, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: false, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        rectObj('cut', '裁切虛線框', 0, 0, 90, 38, 0.25, 'dashed', '#64748b', 0, true, '#ffffff'),
        rectObj('hdr', '頂部色條', 0, 0, 90, 7, 0.1, 'solid', '#162847', 0, true, '#162847'),
        txtObj('brand', '品牌標題', 3, 1.2, 50, 4.8, '崇元福利社 · 建議售價', { fontPt: 9, textColor: '#ffffff' }),
        txtObj('name', '品名', 3, 9, 54, 13, '', { field: 'porduct_name', sample: '示範有機燕麥奶 1L', fontPt: 13 }),
        txtObj('price', '售價大字', 57, 9, 30, 14, '', { field: 'price', sample: '45', prefix: 'NT$ ', fontPt: 22, align: 'right', textColor: '#0f172a' }),
        bcObj('bc', 4, 24, 52, 12, 3, 7.5, 6.5),
        txtObj('sup', '供應商', 58, 28, 29, 7, '', { field: 'supplier', sample: '崇元嚴選', fontPt: 8, bold: false, align: 'right', textColor: '#475569' })
      ]
    };
  } else if (key === 'promo_90x38') {
    template = {
      name: '促銷特價牌（90×38mm）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, pageHeight: 297, rows: 7, cols: 2, labelWidth: 90, labelHeight: 38, gapHorz: 2, gapVert: 2, marginLeft: 14, marginTop: 9.5, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: false, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        rectObj('bg', '特價黃底紅框', 0, 0, 90, 38, 0.8, 'solid', '#dc2626', 1.2, true, '#fef9c3'),
        rectObj('hdr', '紅色標題列', 0, 0, 90, 8, 0.1, 'solid', '#dc2626', 0, true, '#dc2626'),
        txtObj('title', '促銷標題', 2, 1.3, 86, 5.5, '★ 限時特價優惠 ★', { fontPt: 11, align: 'center', textColor: '#ffffff' }),
        txtObj('name', '品名', 3, 10, 52, 12, '', { field: 'porduct_name', sample: '示範人氣堅果包', fontPt: 13, textColor: '#7f1d1d' }),
        txtObj('price', '特價大字', 54, 9.5, 33, 15, '', { field: 'price', sample: '39', prefix: '$', fontPt: 26, align: 'right', textColor: '#dc2626' }),
        bcObj('bc', 4, 24, 52, 12, 3, 7.5, 6.5),
        txtObj('note', '備註', 58, 28, 29, 7, '數量有限 售完為止', { fontPt: 7.5, align: 'right', textColor: '#991b1b' })
      ]
    };
  } else if (key === 'table_90x48') {
    template = {
      name: '表格資訊卡（90×48mm）', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, pageHeight: 297, rows: 5, cols: 2, labelWidth: 90, labelHeight: 48, gapHorz: 4, gapVert: 4, marginLeft: 13, marginTop: 20.5, offsetX: 0, offsetY: 0, promptStartCell: true, duplicatePerRecord: false, alignSheetCenter: true, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        rectObj('cut', '裁切虛線框', 0, 0, 90, 48, 0.25, 'dashed', '#64748b', 0, true, '#ffffff'),
        {
          id: `tbl_${ts}`, type: 'table', name: '商品資訊表', x: 3, y: 3, w: 84, h: 27,
          rows: 4, cols: 2, strokeMm: 0.25, strokeStyle: 'solid', strokeColor: '#334155',
          headerRow: true, headerBg: '#0f172a', headerColor: '#ffffff', fontPt: 9.5,
          cells: [
            ['商品欄位', '內容'],
            ['品名', '{{product_name}}'],
            ['售價', 'NT$ {{price}}'],
            ['供應商', '{{supplier}}']
          ]
        },
        bcObj('bc', 14, 32, 62, 13, 3, 8.5, 6.5)
      ]
    };
  } else if (key === 'poster_a4_l') {
    template = {
      name: 'A4橫式大字參照牌', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 297, pageHeight: 210, rows: 1, cols: 1, labelWidth: 281, labelHeight: 194, gapHorz: 0, gapVert: 0, marginLeft: 8, marginTop: 8, offsetX: 0, offsetY: 0, promptStartCell: false, duplicatePerRecord: false, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        rectObj('bg', '海報外框', 0, 0, 281, 194, 1.5, 'solid', '#0284c7', 3, true, '#ffffff'),
        rectObj('hdr', '藍色標題條', 0, 0, 281, 30, 0.2, 'solid', '#0284c7', 0, true, '#0284c7'),
        txtObj('title', '標題', 10, 6, 261, 18, '崇元福利社 · 商品價格與條碼參照卡', { fontPt: 28, align: 'center', textColor: '#ffffff' }),
        txtObj('name', '商品名稱', 14, 42, 253, 36, '', { field: 'porduct_name', sample: '示範商品名稱', fontPt: 46, align: 'center', textColor: '#0f172a' }),
        txtObj('price', '大字售價', 14, 82, 253, 42, '', { field: 'price', sample: '45', prefix: 'NT$ ', fontPt: 68, align: 'center', textColor: '#dc2626' }),
        bcObj('bc', 48, 132, 185, 50, 9, 34, 18)
      ]
    };
  } else if (key === 'poster_a5_l') {
    template = {
      name: 'A5橫式特價插卡', categoryMap: '', ...basePrinter,
      page: { mediaType: 'continuous', pageWidth: 210, pageHeight: 148, rows: 1, cols: 1, labelWidth: 198, labelHeight: 136, gapHorz: 0, gapVert: 0, marginLeft: 6, marginTop: 6, offsetX: 0, offsetY: 0, promptStartCell: false, duplicatePerRecord: false, shape: 'rect', cornerRadius: 0, guidesX: [], guidesY: [] },
      objects: [
        rectObj('bg', '特價插卡底框', 0, 0, 198, 136, 1.2, 'solid', '#d97706', 2.5, true, '#fffbeb'),
        rectObj('hdr', '橘色橫幅', 0, 0, 198, 22, 0.2, 'solid', '#d97706', 0, true, '#d97706'),
        txtObj('title', '標題', 8, 4, 182, 14, '★ 端架推薦 · 超值好物 ★', { fontPt: 22, align: 'center', textColor: '#ffffff' }),
        txtObj('name', '品名', 10, 30, 178, 26, '', { field: 'porduct_name', sample: '示範端架主打商品', fontPt: 34, align: 'center', textColor: '#78350f' }),
        txtObj('price', '售價', 10, 58, 178, 30, '', { field: 'price', sample: '45', prefix: 'NT$ ', fontPt: 52, align: 'center', textColor: '#dc2626' }),
        bcObj('bc', 34, 93, 130, 34, 6, 22, 13)
      ]
    };
  }
  if ($('pr-duplicate-per-rec')) $('pr-duplicate-per-rec').checked = Boolean(template.page?.duplicatePerRecord);
  if ($('pr-continuous-pack')) $('pr-continuous-pack').checked = true;
  if (!opts.silent && ((Number(template.page?.rows) || 1) * (Number(template.page?.cols) || 1) > 1)) {
    if (sysProducts.length > 0 && dbSourceLabel.startsWith('預設')) {
      loadSystemProductsAsRecords({ silent: true, skipRender: true });
    } else if (sysProducts.length === 0 && dbRecords.length <= 1 && dbSourceLabel.startsWith('預設範例')) {
      populateDemoMultiProductsForPacking({ skipRender: true });
    }
  }
  clearAllSelection();
  zoomMode = 'fit';
  if (!opts.skipRender) renderCanvas();
  $('modal-shelf-presets')?.classList.add('hidden');
  if (!opts.silent) {
    toast('ok', `已套用「${template.name}」自動排滿整頁！也可點「🏷 選商品印貨架卡」勾選要印的商品`);
  }
}

if ($('tb-shelf-templates')) $('tb-shelf-templates').onclick = () => $('modal-shelf-presets')?.classList.remove('hidden');
document.querySelectorAll('[data-shelf-tpl]').forEach(btn => btn.onclick = () => applyShelfPreset(btn.dataset.shelfTpl));
$('insp-sym').onchange = e => { const o = getSelectedObj(); if (o) { pushUndo(); o.symbology = e.target.value; renderCanvas(); } };
$('insp-subset').onchange = e => { const o = getSelectedObj(); if (o) { o.subset = e.target.value; renderCanvas(); } };
$('insp-xdots').oninput = e => { const o = getSelectedObj(); if (o) { o.xDots = Math.max(1, Number(e.target.value) || 2); renderCanvas(); } };
$('insp-bh').oninput = e => { const o = getSelectedObj(); if (o) { o.barHeightMm = Math.max(1.5, Number(e.target.value) || 6); renderCanvas(); } };
$('insp-hr-pos').onchange = e => { const o = getSelectedObj(); if (o) { o.humanPos = e.target.value; renderCanvas(); } };
$('insp-hr-align').onchange = e => { const o = getSelectedObj(); if (o) { o.humanAlign = e.target.value; renderCanvas(); } };
$('insp-hr-pt').oninput = e => { const o = getSelectedObj(); if (o) { o.humanPt = Number(e.target.value) || 5; renderCanvas(); } };
$('btn-add-substring').onclick = () => {
  const o = getSelectedObj();
  if (!o) return;
  pushUndo();
  o.subStrings = o.subStrings || [];
  o.subStrings.push({ id: 'ss_' + Date.now(), type: 'embedded', value: '元', prefix: '', suffix: '' });
  renderCanvas();
};

// 頂部工具列文字快捷操作
$('tb-font-family').onchange = e => { const o = getSelectedObj(); if (o && o.type === 'text') { pushUndo(); o.fontFamily = e.target.value; renderCanvas(); } };
$('tb-font-pt').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.fontPt = Number(e.target.value) || 8; renderCanvas(); } };
$('tb-width-scale').oninput = e => { const o = getSelectedObj(); if (o && o.type === 'text') { o.widthScale = Number(e.target.value) || 100; renderCanvas(); } };
$('tb-bold').onclick = () => { const o = getSelectedObj(); if (o && o.type === 'text') { pushUndo(); o.bold = !o.bold; renderCanvas(); } };
$('tb-inverse').onclick = () => { const o = getSelectedObj(); if (o && o.type === 'text') { pushUndo(); o.inverse = !o.inverse; renderCanvas(); } };
$('tb-align-left').onclick = () => { const o = getSelectedObj(); if (o && o.type === 'text') { o.align = 'left'; renderCanvas(); } };
$('tb-align-center').onclick = () => { const o = getSelectedObj(); if (o && o.type === 'text') { o.align = 'center'; renderCanvas(); } };
$('tb-align-right').onclick = () => { const o = getSelectedObj(); if (o && o.type === 'text') { o.align = 'right'; renderCanvas(); } };
$('tb-zoom').onchange = e => {
  zoomMode = e.target.value;
  if (zoomMode !== 'fit') zoomFactor = Number(zoomMode) || 3;
  renderCanvas();
};
// 編輯區縮放：Ctrl／⌘＋滑鼠滾輪（含觸控板雙指縮放）與觸控雙指捏合，以游標／手指中心為錨點
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 8;
let zoomRaf = 0;
let zoomPending = null;
function setZoomAt(targetZoom, clientX, clientY) {
  const scrollEl = $('bt-canvas-scroll');
  if (!scrollEl) return;
  zoomPending = { z: targetZoom, x: clientX, y: clientY };
  if (zoomRaf) return;
  zoomRaf = requestAnimationFrame(() => {
    zoomRaf = 0;
    const req = zoomPending;
    zoomPending = null;
    if (!req) return;
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, req.z));
    const prev = zoomFactor;
    if (Math.abs(next - prev) < 0.001) return;
    const rect = scrollEl.getBoundingClientRect();
    const ax = (req.x ?? rect.left + rect.width / 2) - rect.left;
    const ay = (req.y ?? rect.top + rect.height / 2) - rect.top;
    const ratio = next / prev;
    const left = (scrollEl.scrollLeft + ax) * ratio - ax;
    const top = (scrollEl.scrollTop + ay) * ratio - ay;
    zoomFactor = next;
    zoomMode = String(Math.round(next * 100) / 100);
    const sel = $('tb-zoom');
    if (sel) {
      let opt = Array.from(sel.options).find(o => o.value === zoomMode);
      if (!opt) {
        opt = sel.querySelector('option[data-custom]') || document.createElement('option');
        opt.dataset.custom = '1';
        opt.value = zoomMode;
        sel.appendChild(opt);
      }
      if (opt.dataset.custom) opt.textContent = `${Math.round(next * 100)}%`;
    }
    renderCanvas();
    scrollEl.scrollLeft = left;
    scrollEl.scrollTop = top;
    renderRulers();
    syncGuidesPosition();
  });
}
$('bt-canvas-scroll')?.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : 1;
  const factor = Math.exp(-(e.deltaY * unit) * (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 30 ? 0.01 : 0.0025));
  setZoomAt((zoomPending ? zoomPending.z : zoomFactor) * factor, e.clientX, e.clientY);
}, { passive: false });
(function bindPinchZoom() {
  const scrollEl = $('bt-canvas-scroll');
  if (!scrollEl) return;
  let startDist = 0;
  let startZoom = 1;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scrollEl.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      startDist = dist(e.touches);
      startZoom = zoomFactor;
    }
  }, { passive: true });
  scrollEl.addEventListener('touchmove', e => {
    if (e.touches.length !== 2 || !startDist) return;
    e.preventDefault();
    const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
    const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
    setZoomAt(startZoom * (dist(e.touches) / startDist), cx, cy);
  }, { passive: false });
  const end = e => { if (e.touches.length < 2) startDist = 0; };
  scrollEl.addEventListener('touchend', end, { passive: true });
  scrollEl.addEventListener('touchcancel', end, { passive: true });
})();
$('tb-show-ref').onchange = renderCanvas;
$('tb-ref-opacity').oninput = renderCanvas;

// 刪除、復原、重做
function deleteSelectedObject() {
  if (!selectedObjId) return;
  pushUndo();
  template.objects = (template.objects || []).filter(o => o.id !== selectedObjId);
  clearAllSelection();
  renderCanvas();
}
$('btn-del-obj').onclick = deleteSelectedObject;
$('tb-undo').onclick = () => {
  if (!undoStack.length) return;
  redoStack.push(clone(template));
  template = undoStack.pop();
  renderCanvas();
};
$('tb-redo').onclick = () => {
  if (!redoStack.length) return;
  undoStack.push(clone(template));
  template = redoStack.pop();
  renderCanvas();
};

// ---------------- 一鍵等比放大／縮放畫布元件（支援將小條碼標籤放大至 A5 / A4 直印或橫印參照單） ----------------
function getWidestBarcodeSampleValue(obj) {
  const curRecord = dbRecords[curRecIdx] || dbRecords[0] || {};
  let bestVal = resolveObjectValue(obj, curRecord, 0) || 'CY-0001';
  const limit = Math.min(dbRecords.length, 80);
  for (let i = 0; i < limit; i++) {
    const v = String(resolveObjectValue(obj, dbRecords[i], 0) || '');
    if (v.length > bestVal.length) bestVal = v;
  }
  return bestVal;
}

function scaleTemplateObjectsToFitLabel(targetW, targetH) {
  const objs = template.objects || [];
  if (!objs.length || targetW <= 0 || targetH <= 0) return false;
  const dpi = Number(template.dpi) || DEFAULT_PRINTER_DPI;

  // 先精確計算目前每個元件（含資料集最長條碼實際渲染寬高）的整體外框
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  objs.forEach(obj => {
    const ox = Number(obj.x) || 0;
    const oy = Number(obj.y) || 0;
    let ow = Math.max(1, Number(obj.w) || 10);
    let oh = Math.max(1, Number(obj.h) || 4);
    if (obj.type === 'barcode') {
      const res = renderBarcodeSVG({
        value: getWidestBarcodeSampleValue(obj),
        symbology: obj.symbology || 'Code 128',
        subset: obj.subset || 'Auto',
        xDots: obj.xDots || 2,
        dpi,
        barHeightMm: obj.barHeightMm || 6,
        humanPos: obj.humanPos || 'below',
        humanAlign: obj.humanAlign || 'center',
        humanPt: obj.humanPt || 5
      });
      ow = res.widthMm;
      oh = res.heightMm;
    }
    if (ox < minX) minX = ox;
    if (oy < minY) minY = oy;
    if (ox + ow > maxX) maxX = ox + ow;
    if (oy + oh > maxY) maxY = oy + oh;
  });

  const spanW = Math.max(1, maxX - minX);
  const spanH = Math.max(1, maxY - minY);
  const padX = Math.max(1.0, Math.round(targetW * 0.05 * 10) / 10);
  const padY = Math.max(0.8, Math.round(targetH * 0.05 * 10) / 10);
  const availW = Math.max(4, targetW - padX * 2);
  const availH = Math.max(3, targetH - padY * 2);
  const scale = Math.min(availW / spanW, availH / spanH);

  const newSpanW = spanW * scale;
  const newSpanH = spanH * scale;
  const startX = Math.max(0, (targetW - newSpanW) / 2);
  const startY = Math.max(0, (targetH - newSpanH) / 2);

  objs.forEach(obj => {
    const relX = (Number(obj.x) || 0) - minX;
    const relY = (Number(obj.y) || 0) - minY;
    obj.x = Math.max(0, Math.round((startX + relX * scale) * 10) / 10);
    obj.y = Math.max(0, Math.round((startY + relY * scale) * 10) / 10);
    obj.w = Math.min(targetW - obj.x, Math.max(2, Math.round((Number(obj.w) || 10) * scale * 10) / 10));
    obj.h = Math.min(targetH - obj.y, Math.max(1, Math.round((Number(obj.h) || 4) * scale * 10) / 10));

    if (obj.type === 'text') {
      obj.fontPt = Math.min(300, Math.max(4, Math.round((Number(obj.fontPt) || 8) * scale * 2) / 2));
    } else if (obj.type === 'rect' || obj.type === 'line') {
      obj.strokeMm = Math.min(8, Math.max(0, Math.round(getStrokeMm(obj, 0.25) * scale * 100) / 100));
      if (obj.radiusMm) obj.radiusMm = Math.round(Number(obj.radiusMm) * scale * 10) / 10;
    } else if (obj.type === 'barcode') {
      if (/QR|MATRIX/i.test(obj.symbology || '')) {
        obj.barHeightMm = Math.min(260, Math.max(4, Math.round((Number(obj.barHeightMm) || 12) * scale * 10) / 10));
      } else {
        const rawDots = (Number(obj.xDots) || 2) * scale;
        let nextDots = Math.max(1, Math.min(100, Math.round(rawDots)));
        obj.barHeightMm = Math.min(260, Math.max(1.5, Math.round((Number(obj.barHeightMm) || 6) * scale * 10) / 10));
        obj.humanPt = Math.min(120, Math.max(3, Math.round((Number(obj.humanPt) || 5) * scale * 2) / 2));
        const sampleVal = getWidestBarcodeSampleValue(obj);
        while (nextDots > 1) {
          const testRes = renderBarcodeSVG({
            value: sampleVal,
            symbology: obj.symbology || 'Code 128',
            subset: obj.subset || 'Auto',
            xDots: nextDots,
            dpi,
            barHeightMm: obj.barHeightMm,
            humanPos: obj.humanPos || 'below',
            humanAlign: obj.humanAlign || 'center',
            humanPt: obj.humanPt
          });
          if ((obj.x + testRes.widthMm) <= (targetW - 0.4)) break;
          nextDots -= 1;
        }
        obj.xDots = nextDots;
      }
    }
  });
  return true;
}

function computeTemplateObjectsBounds() {
  const objs = template?.objects || [];
  if (!objs.length) return null;
  const dpi = Number(template.dpi) || DEFAULT_PRINTER_DPI;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  objs.forEach(obj => {
    const ox = Number(obj.x) || 0;
    const oy = Number(obj.y) || 0;
    let ow = Math.max(1, Number(obj.w) || 10);
    let oh = Math.max(0.5, Number(obj.h) || 4);
    if (obj.type === 'barcode') {
      const res = renderBarcodeSVG({
        value: getWidestBarcodeSampleValue(obj),
        symbology: obj.symbology || 'Code 128',
        subset: obj.subset || 'Auto',
        xDots: obj.xDots || 2,
        dpi,
        barHeightMm: obj.barHeightMm || 6,
        humanPos: obj.humanPos || 'below',
        humanAlign: obj.humanAlign || 'center',
        humanPt: obj.humanPt || 5
      });
      ow = res.widthMm;
      oh = res.heightMm;
    } else if (obj.type === 'table') {
      if (Array.isArray(obj.colWidthsMm) && obj.colWidthsMm.length === Math.max(1, Number(obj.cols) || 1)) {
        const sumW = obj.colWidthsMm.reduce((a, b) => a + (Number(b) || 0), 0);
        if (sumW > ow) ow = sumW;
      }
      if (Array.isArray(obj.rowHeightsMm) && obj.rowHeightsMm.length === Math.max(1, Number(obj.rows) || 1)) {
        const sumH = obj.rowHeightsMm.reduce((a, b) => a + (Number(b) || 0), 0);
        if (sumH > oh) oh = sumH;
      }
    }
    if (ox < minX) minX = ox;
    if (oy < minY) minY = oy;
    if (ox + ow > maxX) maxX = ox + ow;
    if (oy + oh > maxY) maxY = oy + oh;
  });
  return {
    minX,
    minY,
    maxX,
    maxY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY)
  };
}

function normalizeTemplateObjectsOrigin(forceNormalize = false) {
  const bbox = computeTemplateObjectsBounds();
  if (!bbox) return null;
  const p = template?.page || {};
  const isSingleStage = Math.max(1, Number(p.rows) || 1) === 1 && Math.max(1, Number(p.cols) || 1) === 1;
  const hasTable = (template?.objects || []).some(o => o.type === 'table');
  if ((forceNormalize || isSingleStage || hasTable) && (Math.abs(bbox.minX) > 0.02 || Math.abs(bbox.minY) > 0.02)) {
    (template.objects || []).forEach(obj => {
      obj.x = Math.max(0, Math.round(((Number(obj.x) || 0) - bbox.minX) * 100) / 100);
      obj.y = Math.max(0, Math.round(((Number(obj.y) || 0) - bbox.minY) * 100) / 100);
    });
    return computeTemplateObjectsBounds();
  }
  return bbox;
}

function scaleCardObjectsToSize(targetW, targetH, opts = {}) {
  const objs = template?.objects || [];
  if (!objs.length || targetW <= 0 || targetH <= 0) return false;
  const hasCardFrameOrTable = objs.some(o => o.type === 'table' || (o.type === 'rect' && (Number(o.x) || 0) <= 3 && (Number(o.y) || 0) <= 3));
  if (!hasCardFrameOrTable) {
    return scaleTemplateObjectsToFitLabel(targetW, targetH);
  }
  const bbox = computeTemplateObjectsBounds();
  if (!bbox) return false;
  const sx = targetW / Math.max(1, bbox.w);
  const sy = targetH / Math.max(1, bbox.h);
  if (Math.abs(sx - 1) < 0.004 && Math.abs(sy - 1) < 0.004 && Math.abs(bbox.minX) < 0.03 && Math.abs(bbox.minY) < 0.03 && bbox.maxX <= targetW + 0.05 && bbox.maxY <= targetH + 0.05) {
    return true;
  }
  const sMin = Math.min(sx, sy);
  const fontScale = opts.scaleFonts === false
    ? 1
    : (sMin < 1 ? Math.max(0.55, Math.pow(sMin, 0.86)) : Math.min(1.65, Math.pow(sMin, 0.72)));
  const f2 = v => Math.floor((Number(v) || 0) * 100) / 100;
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;

  objs.forEach(obj => {
    obj.x = r2(Math.max(0, ((Number(obj.x) || 0) - bbox.minX) * sx));
    obj.y = r2(Math.max(0, ((Number(obj.y) || 0) - bbox.minY) * sy));
    obj.w = Math.min(f2(targetW - obj.x), r2(Math.max(1.5, (Number(obj.w) || bbox.w) * sx)));
    obj.h = Math.min(f2(targetH - obj.y), r2(Math.max(1.0, (Number(obj.h) || bbox.h) * sy)));

    if (obj.type === 'table') {
      if (Array.isArray(obj.colWidthsMm) && obj.colWidthsMm.length) {
        const scaledCols = obj.colWidthsMm.map(cw => r2(Math.max(2, (Number(cw) || 10) * sx)));
        const diffW = r2(obj.w - scaledCols.reduce((a, b) => a + b, 0));
        scaledCols[scaledCols.length - 1] = r2(Math.max(2, scaledCols[scaledCols.length - 1] + diffW));
        obj.colWidthsMm = scaledCols;
      }
      if (Array.isArray(obj.rowHeightsMm) && obj.rowHeightsMm.length) {
        const scaledRows = obj.rowHeightsMm.map(rh => r2(Math.max(2, (Number(rh) || 8) * sy)));
        const diffH = r2(obj.h - scaledRows.reduce((a, b) => a + b, 0));
        scaledRows[scaledRows.length - 1] = r2(Math.max(2, scaledRows[scaledRows.length - 1] + diffH));
        obj.rowHeightsMm = scaledRows;
      }
      if (Math.abs(fontScale - 1) > 0.03) {
        obj.fontPt = Math.round(Math.max(6.5, Math.min(110, (Number(obj.fontPt) || 16) * fontScale)) * 2) / 2;
        if (Array.isArray(obj.cells)) {
          obj.cells.forEach(rowArr => {
            if (!Array.isArray(rowArr)) return;
            rowArr.forEach(cell => {
              if (!cell || typeof cell !== 'object') return;
              if (cell.paddingMm !== undefined) {
                cell.paddingMm = r2(Math.max(0.6, Math.min(5, Number(cell.paddingMm) * Math.min(1.15, Math.max(0.65, sMin)))));
              }
              if (Array.isArray(cell.runs)) {
                cell.runs.forEach(rn => {
                  if (rn && rn.sizePt) {
                    rn.sizePt = Math.round(Math.max(6.5, Math.min(120, Number(rn.sizePt) * fontScale)) * 2) / 2;
                  }
                });
              }
            });
          });
        }
      }
    } else if (obj.type === 'text' && Math.abs(fontScale - 1) > 0.03) {
      obj.fontPt = Math.round(Math.max(5, Math.min(200, (Number(obj.fontPt) || 10) * fontScale)) * 2) / 2;
    } else if (obj.type === 'barcode') {
      obj.barHeightMm = r2(Math.max(2, (Number(obj.barHeightMm) || 7) * sy));
      if (Math.abs(fontScale - 1) > 0.03) {
        obj.humanPt = Math.round(Math.max(4, Math.min(48, (Number(obj.humanPt) || 6) * fontScale)) * 2) / 2;
      }
    }
  });
  return true;
}

/**
 * 一鍵依目前畫布上的表格／標籤大小自動排滿整張 A4（不論直印或橫印皆自動調整填滿且嚴格守在紙張安全邊界內不溢出），
 * 並可自動將系統商品（或已載入清單）連續遞補進同頁所有格位。
 */
function autoPackCanvasToFillSheet(opts = {}) {
  const {
    stretchFullBleed = false,
    bringInAllProducts = true,
    targetOrient = '',
    skipUndo = false,
    silent = false
  } = opts;
  const f2 = v => Math.floor((Number(v) || 0) * 100) / 100;
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;

  if (!(template.objects || []).length) {
    const curPH = Number(template.page?.pageHeight) || 210;
    const curPW = Number(template.page?.pageWidth) || 297;
    const usePortrait = targetOrient ? targetOrient === 'portrait' : curPH > curPW;
    applyShelfPreset(usePortrait ? 'shelf_small_p' : 'shelf_small', { silent: true, skipUndo });
    if (bringInAllProducts) {
      if (sysProducts.length > 0) loadSystemProductsAsRecords({ silent: true });
      else if (dbRecords.length <= 1) populateDemoMultiProductsForPacking();
    }
    renderCanvas();
    const scrollEl = $('bt-canvas-scroll');
    if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
    if (!silent) toast('ok', `⚡ 已自動套用滿版貨架卡（每頁 ${template.page.rows * template.page.cols} 張）並載入商品遞補！`);
    return;
  }

  if (!skipUndo) pushUndo();
  const p = template.page;
  const oldRows = Math.max(1, Number(p.rows) || 1);
  const oldCols = Math.max(1, Number(p.cols) || 1);
  const wasSingleSlot = (oldRows === 1 && oldCols === 1);

  // 先載入多商品遞補資料，確保條碼寬度與文字欄位依實際商品集精準計算不超框
  if (bringInAllProducts) {
    startCell = 1;
    if (dbRecords.length <= 1 || dbSourceLabel.startsWith('預設範例')) {
      if (sysProducts.length > 0) {
        loadSystemProductsAsRecords({ silent: true, skipRender: true });
      } else if (dbRecords.length <= 1) {
        populateDemoMultiProductsForPacking({ skipRender: true });
      }
    } else {
      if (recordSelectedSet.size <= 1) {
        dbRecords.forEach((_, i) => recordSelectedSet.add(i));
        bumpPackVersion();
      }
      const anyCopies = dbRecords.some((rec, i) => recordSelectedSet.has(i) && getRecordCopies(rec, i) > 0);
      if (!anyCopies && $('pr-copies-mode')) {
        $('pr-copies-mode').value = 'fixed';
        if ($('pr-copies-fixed')) $('pr-copies-fixed').value = '1';
      }
    }
  }

  const bbox = normalizeTemplateObjectsOrigin(true) || computeTemplateObjectsBounds();
  const hasTable = (template.objects || []).some(o => o.type === 'table');
  let cardW = r2(hasTable && bbox ? bbox.w : (wasSingleSlot && bbox ? bbox.w : (Number(p.labelWidth) || (bbox ? bbox.w : 100))));
  let cardH = r2(hasTable && bbox ? bbox.h : (wasSingleSlot && bbox ? bbox.h : (Number(p.labelHeight) || (bbox ? bbox.h : 30))));

  let pageW = Number(p.pageWidth) || 297;
  let pageH = Number(p.pageHeight) || 210;
  if (pageW < 130 && pageH < 130) {
    pageW = cardW > 102 ? 297 : 210;
    pageH = cardW > 102 ? 210 : 297;
  }
  if (targetOrient === 'landscape' && pageW < pageH) {
    [pageW, pageH] = [pageH, pageW];
  } else if (targetOrient === 'portrait' && pageW > pageH) {
    [pageW, pageH] = [pageH, pageW];
  }

  // 若為內建貨架小卡／大卡在直印與橫印之間切換且未要求強制均分拉滿，直接對齊最佳化直／橫滿版規格
  const tName = String(template.name || '');
  if (!stretchFullBleed && (template.objects || []).length === 1 && template.objects[0].type === 'table' && Number(template.objects[0].rows) === 1) {
    if (tName.startsWith('貨架小卡')) {
      const wantP = pageH > pageW;
      if (wantP && Math.abs(cardW - 130.7) < 1 && Math.abs(cardH - 27.8) < 1) {
        applyShelfPreset('shelf_small_p', { silent: true, skipUndo: true });
        const scrollEl = $('bt-canvas-scroll');
        if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
        if (!silent) toast('ok', '🔄 已切換為 A4 直印並自動排滿 20 張貨架小卡（10排×2欄）！');
        return;
      }
      if (!wantP && Math.abs(cardW - 100) < 1 && Math.abs(cardH - 28.7) < 1) {
        applyShelfPreset('shelf_small', { silent: true, skipUndo: true });
        const scrollEl = $('bt-canvas-scroll');
        if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
        if (!silent) toast('ok', '🔄 已切換為 A4 橫印並自動排滿 14 張貨架小卡（7排×2欄）！');
        return;
      }
    } else if (tName.startsWith('貨架大卡')) {
      const wantP = pageH > pageW;
      if (wantP && Math.abs(cardW - 130.7) < 1 && Math.abs(cardH - 40.0) < 1.2) {
        applyShelfPreset('shelf_large_p', { silent: true, skipUndo: true });
        const scrollEl = $('bt-canvas-scroll');
        if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
        if (!silent) toast('ok', '🔄 已切換為 A4 直印並自動排滿 14 張貨架大卡（7排×2欄）！');
        return;
      }
      if (!wantP && Math.abs(cardW - 100) < 1 && Math.abs(cardH - 41) < 1) {
        applyShelfPreset('shelf_large', { silent: true, skipUndo: true });
        const scrollEl = $('bt-canvas-scroll');
        if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
        if (!silent) toast('ok', '🔄 已切換為 A4 橫印並自動排滿 10 張貨架大卡（5排×2欄）！');
        return;
      }
    }
  }

  const hasTableOrRect = (template.objects || []).some(o => o.type === 'table' || o.type === 'rect');
  const gap = (!wasSingleSlot && p.gapHorz !== undefined) ? Math.max(0, Number(p.gapHorz) || 0) : (hasTableOrRect ? 0 : 2);
  // 預留 5mm 安全邊距並使用無條件捨去 (f2)，保證 cols*cardW 與 rows*cardH 100% 不超出紙張邊界
  const minMargin = 5.0;
  const usableW = f2(pageW - minMargin * 2);
  const usableH = f2(pageH - minMargin * 2);

  if (cardW > usableW) cardW = usableW;
  if (cardH > usableH) cardH = usableH;

  let cols = Math.max(1, Math.floor((usableW + gap + 0.005) / (cardW + gap)));
  if (cols === 1 && cardW >= 55 && cardW <= pageW * 0.68) {
    cardW = f2((usableW - gap) / 2);
    cols = 2;
  } else if (cols * cardW + (cols - 1) * gap < pageW * 0.76) {
    const nextCols = cols + 1;
    const fitNextW = f2((usableW - (nextCols - 1) * gap) / nextCols);
    if (fitNextW >= cardW * 0.91 && fitNextW >= 45) {
      cardW = fitNextW;
      cols = nextCols;
    }
  }

  let rows = Math.max(1, Math.floor((usableH + gap + 0.005) / (cardH + gap)));
  if (rows === 1 && cardH >= 20 && cardH <= pageH * 0.68) {
    cardH = f2((usableH - gap) / 2);
    rows = 2;
  } else if (rows * cardH + (rows - 1) * gap < pageH * 0.80) {
    const nextRows = rows + 1;
    const fitNextH = f2((usableH - (nextRows - 1) * gap) / nextRows);
    if (fitNextH >= cardH * 0.91 && fitNextH >= 14) {
      cardH = fitNextH;
      rows = nextRows;
    }
  }

  if (stretchFullBleed) {
    cardW = f2((usableW - (cols - 1) * gap) / cols);
    cardH = f2((usableH - (rows - 1) * gap) / rows);
  }

  // 最終雙重夾緊防護，確保總拼版寬高絕不超過 usableW × usableH
  if (cols * cardW + (cols - 1) * gap > usableW) {
    cardW = f2((usableW - (cols - 1) * gap) / cols);
  }
  if (rows * cardH + (rows - 1) * gap > usableH) {
    cardH = f2((usableH - (rows - 1) * gap) / rows);
  }

  scaleCardObjectsToSize(cardW, cardH, { scaleFonts: !stretchFullBleed });

  const usedW = cols * cardW + (cols - 1) * gap;
  const usedH = rows * cardH + (rows - 1) * gap;
  const ml = r2(Math.max(minMargin, (pageW - usedW) / 2));
  const mt = r2(Math.max(minMargin, (pageH - usedH) / 2));

  p.mediaType = 'continuous';
  p.pageWidth = pageW;
  p.pageHeight = pageH;
  p.heightMm = pageH;
  p.orientation = pageW >= pageH ? 'landscape' : 'portrait';
  p.cols = cols;
  p.rows = rows;
  p.labelWidth = cardW;
  p.labelHeight = cardH;
  p.gapHorz = gap;
  p.gapVert = gap;
  p.marginLeft = ml;
  p.marginRight = ml;
  p.marginTop = mt;
  p.marginBottom = mt;
  p.offsetX = 0;
  p.offsetY = 0;
  p.alignSheetCenter = true;

  if (wasSingleSlot) {
    p.duplicatePerRecord = false;
    if ($('pr-duplicate-per-rec')) $('pr-duplicate-per-rec').checked = false;
  }

  const wifiPreset = PRINTER_PRESETS.find(pr => pr.id === 'wifi_driver');
  if (wifiPreset) {
    template.printerName = wifiPreset.name;
    template.dpi = wifiPreset.dpi;
    template.printerLang = wifiPreset.lang;
  }
  if ($('pr-continuous-pack')) $('pr-continuous-pack').checked = true;

  curSheetIdx = 0;
  bumpPackVersion();
  zoomMode = 'fit';
  if (!opts.skipRender) {
    renderCanvas();
    const scrollEl = $('bt-canvas-scroll');
    if (scrollEl) {
      scrollEl.scrollTop = 0;
      scrollEl.scrollLeft = 0;
    }
  }
  if (!silent) {
    const orientTxt = pageW >= pageH ? '橫印' : '直印';
    toast('ok', `⚡ 已自動排滿 ${orientTxt}（${rows}排×${cols}欄＝每頁 ${rows * cols} 張，單格 ${cardW}×${cardH} mm）並讓商品依序遞補！`);
  }
}

function applyRightPaneGridRowsCols() {
  const p = template?.page;
  if (!p) return;
  const pageW = Number(p.pageWidth) || 297;
  const pageH = Number(p.pageHeight) || 210;
  if (pageW < 130 && pageH < 130) return;
  const rows = Math.max(1, Math.min(30, parseInt($('prop-grid-rows')?.value, 10) || Number(p.rows) || 1));
  const cols = Math.max(1, Math.min(10, parseInt($('prop-grid-cols')?.value, 10) || Number(p.cols) || 1));
  pushUndo();
  normalizeTemplateObjectsOrigin(true);
  const f2 = v => Math.floor((Number(v) || 0) * 100) / 100;
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  const hasTableOrRect = (template.objects || []).some(o => o.type === 'table' || o.type === 'rect');
  const gap = (Number(p.rows) > 1 || Number(p.cols) > 1) ? (Number(p.gapHorz) || 0) : (hasTableOrRect ? 0 : 2);
  const bbox = computeTemplateObjectsBounds();
  let lw = (Number(p.rows) === 1 && Number(p.cols) === 1 && bbox && (bbox.w < pageW * 0.85 || bbox.h < pageH * 0.85))
    ? r2(bbox.w)
    : (Number(p.labelWidth) || f2((pageW - 10) / cols));
  let lh = (Number(p.rows) === 1 && Number(p.cols) === 1 && bbox && (bbox.w < pageW * 0.85 || bbox.h < pageH * 0.85))
    ? r2(bbox.h)
    : (Number(p.labelHeight) || f2((pageH - 10) / rows));

  if (cols * lw + (cols - 1) * gap > pageW - 10) {
    lw = f2((pageW - 10 - (cols - 1) * gap) / cols);
  }
  if (rows * lh + (rows - 1) * gap > pageH - 10) {
    lh = f2((pageH - 10 - (rows - 1) * gap) / rows);
  }
  scaleCardObjectsToSize(lw, lh);
  const usedW = cols * lw + (cols - 1) * gap;
  const usedH = rows * lh + (rows - 1) * gap;
  const ml = r2(Math.max(5, (pageW - usedW) / 2));
  const mt = r2(Math.max(5, (pageH - usedH) / 2));
  p.rows = rows;
  p.cols = cols;
  p.labelWidth = lw;
  p.labelHeight = lh;
  p.gapHorz = gap;
  p.gapVert = gap;
  p.marginLeft = ml;
  p.marginRight = ml;
  p.marginTop = mt;
  p.marginBottom = mt;
  p.offsetX = 0;
  p.offsetY = 0;
  p.alignSheetCenter = true;
  if ($('pr-continuous-pack')) $('pr-continuous-pack').checked = true;
  if (rows * cols > 1 && (dbRecords.length <= 1 || dbSourceLabel.startsWith('預設範例'))) {
    if (sysProducts.length > 0) loadSystemProductsAsRecords({ silent: true, skipRender: true });
    else if (dbRecords.length <= 1) populateDemoMultiProductsForPacking({ skipRender: true });
  }
  zoomMode = 'fit';
  renderCanvas();
  const scrollEl = $('bt-canvas-scroll');
  if (scrollEl) { scrollEl.scrollTop = 0; scrollEl.scrollLeft = 0; }
  toast('ok', `📐 已調整為 ${rows}排 × ${cols}欄（每頁 ${rows * cols} 張，單格 ${lw}×${lh} mm）`);
}

function flipCurrentPageOrientation() {
  const p = template.page;
  const oldPW = Number(p.pageWidth) || 99;
  const oldPH = Number(p.pageHeight) || 15;
  const oldRows = Math.max(1, Number(p.rows) || 1);
  const oldCols = Math.max(1, Number(p.cols) || 1);
  const isLargeSheet = oldPW >= 130 || oldPH >= 130;
  const hasTable = (template.objects || []).some(o => o.type === 'table');

  // 若為 A4/A5/B5 多格排版或含表格價卡，切換直／橫印時保持卡片橫向閱讀並自動重新排滿整張紙（絕不把橫式價卡轉成細長直條）
  if (isLargeSheet && (oldRows * oldCols > 1 || hasTable)) {
    const nextOrient = oldPW >= oldPH ? 'portrait' : 'landscape';
    autoPackCanvasToFillSheet({
      stretchFullBleed: false,
      bringInAllProducts: oldRows * oldCols > 1 || (computeTemplateObjectsBounds()?.h || 999) < Math.max(oldPW, oldPH) * 0.5,
      targetOrient: nextOrient
    });
    return;
  }

  pushUndo();
  const oldLW = Number(p.labelWidth) || oldPW;
  const oldLH = Number(p.labelHeight) || oldPH;
  const oldML = Number(p.marginLeft) || 0;
  const oldMT = Number(p.marginTop) || 0;
  const oldGH = Number(p.gapHorz) || 0;
  const oldGV = Number(p.gapVert) || 0;

  p.pageWidth = oldPH;
  p.pageHeight = oldPW;
  p.labelWidth = oldLH;
  p.labelHeight = oldLW;
  p.rows = oldCols;
  p.cols = oldRows;
  p.marginLeft = oldMT;
  p.marginTop = oldML;
  if (oldRows > 1 || oldCols > 1) {
    p.gapHorz = oldGV;
    p.gapVert = oldGH || 3;
  }
  if ((template.objects || []).length) {
    scaleTemplateObjectsToFitLabel(p.labelWidth, p.labelHeight);
  }
  if (p.pageWidth >= 130 || p.pageHeight >= 130) {
    zoomMode = 'fit';
  }
  renderCanvas();
  const orient = p.pageWidth > p.pageHeight ? '橫印 (Landscape)' : '直印 (Portrait)';
  toast('ok', `🔄 已切換為 ${orient}（${p.pageWidth}×${p.pageHeight} mm）並自動調整版面比例`);
}

function scaleCurrentObjectsToPage() {
  if (!(template.objects || []).length) {
    return toast('err', '目前畫布尚無文字或條碼元件可放大');
  }
  pushUndo();
  const p = template.page;
  const cols = Math.max(1, Number(p.cols) || 1);
  const rows = Math.max(1, Number(p.rows) || 1);
  const targetW = Number(p.labelWidth) || ((Number(p.pageWidth) || 99) / cols);
  const targetH = Number(p.labelHeight) || ((Number(p.pageHeight) || 15) / rows);
  scaleCardObjectsToSize(targetW, targetH);
  renderCanvas();
  toast('ok', `🔍 已將元件等比縮放鋪滿單格（${targetW}×${targetH} mm）！誤觸可按 Ctrl+Z 復原`);
}

// 頁面設定與開新空白檔案對話框 (F2)
let pageSetupIsNewFile = false;

function syncPageSetupOrientButtons() {
  const pw = Number($('ps-pw')?.value) || 0;
  const ph = Number($('ps-ph')?.value) || 0;
  $('btn-ps-portrait')?.classList.toggle('active', ph >= pw);
  $('btn-ps-landscape')?.classList.toggle('active', pw > ph);
}

function setPageSetupOrientation(targetOrient) {
  const pw = Number($('ps-pw').value) || 210;
  const ph = Number($('ps-ph').value) || 297;
  const wantLandscape = targetOrient === 'landscape';
  if ((wantLandscape && pw < ph) || (!wantLandscape && pw > ph)) {
    const nextPW = ph;
    const nextPH = pw;
    let lw = Number($('ps-lw').value) || pw;
    let lh = Number($('ps-lh').value) || ph;
    const rows = Math.max(1, Number($('ps-rows').value) || 1);
    const cols = Math.max(1, Number($('ps-cols').value) || 1);
    const gap = Number($('ps-gaph').value) || 0;
    $('ps-pw').value = nextPW;
    $('ps-ph').value = nextPH;
    if ((nextPW >= 130 || nextPH >= 130) && (rows * cols > 1 || (!pageSetupIsNewFile && (template.objects || []).some(o => o.type === 'table')))) {
      if (lw > nextPW - 6) lw = Math.round((nextPW - 10) * 100) / 100;
      let nextCols = Math.max(1, Math.floor((nextPW - 6 + gap + 0.35) / (lw + gap)));
      if (nextCols === 1 && lw >= 55 && lw <= nextPW * 0.68) {
        lw = Math.round(((nextPW - 10 - gap) / 2) * 100) / 100;
        nextCols = 2;
      }
      const nextRows = Math.max(1, Math.floor((nextPH - 6 + gap + 0.35) / (lh + gap)));
      const usedW = nextCols * lw + (nextCols - 1) * gap;
      const usedH = nextRows * lh + (nextRows - 1) * gap;
      $('ps-lw').value = lw;
      $('ps-lh').value = lh;
      $('ps-cols').value = nextCols;
      $('ps-rows').value = nextRows;
      $('ps-ml').value = Math.max(0, Math.round(((nextPW - usedW) / 2) * 100) / 100);
      $('ps-mt').value = Math.max(0, Math.round(((nextPH - usedH) / 2) * 100) / 100);
    } else {
      const ml = Number($('ps-ml').value) || 0;
      const mt = Number($('ps-mt').value) || 0;
      $('ps-lw').value = lh;
      $('ps-lh').value = lw;
      $('ps-rows').value = cols;
      $('ps-cols').value = rows;
      $('ps-ml').value = mt;
      $('ps-mt').value = ml;
    }
    if (!pageSetupIsNewFile && (template.objects || []).length && $('ps-scale-objects')) {
      $('ps-scale-objects').checked = true;
    }
  }
  syncPageSetupOrientButtons();
}

function openPageSetupModal(opts = {}) {
  pageSetupIsNewFile = Boolean(opts && opts.isNewFile === true);
  populatePrinterPresetControls();
  const baseTpl = pageSetupIsNewFile ? createBlankTemplate() : template;
  const p = baseTpl.page;
  const pName = baseTpl.printerName || DEFAULT_PRINTER_NAME;
  const inferred = inferPrinterSpecFromName(pName, baseTpl.dpi || DEFAULT_PRINTER_DPI, baseTpl.printerLang || '');

  if ($('ps-modal-title')) {
    $('ps-modal-title').textContent = pageSetupIsNewFile
      ? '📄 開新檔案 — 選擇貼紙或 A4/A5 紙張規格（預設 TSC TTP-345）'
      : '頁面設定、A4/A5 一般文件與多廠牌印表機配置';
  }
  $('ps-new-mode-box')?.classList.toggle('hidden', !pageSetupIsNewFile);
  $('btn-ps-clear-objects')?.classList.toggle('hidden', pageSetupIsNewFile);
  if (pageSetupIsNewFile) {
    const blankRadio = document.querySelector('input[name="ps-new-mode"][value="blank"]');
    if (blankRadio) blankRadio.checked = true;
  }
  if ($('ps-scale-objects')) {
    $('ps-scale-objects').checked = false;
  }

  $('ps-printer').value = pName;
  $('ps-printer-preset').value = matchPresetIdByName(pName);
  $('ps-dpi').value = String(baseTpl.dpi || inferred.dpi || DEFAULT_PRINTER_DPI);
  $('ps-lang').value = baseTpl.printerLang || inferred.lang || DEFAULT_PRINTER_LANG;
  $('ps-media-type').value = p.mediaType || 'gap';
  $('ps-pw').value = p.pageWidth;
  $('ps-ph').value = p.pageHeight;
  $('ps-rows').value = p.rows || 1;
  $('ps-cols').value = p.cols || 1;
  $('ps-lw').value = p.labelWidth;
  $('ps-lh').value = p.labelHeight;
  $('ps-gaph').value = p.gapHorz ?? 0;
  $('ps-gapv').value = p.gapVert ?? 3;
  $('ps-ml').value = p.marginLeft ?? 0;
  $('ps-mt').value = p.marginTop ?? 0;
  $('ps-offx').value = p.offsetX ?? 0;
  $('ps-offy').value = p.offsetY ?? 0;
  $('ps-prompt-start').checked = p.promptStartCell !== false;
  syncPageSetupOrientButtons();
  $('modal-page-setup').classList.remove('hidden');
}

function openNewBlankFileWizard() {
  openPageSetupModal({ isNewFile: true });
}

function clearCurrentCanvas() {
  const hasContent = Boolean((template.objects && template.objects.length) || template.referencePreview);
  if (!hasContent) {
    toast('ok', '目前已經是空白畫布（可點「🧰 元件/欄位」新增文字或條碼）');
    return;
  }
  pushUndo();
  template.objects = [];
  template.referencePreview = '';
  clearAllSelection();
  $('modal-page-setup')?.classList.add('hidden');
  if (activeView !== 'design') {
    document.querySelector('[data-bt-view="design"]')?.click();
  }
  renderCanvas();
  toast('ok', '🧹 已清空畫布所有元件（保留紙張尺寸；若誤觸可點 ↩ 或按 Ctrl+Z 復原）');
}

if ($('btn-ps-portrait')) $('btn-ps-portrait').onclick = () => setPageSetupOrientation('portrait');
if ($('btn-ps-landscape')) $('btn-ps-landscape').onclick = () => setPageSetupOrientation('landscape');
$('ps-pw').oninput = syncPageSetupOrientButtons;
$('ps-ph').oninput = syncPageSetupOrientButtons;

$('ps-printer-preset').onchange = e => {
  const hit = PRINTER_PRESETS.find(p => p.id === e.target.value);
  if (hit) {
    $('ps-printer').value = hit.name;
    $('ps-dpi').value = String(hit.dpi);
    $('ps-lang').value = hit.lang;
  } else {
    $('ps-printer').focus();
  }
};
$('ps-printer').oninput = e => {
  $('ps-printer-preset').value = matchPresetIdByName(e.target.value);
  const spec = inferPrinterSpecFromName(e.target.value, Number($('ps-dpi').value), '');
  if (e.target.value.trim()) {
    $('ps-dpi').value = String(spec.dpi);
    $('ps-lang').value = spec.lang;
  }
};

const PAPER_PRESET_MAP = {
  '99x15_1x3':   { pw: 99.0,  ph: 15.0,  rows: 1, cols: 3, lw: 29.92, lh: 15.0,  gaph: 3.61, gapv: 3.0, ml: 0.99, mr: 1.04, mt: 0,    general: false },
  '100x15_1x3':  { pw: 100.0, ph: 15.0,  rows: 1, cols: 3, lw: 30.0,  lh: 15.0,  gaph: 2.49, gapv: 3.0, ml: 3.51, mr: 1.52, mt: 0,    general: false },
  '66x15_1x2':   { pw: 66.0,  ph: 15.0,  rows: 1, cols: 2, lw: 30.0,  lh: 15.0,  gaph: 3.0,  gapv: 3.0, ml: 1.5,  mr: 1.5,  mt: 0,    general: false },
  '71.3x50_1x1': { pw: 71.27, ph: 50.0,  rows: 1, cols: 1, lw: 70.0,  lh: 50.0,  gaph: 0,    gapv: 3.0, ml: 1.27, mr: 0,    mt: 0,    general: false },
  '100x80_1x1':  { pw: 100.0, ph: 80.0,  rows: 1, cols: 1, lw: 100.0, lh: 80.0,  gaph: 0,   gapv: 3.0, ml: 0,    mt: 0,    general: false },
  '40x30_1x1':   { pw: 40.0,  ph: 30.0,  rows: 1, cols: 1, lw: 40.0,  lh: 30.0,  gaph: 0,   gapv: 3.0, ml: 0,    mt: 0,    general: false },
  '50x30_1x1':   { pw: 50.0,  ph: 30.0,  rows: 1, cols: 1, lw: 50.0,  lh: 30.0,  gaph: 0,   gapv: 3.0, ml: 0,    mt: 0,    general: false },
  'a4_p_1x1':    { pw: 210.0, ph: 297.0, rows: 1, cols: 1, lw: 194.0, lh: 281.0, gaph: 0,   gapv: 0,   ml: 8.0,  mt: 8.0,  general: true },
  'a4_l_1x1':    { pw: 297.0, ph: 210.0, rows: 1, cols: 1, lw: 281.0, lh: 194.0, gaph: 0,   gapv: 0,   ml: 8.0,  mt: 8.0,  general: true },
  'a5_p_1x1':    { pw: 148.0, ph: 210.0, rows: 1, cols: 1, lw: 136.0, lh: 198.0, gaph: 0,   gapv: 0,   ml: 6.0,  mt: 6.0,  general: true },
  'a5_l_1x1':    { pw: 210.0, ph: 148.0, rows: 1, cols: 1, lw: 198.0, lh: 136.0, gaph: 0,   gapv: 0,   ml: 6.0,  mt: 6.0,  general: true },
  'b5_l_1x1':    { pw: 250.0, ph: 176.0, rows: 1, cols: 1, lw: 236.0, lh: 162.0, gaph: 0,   gapv: 0,   ml: 7.0,  mt: 7.0,  general: true },
  'a4_grid_2x5': { pw: 210.0, ph: 297.0, rows: 5, cols: 2, lw: 96.0,  lh: 54.0,  gaph: 6.0, gapv: 3.0, ml: 6.0,  mt: 7.5,  general: true },
  'a4_grid_3x7': { pw: 210.0, ph: 297.0, rows: 7, cols: 3, lw: 63.5,  lh: 38.1,  gaph: 2.5, gapv: 0,   ml: 7.2,  mt: 15.1, general: true },
  'a5_grid_2x4': { pw: 148.0, ph: 210.0, rows: 4, cols: 2, lw: 66.0,  lh: 47.0,  gaph: 6.0, gapv: 3.0, ml: 5.0,  mt: 6.5,  general: true }
};

function syncToolbarPaperSelect() {
  const sel = $('tb-paper-select');
  if (!sel || !template?.page) return;
  const p = template.page;
  const pw = Number(p.pageWidth) || 0;
  const ph = Number(p.pageHeight) || 0;
  const lw = Number(p.labelWidth) || 0;
  const lh = Number(p.labelHeight) || 0;
  const rows = Math.max(1, Number(p.rows) || 1);
  const cols = Math.max(1, Number(p.cols) || 1);
  const customOpt = sel.querySelector('option[value="__custom__"]');
  if (Math.abs(pw - 297) < 0.5 && Math.abs(ph - 210) < 0.5 && cols === 2 && (rows === 7 || rows === 6) && Math.abs(lw - 130.7) < 0.5 && Math.abs(lh - 27.8) < 0.5) {
    sel.value = 'shelf_small';
    if (customOpt) customOpt.textContent = '📐 自訂／貨架卡排版…';
    return;
  }
  if (Math.abs(pw - 210) < 0.5 && Math.abs(ph - 297) < 0.5 && cols === 2 && rows === 10 && Math.abs(lw - 100) < 0.5 && Math.abs(lh - 28.7) < 0.5) {
    sel.value = 'shelf_small_p';
    if (customOpt) customOpt.textContent = '📐 自訂／貨架卡排版…';
    return;
  }
  if (Math.abs(pw - 297) < 0.5 && Math.abs(ph - 210) < 0.5 && cols === 2 && (rows === 5 || rows === 4) && Math.abs(lw - 130.7) < 0.5 && Math.abs(lh - 40.75) < 0.5) {
    sel.value = 'shelf_large';
    if (customOpt) customOpt.textContent = '📐 自訂／貨架卡排版…';
    return;
  }
  if (Math.abs(pw - 210) < 0.5 && Math.abs(ph - 297) < 0.5 && cols === 2 && rows === 7 && Math.abs(lw - 100) < 0.5 && Math.abs(lh - 41) < 0.5) {
    sel.value = 'shelf_large_p';
    if (customOpt) customOpt.textContent = '📐 自訂／貨架卡排版…';
    return;
  }
  const hit = Object.entries(PAPER_PRESET_MAP).find(([, spec]) =>
    Math.abs(spec.pw - pw) < 0.3 && Math.abs(spec.ph - ph) < 0.3 && spec.rows === rows && spec.cols === cols
      && Math.abs(spec.lw - lw) < 0.6 && Math.abs(spec.lh - lh) < 0.6
  );
  if (hit) {
    sel.value = hit[0];
    if (customOpt) customOpt.textContent = '📐 自訂／貨架卡排版…';
  } else {
    sel.value = '__custom__';
    const orientShort = pw >= ph ? '橫' : '直';
    if (customOpt) customOpt.textContent = `📐 自訂 ${orientShort} ${rows}×${cols} (${p.labelWidth}×${p.labelHeight})`;
  }
}

function selectGeneralDriverPrinterInPageSetup() {
  const wifiPreset = PRINTER_PRESETS.find(p => p.id === 'wifi_driver');
  if (wifiPreset) {
    $('ps-printer-preset').value = wifiPreset.id;
    $('ps-printer').value = wifiPreset.name;
    $('ps-dpi').value = String(wifiPreset.dpi);
    $('ps-lang').value = wifiPreset.lang;
  }
  if (!pageSetupIsNewFile && (template.objects || []).length && $('ps-scale-objects')) {
    $('ps-scale-objects').checked = true;
  }
}

if ($('tb-paper-select')) {
  $('tb-paper-select').onchange = e => {
    const key = e.target.value;
    if (key === '__custom__') {
      syncToolbarPaperSelect();
      openPageSetupModal();
      return;
    }
    if (key === 'shelf_small' || key === 'shelf_small_p' || key === 'shelf_large' || key === 'shelf_large_p') {
      applyShelfPreset(key);
      return;
    }
    const spec = PAPER_PRESET_MAP[key];
    if (!spec) return;

    // 若使用者畫布上已有貨架價卡表格或多格排版，且從下拉選單點選「📄 A4 直印 / A4 橫印」，自動將該表格排滿 A4 直印／橫印不浪費紙張
    const curRows = Math.max(1, Number(template.page?.rows) || 1);
    const curCols = Math.max(1, Number(template.page?.cols) || 1);
    const bbox = computeTemplateObjectsBounds();
    const hasPriceCardTable = (template.objects || []).some(o => o.type === 'table') && bbox && bbox.h <= 115;
    if ((key === 'a4_p_1x1' || key === 'a4_l_1x1') && (curRows * curCols > 1 || hasPriceCardTable)) {
      autoPackCanvasToFillSheet({
        stretchFullBleed: false,
        bringInAllProducts: true,
        targetOrient: key === 'a4_p_1x1' ? 'portrait' : 'landscape'
      });
      return;
    }

    pushUndo();
    const p = template.page;
    p.pageWidth = spec.pw; p.pageHeight = spec.ph;
    p.rows = spec.rows; p.cols = spec.cols;
    p.labelWidth = spec.lw; p.labelHeight = spec.lh;
    p.gapHorz = spec.gaph; p.gapVert = spec.gapv;
    p.marginLeft = spec.ml; p.marginTop = spec.mt;
    if (spec.general) {
      const wifiPreset = PRINTER_PRESETS.find(pr => pr.id === 'wifi_driver');
      if (wifiPreset) {
        template.printerName = wifiPreset.name;
        template.dpi = wifiPreset.dpi;
        template.printerLang = wifiPreset.lang;
      }
      if ((template.objects || []).length) scaleCardObjectsToSize(p.labelWidth, p.labelHeight);
      if (spec.rows * spec.cols > 1 && (dbRecords.length <= 1 || dbSourceLabel.startsWith('預設範例'))) {
        if (sysProducts.length > 0) loadSystemProductsAsRecords({ silent: true, skipRender: true });
        else if (dbRecords.length <= 1) populateDemoMultiProductsForPacking({ skipRender: true });
      }
    }
    zoomMode = 'fit';
    renderCanvas();
    toast('ok', `已切換紙張為 ${e.target.options[e.target.selectedIndex]?.text || key}`);
  };
}

document.querySelectorAll('[data-ps-preset]').forEach(btn => btn.onclick = () => {
  const k = btn.dataset.psPreset;
  const spec = PAPER_PRESET_MAP[k];
  if (!spec) return;
  $('ps-pw').value = spec.pw; $('ps-ph').value = spec.ph;
  $('ps-rows').value = spec.rows; $('ps-cols').value = spec.cols;
  $('ps-lw').value = spec.lw; $('ps-lh').value = spec.lh;
  $('ps-gaph').value = spec.gaph; $('ps-gapv').value = spec.gapv;
  $('ps-ml').value = spec.ml; $('ps-mt').value = spec.mt;
  if (spec.general) selectGeneralDriverPrinterInPageSetup();
  syncPageSetupOrientButtons();
});

let pendingShelfCutline = false;
if ($('btn-ps-shelf-calc')) {
  $('btn-ps-shelf-calc').onclick = () => {
    const base = $('ps-shelf-base')?.value || 'a4_p';
    const sizes = { a4_p: [210, 297], a4_l: [297, 210], a5_p: [148, 210], a5_l: [210, 148] };
    const [pw, ph] = sizes[base] || [210, 297];
    const lw = Math.max(10, Number($('ps-shelf-w')?.value) || 90);
    const lh = Math.max(10, Number($('ps-shelf-h')?.value) || 38);
    const gap = Math.max(0, Number($('ps-shelf-gap')?.value) || 2);
    const minMargin = 3.5;
    const cols = Math.max(1, Math.floor((pw - minMargin * 2 + gap + 0.35) / (lw + gap)));
    const rows = Math.max(1, Math.floor((ph - minMargin * 2 + gap + 0.35) / (lh + gap)));
    const usedW = cols * lw + (cols - 1) * gap;
    const usedH = rows * lh + (rows - 1) * gap;
    const ml = Math.max(0, Math.round(((pw - usedW) / 2) * 100) / 100);
    const mt = Math.max(0, Math.round(((ph - usedH) / 2) * 100) / 100);
    if (usedW > pw || usedH > ph) {
      if ($('ps-shelf-result')) $('ps-shelf-result').textContent = '⚠ 單格超過紙張尺寸，請改橫印或調小';
      pendingShelfCutline = false;
      return;
    }
    $('ps-pw').value = pw; $('ps-ph').value = ph;
    $('ps-rows').value = rows; $('ps-cols').value = cols;
    $('ps-lw').value = lw; $('ps-lh').value = lh;
    $('ps-gaph').value = gap; $('ps-gapv').value = gap;
    $('ps-ml').value = ml; $('ps-mt').value = mt;
    selectGeneralDriverPrinterInPageSetup();
    syncPageSetupOrientButtons();
    pendingShelfCutline = Boolean($('ps-shelf-cutline')?.checked);
    if ($('ps-shelf-result')) {
      $('ps-shelf-result').textContent = `✓ 可排 ${cols}欄 × ${rows}列 = ${cols * rows}張/頁（置中邊距 ${ml} / ${mt} mm）`;
    }
  };
}

$('btn-apply-page-setup').onclick = () => {
  pushUndo();
  let newMode = 'blank';
  if (pageSetupIsNewFile) {
    newMode = document.querySelector('input[name="ps-new-mode"]:checked')?.value || 'blank';
    template = newMode === 'starter' ? createStarterTemplate() : createBlankTemplate();
    clearAllSelection();
  }
  template.printerName = $('ps-printer').value.trim() || DEFAULT_PRINTER_NAME;
  template.dpi = Number($('ps-dpi').value) || DEFAULT_PRINTER_DPI;
  template.printerLang = $('ps-lang').value || DEFAULT_PRINTER_LANG;
  const p = template.page;
  p.mediaType = $('ps-media-type').value || 'gap';
  p.pageWidth = Number($('ps-pw').value) || 99;
  p.pageHeight = Number($('ps-ph').value) || 15;
  p.rows = Math.max(1, Number($('ps-rows').value) || 1);
  p.cols = Math.max(1, Number($('ps-cols').value) || 1);
  p.labelWidth = Number($('ps-lw').value) || (p.pageWidth / p.cols);
  p.labelHeight = Number($('ps-lh').value) || (p.pageHeight / p.rows);
  p.gapHorz = Number($('ps-gaph').value) || 0;
  p.gapVert = Number($('ps-gapv').value) ?? 3;
  p.marginLeft = Number($('ps-ml').value) || 0;
  p.marginTop = Number($('ps-mt').value) || 0;
  p.offsetX = Number($('ps-offx').value) || 0;
  p.offsetY = Number($('ps-offy').value) || 0;
  p.promptStartCell = $('ps-prompt-start').checked;

  const shouldScale = Boolean($('ps-scale-objects')?.checked)
    || (pageSetupIsNewFile && newMode === 'starter' && (p.labelWidth >= 45 || p.labelHeight >= 30));
  if (shouldScale && (template.objects || []).length) {
    scaleCardObjectsToSize(p.labelWidth, p.labelHeight);
  }
  if (pendingShelfCutline) {
    pendingShelfCutline = false;
    template.objects = template.objects || [];
    const cutId = 'obj_cutline_frame';
    const existing = template.objects.find(o => o.id === cutId);
    const frame = {
      id: cutId, type: 'rect', name: '裁切虛線框',
      x: 0, y: 0, w: p.labelWidth, h: p.labelHeight,
      strokeMm: 0.25, strokeStyle: 'dashed', strokeColor: '#64748b', radiusMm: 0, filled: false, fillColor: '#f1f5f9'
    };
    if (existing) Object.assign(existing, frame);
    else template.objects.unshift(frame);
  }
  if (p.pageWidth >= 130 || p.pageHeight >= 130) {
    zoomMode = 'fit';
  }

  const wasNew = pageSetupIsNewFile;
  pageSetupIsNewFile = false;
  $('modal-page-setup').classList.add('hidden');
  if (wasNew && activeView !== 'design') {
    document.querySelector('[data-bt-view="design"]')?.click();
  }
  renderCanvas();
  if (wasNew) {
    toast('ok', `📄 已建立「${template.name}」（${p.pageWidth}×${p.pageHeight} mm）！誤觸可點 ↩ 或 Ctrl+Z 復原`);
  } else if (shouldScale) {
    toast('ok', `📐 已切換至 ${p.pageWidth}×${p.pageHeight} mm 並自動對齊單格元件尺寸！`);
  }
};

// 整併分組後工具列下拉選單控制器（檔案 / 版面與套板 / 工具 / 對齊樣式）
function closeAllToolbarDropdowns() {
  document.querySelectorAll('[data-tb-dd]').forEach(btn => {
    btn.classList.remove('active');
    const menu = $(btn.dataset.tbDd);
    if (menu) menu.classList.add('hidden');
  });
}
function closeMoreMenu() {
  closeAllToolbarDropdowns();
}

document.querySelectorAll('[data-tb-dd]').forEach(btn => {
  const menuId = btn.dataset.tbDd;
  const menu = $(menuId);
  if (!menu) return;
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const opening = menu.classList.contains('hidden');
    closeAllToolbarDropdowns();
    if (!opening) return;
    const r = btn.getBoundingClientRect();
    const menuW = 224;
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.left));
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.classList.remove('hidden');
    btn.classList.add('active');
  });
  menu.addEventListener('click', e => {
    const item = e.target.closest?.('.bt-more-item');
    if (item && item.id !== 'tb-resize-mode-toggle' && item.id !== 'tb-lock-page-toggle') {
      closeAllToolbarDropdowns();
    }
  });
});
document.addEventListener('click', e => {
  if (!e.target.closest?.('.bt-more-popover') && !e.target.closest?.('[data-tb-dd]')) {
    closeAllToolbarDropdowns();
  }
});

if ($('tb-new-blank')) $('tb-new-blank').onclick = openNewBlankFileWizard;
if ($('tb-clear-canvas')) $('tb-clear-canvas').onclick = clearCurrentCanvas;
if ($('btn-ps-clear-objects')) $('btn-ps-clear-objects').onclick = clearCurrentCanvas;
if ($('tb-flip-orient')) $('tb-flip-orient').onclick = flipCurrentPageOrientation;
if ($('tb-scale-fit')) $('tb-scale-fit').onclick = scaleCurrentObjectsToPage;
if ($('tb-auto-pack-page')) $('tb-auto-pack-page').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: false, bringInAllProducts: true });
if ($('btn-nudge-auto-pack')) $('btn-nudge-auto-pack').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: false, bringInAllProducts: true });
if ($('btn-nudge-stretch-fill')) $('btn-nudge-stretch-fill').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: true, bringInAllProducts: true });
if ($('btn-nudge-pick-prods')) $('btn-nudge-pick-prods').onclick = openQuickShelfModal;
if ($('bt-float-pack-btn')) $('bt-float-pack-btn').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: false, bringInAllProducts: true });
if ($('btn-prop-pack-max')) $('btn-prop-pack-max').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: false, bringInAllProducts: true });
if ($('btn-prop-fill-sheet')) $('btn-prop-fill-sheet').onclick = () => autoPackCanvasToFillSheet({ stretchFullBleed: true, bringInAllProducts: true });
if ($('prop-grid-rows')) $('prop-grid-rows').onchange = applyRightPaneGridRowsCols;
if ($('prop-grid-cols')) $('prop-grid-cols').onchange = applyRightPaneGridRowsCols;
$('tb-open-btw').onclick = () => $('btw-file-input').click();
$('lib-import-btw-btn').onclick = () => $('btw-file-input').click();
$('btw-file-input').onchange = e => { handleBtwFileImport(e.target.files?.[0]); e.target.value = ''; };

$('tb-save-cloud').onclick = saveTemplateToCloud;
$('menu-cloud-lib').onclick = () => { renderCloudLibraryModal(); $('modal-cloud-lib').classList.remove('hidden'); };
$('menu-export-json').onclick = () => {
  closeMoreMenu();
  const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${template.name || 'label-template'}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};

$('tb-page-setup').onclick = openPageSetupModal;
$('tb-db-setup').onclick = () => { renderDbPreviewTable(); $('modal-db-setup').classList.remove('hidden'); };
$('btn-open-records-modal').onclick = openPrintDialog;
$('tb-print-dlg').onclick = openPrintDialog;
$('btn-open-prop-modal').onclick = openObjectPropsModal;
$('menu-reprint').onclick = () => { closeMoreMenu(); renderReprintModal(); $('modal-reprint').classList.remove('hidden'); };

$('menu-connect-usb').onclick = async () => {
  closeMoreMenu();
  try {
    const name = await connectWebUSBPrinter();
    $('bt-usb-badge').textContent = `USB: ${name}`;
    $('bt-usb-badge').classList.remove('hidden');
    const hintLang = getConnectedUSBVendorLangHint();
    if (hintLang && template.printerLang !== hintLang) {
      template.printerLang = hintLang;
    }
    toast('ok', `已成功連線 USB 標籤機：${name}${hintLang ? `（自動對齊 ${hintLang} 指令集）` : ''}`);
  } catch (err) {
    toast('err', err?.message || String(err));
  }
};
if ($('menu-toggle-relay-host')) $('menu-toggle-relay-host').onclick = () => { closeMoreMenu(); toggleRelayHostMode(); };

// 資料庫精靈按鈕
$('db-pick-xlsx-btn').onclick = () => $('xlsx-file-input').click();
$('xlsx-file-input').onchange = e => { handleExcelUpload(e.target.files?.[0]); e.target.value = ''; };
$('db-sheet-select').onchange = rebuildFromWorkbook;
$('db-join-sheet-select').onchange = rebuildFromWorkbook;
$('db-filter-print-gt0').onchange = rebuildFromWorkbook;
$('db-filter-status-empty').onchange = rebuildFromWorkbook;

function extractProductShelfFields(p, metaMapOpt) {
  const ext = getProductExtMeta(p, metaMapOpt);
  const rawName = String(p?.name || '').trim();
  const extWeight = String(ext.weight ?? p?.weight ?? p?.spec ?? '').trim();
  const extUnit = String(ext.unit ?? p?.unit ?? '').trim();
  const extVeget = String(ext.veget ?? p?.veget ?? '全素').trim() || '全素';
  const extValidDate = String(ext.validDate ?? p?.validDate ?? p?.valid_date ?? '').trim();
  const extNote = String(ext.note ?? p?.note ?? '').trim();
  const extPrint = Math.max(1, Number(ext.print ?? p?.print) || 1);
  const sup = String(p?.supplier || ext.supplier || '').trim();
  const cacheKey = p && p.id
    ? `${p.id}\x00${rawName}\x00${extWeight}\x00${extUnit}\x00${extVeget}\x00${extValidDate}\x00${extNote}\x00${extPrint}\x00${sup}`
    : '';
  if (cacheKey) {
    const cached = SYS_PRODUCT_SHELF_TABLE.get(cacheKey);
    if (cached) return cached;
  }
  let cleanName = rawName;
  let weight = extWeight;
  if (!weight) {
    const m = rawName.match(/[（(]\s*(\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cc|公克|公斤|毫升|台斤|兩|入|粒|包|盒|罐|瓶)[^）)]*)\s*[）)]\s*$/i);
    if (m) {
      weight = m[1].trim();
      cleanName = rawName.slice(0, m.index).trim() || rawName;
    }
  } else {
    const m = rawName.match(/[（(]\s*(\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cc|公克|公斤|毫升|台斤|兩|入|粒|包|盒|罐|瓶)[^）)]*)\s*[）)]\s*$/i);
    if (m) cleanName = rawName.slice(0, m.index).trim() || rawName;
  }
  const company = ext.company !== undefined && String(ext.company).trim() !== ''
    ? String(ext.company).trim()
    : ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '');
  const result = {
    rawName,
    cleanName,
    weight,
    unit: extUnit,
    veget: extVeget,
    validDate: extValidDate,
    note: extNote,
    print: extPrint,
    supplier: sup,
    company
  };
  if (cacheKey) {
    if (SYS_PRODUCT_SHELF_TABLE.size >= 4096) SYS_PRODUCT_SHELF_TABLE.clear();
    SYS_PRODUCT_SHELF_TABLE.set(cacheKey, result);
  }
  return result;
}

function isSystemProductsSourceLabel(lbl) {
  return typeof lbl === 'string' && (lbl.startsWith('智慧核商品總表') || lbl.startsWith('智慧核產品總表'));
}

function loadSystemProductsAsRecords(opts = {}) {
  const silent = Boolean(opts && opts.silent === true);
  const skipRender = Boolean(opts && opts.skipRender === true);
  const preserveSelection = Boolean(opts && opts.preserveSelection === true);
  const allowEmpty = Boolean(opts && opts.allowEmpty === true);
  if (!sysProducts.length) {
    if (allowEmpty || isSystemProductsSourceLabel(dbSourceLabel)) {
      startCell = 1;
      recordCopiesOverride.clear();
      setActiveRecords('智慧核商品總表 (0 筆)', [], { skipRender });
      if (allowEmpty) return true;
    }
    if (!silent) toast('err', '目前雲端商品庫尚無資料，請先至「進銷存管理 → 庫存」新增或匯入商品');
    return false;
  }
  const prevRecIdx = curRecIdx;
  const prevSheetIdx = curSheetIdx;
  const hasTable = (template?.objects || []).some(o => o.type === 'table');
  const metaMap = loadProductLabelMetaMap();
  const rows = sysProducts.map(p => {
    const f = extractProductShelfFields(p, metaMap);
    const useName = hasTable ? f.cleanName : f.rawName;
    return {
      company: f.company,
      supplier: f.supplier,
      product_name: useName,
      barcode: p.barcode || '',
      price: normalizeCellValue(p.price ?? ''),
      weight: f.weight,
      unit: f.unit,
      veget: f.veget,
      valid_date: f.validDate,
      note: f.note,
      category: p.category || '',
      cost: normalizeCellValue(p.cost ?? 0),
      stock: normalizeCellValue(p.stock ?? 0),
      lowStock: normalizeCellValue(p.lowStock ?? 5),
      active: p.active === false ? '停用' : '啟用',
      print: f.print
    };
  });
  if (!preserveSelection) {
    startCell = 1;
    recordCopiesOverride.clear();
  }
  setActiveRecords(`智慧核商品總表 (${rows.length} 筆)`, rows, { skipRender: true });
  if (preserveSelection) {
    curRecIdx = Math.max(0, Math.min(dbRecords.length - 1, prevRecIdx));
    curSheetIdx = Math.max(0, prevSheetIdx);
  }
  if (!skipRender) {
    renderCanvas();
    if (activeView === 'preview') renderBackingPreviewView();
  }
  if (!silent) toast('ok', `已連線智慧核商品總表，共 ${rows.length} 項商品`);
  return true;
}

function populateDemoMultiProductsForPacking(opts = {}) {
  const skipRender = Boolean(opts && opts.skipRender === true);
  const demoItems = [
    { product_name: '有機無糖濃豆漿', weight: '900ml', unit: '瓶', veget: '全素', price: '75', barcode: '471000100001' },
    { product_name: '埔里百香果味風味凍禮盒', weight: '1000g', unit: '盒', veget: '全素', price: '180', barcode: '471000100002' },
    { product_name: '古法純釀黑豆壺底油', weight: '420ml', unit: '瓶', veget: '全素', price: '165', barcode: '471000100003' },
    { product_name: '手工香椿椒鹽脆餅', weight: '240g', unit: '袋', veget: '全素', price: '95', barcode: '471000100004' },
    { product_name: '御品猴頭菇排', weight: '600g', unit: '包', veget: '蛋素', price: '260', barcode: '471000100005' },
    { product_name: '黃金亞麻仁大燕麥片', weight: '500g', unit: '罐', veget: '全素', price: '135', barcode: '471000100006' },
    { product_name: '低溫烘焙黑芝麻粉', weight: '450g', unit: '袋', veget: '全素', price: '150', barcode: '471000100007' },
    { product_name: '山藥薏仁杏仁精力湯', weight: '600g', unit: '罐', veget: '奶素', price: '220', barcode: '471000100008' },
    { product_name: '非基改腐竹豆包', weight: '300g', unit: '包', veget: '全素', price: '110', barcode: '471000100009' },
    { product_name: '海苔素肉鬆', weight: '250g', unit: '罐', veget: '全素', price: '140', barcode: '471000100010' }
  ].map(it => ({
    company: '',
    supplier: '崇元嚴選',
    product_name: it.product_name,
    barcode: it.barcode,
    price: it.price,
    weight: it.weight,
    unit: it.unit,
    veget: it.veget,
    valid_date: '',
    note: '',
    category: '一般類',
    print: 1
  }));
  startCell = 1;
  recordCopiesOverride.clear();
  setActiveRecords(`預設多品遞補預覽 (${demoItems.length} 項)`, demoItems, { skipRender });
}

$('db-connect-products-btn').onclick = () => loadSystemProductsAsRecords();
$('btn-load-sys-products').onclick = () => loadSystemProductsAsRecords();

$('db-connect-batches-btn').onclick = () => {
  const validBatches = sysBatches.filter(b => !b.isVoid);
  if (!validBatches.length) return toast('err', '目前尚無進貨入庫紀錄');
  const rows = validBatches.slice(0, 100).map(b => {
    const prod = sysProducts.find(p => p.id === b.productId);
    return {
      porduct_name: b.productName || '',
      barcode: prod?.barcode || '',
      price: normalizeCellValue(prod?.price ?? ''),
      valid_date: '',
      supplier: b.supplier || '',
      receiptNo: b.receiptNo || '',
      status: b.printStatus || '',
      print: Math.max(1, Number(b.qty) || 1)
    };
  });
  setActiveRecords(`最近進貨明細 (${rows.length} 筆)`, rows);
  toast('ok', `已載入最近 ${rows.length} 筆進貨入庫明細`);
};

// 列印對話框互動
$('pr-printer-preset').onchange = e => {
  const hit = PRINTER_PRESETS.find(p => p.id === e.target.value);
  if (hit) {
    $('pr-printer').value = hit.name;
    $('pr-dpi').value = String(hit.dpi);
    $('pr-lang').value = hit.lang;
  } else {
    $('pr-printer').focus();
  }
};
$('pr-printer').oninput = e => {
  $('pr-printer-preset').value = matchPresetIdByName(e.target.value);
  const spec = inferPrinterSpecFromName(e.target.value, Number($('pr-dpi').value), '');
  if (e.target.value.trim()) {
    $('pr-dpi').value = String(spec.dpi);
    $('pr-lang').value = spec.lang;
  }
};
if ($('pr-wifi-url')) $('pr-wifi-url').oninput = syncWifiHttpButtonUI;
$('pr-copies-mode').onchange = () => { bumpPackVersion(); syncCopiesModeUI(); renderPrintRecordsTable(); updatePrintPackSummary(); if (activeView === 'design') renderCanvas(); };
$('pr-copies-field').onchange = () => { bumpPackVersion(); renderPrintRecordsTable(); updatePrintPackSummary(); if (activeView === 'design') renderCanvas(); };
$('pr-copies-fixed').oninput = () => { bumpPackVersion(); renderPrintRecordsTable(); updatePrintPackSummary(); if (activeView === 'design') renderCanvas(); };
$('pr-serial-count').oninput = () => { bumpPackVersion(); updatePrintPackSummary(); };
$('pr-range-input').oninput = () => { bumpPackVersion(); updatePrintPackSummary(); };
$('pr-search-rec').oninput = renderPrintRecordsTable;
$('pr-continuous-pack').onchange = () => { bumpPackVersion(); updatePrintPackSummary(); if (activeView === 'design') renderCanvas(); };
if ($('pr-duplicate-per-rec')) {
  $('pr-duplicate-per-rec').onchange = e => {
    if (template?.page) template.page.duplicatePerRecord = e.target.checked;
    bumpPackVersion();
    updatePrintPackSummary();
    if (activeView === 'design') renderCanvas();
  };
}
if ($('pr-align-center')) {
  $('pr-align-center').onchange = e => {
    if (template?.page) template.page.alignSheetCenter = e.target.checked;
  };
}
if ($('pr-cut-line')) {
  $('pr-cut-line').onchange = e => {
    if (template?.page) template.page.cutLineStyle = e.target.value;
  };
}
$('pr-check-all').onchange = e => {
  const checked = Boolean(e.target.checked);
  const tb = $('pr-records-tbody');
  const visibleChks = tb ? tb.querySelectorAll('input[data-pr-chk]') : [];
  if (visibleChks.length && ($('pr-search-rec')?.value || '').trim()) {
    visibleChks.forEach(chk => {
      chk.checked = checked;
      const idx = Number(chk.dataset.prChk);
      if (checked) recordSelectedSet.add(idx);
      else recordSelectedSet.delete(idx);
    });
  } else {
    if (checked) dbRecords.forEach((_, i) => recordSelectedSet.add(i));
    else recordSelectedSet.clear();
    visibleChks.forEach(chk => { chk.checked = checked; });
  }
  bumpPackVersion();
  updatePrintPackSummary();
  if (activeView === 'design') renderCanvas();
};
$('pr-round-3x-btn').onclick = () => {
  dbRecords.forEach((rec, i) => {
    if (!recordSelectedSet.has(i)) return;
    const c = getRecordCopies(rec, i);
    if (c > 0) recordCopiesOverride.set(i, Math.ceil(c / 3) * 3);
  });
  bumpPackVersion();
  renderPrintRecordsTable();
  updatePrintPackSummary();
  if (activeView === 'design') renderCanvas();
};

$('btn-pr-preview').onclick = () => {
  $('modal-print').classList.add('hidden');
  document.querySelector('[data-bt-view="preview"]').click();
};
$('preview-print-now-btn').onclick = openPrintDialog;
if ($('btn-bottom-quick-print')) $('btn-bottom-quick-print').onclick = openPrintDialog;
$('btn-pr-browser').onclick = executeBrowserPrint;
$('btn-pr-webusb').onclick = executeWebUSBPrint;
if ($('btn-pr-wifi-http')) $('btn-pr-wifi-http').onclick = executeWifiHttpPrint;
if ($('btn-pr-relay')) $('btn-pr-relay').onclick = executeRelayQueuePrint;
$('btn-pr-download-tspl').onclick = async () => {
  const pack = buildPhysicalRows();
  if (!pack.totalStickers) return toast('err', '目前沒有列印張數 > 0 的商品');
  syncPrintModalSettingsToTemplate();
  saveLocalDraft();
  const lang = String(template.printerLang || DEFAULT_PRINTER_LANG).toUpperCase();
  const ext = lang === 'ZPL' ? 'zpl' : lang === 'TSPL' ? 'tspl' : 'prn';
  await preloadTemplateImages(template);
  let blob;
  if (lang === 'ESCPOS') {
    const chunks = pack.rows.map(r => buildESCPOSRowPayload(template, r, resolveObjectValue));
    blob = new Blob(chunks, { type: 'application/octet-stream' });
  } else {
    const txt = generateReadableTSPL2(template, pack.rows, resolveObjectValue);
    blob = new Blob([txt], { type: 'text/plain;charset=utf-8;' });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${template.name || 'labels'}_${getTaipeiDateISO()}.${ext}`;
  a.click();
  URL.revokeObjectURL(a.href);
  await recordPrintJob('tspl', pack);
};

// 關閉對話框與原版鍵盤快捷鍵 (Alt+N / Ctrl+O / Ctrl+S / Ctrl+D / Ctrl+P / Ctrl+Z / 方向鍵 0.1mm 微調)
document.querySelectorAll('[data-close-modal]').forEach(b => b.onclick = () => {
  if (b.dataset.closeModal === 'modal-page-setup') pageSetupIsNewFile = false;
  $(b.dataset.closeModal)?.classList.add('hidden');
});

window.addEventListener('keydown', e => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  if (e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); openNewBlankFileWizard(); return; }
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btw-file-input').click(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveTemplateToCloud(); return; }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); renderDbPreviewTable(); $('modal-db-setup').classList.remove('hidden'); return; }
  if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); openPrintDialog(); return; }
  if (mod && !inInput && e.key.toLowerCase() === 'z') { e.preventDefault(); $('tb-undo').click(); return; }
  if (mod && !inInput && e.key.toLowerCase() === 'y') { e.preventDefault(); $('tb-redo').click(); return; }

  if (e.key === 'Escape') {
    const openModals = Array.from(document.querySelectorAll('.bt-modal-backdrop:not(.hidden)'));
    pageSetupIsNewFile = false;
    closeMoreMenu();
    closeMobileDrawers();
    openModals.forEach(m => m.classList.add('hidden'));
    if (!openModals.length && !inInput && (selectedObjId || selectedObjIds.size || activeTableCell || tableCellRange)) {
      clearAllSelection();
      renderCanvas();
    }
    return;
  }
  if (!inInput && (e.key === 'Delete' || e.key === 'Backspace') && selectedObjId) {
    e.preventDefault();
    deleteSelectedObject();
    return;
  }
  if (!inInput && selectedObjId && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    const o = getSelectedObj();
    if (!o) return;
    e.preventDefault();
    const step = e.shiftKey ? 1.0 : 0.1;
    if (e.key === 'ArrowLeft') o.x = Math.round((o.x - step) * 100) / 100;
    if (e.key === 'ArrowRight') o.x = Math.round((o.x + step) * 100) / 100;
    if (e.key === 'ArrowUp') o.y = Math.round((o.y - step) * 100) / 100;
    if (e.key === 'ArrowDown') o.y = Math.round((o.y + step) * 100) / 100;
    renderCanvas();
  }
});

// ---------------- 手機系統導覽列（Android Edge-to-Edge / PWA Standalone）底部防遮擋補償 ----------------
function syncMobileSafeInsets() {
  try {
    const innerH = Number(window.innerHeight) || 0;
    const vv = window.visualViewport;
    // 若無虛擬鍵盤彈出（高度差 < 120px），自動補償視覺視窗底部被瀏覽器／系統工具列遮擋的高度
    let vvBottomOccluded = 0;
    if (vv && innerH > 0) {
      const diff = Math.round(innerH - (vv.height + (vv.offsetTop || 0)));
      if (diff > 2 && diff < 120) vvBottomOccluded = diff;
    }

    let androidStandaloneComp = 0;
    if (/\bAndroid\b/i.test(navigator.userAgent || '')) {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;bottom:0;left:0;width:0;height:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden;';
      document.body.appendChild(probe);
      const cssSafeBottom = probe.getBoundingClientRect().height || 0;
      probe.remove();

      const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches
        || window.matchMedia?.('(display-mode: minimal-ui)')?.matches
        || window.matchMedia?.('(display-mode: fullscreen)')?.matches;
      const screenH = Number(window.screen?.height) || 0;
      const barGap = screenH - innerH;
      // 當 Android PWA 延伸至底部三鍵(~48px)／手勢(~20px)導覽列後方，且 Chromium 回報 safe-area-inset-bottom = 0 時自動依缺口比例補償
      if (isStandalone && screenH > 0 && barGap < 64 && cssSafeBottom < 20) {
        androidStandaloneComp = Math.min(52, Math.max(20, Math.round(76 - Math.max(0, barGap))));
      }
    }
    const safeBottomPx = Math.max(vvBottomOccluded, androidStandaloneComp);
    document.documentElement.style.setProperty('--bt-safe-bottom', `${safeBottomPx}px`);
  } catch {}
}
syncMobileSafeInsets();
window.addEventListener('resize', syncMobileSafeInsets);
window.visualViewport?.addEventListener('resize', syncMobileSafeInsets);

// ---------------- 初始化：還原上次草稿 + 自動升級舊版未填滿 A4 貨架卡草稿 + Firebase 同步 ----------------
function upgradeLegacyShelfDraftIfNeeded() {
  if (!template || !template.page) return;
  const p = template.page;
  const tName = String(template.name || '');
  if (tName.includes('（雙列加行版）') || tName.includes('（3行版）')) {
    applyShelfPreset(tName.includes('貨架大卡') ? 'shelf_large' : 'shelf_small', { silent: true, skipUndo: true });
    return;
  }
  const pw = Number(p.pageWidth) || 0;
  const ph = Number(p.pageHeight) || 0;
  const lw = Number(p.labelWidth) || 0;
  const lh = Number(p.labelHeight) || 0;
  const rows = Math.max(1, Number(p.rows) || 1);
  const cols = Math.max(1, Number(p.cols) || 1);
  if (Math.abs(pw - 297) < 0.5 && Math.abs(ph - 210) < 0.5 && cols === 2 && rows === 6 && Math.abs(lw - 130.7) < 0.5 && Math.abs(lh - 27.8) < 0.5) {
    p.rows = 7;
    p.marginTop = 7.7;
    p.marginBottom = 7.7;
  } else if (Math.abs(pw - 297) < 0.5 && Math.abs(ph - 210) < 0.5 && cols === 2 && rows === 4 && Math.abs(lw - 130.7) < 0.5 && Math.abs(lh - 40.75) < 0.5) {
    p.rows = 5;
    p.marginTop = 3.12;
    p.marginBottom = 3.13;
  }
}

let pendingUrlProductId = new URLSearchParams(window.location.search).get('productId') || '';
let cloudTemplatesLoaded = false;

function tryConsumeUrlProductHandoff() {
  if (!pendingUrlProductId || !sysProducts.length || !cloudTemplatesLoaded) return;
  const p = sysProducts.find(x => x.id === pendingUrlProductId);
  if (!p) return;
  pendingUrlProductId = '';
  window.history.replaceState({}, '', window.location.pathname);
  const matched = cloudTemplates.find(t => t.categoryMap && t.categoryMap === p.category);
  if (matched) {
    template = clone(matched);
  }
  const f = extractProductShelfFields(p);
  setActiveRecords(`單品套印：${p.name}`, [{
    company: f.company,
    supplier: f.supplier,
    product_name: p.name,
    barcode: p.barcode || '',
    price: normalizeCellValue(p.price),
    weight: f.weight,
    unit: f.unit,
    veget: f.veget,
    valid_date: f.validDate,
    note: f.note,
    category: p.category || '',
    print: 3
  }]);
  openPrintDialog();
}

// ================= v1.18 ~ v1.20 新增功能綁定 =================
// 1. 工具列斜體 (I) 與底線 (U)
if ($('tb-italic')) {
  $('tb-italic').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'text') return;
    pushUndo();
    o.italic = !o.italic;
    renderCanvas();
  };
}
if ($('tb-underline')) {
  $('tb-underline').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'text') return;
    pushUndo();
    o.underline = !o.underline;
    renderCanvas();
  };
}

// 2. 條碼窄條 X (dots) 即時換算 mm / mil 與超寬警示
function refreshBarcodeXDotsReadout(obj) {
  const el = $('insp-xdots-info');
  if (!el || !obj || obj.type !== 'barcode') return;
  const dpi = Math.max(72, Number(template.dpi) || 300);
  const xDots = Math.max(1, Number(obj.xDots) || 2);
  const dotMm = 25.4 / dpi;
  const xMm = xDots * dotMm;
  const xMil = (xDots * 1000) / dpi;
  const labelW = Number(template.page?.labelWidth) || 30;
  const estW = Number(obj.w) || 0;
  const overflow = estW > labelW + 0.2;
  el.style.color = overflow ? '#b91c1c' : '#475569';
  el.style.fontWeight = overflow ? '700' : '400';
  el.textContent = `= ${xMm.toFixed(2)} mm / ${xMil.toFixed(1)} mil (${dpi}dpi)${overflow ? ` ⚠️ 條碼寬 ${estW.toFixed(1)}mm 超出貼紙寬 ${labelW}mm，請縮小 X dots！` : ''}`;
}
if ($('insp-xdots')) {
  $('insp-xdots').addEventListener('input', () => {
    const o = getSelectedObj();
    if (o && o.type === 'barcode') setTimeout(() => refreshBarcodeXDotsReadout(o), 0);
  });
}

// 3. 類 Word 表格欄寬 / 列高 / 合併 / 分割 / 富文字編輯
if ($('insp-tbl-colwidths')) {
  $('insp-tbl-colwidths').onchange = e => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const nums = e.target.value.split(/[,，\s]+/).map(Number).filter(n => n > 0);
    if (!nums.length) return;
    pushUndo();
    o.colWidthsMm = nums;
    o.cols = nums.length;
    o.w = Math.round(nums.reduce((s, v) => s + v, 0) * 100) / 100;
    renderCanvas();
  };
}
if ($('insp-tbl-rowheights')) {
  $('insp-tbl-rowheights').onchange = e => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const nums = e.target.value.split(/[,，\s]+/).map(Number).filter(n => n > 0);
    if (!nums.length) return;
    pushUndo();
    o.rowHeightsMm = nums;
    o.rows = nums.length;
    o.h = Math.round(nums.reduce((s, v) => s + v, 0) * 100) / 100;
    renderCanvas();
  };
}
function ensureCellObj(o, r, c) {
  o.cells = Array.isArray(o.cells) ? o.cells : [];
  while (o.cells.length <= r) o.cells.push([]);
  const cur = o.cells[r][c];
  if (!cur || typeof cur !== 'object') {
    o.cells[r][c] = { text: String(cur || ''), colspan: 1, rowspan: 1 };
  }
  return o.cells[r][c];
}
function syncTableTargetCellSelect(o) {
  const sel = $('insp-tbl-target-cell');
  if (!sel || !o || o.type !== 'table') return;
  const rows = Math.max(1, Number(o.rows) || 1);
  const cols = Math.max(1, Number(o.cols) || 1);
  const prev = (activeTableCell && activeTableCell.objId === o.id)
    ? `${activeTableCell.r},${activeTableCell.c}`
    : sel.value;
  const opts = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = o.cells?.[r]?.[c];
      const cs = (cell && typeof cell === 'object') ? Math.max(1, Number(cell.colspan) || 1) : 1;
      const rs = (cell && typeof cell === 'object') ? Math.max(1, Number(cell.rowspan) || 1) : 1;
      const spanTag = (cs > 1 || rs > 1) ? ` [${rs}×${cs}]` : '';
      opts.push(`<option value="${r},${c}">R${r + 1} C${c + 1}${spanTag}</option>`);
    }
  }
  sel.innerHTML = opts.join('');
  if (prev && sel.querySelector(`option[value="${prev}"]`)) sel.value = prev;
}

if ($('insp-tbl-target-cell')) {
  $('insp-tbl-target-cell').onchange = e => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const [r, c] = String(e.target.value || '0,0').split(',').map(Number);
    if (Number.isFinite(r) && Number.isFinite(c)) {
      activeTableCell = { objId: o.id, r, c };
      tableCellRange = { objId: o.id, r1: r, c1: c, r2: r, c2: c };
      renderCanvas();
    }
  };
}

function getTargetTableCellCoords(o) {
  if (activeTableCell && activeTableCell.objId === o.id) {
    return {
      r: Math.min(activeTableCell.r, Math.max(0, (o.rows || 1) - 1)),
      c: Math.min(activeTableCell.c, Math.max(0, (o.cols || 1) - 1))
    };
  }
  const sel = $('insp-tbl-target-cell');
  if (sel && sel.value) {
    const [r, c] = sel.value.split(',').map(Number);
    if (Number.isFinite(r) && Number.isFinite(c) && r >= 0 && c >= 0) {
      return {
        r: Math.min(r, Math.max(0, (o.rows || 1) - 1)),
        c: Math.min(c, Math.max(0, (o.cols || 1) - 1))
      };
    }
  }
  return { r: 0, c: 0 };
}

if ($('btn-tbl-select-all')) {
  $('btn-tbl-select-all').onclick = () => {
    const tables = (template.objects || []).filter(obj => obj.type === 'table');
    if (!tables.length) return toast('err', '目前畫布上沒有表格');
    activeTableCell = null;
    tableCellRange = null;
    selectedObjId = tables[0].id;
    selectedObjIds.clear();
    tables.forEach(t => selectedObjIds.add(t.id));
    syncTableTargetCellSelect(tables[0]);
    renderCanvas();
    if (typeof syncMultiSelectUI === 'function') syncMultiSelectUI();
    toast('ok', tables.length > 1 ? `已一鍵選取全部 ${tables.length} 個表格` : '已選取整個表格');
  };
}

if ($('btn-tbl-dist-cols')) {
  $('btn-tbl-dist-cols').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const cols = Math.max(1, Number(o.cols) || 1);
    const totalW = Math.max(cols, Number(o.w) || 60);
    pushUndo();
    const each = Math.floor((totalW / cols) * 100) / 100;
    const arr = Array.from({ length: cols }, () => each);
    const rem = Math.round((totalW - each * cols) * 100) / 100;
    arr[cols - 1] = Math.round((arr[cols - 1] + rem) * 100) / 100;
    o.colWidthsMm = arr;
    if ($('insp-tbl-colwidths')) $('insp-tbl-colwidths').value = arr.join(', ');
    renderCanvas();
    toast('ok', `已平均分配 ${cols} 欄寬度（每欄約 ${each.toFixed(1)} mm）`);
  };
}

if ($('btn-tbl-dist-rows')) {
  $('btn-tbl-dist-rows').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const rows = Math.max(1, Number(o.rows) || 1);
    const totalH = Math.max(rows, Number(o.h) || 24);
    pushUndo();
    const each = Math.floor((totalH / rows) * 100) / 100;
    const arr = Array.from({ length: rows }, () => each);
    const rem = Math.round((totalH - each * rows) * 100) / 100;
    arr[rows - 1] = Math.round((arr[rows - 1] + rem) * 100) / 100;
    o.rowHeightsMm = arr;
    if ($('insp-tbl-rowheights')) $('insp-tbl-rowheights').value = arr.join(', ');
    renderCanvas();
    toast('ok', `已平均分配 ${rows} 列高度（每列約 ${each.toFixed(1)} mm）`);
  };
}

if ($('btn-tbl-merge-sel')) {
  $('btn-tbl-merge-sel').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const rng = getNormalizedCellRange(o.id);
    if (!rng || rng.count < 2) {
      return toast('err', '請先在表格內拖曳框選 2 個以上儲存格（或按住 Shift 點選起訖格）');
    }
    const rMin = Math.max(0, Math.min(rng.rMin, (o.rows || 1) - 1));
    const rMax = Math.max(rMin, Math.min(rng.rMax, (o.rows || 1) - 1));
    const cMin = Math.max(0, Math.min(rng.cMin, (o.cols || 1) - 1));
    const cMax = Math.max(cMin, Math.min(rng.cMax, (o.cols || 1) - 1));
    pushUndo();
    const mergedTexts = [];
    for (let rr = rMin; rr <= rMax; rr++) {
      for (let cc = cMin; cc <= cMax; cc++) {
        const raw = o.cells?.[rr]?.[cc];
        const txt = (raw && typeof raw === 'object') ? String(raw.text || '') : String(raw || '');
        if (txt.trim()) mergedTexts.push(txt.trim());
      }
    }
    const anchor = ensureCellObj(o, rMin, cMin);
    anchor.rowspan = rMax - rMin + 1;
    anchor.colspan = cMax - cMin + 1;
    if (!Array.isArray(anchor.runs) || !anchor.runs.length) {
      if (mergedTexts.length) anchor.text = mergedTexts.join(' ');
    }
    for (let rr = rMin; rr <= rMax; rr++) {
      for (let cc = cMin; cc <= cMax; cc++) {
        if (rr === rMin && cc === cMin) continue;
        const cObj = o.cells?.[rr]?.[cc];
        if (cObj && typeof cObj === 'object') {
          cObj.rowspan = 1;
          cObj.colspan = 1;
          cObj.text = '';
          cObj.runs = [];
        } else if (o.cells?.[rr]) {
          o.cells[rr][cc] = '';
        }
      }
    }
    activeTableCell = { objId: o.id, r: rMin, c: cMin };
    tableCellRange = { objId: o.id, r1: rMin, c1: cMin, r2: rMin, c2: cMin };
    syncTableTargetCellSelect(o);
    renderCanvas();
    toast('ok', `已將 R${rMin + 1}C${cMin + 1}～R${rMax + 1}C${cMax + 1} 合併為 ${anchor.rowspan}×${anchor.colspan}！`);
  };
}

if ($('btn-tbl-merge-right')) {
  $('btn-tbl-merge-right').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table' || (o.cols || 1) < 2) return toast('err', '至少需 2 欄才可向右合併');
    const { r, c } = getTargetTableCellCoords(o);
    const cell = ensureCellObj(o, r, c);
    const curSpan = Math.max(1, Number(cell.colspan) || 1);
    if (c + curSpan >= o.cols) return toast('err', `R${r + 1} C${c + 1} 已到最右邊，無法再向右合併`);
    pushUndo();
    cell.colspan = curSpan + 1;
    syncTableTargetCellSelect(o);
    renderCanvas();
    toast('ok', `已將 R${r + 1} C${c + 1} 向右合併（colspan=${cell.colspan}）`);
  };
}
if ($('btn-tbl-merge-down')) {
  $('btn-tbl-merge-down').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table' || (o.rows || 1) < 2) return toast('err', '至少需 2 列才可向下合併');
    const { r, c } = getTargetTableCellCoords(o);
    const cell = ensureCellObj(o, r, c);
    const curSpan = Math.max(1, Number(cell.rowspan) || 1);
    if (r + curSpan >= o.rows) return toast('err', `R${r + 1} C${c + 1} 已到最下方，無法再向下合併`);
    pushUndo();
    cell.rowspan = curSpan + 1;
    syncTableTargetCellSelect(o);
    renderCanvas();
    toast('ok', `已將 R${r + 1} C${c + 1} 向下合併（rowspan=${cell.rowspan}）`);
  };
}
if ($('btn-tbl-split-cell')) {
  $('btn-tbl-split-cell').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table' || !Array.isArray(o.cells)) return;
    const { r, c } = getTargetTableCellCoords(o);
    const cell = o.cells?.[r]?.[c];
    if (!cell || typeof cell !== 'object' || ((Number(cell.colspan) || 1) <= 1 && (Number(cell.rowspan) || 1) <= 1)) {
      return toast('err', `R${r + 1} C${c + 1} 目前不是合併格（若要全部取消請按「全部取消合併」）`);
    }
    pushUndo();
    cell.colspan = 1;
    cell.rowspan = 1;
    syncTableTargetCellSelect(o);
    renderCanvas();
    toast('ok', `已分割 R${r + 1} C${c + 1} 為 1×1`);
  };
}
if ($('btn-tbl-split-all')) {
  $('btn-tbl-split-all').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table' || !Array.isArray(o.cells)) return;
    pushUndo();
    o.cells.forEach(row => {
      if (!Array.isArray(row)) return;
      row.forEach(c => {
        if (c && typeof c === 'object') {
          c.colspan = 1;
          c.rowspan = 1;
        }
      });
    });
    syncTableTargetCellSelect(o);
    renderCanvas();
    toast('ok', '已取消整張表格的所有合併儲存格');
  };
}

if ($('btn-tbl-add-line')) {
  $('btn-tbl-add-line').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const { r, c } = getTargetTableCellCoords(o);
    pushUndo();
    const cell = ensureCellObj(o, r, c);
    if (Array.isArray(cell.runs) && cell.runs.length) {
      const last = cell.runs[cell.runs.length - 1];
      const nextPt = Math.max(8, Math.round((Number(last.sizePt) || Number(o.fontPt) || 16) * 0.8 * 2) / 2);
      // 若前一段結尾沒有換行，將換行放在新片段開頭，方便空值自動收合
      const needLeadNl = !String(last.text || '').endsWith('\n');
      cell.runs.push({
        text: `${needLeadNl ? '\n' : ''}備註／產地`,
        font: last.font || 'Noto Sans TC',
        sizePt: nextPt,
        weight: last.weight || 700,
        color: last.color || '#000000',
        italic: false,
        underline: false
      });
      cell.text = cell.runs.map(rn => rn.text || '').join('');
    } else {
      const cur = String(cell.text || '');
      cell.text = cur ? `${cur}\n備註／產地` : '備註／產地';
    }
    activeTableCell = { objId: o.id, r, c };
    renderCanvas();
    saveLocalDraft();
    toast('ok', `已在 R${r + 1} C${c + 1} 多加一行！可直接於右側文字框修改，或雙擊格子調整個別字級`);
  };
}

if ($('btn-tbl-add-row')) {
  $('btn-tbl-add-row').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const rows = Math.max(1, Number(o.rows) || 1);
    const cols = Math.max(1, Number(o.cols) || 2);
    if (rows >= 12) return toast('err', '單張表格最多支援 12 列');
    const { r } = getTargetTableCellCoords(o);
    const insertAt = Math.min(rows, r + 1);
    pushUndo();
    o.cells = Array.isArray(o.cells) ? o.cells : [];
    while (o.cells.length < rows) o.cells.push([]);
    const basePt = Math.max(8, Math.round((Number(o.fontPt) || 14) * 0.72));
    const newRow = Array.from({ length: cols }, (_, ci) => (
      ci === 0
        ? {
            text: '{{note}}',
            colspan: cols,
            rowspan: 1,
            hAlign: 'left',
            vAlign: 'middle',
            paddingMm: 1.6,
            runs: [{ text: '產地：台灣 ／ 特價推薦 {{note}}', font: 'Noto Sans TC', sizePt: basePt, weight: 700, color: '#0f172a' }]
          }
        : { text: '', colspan: 1, rowspan: 1 }
    ));
    o.cells.splice(insertAt, 0, newRow);
    o.rows = rows + 1;
    // 維持卡片總高度不溢出單格，按比例分配新列高度（約佔 26%）
    const totalH = Math.max(8, Number(o.h) || Number(template.page?.labelHeight) || 27.8);
    const curHeights = (Array.isArray(o.rowHeightsMm) && o.rowHeightsMm.length === rows)
      ? o.rowHeightsMm.map(Number)
      : Array(rows).fill(totalH / rows);
    const newRowH = Math.max(5, Math.round((totalH * (rows === 1 ? 0.27 : (1 / (rows + 1)))) * 100) / 100);
    const scale = Math.max(0.3, (totalH - newRowH) / Math.max(1, curHeights.reduce((a, b) => a + b, 0)));
    const nextHeights = curHeights.map(h => Math.max(3, Math.round(h * scale * 100) / 100));
    nextHeights.splice(insertAt, 0, newRowH);
    const diff = Math.round((totalH - nextHeights.reduce((a, b) => a + b, 0)) * 100) / 100;
    nextHeights[0] = Math.max(3, Math.round((nextHeights[0] + diff) * 100) / 100);
    o.rowHeightsMm = nextHeights;
    activeTableCell = { objId: o.id, r: insertAt, c: 0 };
    syncTableTargetCellSelect(o);
    renderCanvas();
    saveLocalDraft();
    toast('ok', `已在第 ${r + 1} 列下方新增一列（共 ${o.rows} 列，可拖曳列分隔線微調高度）`);
  };
}

if ($('btn-tbl-add-col')) {
  $('btn-tbl-add-col').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    const rows = Math.max(1, Number(o.rows) || 1);
    const cols = Math.max(1, Number(o.cols) || 1);
    if (cols >= 8) return toast('err', '單張表格最多支援 8 欄');
    const { c } = getTargetTableCellCoords(o);
    const insertAt = Math.min(cols, c + 1);
    pushUndo();
    o.cells = Array.isArray(o.cells) ? o.cells : [];
    for (let rr = 0; rr < rows; rr++) {
      if (!Array.isArray(o.cells[rr])) o.cells[rr] = [];
      while (o.cells[rr].length < cols) o.cells[rr].push('');
      o.cells[rr].splice(insertAt, 0, { text: '', colspan: 1, rowspan: 1, vAlign: 'middle', hAlign: 'center', paddingMm: 1.5 });
    }
    o.cols = cols + 1;
    const totalW = Math.max(12, Number(o.w) || Number(template.page?.labelWidth) || 80);
    const curWidths = (Array.isArray(o.colWidthsMm) && o.colWidthsMm.length === cols)
      ? o.colWidthsMm.map(Number)
      : Array(cols).fill(totalW / cols);
    const newColW = Math.max(8, Math.round((totalW / (cols + 1)) * 100) / 100);
    const scale = Math.max(0.3, (totalW - newColW) / Math.max(1, curWidths.reduce((a, b) => a + b, 0)));
    const nextWidths = curWidths.map(w => Math.max(5, Math.round(w * scale * 100) / 100));
    nextWidths.splice(insertAt, 0, newColW);
    const diff = Math.round((totalW - nextWidths.reduce((a, b) => a + b, 0)) * 100) / 100;
    nextWidths[0] = Math.max(5, Math.round((nextWidths[0] + diff) * 100) / 100);
    o.colWidthsMm = nextWidths;
    activeTableCell = { objId: o.id, r: 0, c: insertAt };
    syncTableTargetCellSelect(o);
    renderCanvas();
    saveLocalDraft();
    toast('ok', `已在第 ${c + 1} 欄右側新增一欄（共 ${o.cols} 欄，可拖曳欄分隔線微調寬度）`);
  };
}

// 手機長按 / 右鍵：表格儲存格浮動快捷選單控制器
function hideTableCellQuickMenu() {
  $('bt-tbl-ctx-menu')?.classList.add('hidden');
}

function showTableCellQuickMenu(obj, r, c, clientX, clientY) {
  const menu = $('bt-tbl-ctx-menu');
  if (!menu || !obj) return;
  activeTableCell = { objId: obj.id, r, c };
  const rng = getNormalizedCellRange(obj.id);
  const title = $('bt-tbl-ctx-title');
  if (title) {
    if (rng && rng.count > 1) {
      title.textContent = `框選 R${rng.rMin + 1}C${rng.cMin + 1}～R${rng.rMax + 1}C${rng.cMax + 1} (${rng.count} 格)`;
    } else {
      title.textContent = `表格儲存格 R${r + 1} C${c + 1}`;
    }
  }
  if ($('insp-tbl-target-cell')) $('insp-tbl-target-cell').value = `${r},${c}`;
  menu.classList.remove('hidden');
  const mw = menu.offsetWidth || 244;
  const mh = menu.offsetHeight || 220;
  const left = Math.max(8, Math.min(clientX - mw / 2, window.innerWidth - mw - 8));
  const top = Math.max(8, Math.min(clientY + 12, window.innerHeight - mh - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

(() => {
  const menu = $('bt-tbl-ctx-menu');
  if (!menu) return;
  $('bt-tbl-ctx-close')?.addEventListener('click', hideTableCellQuickMenu);
  menu.querySelectorAll('[data-tbl-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.tblAct;
      hideTableCellQuickMenu();
      $(targetId)?.click();
    });
  });
  document.addEventListener('pointerdown', e => {
    if (!menu.classList.contains('hidden') && !e.target.closest?.('#bt-tbl-ctx-menu')) {
      hideTableCellQuickMenu();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hideTableCellQuickMenu();
  });
})();

// 自定義右鍵／長按選單（物件與空白畫布共用）
function hideObjContextMenu() {
  $('bt-obj-ctx-menu')?.classList.add('hidden');
}

function cloneObjectClean(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function duplicateObject(obj, dx = 3, dy = 3) {
  if (!obj || !Array.isArray(template?.objects)) return null;
  pushUndo();
  const copy = cloneObjectClean(obj);
  copy.id = 'obj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
  copy.name = (obj.name || obj.type) + ' 複本';
  copy.x = Math.round(((Number(obj.x) || 0) + dx) * 100) / 100;
  copy.y = Math.round(((Number(obj.y) || 0) + dy) * 100) / 100;
  copy.locked = false;
  template.objects.push(copy);
  selectedObjId = copy.id;
  selectedObjIds.clear();
  selectedObjIds.add(copy.id);
  renderCanvas();
  return copy;
}

function pasteObjectAt(xMm, yMm) {
  if (!objectClipboard || !Array.isArray(template?.objects)) return;
  pushUndo();
  const copy = cloneObjectClean(objectClipboard);
  copy.id = 'obj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
  copy.locked = false;
  const lw = Number(template.page?.labelWidth) || 31;
  const lh = Number(template.page?.labelHeight) || 15;
  if (Number.isFinite(xMm) && Number.isFinite(yMm)) {
    copy.x = Math.max(0, Math.min(lw - 2, Math.round(xMm * 100) / 100));
    copy.y = Math.max(0, Math.min(lh - 2, Math.round(yMm * 100) / 100));
  } else {
    copy.x = Math.round(((Number(copy.x) || 0) + 3) * 100) / 100;
    copy.y = Math.round(((Number(copy.y) || 0) + 3) * 100) / 100;
  }
  template.objects.push(copy);
  selectedObjId = copy.id;
  selectedObjIds.clear();
  selectedObjIds.add(copy.id);
  renderCanvas();
}

function moveObjectZ(obj, delta) {
  if (!obj || !Array.isArray(template?.objects)) return;
  const idx = template.objects.findIndex(o => o.id === obj.id);
  if (idx < 0) return;
  const target = Math.max(0, Math.min(template.objects.length - 1, idx + delta));
  if (target === idx) return;
  pushUndo();
  const [item] = template.objects.splice(idx, 1);
  template.objects.splice(target, 0, item);
  renderCanvas();
}

function centerObjectOnLabel(obj, axis) {
  if (!obj || !template?.page) return;
  pushUndo();
  const lw = Number(template.page.labelWidth) || 31;
  const lh = Number(template.page.labelHeight) || 15;
  if (axis === 'x') obj.x = Math.max(0, Math.round(((lw - (Number(obj.w) || 0)) / 2) * 100) / 100);
  if (axis === 'y') obj.y = Math.max(0, Math.round(((lh - (Number(obj.h) || 0)) / 2) * 100) / 100);
  renderCanvas();
}

function showObjContextMenu(obj, clientX, clientY, canvasMm = null) {
  hideTableCellQuickMenu();
  const menu = $('bt-obj-ctx-menu');
  const titleEl = $('bt-obj-ctx-title');
  const listEl = $('bt-obj-ctx-list');
  if (!menu || !listEl) return;

  listEl.innerHTML = '';
  const addItem = (label, hint, onClick, opts = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bt-obj-ctx-item' + (opts.danger ? ' is-danger' : '');
    if (opts.disabled) btn.disabled = true;
    btn.innerHTML = `<span>${label}</span>${hint ? `<span class="bt-obj-ctx-hint">${hint}</span>` : ''}`;
    btn.onclick = () => {
      hideObjContextMenu();
      onClick();
    };
    listEl.appendChild(btn);
  };
  const addSep = () => {
    const d = document.createElement('div');
    d.className = 'bt-obj-ctx-sep';
    listEl.appendChild(d);
  };

  if (obj) {
    const typeName = { text: '文字', barcode: '條碼', rect: '矩形框', line: '分隔線', table: '表格', image: '圖片' }[obj.type] || '物件';
    if (titleEl) titleEl.textContent = `${obj.locked ? '🔒 ' : ''}${obj.name || typeName}（${typeName}）`;
    if (obj.type === 'text') {
      addItem('✎ 編輯文字內容', '單擊已選', () => {
        const el = document.querySelector(`.bt-obj[data-obj-id="${obj.id}"]`);
        const ss = obj.subStrings?.[0];
        if (el && ss && typeof openInlineTextEditor === 'function') openInlineTextEditor(el, obj, ss);
        else openObjectPropsModal();
      });
    } else if (obj.type === 'table') {
      addItem('✎ 編輯儲存格／框線', '雙擊', () => {
        const r = (activeTableCell?.objId === obj.id) ? activeTableCell.r : 0;
        const c = (activeTableCell?.objId === obj.id) ? activeTableCell.c : 0;
        if (typeof openTableRichEditor === 'function') openTableRichEditor(obj, r, c);
      });
    }
    addItem('⚙ 詳細屬性視窗', '雙擊', () => openObjectPropsModal());
    if (obj.type === 'rect' || obj.type === 'line' || obj.type === 'table') {
      const noNow = isNoStroke(obj, 0.25);
      addItem(noNow ? '▢ 恢復框線 (0.3mm)' : '▬ 設為無框線 (0mm)', '', () => {
        pushUndo();
        if (obj.type === 'rect') {
          obj.strokeMm = noNow ? 0.3 : 0;
          obj.strokeStyle = noNow ? 'solid' : 'none';
          if (obj.borders) {
            ['t', 'r', 'b', 'l'].forEach(k => {
              obj.borders[k] = { ...(obj.borders[k] || {}), widthMm: obj.strokeMm, style: obj.strokeStyle };
            });
          }
        } else {
          obj.strokeMm = noNow ? 0.3 : 0;
          obj.strokeStyle = noNow ? 'solid' : 'none';
        }
        renderCanvas();
      });
    }
    addSep();
    addItem('📋 複製物件', '', () => {
      objectClipboard = cloneObjectClean(obj);
      toast('info', `已複製「${obj.name || typeName}」，可在畫布右鍵貼上`);
    });
    addItem('📄 原地再製一份', '', () => duplicateObject(obj, 3, 3));
    addSep();
    addItem('⬆ 上移一層', '', () => moveObjectZ(obj, 1));
    addItem('⬇ 下移一層', '', () => moveObjectZ(obj, -1));
    addItem('↔ 水平置中', '', () => centerObjectOnLabel(obj, 'x'));
    addItem('↕ 垂直置中', '', () => centerObjectOnLabel(obj, 'y'));
    addItem(obj.locked ? '🔓 解除位置鎖定' : '🔒 鎖定位置', '', () => {
      pushUndo();
      obj.locked = !obj.locked;
      renderCanvas();
      toast('info', obj.locked ? '已鎖定物件位置' : '已解除物件鎖定');
    });
    addSep();
    addItem('🗑 刪除物件', 'Del', () => {
      selectedObjId = obj.id;
      deleteSelectedObject();
    }, { danger: true });
  } else {
    if (titleEl) titleEl.textContent = '畫布快捷操作';
    const addAt = type => {
      const btn = document.querySelector(`[data-add-obj="${type}"]`);
      if (!btn) return;
      btn.click();
      const added = template.objects[template.objects.length - 1];
      if (added && canvasMm && Number.isFinite(canvasMm.x) && Number.isFinite(canvasMm.y)) {
        const lw = Number(template.page?.labelWidth) || 31;
        const lh = Number(template.page?.labelHeight) || 15;
        added.x = Math.max(0, Math.min(lw - 2, Math.round(canvasMm.x * 100) / 100));
        added.y = Math.max(0, Math.min(lh - 2, Math.round(canvasMm.y * 100) / 100));
        renderCanvas();
      }
    };
    addItem('＋ 新增文字', '', () => addAt('text'));
    addItem('＋ 新增條碼', '', () => addAt('barcode'));
    addItem('＋ 新增矩形框', '', () => addAt('rect'));
    addItem('＋ 新增分隔線', '', () => addAt('line'));
    addItem('＋ 新增表格', '', () => addAt('table'));
    addSep();
    addItem('📋 貼上物件', objectClipboard ? '已複製' : '剪貼簿空白', () => {
      pasteObjectAt(canvasMm?.x, canvasMm?.y);
    }, { disabled: !objectClipboard });
    addSep();
    addItem('⚙ 頁面／紙張設定', '雙擊空白', () => openPageSetupModal());
    addItem('🔍 適應畫面縮放', '', () => {
      zoomMode = 'fit';
      renderCanvas();
    });
  }

  menu.classList.remove('hidden');
  const mw = menu.offsetWidth || 228;
  const mh = menu.offsetHeight || 260;
  const left = Math.max(8, Math.min(clientX + 4, window.innerWidth - mw - 8));
  const top = Math.max(8, Math.min(clientY + 4, window.innerHeight - mh - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

(() => {
  const menu = $('bt-obj-ctx-menu');
  if (!menu) return;
  $('bt-obj-ctx-close')?.addEventListener('click', hideObjContextMenu);
  document.addEventListener('pointerdown', e => {
    if (!menu.classList.contains('hidden') && !e.target.closest?.('#bt-obj-ctx-menu')) {
      hideObjContextMenu();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hideObjContextMenu();
  });
})();
// 視覺化表格儲存格富文字 (Runs) 與個別四邊框線編輯彈窗
let trEditingTable = null;
let trActiveRuns = [];
let trLastFocusedRunInput = null;

function renderTrRunsList() {
  const list = $('tr-runs-list');
  if (!list) return;
  list.innerHTML = trActiveRuns.map((rn, idx) => `
    <div class="bt-run-row" data-run-idx="${idx}">
      <textarea rows="1" class="bt-input-sm tr-r-text" placeholder="文字或 {{欄位}}" style="width:100%;min-height:28px;resize:vertical;">${String(rn.text || '').replace(/</g, '&lt;')}</textarea>
      <select class="bt-select-sm tr-r-font" title="字體">
        <option value="Noto Sans TC" ${rn.font === 'Noto Sans TC' ? 'selected' : ''}>思源黑體</option>
        <option value="Microsoft JhengHei" ${!rn.font || rn.font === 'Microsoft JhengHei' ? 'selected' : ''}>微軟正黑體</option>
        <option value="PMingLiU" ${rn.font === 'PMingLiU' ? 'selected' : ''}>新細明體</option>
        <option value="DFKai-SB" ${rn.font === 'DFKai-SB' ? 'selected' : ''}>標楷體</option>
        <option value="Arial" ${rn.font === 'Arial' ? 'selected' : ''}>Arial</option>
        <option value="Consolas" ${rn.font === 'Consolas' ? 'selected' : ''}>Consolas</option>
      </select>
      <input type="number" step="0.5" min="4" max="200" value="${Number(rn.sizePt) || 12}" class="bt-input-sm tr-r-size" title="字級 pt" />
      <select class="bt-select-sm tr-r-weight" title="粗細">
        <option value="400" ${(Number(rn.weight) || 400) < 700 ? 'selected' : ''}>標準</option>
        <option value="700" ${Number(rn.weight) === 700 ? 'selected' : ''}>粗體</option>
        <option value="900" ${Number(rn.weight) === 900 ? 'selected' : ''}>極粗</option>
      </select>
      <input type="color" value="${rn.color || '#000000'}" class="bt-input-sm tr-r-color" style="height:26px;padding:1px;" title="文字色" />
      <button type="button" class="bt-btn tr-r-italic ${rn.italic ? 'active' : ''}" title="斜體"><i>I</i></button>
      <button type="button" class="bt-btn tr-r-under ${rn.underline ? 'active' : ''}" title="底線"><u>U</u></button>
      <button type="button" class="bt-btn tr-r-del" title="刪除片段" style="color:#b91c1c;">✕</button>
    </div>
  `).join('');

  list.querySelectorAll('.bt-run-row').forEach(rowEl => {
    const i = Number(rowEl.dataset.runIdx);
    const txt = rowEl.querySelector('.tr-r-text');
    txt.onfocus = () => { trLastFocusedRunInput = txt; };
    txt.oninput = () => { trActiveRuns[i].text = txt.value; };
    rowEl.querySelector('.tr-r-font').onchange = e => { trActiveRuns[i].font = e.target.value; };
    rowEl.querySelector('.tr-r-size').oninput = e => { trActiveRuns[i].sizePt = Math.max(4, Number(e.target.value) || 12); };
    rowEl.querySelector('.tr-r-weight').onchange = e => { trActiveRuns[i].weight = Number(e.target.value) || 400; };
    rowEl.querySelector('.tr-r-color').oninput = e => { trActiveRuns[i].color = e.target.value; };
    rowEl.querySelector('.tr-r-italic').onclick = e => { trActiveRuns[i].italic = !trActiveRuns[i].italic; e.currentTarget.classList.toggle('active', trActiveRuns[i].italic); };
    rowEl.querySelector('.tr-r-under').onclick = e => { trActiveRuns[i].underline = !trActiveRuns[i].underline; e.currentTarget.classList.toggle('active', trActiveRuns[i].underline); };
    rowEl.querySelector('.tr-r-del').onclick = () => {
      if (trActiveRuns.length <= 1) return toast('err', '至少需保留 1 個文字片段');
      trActiveRuns.splice(i, 1);
      renderTrRunsList();
    };
  });
  const allTxt = list.querySelectorAll('.tr-r-text');
  trLastFocusedRunInput = allTxt[allTxt.length - 1] || null;
}

function loadTrCell(r, c) {
  if (!trEditingTable) return;
  const raw = (trEditingTable.cells?.[r]?.[c]) ?? '';
  const isObj = raw && typeof raw === 'object';
  $('tr-halign').value = (isObj && (raw.hAlign || raw.align)) || 'left';
  $('tr-valign').value = (isObj && raw.vAlign) || 'middle';
  $('tr-padding').value = isObj && raw.paddingMm !== undefined ? raw.paddingMm : 2;
  $('tr-bg').value = (isObj && raw.bgColor) || '#ffffff';
  const borders = (isObj && raw.borders) || {};
  $('tr-borders-grid').querySelectorAll('[data-side]').forEach(box => {
    const s = box.dataset.side;
    const b = borders[s];
    box.querySelector('.tr-b-style').value = b ? (b.style || 'solid') : 'default';
    box.querySelector('.tr-b-w').value = b ? (b.widthMm ?? 0.35) : (Number(trEditingTable.strokeMm) || 0.35);
  });
  if (isObj && Array.isArray(raw.runs) && raw.runs.length) {
    trActiveRuns = clone(raw.runs);
  } else {
    trActiveRuns = [{ text: isObj ? (raw.text || '') : String(raw || ''), font: 'Microsoft JhengHei', sizePt: Number(trEditingTable.fontPt) || 12, weight: 700, color: '#000000', italic: false, underline: false }];
  }
  renderTrRunsList();
}

if ($('btn-tbl-edit-rich')) {
  $('btn-tbl-edit-rich').onclick = () => {
    const o = getSelectedObj();
    if (!o || o.type !== 'table') return;
    trEditingTable = o;
    const rows = Math.max(1, Number(o.rows) || 1);
    const cols = Math.max(1, Number(o.cols) || 2);
    const sel = $('tr-cell-select');
    sel.innerHTML = '';
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const opt = document.createElement('option');
        opt.value = `${r},${c}`;
        opt.textContent = `第 ${r + 1} 列 / 第 ${c + 1} 欄`;
        sel.appendChild(opt);
      }
    }
    sel.onchange = () => {
      const [r, c] = sel.value.split(',').map(Number);
      loadTrCell(r, c);
    };
    const startR = (activeTableCell && activeTableCell.objId === o.id) ? Math.min(activeTableCell.r, rows - 1) : 0;
    const startC = (activeTableCell && activeTableCell.objId === o.id) ? Math.min(activeTableCell.c, cols - 1) : 0;
    sel.value = `${startR},${startC}`;
    loadTrCell(startR, startC);
    $('modal-table-rich')?.classList.remove('hidden');
  };
}
if ($('tr-add-line-run')) {
  $('tr-add-line-run').onclick = () => {
    const last = trActiveRuns[trActiveRuns.length - 1] || {};
    const needLeadNl = !String(last.text || '').endsWith('\n');
    const nextPt = Math.max(8, Math.round((Number(last.sizePt) || 18) * 0.8 * 2) / 2);
    trActiveRuns.push({
      text: `${needLeadNl ? '\n' : ''}{{note}}`,
      font: last.font || 'Noto Sans TC',
      sizePt: nextPt,
      weight: last.weight || 700,
      color: last.color || '#000000',
      italic: false,
      underline: false
    });
    renderTrRunsList();
    trLastFocusedRunInput?.focus();
  };
}
if ($('tr-add-run')) {
  $('tr-add-run').onclick = () => {
    trActiveRuns.push({ text: '元', font: 'Noto Sans TC', sizePt: 20, weight: 900, color: '#000000', italic: false, underline: false });
    renderTrRunsList();
  };
}
if ($('tr-token-pills')) {
  $('tr-token-pills').querySelectorAll('[data-tr-tok]').forEach(btn => {
    btn.onclick = () => {
      const tok = btn.dataset.trTok;
      if (trLastFocusedRunInput) {
        const idx = Number(trLastFocusedRunInput.closest('.bt-run-row')?.dataset.runIdx || 0);
        trLastFocusedRunInput.value += tok;
        if (trActiveRuns[idx]) trActiveRuns[idx].text = trLastFocusedRunInput.value;
        trLastFocusedRunInput.focus();
      }
    };
  });
}
if ($('tr-save-cell')) {
  $('tr-save-cell').onclick = () => {
    if (!trEditingTable) return;
    const [r, c] = ($('tr-cell-select').value || '0,0').split(',').map(Number);
    pushUndo();
    const cell = ensureCellObj(trEditingTable, r, c);
    cell.hAlign = $('tr-halign').value;
    cell.vAlign = $('tr-valign').value;
    cell.paddingMm = Math.max(0, Number($('tr-padding').value) || 0);
    cell.bgColor = $('tr-bg').value;
    cell.runs = clone(trActiveRuns);
    cell.text = trActiveRuns.map(rn => rn.text || '').join('');
    const borders = {};
    let hasCustomBorder = false;
    $('tr-borders-grid').querySelectorAll('[data-side]').forEach(box => {
      const s = box.dataset.side;
      const st = box.querySelector('.tr-b-style').value;
      const w = Math.max(0, Number(box.querySelector('.tr-b-w').value) || 0);
      if (st !== 'default') {
        hasCustomBorder = true;
        borders[s] = { style: st, widthMm: st === 'none' ? 0 : w, color: trEditingTable.strokeColor || '#000000' };
      }
    });
    cell.borders = hasCustomBorder ? borders : null;
    $('modal-table-rich')?.classList.add('hidden');
    renderCanvas();
    saveLocalDraft();
    toast('ok', `已更新第 ${r + 1} 列第 ${c + 1} 欄的富文字與框線設定`);
  };
}

// 4. 一鍵載入本店 6 大標準貼紙套板至雲端範本庫
function buildStoreStandardTemplates() {
  const mkTxt = (id, name, x, y, w, h, field, sample, opts = {}) => ({
    id, type: 'text', name, x, y, w, h, rotation: 0,
    fontFamily: 'Microsoft JhengHei', fontPt: opts.fontPt || 7.5,
    bold: opts.bold !== false, italic: false, underline: false, inverse: false,
    widthScale: opts.widthScale || 100, align: opts.align || 'left', autoFit: true, doNotPrint: false,
    subStrings: [{ id: `ss_${id}`, type: 'db_field', field, sample, prefix: opts.prefix || '', suffix: opts.suffix || '' }]
  });
  const mkBc = (id, x, y, w, h, xDots, barHeightMm, humanPt = 5.0) => ({
    id, type: 'barcode', name: '商品條碼', x, y, w, h, rotation: 0,
    symbology: 'Code 128', subset: 'Auto', xDots, barHeightMm,
    humanPos: 'below', humanAlign: 'justify', humanFont: 'Microsoft JhengHei', humanPt, humanBold: false, doNotPrint: false,
    subStrings: [{ id: `ss_${id}`, type: 'db_field', field: 'barcode', sample: 'A091682503024', prefix: '', suffix: '' }]
  });
  const page3x15 = { unit: 'mm', stockType: 'Roll', pageWidth: 99.0, pageHeight: 15.0, rows: 1, cols: 3, marginTop: 0, marginBottom: 0, marginLeft: 0.99, marginRight: 1.04, manualSize: true, labelWidth: 29.92, labelHeight: 15.0, manualGap: true, gapHorz: 3.61, gapVert: 3.0, shape: 'round-rect', cornerRadius: 1.5, promptStartCell: true, offsetX: 0, offsetY: 0, copiesMode: 'field', copiesField: 'print', speed: 3.0, density: 8 };
  const pageBox = { unit: 'mm', stockType: 'Roll', pageWidth: 71.27, pageHeight: 50.0, rows: 1, cols: 1, marginTop: 0, marginBottom: 0, marginLeft: 1.27, marginRight: 0, manualSize: true, labelWidth: 70.0, labelHeight: 50.0, manualGap: true, gapHorz: 0, gapVert: 3.0, shape: 'round-rect', cornerRadius: 1.5, promptStartCell: false, offsetX: 0, offsetY: 0, copiesMode: 'field', copiesField: 'print', speed: 3.0, density: 8 };
  const basePrinter = { printerName: 'TSC TTP-345', printerLang: 'TSPL', dpi: 300 };

  return [
    {
      name: '1禮盒（三排 30×15）', categoryMap: '禮盒類', sourceFileName: '1禮盒.btw', ...basePrinter, page: clone(page3x15),
      objects: [
        mkTxt('g_name', '品名', 1.0, 0.7, 27.8, 4.3, 'porduct_name', '雙棗夾核桃禮盒', { fontPt: 8.0 }),
        mkBc('g_bc', 1.0, 5.2, 19.0, 8.6, 2, 5.5, 5.0),
        mkTxt('g_date', '效期', 19.5, 10.2, 9.5, 3.6, 'valid_date', '20261231', { fontPt: 5.5, bold: false, widthScale: 69.2, align: 'right' })
      ]
    },
    {
      name: '2自包（無條碼 · 三排 30×15）', categoryMap: '原料類', sourceFileName: '2自包.btw', ...basePrinter, page: clone(page3x15),
      objects: [
        mkTxt('s_name', '品名', 1.2, 1.0, 27.5, 6.0, 'porduct_name', '手工堅果小包', { fontPt: 9.0, align: 'center' }),
        mkTxt('s_veg', '素別', 1.2, 7.3, 12.0, 3.4, 'veget', '全素', { fontPt: 6.5, align: 'left' }),
        mkTxt('s_date', '效期', 13.5, 9.8, 15.0, 4.0, 'valid_date', '20261231', { fontPt: 6.0, bold: false, widthScale: 69.2, align: 'right' })
      ]
    },
    {
      name: '3一般（三排 30×15）', categoryMap: '一般類', sourceFileName: '3一般.btw', ...basePrinter, page: clone(page3x15),
      objects: [
        mkTxt('n_name', '品名', 1.0, 0.7, 27.8, 4.2, 'porduct_name', '一般福利社商品', { fontPt: 7.5 }),
        mkBc('n_bc', 1.0, 5.2, 19.0, 8.6, 2, 5.5, 5.0),
        mkTxt('n_date', '效期', 19.5, 10.2, 9.5, 3.6, 'valid_date', '20261231', { fontPt: 5.5, bold: false, widthScale: 69.2, align: 'right' })
      ]
    },
    {
      name: '4冷凍包（含售價 · 三排 30×15）', categoryMap: '素料類', sourceFileName: '4冷凍包.btw', ...basePrinter, page: clone(page3x15),
      objects: [
        mkTxt('f_name', '品名', 1.0, 0.7, 27.8, 4.0, 'porduct_name', '素食水餃冷凍包', { fontPt: 7.5 }),
        mkBc('f_bc', 1.0, 5.0, 18.2, 8.8, 2, 5.4, 5.0),
        mkTxt('f_price', '售價', 19.2, 5.2, 9.6, 4.2, 'price', '150', { fontPt: 8.5, widthScale: 85, align: 'right', prefix: '$' }),
        mkTxt('f_date', '效期', 19.2, 10.2, 9.6, 3.6, 'valid_date', '20261231', { fontPt: 5.5, bold: false, widthScale: 69.2, align: 'right' })
      ]
    },
    {
      name: '常態計價（品名＋售價＋單位）', categoryMap: '常態類', sourceFileName: '常態計價.btw', ...basePrinter, page: clone(page3x15),
      objects: [
        mkTxt('c_name', '品名', 1.0, 0.8, 27.8, 4.5, 'porduct_name', '常態熱銷品', { fontPt: 8.0 }),
        mkTxt('c_price', '售價', 1.0, 6.2, 18.0, 6.5, 'price', '120', { fontPt: 14.0, prefix: '$', suffix: '元' }),
        mkTxt('c_unit', '單位', 19.5, 8.2, 9.0, 4.0, 'unit', '包', { fontPt: 8.0, align: 'right' })
      ]
    },
    {
      name: '70×50 外箱大貼', categoryMap: '外箱類', sourceFileName: '大貼.btw', ...basePrinter, page: clone(pageBox),
      objects: [
        mkTxt('b_name', '品名', 2.5, 2.5, 65.0, 12.0, 'porduct_name', '外箱裝精選商品', { fontPt: 20.0 }),
        mkBc('b_bc', 3.0, 16.5, 64.0, 22.0, 5, 16.0, 9.0),
        mkTxt('b_date', '效期', 2.5, 40.5, 36.0, 6.5, 'valid_date', '20261231', { fontPt: 11.0, bold: false, widthScale: 80 }),
        mkTxt('b_price', '售價', 40.0, 39.5, 27.5, 7.5, 'price', '350', { fontPt: 15.0, align: 'right', prefix: '$', suffix: '元' })
      ]
    }
  ];
}

if ($('btn-seed-std-templates')) {
  $('btn-seed-std-templates').onclick = async () => {
    if (!auth.currentUser) return toast('err', '請先登入管理員或倉管帳號');
    const stdList = buildStoreStandardTemplates();
    const existingNames = new Set(cloudTemplates.map(t => t.name));
    let added = 0;
    try {
      const nowIso = new Date().toISOString();
      for (const tpl of stdList) {
        if (existingNames.has(tpl.name)) continue;
        await addDoc(collection(db, 'label_templates'), {
          ...tpl,
          createdAt: serverTimestamp(),
          createdBy: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser.uid
        });
        added++;
      }
      toast('ok', added > 0 ? `已寫入 ${added} 套本店標準貼紙範本至雲端範本庫！` : '6 套標準貼紙範本已全數存在於雲端範本庫中');
    } catch (err) {
      toast('err', '寫入標準範本失敗：' + (err?.message || err));
    }
  };
}

// ================= v1.34.6 類 Word 4 層自由拖曳改尺寸互動 =================
let dragResizeMode = 'lock-font'; // 'lock-font' | 'scale-font'

if ($('tb-resize-mode-toggle')) {
  $('tb-resize-mode-toggle').onclick = () => {
    dragResizeMode = dragResizeMode === 'lock-font' ? 'scale-font' : 'lock-font';
    const btn = $('tb-resize-mode-toggle');
    btn.dataset.mode = dragResizeMode;
    btn.textContent = dragResizeMode === 'lock-font' ? '🔒 鎖定字級' : '🔍 等比縮放字級';
    btn.style.background = dragResizeMode === 'lock-font' ? '#f0f9ff' : '#fef3c7';
    btn.style.borderColor = dragResizeMode === 'lock-font' ? '#0284c7' : '#d97706';
    btn.style.color = dragResizeMode === 'lock-font' ? '#0369a1' : '#92400e';
    toast('ok', dragResizeMode === 'lock-font' ? '改尺寸時將鎖定字級，僅拉寬/拉高版框' : '改尺寸時將等比縮放文字字級與欄寬');
  };
}

function snapMm(val, altKey) {
  const step = altKey ? 0.1 : 0.5;
  return Math.round(val / step) * step;
}

function showDragSizeTip(text, clientX, clientY) {
  let tip = document.getElementById('bt-drag-size-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'bt-drag-size-tip';
    document.body.appendChild(tip);
  }
  tip.textContent = text;
  tip.style.left = `${Math.min(window.innerWidth - 180, clientX + 14)}px`;
  tip.style.top = `${Math.max(8, clientY - 30)}px`;
  tip.classList.remove('hidden');
}

function hideDragSizeTip() {
  const tip = document.getElementById('bt-drag-size-tip');
  if (tip) tip.classList.add('hidden');
}

function scaleTableFonts(obj, factor) {
  if (!obj || obj.type !== 'table' || !Number.isFinite(factor) || factor <= 0) return;
  obj.fontPt = Math.max(4, Math.min(200, Math.round((Number(obj.fontPt) || 12) * factor * 10) / 10));
  if (Array.isArray(obj.cells)) {
    obj.cells.forEach(row => {
      if (!Array.isArray(row)) return;
      row.forEach(cell => {
        if (cell && typeof cell === 'object' && Array.isArray(cell.runs)) {
          cell.runs.forEach(rn => {
            rn.sizePt = Math.max(4, Math.min(200, Math.round((Number(rn.sizePt) || 12) * factor * 10) / 10));
          });
        }
      });
    });
  }
}

// ② 表格內部欄線 (col-resize) 與列線 (row-resize) 自由拖曳
function attachTableDragGrips(el, obj, ppm) {
  const cols = Math.max(1, Number(obj.cols) || 2);
  const rows = Math.max(1, Number(obj.rows) || 1);
  const totalW = Math.max(1, Number(obj.w) || 80);
  const totalH = Math.max(1, Number(obj.h) || 28);
  const colWidths = Array.isArray(obj.colWidthsMm) && obj.colWidthsMm.length === cols
    ? obj.colWidthsMm.map(Number)
    : Array(cols).fill(totalW / cols);
  const rowHeights = Array.isArray(obj.rowHeightsMm) && obj.rowHeightsMm.length === rows
    ? obj.rowHeightsMm.map(Number)
    : Array(rows).fill(totalH / rows);
  const sumW = colWidths.reduce((s, v) => s + v, 0) || totalW;
  const sumH = rowHeights.reduce((s, v) => s + v, 0) || totalH;

  // 垂直欄分隔線把手
  let accW = 0;
  for (let c = 0; c < cols - 1; c++) {
    accW += colWidths[c];
    const grip = document.createElement('div');
    grip.className = 'bt-tbl-col-grip';
    grip.style.left = `${(accW / sumW) * 100}%`;
    grip.title = '拖曳調整欄寬（按住 Shift 擴展表格總寬，Alt 精確至 0.1mm）';
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      pushUndo();
      const startX = e.clientX;
      const origLeft = colWidths[c];
      const origRight = colWidths[c + 1];
      const origTotal = totalW;
      const curPpm = pxPerMm();

      const onMove = ev => {
        const dxMm = (ev.clientX - startX) / curPpm;
        let nextLeft = Math.max(4, snapMm(origLeft + dxMm, ev.altKey));
        const nextCols = colWidths.slice();
        if (ev.shiftKey) {
          nextCols[c] = Math.round(nextLeft * 100) / 100;
          obj.colWidthsMm = nextCols;
          obj.w = Math.round(nextCols.reduce((s, v) => s + v, 0) * 100) / 100;
          showDragSizeTip(`第 ${c + 1} 欄 ${nextCols[c].toFixed(1)} mm ｜ 總寬 ${obj.w.toFixed(1)} mm`, ev.clientX, ev.clientY);
        } else {
          const maxLeft = Math.max(4, origLeft + origRight - 4);
          nextLeft = Math.min(maxLeft, nextLeft);
          const nextRight = Math.max(4, origLeft + origRight - nextLeft);
          nextCols[c] = Math.round(nextLeft * 100) / 100;
          nextCols[c + 1] = Math.round(nextRight * 100) / 100;
          obj.colWidthsMm = nextCols;
          obj.w = origTotal;
          showDragSizeTip(`左欄 ${nextCols[c].toFixed(1)} mm ｜ 右欄 ${nextCols[c + 1].toFixed(1)} mm`, ev.clientX, ev.clientY);
        }
        el.style.width = `${obj.w * curPpm}px`;
        const rec = dbRecords[curRecIdx] || {};
        el.innerHTML = buildTableHtml(obj, rec, false, curPpm);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        hideDragSizeTip();
        renderCanvas();
        saveLocalDraft();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    el.appendChild(grip);
  }

  // 水平列分隔線把手
  let accH = 0;
  for (let r = 0; r < rows; r++) {
    accH += rowHeights[r];
    const grip = document.createElement('div');
    grip.className = 'bt-tbl-row-grip';
    grip.style.top = `${(accH / sumH) * 100}%`;
    grip.title = '拖曳調整列高（Alt 精確至 0.1mm）';
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      pushUndo();
      const startY = e.clientY;
      const origH = rowHeights[r];
      const curPpm = pxPerMm();

      const onMove = ev => {
        const dyMm = (ev.clientY - startY) / curPpm;
        const nextH = Math.max(4, snapMm(origH + dyMm, ev.altKey));
        const nextRows = rowHeights.slice();
        nextRows[r] = Math.round(nextH * 100) / 100;
        obj.rowHeightsMm = nextRows;
        obj.h = Math.round(nextRows.reduce((s, v) => s + v, 0) * 100) / 100;
        el.style.height = `${obj.h * curPpm}px`;
        const rec = dbRecords[curRecIdx] || {};
        el.innerHTML = buildTableHtml(obj, rec, false, curPpm);
        showDragSizeTip(`第 ${r + 1} 列高 ${nextRows[r].toFixed(1)} mm ｜ 總高 ${obj.h.toFixed(1)} mm`, ev.clientX, ev.clientY);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        hideDragSizeTip();
        renderCanvas();
        saveLocalDraft();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    el.appendChild(grip);
  }
}

// ① 標籤／價卡畫布外框把手 (e / s / se) — 預設鎖定紙張尺寸，避免 A4 / 貨架小卡 / 大卡被誤拖變形
const PAGE_LOCK_KEY = 'fycd_labels_lock_page_v1';
let stageResizeLocked = localStorage.getItem(PAGE_LOCK_KEY) !== '0';

function syncStageLockUI() {
  const stage = $('bt-label-stage');
  if (stage) stage.classList.toggle('page-size-locked', stageResizeLocked);
  const btn = $('tb-lock-page-toggle');
  if (btn) {
    btn.textContent = stageResizeLocked ? '🔒 鎖定紙張' : '🔓 可拖紙張';
    btn.style.background = stageResizeLocked ? '#ecfdf5' : '#fef3c7';
    btn.style.borderColor = stageResizeLocked ? '#059669' : '#d97706';
    btn.style.color = stageResizeLocked ? '#047857' : '#92400e';
  }
}

if ($('tb-lock-page-toggle')) {
  $('tb-lock-page-toggle').onclick = () => {
    stageResizeLocked = !stageResizeLocked;
    try { localStorage.setItem(PAGE_LOCK_KEY, stageResizeLocked ? '1' : '0'); } catch {}
    syncStageLockUI();
    toast('ok', stageResizeLocked
      ? '已鎖定紙張尺寸（A4／標籤外框不可再誤拖變形）'
      : '已解鎖紙張外框（可拖曳右側／底部把手自由調整尺寸）');
  };
}

function mountStageResizeHandles() {
  const stage = $('bt-label-stage');
  syncStageLockUI();
  if (!stage || stage.dataset.resizeBound) return;
  stage.dataset.resizeBound = '1';

  ['e', 's', 'se'].forEach(dir => {
    const h = document.createElement('div');
    h.className = `bt-stage-handle ${dir}`;
    h.title = '拖曳自由調整單張標籤尺寸（Shift 鎖比例、Alt 精確 0.1mm）';
    h.addEventListener('pointerdown', e => {
      if (stageResizeLocked) {
        toast('info', '頁面尺寸已鎖定，若需手動拖曳紙張請點上方「🔒 鎖定紙張」解鎖');
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      pushUndo();
      const p = template.page;
      const startX = e.clientX;
      const startY = e.clientY;
      const origLW = Number(p.labelWidth) || Number(p.pageWidth) || 99;
      const origLH = Number(p.labelHeight) || Number(p.pageHeight) || 15;
      const aspect = origLW / Math.max(1, origLH);
      const curPpm = pxPerMm();
      const isSingle = (Number(p.rows) || 1) === 1 && (Number(p.cols) || 1) === 1;
      const origObjs = clone(template.objects || []);

      const onMove = ev => {
        let nextW = origLW;
        let nextH = origLH;
        if (dir === 'e' || dir === 'se') {
          nextW = Math.max(10, snapMm(origLW + (ev.clientX - startX) / curPpm, ev.altKey));
        }
        if (dir === 's' || dir === 'se') {
          nextH = Math.max(8, snapMm(origLH + (ev.clientY - startY) / curPpm, ev.altKey));
        }
        if (ev.shiftKey && dir === 'se') {
          nextH = Math.max(8, Math.round((nextW / aspect) * 10) / 10);
        }
        p.labelWidth = Math.round(nextW * 100) / 100;
        p.labelHeight = Math.round(nextH * 100) / 100;
        if (isSingle) {
          p.pageWidth = p.labelWidth;
          p.pageHeight = p.labelHeight;
        } else {
          const ml = Number(p.marginLeft) || 0;
          const mr = Number(p.marginRight) || 0;
          const mt = Number(p.marginTop) || 0;
          const mb = Number(p.marginBottom) || 0;
          p.cols = Math.max(1, Math.floor(((Number(p.pageWidth) || 210) - ml - mr + 0.5) / Math.max(5, p.labelWidth + (Number(p.gapHorz) || 0))));
          p.rows = Math.max(1, Math.floor(((Number(p.pageHeight) || 297) - mt - mb + 0.5) / Math.max(5, p.labelHeight + (Number(p.gapVert) || 0))));
        }

        const scaleX = p.labelWidth / Math.max(1, origLW);
        const scaleY = p.labelHeight / Math.max(1, origLH);
        const fontScale = (ev.ctrlKey || dragResizeMode === 'scale-font') ? Math.min(scaleX, scaleY) : 1;

        template.objects = origObjs.map(o => {
          const copy = clone(o);
          if (copy.type === 'table') {
            copy.w = Math.round(o.w * scaleX * 100) / 100;
            copy.h = Math.round(o.h * scaleY * 100) / 100;
            if (Array.isArray(o.colWidthsMm)) copy.colWidthsMm = o.colWidthsMm.map(v => Math.round(v * scaleX * 100) / 100);
            if (Array.isArray(o.rowHeightsMm)) copy.rowHeightsMm = o.rowHeightsMm.map(v => Math.round(v * scaleY * 100) / 100);
            if (fontScale !== 1) scaleTableFonts(copy, fontScale);
          } else if (fontScale !== 1) {
            copy.x = Math.round(o.x * scaleX * 100) / 100;
            copy.y = Math.round(o.y * scaleY * 100) / 100;
            copy.w = Math.round(o.w * scaleX * 100) / 100;
            copy.h = Math.round(o.h * scaleY * 100) / 100;
            if (copy.type === 'text') copy.fontPt = Math.max(3, Math.round((Number(o.fontPt) || 8) * fontScale * 10) / 10);
          }
          return copy;
        });

        stage.style.width = `${p.labelWidth * curPpm}px`;
        stage.style.height = `${p.labelHeight * curPpm}px`;
        showDragSizeTip(`寬 ${p.labelWidth.toFixed(1)} mm × 高 ${p.labelHeight.toFixed(1)} mm${isSingle ? '' : `（${p.rows}×${p.cols}格）`}`, ev.clientX, ev.clientY);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        hideDragSizeTip();
        renderCanvas();
        saveLocalDraft();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    stage.appendChild(h);
  });
}

// ④ 尺規邊距滑塊 (marginLeft / marginTop)
function mountRulerMarginSliders() {
  const rTop = $('bt-ruler-top');
  const rLeft = $('bt-ruler-left');
  if (!rTop || !rLeft || !template?.page) return;
  const p = template.page;
  const curPpm = pxPerMm();
  rTop.querySelectorAll('.bt-ruler-margin-handle').forEach(n => n.remove());
  rLeft.querySelectorAll('.bt-ruler-margin-handle').forEach(n => n.remove());

  const ml = document.createElement('div');
  ml.className = 'bt-ruler-margin-handle top-l';
  ml.style.left = `${(Number(p.marginLeft) || 0) * curPpm}px`;
  ml.title = '拖曳調整左邊距 (marginLeft)';
  ml.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    const startX = e.clientX;
    const orig = Number(p.marginLeft) || 0;
    const onMove = ev => {
      p.marginLeft = Math.max(0, Math.round(snapMm(orig + (ev.clientX - startX) / pxPerMm(), ev.altKey) * 100) / 100);
      ml.style.left = `${p.marginLeft * pxPerMm()}px`;
      showDragSizeTip(`左邊距 ${p.marginLeft.toFixed(1)} mm`, ev.clientX, ev.clientY);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      hideDragSizeTip();
      renderCanvas();
      saveLocalDraft();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  rTop.appendChild(ml);

  const mt = document.createElement('div');
  mt.className = 'bt-ruler-margin-handle left-t';
  mt.style.top = `${(Number(p.marginTop) || 0) * curPpm}px`;
  mt.title = '拖曳調整上邊距 (marginTop)';
  mt.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    const startY = e.clientY;
    const orig = Number(p.marginTop) || 0;
    const onMove = ev => {
      p.marginTop = Math.max(0, Math.round(snapMm(orig + (ev.clientY - startY) / pxPerMm(), ev.altKey) * 100) / 100);
      mt.style.top = `${p.marginTop * pxPerMm()}px`;
      showDragSizeTip(`上邊距 ${p.marginTop.toFixed(1)} mm`, ev.clientX, ev.clientY);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      hideDragSizeTip();
      renderCanvas();
      saveLocalDraft();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  rLeft.appendChild(mt);

  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const mr = document.createElement('div');
  mr.className = 'bt-ruler-margin-handle top-r';
  mr.style.left = `${Math.max(0, pageW - (Number(p.marginRight) || 0)) * curPpm}px`;
  mr.title = '拖曳調整右邊距 (marginRight)';
  mr.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    const startX = e.clientX;
    const orig = Number(p.marginRight) || 0;
    const onMove = ev => {
      p.marginRight = Math.max(0, Math.round(snapMm(orig - (ev.clientX - startX) / pxPerMm(), ev.altKey) * 100) / 100);
      mr.style.left = `${Math.max(0, pageW - p.marginRight) * pxPerMm()}px`;
      showDragSizeTip(`右邊距 ${p.marginRight.toFixed(1)} mm`, ev.clientX, ev.clientY);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      hideDragSizeTip();
      renderCanvas();
      saveLocalDraft();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  rTop.appendChild(mr);

  const mb = document.createElement('div');
  mb.className = 'bt-ruler-margin-handle left-b';
  mb.style.top = `${Math.max(0, pageH - (Number(p.marginBottom) || 0)) * curPpm}px`;
  mb.title = '拖曳調整下邊距 (marginBottom)';
  mb.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    const startY = e.clientY;
    const orig = Number(p.marginBottom) || 0;
    const onMove = ev => {
      p.marginBottom = Math.max(0, Math.round(snapMm(orig - (ev.clientY - startY) / pxPerMm(), ev.altKey) * 100) / 100);
      mb.style.top = `${Math.max(0, pageH - p.marginBottom) * pxPerMm()}px`;
      showDragSizeTip(`下邊距 ${p.marginBottom.toFixed(1)} mm`, ev.clientX, ev.clientY);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      hideDragSizeTip();
      renderCanvas();
      saveLocalDraft();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  rLeft.appendChild(mb);
}

// 原地浮動 <textarea> 雙行文字編輯器（取代 window.prompt()）
function openInlineTextEditor(el, obj, ss) {
  const stage = $('bt-label-stage');
  if (!stage) return;
  stage.querySelectorAll('.bt-inline-textarea').forEach(n => n.remove());
  const ppm = pxPerMm();
  const ptToMm = 25.4 / 72;
  const ta = document.createElement('textarea');
  ta.className = 'bt-inline-textarea';
  ta.value = ss.value || '';
  ta.style.left = el.style.left;
  ta.style.top = el.style.top;
  ta.style.width = `${Math.max(60, (Number(obj.w) || 20) * ppm)}px`;
  ta.style.height = `${Math.max(28, (Number(obj.h) || 8) * ppm + 8)}px`;
  ta.style.fontFamily = `"${obj.fontFamily || 'Microsoft JhengHei'}", sans-serif`;
  ta.style.fontSize = `${Math.max(10, (Number(obj.fontPt) || 8) * ptToMm * ppm)}px`;
  ta.style.fontWeight = obj.bold ? '700' : '400';
  ta.style.textAlign = obj.align || 'left';

  let closed = false;
  const commit = save => {
    if (closed) return;
    closed = true;
    ta.remove();
    if (save && ta.value !== (ss.value || '')) {
      pushUndo();
      ss.value = ta.value;
      saveLocalDraft();
    }
    renderCanvas();
  };
  ta.addEventListener('blur', () => commit(true));
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(true); }
  });
  stage.appendChild(ta);
  ta.focus();
  ta.select();
}

// Shift+點選多選視覺狀態與浮動對齊工具列同步
function syncMultiSelectUI() {
  const bar = $('bt-align-bar');
  const cnt = $('bt-align-count');
  document.querySelectorAll('#bt-label-stage .bt-obj').forEach(node => {
    node.classList.toggle('multi-selected', selectedObjIds.size > 1 && selectedObjIds.has(node.dataset.objId));
  });
  if (bar && cnt) {
    const show = selectedObjIds.size >= 2;
    bar.classList.toggle('hidden', !show);
    if (show) cnt.textContent = `已選 ${selectedObjIds.size} 項`;
  }
}

function getMultiSelectedObjects() {
  return (template.objects || []).filter(o => selectedObjIds.has(o.id));
}

if ($('bt-align-bar')) {
  $('bt-align-bar').querySelectorAll('[data-align-op]').forEach(btn => {
    btn.onclick = () => {
      const op = btn.dataset.alignOp;
      if (op === 'clear') {
        selectedObjIds.clear();
        syncMultiSelectUI();
        return;
      }
      const objs = getMultiSelectedObjects();
      if (objs.length < 2) return;
      pushUndo();
      const minX = Math.min(...objs.map(o => Number(o.x) || 0));
      const minY = Math.min(...objs.map(o => Number(o.y) || 0));
      const maxR = Math.max(...objs.map(o => (Number(o.x) || 0) + (Number(o.w) || 0)));
      const maxB = Math.max(...objs.map(o => (Number(o.y) || 0) + (Number(o.h) || 0)));
      const midX = (minX + maxR) / 2;
      const midY = (minY + maxB) / 2;

      if (op === 'left') objs.forEach(o => { o.x = Math.round(minX * 100) / 100; });
      else if (op === 'hcenter') objs.forEach(o => { o.x = Math.round((midX - (Number(o.w) || 0) / 2) * 100) / 100; });
      else if (op === 'right') objs.forEach(o => { o.x = Math.round((maxR - (Number(o.w) || 0)) * 100) / 100; });
      else if (op === 'top') objs.forEach(o => { o.y = Math.round(minY * 100) / 100; });
      else if (op === 'vcenter') objs.forEach(o => { o.y = Math.round((midY - (Number(o.h) || 0) / 2) * 100) / 100; });
      else if (op === 'bottom') objs.forEach(o => { o.y = Math.round((maxB - (Number(o.h) || 0)) * 100) / 100; });
      else if (op === 'distH' && objs.length >= 3) {
        const sorted = [...objs].sort((a, b) => (Number(a.x) || 0) - (Number(b.x) || 0));
        const totalObjW = sorted.reduce((s, o) => s + (Number(o.w) || 0), 0);
        const gap = Math.max(0, (maxR - minX - totalObjW) / (sorted.length - 1));
        let curX = minX;
        sorted.forEach(o => { o.x = Math.round(curX * 100) / 100; curX += (Number(o.w) || 0) + gap; });
      } else if (op === 'distV' && objs.length >= 3) {
        const sorted = [...objs].sort((a, b) => (Number(a.y) || 0) - (Number(b.y) || 0));
        const totalObjH = sorted.reduce((s, o) => s + (Number(o.h) || 0), 0);
        const gap = Math.max(0, (maxB - minY - totalObjH) / (sorted.length - 1));
        let curY = minY;
        sorted.forEach(o => { o.y = Math.round(curY * 100) / 100; curY += (Number(o.h) || 0) + gap; });
      }
      renderCanvas();
      syncMultiSelectUI();
      saveLocalDraft();
    };
  });
}

// 九宮格定位錨點
if ($('insp-anchor-grid')) {
  $('insp-anchor-grid').querySelectorAll('[data-anchor]').forEach(btn => {
    btn.onclick = () => {
      const o = getSelectedObj();
      if (!o) return;
      pushUndo();
      const lw = Number(template.page?.labelWidth) || Number(template.page?.pageWidth) || 30;
      const lh = Number(template.page?.labelHeight) || Number(template.page?.pageHeight) || 15;
      const ow = Number(o.w) || 0;
      const oh = Number(o.h) || 0;
      const a = btn.dataset.anchor;
      const pad = 0.5;
      if (a.endsWith('l')) o.x = pad;
      else if (a.endsWith('c')) o.x = Math.round(((lw - ow) / 2) * 100) / 100;
      else if (a.endsWith('r')) o.x = Math.round(Math.max(0, lw - ow - pad) * 100) / 100;
      if (a.startsWith('t')) o.y = pad;
      else if (a.startsWith('m')) o.y = Math.round(((lh - oh) / 2) * 100) / 100;
      else if (a.startsWith('b')) o.y = Math.round(Math.max(0, lh - oh - pad) * 100) / 100;
      renderCanvas();
      saveLocalDraft();
    };
  });
}

// 頁面初始化與重繪時確保掛上舞台把手與尺規邊距滑塊
setTimeout(() => {
  mountStageResizeHandles();
  mountRulerMarginSliders();
  syncMultiSelectUI();
}, 300);

// ================= v1.34.6 Plan A：輕量可編輯資料表 (#view-grid) =================
const GRID_LISTS_KEY = 'fycd_label_grid_lists_v1';
const GRID_COLS = [
  { key: 'company', label: '公司/廠商' },
  { key: 'porduct_name', label: '品名' },
  { key: 'barcode', label: '條碼' },
  { key: 'price', label: '售價' },
  { key: 'weight', label: '重量/規格' },
  { key: 'unit', label: '單位' },
  { key: 'veget', label: '素別' },
  { key: 'valid_date', label: '效期' },
  { key: 'category', label: '分類' },
  { key: 'print', label: '印張數', type: 'number' }
];

function updateGridStatusBar() {
  const bar = $('grid-status-bar');
  if (!bar) return;
  const total = dbRecords.length;
  const selCount = dbRecords.reduce((acc, _, i) => acc + (recordSelectedSet.has(i) ? 1 : 0), 0);
  const sumPrints = dbRecords.reduce((acc, r, i) => acc + (recordSelectedSet.has(i) ? (Math.max(0, Number(r.print) || 0)) : 0), 0);
  bar.textContent = `共 ${total} 筆紀錄｜已勾選 ${selCount} 筆｜預計列印總張數：${sumPrints} 張（修改儲存格即自動同步至設計畫布與預覽）`;
}

function bindGridTbodyDelegation(tbody) {
  if (!tbody || tbody.dataset.delegatedBound) return;
  tbody.dataset.delegatedBound = '1';

  tbody.addEventListener('focusin', e => {
    const inp = e.target.closest?.('input[data-gkey]');
    if (!inp) return;
    inp.style.borderColor = '#0284c7';
    inp.style.background = '#f0f9ff';
  });
  tbody.addEventListener('focusout', e => {
    const inp = e.target.closest?.('input[data-gkey]');
    if (!inp) return;
    inp.style.borderColor = 'transparent';
    inp.style.background = 'transparent';
  });
  tbody.addEventListener('input', e => {
    const inp = e.target.closest?.('input[data-gkey]');
    if (!inp) return;
    const r = Number(inp.dataset.gr);
    const key = inp.dataset.gkey;
    const val = key === 'print' ? Math.max(0, Number(inp.value) || 0) : inp.value;
    if (!dbRecords[r]) return;
    dbRecords[r][key] = val;
    if (key === 'porduct_name') dbRecords[r].product_name = val;
    if (key === 'company') dbRecords[r].supplier = val;
    dbRecordsVersion += 1;
    if (key === 'print') bumpPackVersion();
    updateGridStatusBar();
    updateRecNavUI();
  });
  tbody.addEventListener('paste', e => {
    const inp = e.target.closest?.('input[data-gkey]');
    if (!inp) return;
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();
    const startR = Number(inp.dataset.gr);
    const startC = Number(inp.dataset.gc);
    const lines = text.replace(/\r/g, '').split('\n').filter(l => l.length > 0);
    lines.forEach((line, lr) => {
      const cols = line.split('\t');
      const tr = startR + lr;
      while (dbRecords.length <= tr) {
        dbRecords.push({ company: '', porduct_name: '', product_name: '', barcode: '', price: '', weight: '', unit: '', veget: '', valid_date: '', category: '', note: '', print: 1 });
        recordSelectedSet.add(dbRecords.length - 1);
      }
      cols.forEach((cellVal, lc) => {
        const tc = startC + lc;
        if (tc >= GRID_COLS.length) return;
        const k = GRID_COLS[tc].key;
        const clean = k === 'print' ? Math.max(0, Number(cellVal) || 1) : cellVal.trim();
        dbRecords[tr][k] = clean;
        if (k === 'porduct_name') dbRecords[tr].product_name = clean;
        if (k === 'company') dbRecords[tr].supplier = clean;
      });
    });
    dbRecordsVersion += 1;
    bumpPackVersion();
    renderInlineGridView();
    updateRecNavUI();
    toast('ok', `已貼上 ${lines.length} 列 Excel 資料！`);
  });
  tbody.addEventListener('change', e => {
    const chk = e.target.closest?.('input[data-gchk]');
    if (!chk) return;
    const r = Number(chk.dataset.gchk);
    if (chk.checked) recordSelectedSet.add(r);
    else recordSelectedSet.delete(r);
    bumpPackVersion();
    const chkAll = $('grid-check-all');
    if (chkAll) chkAll.checked = dbRecords.length > 0 && recordSelectedSet.size >= dbRecords.length;
    updateGridStatusBar();
  });
  tbody.addEventListener('click', e => {
    const btn = e.target.closest?.('button[data-gdel]');
    if (!btn) return;
    const r = Number(btn.dataset.gdel);
    dbRecords.splice(r, 1);
    recordSelectedSet = new Set(dbRecords.map((_, idx) => idx));
    if (curRecIdx >= dbRecords.length) curRecIdx = Math.max(0, dbRecords.length - 1);
    dbRecordsVersion += 1;
    bumpPackVersion();
    renderInlineGridView();
    updateRecNavUI();
  });
}

function renderInlineGridView() {
  const tbody = $('bt-grid-tbody');
  if (!tbody) return;
  bindGridTbodyDelegation(tbody);
  if (!dbRecords.length) {
    dbRecords = [{ company: '', porduct_name: '', product_name: '', barcode: '', price: '', weight: '', unit: '包', veget: '全素', valid_date: '', category: '', note: '', print: 1 }];
    recordSelectedSet.add(0);
  }
  const escAttr = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  tbody.innerHTML = dbRecords.map((rec, ri) => {
    const checked = recordSelectedSet.has(ri) ? 'checked' : '';
    const cellsHtml = GRID_COLS.map((col, ci) => {
      const val = col.key === 'porduct_name'
        ? (rec.porduct_name ?? rec.product_name ?? '')
        : (col.key === 'company' ? (rec.company ?? rec.supplier ?? '') : (rec[col.key] ?? ''));
      return `<td style="padding:2px;"><input type="${col.type || 'text'}" data-gr="${ri}" data-gc="${ci}" data-gkey="${col.key}" value="${escAttr(val)}" class="bt-input-sm" style="width:100%;border:1px solid transparent;background:transparent;padding:3px 5px;font-size:12px;" /></td>`;
    }).join('');
    return `<tr>
      <td style="text-align:center;"><input type="checkbox" data-gchk="${ri}" ${checked} /></td>
      <td style="text-align:center;color:#64748b;font-size:11px;">${ri + 1}</td>
      ${cellsHtml}
      <td style="text-align:center;"><button type="button" class="bt-btn" data-gdel="${ri}" title="刪除此列" style="color:#b91c1c;padding:2px 6px;">✕</button></td>
    </tr>`;
  }).join('');

  const chkAll = $('grid-check-all');
  if (chkAll) chkAll.checked = dbRecords.length > 0 && recordSelectedSet.size >= dbRecords.length;
  updateGridStatusBar();
}

if ($('grid-check-all')) {
  $('grid-check-all').onchange = e => {
    const checked = Boolean(e.target.checked);
    recordSelectedSet = checked ? new Set(dbRecords.map((_, i) => i)) : new Set();
    $('bt-grid-tbody')?.querySelectorAll('input[data-gchk]').forEach(chk => {
      chk.checked = checked;
    });
    updateGridStatusBar();
  };
}
if ($('grid-add-row')) {
  $('grid-add-row').onclick = () => {
    dbRecords.push({ company: '崇元', porduct_name: '', product_name: '', barcode: '', price: '', weight: '', unit: '包', veget: '全素', valid_date: '', category: '', print: 1 });
    recordSelectedSet.add(dbRecords.length - 1);
    renderInlineGridView();
    updateRecNavUI();
  };
}
if ($('grid-load-products')) {
  $('grid-load-products').onclick = () => {
    if (!sysProducts.length) return toast('err', '尚未載入商品主檔（請確認已登入）');
    const rows = sysProducts.map(p => {
      const f = extractProductShelfFields(p);
      return {
        company: f.company,
        supplier: f.supplier,
        porduct_name: f.cleanName,
        product_name: f.cleanName,
        barcode: p.barcode || '',
        price: normalizeCellValue(p.price ?? ''),
        weight: f.weight,
        unit: f.unit,
        veget: f.veget || '全素',
        valid_date: '',
        category: p.category || '',
        print: 1
      };
    });
    setActiveRecords(`智慧核商品主檔 (${rows.length} 筆)`, rows);
    renderInlineGridView();
    toast('ok', `已帶入 ${rows.length} 筆商品主檔至資料表（修改不會動到原主檔）`);
  };
}
if ($('grid-save-list')) {
  $('grid-save-list').onclick = async () => {
    const name = await uiPrompt('請輸入要儲存的常用資料表名稱：', `常用清單_${getTaipeiDateISO()}`);
    if (!name || !name.trim()) return;
    try {
      const store = JSON.parse(localStorage.getItem(GRID_LISTS_KEY) || '{}');
      store[name.trim()] = dbRecords;
      localStorage.setItem(GRID_LISTS_KEY, JSON.stringify(store));
      toast('ok', `已儲存常用清單「${name.trim()}」（${dbRecords.length} 筆）`);
    } catch {
      toast('err', '儲存清單失敗（可能超出瀏覽器本機容量）');
    }
  };
}
if ($('grid-load-list')) {
  $('grid-load-list').onclick = async () => {
    const store = JSON.parse(localStorage.getItem(GRID_LISTS_KEY) || '{}');
    const names = Object.keys(store);
    if (!names.length) return toast('err', '尚無已存的常用清單');
    const pick = await uiPrompt(`請輸入要載入的清單名稱：\n${names.map((n, i) => `${i + 1}. ${n} (${store[n].length} 筆)`).join('\n')}`, names[0]);
    if (!pick) return;
    const key = store[pick.trim()] ? pick.trim() : names[(parseInt(pick, 10) || 1) - 1];
    if (!key || !store[key]) return toast('err', '找不到該清單名稱');
    setActiveRecords(key, clone(store[key]));
    renderInlineGridView();
    toast('ok', `已載入常用清單「${key}」`);
  };
}
if ($('grid-export-csv')) {
  $('grid-export-csv').onclick = () => {
    const header = GRID_COLS.map(c => c.label).join(',');
    const csvRows = dbRecords.map(r => GRID_COLS.map(c => `"${String(r[c.key] ?? '').replace(/"/g, '""')}"`).join(','));
    const blob = new Blob(['\uFEFF' + [header, ...csvRows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `崇元標籤資料表_${getTaipeiDateISO()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  };
}
if ($('grid-clear-all')) {
  $('grid-clear-all').onclick = async () => {
    if (!await uiConfirm('確定要清空資料表內所有列嗎？', { danger: true, okText: '清空' })) return;
    dbRecords = [{ company: '', porduct_name: '', product_name: '', barcode: '', price: '', weight: '', unit: '包', veget: '全素', valid_date: '', category: '', print: 1 }];
    recordSelectedSet = new Set([0]);
    curRecIdx = 0;
    renderInlineGridView();
    updateRecNavUI();
  };
}
if ($('grid-print-selected')) {
  $('grid-print-selected').onclick = () => {
    if (!recordSelectedSet.size) return toast('err', '請先勾選至少 1 筆商品');
    updateRecNavUI();
    openPrintDialog();
  };
}

// 原生 .xlsx / .docx 匯出與 Google Drive (Docs / Sheets) 直傳
function getGridMatrix() {
  const header = GRID_COLS.map(c => c.label);
  const rows = dbRecords.map(r => GRID_COLS.map(c =>
    c.key === 'porduct_name'
      ? (r.porduct_name ?? r.product_name ?? '')
      : (c.key === 'company' ? (r.company ?? r.supplier ?? '') : (r[c.key] ?? ''))
  ));
  return [header, ...rows];
}

if ($('grid-export-xlsx')) {
  $('grid-export-xlsx').onclick = async () => {
    try {
      await downloadMatrixAsXlsx(`崇元標籤資料表_${getTaipeiDateISO()}.xlsx`, getGridMatrix(), '標籤資料');
      toast('ok', '已匯出原生 Excel (.xlsx) 檔案！');
    } catch (err) {
      toast('err', '匯出 .xlsx 失敗：' + (err?.message || err));
    }
  };
}

if ($('grid-upload-gsheets')) {
  $('grid-upload-gsheets').onclick = async () => {
    try {
      const blob = await buildXlsxBlob(getGridMatrix(), '標籤資料');
      toast('ok', '正在開啟 Google 授權並上傳至 Google Sheets…');
      const res = await uploadToGoogleDriveAndOpen({
        blob,
        name: `崇元標籤資料表_${getTaipeiDateISO()}.xlsx`,
        targetMimeType: 'application/vnd.google-apps.spreadsheet',
        GoogleAuthProvider,
        signInWithPopup,
        auth
      });
      toast('ok', `已建立 Google Sheets：「${res.name}」`);
    } catch (err) {
      toast('err', err?.message || String(err));
    }
  };
}

function getSelectedRecordsForExport() {
  const list = dbRecords.filter((_, i) => recordSelectedSet.has(i));
  return list.length ? list : (dbRecords.length ? dbRecords : [{}]);
}

if ($('btn-tbl-export-docx')) {
  $('btn-tbl-export-docx').onclick = () => {
    try {
      const blob = buildLabelTableDocxBlob(template, getSelectedRecordsForExport());
      triggerBlobDownload(blob, `${(template.name || '貨架價卡').replace(/[\\/:*?"<>|]/g, '_')}_${getTaipeiDateISO()}.docx`);
      toast('ok', '已匯出原生 .docx 文件！可直接用文書軟體或 Google Docs 開啟');
    } catch (err) {
      toast('err', '匯出 .docx 失敗：' + (err?.message || err));
    }
  };
}

if ($('btn-tbl-upload-gdocs')) {
  $('btn-tbl-upload-gdocs').onclick = async () => {
    try {
      const blob = buildLabelTableDocxBlob(template, getSelectedRecordsForExport());
      toast('ok', '正在開啟 Google 授權並上傳至 Google Docs…');
      const res = await uploadToGoogleDriveAndOpen({
        blob,
        name: `${(template.name || '貨架價卡').replace(/[\\/:*?"<>|]/g, '_')}_${getTaipeiDateISO()}.docx`,
        targetMimeType: 'application/vnd.google-apps.document',
        GoogleAuthProvider,
        signInWithPopup,
        auth
      });
      toast('ok', `已建立 Google Docs：「${res.name}」`);
    } catch (err) {
      toast('err', err?.message || String(err));
    }
  };
}

// ================= 快速選取系統商品印製貨架標籤（小卡／大卡／標價卡・A4 直橫印自動排滿） =================
let qsPreset = 'shelf_small';
const qsSelectedIds = new Set();
const qsOverrides = new Map(); // productId -> { name, rawName, weight, unit, veget, copies }
let qsProdMapRef = null;
let qsProdMap = new Map();
let qsSearchTimer = null;

function round2Mm(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function getQsPresetSpec(preset, orient = 'landscape') {
  const isP = orient === 'portrait';
  if (preset === 'shelf_small') {
    return isP
      ? { pw: 210, ph: 297, rows: 10, cols: 2, lw: 100.0, lh: 28.7, gap: 0 }
      : { pw: 297, ph: 210, rows: 7,  cols: 2, lw: 130.7, lh: 27.8, gap: 0 };
  }
  if (preset === 'shelf_large') {
    return isP
      ? { pw: 210, ph: 297, rows: 7, cols: 2, lw: 100.0, lh: 41.0,  gap: 0 }
      : { pw: 297, ph: 210, rows: 5, cols: 2, lw: 130.7, lh: 40.75, gap: 0 };
  }
  if (preset === 'classic_90x38') {
    return isP
      ? { pw: 210, ph: 297, rows: 7, cols: 2, lw: 90.0, lh: 38.0, gap: 2 }
      : { pw: 297, ph: 210, rows: 5, cols: 3, lw: 94.0, lh: 38.0, gap: 2 };
  }
  // __current__
  const p = template?.page || {};
  const curPW = Number(p.pageWidth) || 297;
  const curPH = Number(p.pageHeight) || 210;
  const isA4Sheet = curPW >= 130 || curPH >= 130;
  if (!isA4Sheet) {
    return {
      pw: curPW,
      ph: curPH,
      rows: Math.max(1, Number(p.rows) || 1),
      cols: Math.max(1, Number(p.cols) || 1),
      lw: Number(p.labelWidth) || curPW,
      lh: Number(p.labelHeight) || curPH,
      gap: Number(p.gapHorz) || 0,
      isThermalSticker: true
    };
  }
  const pw = isP ? Math.min(curPW, curPH) : Math.max(curPW, curPH);
  const ph = isP ? Math.max(curPW, curPH) : Math.min(curPW, curPH);
  const bbox = computeTemplateObjectsBounds();
  const curRows = Math.max(1, Number(p.rows) || 1);
  const curCols = Math.max(1, Number(p.cols) || 1);
  let lw = Number(p.labelWidth) || pw;
  let lh = Number(p.labelHeight) || ph;
  // 若目前為 1×1 A4 空白紙上放了一個小表格（如使用者調好單一表格尚未排滿），自動以該表格尺寸計算排滿格數
  if (curRows === 1 && curCols === 1 && bbox && (bbox.w < pw * 0.85 || bbox.h < ph * 0.85)) {
    lw = round2Mm(bbox.w);
    lh = round2Mm(bbox.h);
  }
  const hasTableOrRect = (template?.objects || []).some(o => o.type === 'table' || o.type === 'rect');
  const gap = (curRows > 1 || curCols > 1) ? (Number(p.gapHorz) || 0) : (hasTableOrRect ? 0 : 2);
  if (lw > pw - 6) lw = round2Mm(pw - 10);
  if (lh > ph - 6) lh = round2Mm(ph - 10);
  let cols = Math.max(1, Math.floor((pw - 6 + gap + 0.35) / (lw + gap)));
  if (cols === 1 && lw >= 55 && lw <= pw * 0.66) {
    lw = round2Mm((pw - 10 - gap) / 2);
    cols = 2;
  }
  let rows = Math.max(1, Math.floor((ph - 6 + gap + 0.35) / (lh + gap)));
  if (rows === 1 && lh >= 20 && lh <= ph * 0.66) {
    lh = round2Mm((ph - 10 - gap) / 2);
    rows = 2;
  }
  return { pw, ph, rows, cols, lw, lh, gap };
}

function getQsActivePerSheet() {
  const rows = Math.max(1, parseInt($('qs-grid-rows')?.value, 10) || 1);
  const cols = Math.max(1, parseInt($('qs-grid-cols')?.value, 10) || 1);
  if (qsPreset === '__current__') {
    const p = template?.page || {};
    if ((Number(p.pageWidth) || 0) < 130 && (Number(p.pageHeight) || 0) < 130) {
      return Math.max(1, (Number(p.rows) || 1) * (Number(p.cols) || 1));
    }
  }
  return Math.max(1, rows * cols);
}

function syncQsFitHintUI() {
  const hint = $('qs-a4-fit-hint');
  if (!hint) return;
  const orient = $('qs-orient-select')?.value || 'landscape';
  const pw = orient === 'portrait' ? 210 : 297;
  const ph = orient === 'portrait' ? 297 : 210;
  const rows = Math.max(1, parseInt($('qs-grid-rows')?.value, 10) || 1);
  const cols = Math.max(1, parseInt($('qs-grid-cols')?.value, 10) || 1);
  const lw = Math.max(10, Number($('qs-card-w')?.value) || 100);
  const lh = Math.max(8, Number($('qs-card-h')?.value) || 28);
  const gap = qsPreset === 'classic_90x38' ? 2 : 0;
  const usedW = cols * lw + (cols - 1) * gap;
  const usedH = rows * lh + (rows - 1) * gap;
  const perSheet = rows * cols;
  const dup = Boolean($('qs-dup-toggle')?.checked);
  const prodsPerPage = dup ? Math.floor(perSheet / 2) || 1 : perSheet;
  if (usedW > pw + 0.4 || usedH > ph + 0.4) {
    hint.style.color = '#b91c1c';
    hint.textContent = `⚠ 超出紙張，點「📐 滿版均分拉滿」自動適配`;
  } else {
    hint.style.color = '#065f46';
    hint.textContent = `每頁 ${perSheet} 張（${ dup ? `${prodsPerPage} 品並排` : `${prodsPerPage} 品` }）`;
  }
}

function getQsProductById(id) {
  if (qsProdMapRef !== sysProducts || qsProdMap.size !== sysProducts.length) {
    qsProdMapRef = sysProducts;
    qsProdMap = new Map(sysProducts.map(p => [p.id, p]));
  }
  return qsProdMap.get(id) || null;
}

function getQsOverride(p) {
  if (!qsOverrides.has(p.id)) {
    const f = extractProductShelfFields(p);
    qsOverrides.set(p.id, {
      name: f.cleanName,
      rawName: f.rawName,
      weight: f.weight,
      unit: f.unit,
      veget: f.veget || '全素',
      copies: 1
    });
  }
  return qsOverrides.get(p.id);
}

function getQsFilteredProducts() {
  const q = ($('qs-search')?.value || '').trim().toLowerCase();
  const cat = $('qs-cat-filter')?.value || '';
  const onlySel = Boolean($('qs-only-selected')?.checked);
  return sysProducts.filter(p => {
    if (onlySel && !qsSelectedIds.has(p.id)) return false;
    if (cat && (p.category || '') !== cat) return false;
    if (!q) return true;
    return (p.name || '').toLowerCase().includes(q)
      || (p.barcode || '').toLowerCase().includes(q)
      || (p.supplier || '').toLowerCase().includes(q);
  });
}

function updateQuickShelfSummary() {
  syncQsFitHintUI();
  const badge = $('qs-summary-badge');
  if (!badge) return;
  const dup = Boolean($('qs-dup-toggle')?.checked);
  let totalItems = 0;
  let totalCards = 0;
  sysProducts.forEach(p => {
    if (!qsSelectedIds.has(p.id)) return;
    totalItems++;
    const ov = getQsOverride(p);
    const c = Math.max(1, Number(ov.copies) || 1);
    totalCards += dup ? c * 2 : c;
  });
  const perSheet = getQsActivePerSheet();
  const pages = totalCards > 0 ? Math.ceil(totalCards / perSheet) : 0;
  badge.textContent = totalItems > 0
    ? `已選 ${totalItems} 項 · 共印 ${totalCards} 張（每頁 ${perSheet} 張，約 ${pages} 頁）`
    : '尚未勾選商品';
}

function syncQsA4PackBarFromPreset(preferOrient = '') {
  const packBar = $('qs-a4-pack-bar');
  const defaultOrient = preferOrient
    || (qsPreset === 'classic_90x38'
      ? 'portrait'
      : qsPreset === '__current__'
        ? ((Number(template?.page?.pageHeight) || 0) > (Number(template?.page?.pageWidth) || 0) ? 'portrait' : 'landscape')
        : 'landscape');
  const spec = getQsPresetSpec(qsPreset, defaultOrient);
  if (packBar) packBar.classList.toggle('hidden', Boolean(spec.isThermalSticker));
  if ($('qs-orient-select')) $('qs-orient-select').value = defaultOrient;
  if ($('qs-grid-rows')) $('qs-grid-rows').value = spec.rows;
  if ($('qs-grid-cols')) $('qs-grid-cols').value = spec.cols;
  if ($('qs-card-w')) $('qs-card-w').value = spec.lw;
  if ($('qs-card-h')) $('qs-card-h').value = spec.lh;

  // 同步更新上方三張套板卡片的尺寸與直／橫印張數提示
  const isP = defaultOrient === 'portrait';
  const smCard = document.querySelector('#qs-preset-cards [data-qs-preset="shelf_small"]');
  if (smCard) {
    const sz = smCard.querySelector('.bt-qs-card-size');
    const sb = smCard.querySelector('.bt-qs-card-sub');
    if (sz) sz.textContent = isP ? '100 × 28.7 mm' : '130.7 × 27.8 mm';
    if (sb) sb.textContent = isP ? 'A4 直印排滿 20 張（10排×2欄＝10品/頁）' : 'A4 橫印排滿 14 張（7排×2欄＝7品/頁）';
  }
  const lgCard = document.querySelector('#qs-preset-cards [data-qs-preset="shelf_large"]');
  if (lgCard) {
    const sz = lgCard.querySelector('.bt-qs-card-size');
    const sb = lgCard.querySelector('.bt-qs-card-sub');
    if (sz) sz.textContent = isP ? '100 × 41 mm' : '130.7 × 40.75 mm';
    if (sb) sb.textContent = isP ? 'A4 直印排滿 14 張（7排×2欄＝7品/頁）' : 'A4 橫印排滿 10 張（5排×2欄＝5品/頁）';
  }
  const clCard = document.querySelector('#qs-preset-cards [data-qs-preset="classic_90x38"]');
  if (clCard) {
    const sz = clCard.querySelector('.bt-qs-card-size');
    const sb = clCard.querySelector('.bt-qs-card-sub');
    if (sz) sz.textContent = isP ? '90 × 38 mm' : '94 × 38 mm';
    if (sb) sb.textContent = isP ? 'A4 直印排滿 14 張（7排×2欄）' : 'A4 橫印排滿 15 張（5排×3欄）';
  }
  syncQsFitHintUI();
}

function syncQsPresetCardsUI(resetPack = false, preferOrient = '') {
  document.querySelectorAll('#qs-preset-cards [data-qs-preset]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.qsPreset === qsPreset);
  });
  const curSizeEl = $('qs-current-tpl-size');
  if (curSizeEl && template?.page) {
    const p = template.page;
    const bbox = computeTemplateObjectsBounds();
    const isSingleUnpacked = Math.max(1, Number(p.rows) || 1) === 1
      && Math.max(1, Number(p.cols) || 1) === 1
      && ((Number(p.pageWidth) || 0) >= 130 || (Number(p.pageHeight) || 0) >= 130)
      && bbox && (bbox.w < (Number(p.pageWidth) || 210) * 0.85 || bbox.h < (Number(p.pageHeight) || 297) * 0.85);
    curSizeEl.textContent = isSingleUnpacked
      ? `自訂 ${round2Mm(bbox.w)}×${round2Mm(bbox.h)} mm（自動排滿）`
      : `${p.labelWidth || p.pageWidth}×${p.labelHeight || p.pageHeight} mm`;
  }
  if (resetPack) syncQsA4PackBarFromPreset(preferOrient);
  updateQuickShelfSummary();
}

function populateQsCategoryFilter() {
  const sel = $('qs-cat-filter');
  if (!sel) return;
  const prev = sel.value;
  const cats = Array.from(new Set(sysProducts.map(p => String(p.category || '').trim()).filter(Boolean)));
  sel.innerHTML = `<option value="">全部分類 (${sysProducts.length})</option>`
    + cats.map(c => `<option value="${c.replace(/"/g, '&quot;')}">${c}</option>`).join('');
  if (prev && cats.includes(prev)) sel.value = prev;
}

function bindQuickShelfDelegation(tb) {
  if (!tb || tb.dataset.delegatedBound) return;
  tb.dataset.delegatedBound = '1';

  tb.addEventListener('change', e => {
    const chk = e.target.closest?.('input[data-qs-chk]');
    if (chk) {
      const id = chk.dataset.qsChk;
      if (chk.checked) qsSelectedIds.add(id);
      else qsSelectedIds.delete(id);
      const tr = chk.closest('tr');
      if (tr) tr.style.background = chk.checked ? '#f0fdf4' : '';
      if ($('qs-only-selected')?.checked && !chk.checked) renderQuickShelfTable();
      updateQuickShelfSummary();
      return;
    }
    const sel = e.target.closest?.('select[data-qs-field]');
    if (sel) {
      const id = sel.dataset.qsId;
      const prod = getQsProductById(id);
      if (!prod) return;
      const ov = getQsOverride(prod);
      ov[sel.dataset.qsField] = sel.value;
      if (!qsSelectedIds.has(id)) {
        qsSelectedIds.add(id);
        const tr = sel.closest('tr');
        const rowChk = tr?.querySelector('input[data-qs-chk]');
        if (rowChk) rowChk.checked = true;
        if (tr) tr.style.background = '#f0fdf4';
      }
      updateQuickShelfSummary();
    }
  });

  tb.addEventListener('input', e => {
    const inp = e.target.closest?.('input[data-qs-field]');
    if (!inp) return;
    const id = inp.dataset.qsId;
    const field = inp.dataset.qsField;
    const prod = getQsProductById(id);
    if (!prod) return;
    const ov = getQsOverride(prod);
    if (field === 'copies') ov.copies = Math.max(1, parseInt(inp.value, 10) || 1);
    else ov[field] = inp.value;
    if (!qsSelectedIds.has(id)) {
      qsSelectedIds.add(id);
      const tr = inp.closest('tr');
      const rowChk = tr?.querySelector('input[data-qs-chk]');
      if (rowChk) rowChk.checked = true;
      if (tr) tr.style.background = '#f0fdf4';
    }
    updateQuickShelfSummary();
  });
}

let qsRenderedSig = '';

function renderQuickShelfTable(forceRebuild = false) {
  const tb = $('qs-tbody');
  if (!tb) return;
  bindQuickShelfDelegation(tb);

  if (!sysProducts.length) {
    qsRenderedSig = '';
    tb.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">${currentUser ? '目前系統商品庫尚無商品，請先至「進銷存管理 → 庫存」新增或匯入商品。' : '尚未登入，請先回 POS 首頁登入帳號以讀取雲端商品庫。'}</td></tr>`;
    updateQuickShelfSummary();
    return;
  }
  const q = ($('qs-search')?.value || '').trim().toLowerCase();
  const cat = $('qs-cat-filter')?.value || '';
  const onlySel = Boolean($('qs-only-selected')?.checked);
  const nextSig = `${sysProductsVersion}|${sysProducts.length}|${q}|${cat}|${onlySel ? (qsSelectedIds.size + ':' + Array.from(qsSelectedIds).join(',')) : 'all'}`;

  if (!forceRebuild && qsRenderedSig === nextSig && tb.children.length > 0) {
    tb.querySelectorAll('input[data-qs-chk]').forEach(chk => {
      const hit = qsSelectedIds.has(chk.dataset.qsChk);
      if (chk.checked !== hit) {
        chk.checked = hit;
        const tr = chk.closest('tr');
        if (tr) tr.style.background = hit ? '#f0fdf4' : '';
      }
    });
    updateQuickShelfSummary();
    return;
  }

  const list = getQsFilteredProducts();
  if (!list.length) {
    qsRenderedSig = nextSig;
    tb.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:22px;color:#64748b;">沒有符合篩選條件的商品</td></tr>`;
    updateQuickShelfSummary();
    return;
  }
  const escAttr = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const vegOpts = ['全素', '奶素', '蛋奶素', '五辛素', ''];

  tb.innerHTML = list.map(p => {
    const checked = qsSelectedIds.has(p.id);
    const ov = getQsOverride(p);
    const vegHtml = vegOpts.map(v => `<option value="${v}" ${ov.veget === v ? 'selected' : ''}>${v || '不標'}</option>`).join('');
    return `
      <tr data-qs-row="${escAttr(p.id)}" style="${checked ? 'background:#f0fdf4;' : ''}">
        <td style="text-align:center;"><input type="checkbox" data-qs-chk="${escAttr(p.id)}" ${checked ? 'checked' : ''} /></td>
        <td>
          <input type="text" data-qs-id="${escAttr(p.id)}" data-qs-field="name" value="${escAttr(ov.name)}" class="bt-input-sm" style="width:100%;font-weight:700;" />
          <div style="font-size:10.5px;color:#64748b;margin-top:1px;">${escAttr(p.category || '未分類')}${p.supplier ? ` · ${escAttr(p.supplier)}` : ''}${p.barcode ? ` · ${escAttr(p.barcode)}` : ''}</div>
        </td>
        <td><input type="text" data-qs-id="${escAttr(p.id)}" data-qs-field="weight" value="${escAttr(ov.weight)}" placeholder="如 300g" class="bt-input-sm" style="width:100%;" /></td>
        <td><input type="text" data-qs-id="${escAttr(p.id)}" data-qs-field="unit" value="${escAttr(ov.unit)}" placeholder="包/盒" class="bt-input-sm" style="width:100%;" /></td>
        <td><select data-qs-id="${escAttr(p.id)}" data-qs-field="veget" class="bt-select-sm" style="width:100%;padding:0 2px;">${vegHtml}</select></td>
        <td style="text-align:right;font-weight:800;color:#0f172a;white-space:nowrap;">$${escAttr(normalizeCellValue(p.price ?? 0))}</td>
        <td><input type="number" min="1" max="99" data-qs-id="${escAttr(p.id)}" data-qs-field="copies" value="${ov.copies}" class="bt-input-sm" style="width:56px;text-align:center;" /></td>
      </tr>`;
  }).join('');
  qsRenderedSig = nextSig;

  updateQuickShelfSummary();
}

function refreshQuickShelfModalIfOpen() {
  if ($('modal-quick-shelf')?.classList.contains('hidden')) return;
  populateQsCategoryFilter();
  renderQuickShelfTable();
}

function openQuickShelfModal() {
  $('modal-shelf-presets')?.classList.add('hidden');
  const p = template?.page || {};
  const lw = Number(p.labelWidth) || 0;
  const lh = Number(p.labelHeight) || 0;
  const pw = Number(p.pageWidth) || 297;
  const ph = Number(p.pageHeight) || 210;
  let detectedOrient = ph > pw ? 'portrait' : 'landscape';

  if ((Math.abs(lw - 130.7) < 0.6 && Math.abs(lh - 27.8) < 0.6) || (Math.abs(lw - 100) < 0.6 && Math.abs(lh - 28.7) < 0.6)) {
    qsPreset = 'shelf_small';
  } else if ((Math.abs(lw - 130.7) < 0.6 && Math.abs(lh - 40.75) < 0.6) || (Math.abs(lw - 100) < 0.6 && Math.abs(lh - 41) < 0.6)) {
    qsPreset = 'shelf_large';
  } else if ((Math.abs(lw - 90) < 0.6 || Math.abs(lw - 94) < 0.6) && Math.abs(lh - 38) < 0.6) {
    qsPreset = 'classic_90x38';
  } else if ((template?.objects || []).length > 0 && ((template.objects || []).some(o => o.type === 'table') || pw >= 130 || ph >= 130)) {
    qsPreset = '__current__';
  } else {
    qsPreset = 'shelf_small';
    detectedOrient = 'landscape';
  }

  if ($('qs-dup-toggle')) {
    if (qsPreset === 'shelf_small' || qsPreset === 'shelf_large') {
      $('qs-dup-toggle').checked = p.duplicatePerRecord !== false;
    } else if (qsPreset === 'classic_90x38') {
      $('qs-dup-toggle').checked = false;
    } else {
      $('qs-dup-toggle').checked = Boolean(p.duplicatePerRecord);
    }
  }
  populateQsCategoryFilter();
  syncQsPresetCardsUI(true, detectedOrient);
  renderQuickShelfTable();
  $('modal-quick-shelf')?.classList.remove('hidden');
}

function applyQuickShelfA4GridSettings() {
  const packBar = $('qs-a4-pack-bar');
  if (packBar && packBar.classList.contains('hidden')) return;
  const orient = $('qs-orient-select')?.value || 'landscape';
  const pw = orient === 'portrait' ? 210 : 297;
  const ph = orient === 'portrait' ? 297 : 210;
  let rows = Math.max(1, parseInt($('qs-grid-rows')?.value, 10) || 1);
  let cols = Math.max(1, parseInt($('qs-grid-cols')?.value, 10) || 1);
  let lw = Math.max(15, Number($('qs-card-w')?.value) || 100);
  let lh = Math.max(8, Number($('qs-card-h')?.value) || 28);
  const hasTableOrRect = (template?.objects || []).some(o => o.type === 'table' || o.type === 'rect');
  const gap = qsPreset === 'classic_90x38' ? 2 : (hasTableOrRect ? 0 : 2);

  // 若使用者在 1×1 A4 上放了較小的自訂表格，先將物件座標歸零至左上角再縮放單卡尺寸
  normalizeTemplateObjectsOrigin();

  // 防溢頁保護：若 rows*lh 或 cols*lw 超過 A4 紙張，自動微調單卡尺寸以完整塞進 A4 不裁切
  if (cols * lw + (cols - 1) * gap > pw - 4) {
    lw = round2Mm((pw - 6 - (cols - 1) * gap) / cols);
  }
  if (rows * lh + (rows - 1) * gap > ph - 4) {
    lh = round2Mm((ph - 6 - (rows - 1) * gap) / rows);
  }

  const usedW = cols * lw + (cols - 1) * gap;
  const usedH = rows * lh + (rows - 1) * gap;
  const ml = round2Mm(Math.max(0, (pw - usedW) / 2));
  const mt = round2Mm(Math.max(0, (ph - usedH) / 2));

  const p = template.page;
  p.pageWidth = pw;
  p.pageHeight = ph;
  p.heightMm = ph;
  p.orientation = pw >= ph ? 'landscape' : 'portrait';
  p.rows = rows;
  p.cols = cols;
  p.labelWidth = lw;
  p.labelHeight = lh;
  p.gapHorz = gap;
  p.gapVert = gap;
  p.marginLeft = ml;
  p.marginRight = ml;
  p.marginTop = mt;
  p.marginBottom = mt;
  p.alignSheetCenter = true;

  const wifiPreset = PRINTER_PRESETS.find(pr => pr.id === 'wifi_driver');
  if (wifiPreset) {
    template.printerName = wifiPreset.name;
    template.dpi = wifiPreset.dpi;
    template.printerLang = wifiPreset.lang;
  }
  scaleCardObjectsToSize(lw, lh);
}

function commitQuickShelfToActiveTemplate(opts = {}) {
  const chosen = sysProducts.filter(p => qsSelectedIds.has(p.id));
  if (!chosen.length && !opts.allowEmptySelection) {
    toast('err', '請先勾選至少 1 項要印製的商品');
    return null;
  }
  const orient = $('qs-orient-select')?.value || 'landscape';
  if (qsPreset !== '__current__') {
    let targetKey = qsPreset;
    if (qsPreset === 'shelf_small' && orient === 'portrait') targetKey = 'shelf_small_p';
    else if (qsPreset === 'shelf_large' && orient === 'portrait') targetKey = 'shelf_large_p';
    applyShelfPreset(targetKey, { silent: true, skipRender: true });
  }
  applyQuickShelfA4GridSettings();

  const dup = Boolean($('qs-dup-toggle')?.checked);
  if (template?.page) template.page.duplicatePerRecord = dup;
  if ($('pr-duplicate-per-rec')) $('pr-duplicate-per-rec').checked = dup;
  if ($('pr-continuous-pack')) $('pr-continuous-pack').checked = true;

  const compMode = $('qs-company-mode')?.value || 'blank';
  const compCustom = ($('qs-company-custom')?.value || '').trim();
  const isStickerCurrent = qsPreset === '__current__' && !(template?.objects || []).some(o => o.type === 'table');

  if (!chosen.length && opts.allowEmptySelection) {
    if (sysProducts.length > 0) {
      loadSystemProductsAsRecords({ silent: true, skipRender: true });
    } else if (dbRecords.length <= 1) {
      populateDemoMultiProductsForPacking({ skipRender: true });
    }
    renderCanvas();
    $('modal-quick-shelf')?.classList.add('hidden');
    return dbRecords;
  }

  const rows = chosen.map(p => {
    const ov = getQsOverride(p);
    const sup = String(p.supplier || '').trim();
    const company = compMode === 'custom'
      ? compCustom
      : compMode === 'supplier'
        ? ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '')
        : '';
    const finalName = (isStickerCurrent && ov.name === extractProductShelfFields(p).cleanName)
      ? ov.rawName
      : ov.name;
    const c = Math.max(1, Number(ov.copies) || 1);
    return {
      company,
      supplier: sup,
      porduct_name: finalName,
      product_name: finalName,
      barcode: p.barcode || '',
      price: normalizeCellValue(p.price ?? ''),
      weight: ov.weight,
      unit: ov.unit,
      veget: ov.veget,
      valid_date: '',
      category: p.category || '',
      count: c,
      print: c
    };
  });

  startCell = 1;
  recordCopiesOverride.clear();
  setActiveRecords(`已選商品 (${rows.length} 項)`, rows);
  if (activeView === 'grid') renderInlineGridView();
  $('modal-quick-shelf')?.classList.add('hidden');
  return rows;
}

if ($('tb-quick-shelf')) $('tb-quick-shelf').onclick = openQuickShelfModal;
if ($('btn-left-quick-shelf')) $('btn-left-quick-shelf').onclick = openQuickShelfModal;
if ($('preset-open-quick-shelf')) $('preset-open-quick-shelf').onclick = openQuickShelfModal;

document.querySelectorAll('#qs-preset-cards [data-qs-preset]').forEach(btn => {
  btn.onclick = () => {
    qsPreset = btn.dataset.qsPreset;
    if ($('qs-dup-toggle')) {
      if (qsPreset === 'shelf_small' || qsPreset === 'shelf_large') $('qs-dup-toggle').checked = true;
      else if (qsPreset === 'classic_90x38') $('qs-dup-toggle').checked = false;
      else $('qs-dup-toggle').checked = Boolean(template?.page?.duplicatePerRecord);
    }
    const curOrient = $('qs-orient-select')?.value || 'landscape';
    const nextOrient = qsPreset === 'classic_90x38' ? 'portrait' : (qsPreset === '__current__' ? '' : curOrient);
    syncQsPresetCardsUI(true, nextOrient);
  };
});

if ($('qs-orient-select')) {
  $('qs-orient-select').onchange = e => {
    syncQsA4PackBarFromPreset(e.target.value);
    updateQuickShelfSummary();
  };
}
['qs-grid-rows', 'qs-grid-cols', 'qs-card-w', 'qs-card-h'].forEach(id => {
  if ($(id)) {
    $(id).oninput = () => updateQuickShelfSummary();
  }
});
if ($('qs-btn-pack-max')) {
  $('qs-btn-pack-max').onclick = () => {
    const orient = $('qs-orient-select')?.value || 'landscape';
    const pw = orient === 'portrait' ? 210 : 297;
    const ph = orient === 'portrait' ? 297 : 210;
    const gap = qsPreset === 'classic_90x38' ? 2 : 0;
    let lw = Math.max(15, Number($('qs-card-w')?.value) || 100);
    let lh = Math.max(8, Number($('qs-card-h')?.value) || 28);
    if (lw > pw - 6) lw = round2Mm(pw - 10);
    if (lh > ph - 6) lh = round2Mm(ph - 10);
    let cols = Math.max(1, Math.floor((pw - 6 + gap + 0.35) / (lw + gap)));
    if (cols === 1 && lw >= 55 && lw <= pw * 0.66) {
      lw = round2Mm((pw - 10 - gap) / 2);
      cols = 2;
    }
    const rows = Math.max(1, Math.floor((ph - 6 + gap + 0.35) / (lh + gap)));
    if ($('qs-card-w')) $('qs-card-w').value = lw;
    if ($('qs-card-h')) $('qs-card-h').value = lh;
    if ($('qs-grid-cols')) $('qs-grid-cols').value = cols;
    if ($('qs-grid-rows')) $('qs-grid-rows').value = rows;
    updateQuickShelfSummary();
  };
}
if ($('qs-btn-fill-a4')) {
  $('qs-btn-fill-a4').onclick = () => {
    const orient = $('qs-orient-select')?.value || 'landscape';
    const pw = orient === 'portrait' ? 210 : 297;
    const ph = orient === 'portrait' ? 297 : 210;
    const gap = qsPreset === 'classic_90x38' ? 2 : 0;
    const rows = Math.max(1, parseInt($('qs-grid-rows')?.value, 10) || 1);
    const cols = Math.max(1, parseInt($('qs-grid-cols')?.value, 10) || 1);
    const lw = round2Mm((pw - 10 - (cols - 1) * gap) / cols);
    const lh = round2Mm((ph - 10 - (rows - 1) * gap) / rows);
    if ($('qs-card-w')) $('qs-card-w').value = lw;
    if ($('qs-card-h')) $('qs-card-h').value = lh;
    updateQuickShelfSummary();
  };
}

if ($('qs-dup-toggle')) $('qs-dup-toggle').onchange = updateQuickShelfSummary;
if ($('qs-company-mode')) {
  $('qs-company-mode').onchange = e => {
    $('qs-company-custom')?.classList.toggle('hidden', e.target.value !== 'custom');
  };
}
if ($('qs-search')) {
  $('qs-search').oninput = () => {
    if (qsSearchTimer) clearTimeout(qsSearchTimer);
    qsSearchTimer = setTimeout(() => {
      qsSearchTimer = null;
      renderQuickShelfTable();
    }, 90);
  };
}
if ($('qs-cat-filter')) $('qs-cat-filter').onchange = renderQuickShelfTable;
if ($('qs-only-selected')) $('qs-only-selected').onchange = renderQuickShelfTable;
if ($('qs-select-shown')) {
  $('qs-select-shown').onclick = () => {
    const list = getQsFilteredProducts();
    list.forEach(p => qsSelectedIds.add(p.id));
    const tb = $('qs-tbody');
    if (tb) {
      tb.querySelectorAll('input[data-qs-chk]').forEach(chk => {
        chk.checked = true;
        const tr = chk.closest('tr');
        if (tr) tr.style.background = '#f0fdf4';
      });
    }
    updateQuickShelfSummary();
  };
}
if ($('qs-clear-sel')) {
  $('qs-clear-sel').onclick = () => {
    qsSelectedIds.clear();
    const wasOnlySel = Boolean($('qs-only-selected')?.checked);
    if (wasOnlySel) {
      $('qs-only-selected').checked = false;
      renderQuickShelfTable();
      return;
    }
    const tb = $('qs-tbody');
    if (tb) {
      tb.querySelectorAll('input[data-qs-chk]').forEach(chk => {
        chk.checked = false;
        const tr = chk.closest('tr');
        if (tr) tr.style.background = '';
      });
    }
    updateQuickShelfSummary();
  };
}

if ($('qs-btn-edit-canvas')) {
  $('qs-btn-edit-canvas').onclick = () => {
    const rows = commitQuickShelfToActiveTemplate({ allowEmptySelection: true });
    if (!rows) return;
    document.querySelector('[data-bt-view="design"]')?.click();
    const tbl = (template?.objects || []).find(o => o.type === 'table');
    if (tbl) {
      selectedObjId = tbl.id;
      selectedObjIds.clear();
      selectedObjIds.add(tbl.id);
      activeTableCell = { objId: tbl.id, r: 0, c: 0 };
      tableCellRange = { objId: tbl.id, r1: 0, c1: 0, r2: 0, c2: 0 };
    }
    zoomMode = 'fit';
    renderCanvas();
    const p = template.page;
    toast('ok', `已套用 A4 排滿（${p.rows}排×${p.cols}欄＝每頁 ${p.rows * p.cols} 張）並帶入商品預覽！`);
  };
}

if ($('qs-btn-preview')) {
  $('qs-btn-preview').onclick = () => {
    const rows = commitQuickShelfToActiveTemplate();
    if (!rows) return;
    document.querySelector('[data-bt-view="preview"]')?.click();
    toast('ok', `已套用「${template.name}」並排好 ${rows.length} 項商品，確認後點右上角「🖨 立即出紙」即可列印`);
  };
}

if ($('qs-btn-print')) {
  $('qs-btn-print').onclick = () => {
    const rows = commitQuickShelfToActiveTemplate();
    if (!rows) return;
    // A4 貨架卡（小卡／大卡／標價卡）直接呼叫瀏覽器驅動列印，一步出紙；若為熱感貼紙機則開列印對話框選擇 WebUSB/主機
    if (qsPreset !== '__current__' || String(template.printerLang || '').toUpperCase() === 'DRIVER') {
      executeBrowserPrint();
    } else {
      openPrintDialog();
    }
  };
}

if ($('qs-btn-docx')) {
  $('qs-btn-docx').onclick = () => {
    const rows = commitQuickShelfToActiveTemplate();
    if (!rows) return;
    try {
      const blob = buildLabelTableDocxBlob(template, getSelectedRecordsForExport());
      triggerBlobDownload(blob, `${(template.name || '貨架價卡').replace(/[\\/:*?"<>|]/g, '_')}_${getTaipeiDateISO()}.docx`);
      toast('ok', `已下載 ${rows.length} 項商品的貨架卡 .docx 檔`);
    } catch (err) {
      toast('err', '匯出 .docx 失敗：' + (err?.message || err));
    }
  };
}

// BarTender 體驗升級：佔位符/資料模式切換、最長品名/條碼壓力測試、條碼超寬即時警示
function jumpToRecordStressTest(idx, label) {
  if (!dbRecords.length || idx < 0 || idx >= dbRecords.length) {
    return toast('info', '目前沒有可供測試的多筆資料');
  }
  curRecIdx = idx;
  const pageRows = Math.max(1, Number(template.page?.rows) || 1);
  const cols = Math.max(1, Number(template.page?.cols) || 1);
  if (pageRows * cols > 1) {
    const pack = buildPhysicalRows();
    const sIdx = pack.rows.findIndex(sheet => sheet.some(c => c && c.recordIndex === idx));
    if (sIdx >= 0) curSheetIdx = sIdx;
  }
  showFieldPlaceholders = false;
  syncFieldModeButtonUI();
  renderCanvas();
  toast('ok', `已跳至${label}（第 ${idx + 1} / ${dbRecords.length} 筆）`);
}

function syncFieldModeButtonUI() {
  const btn = $('btn-toggle-field-mode');
  if (!btn) return;
  btn.textContent = showFieldPlaceholders ? '🏷 顯示欄位名' : '👁 套用資料';
  btn.classList.toggle('active', showFieldPlaceholders);
  btn.style.background = showFieldPlaceholders ? '#fef3c7' : '';
  btn.style.borderColor = showFieldPlaceholders ? '#f59e0b' : '';
  btn.style.color = showFieldPlaceholders ? '#92400e' : '';
}

function updateBarcodeOverflowWarn() {
  const btn = $('bt-bc-overflow-warn');
  if (!btn) return;
  const bcObjs = (template?.objects || []).filter(o => o.type === 'barcode' && !o.doNotPrint);
  if (!bcObjs.length || !dbRecords.length) {
    btn.classList.add('hidden');
    worstBcOverflowRecIdx = -1;
    return;
  }
  const lw = Number(template.page?.labelWidth) || 31;
  const sig = `${lw}|${template.dpi || 300}|${dbRecords.length}|${dbRecordsVersion}|${bcObjs.map(o => `${o.id}:${o.x}:${o.xDots}:${o.symbology}:${o.subset}:${JSON.stringify(o.subStrings)}`).join(',')}`;
  if (sig === lastBcWarnSig) return;
  lastBcWarnSig = sig;

  let overflowCount = 0;
  let worstIdx = -1;
  let worstWidth = 0;
  const sampleLimit = Math.min(dbRecords.length, 300);
  for (let i = 0; i < sampleLimit; i++) {
    const rec = dbRecords[i];
    let recOver = false;
    for (const bc of bcObjs) {
      const val = resolveObjectValue(bc, rec, 0);
      if (!val) continue;
      const res = renderBarcodeSVG({
        value: val,
        symbology: bc.symbology || 'Code 128',
        subset: bc.subset || 'Auto',
        xDots: bc.xDots || 2,
        dpi: template.dpi || 300,
        barHeightMm: bc.barHeightMm || 6,
        humanPos: 'none'
      });
      const totalW = (Number(bc.x) || 0) + (res?.widthMm || 0);
      if (totalW > lw + 0.2) {
        recOver = true;
        if (totalW > worstWidth) {
          worstWidth = totalW;
          worstIdx = i;
        }
      }
    }
    if (recOver) overflowCount++;
  }
  worstBcOverflowRecIdx = worstIdx;
  if (overflowCount > 0) {
    btn.textContent = `⚠ ${overflowCount} 筆條碼超寬`;
    btn.title = `展開後最寬達 ${worstWidth.toFixed(1)}mm（標籤寬 ${lw}mm），點此直接跳至該筆檢查`;
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

$('btn-toggle-field-mode')?.addEventListener('click', () => {
  showFieldPlaceholders = !showFieldPlaceholders;
  syncFieldModeButtonUI();
  renderCanvas();
});

$('btn-jump-longest-name')?.addEventListener('click', () => {
  let bestIdx = -1, bestLen = -1;
  dbRecords.forEach((rec, i) => {
    const name = String(lookupRecordField(rec, 'product_name') || lookupRecordField(rec, 'porduct_name') || '');
    if (name.length > bestLen) { bestLen = name.length; bestIdx = i; }
  });
  jumpToRecordStressTest(bestIdx, `最長品名（${bestLen} 字）`);
});

$('btn-jump-longest-bc')?.addEventListener('click', () => {
  let bestIdx = -1, bestLen = -1;
  dbRecords.forEach((rec, i) => {
    const bc = String(lookupRecordField(rec, 'barcode') || '');
    if (bc.length > bestLen) { bestLen = bc.length; bestIdx = i; }
  });
  jumpToRecordStressTest(bestIdx, `最長條碼（${bestLen} 碼）`);
});

$('bt-bc-overflow-warn')?.addEventListener('click', () => {
  if (worstBcOverflowRecIdx >= 0) {
    jumpToRecordStressTest(worstBcOverflowRecIdx, '超寬條碼商品');
  }
});

$('bt-field-search')?.addEventListener('input', e => {
  leftFieldSearchQuery = e.target.value || '';
  renderLeftTrees();
});

// 跨分頁即時接收進銷存／試算表對商品主檔或標籤擴充欄位的變更
function handleExternalProductsSync() {
  SYS_PRODUCT_SHELF_TABLE.clear();
  try {
    const rawWarm = localStorage.getItem(PRODUCTS_CACHE_KEY);
    if (rawWarm !== null) {
      const parsed = JSON.parse(rawWarm);
      if (Array.isArray(parsed)) {
        sysProducts = parsed;
        sysProductsVersion += 1;
      }
    }
  } catch {}
  if (isSystemProductsSourceLabel(dbSourceLabel)) {
    loadSystemProductsAsRecords({ silent: true, preserveSelection: sysProducts.length > 0, allowEmpty: true });
  }
  if (typeof refreshQuickShelfModalIfOpen === 'function') refreshQuickShelfModalIfOpen();
}

window.addEventListener('storage', e => {
  if (e.key === PRODUCT_LABEL_EXT_KEY || e.key === PRODUCTS_CACHE_KEY) {
    handleExternalProductsSync();
  }
});
try {
  if (typeof BroadcastChannel !== 'undefined') {
    const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
    bc.onmessage = () => handleExternalProductsSync();
  }
} catch {}

// ================= 啟動初始化（確保所有全域狀態與按鈕事件皆已註冊完畢後再啟動渲染與雲端同步） =================
try {
  const cached = localStorage.getItem(LAST_TPL_CACHE_KEY);
  if (cached) {
    const parsed = JSON.parse(cached);
    if (parsed && parsed.page && Array.isArray(parsed.objects)) {
      template = parsed;
      upgradeLegacyShelfDraftIfNeeded();
    }
  }
} catch {}

try {
  const rawWarm = localStorage.getItem(PRODUCTS_CACHE_KEY);
  if (rawWarm) {
    const parsedProds = JSON.parse(rawWarm);
    if (Array.isArray(parsedProds) && parsedProds.length) {
      sysProducts = parsedProds;
      sysProductsVersion += 1;
      const isInitMultiA4 = ((Number(template?.page?.pageWidth) || 0) >= 130 || (Number(template?.page?.pageHeight) || 0) >= 130)
        && ((Math.max(1, Number(template?.page?.rows) || 1) * Math.max(1, Number(template?.page?.cols) || 1)) > 1);
      if (isInitMultiA4 && !pendingUrlProductId && !localStorage.getItem(HANDOFF_KEY) && dbSourceLabel.startsWith('預設範例')) {
        loadSystemProductsAsRecords({ silent: true, skipRender: true });
      }
    }
  }
} catch {}

consumeInboundHandoffIfPresent();
renderCanvas();
initPWA();

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) {
    $('bt-user-label').innerHTML = `<a href="/pos" style="color:#fcd34d;">尚未登入（點此回首頁登入以同步雲端範本與商品）</a>`;
    return;
  }
  const isBoot = Boolean(user.email && BOOTSTRAP_ADMIN_EMAILS.includes(user.email.toLowerCase()) && user.emailVerified);
  try {
    const uSnap = await getDoc(doc(db, 'users', user.uid));
    currentUserProfile = uSnap.exists()
      ? uSnap.data()
      : { role: isBoot ? 'admin' : 'staff', roles: [isBoot ? 'admin' : 'staff'], status: isBoot ? 'approved' : 'pending', active: isBoot };
    if (isBoot) {
      currentUserProfile.role = 'admin';
      currentUserProfile.roles = Array.from(new Set(['admin', ...(Array.isArray(currentUserProfile.roles) ? currentUserProfile.roles : [])]));
      currentUserProfile.status = 'approved';
      currentUserProfile.active = true;
    }
  } catch {
    currentUserProfile = { role: isBoot ? 'admin' : 'staff', roles: [isBoot ? 'admin' : 'staff'], status: isBoot ? 'approved' : 'pending', active: isBoot };
  }

  if (!isBoot && (currentUserProfile.status !== 'approved' || currentUserProfile.active !== true)) {
    $('menu-save-cloud')?.classList.add('hidden');
    $('tb-save-cloud')?.classList.add('hidden');
    $('bt-user-label').innerHTML = `<a href="/pos" style="color:#fcd34d;">帳號待管理員開通（點此回首頁查看狀態）</a>`;
    return;
  }

  const labelAcc = computeEffectiveAccess(currentUserProfile);
  $('bt-user-label').textContent = `${currentUserProfile.displayName || user.displayName || user.email?.split('@')[0]} (${formatProfileRolesText(currentUserProfile)})`;
  $('menu-save-cloud')?.classList.toggle('hidden', !labelAcc.canDesignLabels);
  $('tb-save-cloud')?.classList.toggle('hidden', !labelAcc.canDesignLabels);

  onSnapshot(collection(db, 'products'), snap => {
    sysProducts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    sysProductsVersion += 1;
    try { localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify(sysProducts)); } catch {}
    tryConsumeUrlProductHandoff();
    const isMultiSlotA4 = ((Number(template?.page?.pageWidth) || 0) >= 130 || (Number(template?.page?.pageHeight) || 0) >= 130)
      && ((Math.max(1, Number(template?.page?.rows) || 1) * Math.max(1, Number(template?.page?.cols) || 1)) > 1);
    if (sysProducts.length > 0 && !pendingUrlProductId && (isSystemProductsSourceLabel(dbSourceLabel) || dbSourceLabel.startsWith('預設多品遞補預覽') || (isMultiSlotA4 && dbSourceLabel.startsWith('預設範例')))) {
      loadSystemProductsAsRecords({ silent: true, preserveSelection: isSystemProductsSourceLabel(dbSourceLabel) });
    } else if (sysProducts.length === 0 && !pendingUrlProductId && (isSystemProductsSourceLabel(dbSourceLabel) || dbSourceLabel.startsWith('預設多品遞補預覽'))) {
      loadSystemProductsAsRecords({ silent: true, allowEmpty: true });
    }
    if (typeof refreshQuickShelfModalIfOpen === 'function') refreshQuickShelfModalIfOpen();
  }, () => {});

  if (labelAcc.canManageStock || labelAcc.canAuditFinance) {
    onSnapshot(query(collection(db, 'batches'), orderBy('createdAt', 'desc')), snap => {
      sysBatches = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
    }, () => {});
  }

  onSnapshot(collection(db, 'label_templates'), snap => {
    cloudTemplates = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
      .sort((a, b) => toIsoString(b.updatedAt).localeCompare(toIsoString(a.updatedAt)));
    cloudTemplatesLoaded = true;
    if (!inventoryLabelKind && !template.id && !localStorage.getItem(LAST_TPL_CACHE_KEY) && cloudTemplates.length) {
      template = clone(cloudTemplates[0]);
      renderCanvas();
    }
    tryConsumeUrlProductHandoff();
    consumeInboundHandoffIfPresent();
  }, () => {
    cloudTemplatesLoaded = true;
    tryConsumeUrlProductHandoff();
    consumeInboundHandoffIfPresent();
  });

  onSnapshot(query(collection(db, 'label_print_jobs'), orderBy('createdAt', 'desc')), snap => {
    printJobs = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
      .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
  }, () => {});
});
