// 崇元福利社智慧核 — 零外部相依原生 Word (.docx) 產生引擎
// 使用純 JS CRC32 + STORE-method ZIP 封裝 OpenXML (word/document.xml)，
// 可直接用 Microsoft Word、LibreOffice Writer 與 Google Docs 原生開啟與編輯。

const MM_TO_TWIP = 1440 / 25.4;
const mmToTwip = mm => Math.max(0, Math.round((Number(mm) || 0) * MM_TO_TWIP));

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function u16(n) { return [n & 0xFF, (n >>> 8) & 0xFF]; }
function u32(n) { return [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF]; }

function buildZipBlob(entries, mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const enc = new TextEncoder();
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBytes = enc.encode(name);
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const crc = crc32(data);
    const size = data.length;

    const localHeader = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(crc), ...u32(size), ...u32(size),
      ...u16(nameBytes.length), ...u16(0),
      ...nameBytes
    ]);
    localParts.push(localHeader, data);

    const cdHeader = new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(crc), ...u32(size), ...u32(size),
      ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(offset),
      ...nameBytes
    ]);
    cdParts.push(cdHeader);
    offset += localHeader.length + data.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0),
    ...u16(entries.length), ...u16(entries.length),
    ...u32(cdSize), ...u32(offset), ...u16(0)
  ]);

  return new Blob([...localParts, ...cdParts, eocd], { type: mimeType });
}

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function resolveDocxToken(raw, rec) {
  const r = rec || {};
  const hasRealRec = Object.keys(r).length > 0;
  let hadEmptyToken = false;
  const pick = (val, fallback) => {
    const out = val !== undefined && val !== null ? String(val).trim() : (hasRealRec ? '' : fallback);
    if (!out) hadEmptyToken = true;
    return out;
  };
  const map = k => {
    const key = k.trim();
    if (key === 'company' || key === '公司' || key === 'supplier' || key === '供應商' || key === '品牌') return pick(r.company ?? r.supplier, '崇元');
    if (key === 'product_name' || key === 'porduct_name' || key === '品名' || key === '商品名稱' || key === '名稱') return pick(r.porduct_name ?? r.product_name ?? r.name, '示範商品');
    if (key === 'weight' || key === '重量' || key === 'spec' || key === '規格' || key === '容量') return pick(r.weight ?? r.spec, '');
    if (key === 'unit' || key === '單位' || key === '包裝') return pick(r.unit, '');
    if (key === 'veget' || key === '素食' || key === '素別' || key === '素食別') return pick(r.veget, '');
    if (key === 'price' || key === '售價' || key === '訂價' || key === '價格' || key === '單價') return pick(r.price, '');
    if (key === 'barcode' || key === '條碼' || key === '商品條碼') return pick(r.barcode, '');
    if (key === 'category' || key === '分類') return pick(r.category, '');
    if (key === 'valid_date' || key === '效期' || key === '有效日期') return pick(r.valid_date, '');
    if (key === 'note' || key === 'extra_line' || key === '備註' || key === '第3行' || key === '第三行' || key === '產地') return pick(r.note ?? r.extra_line, '');
    return pick(r[key], '');
  };
  let out = String(raw ?? '')
    .replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, k) => map(k))
    .replace(/«\s*([^»]+?)\s*»/g, (_, k) => map(k));
  if (hadEmptyToken) {
    if (out.replace(/[\s/]+/g, '') === '') return '';
    out = out
      .split(/\r?\n/)
      .map(line => line.replace(/\/{2,}/g, '/').replace(/^\s*\/\s*|\s*\/\s*$/g, '').trim())
      .join('\n');
  }
  return out;
}

function wrapDocxPackage(bodyXml, pageWmm = 210, pageHmm = 297, mTop = 9, mBottom = 9, mLeft = 10, mRight = 10) {
  const orient = pageWmm > pageHmm ? ' w:orient="landscape"' : '';
  const sectPr = `<w:sectPr><w:pgSz w:w="${mmToTwip(pageWmm)}" w:h="${mmToTwip(pageHmm)}"${orient}/><w:pgMar w:top="${mmToTwip(mTop)}" w:right="${mmToTwip(mRight)}" w:bottom="${mmToTwip(mBottom)}" w:left="${mmToTwip(mLeft)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}${sectPr}</w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return buildZipBlob([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: documentXml }
  ]);
}

function borderTagXml(tag, spec, defaultMm = 0.35, defaultColor = '#000000', defaultStyle = 'solid') {
  if (!spec && (!(defaultMm > 0) || defaultStyle === 'none')) {
    return `<w:${tag} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`;
  }
  if (spec && !spec.style && defaultStyle) spec = { ...spec, style: defaultStyle };
  if (!spec) spec = { style: defaultStyle };
  if (spec && (spec.style === 'none' || !Number(spec.widthMm))) {
    return `<w:${tag} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`;
  }
  const mm = spec?.widthMm ?? defaultMm;
  const pt = mm / (25.4 / 72);
  const sz = Math.max(2, Math.round(pt * 8));
  const val = spec?.style === 'dashed' ? 'dashed' : (spec?.style === 'dotted' ? 'dotted' : (spec?.style === 'double' ? 'double' : 'single'));
  const col = String(spec?.color || defaultColor).replace('#', '') || '000000';
  return `<w:${tag} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${escXml(col)}"/>`;
}

function renderRunXml(text, opts = {}) {
  const font = escXml(opts.font || 'Microsoft JhengHei');
  const szHalfPt = Math.max(8, Math.round((Number(opts.sizePt) || 12) * 2));
  const bold = (Number(opts.weight) >= 700 || opts.bold) ? '<w:b/><w:bCs/>' : '';
  const italic = opts.italic ? '<w:i/><w:iCs/>' : '';
  const under = opts.underline ? '<w:u w:val="single"/>' : '';
  const color = escXml(String(opts.color || '#000000').replace('#', '') || '000000');
  const rPr = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}"/><w:sz w:val="${szHalfPt}"/><w:szCs w:val="${szHalfPt}"/>${bold}${italic}${under}<w:color w:val="${color}"/></w:rPr>`;
  const lines = String(text ?? '').split(/\r?\n/);
  return lines.map((line, i) => `${i > 0 ? '<w:r><w:br/></w:r>' : ''}<w:r>${rPr}<w:t xml:space="preserve">${escXml(line)}</w:t></w:r>`).join('');
}

const DOCX_EM_TABLE = new Map();
function measureDocxEm(str) {
  const s = String(str || '');
  if (!s) return 0;
  const hit = DOCX_EM_TABLE.get(s);
  if (hit !== undefined) return hit;
  let em = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) || 0;
    em += (code > 0x2E7F || (code >= 0xFF01 && code <= 0xFF60)) ? 1.02 : 0.58;
  }
  if (DOCX_EM_TABLE.size >= 4096) {
    const fk = DOCX_EM_TABLE.keys().next().value;
    if (fk !== undefined) DOCX_EM_TABLE.delete(fk);
  }
  DOCX_EM_TABLE.set(s, em);
  return em;
}

function computeDocxCellFitScale(segRuns, availWmm, availHmm) {
  if (!segRuns.length || availWmm <= 0 || availHmm <= 0) return 1;
  const ptToMm = 25.4 / 72;
  const logicalLines = [[]];
  for (const sr of segRuns) {
    const parts = String(sr.text ?? '').split(/\r?\n/);
    parts.forEach((part, idx) => {
      if (idx > 0) logicalLines.push([]);
      if (part.length > 0) {
        logicalLines[logicalLines.length - 1].push({
          ems: measureDocxEm(part),
          sizeMm: (Number(sr.sizePt) || 12) * ptToMm
        });
      }
    });
  }
  const nonEmpty = logicalLines.filter(ln => ln.length > 0);
  if (!nonEmpty.length) return 1;

  const evalLayout = sc => {
    let maxW = 0;
    let noWrapH = 0;
    let wrappedH = 0;
    for (const ln of nonEmpty) {
      let lw = 0;
      let lMax = 0;
      for (const seg of ln) {
        lw += seg.ems * seg.sizeMm * sc;
        if (seg.sizeMm * sc > lMax) lMax = seg.sizeMm * sc;
      }
      if (lw > maxW) maxW = lw;
      const lh = lMax * 1.18;
      noWrapH += lh;
      const wraps = Math.max(1, Math.ceil(lw / Math.max(2, availWmm * 0.98)));
      wrappedH += wraps * lh;
    }
    return { maxW, noWrapH, wrappedH };
  };

  const base = evalLayout(1);
  if (base.maxW <= availWmm * 0.98 && base.noWrapH <= availHmm * 0.95) return 1;
  const cleanScale = Math.min(1, (availWmm * 0.95) / Math.max(0.1, base.maxW), (availHmm * 0.93) / Math.max(0.1, base.noWrapH));
  if (cleanScale >= 0.68 || nonEmpty.length === 1) return Math.max(0.45, cleanScale);
  for (let sc = 0.92; sc >= 0.45; sc -= 0.04) {
    if (evalLayout(sc).wrappedH <= availHmm * 0.92) return sc;
  }
  return 0.45;
}

function renderCellXml(cell, widthTwip, rec, tableObj, cellWmm = 0, cellHmm = 0) {
  const isObj = cell && typeof cell === 'object';
  const hAlignRaw = (isObj && (cell.hAlign || cell.align)) || 'left';
  const jc = hAlignRaw === 'right' ? 'right' : (hAlignRaw === 'center' ? 'center' : 'left');
  const vAlignRaw = (isObj && cell.vAlign) || 'middle';
  const vAlign = vAlignRaw === 'middle' ? 'center' : (vAlignRaw === 'bottom' ? 'bottom' : 'top');
  const padMm = isObj && cell.paddingMm !== undefined ? Number(cell.paddingMm) : 1.8;
  const padTwip = mmToTwip(padMm);
  const bg = (isObj && cell.bgColor) ? String(cell.bgColor).replace('#', '') : 'FFFFFF';
  const b = isObj && cell.borders ? cell.borders : {};
  const dRaw = tableObj?.strokeMm;
  const dMm = (dRaw === undefined || dRaw === null || dRaw === '' || !Number.isFinite(Number(dRaw))) ? 0.35 : Number(dRaw);
  const dStyle = tableObj?.strokeStyle || 'solid';
  const dCol = tableObj?.strokeColor || '#000000';
  const gridSpan = isObj && Number(cell.colspan) > 1 ? `<w:gridSpan w:val="${Math.round(cell.colspan)}"/>` : '';

  const tcPr = `<w:tcPr><w:tcW w:w="${widthTwip}" w:type="dxa"/>${gridSpan}<w:tcBorders>${borderTagXml('top', b.t, dMm, dCol, dStyle)}${borderTagXml('left', b.l, dMm, dCol, dStyle)}${borderTagXml('bottom', b.b, dMm, dCol, dStyle)}${borderTagXml('right', b.r, dMm, dCol, dStyle)}</w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="${escXml(bg)}"/><w:tcMar><w:top w:w="${padTwip}" w:type="dxa"/><w:bottom w:w="${padTwip}" w:type="dxa"/><w:left w:w="${padTwip}" w:type="dxa"/><w:right w:w="${padTwip}" w:type="dxa"/></w:tcMar><w:vAlign w:val="${vAlign}"/></w:tcPr>`;

  const availWmm = cellWmm > 0 ? Math.max(4, cellWmm - padMm * 2 - dMm) : 0;
  const availHmm = cellHmm > 0 ? Math.max(3, cellHmm - padMm * 2 - dMm) : 0;

  let runsXml = '';
  if (isObj && Array.isArray(cell.runs) && cell.runs.length) {
    const resolved = cell.runs.map(rn => ({
      rn,
      text: resolveDocxToken(rn.text || '', rec),
      sizePt: Number(rn.sizePt) || Number(tableObj?.fontPt) || 12
    }));
    const sc = (availWmm > 0 && availHmm > 0) ? computeDocxCellFitScale(resolved, availWmm, availHmm) : 1;
    runsXml = resolved.map(({ rn, text, sizePt }) => renderRunXml(text, { ...rn, sizePt: sizePt * sc })).join('');
  } else {
    const raw = isObj ? (cell.text || '') : String(cell || '');
    const resolvedText = resolveDocxToken(raw, rec);
    const basePt = Number(tableObj?.fontPt) || 12;
    const sc = (availWmm > 0 && availHmm > 0) ? computeDocxCellFitScale([{ text: resolvedText, sizePt: basePt }], availWmm, availHmm) : 1;
    runsXml = renderRunXml(resolvedText, { sizePt: basePt * sc, font: 'Microsoft JhengHei', weight: isObj && cell.bold ? 700 : 400 });
  }
  return `<w:tc>${tcPr}<w:p><w:pPr><w:jc w:val="${jc}"/><w:spacing w:before="0" w:after="0" w:line="245" w:lineRule="auto"/></w:pPr>${runsXml}</w:p></w:tc>`;
}

/**
 * 將 /labels 目前範本與選取紀錄匯出為原生 .docx 檔案（支援貨架小卡／大卡雙卡同品與富文字混排）
 */
export function buildLabelTableDocxBlob(template, records = []) {
  const p = template?.page || {};
  const pageW = Number(p.pageWidth) || 297;
  const pageH = Number(p.pageHeight) || 210;
  const mT = Number(p.marginTop) || 9;
  const mB = Number(p.marginBottom) || 9;
  const mL = Number(p.marginLeft) || 10;
  const mR = Number(p.marginRight) || 10;
  const colsOnPage = Math.max(1, Number(p.cols) || 1);
  const dup = Boolean(p.duplicatePerRecord);

  const tblObj = (template?.objects || []).find(o => o.type === 'table');
  const safeRecords = records.length ? records : [{}];

  if (!tblObj) {
    // 非表格範本：匯出每筆商品名稱 / 售價 / 條碼簡表
    const headerCells = ['品名', '條碼', '售價', '效期'].map(h =>
      renderCellXml({ text: h, bold: true, bgColor: '#162847', hAlign: 'center', runs: [{ text: h, weight: 700, sizePt: 11, color: '#FFFFFF' }] }, mmToTwip(42), {}, { strokeMm: 0.25 })
    ).join('');
    const rowsXml = safeRecords.map(rec =>
      '<w:tr>' + [
        renderCellXml(rec.porduct_name || rec.product_name || '', mmToTwip(68), rec, { strokeMm: 0.25, fontPt: 11 }),
        renderCellXml(rec.barcode || '', mmToTwip(46), rec, { strokeMm: 0.25, fontPt: 11 }),
        renderCellXml(String(rec.price ?? ''), mmToTwip(26), rec, { strokeMm: 0.25, fontPt: 11 }),
        renderCellXml(rec.valid_date || '', mmToTwip(32), rec, { strokeMm: 0.25, fontPt: 11 })
      ].join('') + '</w:tr>'
    ).join('');
    const tblXml = `<w:tbl><w:tblPr><w:tblW w:w="${mmToTwip(172)}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tr>${headerCells}</w:tr>${rowsXml}</w:tbl>`;
    return wrapDocxPackage(tblXml, pageW, pageH, mT, mB, mL, mR);
  }

  const cardRows = Math.max(1, Number(tblObj.rows) || 1);
  const cardCols = Math.max(1, Number(tblObj.cols) || 2);
  const cardColWidthsMm = Array.isArray(tblObj.colWidthsMm) && tblObj.colWidthsMm.length === cardCols
    ? tblObj.colWidthsMm.map(Number)
    : Array(cardCols).fill((Number(tblObj.w) || Number(p.labelWidth) || 130) / cardCols);
  const cardRowHeightsMm = Array.isArray(tblObj.rowHeightsMm) && tblObj.rowHeightsMm.length === cardRows
    ? tblObj.rowHeightsMm.map(Number)
    : Array(cardRows).fill((Number(tblObj.h) || Number(p.labelHeight) || 27.8) / cardRows);

  // 若為雙欄並排（如貨架小卡／大卡），把單列擴展為 2 張卡並排（4 欄）
  const slotList = [];
  safeRecords.forEach(rec => {
    slotList.push(rec);
    if (dup) slotList.push(rec);
  });

  const gridColsMm = [];
  for (let s = 0; s < colsOnPage; s++) gridColsMm.push(...cardColWidthsMm);
  const totalW = gridColsMm.reduce((a, b) => a + b, 0);
  const gridXml = `<w:tblGrid>${gridColsMm.map(w => `<w:gridCol w:w="${mmToTwip(w)}"/>`).join('')}</w:tblGrid>`;

  const rowsXml = [];
  for (let i = 0; i < slotList.length; i += colsOnPage) {
    for (let r = 0; r < cardRows; r++) {
      let rowCells = '';
      const rowHmm = Number(cardRowHeightsMm[r]) || (27.8 / cardRows);
      for (let s = 0; s < colsOnPage; s++) {
        const rec = slotList[i + s];
        const cellArr = tblObj.cells?.[r] || [];
        for (let c = 0; c < cardCols; c++) {
          const rawCell = rec ? (cellArr[c] ?? '') : '';
          const cs = (rawCell && typeof rawCell === 'object')
            ? Math.max(1, Math.min(cardCols - c, Number(rawCell.colspan) || 1))
            : 1;
          let spanWidthMm = 0;
          for (let k = 0; k < cs; k++) spanWidthMm += Number(cardColWidthsMm[c + k]) || 0;
          rowCells += renderCellXml(rawCell, mmToTwip(spanWidthMm), rec || {}, tblObj, spanWidthMm, rowHmm);
          if (cs > 1) c += cs - 1;
        }
      }
      rowsXml.push(`<w:tr><w:trPr><w:trHeight w:val="${mmToTwip(rowHmm)}" w:hRule="exact"/></w:trPr>${rowCells}</w:tr>`);
    }
  }

  const tblXml = `<w:tbl><w:tblPr><w:tblW w:w="${mmToTwip(totalW)}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>${gridXml}${rowsXml.join('')}</w:tbl>`;
  return wrapDocxPackage(tblXml, pageW, pageH, mT, mB, mL, mR);
}

/**
 * 將 Univer Docs 文件快照匯出為原生 .docx 檔案
 */
export function buildDocumentDocxBlob(snapshot) {
  const raw = String(snapshot?.body?.dataStream || '');
  // Univer Docs 以 \x1A(tableStart) \x1B(rowStart) \x1C(cellStart) \x1D(cellEnd/tableEnd) 標記表格
  let bodyXml = '';
  let i = 0;
  const emitPara = txt => {
    const clean = txt.replace(/[\x00-\x1F]/g, '');
    bodyXml += `<w:p><w:pPr><w:spacing w:after="120" w:line="280" w:lineRule="auto"/></w:pPr>${renderRunXml(clean, { sizePt: 12, font: 'Microsoft JhengHei' })}</w:p>`;
  };
  while (i < raw.length) {
    const tblStart = raw.indexOf('\x1A', i);
    const before = tblStart === -1 ? raw.slice(i) : raw.slice(i, tblStart);
    before.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').forEach((line, idx, arr) => {
      if (idx === arr.length - 1 && line === '' && tblStart !== -1) return;
      emitPara(line);
    });
    if (tblStart === -1) break;
    const tblEnd = raw.indexOf('\x1D', tblStart);
    const tblChunk = tblEnd === -1 ? raw.slice(tblStart) : raw.slice(tblStart, tblEnd + 1);
    const rowChunks = tblChunk.split('\x1B').slice(1);
    if (rowChunks.length) {
      const maxCols = Math.max(1, ...rowChunks.map(rc => rc.split('\x1C').slice(1).length));
      const colTwip = Math.floor(mmToTwip(166) / maxCols);
      const grid = `<w:tblGrid>${Array.from({ length: maxCols }, () => `<w:gridCol w:w="${colTwip}"/>`).join('')}</w:tblGrid>`;
      const tblPr = `<w:tblPr><w:tblW w:w="${mmToTwip(166)}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="6" w:space="0" w:color="334155"/><w:left w:val="single" w:sz="6" w:space="0" w:color="334155"/><w:bottom w:val="single" w:sz="6" w:space="0" w:color="334155"/><w:right w:val="single" w:sz="6" w:space="0" w:color="334155"/><w:insideH w:val="single" w:sz="6" w:space="0" w:color="334155"/><w:insideV w:val="single" w:sz="6" w:space="0" w:color="334155"/></w:tblBorders></w:tblPr>`;
      const rowsXml = rowChunks.map(rc => {
        const cells = rc.split('\x1C').slice(1);
        const cellsXml = cells.map(c => {
          const text = c.replace(/[\x00-\x1F]/g, '').trim();
          return `<w:tc><w:tcPr><w:tcW w:w="${colTwip}" w:type="dxa"/></w:tcPr><w:p>${renderRunXml(text, { sizePt: 11, font: 'Microsoft JhengHei' })}</w:p></w:tc>`;
        }).join('');
        return `<w:tr>${cellsXml}</w:tr>`;
      }).join('');
      bodyXml += `<w:tbl>${tblPr}${grid}${rowsXml}</w:tbl>`;
    }
    i = tblEnd === -1 ? raw.length : tblEnd + 1;
  }
  return wrapDocxPackage(bodyXml || '<w:p/>', 210, 297, 20, 20, 22, 22);
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
