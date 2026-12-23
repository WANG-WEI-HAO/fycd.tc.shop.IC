// 崇元福利社智慧核 — 純網頁原生 BarTender (.btw) 二進位解包與範本解析引擎
// 解包：1. Header / <Metadata> XML  2. 內嵌原版 PNG 預覽圖 (IHDR 尺寸與底圖對位層)  3. Zlib idbtlf 二進位容器 (UTF-16LE CArchive 字串流與欄位綁定)

const PNG_START = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const PNG_END = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]);
const BTW_MAGIC_ASCII = 'Bar Tender Format File';

function findSeq(bytes, seq, from = 0) {
  const max = bytes.length - seq.length;
  outer: for (let i = Math.max(0, from); i <= max; i++) {
    if (bytes[i] !== seq[0]) continue;
    for (let j = 1; j < seq.length; j++) {
      if (bytes[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function extractXmlTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : '';
}

function decodeHeaderMetadata(prefixBytes) {
  // 同時嘗試 UTF-8 與 UTF-16LE 解碼以擷取 <Metadata> 區段
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(prefixBytes);
  const utf16 = new TextDecoder('utf-16le', { fatal: false }).decode(prefixBytes);
  const candidate = utf8.includes('<') && (utf8.includes('Metadata') || utf8.includes('BarTender') || utf8.includes('Printer'))
    ? utf8
    : (utf16.includes('<') ? utf16 : utf8);

  const metaMatch = candidate.match(/<Metadata[\s\S]*?<\/Metadata>/i);
  const xml = metaMatch ? metaMatch[0] : candidate;

  return {
    rawXml: metaMatch ? metaMatch[0] : '',
    archiveVersion: extractXmlTag(xml, 'ArchiveVersion') || extractXmlTag(xml, 'Version'),
    title: extractXmlTag(xml, 'Title') || extractXmlTag(xml, 'DocumentName'),
    author: extractXmlTag(xml, 'Author'),
    printer: extractXmlTag(xml, 'Printer') || extractXmlTag(xml, 'PrinterName') || extractXmlTag(xml, 'TargetPrinter'),
    pageWidth: parseFloat(extractXmlTag(xml, 'PageWidth')) || null,
    pageHeight: parseFloat(extractXmlTag(xml, 'PageHeight')) || null,
    labelWidth: parseFloat(extractXmlTag(xml, 'LabelWidth')) || parseFloat(extractXmlTag(xml, 'TemplateWidth')) || null,
    labelHeight: parseFloat(extractXmlTag(xml, 'LabelHeight')) || parseFloat(extractXmlTag(xml, 'TemplateHeight')) || null,
    rows: parseInt(extractXmlTag(xml, 'Rows'), 10) || null,
    cols: parseInt(extractXmlTag(xml, 'Columns'), 10) || parseInt(extractXmlTag(xml, 'Cols'), 10) || null,
    dataEntryForms: parseInt(extractXmlTag(xml, 'DataEntryForms'), 10) || 1
  };
}

function extractEmbeddedPngs(bytes) {
  const pngs = [];
  let cursor = 0;
  while (pngs.length < 4 && cursor < bytes.length) {
    const s = findSeq(bytes, PNG_START, cursor);
    if (s < 0) break;
    const e = findSeq(bytes, PNG_END, s + PNG_START.length);
    if (e < 0) break;
    const endPos = e + PNG_END.length;
    const slice = bytes.slice(s, endPos);
    // Read IHDR width/height (big-endian uint32 at offset 16 and 20)
    let width = 0, height = 0;
    if (slice.length >= 24) {
      const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
      width = dv.getUint32(16, false);
      height = dv.getUint32(20, false);
    }
    pngs.push({ start: s, end: endPos, width, height, bytes: slice });
    cursor = endPos;
  }
  return pngs;
}

async function pngBytesToCompressedDataUrl(pngBytes, maxDim = 900) {
  if (typeof document === 'undefined' || !pngBytes?.length) return '';
  try {
    const blob = new Blob([pngBytes], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    URL.revokeObjectURL(url);
    const scale = Math.min(1, maxDim / Math.max(1, img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let dataUrl = canvas.toDataURL('image/webp', 0.86);
    if (dataUrl.length > 220000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    }
    return dataUrl;
  } catch {
    return '';
  }
}

async function inflateZlibSlice(slice) {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(fmt);
      const writer = ds.writable.getWriter();
      writer.write(slice).catch(() => {});
      writer.close().catch(() => {});
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        let res;
        try {
          res = await reader.read();
        } catch {
          // 即使尾部有 padding 導致 stream 結尾報錯，前面已解出的 idbtlf chunks 依然完整可用
          break;
        }
        if (res.done) break;
        if (res.value?.length) {
          chunks.push(res.value);
          total += res.value.length;
          if (total > 12 * 1024 * 1024) break;
        }
      }
      if (total > 32) {
        const out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.length; }
        return out;
      }
    } catch {}
  }
  return null;
}

async function extractIdbtlfContainer(bytes, searchAfter = 0) {
  // 1. 優先依照 BarTender 標準容器標記 0x00 0x01 + Zlib header (0x78)
  const candidates = [];
  for (let i = Math.max(0, searchAfter); i < bytes.length - 6; i++) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    if (b0 === 0x78 && (b1 === 0x9C || b1 === 0xDA || b1 === 0x01 || b1 === 0x5E) && ((b0 << 8) + b1) % 31 === 0) {
      // 若前兩個 byte 是 0x00 0x01 優先度最高
      const hasMarker = i >= 2 && bytes[i - 2] === 0x00 && bytes[i - 1] === 0x01;
      candidates.push({ offset: i, priority: hasMarker ? 0 : 1 });
      if (candidates.length >= 16) break;
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.offset - b.offset);

  let best = null;
  for (const cand of candidates.slice(0, 8)) {
    const inflated = await inflateZlibSlice(bytes.subarray(cand.offset));
    if (inflated && inflated.length > (best?.length || 0)) {
      best = inflated;
      const headAscii = new TextDecoder('ascii', { fatal: false }).decode(inflated.subarray(0, 24));
      if (headAscii.includes('idbtlf')) return inflated;
    }
  }
  return best;
}

function isReadableChar(code) {
  if (code === 0x09 || code === 0x0A || code === 0x0D) return true;
  if (code >= 0x20 && code <= 0x7E) return true;
  if (code >= 0x2000 && code <= 0x206F) return true;
  if (code >= 0x3000 && code <= 0x303F) return true;
  if (code >= 0x4E00 && code <= 0x9FFF) return true; // CJK Unified Ideographs
  if (code >= 0xFF00 && code <= 0xFFEF) return true; // Fullwidth forms
  return false;
}

/**
 * 解析 MFC CArchive `FF FE FF` UTF-16LE 字串物件與 ASCII 識別字
 */
export function extractContainerStrings(containerBytes) {
  if (!containerBytes?.length) return [];
  const found = [];
  const seen = new Set();
  const pushStr = s => {
    const clean = String(s || '').replace(/\0/g, '').trim();
    if (clean.length >= 1 && clean.length <= 400 && !seen.has(clean)) {
      seen.add(clean);
      found.push(clean);
    }
  };

  // 1. 標準 BarTender CArchive UTF-16LE 字串標頭：FF FE FF XX 或 FF FE FF FF YY YY
  const len = containerBytes.length;
  for (let i = 0; i < len - 6; i++) {
    if (containerBytes[i] === 0xFF && containerBytes[i + 1] === 0xFE && containerBytes[i + 2] === 0xFF) {
      let charLen = containerBytes[i + 3];
      let strStart = i + 4;
      if (charLen === 0xFF && i + 6 <= len) {
        charLen = containerBytes[i + 4] | (containerBytes[i + 5] << 8);
        strStart = i + 6;
      }
      if (charLen > 0 && charLen <= 1024 && strStart + charLen * 2 <= len) {
        let valid = 0;
        const codes = [];
        for (let c = 0; c < charLen; c++) {
          const code = containerBytes[strStart + c * 2] | (containerBytes[strStart + c * 2 + 1] << 8);
          codes.push(code);
          if (isReadableChar(code)) valid++;
        }
        if (valid / charLen >= 0.75) {
          pushStr(String.fromCharCode(...codes));
          i = strStart + charLen * 2 - 1;
        }
      }
    }
  }

  // 2. 補充掃描一般 ASCII 連續可讀字串（SQL、字型、欄位名）
  let asciiBuf = '';
  for (let i = 0; i < len; i++) {
    const b = containerBytes[i];
    if (b >= 0x20 && b <= 0x7E) {
      asciiBuf += String.fromCharCode(b);
    } else {
      if (asciiBuf.length >= 3 && /[A-Za-z0-9_]/.test(asciiBuf)) pushStr(asciiBuf);
      asciiBuf = '';
    }
  }
  return found;
}

const KNOWN_DB_FIELDS = [
  'porduct_name', 'product_name', 'name', 'valid_date', 'exp_date', 'expiry_date',
  'price', 'unit', 'veget', 'vegetarian_type', 'barcode', 'code', 'print', 'count',
  'copies', 'spec', 'weight', 'supplier', 'category', 'note', 'status', 'no.'
];

const KNOWN_FONTS = [
  'Microsoft JhengHei', '微軟正黑體', 'PMingLiU', '新細明體', 'DFKai-SB', '標楷體', 'Arial', 'Calibri', 'Consolas'
];

/**
 * 將解包後的 .btw 資訊自動轉換為網頁標準範本格式 (Web Label JSON Schema)
 */
export async function parseBtwFile(file) {
  const fileName = file?.name || '匯入範本.btw';
  // 若使用者直接選取先前匯出的 .json 範本包，直接還原
  if (fileName.toLowerCase().endsWith('.json')) {
    const txt = await file.text();
    const parsed = JSON.parse(txt);
    if (parsed && parsed.page && Array.isArray(parsed.objects)) {
      return { template: parsed, report: { type: 'json', fileName, stringsCount: 0 } };
    }
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const headText = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(0, Math.min(256, bytes.length)));
  const isBtwHeader = headText.includes(BTW_MAGIC_ASCII);

  const pngs = extractEmbeddedPngs(bytes);
  const prefixEnd = pngs.length ? pngs[0].start : Math.min(bytes.length, 16384);
  const meta = decodeHeaderMetadata(bytes.subarray(0, prefixEnd));
  const afterPngOffset = pngs.length ? pngs[pngs.length - 1].end : 0;
  const container = await extractIdbtlfContainer(bytes, afterPngOffset) || await extractIdbtlfContainer(bytes, 0);
  const strings = extractContainerStrings(container);

  // 分析解出的字串清單
  const lowerSet = new Map(strings.map(s => [s.toLowerCase(), s]));
  const detectedFields = [];
  for (const f of KNOWN_DB_FIELDS) {
    if (lowerSet.has(f.toLowerCase())) detectedFields.push(lowerSet.get(f.toLowerCase()));
  }
  // 補充 SQL 中出現的 [欄位] 或 `欄位`
  const sqlStrings = strings.filter(s => /\bSELECT\b|\bFROM\b|\bINNER JOIN\b|\$[`'"]?\]/i.test(s));
  for (const sql of sqlStrings) {
    for (const m of sql.matchAll(/\[([^\].$]+)\]/g)) {
      const col = m[1].trim();
      if (col && col.length <= 40 && !detectedFields.includes(col)) detectedFields.push(col);
    }
  }

  const excelPaths = strings.filter(s => /\.(xlsx|xls|csv)$/i.test(s));
  const sheetMatches = [];
  for (const s of strings) {
    for (const m of s.matchAll(/['`[]?([^'`[\]]+?)\$['`\]]?/g)) {
      const sh = m[1].trim();
      if (sh && sh.length <= 30 && !sheetMatches.includes(sh)) sheetMatches.push(sh);
    }
  }

  const detectedPrinter = meta.printer
    || strings.find(s => /TSC\s*TTP[- ]?\d+|Godex|Zebra|Argox|Unitech|BarTender/i.test(s) && !s.includes('Format File'))
    || 'TSC TTP-345';
  const detectedFont = KNOWN_FONTS.find(f => strings.some(s => s.toLowerCase().includes(f.toLowerCase()))) || 'Microsoft JhengHei';
  const copiesField = detectedFields.find(f => /^(print|count|copies)$/i.test(f)) || 'print';

  // 推算紙張與列欄數（優先採用 Metadata，其次依據檔名與內嵌 PNG 預覽圖長寬比智慧判斷）
  const baseTitle = (meta.title || fileName.replace(/\.btw$/i, '')).trim();
  const previewPng = pngs[0] || null;
  const aspect = (previewPng && previewPng.width && previewPng.height) ? (previewPng.width / previewPng.height) : 0;

  let cols = meta.cols || (/1x3|三排/i.test(fileName) ? 3 : /1x2|雙排/i.test(fileName) ? 2 : 1);
  let rows = meta.rows || 1;
  let pageWidth = meta.pageWidth;
  let pageHeight = meta.pageHeight;
  let gapHorz = cols > 1 ? 3.0 : 0;
  let gapVert = 3.0;
  let marginLeft = cols > 1 ? 1.5 : 0;
  let marginRight = cols > 1 ? 1.5 : 0;

  if (!pageWidth || !pageHeight) {
    if (/大貼/.test(fileName) || (cols === 1 && aspect >= 1.25 && aspect <= 1.6 && previewPng?.height > 400)) {
      pageWidth = 71.3;
      pageHeight = 50.0;
      cols = 1;
    } else if (cols === 3 || (!/大貼/.test(fileName) && aspect >= 1.75 && aspect <= 2.45)) {
      // BarTender 內嵌預覽圖通常為「單張標籤」預覽（例如 30.6 x 15mm 長寬比 ~ 2.04），三排底紙總寬約 99~100mm
      cols = /1x1|單排/.test(fileName) ? 1 : 3;
      pageHeight = 15.0;
      pageWidth = cols === 3 ? 99.0 : 32.0;
      gapHorz = cols === 3 ? 3.0 : 0;
      marginLeft = cols === 3 ? 1.0 : 0;
      marginRight = cols === 3 ? 1.0 : 0;
    } else if (aspect > 0) {
      pageHeight = 30.0;
      pageWidth = Math.round(pageHeight * aspect * 10) / 10;
    } else {
      pageWidth = 99.0;
      pageHeight = 15.0;
      cols = 3;
    }
  }

  const labelWidth = meta.labelWidth
    || Math.round(((pageWidth - marginLeft - marginRight - Math.max(0, cols - 1) * gapHorz) / Math.max(1, cols)) * 100) / 100;
  const labelHeight = meta.labelHeight || pageHeight;
  const referencePreview = previewPng ? await pngBytesToCompressedDataUrl(previewPng.bytes) : '';

  // 自動依據解出的欄位建立初始可編輯物件（對齊單張標籤尺寸，使用者可對照原版底圖微調後存檔）
  const nameField = detectedFields.find(f => /porduct_name|product_name|^name$/i.test(f)) || 'porduct_name';
  const priceField = detectedFields.find(f => /^price$/i.test(f)) || 'price';
  const dateField = detectedFields.find(f => /valid_date|exp_date/i.test(f)) || 'valid_date';
  const barcodeField = detectedFields.find(f => /^barcode$|^code$/i.test(f)) || 'barcode';
  const vegetField = detectedFields.find(f => /veget/i.test(f));

  const isSmall = labelHeight <= 20;
  const objects = [
    {
      id: 'obj_name_' + Date.now(),
      type: 'text',
      name: '商品名稱',
      x: 1.2,
      y: 0.9,
      w: Math.max(12, Math.round((labelWidth - 2.4) * 10) / 10),
      h: isSmall ? 4.2 : 10.0,
      rotation: 0,
      fontFamily: detectedFont,
      fontPt: isSmall ? 7.5 : 14,
      bold: true,
      italic: false,
      underline: false,
      inverse: false,
      widthScale: 100,
      align: 'left',
      autoFit: true,
      doNotPrint: false,
      subStrings: [
        { id: 'ss_1', type: 'db_field', field: nameField, sample: '精選年貨商品', prefix: '', suffix: '' }
      ]
    },
    {
      id: 'obj_bc_' + Date.now(),
      type: 'barcode',
      name: '商品條碼',
      x: 1.2,
      y: isSmall ? 5.2 : 16.0,
      w: Math.max(14, Math.round((labelWidth * 0.68) * 10) / 10),
      h: isSmall ? 8.8 : 22.0,
      rotation: 0,
      symbology: 'Code 128',
      subset: 'Auto',
      xDots: isSmall ? 2 : 4,
      barHeightMm: isSmall ? 5.8 : 16.0,
      humanPos: 'below',
      humanAlign: 'justify',
      humanFont: detectedFont,
      humanPt: isSmall ? 5.0 : 9.0,
      humanBold: false,
      doNotPrint: false,
      subStrings: [
        { id: 'ss_2', type: 'db_field', field: barcodeField, sample: 'A091682503024', prefix: '', suffix: '' }
      ]
    },
    {
      id: 'obj_price_' + Date.now(),
      type: 'text',
      name: '售價',
      x: Math.round((labelWidth * 0.66) * 10) / 10,
      y: isSmall ? 5.4 : 18.0,
      w: Math.max(8, Math.round((labelWidth * 0.31) * 10) / 10),
      h: isSmall ? 4.2 : 9.0,
      rotation: 0,
      fontFamily: detectedFont,
      fontPt: isSmall ? 7.5 : 14,
      bold: true,
      italic: false,
      underline: false,
      inverse: false,
      widthScale: 90,
      align: 'right',
      autoFit: true,
      doNotPrint: false,
      subStrings: [
        { id: 'ss_3', type: 'db_field', field: priceField, sample: '150', prefix: '$', suffix: '元' }
      ]
    },
    {
      id: 'obj_date_' + Date.now(),
      type: 'text',
      name: '有效日期',
      x: Math.round((labelWidth * 0.62) * 10) / 10,
      y: isSmall ? 10.2 : 30.0,
      w: Math.max(8, Math.round((labelWidth * 0.35) * 10) / 10),
      h: isSmall ? 3.8 : 7.0,
      rotation: 0,
      fontFamily: detectedFont,
      fontPt: isSmall ? 5.5 : 10,
      bold: false,
      italic: false,
      underline: false,
      inverse: false,
      widthScale: 69.2, // 原版 .btw 常用 69.2% 窄體字寬塞入 8 碼效期
      align: 'right',
      autoFit: false,
      doNotPrint: false,
      subStrings: [
        { id: 'ss_4', type: 'db_field', field: dateField, sample: '20261231', prefix: '', suffix: '' }
      ]
    }
  ];

  if (vegetField) {
    objects.push({
      id: 'obj_veg_' + Date.now(),
      type: 'text',
      name: '素別標示',
      x: Math.round((labelWidth * 0.72) * 10) / 10,
      y: 0.9,
      w: Math.max(6, Math.round((labelWidth * 0.25) * 10) / 10),
      h: isSmall ? 3.6 : 7.0,
      rotation: 0,
      fontFamily: detectedFont,
      fontPt: isSmall ? 5.5 : 10,
      bold: true,
      italic: false,
      underline: false,
      inverse: false,
      widthScale: 85,
      align: 'right',
      autoFit: false,
      doNotPrint: false,
      subStrings: [
        { id: 'ss_5', type: 'db_field', field: vegetField, sample: '全素', prefix: '', suffix: '' }
      ]
    });
  }

  const template = {
    name: baseTitle,
    categoryMap: '',
    sourceFileName: fileName,
    printerName: detectedPrinter,
    dpi: /203/.test(detectedPrinter) ? 203 : 300,
    page: {
      unit: 'mm',
      stockType: 'Roll',
      pageWidth,
      pageHeight,
      rows,
      cols,
      marginTop: 0,
      marginBottom: 0,
      marginLeft,
      marginRight,
      manualSize: true,
      labelWidth,
      labelHeight,
      manualGap: true,
      gapHorz,
      gapVert,
      shape: 'round-rect',
      cornerRadius: 1.5,
      startCorner: 'top-left',
      flowDir: 'horizontal',
      promptStartCell: cols > 1,
      offsetX: 0,
      offsetY: 0,
      copiesMode: 'field',
      copiesField,
      speed: 3.0,
      density: 8
    },
    objects,
    namedSources: [
      { name: 'product_name', value: '精選年貨商品' },
      { name: 'valid_date', value: '20261231' },
      { name: 'price', value: '150' },
      { name: 'vegetarian_type', value: '全素' }
    ],
    formFields: [
      { label: '商品名稱', bindField: nameField, type: 'text' },
      { label: '商品條碼', bindField: barcodeField, type: 'text' },
      { label: '售價 (NT$)', bindField: priceField, type: 'number' },
      { label: '有效日期', bindField: dateField, type: 'text' },
      { label: '列印張數', bindField: copiesField, type: 'number' }
    ],
    dbConfig: {
      excelPath: excelPaths[0] || '',
      sheetName: sheetMatches[0] || '',
      sqlQuery: sqlStrings[0] || '',
      detectedFields
    },
    referencePreview
  };

  return {
    template,
    report: {
      type: 'btw',
      isBtwHeader,
      fileName,
      archiveVersion: meta.archiveVersion || '113002 (相容解析)',
      pngCount: pngs.length,
      previewPixelSize: previewPng ? `${previewPng.width}×${previewPng.height}px` : '無',
      containerBytes: container ? container.length : 0,
      stringsCount: strings.length,
      detectedPrinter,
      detectedFont,
      copiesField,
      excelPaths,
      sheetMatches,
      detectedFields,
      sampleStrings: strings.slice(0, 40)
    }
  };
}
