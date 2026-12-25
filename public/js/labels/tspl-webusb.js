// 崇元福利社智慧核 — 多廠牌條碼／標籤機驅動引擎（預設 TSC TTP-345 300dpi TSPL2，並支援 Zebra ZPL II、Godex、Argox、Xprinter/Gprinter、ESC/POS 與 Wi-Fi HTTP 直傳）
import { drawBarcodeOnDotCanvas } from './barcode-engine.js?v=1.33.7';

export const DEFAULT_PRINTER_NAME = 'TSC TTP-345';
export const DEFAULT_PRINTER_DPI = 300;
export const DEFAULT_PRINTER_LANG = 'TSPL';

export const PRINTER_PRESETS = [
  { id: 'tsc_ttp345',    name: 'TSC TTP-345',                     dpi: 300, lang: 'TSPL',   label: 'TSC TTP-345（預設 · 300 dpi · TSPL2）' },
  { id: 'tsc_te300',     name: 'TSC TE300 / TTP-342 Pro',         dpi: 300, lang: 'TSPL',   label: 'TSC TE300 / TTP-342 Pro（300 dpi · TSPL2）' },
  { id: 'tsc_ttp244',    name: 'TSC TTP-244 Pro / TE200',         dpi: 203, lang: 'TSPL',   label: 'TSC TTP-244 Pro / TE200（203 dpi · TSPL2）' },
  { id: 'zebra_300',     name: 'Zebra ZD421 / GX430t',            dpi: 300, lang: 'ZPL',    label: 'Zebra 斑馬 ZD421 / GX430t（300 dpi · ZPL II）' },
  { id: 'zebra_203',     name: 'Zebra ZD220 / ZD420 / GK888t',    dpi: 203, lang: 'ZPL',    label: 'Zebra 斑馬 ZD220 / ZD420 / GK888t（203 dpi · ZPL II）' },
  { id: 'godex_g530',    name: 'Godex G530 / RT730i',             dpi: 300, lang: 'ZPL',    label: 'Godex 科誠 G530 / RT730i（300 dpi · ZPL/GZPL）' },
  { id: 'godex_g500',    name: 'Godex G500 / EZ1100 Plus',        dpi: 203, lang: 'ZPL',    label: 'Godex 科誠 G500 / EZ1100（203 dpi · ZPL/GZPL）' },
  { id: 'argox_300',     name: 'Argox CP-3140 / OS-314',          dpi: 300, lang: 'ZPL',    label: 'Argox 立象 CP-3140 / OS-314（300 dpi · ZPL）' },
  { id: 'argox_203',     name: 'Argox OS-214 / CP-2140',          dpi: 203, lang: 'ZPL',    label: 'Argox 立象 OS-214 / CP-2140（203 dpi · ZPL）' },
  { id: 'xprinter_tspl', name: 'Xprinter 芯燁 / Gprinter 佳博',   dpi: 203, lang: 'TSPL',   label: 'Xprinter 芯燁 / Gprinter 佳博（203 dpi · TSPL2）' },
  { id: 'hprt_tspl',     name: 'HPRT 漢印 / Rongta 容大 標籤機',   dpi: 203, lang: 'TSPL',   label: 'HPRT 漢印 / Rongta 容大（203 dpi · TSPL2）' },
  { id: 'escpos_203',    name: 'ESC/POS 熱感標籤 / 出單機',        dpi: 203, lang: 'ESCPOS', label: 'ESC/POS 通用熱感出單／連續紙機（203 dpi）' },
  { id: 'wifi_driver',   name: 'Wi-Fi / AirPrint / 系統驅動印表機', dpi: 300, lang: 'DRIVER', label: 'Wi-Fi 無線 / AirPrint / 系統驅動印表機（@page）' }
];

export function inferPrinterSpecFromName(name = '', currentDpi = DEFAULT_PRINTER_DPI, currentLang = '') {
  const s = String(name || '').trim();
  if (!s) return { dpi: currentDpi || DEFAULT_PRINTER_DPI, lang: currentLang || DEFAULT_PRINTER_LANG };
  const exact = PRINTER_PRESETS.find(p => p.name.toLowerCase() === s.toLowerCase());
  if (exact) return { dpi: exact.dpi, lang: exact.lang };

  const lower = s.toLowerCase();
  let lang = currentLang || DEFAULT_PRINTER_LANG;
  let dpi = Number(currentDpi) || DEFAULT_PRINTER_DPI;

  if (/zebra|zd\d|gk\d|gx\d|zt\d|zpl|godex|g500|g530|rt7|ez11|argox|cp-\d|os-\d|bixolon|sato/i.test(lower)) {
    lang = 'ZPL';
  } else if (/esc\/?pos|tm-t|tm-m|star\s*tsp|receipt|小票/i.test(lower)) {
    lang = 'ESCPOS';
  } else if (/airprint|mopria|wifi|wi-fi|brother|laser|inkjet|驅動/i.test(lower)) {
    lang = 'DRIVER';
  } else if (/tsc|ttp|te200|te300|xprinter|xp-|gprinter|gp-|hprt|rongta|deli/i.test(lower)) {
    lang = 'TSPL';
  }

  if (/203|244|te200|zd220|zd420|gk888|g500|ez1100|os-214|cp-2140|xprinter|gprinter|esc\/?pos/i.test(lower)) {
    dpi = 203;
  } else if (/600/i.test(lower)) {
    dpi = 600;
  } else if (/300|345|342|te300|zd421|gx430|g530|rt730|cp-3140|os-314/i.test(lower)) {
    dpi = 300;
  }
  return { dpi, lang };
}

let usbDevice = null;
let usbEndpointOut = null;
let usbInterfaceNum = null;

export function isWebUSBSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.usb);
}

export function isUSBPrinterConnected() {
  return Boolean(usbDevice && usbDevice.opened && usbEndpointOut !== null);
}

export function getConnectedUSBPrinterName() {
  if (!usbDevice || !usbDevice.opened) return '';
  return [usbDevice.manufacturerName, usbDevice.productName].filter(Boolean).join(' ')
    || `USB 標籤機 (VID:0x${usbDevice.vendorId.toString(16).toUpperCase()})`;
}

export function getConnectedUSBVendorLangHint() {
  if (!usbDevice) return '';
  const vid = usbDevice.vendorId;
  if (vid === 0x0A5F || vid === 0x195F || vid === 0x1664 || vid === 0x1504 || vid === 0x0828) return 'ZPL';
  if (vid === 0x04B8) return 'ESCPOS';
  if (vid === 0x1203) return 'TSPL';
  return '';
}

/**
 * 請求授權並連線多廠牌 USB 標籤機
 * 支援 TSC (0x1203)、Zebra (0x0A5F)、Godex (0x195F)、Argox (0x1664)、Epson (0x04B8)、
 * Brother (0x04F9)、Bixolon (0x1504)、SATO (0x0828)、Xprinter/Gprinter 常見晶片，以及所有 USB Printer Class (0x07)
 */
export async function connectWebUSBPrinter() {
  if (!isWebUSBSupported()) {
    throw new Error('目前瀏覽器不支援 WebUSB（請使用 Chrome / Edge，或改用「Wi-Fi / 瀏覽器驅動列印」或「店內列印主機轉發」）');
  }
  const device = await navigator.usb.requestDevice({
    filters: [
      { vendorId: 0x1203 }, // TSC Auto ID (預設 TSC TTP-345 / TTP-244 / TE200 / TE300)
      { vendorId: 0x0A5F }, // Zebra Technologies
      { vendorId: 0x195F }, // Godex International
      { vendorId: 0x1664 }, // Argox Information
      { vendorId: 0x04B8 }, // Seiko Epson
      { vendorId: 0x04F9 }, // Brother
      { vendorId: 0x1504 }, // Bixolon
      { vendorId: 0x0828 }, // SATO
      { vendorId: 0x0483 }, // Xprinter / Gprinter (STM32 USB Printer)
      { vendorId: 0x0FE6 }, // Winbond / Thermal Printer IC
      { vendorId: 0x28E9 }, // GD32 Thermal Printer IC
      { vendorId: 0x1FC9 }, // NXP Thermal Printer IC
      { classCode: 7 }      // 通用標準 USB Printer Class (0x07，涵蓋所有標準 USB 印表機)
    ]
  });
  await openAndClaimDevice(device);
  return getConnectedUSBPrinterName();
}

async function openAndClaimDevice(device) {
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(1);

  let foundIf = null;
  let foundEp = null;
  for (const iface of device.configuration.interfaces) {
    for (const alt of iface.alternates) {
      const epOut = alt.endpoints.find(e => e.direction === 'out' && e.type === 'bulk');
      if (epOut && (alt.interfaceClass === 7 || !foundEp)) {
        foundIf = iface.interfaceNumber;
        foundEp = epOut.endpointNumber;
      }
    }
  }
  if (foundIf === null || foundEp === null) {
    throw new Error('找不到此 USB 印表機的資料輸出端點 (Bulk OUT)');
  }
  await device.claimInterface(foundIf);
  usbDevice = device;
  usbInterfaceNum = foundIf;
  usbEndpointOut = foundEp;
}

export async function sendRawBytesToUSB(uint8Data) {
  if (!usbDevice || !usbDevice.opened) {
    await connectWebUSBPrinter();
  }
  const CHUNK = 4096;
  for (let offset = 0; offset < uint8Data.length; offset += CHUNK) {
    const slice = uint8Data.subarray(offset, Math.min(uint8Data.length, offset + CHUNK));
    const res = await usbDevice.transferOut(usbEndpointOut, slice);
    if (res.status && res.status !== 'ok') {
      throw new Error(`USB 傳輸狀態異常：${res.status}`);
    }
  }
}

export function isSafeLanPrinterUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return false;
    return /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+(\.[a-z0-9-]+)*\.local)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

export function isSafeDataImageUrl(val) {
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(String(val || ''));
}

/**
 * 透過區網 Wi-Fi / 網路印表機 HTTP 端點直傳原始列印指令（例如 Zebra Wi-Fi 內建 http://<IP>/pstprnt 或區網列印橋接器）
 */
export async function sendRawBytesToWifiHttp(endpointUrl, uint8Data) {
  const url = String(endpointUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('請輸入完整 Wi-Fi 印表機網址（例如 http://192.168.1.100/pstprnt 或 https://...）');
  }
  if (!isSafeLanPrinterUrl(url)) {
    throw new Error('基於資安保護，Wi-Fi 印表機網址僅限店內區網 IP（192.168.x.x / 10.x.x.x / 172.16-31.x.x）、.local 或 localhost');
  }
  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: uint8Data
  });
}

const decodedImageCache = new Map();

/**
 * 預先解碼範本內的圖片／Logo 物件（供 1-bit 點陣圖同步繪製於 TSPL2 / ZPL II / ESC-POS）
 */
export async function preloadTemplateImages(template) {
  const imgs = (template?.objects || []).filter(o => !o.doNotPrint && o.type === 'image' && isSafeDataImageUrl(o.dataUrl));
  if (!imgs.length) return;
  await Promise.all(imgs.map(o => {
    if (decodedImageCache.has(o.dataUrl)) return Promise.resolve();
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (decodedImageCache.size > 60) decodedImageCache.clear();
        decodedImageCache.set(o.dataUrl, img);
        resolve();
      };
      img.onerror = () => resolve();
      img.src = o.dataUrl;
    });
  }));
}

/**
 * 將單排底紙（如 1x3 共 3 格貼紙，或 1x1 單張大貼）渲染為對應 DPI (203/300/600dpi) 之 1-bit 點陣圖
 */
function renderRowTo1BitBitmaps(template, rowCells, resolveObjectTextFn) {
  const dpi = Number(template.dpi) || DEFAULT_PRINTER_DPI;
  const dotsPerMm = dpi / 25.4;
  const p = template.page || {};
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const gapV = Number(p.gapVert) ?? 3;
  const mediaType = p.mediaType || 'gap'; // 'gap' | 'continuous' | 'bline'
  const speed = Number(p.speed) || 3.0;
  const density = Math.min(15, Math.max(1, Math.round(Number(p.density) || 8)));
  const offXDots = Math.round((Number(p.offsetX) || 0) * dotsPerMm);
  const offYDots = Math.round((Number(p.offsetY) || 0) * dotsPerMm);

  const widthDots = Math.max(8, Math.round(pageW * dotsPerMm));
  const widthBytes = Math.ceil(widthDots / 8);
  const alignedWidthDots = widthBytes * 8;
  const heightDots = Math.max(8, Math.round(pageH * dotsPerMm));

  const canvas = document.createElement('canvas');
  canvas.width = alignedWidthDots;
  canvas.height = heightDots;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, alignedWidthDots, heightDots);

  const cols = Math.max(1, Number(p.cols) || 1);
  const labelW = Number(p.labelWidth) || (pageW / cols);
  const gapH = Number(p.gapHorz) || 0;
  const marginL = Number(p.marginLeft) || 0;
  const marginT = Number(p.marginTop) || 0;

  rowCells.forEach((cellRecord, colIdx) => {
    if (!cellRecord) return;
    const cellOriginXMm = marginL + colIdx * (labelW + gapH);
    const cellOriginYMm = marginT;

    for (const obj of (template.objects || [])) {
      if (obj.doNotPrint) continue;
      const ox = Math.round((cellOriginXMm + (Number(obj.x) || 0)) * dotsPerMm);
      const oy = Math.round((cellOriginYMm + (Number(obj.y) || 0)) * dotsPerMm);
      const ow = Math.max(4, Math.round((Number(obj.w) || 10) * dotsPerMm));
      const oh = Math.max(4, Math.round((Number(obj.h) || 5) * dotsPerMm));
      const val = resolveObjectTextFn(obj, cellRecord.record, cellRecord.serialIndex);

      ctx.save();
      if (obj.rotation) {
        ctx.translate(ox + ow / 2, oy + oh / 2);
        ctx.rotate((Number(obj.rotation) * Math.PI) / 180);
        ctx.translate(-(ox + ow / 2), -(oy + oh / 2));
      }

      if (obj.type === 'barcode') {
        drawBarcodeOnDotCanvas(ctx, ox, oy, {
          value: val,
          symbology: obj.symbology || 'Code 128',
          subset: obj.subset || 'Auto',
          xDots: obj.xDots || 2,
          dpi,
          barHeightMm: obj.barHeightMm || 6,
          humanPos: obj.humanPos || 'below',
          humanAlign: obj.humanAlign || 'center',
          humanFont: obj.humanFont || obj.fontFamily || 'Microsoft JhengHei',
          humanPt: obj.humanPt || 5,
          humanBold: Boolean(obj.humanBold)
        });
      } else if (obj.type === 'rect') {
        if (obj.filled) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(ox, oy, ow, oh);
        }
        const defR = Number.isFinite(Number(obj.strokeMm)) && obj.strokeMm !== '' && obj.strokeMm !== null ? Number(obj.strokeMm) : 0.25;
        const sideDraw = (side, drawFn) => {
          const b = obj.borders?.[side];
          const wMm = b && b.widthMm !== undefined && b.widthMm !== null && b.widthMm !== '' && Number.isFinite(Number(b.widthMm)) ? Number(b.widthMm) : defR;
          const st = b?.style || obj.strokeStyle || 'solid';
          if (wMm <= 0 || st === 'none') return;
          const px = Math.max(1, Math.round(wMm * dotsPerMm));
          ctx.fillStyle = '#000000';
          drawFn(px);
        };
        sideDraw('t', px => ctx.fillRect(ox, oy, ow, px));
        sideDraw('b', px => ctx.fillRect(ox, oy + oh - px, ow, px));
        sideDraw('l', px => ctx.fillRect(ox, oy, px, oh));
        sideDraw('r', px => ctx.fillRect(ox + ow - px, oy, px, oh));
      } else if (obj.type === 'line') {
        ctx.fillStyle = '#000000';
        const lStroke = Number.isFinite(Number(obj.strokeMm)) && obj.strokeMm !== '' && obj.strokeMm !== null ? Number(obj.strokeMm) : 0.25;
        const thick = Math.max(1, Math.round(lStroke * dotsPerMm));
        if (lStroke > 0 && obj.strokeStyle !== 'none') ctx.fillRect(ox, oy, ow, thick);
      } else if (obj.type === 'table') {
        const rows = Math.max(1, Number(obj.rows) || 3);
        const cols = Math.max(1, Number(obj.cols) || 2);
        const cells = Array.isArray(obj.cells) ? obj.cells : [];
        const rawColW = Array.isArray(obj.colWidthsMm) && obj.colWidthsMm.length === cols ? obj.colWidthsMm : null;
        const rawRowH = Array.isArray(obj.rowHeightsMm) && obj.rowHeightsMm.length === rows ? obj.rowHeightsMm : null;
        const sumColW = rawColW ? rawColW.reduce((s, v) => s + (Number(v) || 0), 0) : cols;
        const sumRowH = rawRowH ? rawRowH.reduce((s, v) => s + (Number(v) || 0), 0) : rows;
        const colXs = [0];
        for (let c = 0; c < cols; c++) {
          const frac = rawColW ? ((Number(rawColW[c]) || 0) / Math.max(0.01, sumColW)) : (1 / cols);
          colXs.push(colXs[c] + ow * frac);
        }
        const rowYs = [0];
        for (let r = 0; r < rows; r++) {
          const frac = rawRowH ? ((Number(rawRowH[r]) || 0) / Math.max(0.01, sumRowH)) : (1 / rows);
          rowYs.push(rowYs[r] + oh * frac);
        }

        const tStroke = Number.isFinite(Number(obj.strokeMm)) && obj.strokeMm !== '' && obj.strokeMm !== null ? Number(obj.strokeMm) : 0.25;
        const tNoStroke = tStroke <= 0 || obj.strokeStyle === 'none';
        const strokeW = Math.max(1, Math.round(tStroke * dotsPerMm));
        const headerRow = Boolean(obj.headerRow);
        const defaultFontPx = Math.max(7, Math.round(((Number(obj.fontPt) || 8) / 72) * dpi));
        const rec = cellRecord.record || {};
        const hasRealRec = Object.keys(rec).length > 0;
        const resolveCell = raw => {
          let hadEmptyToken = false;
          const pick = (val, fallback) => {
            const out = val !== undefined && val !== null ? String(val).trim() : (hasRealRec ? '' : fallback);
            if (!out) hadEmptyToken = true;
            return out;
          };
          const mapTok = k => {
            const key = k.trim();
            if (key === 'company' || key === '公司' || key === 'supplier' || key === '供應商' || key === '品牌') return pick(rec.company ?? rec.supplier, '崇元');
            if (key === 'product_name' || key === 'porduct_name' || key === '品名' || key === '商品名稱' || key === '名稱') return pick(rec.porduct_name ?? rec.product_name ?? rec.name, '示範商品');
            if (key === 'weight' || key === '重量' || key === 'spec' || key === '規格' || key === '容量') return pick(rec.weight ?? rec.spec, '300g');
            if (key === 'unit' || key === '單位' || key === '包裝') return pick(rec.unit, '包');
            if (key === 'veget' || key === '素食' || key === '素別' || key === '素食別') return pick(rec.veget, '全素');
            if (key === 'price' || key === '售價' || key === '訂價' || key === '價格' || key === '單價') return pick(rec.price, '250');
            if (key === 'barcode' || key === '條碼' || key === '商品條碼') return pick(rec.barcode, '471000000001');
            if (key === 'category' || key === '分類') return pick(rec.category, '一般類');
            if (key === 'valid_date' || key === '效期' || key === '有效日期') return pick(rec.valid_date, '');
            if (key === 'note' || key === 'extra_line' || key === '備註' || key === '第3行' || key === '第三行' || key === '產地') return pick(rec.note ?? rec.extra_line, '');
            return pick(rec[key], '');
          };
          let out = String(raw ?? '')
            .replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, k) => mapTok(k))
            .replace(/«\s*([^»]+?)\s*»/g, (_, k) => mapTok(k));
          if (hadEmptyToken) {
            if (out.replace(/[\s/]+/g, '') === '') return '';
            out = out
              .split(/\r?\n/)
              .map(line => line.replace(/\/{2,}/g, '/').replace(/^\s*\/\s*|\s*\/\s*$/g, '').trim())
              .join('\n');
          }
          return out;
        };

        const skip = Array.from({ length: rows }, () => Array(cols).fill(false));
        for (let r = 0; r < rows; r++) {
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

            const cx = Math.round(ox + colXs[c]);
            const cy = Math.round(oy + rowYs[r]);
            const cw = Math.max(4, Math.round(ox + colXs[c + colspan]) - cx);
            const ch = Math.max(4, Math.round(oy + rowYs[r + rowspan]) - cy);
            const padX = Math.max(2, Math.round(((isObj && cell.paddingMm !== undefined ? Number(cell.paddingMm) : 1.0)) * dotsPerMm));
            const isHead = headerRow && r === 0;
            const bgRaw = isHead ? (obj.headerBg || '#1e293b') : (isObj && cell.bgColor ? cell.bgColor : '#ffffff');
            const fgRaw = isHead ? (obj.headerColor || '#ffffff') : (isObj && cell.color ? cell.color : '#000000');

            ctx.fillStyle = bgRaw;
            ctx.fillRect(cx, cy, cw, ch);

            ctx.strokeStyle = '#000000';
            ctx.lineWidth = strokeW;
            if (!tNoStroke) ctx.strokeRect(cx + strokeW / 2, cy + strokeW / 2, Math.max(1, cw - strokeW), Math.max(1, ch - strokeW));

            const align = (isObj && (cell.hAlign || cell.align)) ? (cell.hAlign || cell.align) : (c === cols - 1 && cols > 1 ? 'right' : 'left');
            ctx.fillStyle = isHead ? fgRaw : '#000000';
            if (isObj && Array.isArray(cell.runs) && cell.runs.length) {
              // 簡易多字級 runs 行列繪製（支援 48pt 數字 + 20pt 元混排）
              const linesRuns = [[]];
              cell.runs.forEach(rn => {
                const resolved = resolveCell(rn.text || '');
                const parts = resolved.split(/\r?\n/);
                parts.forEach((pt, pi) => {
                  if (pt) linesRuns[linesRuns.length - 1].push({ text: pt, sizePt: rn.sizePt, weight: rn.weight, font: rn.font, color: rn.color });
                  if (pi < parts.length - 1) linesRuns.push([]);
                });
              });
              const lineHeights = linesRuns.map(lr => {
                const maxPt = lr.reduce((m, s) => Math.max(m, Number(s.sizePt) || Number(obj.fontPt) || 12), Number(obj.fontPt) || 8);
                return Math.round((maxPt / 72) * dpi * 1.15);
              });
              const totalTextH = lineHeights.reduce((a, b) => a + b, 0);
              let curY = cy + Math.max(2, (ch - totalTextH) / 2);
              linesRuns.forEach((lr, li) => {
                const lh = lineHeights[li];
                const widths = lr.map(seg => {
                  const px = Math.max(7, Math.round(((Number(seg.sizePt) || Number(obj.fontPt) || 12) / 72) * dpi));
                  ctx.font = `${seg.weight >= 700 ? '700 ' : '400 '}${px}px "${seg.font || 'Microsoft JhengHei'}", sans-serif`;
                  return ctx.measureText(seg.text).width;
                });
                const lineW = widths.reduce((a, b) => a + b, 0);
                let curX = cx + padX;
                if (align === 'center') curX = cx + (cw - lineW) / 2;
                else if (align === 'right') curX = cx + cw - padX - lineW;
                ctx.textBaseline = 'alphabetic';
                lr.forEach((seg, si) => {
                  const px = Math.max(7, Math.round(((Number(seg.sizePt) || Number(obj.fontPt) || 12) / 72) * dpi));
                  ctx.font = `${seg.weight >= 700 ? '700 ' : '400 '}${px}px "${seg.font || 'Microsoft JhengHei'}", sans-serif`;
                  ctx.fillStyle = seg.color || '#000000';
                  ctx.fillText(seg.text, curX, curY + lh * 0.84);
                  curX += widths[si];
                });
                curY += lh;
              });
            } else {
              const raw = isObj ? (cell.text || '') : String(cell || '');
              const text = resolveCell(raw);
              if (text) {
                const isBold = isHead || (isObj && cell.bold);
                ctx.font = `${isBold ? '700 ' : '400 '}${defaultFontPx}px "${obj.fontFamily || 'Microsoft JhengHei'}", sans-serif`;
                ctx.textBaseline = 'middle';
                const maxTw = Math.max(4, cw - padX * 2);
                const lines = String(text).split(/\r?\n/);
                const lineH = Math.round(defaultFontPx * 1.15);
                const startY = cy + ch / 2 - ((lines.length - 1) * lineH) / 2;
                lines.forEach((line, li) => {
                  const drawW = Math.min(ctx.measureText(line).width, maxTw);
                  let tx = cx + padX;
                  if (align === 'center') tx = cx + (cw - drawW) / 2;
                  else if (align === 'right') tx = cx + cw - padX - drawW;
                  ctx.fillText(line, tx, startY + li * lineH, maxTw);
                });
              }
            }
          }
        }
      } else if (obj.type === 'image' && obj.dataUrl) {
        const cachedImg = decodedImageCache.get(obj.dataUrl);
        if (cachedImg && cachedImg.naturalWidth > 0 && cachedImg.naturalHeight > 0) {
          const ratio = Math.min(ow / cachedImg.naturalWidth, oh / cachedImg.naturalHeight);
          const dw = Math.round(cachedImg.naturalWidth * ratio);
          const dh = Math.round(cachedImg.naturalHeight * ratio);
          const dx = ox + Math.round((ow - dw) / 2);
          const dy = oy + Math.round((oh - dh) / 2);
          ctx.drawImage(cachedImg, dx, dy, dw, dh);
        }
      } else if (obj.type === 'text') {
        const scaleX = Math.max(0.1, Math.min(2.0, (Number(obj.widthScale) || 100) / 100));
        let fontPx = Math.max(7, Math.round(((Number(obj.fontPt) || 8) / 72) * dpi));
        const lines = String(val ?? '').split(/\r?\n/);
        const fontSpec = px => `${obj.italic ? 'italic ' : ''}${obj.bold ? '700 ' : '400 '}${px}px "${obj.fontFamily || 'Microsoft JhengHei'}", sans-serif`;
        ctx.font = fontSpec(fontPx);

        if (obj.autoFit && lines.length) {
          const maxLineW = Math.max(...lines.map(l => ctx.measureText(l).width * scaleX));
          if (maxLineW > ow && maxLineW > 0) {
            fontPx = Math.max(6, Math.floor(fontPx * (ow / maxLineW)));
            ctx.font = fontSpec(fontPx);
          }
        }

        if (obj.inverse) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(ox, oy, ow, oh);
          ctx.fillStyle = '#FFFFFF';
        } else {
          ctx.fillStyle = '#000000';
        }

        ctx.textBaseline = 'top';
        const lineH = Math.round(fontPx * 1.16);
        lines.forEach((line, li) => {
          const rawW = ctx.measureText(line).width * scaleX;
          let drawX = ox;
          if (obj.align === 'center') drawX = ox + Math.max(0, (ow - rawW) / 2);
          else if (obj.align === 'right') drawX = ox + Math.max(0, ow - rawW);
          ctx.save();
          ctx.translate(drawX, oy + li * lineH);
          ctx.scale(scaleX, 1);
          ctx.fillText(line, 0, 0);
          if (obj.underline) {
            ctx.fillRect(0, fontPx, ctx.measureText(line).width, Math.max(1, Math.round(fontPx * 0.07)));
          }
          ctx.restore();
        });
      }
      ctx.restore();
    }
  });

  const imgData = ctx.getImageData(0, 0, alignedWidthDots, heightDots).data;
  // tsplBitmap: bit 0 = 黑點列印，bit 1 = 空白
  const tsplBitmap = new Uint8Array(widthBytes * heightDots);
  tsplBitmap.fill(0xFF);
  // inkBitmap: bit 1 = 黑點列印，bit 0 = 空白（ZPL II ^GFA 與 ESC/POS GS v 0 通用）
  const inkBitmap = new Uint8Array(widthBytes * heightDots);

  for (let y = 0; y < heightDots; y++) {
    const rowByteOffset = y * widthBytes;
    const rowPixOffset = y * alignedWidthDots * 4;
    for (let x = 0; x < widthDots; x++) {
      const idx = rowPixOffset + x * 4;
      const lum = imgData[idx] * 0.299 + imgData[idx + 1] * 0.587 + imgData[idx + 2] * 0.114;
      if (lum < 155) {
        const bit = 0x80 >> (x & 7);
        tsplBitmap[rowByteOffset + (x >> 3)] &= ~bit;
        inkBitmap[rowByteOffset + (x >> 3)] |= bit;
      }
    }
  }

  return {
    dpi, pageW, pageH, gapV, mediaType, speed, density,
    offXDots, offYDots, widthDots, widthBytes, heightDots,
    tsplBitmap, inkBitmap
  };
}

/**
 * 1) TSPL / TSPL2 BITMAP 指令流（預設 TSC TTP-345、TSC 全系列、Xprinter、Gprinter、HPRT）
 */
export function buildTSPL2RowPayload(template, rowCells, resolveObjectTextFn) {
  const b = renderRowTo1BitBitmaps(template, rowCells, resolveObjectTextFn);
  const mediaLine = b.mediaType === 'continuous'
    ? `GAP 0 mm, 0 mm`
    : b.mediaType === 'bline'
      ? `BLINE ${b.gapV} mm, 0 mm`
      : `GAP ${b.gapV} mm, 0 mm`;
  const enc = new TextEncoder();
  const headerCmd = [
    `SIZE ${b.pageW} mm, ${b.pageH} mm`,
    mediaLine,
    `SPEED ${b.speed}`,
    `DENSITY ${b.density}`,
    `DIRECTION 1,0`,
    `REFERENCE ${b.offXDots},${b.offYDots}`,
    `CLS`,
    `BITMAP 0,0,${b.widthBytes},${b.heightDots},0,`
  ].join('\r\n');
  const footerCmd = `\r\nPRINT 1,1\r\n`;

  const hBytes = enc.encode(headerCmd);
  const fBytes = enc.encode(footerCmd);
  const payload = new Uint8Array(hBytes.length + b.tsplBitmap.length + fBytes.length);
  payload.set(hBytes, 0);
  payload.set(b.tsplBitmap, hBytes.length);
  payload.set(fBytes, hBytes.length + b.tsplBitmap.length);
  return payload;
}

/**
 * 2) ZPL II ^GFA 點陣影像指令流（Zebra 斑馬、Godex 科誠 GZPL、Argox 立象 ZPL、Bixolon、SATO）
 */
export function buildZPLRowPayload(template, rowCells, resolveObjectTextFn) {
  const b = renderRowTo1BitBitmaps(template, rowCells, resolveObjectTextFn);
  const totalBytes = b.inkBitmap.length;
  const HEX = '0123456789ABCDEF';
  const hexChunks = new Array(b.heightDots);
  for (let y = 0; y < b.heightDots; y++) {
    let line = '';
    const base = y * b.widthBytes;
    for (let x = 0; x < b.widthBytes; x++) {
      const byte = b.inkBitmap[base + x];
      line += HEX[byte >> 4] + HEX[byte & 0x0F];
    }
    hexChunks[y] = line;
  }
  const zplDarkness = String(Math.min(30, Math.max(2, Math.round(b.density * 2)))).padStart(2, '0');
  const zplSpeed = Math.min(12, Math.max(2, Math.round(b.speed)));
  const zplTrack = b.mediaType === 'continuous' ? '^MNN' : b.mediaType === 'bline' ? '^MNM' : '^MNY';
  const zplText = [
    `^XA`,
    `~SD${zplDarkness}`,
    `^PR${zplSpeed}`,
    `^PW${b.widthDots}`,
    `^LL${b.heightDots}`,
    zplTrack,
    `^LH${Math.max(0, b.offXDots)},${Math.max(0, b.offYDots)}`,
    `^FO0,0^GFA,${totalBytes},${totalBytes},${b.widthBytes},${hexChunks.join('')}^FS`,
    `^PQ1,0,1,Y`,
    `^XZ`,
    ``
  ].join('\r\n');
  return new TextEncoder().encode(zplText);
}

/**
 * 3) ESC/POS GS v 0 光柵點陣指令流（Epson TM、Star、熱感小票／連續標籤機）
 */
export function buildESCPOSRowPayload(template, rowCells, resolveObjectTextFn) {
  const b = renderRowTo1BitBitmaps(template, rowCells, resolveObjectTextFn);
  const xL = b.widthBytes & 0xFF;
  const xH = (b.widthBytes >> 8) & 0xFF;
  const yL = b.heightDots & 0xFF;
  const yH = (b.heightDots >> 8) & 0xFF;
  // ESC @ (初始化) + GS v 0 0 xL xH yL yH <data> + 走紙定位 (間隙紙送 FF 0x0C，連續紙送 2 行 LF)
  const head = new Uint8Array([0x1B, 0x40, 0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH]);
  const tail = b.mediaType === 'gap' ? new Uint8Array([0x0C]) : new Uint8Array([0x0A, 0x0A]);
  const out = new Uint8Array(head.length + b.inkBitmap.length + tail.length);
  out.set(head, 0);
  out.set(b.inkBitmap, head.length);
  out.set(tail, head.length + b.inkBitmap.length);
  return out;
}

/**
 * 依範本或指定的指令語言（預設 TSPL）自動產生對應廠牌之單排原始列印位元組
 */
export function buildPrinterRowPayload(template, rowCells, resolveObjectTextFn, langOverride = '') {
  const lang = String(langOverride || template.printerLang || DEFAULT_PRINTER_LANG).toUpperCase();
  if (lang === 'ZPL') return buildZPLRowPayload(template, rowCells, resolveObjectTextFn);
  if (lang === 'ESCPOS') return buildESCPOSRowPayload(template, rowCells, resolveObjectTextFn);
  return buildTSPL2RowPayload(template, rowCells, resolveObjectTextFn);
}

/**
 * 產生可匯出之指令檔（TSPL2 / ZPL II），供檢視或傳送至廠牌列印工具
 */
export function generateReadableTSPL2(template, physicalRows, resolveObjectTextFn) {
  const lang = String(template.printerLang || DEFAULT_PRINTER_LANG).toUpperCase();
  if (lang === 'ZPL') {
    const dec = new TextDecoder();
    return physicalRows
      .map(rowCells => dec.decode(buildZPLRowPayload(template, rowCells, resolveObjectTextFn)))
      .join('\r\n');
  }

  const dpi = Number(template.dpi) || DEFAULT_PRINTER_DPI;
  const dotsPerMm = dpi / 25.4;
  const p = template.page;
  const cols = Math.max(1, Number(p.cols) || 1);
  const labelW = Number(p.labelWidth) || (Number(p.pageWidth) / cols);
  const gapH = Number(p.gapHorz) || 0;
  const marginL = Number(p.marginLeft) || 0;
  const marginT = Number(p.marginTop) || 0;

  const lines = [
    `SIZE ${p.pageWidth} mm, ${p.pageHeight} mm`,
    p.mediaType === 'continuous' ? `GAP 0 mm, 0 mm` : p.mediaType === 'bline' ? `BLINE ${p.gapVert ?? 3} mm, 0 mm` : `GAP ${p.gapVert ?? 3} mm, 0 mm`,
    `SPEED ${p.speed || 3.0}`,
    `DENSITY ${p.density || 8}`,
    `DIRECTION 1,0`,
    `REFERENCE ${Math.round((p.offsetX || 0) * dotsPerMm)},${Math.round((p.offsetY || 0) * dotsPerMm)}`,
    `CODEPAGE UTF-8`
  ];

  physicalRows.forEach(rowCells => {
    lines.push('CLS');
    rowCells.forEach((cell, colIdx) => {
      if (!cell) return;
      const baseX = marginL + colIdx * (labelW + gapH);
      const baseY = marginT;
      for (const obj of (template.objects || [])) {
        if (obj.doNotPrint) continue;
        const x = Math.round((baseX + (Number(obj.x) || 0)) * dotsPerMm);
        const y = Math.round((baseY + (Number(obj.y) || 0)) * dotsPerMm);
        const val = String(resolveObjectTextFn(obj, cell.record, cell.serialIndex) || '').replace(/"/g, '\\"');
        const rot = Number(obj.rotation) || 0;
        if (obj.type === 'barcode') {
          const h = Math.round((Number(obj.barHeightMm) || 6) * dotsPerMm);
          const narrow = Math.max(1, Math.round(Number(obj.xDots) || 2));
          const hr = obj.humanPos === 'none' ? 0 : 2;
          lines.push(`BARCODE ${x},${y},"128",${h},${hr},${rot},${narrow},${narrow},"${val}"`);
        } else if (obj.type === 'rect') {
          const x2 = x + Math.round((Number(obj.w) || 10) * dotsPerMm);
          const y2 = y + Math.round((Number(obj.h) || 5) * dotsPerMm);
          lines.push(`BOX ${x},${y},${x2},${y2},${Math.max(1, Math.round(0.25 * dotsPerMm))}`);
        } else if (obj.type === 'text') {
          lines.push(`TEXT ${x},${y},"TST24.BF2",${rot},1,1,"${val.replace(/\r?\n/g, ' ')}"`);
        }
      }
    });
    lines.push('PRINT 1,1');
  });
  return lines.join('\r\n') + '\r\n';
}
