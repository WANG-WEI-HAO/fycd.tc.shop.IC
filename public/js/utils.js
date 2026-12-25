// 共用工具函式：DOM、格式化、會計計算、CSV、圖片壓縮、音效與通知
import { db, doc } from './firebase.js?v=1.33.6';

export const $ = id => document.getElementById(id);

export function escHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ));
}

export function fmtTime(iso) {
  if (!iso) return '—';
  try {
    const d = typeof iso?.toDate === 'function' ? iso.toDate() : new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return String(iso);
  }
}

export function fmtMoney(n) {
  return 'NT$' + Number(n || 0).toLocaleString('zh-TW');
}

export function toIsoString(val) {
  if (!val) return '';
  if (typeof val?.toDate === 'function') {
    try { return val.toDate().toISOString(); } catch { return ''; }
  }
  return String(val);
}

export function getTaipeiDateISO(isoStr) {
  const d = !isoStr ? new Date() : (typeof isoStr?.toDate === 'function' ? isoStr.toDate() : new Date(isoStr));
  if (Number.isNaN(d.getTime())) return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(d); // YYYY-MM-DD
}

export async function allocateSeqTx(tx, prefix, nowIso) {
  const dateKey = getTaipeiDateISO(nowIso).replace(/-/g, '');
  const cRef = doc(db, 'counters', `${prefix}_${dateKey}`);
  const cSnap = await tx.get(cRef);
  const next = cSnap.exists() ? (Number(cSnap.data().seq || 0) + 1) : 1;
  return {
    cRef,
    next,
    receiptNo: `${prefix}${dateKey}-${String(next).padStart(3, '0')}`
  };
}

export function calcWeightedAvgCost(oldStock, oldCost, inQty, inCost) {
  const s = Number(oldStock || 0);
  const oc = Number(oldCost || 0);
  const q = Number(inQty || 0);
  const ic = Number(inCost || 0);
  if (s <= 0 || q <= 0) return Math.round(ic * 100) / 100;
  return Math.round(((s * oc + q * ic) / (s + q)) * 100) / 100;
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
  const cleaned = String(text || '').replace(/```json|```/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('AI 回傳格式無法解析');
  return JSON.parse(cleaned.slice(start, end + 1));
}

// 全系統共用自定義彈跳視窗（全面取代瀏覽器原生 alert / confirm / prompt）
function ensureUiDialogHost() {
  let host = document.getElementById('fycd-ui-dialog-backdrop');
  if (host) return host;
  host = document.createElement('div');
  host.id = 'fycd-ui-dialog-backdrop';
  host.style.cssText = 'position:fixed;inset:0;z-index:99990;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,0.56);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);font-family:"Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif;';
  host.innerHTML = `
    <div id="fycd-ui-dialog-box" role="dialog" aria-modal="true" style="width:100%;max-width:420px;background:#ffffff;border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 20px 50px rgba(15,23,42,0.32);overflow:hidden;color:#0f172a;">
      <div id="fycd-ui-dialog-head" style="display:flex;align-items:center;justify-content:space-between;padding:11px 14px;background:#162847;color:#ffffff;font-size:14px;font-weight:800;">
        <span id="fycd-ui-dialog-title">系統提示</span>
        <button type="button" id="fycd-ui-dialog-x" aria-label="關閉" style="background:transparent;border:none;color:#cbd5e1;font-size:16px;cursor:pointer;padding:0 4px;">✕</button>
      </div>
      <div style="padding:14px 16px;">
        <div id="fycd-ui-dialog-msg" style="font-size:13.5px;line-height:1.6;color:#1e293b;white-space:pre-wrap;word-break:break-word;"></div>
        <div id="fycd-ui-dialog-input-wrap" style="margin-top:10px;display:none;">
          <input id="fycd-ui-dialog-input" type="text" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1.5px solid #cbd5e1;border-radius:8px;font-size:13.5px;color:#0f172a;outline:none;" />
          <textarea id="fycd-ui-dialog-textarea" rows="5" style="display:none;width:100%;box-sizing:border-box;padding:8px 10px;border:1.5px solid #cbd5e1;border-radius:8px;font-size:13px;color:#0f172a;outline:none;resize:vertical;font-family:inherit;"></textarea>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;">
        <button type="button" id="fycd-ui-dialog-cancel" style="border:1px solid #cbd5e1;background:#ffffff;color:#334155;border-radius:8px;padding:7px 14px;font-size:13px;font-weight:700;cursor:pointer;">取消</button>
        <button type="button" id="fycd-ui-dialog-ok" style="border:1px solid #0284c7;background:#0284c7;color:#ffffff;border-radius:8px;padding:7px 16px;font-size:13px;font-weight:700;cursor:pointer;">確定</button>
      </div>
    </div>
  `;
  document.body.appendChild(host);
  return host;
}

function openUiDialog({ mode = 'alert', title = '', message = '', defaultValue = '', placeholder = '', okText = '確定', cancelText = '取消', danger = false, multiline = false }) {
  return new Promise(resolve => {
    const host = ensureUiDialogHost();
    const titleEl = document.getElementById('fycd-ui-dialog-title');
    const msgEl = document.getElementById('fycd-ui-dialog-msg');
    const wrapEl = document.getElementById('fycd-ui-dialog-input-wrap');
    const inputEl = document.getElementById('fycd-ui-dialog-input');
    const taEl = document.getElementById('fycd-ui-dialog-textarea');
    const okBtn = document.getElementById('fycd-ui-dialog-ok');
    const cancelBtn = document.getElementById('fycd-ui-dialog-cancel');
    const xBtn = document.getElementById('fycd-ui-dialog-x');

    titleEl.textContent = title || (mode === 'confirm' ? '請確認操作' : (mode === 'prompt' ? '請輸入內容' : '系統提示'));
    msgEl.textContent = String(message ?? '');
    okBtn.textContent = okText;
    okBtn.style.background = danger ? '#dc2626' : '#0284c7';
    okBtn.style.borderColor = danger ? '#dc2626' : '#0284c7';
    cancelBtn.textContent = cancelText;
    cancelBtn.style.display = mode === 'alert' ? 'none' : 'inline-block';

    const isPrompt = mode === 'prompt';
    wrapEl.style.display = isPrompt ? 'block' : 'none';
    if (isPrompt) {
      if (multiline) {
        inputEl.style.display = 'none';
        taEl.style.display = 'block';
        taEl.value = String(defaultValue ?? '');
        taEl.placeholder = placeholder || '';
      } else {
        taEl.style.display = 'none';
        inputEl.style.display = 'block';
        inputEl.value = String(defaultValue ?? '');
        inputEl.placeholder = placeholder || '';
      }
    }

    host.style.display = 'flex';
    const activeField = isPrompt ? (multiline ? taEl : inputEl) : okBtn;
    setTimeout(() => {
      activeField.focus();
      if (isPrompt && typeof activeField.select === 'function') activeField.select();
    }, 20);

    const cleanup = val => {
      host.style.display = 'none';
      document.removeEventListener('keydown', onKey, true);
      host.onclick = null;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      xBtn.onclick = null;
      resolve(val);
    };

    const submit = () => {
      if (mode === 'prompt') cleanup(multiline ? taEl.value : inputEl.value);
      else cleanup(true);
    };
    const cancel = () => {
      if (mode === 'prompt') cleanup(null);
      else if (mode === 'confirm') cleanup(false);
      else cleanup(true);
    };

    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && !(isPrompt && multiline)) {
        e.preventDefault();
        e.stopPropagation();
        submit();
      }
    };
    document.addEventListener('keydown', onKey, true);
    host.onclick = e => { if (e.target === host) cancel(); };
    okBtn.onclick = submit;
    cancelBtn.onclick = cancel;
    xBtn.onclick = cancel;
  });
}

export function uiAlert(message, opts = {}) {
  return openUiDialog({ mode: 'alert', message, ...opts });
}
export function uiConfirm(message, opts = {}) {
  return openUiDialog({ mode: 'confirm', message, ...opts });
}
export function uiPrompt(message, defaultValue = '', opts = {}) {
  return openUiDialog({ mode: 'prompt', message, defaultValue, ...opts });
}
if (typeof window !== 'undefined') {
  window.uiAlert = uiAlert;
  window.uiConfirm = uiConfirm;
  window.uiPrompt = uiPrompt;
}

// 本機儲存備援（localStorage 滿載時自動改存 IndexedDB，避免大文件/試算表暫存失敗）
function openKvIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const req = indexedDB.open('fycd_offline_kv', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function safeLocalSave(key, text) {
  try {
    localStorage.setItem(key, text);
    // 同步清理舊的 IndexedDB 備援項目，避免清空後讀回過期資料
    openKvIdb().then(idb => {
      const tx = idb.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
    }).catch(() => {});
    return 'localStorage';
  } catch {
    const idb = await openKvIdb();
    await new Promise((resolve, reject) => {
      const tx = idb.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(text, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return 'indexedDB';
  }
}

export async function safeLocalLoad(key) {
  try {
    const v = localStorage.getItem(key);
    if (v) return v;
  } catch {}
  try {
    const idb = await openKvIdb();
    return await new Promise((resolve, reject) => {
      const tx = idb.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function safeLocalRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
  try {
    const idb = await openKvIdb();
    await new Promise((resolve, reject) => {
      const tx = idb.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}
