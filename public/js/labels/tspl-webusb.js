// 崇元福利社智慧核 — Chrome/Edge 原生 WebUSB + TSPL2 高解析 300dpi 直印驅動（相容 TSC TTP-345 等標籤機）
import { drawBarcodeOnDotCanvas } from './barcode-engine.js?v=1.10.0';

let usbDevice = null;
let usbEndpointOut = null;
let usbInterfaceNum = null;

export function isWebUSBSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.usb);
}

export function getConnectedUSBPrinterName() {
  if (!usbDevice || !usbDevice.opened) return '';
  return [usbDevice.manufacturerName, usbDevice.productName].filter(Boolean).join(' ') || `USB 標籤機 (VID:${usbDevice.vendorId.toString(16)})`;
}

/**
 * 請求授權並連線 USB 標籤機（TSC VendorID = 0x1203；允許選取任何 USB 印表機介面）
 */
export async function connectWebUSBPrinter() {
  if (!isWebUSBSupported()) {
    throw new Error('目前瀏覽器不支援 WebUSB（請使用電腦版 Chrome 或 Edge，或改用「瀏覽器驅動列印」）');
  }
  const device = await navigator.usb.requestDevice({
    filters: [
      { vendorId: 0x1203 }, // TSC Auto ID Technology (TSC TTP-345 / TTP-244 / TE200 /TE300)
      { classCode: 7 }      // USB Printer Class (0x07)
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
    throw new Error('找不到此 USB 裝置的列印輸出端點 (Bulk OUT)');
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

/**
 * 將單排底紙（例如 1x3 共 3 格貼紙，或 1x1 單張大貼）渲染為精確 300dpi 1-bit 點陣圖，並封裝成 TSPL2 BITMAP 指令流
 * 優點：微軟正黑體、69.2% 窄體字寬、多行換行、圓角框與整數點 (Integer-Dot) Code 128 條碼 100% 原樣輸出，不依賴印表機內建字卡
 */
export function buildTSPL2RowPayload(template, rowCells, resolveObjectTextFn) {
  const dpi = Number(template.dpi) || 300;
  const dotsPerMm = dpi / 25.4;
  const p = template.page;
  const pageW = Number(p.pageWidth) || 99;
  const pageH = Number(p.pageHeight) || 15;
  const gapV = Number(p.gapVert) ?? 3;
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
    if (!cellRecord) return; // 起始空格跳過不印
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
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = Math.max(1, Math.round((Number(obj.strokeMm) || 0.25) * dotsPerMm));
        if (obj.filled) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(ox, oy, ow, oh);
        } else {
          ctx.strokeRect(ox, oy, ow, oh);
        }
      } else if (obj.type === 'line') {
        ctx.fillStyle = '#000000';
        const thick = Math.max(1, Math.round((Number(obj.strokeMm) || 0.25) * dotsPerMm));
        ctx.fillRect(ox, oy, ow, thick);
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

  // 轉為 TSPL2 1-bit BITMAP（TSPL2 規範：bit 0 = 黑點列印，bit 1 = 空白不印）
  const imgData = ctx.getImageData(0, 0, alignedWidthDots, heightDots).data;
  const bitmap = new Uint8Array(widthBytes * heightDots);
  bitmap.fill(0xFF);

  for (let y = 0; y < heightDots; y++) {
    const rowByteOffset = y * widthBytes;
    const rowPixOffset = y * alignedWidthDots * 4;
    for (let x = 0; x < widthDots; x++) {
      const idx = rowPixOffset + x * 4;
      const lum = imgData[idx] * 0.299 + imgData[idx + 1] * 0.587 + imgData[idx + 2] * 0.114;
      if (lum < 155) {
        bitmap[rowByteOffset + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
  }

  const enc = new TextEncoder();
  const headerCmd = [
    `SIZE ${pageW} mm, ${pageH} mm`,
    `GAP ${gapV} mm, 0 mm`,
    `SPEED ${speed}`,
    `DENSITY ${density}`,
    `DIRECTION 1,0`,
    `REFERENCE ${offXDots},${offYDots}`,
    `CLS`,
    `BITMAP 0,0,${widthBytes},${heightDots},0,`
  ].join('\r\n');
  const footerCmd = `\r\nPRINT 1,1\r\n`;

  const hBytes = enc.encode(headerCmd);
  const fBytes = enc.encode(footerCmd);
  const payload = new Uint8Array(hBytes.length + bitmap.length + fBytes.length);
  payload.set(hBytes, 0);
  payload.set(bitmap, hBytes.length);
  payload.set(fBytes, hBytes.length + bitmap.length);
  return payload;
}

/**
 * 產生純文字可讀版 TSPL2 指令（供檢視或匯出 .tspl 測試檔）
 */
export function generateReadableTSPL2(template, physicalRows, resolveObjectTextFn) {
  const dpi = Number(template.dpi) || 300;
  const dotsPerMm = dpi / 25.4;
  const p = template.page;
  const cols = Math.max(1, Number(p.cols) || 1);
  const labelW = Number(p.labelWidth) || (Number(p.pageWidth) / cols);
  const gapH = Number(p.gapHorz) || 0;
  const marginL = Number(p.marginLeft) || 0;
  const marginT = Number(p.marginTop) || 0;

  const lines = [
    `SIZE ${p.pageWidth} mm, ${p.pageHeight} mm`,
    `GAP ${p.gapVert ?? 3} mm, 0 mm`,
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
          const hr = obj.humanPos === 'none' ? 0 : (obj.humanAlign === 'justify' ? 2 : 2);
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
