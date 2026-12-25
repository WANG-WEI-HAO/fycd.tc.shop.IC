// 崇元福利社智慧核 — 共用原生 .xlsx 匯出與 Google Drive (Docs / Sheets) 上傳工具

const XLSX_CDN = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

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
 * 將二維陣列匯出為原生 .xlsx 檔案 Blob（並可選擇直接下載）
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
 * 透過 Google Drive REST API v3 將 .docx / .xlsx 直接上傳並轉換為線上 Google Docs / Google Sheets
 * 若目前帳號尚未授予 drive.file 權限，將彈出 Google 授權視窗。
 */
export async function uploadToGoogleDriveAndOpen({
  blob,
  name,
  targetMimeType, // 'application/vnd.google-apps.document' | 'application/vnd.google-apps.spreadsheet'
  GoogleAuthProvider,
  signInWithPopup,
  auth
}) {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/drive.file');
  provider.setCustomParameters({ prompt: 'consent' });

  const credRes = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(credRes);
  const accessToken = credential?.accessToken;
  if (!accessToken) {
    throw new Error('未取得 Google Drive 上傳授權，請允許存取後再試一次');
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
    throw new Error(`Google Drive 上傳失敗 (HTTP ${res.status})：${errText.slice(0, 160)}`);
  }
  const data = await res.json();
  const link = data.webViewLink || (targetMimeType.includes('spreadsheet')
    ? `https://docs.google.com/spreadsheets/d/${data.id}/edit`
    : `https://docs.google.com/document/d/${data.id}/edit`);
  window.open(link, '_blank', 'noopener,noreferrer');
  return { id: data.id, name: data.name, url: link };
}
