// 崇元福利社智慧核 — 純網頁原生 Word (.docx) 貨架標籤表格範本解析引擎
// 零外部相依：使用瀏覽器內建 DecompressionStream('deflate-raw') 解壓 ZIP 與 DOMParser 解析 word/document.xml

const TWIP_TO_MM = 25.4 / 1440;
const round2 = v => Math.round(v * 100) / 100;

function decodeZipText(bytes) {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

async function inflateRawSlice(slice) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('目前瀏覽器不支援 DecompressionStream，無法解析 .docx');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(slice).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const res = await reader.read();
    if (res.done) break;
    if (res.value?.length) {
      chunks.push(res.value);
      total += res.value.length;
      if (total > 20 * 1024 * 1024) break;
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/**
 * 讀取 ZIP Central Directory 並擷取指定檔名 (如 word/document.xml)
 */
async function readZipEntry(bytes, targetName) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 尋找 End of Central Directory (PK\x05\x06)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('無效的 .docx 檔案（找不到 ZIP 目錄）');

  const cdOffset = dv.getUint32(eocd + 16, true);
  const cdCount = dv.getUint16(eocd + 10, true);
  let cur = cdOffset;

  for (let i = 0; i < cdCount && cur + 46 <= bytes.length; i++) {
    if (dv.getUint32(cur, true) !== 0x02014b50) break;
    const method = dv.getUint16(cur + 10, true);
    const compSize = dv.getUint32(cur + 20, true);
    const nameLen = dv.getUint16(cur + 28, true);
    const extraLen = dv.getUint16(cur + 30, true);
    const commentLen = dv.getUint16(cur + 32, true);
    const localOff = dv.getUint32(cur + 42, true);
    const name = decodeZipText(bytes.subarray(cur + 46, cur + 46 + nameLen));

    if (name === targetName) {
      if (localOff + 30 > bytes.length || dv.getUint32(localOff, true) !== 0x04034b50) {
        throw new Error('損毀的 ZIP 本地檔頭');
      }
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const compBytes = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compBytes;
      if (method === 8) return inflateRawSlice(compBytes);
      throw new Error(`不支援的 ZIP 壓縮方式: ${method}`);
    }
    cur += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function wAttr(el, localName) {
  if (!el) return '';
  return el.getAttributeNS(W_NS, localName) || el.getAttribute(`w:${localName}`) || el.getAttribute(localName) || '';
}

function wChildren(el, localName) {
  if (!el) return [];
  const out = [];
  for (const child of el.children) {
    if (child.localName === localName) out.push(child);
  }
  return out;
}

function wFirst(el, localName) {
  return wChildren(el, localName)[0] || null;
}

function normalizeMergeTokenText(txt) {
  const map = {
    '公司': '{{company}}',
    '品名': '{{product_name}}',
    '商品名稱': '{{product_name}}',
    '重量': '{{weight}}',
    '規格': '{{spec}}',
    '單位': '{{unit}}',
    '素食': '{{veget}}',
    '素別': '{{veget}}',
    '訂價': '{{price}}',
    '售價': '{{price}}',
    '價格': '{{price}}',
    '條碼': '{{barcode}}'
  };
  return String(txt || '').replace(/«\s*([^»]+?)\s*»/g, (_, k) => map[k.trim()] || `{{${k.trim()}}}`);
}

function parseBorderSpec(bEl) {
  if (!bEl) return null;
  const val = wAttr(bEl, 'val');
  if (!val || val === 'none' || val === 'nil') return { widthMm: 0, style: 'none', color: '#000000' };
  const sz = parseFloat(wAttr(bEl, 'sz')) || 8; // Word sz in 1/8 pt
  const widthMm = round2((sz / 8) * (25.4 / 72));
  const style = /dash/i.test(val) ? 'dashed' : (/dot/i.test(val) ? 'dotted' : 'solid');
  const rawColor = wAttr(bEl, 'color');
  const color = rawColor && rawColor !== 'auto' ? `#${rawColor}` : '#000000';
  return { widthMm: Math.max(0.1, widthMm), style, color };
}

/**
 * 解析 Word .docx 檔案，轉換為網頁標準範本格式（保留表格欄寬/列高/合併格/富文字 Runs）
 */
export async function parseDocxFile(file) {
  const fileName = file?.name || '匯入貨架卡.docx';
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const xmlBytes = await readZipEntry(bytes, 'word/document.xml');
  if (!xmlBytes) throw new Error('檔案內找不到 word/document.xml');

  const xmlText = decodeZipText(xmlBytes);
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const body = doc.getElementsByTagNameNS(W_NS, 'body')[0] || doc.getElementsByTagName('w:body')[0];
  if (!body) throw new Error('Word XML 結構不含 body');

  // 1. 讀取頁面尺寸與邊距
  const sectPr = wFirst(body, 'sectPr');
  const pgSz = wFirst(sectPr, 'pgSz');
  const pgMar = wFirst(sectPr, 'pgMar');
  const pageWidth = pgSz ? round2((parseFloat(wAttr(pgSz, 'w')) || 16838) * TWIP_TO_MM) : 297;
  const pageHeight = pgSz ? round2((parseFloat(wAttr(pgSz, 'h')) || 11906) * TWIP_TO_MM) : 210;
  const marginTop = pgMar ? round2((parseFloat(wAttr(pgMar, 'top')) || 510) * TWIP_TO_MM) : 9.0;
  const marginBottom = pgMar ? round2((parseFloat(wAttr(pgMar, 'bottom')) || 510) * TWIP_TO_MM) : 9.0;
  const marginLeft = pgMar ? round2((parseFloat(wAttr(pgMar, 'left')) || 510) * TWIP_TO_MM) : 9.0;
  const marginRight = pgMar ? round2((parseFloat(wAttr(pgMar, 'right')) || 510) * TWIP_TO_MM) : 9.0;

  // 2. 解析第一個表格作為貨架標籤卡版型
  const tbl = wFirst(body, 'tbl');
  if (!tbl) throw new Error('Word 檔內沒有找到表格，目前僅支援表格型貨架價卡 .docx');

  const tblGrid = wFirst(tbl, 'tblGrid');
  let allColWidths = wChildren(tblGrid, 'gridCol')
    .map(gc => round2((parseFloat(wAttr(gc, 'w')) || 2000) * TWIP_TO_MM));

  const trList = wChildren(tbl, 'tr');
  if (!allColWidths.length && trList.length) {
    const inferredCols = Math.max(1, wChildren(trList[0], 'tc').length);
    const usableW = Math.max(20, pageWidth - marginLeft - marginRight);
    const eachW = round2(usableW / inferredCols);
    allColWidths = Array.from({ length: inferredCols }, () => eachW);
  }
  const rowHeights = trList.map(tr => {
    const trPr = wFirst(tr, 'trPr');
    const trH = wFirst(trPr, 'trHeight');
    const hVal = trH ? parseFloat(wAttr(trH, 'val')) : 0;
    return hVal > 0 ? round2(hVal * TWIP_TO_MM) : 27.8;
  });

  // 判斷是否為「一列左右兩張價卡並排（共 4 欄）」
  const isTwoUpFourCol = allColWidths.length === 4;
  const takeCols = isTwoUpFourCol ? 2 : allColWidths.length;
  const colWidthsMm = allColWidths.slice(0, takeCols);
  const labelWidth = round2(colWidthsMm.reduce((s, w) => s + w, 0)) || round2(pageWidth - marginLeft - marginRight);
  const firstRowH = rowHeights[0] || 27.8;
  const usableRows = isTwoUpFourCol ? 1 : Math.min(rowHeights.length, 12);
  const rowHeightsMm = isTwoUpFourCol ? [firstRowH] : rowHeights.slice(0, usableRows);
  const labelHeight = round2(rowHeightsMm.reduce((s, h) => s + h, 0));

  const parsedCells = [];
  for (let r = 0; r < usableRows; r++) {
    const tr = trList[r];
    if (!tr) continue;
    const tcs = wChildren(tr, 'tc');
    const rowArr = [];
    for (let c = 0; c < Math.min(tcs.length, takeCols); c++) {
      const tc = tcs[c];
      const tcPr = wFirst(tc, 'tcPr');
      const gridSpanEl = wFirst(tcPr, 'gridSpan');
      const colspan = Math.max(1, parseInt(wAttr(gridSpanEl, 'val'), 10) || 1);
      const vAlignEl = wFirst(tcPr, 'vAlign');
      const vAlignRaw = wAttr(vAlignEl, 'val');
      const vAlign = vAlignRaw === 'center' ? 'middle' : (vAlignRaw === 'bottom' ? 'bottom' : 'top');
      const shd = wFirst(tcPr, 'shd');
      const shdFill = wAttr(shd, 'fill');
      const bgColor = shdFill && shdFill !== 'auto' ? `#${shdFill}` : '#ffffff';

      const tcBorders = wFirst(tcPr, 'tcBorders');
      const borders = tcBorders ? {
        t: parseBorderSpec(wFirst(tcBorders, 'top')),
        r: parseBorderSpec(wFirst(tcBorders, 'right')),
        b: parseBorderSpec(wFirst(tcBorders, 'bottom')),
        l: parseBorderSpec(wFirst(tcBorders, 'left'))
      } : null;

      let hAlign = c === takeCols - 1 && takeCols > 1 ? 'right' : 'left';
      const runs = [];
      const paras = wChildren(tc, 'p');
      paras.forEach((p, pi) => {
        const pPr = wFirst(p, 'pPr');
        const jc = wFirst(pPr, 'jc');
        const jcVal = wAttr(jc, 'val');
        if (pi === 0 && jcVal) {
          hAlign = jcVal === 'right' || jcVal === 'end' ? 'right' : (jcVal === 'center' ? 'center' : 'left');
        }
        const rEls = wChildren(p, 'r');
        rEls.forEach(rEl => {
          const tEl = wFirst(rEl, 't');
          if (!tEl) return;
          const rawTxt = tEl.textContent || '';
          if (!rawTxt) return;
          const rPr = wFirst(rEl, 'rPr');
          const szEl = wFirst(rPr, 'sz');
          const szCsEl = wFirst(rPr, 'szCs');
          const halfPt = parseFloat(wAttr(szEl, 'val')) || parseFloat(wAttr(szCsEl, 'val')) || 40;
          const bEl = wFirst(rPr, 'b');
          const iEl = wFirst(rPr, 'i');
          const uEl = wFirst(rPr, 'u');
          const colorEl = wFirst(rPr, 'color');
          const rFonts = wFirst(rPr, 'rFonts');
          const font = wAttr(rFonts, 'eastAsia') || wAttr(rFonts, 'ascii') || 'Noto Sans TC';
          const colorHex = wAttr(colorEl, 'val');

          runs.push({
            text: normalizeMergeTokenText(rawTxt),
            font,
            weight: bEl ? 900 : 400,
            italic: Boolean(iEl),
            underline: Boolean(uEl && wAttr(uEl, 'val') !== 'none'),
            sizePt: round2(halfPt / 2),
            color: colorHex && colorHex !== 'auto' ? `#${colorHex}` : '#000000'
          });
        });
        if (pi < paras.length - 1 && runs.length) {
          runs[runs.length - 1].text += '\n';
        }
      });

      rowArr.push({
        text: runs.map(rn => rn.text).join(''),
        runs,
        colspan,
        rowspan: 1,
        hAlign,
        vAlign,
        bgColor,
        paddingMm: 2.0,
        borders
      });
    }
    parsedCells.push(rowArr);
  }

  const colsOnSheet = isTwoUpFourCol ? 2 : Math.max(1, Math.floor((pageWidth - 10) / labelWidth));
  const rowsOnSheet = Math.max(1, Math.floor((pageHeight - marginTop - marginBottom) / labelHeight));

  const template = {
    name: fileName.replace(/\.docx$/i, '').trim() || '匯入貨架價卡',
    categoryMap: '',
    sourceFileName: fileName,
    printerName: '一般 Wi-Fi / AirPrint 印表機（系統驅動）',
    printerLang: 'DRIVER',
    dpi: 300,
    page: {
      unit: 'mm',
      mediaType: 'continuous',
      pageWidth,
      pageHeight,
      rows: rowsOnSheet,
      cols: colsOnSheet,
      marginTop,
      marginBottom,
      marginLeft: colsOnSheet === 2 ? round2(Math.max(4, (pageWidth - colsOnSheet * labelWidth) / 2)) : marginLeft,
      marginRight: colsOnSheet === 2 ? round2(Math.max(4, (pageWidth - colsOnSheet * labelWidth) / 2)) : marginRight,
      manualSize: true,
      labelWidth,
      labelHeight,
      manualGap: true,
      gapHorz: 0,
      gapVert: 0,
      shape: 'rect',
      cornerRadius: 0,
      startCorner: 'top-left',
      flowDir: 'horizontal',
      promptStartCell: true,
      duplicatePerRecord: isTwoUpFourCol,
      offsetX: 0,
      offsetY: 0,
      copiesMode: 'fixed',
      copiesField: 'print',
      speed: 3.0,
      density: 8
    },
    objects: [
      {
        id: `tbl_docx_${Date.now()}`,
        type: 'table',
        name: '貨架價卡表格',
        x: 0,
        y: 0,
        w: labelWidth,
        h: labelHeight,
        rows: parsedCells.length,
        cols: takeCols,
        colWidthsMm,
        rowHeightsMm,
        strokeMm: 0.35,
        strokeStyle: 'solid',
        strokeColor: '#000000',
        headerRow: false,
        fontPt: 20,
        cells: parsedCells
      }
    ]
  };

  return {
    template,
    report: {
      type: 'docx',
      fileName,
      rows: parsedCells.length,
      cols: takeCols,
      labelWidth,
      labelHeight,
      isTwoUpFourCol
    }
  };
}

/**
 * 從原生 Word (.docx) 擷取文字段落（含表格列以 Tab 分隔），供「文件」工作區匯入使用
 */
export async function extractDocxParagraphs(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const xmlBytes = await readZipEntry(bytes, 'word/document.xml');
  if (!xmlBytes) throw new Error('無效的 .docx 檔案（找不到 word/document.xml）');
  const xmlText = decodeZipText(xmlBytes);
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const body = doc.getElementsByTagNameNS(W_NS, 'body')[0] || doc.getElementsByTagName('w:body')[0] || doc.documentElement;
  const lines = [];
  for (const child of body.children) {
    if (child.localName === 'p') {
      const texts = Array.from(child.getElementsByTagNameNS(W_NS, 't')).map(n => n.textContent || '');
      lines.push(texts.join(''));
    } else if (child.localName === 'tbl') {
      for (const tr of wChildren(child, 'tr')) {
        const rowCells = wChildren(tr, 'tc').map(tc => {
          const ps = wChildren(tc, 'p').map(p =>
            Array.from(p.getElementsByTagNameNS(W_NS, 't')).map(n => n.textContent || '').join('')
          );
          return ps.join(' ').trim();
        });
        lines.push(rowCells.join('\t'));
      }
    }
  }
  return lines;
}

