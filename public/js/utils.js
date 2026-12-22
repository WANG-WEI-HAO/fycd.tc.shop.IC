// 共用工具函式：DOM、格式化、會計計算、CSV、圖片壓縮、音效與通知
import { db, doc } from './firebase.js?v=1.6.5';

export const $ = id => document.getElementById(id);

export function fmtTime(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return String(iso);
  }
}

export function fmtMoney(n) {
  return 'NT$' + Number(n || 0).toLocaleString('zh-TW');
}

export function getTaipeiDateISO(isoStr) {
  const d = isoStr ? new Date(isoStr) : new Date();
  const tw = new Date(d.getTime() + 8 * 3600 * 1000);
  return tw.toISOString().slice(0, 10);
}

export async function allocateSeqTx(tx, prefix, nowIso) {
  const ymd = getTaipeiDateISO(nowIso).replace(/-/g, '');
  const ref = doc(db, 'counters', `${prefix}_${ymd}`);
  const snap = await tx.get(ref);
  const next = (snap.exists() ? Number(snap.data().seq || 0) : 0) + 1;
  tx.set(ref, { seq: next, updatedAt: nowIso }, { merge: true });
  return `${prefix}-${ymd}-${String(next).padStart(3, '0')}`;
}

export function calcWeightedAvgCost(oldStock, oldCost, inQty, inCost) {
  const oS = Math.max(0, Number(oldStock || 0));
  const oC = Math.max(0, Number(oldCost || 0));
  const iQ = Math.max(0, Number(inQty || 0));
  const iC = Math.max(0, Number(inCost || 0));
  if (oS + iQ <= 0) return Math.round(iC);
  if (oS <= 0) return Math.round(iC);
  return Math.round(((oS * oC + iQ * iC) / (oS + iQ)) * 100) / 100;
}

export function debounce(fn, wait = 120) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function downloadCSV(filename, rows) {
  const csv = '\uFEFF' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function compareSemVer(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function showToast(type, text) {
  const box = $('toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `app-toast ${type === 'success' ? 'success' : type === 'error' ? 'error' : 'info'}`;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    setTimeout(() => el.remove(), 260);
  }, 2800);
}

export function showMsg(type, text) {
  const ok = $('pos-success-msg');
  const err = $('pos-error-msg');
  if (ok) ok.classList.add('hidden');
  if (err) err.classList.add('hidden');
  const target = type === 'success' ? ok : err;
  if (target) {
    target.textContent = text;
    target.classList.remove('hidden');
    clearTimeout(showMsg._t);
    showMsg._t = setTimeout(() => target.classList.add('hidden'), 3200);
  }
  showToast(type, text);
}

export function showDbWarning(err) {
  const el = $('db-warning');
  if (!el) return;
  el.innerHTML = `<strong>Firestore 連線提醒：</strong>${err?.message || err}`;
  el.classList.remove('hidden');
}

export function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1480;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
  } catch {}
}

export function compressImageToBase64(file, maxSide = 1280) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('讀取圖片失敗'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('圖片格式無法解析'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({ base64: dataUrl.split(',')[1], mimeType: 'image/jpeg', dataUrl });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function extractFirstJson(text) {
  const cleaned = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}
