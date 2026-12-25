// 崇元福利社智慧核 — 共用原生 .xlsx 匯出與 Google Drive (Docs / Sheets) 上傳工具

const XLSX_CDN = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
const DRIVE_TOKEN_KEY = 'fycd_drive_token_v1';

export function cacheDriveAccessToken(token, email) {
  if (!token || typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(DRIVE_TOKEN_KEY, JSON.stringify({
      token,
      email: String(email || '').toLowerCase(),
      expiresAt: Date.now() + 50 * 60 * 1000
    }));
  } catch {}
}

export function getCachedDriveAccessToken(email) {
  if (typeof sessionStorage === 'undefined') return '';
  try {
    const raw = sessionStorage.getItem(DRIVE_TOKEN_KEY);
    if (!raw) return '';
    const data = JSON.parse(raw);
    if (!data?.token || Date.now() > Number(data.expiresAt || 0)) {
      sessionStorage.removeItem(DRIVE_TOKEN_KEY);
      return '';
    }
    const want = String(email || '').toLowerCase();
    if (want && data.email && data.email !== want) return '';
    return data.token;
  } catch {
    return '';
  }
}

export function clearCachedDriveAccessToken() {
  try { sessionStorage.removeItem(DRIVE_TOKEN_KEY); } catch {}
}

function loadXlsxLibrary() {
  if (typeof window !== 'undefined' && window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = XLSX_CDN;
    s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('XLSX 載入失敗'));
    s.onerror = () => reject(new Error('無法載入 SheetJS (.xlsx) 匯出模組'));
    document.head.appendChild(s);
  });
}

/**
 * 將 .xlsx / .xls / .csv 檔案解析為二維陣列（與工作表名稱）
 */
export async function parseSpreadsheetFileToMatrix(file) {
  const XLSX = await loadXlsxLibrary();
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const sheetName = wb.SheetNames[0] || '工作表1';
  const ws = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  return { sheetName, matrix };
}

/**
 * 將二維陣列匯出為原生 .xlsx 檔案 Blob
 */
export async function buildXlsxBlob(matrix, sheetName = '工作表1') {
  const XLSX = await loadXlsxLibrary();
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(matrix);
  XLSX.utils.book_append_sheet(wb, ws, String(sheetName || 'Sheet1').slice(0, 31));
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export async function downloadMatrixAsXlsx(filename, matrix, sheetName = '工作表1') {
  const blob = await buildXlsxBlob(matrix, sheetName);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return blob;
}

/**
 * 透過 Google Drive REST API v3 將 .docx / .xlsx 直接上傳並轉換為線上 Google Docs / Google Sheets。
 * 一律鎖定使用「目前登入智慧核的同一個 Google 帳號」，優先重用登入時快取的 Access Token。
 */
export async function uploadToGoogleDriveAndOpen({
  blob,
  name,
  targetMimeType, // 'application/vnd.google-apps.document' | 'application/vnd.google-apps.spreadsheet'
  GoogleAuthProvider,
  signInWithPopup,
  auth
}) {
  const currentUser = auth?.currentUser;
  const expectedEmail = String(currentUser?.email || '').toLowerCase();
  if (!currentUser || !expectedEmail) {
    throw new Error('請先回首頁使用 Google 帳號登入智慧核，再上傳至 Google Docs / Sheets');
  }

  let accessToken = getCachedDriveAccessToken(expectedEmail);
  if (!accessToken) {
    const provider = new GoogleAuthProvider();
    provider.addScope('https://www.googleapis.com/auth/drive.file');
    // 鎖定使用原本登入智慧核的帳號，不強制跳帳號選單
    provider.setCustomParameters({ login_hint: expectedEmail });

    const credRes = await signInWithPopup(auth, provider);
    const gotEmail = String(credRes?.user?.email || '').toLowerCase();
    if (gotEmail && gotEmail !== expectedEmail) {
      throw new Error(`帳號不符：請使用原本登入智慧核的帳號 (${expectedEmail})`);
    }
    const credential = GoogleAuthProvider.credentialFromResult(credRes);
    accessToken = credential?.accessToken || '';
    if (!accessToken) {
      throw new Error('未取得 Google Drive 上傳授權，請確認彈窗有允許 Google 雲端硬碟存取');
    }
    cacheDriveAccessToken(accessToken, expectedEmail);
  }

  const metadata = {
    name: String(name || '崇元福利社檔案').replace(/\.(docx|xlsx)$/i, ''),
    mimeType: targetMimeType
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);

  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401) {
      clearCachedDriveAccessToken();
      throw new Error('Google Drive 授權已過期，請再點一次上傳按鈕重新授權（會自動沿用目前帳號）');
    }
    if (res.status === 403 && /has not been used|SERVICE_DISABLED|accessNotConfigured/i.test(errText)) {
      throw new Error('專案尚未啟用 Google Drive API，請管理員開啟 drive.googleapis.com 後再試（目前已可先下載 .docx / .xlsx）');
    }
    throw new Error(`Google Drive 上傳失敗 (HTTP ${res.status})：${errText.slice(0, 160)}`);
  }
  const data = await res.json();
  const link = data.webViewLink || (targetMimeType.includes('spreadsheet')
    ? `https://docs.google.com/spreadsheets/d/${data.id}/edit`
    : `https://docs.google.com/document/d/${data.id}/edit`);
  window.open(link, '_blank', 'noopener,noreferrer');
  return { id: data.id, name: data.name, url: link };
}
