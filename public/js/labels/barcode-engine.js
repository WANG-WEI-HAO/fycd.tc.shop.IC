// 崇元福利社智慧核 — 零失真整數點 (Integer-Dot) 條碼渲染引擎
// 支援 Code 128 (Auto / A / B / C)、EAN-13、EAN-8、UPC-A、Code 39、ITF-14、QR Code、Data Matrix
// 並支援原版 BarTender 人眼可讀字元：「無 / 下方 / 上方」與「置中一般字距 / 隨條碼寬度左右分散對齊」

// 標準 Code 128 107 組條空寬度表（每組 6 個數字：黑-白-黑-白-黑-白，總和 11 modules；106 Stop 為 7 個數字 13 modules）
const C128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112'
];

function isDigitAt(str, i) {
  const c = str.charCodeAt(i);
  return c >= 48 && c <= 57;
}

function countDigits(str, start) {
  let n = 0;
  while (start + n < str.length && isDigitAt(str, start + n)) n++;
  return n;
}

function canSetA(ch) {
  const code = ch.charCodeAt(0);
  return code >= 0 && code <= 95;
}

function canSetB(ch) {
  const code = ch.charCodeAt(0);
  return code >= 32 && code <= 127;
}

function charToSetA(ch) {
  const code = ch.charCodeAt(0);
  return code < 32 ? code + 64 : code - 32;
}

function charToSetB(ch) {
  return ch.charCodeAt(0) - 32;
}

/**
 * 產生 Code 128 codewords（支援 Auto / A / B / C）
 */
export function encodeCode128(rawText, subset = 'Auto') {
  const text = String(rawText ?? '').replace(/[^\x00-\x7F]/g, '');
  if (!text.length) return [];

  const mode = String(subset || 'Auto').toUpperCase();
  const codes = [];

  if (mode === 'C' || mode === 'CODE 128-C') {
    const digits = text.replace(/\D/g, '');
    const padded = digits.length % 2 === 1 ? '0' + digits : digits;
    if (!padded.length) return encodeCode128(text, 'B');
    codes.push(105); // Start C
    for (let i = 0; i < padded.length; i += 2) {
      codes.push(parseInt(padded.slice(i, i + 2), 10));
    }
  } else if (mode === 'A' || mode === 'CODE 128-A') {
    codes.push(103); // Start A
    for (const ch of text) {
      const up = canSetA(ch) ? ch : ch.toUpperCase();
      if (canSetA(up)) codes.push(charToSetA(up));
    }
  } else if (mode === 'B' || mode === 'CODE 128-B') {
    codes.push(104); // Start B
    for (const ch of text) {
      if (canSetB(ch)) codes.push(charToSetB(ch));
    }
  } else {
    // Auto optimal switching (BarTender Auto mode)
    let curSet = '';
    let i = 0;
    const initDigits = countDigits(text, 0);
    if (initDigits >= 4 || (initDigits === 2 && text.length === 2)) {
      curSet = 'C';
      codes.push(105);
    } else if (!canSetB(text[0]) && canSetA(text[0])) {
      curSet = 'A';
      codes.push(103);
    } else {
      curSet = 'B';
      codes.push(104);
    }

    while (i < text.length) {
      if (curSet === 'C') {
        if (countDigits(text, i) >= 2) {
          codes.push(parseInt(text.slice(i, i + 2), 10));
          i += 2;
          continue;
        }
        // Switch out of C
        if (!canSetB(text[i]) && canSetA(text[i])) {
          codes.push(101); // Code A
          curSet = 'A';
        } else {
          codes.push(100); // Code B
          curSet = 'B';
        }
      } else {
        const dRun = countDigits(text, i);
        // Switch to C if >= 4 digits ahead (or >= 6 in middle; 4 is optimal when even)
        if (dRun >= 4) {
          if (dRun % 2 === 1) {
            // Encode 1st digit in current set, then switch to C for remaining even digits
            const ch = text[i];
            codes.push(curSet === 'A' ? charToSetA(ch) : charToSetB(ch));
            i++;
          }
          codes.push(99); // Code C
          curSet = 'C';
          continue;
        }
        const ch = text[i];
        if (curSet === 'B' && !canSetB(ch) && canSetA(ch)) {
          codes.push(101);
          curSet = 'A';
        } else if (curSet === 'A' && !canSetA(ch) && canSetB(ch)) {
          codes.push(100);
          curSet = 'B';
        }
        codes.push(curSet === 'A' ? charToSetA(ch) : charToSetB(Math.min(127, Math.max(32, ch.charCodeAt(0))) ? ch : ' '));
        i++;
      }
    }
  }

  // Modulo 103 checksum
  let sum = codes[0] || 104;
  for (let i = 1; i < codes.length; i++) {
    sum += codes[i] * i;
  }
  codes.push(sum % 103);
  codes.push(106); // Stop
  return codes;
}

function patternsToBars(patternList) {
  const bars = []; // array of { black: bool, modules: number }
  for (const pat of patternList) {
    let black = true;
    for (let i = 0; i < pat.length; i++) {
      bars.push({ black, modules: pat.charCodeAt(i) - 48 });
      black = !black;
    }
  }
  return bars;
}

// EAN / UPC encoding tables
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN13_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function calcEanCheckDigit(digitsStr) {
  let sum = 0;
  const len = digitsStr.length;
  for (let i = 0; i < len; i++) {
    const d = digitsStr.charCodeAt(len - 1 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return String((10 - (sum % 10)) % 10);
}

function bitsToBars(bitStr) {
  const bars = [];
  if (!bitStr) return bars;
  let cur = bitStr[0] === '1';
  let count = 1;
  for (let i = 1; i < bitStr.length; i++) {
    const b = bitStr[i] === '1';
    if (b === cur) count++;
    else {
      bars.push({ black: cur, modules: count });
      cur = b;
      count = 1;
    }
  }
  bars.push({ black: cur, modules: count });
  return bars;
}

function encodeEAN13(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length < 12) d = d.padStart(12, '0');
  d = d.slice(0, 12);
  d += calcEanCheckDigit(d);
  const first = d.charCodeAt(0) - 48;
  const parity = EAN13_PARITY[first];
  let bits = '101';
  for (let i = 1; i <= 6; i++) {
    const digit = d.charCodeAt(i) - 48;
    bits += parity[i - 1] === 'L' ? EAN_L[digit] : EAN_G[digit];
  }
  bits += '01010';
  for (let i = 7; i <= 12; i++) {
    bits += EAN_R[d.charCodeAt(i) - 48];
  }
  bits += '101';
  return { bars: bitsToBars(bits), displayValue: d };
}

function encodeEAN8(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length < 7) d = d.padStart(7, '0');
  d = d.slice(0, 7);
  d += calcEanCheckDigit(d);
  let bits = '101';
  for (let i = 0; i < 4; i++) bits += EAN_L[d.charCodeAt(i) - 48];
  bits += '01010';
  for (let i = 4; i < 8; i++) bits += EAN_R[d.charCodeAt(i) - 48];
  bits += '101';
  return { bars: bitsToBars(bits), displayValue: d };
}

function encodeUPCA(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length < 11) d = d.padStart(11, '0');
  d = d.slice(0, 11);
  d += calcEanCheckDigit(d);
  const ean = encodeEAN13('0' + d);
  return { bars: ean.bars, displayValue: d };
}

// Code 39
const C39_MAP = {
  '0':'111221211','1':'211211112','2':'112211112','3':'212211111','4':'111221112',
  '5':'211221111','6':'112221111','7':'111211212','8':'211211211','9':'112211211',
  'A':'211112112','B':'112112112','C':'212112111','D':'111122112','E':'211122111',
  'F':'112122111','G':'111112212','H':'211112211','I':'112112211','J':'111122211',
  'K':'211111122','L':'112111122','M':'212111121','N':'111121122','O':'211121121',
  'P':'112121121','Q':'111111222','R':'211111221','S':'112111221','T':'111121221',
  'U':'221111112','V':'122111112','W':'222111111','X':'121121112','Y':'221121111',
  'Z':'122121111','-':'121111212','.':'221111211',' ':'122111211','$':'121212111',
  '/':'121211121','+':'121112121','%':'111212121','*':'121121211'
};

function encodeCode39(raw) {
  const clean = String(raw || '').toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '');
  const full = `*${clean || '0'}*`;
  const bars = [];
  for (let idx = 0; idx < full.length; idx++) {
    const pat = C39_MAP[full[idx]];
    let black = true;
    for (let i = 0; i < pat.length; i++) {
      bars.push({ black, modules: pat[i] === '2' ? 2 : 1 });
      black = !black;
    }
    if (idx < full.length - 1) bars.push({ black: false, modules: 1 });
  }
  return { bars, displayValue: clean || '0' };
}

// ITF-14 / Interleaved 2 of 5
const ITF_PAT = [
  '11221','21112','12112','22111','11212','21211','12211','11122','21121','12121'
];
function encodeITF14(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 13) d += calcEanCheckDigit(d);
  else if (d.length < 14) d = d.padStart(13, '0'), d += calcEanCheckDigit(d);
  else if (d.length % 2 === 1) d = '0' + d;
  const bars = [
    { black: true, modules: 1 }, { black: false, modules: 1 },
    { black: true, modules: 1 }, { black: false, modules: 1 }
  ];
  for (let i = 0; i < d.length; i += 2) {
    const p1 = ITF_PAT[d.charCodeAt(i) - 48];
    const p2 = ITF_PAT[d.charCodeAt(i + 1) - 48];
    for (let j = 0; j < 5; j++) {
      bars.push({ black: true, modules: p1[j] === '2' ? 2 : 1 });
      bars.push({ black: false, modules: p2[j] === '2' ? 2 : 1 });
    }
  }
  bars.push({ black: true, modules: 2 }, { black: false, modules: 1 }, { black: true, modules: 1 });
  return { bars, displayValue: d };
}

/**
 * 編譯 1D 條碼為模組陣列
 */
export function build1DBars(value, symbology = 'Code 128', subset = 'Auto') {
  const sym = String(symbology || 'Code 128').toUpperCase();
  const str = String(value || '').trim() || '000000';
  if (sym.includes('EAN-13') || sym === 'EAN13') return encodeEAN13(str);
  if (sym.includes('EAN-8') || sym === 'EAN8') return encodeEAN8(str);
  if (sym.includes('UPC-A') || sym === 'UPCA') return encodeUPCA(str);
  if (sym.includes('CODE 39') || sym === 'CODE39') return encodeCode39(str);
  if (sym.includes('ITF')) return encodeITF14(str);
  const codes = encodeCode128(str, subset);
  return {
    bars: patternsToBars(codes.map(c => C128_PATTERNS[c])),
    displayValue: str
  };
}

function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

/**
 * 產生無抗鋸齒 (crispEdges) 精確毫米尺寸 SVG 字串（供畫布與瀏覽器 @page 列印）
 * @param {object} opts
 *   - value: 條碼內容
 *   - symbology: 'Code 128' | 'EAN-13' | 'EAN-8' | 'UPC-A' | 'Code 39' | 'ITF-14' | 'QR Code' | 'Data Matrix'
 *   - subset: 'Auto' | 'A' | 'B' | 'C'
 *   - xDots: X 維度窄條 dots 數（預設 2 dots @ 300dpi = 0.1693 mm）
 *   - dpi: 目標印表機 DPI（預設 300）
 *   - barHeightMm: 條碼線條高度 mm（預設 6.0）
 *   - humanPos: 'below' | 'above' | 'none'
 *   - humanAlign: 'center' | 'justify' (隨條碼寬度左右分散對齊)
 *   - humanFont: 字體名稱
 *   - humanPt: 字級 pt（預設 5）
 *   - humanBold: bool
 */
export function renderBarcodeSVG(opts = {}) {
  const {
    value = 'CY-0001',
    symbology = 'Code 128',
    subset = 'Auto',
    xDots = 2,
    dpi = 300,
    barHeightMm = 6.0,
    humanPos = 'below',
    humanAlign = 'center',
    humanFont = 'Microsoft JhengHei, Arial, sans-serif',
    humanPt = 5,
    humanBold = false,
    quietModules = 0
  } = opts;

  const symUp = String(symbology || 'Code 128').toUpperCase();
  const dotMm = 25.4 / Math.max(72, Number(dpi) || 300);
  const moduleMm = Math.max(1, Math.round(Number(xDots) || 2)) * dotMm;

  // 2D 條碼（QR Code / Data Matrix）透過全域 bwipjs.toSVG 轉成 crisp SVG
  if (symUp.includes('QR') || symUp.includes('MATRIX')) {
    if (typeof window !== 'undefined' && window.bwipjs && typeof window.bwipjs.toSVG === 'function') {
      try {
        const bcid = symUp.includes('MATRIX') ? 'datamatrix' : 'qrcode';
        const svg = window.bwipjs.toSVG({
          bcid,
          text: String(value || ' '),
          scale: 2,
          padding: 0
        });
        const sizeMm = Math.max(4, Number(barHeightMm) || 12);
        return {
          svg: svg.replace('<svg ', `<svg style="width:${sizeMm.toFixed(3)}mm;height:${sizeMm.toFixed(3)}mm;display:block;shape-rendering:crispEdges;" `),
          widthMm: sizeMm,
          heightMm: sizeMm
        };
      } catch {}
    }
  }

  const { bars, displayValue } = build1DBars(value, symbology, subset);
  const totalModules = bars.reduce((s, b) => s + b.modules, 0) + quietModules * 2;
  const widthMm = Math.max(1, totalModules * moduleMm);
  const bhMm = Math.max(1.5, Number(barHeightMm) || 6);
  const ptToMm = 25.4 / 72;
  const fontMm = Math.max(0.8, Number(humanPt || 5) * ptToMm);
  const textGapMm = humanPos === 'none' ? 0 : Math.max(0.25, fontMm * 0.18);
  const textRowMm = humanPos === 'none' ? 0 : (fontMm * 1.15 + textGapMm);
  const totalHeightMm = bhMm + textRowMm;
  const barTopMm = humanPos === 'above' ? textRowMm : 0;

  let curX = quietModules * moduleMm;
  const rects = [];
  for (const seg of bars) {
    const w = seg.modules * moduleMm;
    if (seg.black) {
      rects.push(`<rect x="${curX.toFixed(4)}" y="${barTopMm.toFixed(4)}" width="${w.toFixed(4)}" height="${bhMm.toFixed(4)}" fill="#000"/>`);
    }
    curX += w;
  }

  let textSvg = '';
  if (humanPos !== 'none' && displayValue) {
    const chars = Array.from(String(displayValue));
    const textY = humanPos === 'above'
      ? (fontMm * 0.92)
      : (bhMm + textGapMm + fontMm * 0.92);
    const weight = humanBold ? '700' : '400';

    if (humanAlign === 'justify' && chars.length > 1) {
      // 原版 BarTender「隨條碼寬度左右分散對齊」：每個字元等距鋪滿整個條碼寬度
      const pad = fontMm * 0.32;
      const span = Math.max(0.5, widthMm - pad * 2);
      const step = span / (chars.length - 1);
      textSvg = chars.map((ch, idx) => {
        const cx = pad + idx * step;
        return `<text x="${cx.toFixed(4)}" y="${textY.toFixed(4)}" text-anchor="middle" font-family="${escapeXml(humanFont)}" font-size="${fontMm.toFixed(4)}" font-weight="${weight}" fill="#000">${escapeXml(ch)}</text>`;
      }).join('');
    } else {
      textSvg = `<text x="${(widthMm / 2).toFixed(4)}" y="${textY.toFixed(4)}" text-anchor="middle" font-family="${escapeXml(humanFont)}" font-size="${fontMm.toFixed(4)}" font-weight="${weight}" fill="#000">${escapeXml(displayValue)}</text>`;
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthMm.toFixed(4)} ${totalHeightMm.toFixed(4)}" style="width:${widthMm.toFixed(3)}mm;height:${totalHeightMm.toFixed(3)}mm;display:block;shape-rendering:crispEdges;overflow:visible;">${rects.join('')}${textSvg}</svg>`;
  return { svg, widthMm, heightMm: totalHeightMm, moduleMm, totalModules, displayValue };
}

/**
 * 直接在 Canvas 上以「整數印表機點 (Integer Dots)」繪製條碼（供 WebUSB 300dpi TSPL2 點陣直印，0 灰階抗鋸齒）
 */
export function drawBarcodeOnDotCanvas(ctx, xDot, yDot, opts = {}) {
  const {
    value = 'CY-0001',
    symbology = 'Code 128',
    subset = 'Auto',
    xDots = 2,
    dpi = 300,
    barHeightMm = 6.0,
    humanPos = 'below',
    humanAlign = 'center',
    humanFont = 'Microsoft JhengHei, Arial, sans-serif',
    humanPt = 5,
    humanBold = false
  } = opts;

  const dotsPerMm = (Number(dpi) || 300) / 25.4;
  const symUp = String(symbology || 'Code 128').toUpperCase();

  // 2D 條碼（QR Code / Data Matrix）改呼叫全域 bwipjs.toCanvas 並以關閉抗鋸齒的方式貼至 1-bit 點陣畫布
  if (symUp.includes('QR') || symUp.includes('MATRIX')) {
    const sizeDots = Math.max(24, Math.round(Math.max(4, Number(barHeightMm) || 12) * dotsPerMm));
    if (typeof window !== 'undefined' && window.bwipjs && typeof window.bwipjs.toCanvas === 'function' && typeof document !== 'undefined') {
      try {
        const bcid = symUp.includes('MATRIX') ? 'datamatrix' : 'qrcode';
        const tmp = document.createElement('canvas');
        window.bwipjs.toCanvas(tmp, {
          bcid,
          text: String(value || ' '),
          scale: Math.max(2, Math.round(Number(xDots) || 2)),
          padding: 0,
          backgroundcolor: 'FFFFFF',
          barcolor: '000000'
        });
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(Math.round(xDot), Math.round(yDot), sizeDots, sizeDots);
        ctx.drawImage(tmp, Math.round(xDot), Math.round(yDot), sizeDots, sizeDots);
        ctx.restore();
        return;
      } catch (err) {
        console.warn('[barcode-engine] 2D dot canvas render failed:', err);
      }
    }
    // bwipjs 未載入時繪製明確提示方框，避免靜默誤印成 1D 條碼
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.strokeRect(Math.round(xDot), Math.round(yDot), sizeDots, sizeDots);
    ctx.fillStyle = '#000000';
    ctx.font = `700 ${Math.max(10, Math.round(sizeDots * 0.16))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(symUp.includes('MATRIX') ? 'DM' : 'QR', Math.round(xDot + sizeDots / 2), Math.round(yDot + sizeDots / 2));
    ctx.restore();
    return;
  }

  const modDots = Math.max(1, Math.round(Number(xDots) || 2));
  const { bars, displayValue } = build1DBars(value, symbology, subset);
  const totalDotsW = bars.reduce((s, b) => s + b.modules * modDots, 0);
  const barDotsH = Math.max(8, Math.round((Number(barHeightMm) || 6) * dotsPerMm));
  const fontPx = Math.max(7, Math.round((Number(humanPt || 5) / 72) * (Number(dpi) || 300)));
  const gapDots = humanPos === 'none' ? 0 : Math.max(2, Math.round(fontPx * 0.16));
  const barStartY = Math.round(yDot + (humanPos === 'above' ? fontPx + gapDots : 0));

  ctx.fillStyle = '#000000';
  let cx = Math.round(xDot);
  for (const seg of bars) {
    const w = seg.modules * modDots;
    if (seg.black) {
      ctx.fillRect(cx, barStartY, w, barDotsH);
    }
    cx += w;
  }

  if (humanPos !== 'none' && displayValue) {
    ctx.font = `${humanBold ? '700' : '400'} ${fontPx}px ${humanFont}`;
    ctx.textBaseline = 'top';
    const ty = humanPos === 'above' ? Math.round(yDot) : (barStartY + barDotsH + gapDots);
    const chars = Array.from(String(displayValue));
    if (humanAlign === 'justify' && chars.length > 1) {
      ctx.textAlign = 'center';
      const pad = fontPx * 0.32;
      const span = Math.max(4, totalDotsW - pad * 2);
      const step = span / (chars.length - 1);
      chars.forEach((ch, i) => {
        ctx.fillText(ch, Math.round(xDot + pad + i * step), ty);
      });
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(displayValue, Math.round(xDot + totalDotsW / 2), ty);
    }
  }
  return { widthDots: totalDotsW, heightDots: barDotsH + (humanPos === 'none' ? 0 : fontPx + gapDots) };
}
