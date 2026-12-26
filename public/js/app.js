import { openChoiceMenu } from './choices.js?v=1.34.6';
// 崇元福利社智慧核 — 主應用程式入口（POS 收銀 / 掃碼 / 權限 / 進銷存管理 / AI）
import {
  APP_VERSION,
  PRODUCTS_CACHE_KEY,
  BOOTSTRAP_ADMIN_EMAILS,
  ROLE_ORDER,
  ROLE_LABEL,
  USER_EXTRA_PERM_LABEL,
  PERM_LABEL,
  ROLE_ACCESS,
  normalizeRoles,
  getProfileRoles,
  formatProfileRolesText,
  sanitizeUserPermissions,
  computeEffectiveAccess,
  DEMO_PRODUCTS,
  DEMO_TERMINALS
} from './config.js?v=1.34.6';
import {
  showReceiptModal as renderSharedReceiptModal,
  buildReceiptText,
  triggerReceiptPrint
} from './receipt.js?v=1.34.6';
import {
  app,
  auth,
  db,
  functions,
  httpsCallable,
  getAIInstance,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  runTransaction,
  increment,
  query,
  orderBy,
  serverTimestamp,
  getGenerativeModel
} from './firebase.js?v=1.34.6';
import {
  $,
  fmtTime,
  fmtMoney,
  toIsoString,
  getTaipeiDateISO,
  allocateSeqTx,
  calcWeightedAvgCost,
  debounce,
  downloadCSV,
  showToast,
  showMsg,
  showDbWarning,
  playScanBeep,
  compressImageToBase64,
  extractFirstJson
,
  uiAlert,
  uiConfirm,
  uiPrompt,
  safeLocalRemove,
  escHtml
} from './utils.js?v=1.34.6';
import { initPWA, startNavProgress, triggerViewEnter } from './pwa.js?v=1.34.6';
import { parseRoute, syncRouteUrl, onRouteChange } from './router.js?v=1.34.6';

let initialRoutePending = parseRoute();

let currentUser = null;
let products = [];
let suppliers = [];
let batches = [];
let sales = [];
let heldOrders = [];
let dailyCloses = new Map();
let cmsPageSize = 50;
let bindBarcodeTargetId = null;
let purchaseDraft = [];
let lastReceiptData = null;
let adjustments = [];
let terminals = [];
let usersList = [];
let preassignedList = [];
let cart = [];
let payment = '現金';
let expandedSale = null;
let adminTab = 'overview';
let activeTerminalCode = localStorage.getItem('fycd_active_terminal') || 'POS-1';
let unsubscribers = [];

function getActiveTerminalObj() {
  return terminals.find(t => t.code === activeTerminalCode) || { code: activeTerminalCode || 'POS-1', name: activeTerminalCode || 'POS-1', operatorName: '' };
}

function getOperatorName() {
  return currentUserProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || '系統人員';
}

function clearListeners(resetRole = false) {
  unsubscribers.forEach(u => { try { u(); } catch {} });
  unsubscribers = [];
  if (resetRole) subscribedSignature = null;
}

let autoSeedAttempted = false;
let importingCatalog = false;
const selectedProductIds = new Set();
let pendingImportRows = [];

async function importOriginalCatalog(silent = false) {
  if (!currentUser || importingCatalog) return;
  importingCatalog = true;
  try {
    if (!silent && $('import-builtin-seed-btn')) $('import-builtin-seed-btn').textContent = '匯入中…';
    showMsg('success', '正在從原始「崇元福利社資料庫」匯入 389 項商品與 42 家供應商…');
    const res = await fetch('/seed-data.json');
    if (!res.ok) throw new Error('無法讀取 seed-data.json');
    const seed = await res.json();
    const now = new Date().toISOString();

    // 1. Products (max 500 ops per batch -> 389 fits in 1 batch)
    const pList = seed.products || [];
    for (let i = 0; i < pList.length; i += 350) {
      const b = writeBatch(db);
      pList.slice(i, i + 350).forEach(item => {
        const { docId, ...data } = item;
        b.set(doc(db, 'products', docId), { ...data, updatedAt: serverTimestamp(), updatedBy: currentUser.uid }, { merge: true });
      });
      await b.commit();
    }

    // 2. Suppliers
    const sList = seed.suppliers || [];
    if (sList.length) {
      const sb = writeBatch(db);
      sList.forEach(item => {
        const { docId, ...data } = item;
        const existsSup = suppliers.some(s => s.id === docId);
        sb.set(doc(db, 'suppliers', docId), existsSup ? { ...data } : { ...data, createdAt: serverTimestamp(), createdBy: currentUser.uid }, { merge: true });
      });
      await sb.commit();
    }

    // 3. Default Terminals (ADMIN / POS-1 / POS-2 / WH-1) if empty
    if (terminals.length === 0) {
      const tb = writeBatch(db);
      DEMO_TERMINALS.forEach(item => {
        tb.set(doc(db, 'terminals', item.code), { ...item, updatedAt: serverTimestamp(), updatedBy: currentUser.uid }, { merge: true });
      });
      await tb.commit();
    }

    showMsg('success', `✓ 已完成匯入原始商品 ${pList.length} 項與供應商 ${sList.length} 家！`);
    if (!silent) showToast('success', `已匯入 ${pList.length} 項商品、${sList.length} 家供應商`);
  } catch (err) {
    console.error('Import failed:', err);
    showMsg('error', '匯入原始商品失敗：' + (err?.message || err));
    if (!silent) showToast('error', '匯入失敗：' + (err?.message || err));
  } finally {
    importingCatalog = false;
    if ($('import-builtin-seed-btn')) $('import-builtin-seed-btn').textContent = '匯入內建示範資料庫';
  }
}

// 記憶體快取索引（O(1) 查詢，避免每次掃描/結帳線性搜尋 389 筆商品）
const productById = new Map();
const productByBarcode = new Map();
let productsVersion = 0;
let lastRenderedSelectVer = -1;
let lastRenderedSelectFilter = null;
let adminDirty = false;
let adminRafId = 0;

function rebuildProductIndexes() {
  productById.clear();
  productByBarcode.clear();
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    productById.set(p.id, p);
    if (p.barcode) productByBarcode.set(String(p.barcode).trim().toLowerCase(), p);
  }
  productsVersion += 1;
}

function scheduleAdminRender() {
  const pageAdmin = $('page-admin');
  if (!pageAdmin || pageAdmin.classList.contains('hidden')) {
    adminDirty = true;
    return;
  }
  if (adminRafId) return;
  adminRafId = requestAnimationFrame(() => {
    adminRafId = 0;
    adminDirty = false;
    renderAdmin();
  });
}

function loadProductsWarmCache() {
  try {
    const raw = localStorage.getItem(PRODUCTS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      products = parsed;
      rebuildProductIndexes();
      renderPOS();
    }
  } catch {}
}

function saveProductsWarmCache() {
  try {
    localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify(products));
  } catch {}
}

let subscribedSignature = null;
function getEffectiveAccess(profileOverride) {
  return computeEffectiveAccess(profileOverride || currentUserProfile);
}
function getSubscriptionSignature(acc) {
  return JSON.stringify({
    pos: acc.pos,
    stock: acc.canManageStock,
    fin: acc.canAuditFinance,
    ret: acc.canProcessReturn,
    adm: acc.isAdmin
  });
}

function subscribeData() {
  const acc = getEffectiveAccess();
  const sig = getSubscriptionSignature(acc);
  if (subscribedSignature === sig && unsubscribers.length > 0) return;
  subscribedSignature = sig;
  clearListeners();
  $('db-warning').classList.add('hidden');

  if (!products.length) loadProductsWarmCache();

  unsubscribers.push(onSnapshot(collection(db, 'products'), snap => {
    products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    products.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-Hant'));
    rebuildProductIndexes();
    saveProductsWarmCache();
    // 不自動強塞示範資料庫：清空商品後保持空白，由管理員自由匯入自訂 CSV / Excel / JSON
    renderPOS();
    scheduleAdminRender();
  }, showDbWarning));

  unsubscribers.push(onSnapshot(collection(db, 'terminals'), snap => {
    terminals = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    terminals.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
    syncTerminalSelectors();
    scheduleAdminRender();
  }, () => {}));

  if (acc.pos) {
    unsubscribers.push(onSnapshot(query(collection(db, 'held_orders'), orderBy('createdAt', 'desc')), snap => {
      heldOrders = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
      renderHeldOrders();
    }, () => {}));
  }

  if (acc.canManageStock || acc.canAuditFinance) {
    unsubscribers.push(onSnapshot(collection(db, 'suppliers'), snap => {
      suppliers = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
      suppliers.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-Hant'));
      scheduleAdminRender();
    }, () => {}));

    unsubscribers.push(onSnapshot(query(collection(db, 'batches'), orderBy('createdAt', 'desc')), snap => {
      batches = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
      scheduleAdminRender();
    }, () => {}));

    unsubscribers.push(onSnapshot(query(collection(db, 'inventory_adjustments'), orderBy('createdAt', 'desc')), snap => {
      adjustments = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
      scheduleAdminRender();
    }, () => {}));
  }

  if (acc.canAuditFinance || acc.canProcessReturn) {
    unsubscribers.push(onSnapshot(query(collection(db, 'sales'), orderBy('createdAt', 'desc')), snap => {
      sales = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
      scheduleAdminRender();
    }, () => {}));
  }

  if (acc.canAuditFinance) {
    unsubscribers.push(onSnapshot(collection(db, 'daily_closes'), snap => {
      dailyCloses = new Map();
      snap.docs.forEach(d => dailyCloses.set(d.id, d.data()));
      scheduleAdminRender();
    }, () => {}));
  }

  if (acc.isAdmin) {
    unsubscribers.push(onSnapshot(collection(db, 'users'), snap => {
      usersList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      scheduleAdminRender();
    }, () => {}));

    unsubscribers.push(onSnapshot(collection(db, 'preassigned_users'), snap => {
      preassignedList = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
      preassignedList.sort((a, b) => toIsoString(b.createdAt).localeCompare(toIsoString(a.createdAt)));
      scheduleAdminRender();
    }, () => {}));
  }
}

function isTerminalLockedForUser() {
  const acc = getEffectiveAccess();
  return !acc.isAdmin && Boolean(currentUserProfile?.terminalId);
}

function syncTerminalSelectors() {
  const activeList = terminals.filter(t => t.active !== false);
  const navSel = $('active-terminal-select');
  const mobSel = $('mobile-terminal-select');
  const navBadge = $('active-terminal-badge');
  const mobBadge = $('mobile-terminal-badge');
  const source = activeList.length ? activeList : [{ code: 'POS-1', name: '一號收銀台' }, { code: 'POS-2', name: '二號收銀台' }];
  const locked = isTerminalLockedForUser();
  if (locked) {
    activeTerminalCode = currentUserProfile.terminalId;
  }

  navSel.innerHTML = source.map(t => `<option value="${escHtml(t.code)}">${escHtml(t.code)}（${escHtml(t.name)}）</option>`).join('');
  if (mobSel) mobSel.innerHTML = navSel.innerHTML;
  if (source.some(t => t.code === activeTerminalCode)) navSel.value = activeTerminalCode;
  else if (!locked) {
    activeTerminalCode = source[0].code;
    navSel.value = activeTerminalCode;
  }
  if (mobSel) mobSel.value = activeTerminalCode;

  navSel.disabled = locked;
  navSel.classList.toggle('hidden', locked);
  if (mobSel) { mobSel.disabled = locked; mobSel.classList.toggle('hidden', locked); }

  const cur = getActiveTerminalObj();
  const badgeText = cur.name && cur.name !== cur.code ? `${cur.code}（${cur.name}）` : cur.code;
  if (navBadge) { navBadge.textContent = badgeText; navBadge.classList.toggle('hidden', !locked); }
  if (mobBadge) { mobBadge.textContent = badgeText; mobBadge.classList.toggle('hidden', !locked); }

  $('pos-terminal-label').textContent = `${cur.code}${cur.name && cur.name !== cur.code ? ' · ' + cur.name : ''}`;
  $('cart-terminal-badge').textContent = cur.code;

  const filterSel = $('sales-terminal-filter');
  const prevF = filterSel.value;
  const allCodes = Array.from(new Set([...source.map(t => t.code), ...sales.map(s => s.terminalId).filter(Boolean)]));
  filterSel.innerHTML = `<option value="">全部機台</option>` + allCodes.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
  if (prevF) filterSel.value = prevF;
}

function isBootstrapAdminUser(user) {
  return !!(user && user.email && BOOTSTRAP_ADMIN_EMAILS.includes(user.email.toLowerCase()) && user.emailVerified === true);
}

let unsubMyProfile = null;
let currentUserProfile = null;

function clearMyProfileListener() {
  if (unsubMyProfile) { try { unsubMyProfile(); } catch {} unsubMyProfile = null; }
}

async function ensureUserProfile(user) {
  if (!user || user.isAnonymous || !user.email) return;
  const bootstrap = isBootstrapAdminUser(user);
  const emailLower = user.email.trim().toLowerCase();
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    const bestName = (user.displayName || user.email.split('@')[0] || '使用者').slice(0, 100);

    // 檢查是否已有管理員預先指派白名單（Google 驗證信箱自動認領免待審 · 支援一人多角與細項權限）
    let invite = null;
    const preRef = doc(db, 'preassigned_users', emailLower);
    if (!bootstrap && user.emailVerified === true && (!snap.exists() || snap.data()?.status === 'pending')) {
      try {
        const preSnap = await getDoc(preRef);
        if (preSnap.exists()) invite = preSnap.data();
      } catch {}
    }

    const now = new Date().toISOString();
    if (!snap.exists()) {
      if (invite) {
        const batch = writeBatch(db);
        batch.set(ref, {
          displayName: (invite.displayName || bestName).slice(0, 100),
          email: emailLower,
          role: invite.role || 'pos',
          ...(Array.isArray(invite.roles) ? { roles: invite.roles } : {}),
          ...('permissions' in invite && invite.permissions ? { permissions: invite.permissions } : {}),
          status: 'approved',
          terminalId: invite.terminalId || 'POS-1',
          active: true,
          createdAt: serverTimestamp()
        });
        batch.delete(preRef);
        await batch.commit();
      } else {
        await setDoc(ref, {
          displayName: bestName,
          email: user.emailVerified === true ? emailLower : '',
          role: bootstrap ? 'admin' : 'staff',
          roles: bootstrap ? ['admin'] : ['staff'],
          status: bootstrap ? 'approved' : 'pending',
          terminalId: bootstrap ? 'ADMIN' : 'POS-1',
          active: bootstrap,
          createdAt: serverTimestamp()
        });
      }
    } else if (bootstrap) {
      const data = snap.data();
      if (data.role !== 'admin' || data.status !== 'approved' || data.active !== true) {
        await updateDoc(ref, {
          displayName: data.displayName || bestName,
          role: 'admin',
          roles: ['admin'],
          status: 'approved',
          active: true,
          updatedAt: serverTimestamp()
        });
      }
    } else if (invite && snap.data()?.status === 'pending') {
      const data = snap.data();
      const batch = writeBatch(db);
      batch.update(ref, {
        displayName: (invite.displayName || data.displayName || bestName).slice(0, 100),
        email: emailLower,
        role: invite.role || 'pos',
        ...(Array.isArray(invite.roles) ? { roles: invite.roles } : {}),
        ...('permissions' in invite && invite.permissions ? { permissions: invite.permissions } : {}),
        status: 'approved',
        terminalId: invite.terminalId || 'POS-1',
        active: true,
        updatedAt: serverTimestamp()
      });
      batch.delete(preRef);
      await batch.commit();
    }
  } catch (e) { console.warn('Profile sync skipped:', e); }
}

function showPendingScreen(user, profile) {
  clearListeners();
  document.body.classList.remove('pos-mode');
  $('app-container').classList.add('hidden');
  $('login-view').classList.add('hidden');
  $('pending-view').classList.remove('hidden');
  $('pending-email').textContent = user.email || '(匿名帳號)';
  $('pending-uid').textContent = user.uid;

  const status = profile?.status || 'pending';
  const badge = $('pending-status-badge');
  if (status === 'rejected' || (status === 'approved' && profile?.active === false)) {
    $('pending-icon').textContent = '🚫';
    $('pending-title').textContent = '帳號已停用或未核准';
    $('pending-desc').textContent = '此帳號目前無法進入系統，如有疑問請聯繫福利社管理員。';
    badge.className = 'badge badge-danger';
    badge.textContent = status === 'rejected' ? '未核准' : '已停用';
  } else {
    $('pending-icon').textContent = '⏳';
    $('pending-title').textContent = '等待管理員核准';
    $('pending-desc').textContent = '您的帳號已建立成功，目前正等待管理員審核開通權限。核准後畫面將自動進入系統。';
    badge.className = 'badge badge-warning';
    badge.textContent = '待審核';
  }
}

const bootStartedAt = Date.now();
let splashDismissed = false;
function dismissBootLoader() {
  if (splashDismissed) return;
  splashDismissed = true;
  const elapsed = Date.now() - bootStartedAt;
  const wait = Math.max(0, 1100 - elapsed);
  setTimeout(() => {
    const el = $('boot-loader');
    if (!el) return;
    el.classList.add('splash-out');
    setTimeout(() => el.classList.add('hidden'), 480);
  }, wait);
}

getRedirectResult(auth).catch(err => {
  if (err && err.code) {
    const box = $('auth-error');
    if (box) {
      box.textContent = 'Google 登入失敗：' + (err.message || err.code);
      box.classList.remove('hidden');
    }
  }
});

onAuthStateChanged(auth, async user => {
  dismissBootLoader();
  clearMyProfileListener();
  currentUser = user;
  currentUserProfile = null;
  subscribedSignature = null;

  if (!user) {
    clearListeners(true);
    try { localStorage.removeItem(PRODUCTS_CACHE_KEY); } catch {}
    products = [];
    rebuildProductIndexes();
    document.body.classList.remove('pos-mode');
    $('app-container').classList.add('hidden');
    $('pending-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    return;
  }

  if (user.isAnonymous) {
    showPendingScreen(user, { status: 'rejected', active: false });
    return;
  }

  const bootstrap = isBootstrapAdminUser(user);
  await ensureUserProfile(user);

  // 即時監聽自己的帳號審核狀態與一人多角權限異動
  unsubMyProfile = onSnapshot(doc(db, 'users', user.uid), snap => {
    const rawProfile = snap.exists() ? snap.data() : { status: 'pending', active: false };
    const profile = bootstrap
      ? { ...rawProfile, role: 'admin', roles: Array.from(new Set(['admin', ...(Array.isArray(rawProfile.roles) ? rawProfile.roles : [])])), status: 'approved', active: true }
      : rawProfile;
    currentUserProfile = profile;
    const isAllowed = bootstrap || (profile.status === 'approved' && profile.active === true);

    if (!isAllowed) {
      showPendingScreen(user, profile);
      return;
    }

    const wasHidden = $('app-container').classList.contains('hidden');
    $('login-view').classList.add('hidden');
    $('pending-view').classList.add('hidden');
    $('app-container').classList.remove('hidden');
    const labelName = profile.displayName || user.displayName || user.email?.split('@')[0] || '使用者';
    const roleTag = formatProfileRolesText(profile);
    $('display-name').textContent = `${labelName} (${roleTag})`;
    if ($('mobile-display-name')) $('mobile-display-name').textContent = `${labelName} (${roleTag})`;
    if (profile.terminalId && !localStorage.getItem('fycd_active_terminal')) {
      activeTerminalCode = profile.terminalId;
    }
    const nextAcc = getEffectiveAccess();
    const nextSig = getSubscriptionSignature(nextAcc);
    applyRoleUI();
    if (wasHidden || subscribedSignature !== nextSig) {
      syncTerminalSelectors();
      subscribeData();
    }
  }, err => {
    console.warn('My profile listener error:', err);
    if (bootstrap) {
      currentUserProfile = { displayName: user.displayName || user.email.split('@')[0], email: user.email, role: 'admin', roles: ['admin'], status: 'approved', active: true, terminalId: 'ADMIN' };
      $('login-view').classList.add('hidden');
      $('pending-view').classList.add('hidden');
      $('app-container').classList.remove('hidden');
      applyRoleUI();
      syncTerminalSelectors();
      subscribeData();
    } else {
      showPendingScreen(user, { status: 'pending', active: false });
    }
  });
});

// Auth
const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleProvider.setCustomParameters({ prompt: 'select_account' });
if ($('google-login-btn')) {
  $('google-login-btn').addEventListener('click', async () => {
    const errBox = $('auth-error');
    errBox.classList.add('hidden');
    const btn = $('google-login-btn');
    btn.disabled = true;
    try {
      const loginRes = await signInWithPopup(auth, googleProvider);
      const cred = GoogleAuthProvider.credentialFromResult(loginRes);
      if (cred?.accessToken) {
        try {
          sessionStorage.setItem('fycd_drive_token_v1', JSON.stringify({
            token: cred.accessToken,
            email: String(loginRes?.user?.email || '').toLowerCase(),
            expiresAt: Date.now() + 50 * 60 * 1000
          }));
        } catch {}
      }
    } catch (err) {
      if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment')) {
        try { await signInWithRedirect(auth, googleProvider); return; } catch (rErr) { err = rErr; }
      }
      if (err && err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
        errBox.textContent = err.code === 'auth/operation-not-allowed'
          ? '尚未在 Firebase Console 啟用 Google 登入，請先開啟 Authentication → Sign-in method → Google。'
          : 'Google 登入失敗：' + (err.message || err.code);
        errBox.classList.remove('hidden');
      }
    } finally {
      btn.disabled = false;
    }
  });
}
if ($('pending-logout-btn')) $('pending-logout-btn').addEventListener('click', () => signOut(auth));
$('logout-btn').addEventListener('click', () => signOut(auth));

// Terminal selector
function handleTerminalChange(e) {
  if (isTerminalLockedForUser()) {
    syncTerminalSelectors();
    return;
  }
  activeTerminalCode = e.target.value;
  localStorage.setItem('fycd_active_terminal', activeTerminalCode);
  if ($('active-terminal-select')) $('active-terminal-select').value = activeTerminalCode;
  if ($('mobile-terminal-select')) $('mobile-terminal-select').value = activeTerminalCode;
  const cur = getActiveTerminalObj();
  $('pos-terminal-label').textContent = `${cur.code}${cur.name && cur.name !== cur.code ? ' · ' + cur.name : ''}`;
  $('cart-terminal-badge').textContent = cur.code;
}
$('active-terminal-select').addEventListener('change', handleTerminalChange);
if ($('mobile-terminal-select')) $('mobile-terminal-select').addEventListener('change', handleTerminalChange);

// Hamburger menu toggle
function closeMobileMenu() {
  const drawer = $('mobile-menu-drawer');
  const btn = $('hamburger-btn');
  if (drawer) drawer.classList.add('hidden');
  if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.textContent = '☰'; }
}
if ($('hamburger-btn')) {
  $('hamburger-btn').addEventListener('click', () => {
    const drawer = $('mobile-menu-drawer');
    const isHidden = drawer.classList.toggle('hidden');
    $('hamburger-btn').setAttribute('aria-expanded', String(!isHidden));
    $('hamburger-btn').textContent = isHidden ? '☰' : '✕';
  });
}
if ($('mobile-terminal-select')) {
  $('mobile-terminal-select').addEventListener('change', e => {
    $('active-terminal-select').value = e.target.value;
    $('active-terminal-select').dispatchEvent(new Event('change'));
    closeMobileMenu();
  });
}
if ($('mobile-logout-btn')) $('mobile-logout-btn').addEventListener('click', () => signOut(auth));

// 角色權限分流（一人多角 roles 聯集 ＋ 個人細項微調 permissions，與 firestore.rules 同步）
function getRoleAccess() {
  return getEffectiveAccess();
}
function switchToPage(page, opts = {}) {
  const { tab = null, replace = false, skipHistory = false } = opts;
  const access = getRoleAccess();
  let nextPage = page;
  if (nextPage === 'admin' && !access.admin) nextPage = 'pos';
  if (nextPage === 'pos' && !access.pos) nextPage = 'admin';
  const prevTab = adminTab;
  const wasPosHidden = $('page-pos').classList.contains('hidden');
  const wasAdminHidden = $('page-admin').classList.contains('hidden');
  if (nextPage === 'admin') {
    if (tab && access.tabs.includes(tab)) adminTab = tab;
    else if (!access.tabs.includes(adminTab)) adminTab = access.tabs[0] || 'products';
  }
  $('page-pos').classList.toggle('hidden', nextPage !== 'pos');
  $('page-admin').classList.toggle('hidden', nextPage !== 'admin');
  document.body.classList.toggle('pos-mode', nextPage === 'pos');
  $('nav-pos').classList.toggle('active', nextPage === 'pos');
  $('nav-admin').classList.toggle('active', nextPage === 'admin');
  document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
    const isAct = btn.dataset.page === nextPage;
    btn.classList.toggle('btn-primary', isAct);
    btn.classList.toggle('btn-outline-light', !isAct);
  });
  closeMobileMenu();
  if (!skipHistory) {
    syncRouteUrl(nextPage, adminTab, { replace: replace || nextPage !== page });
  }
  if (nextPage === 'pos' && wasPosHidden) {
    triggerViewEnter($('page-pos'));
  } else if (nextPage === 'admin') {
    renderAdmin();
    if (wasAdminHidden) triggerViewEnter($('page-admin'));
    else if (prevTab !== adminTab) triggerViewEnter($('admin-' + adminTab));
  }
}
function applyRoleUI() {
  const access = getEffectiveAccess();
  if ($('nav-pos')) $('nav-pos').classList.toggle('hidden', !access.pos);
  if ($('nav-admin')) $('nav-admin').classList.toggle('hidden', !access.admin);
  document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
    const allowed = btn.dataset.page === 'pos' ? access.pos : access.admin;
    btn.classList.toggle('hidden', !allowed);
  });
  document.querySelectorAll('.admin-tab').forEach(tabEl => {
    const li = tabEl.closest('.nav-item');
    const allowed = access.tabs.includes(tabEl.dataset.tab);
    if (li) li.classList.toggle('hidden', !allowed);
  });

  // POS 機動志工防誤觸限制（未擁有 pos/admin 或 editPrice 授權時：隱藏整單折讓與記帳按鈕）
  const canDisc = access.canDiscountOrCredit;
  if ($('order-discount-box')) $('order-discount-box').classList.toggle('hidden', !canDisc);
  const creditPayBtn = document.querySelector('.pay-opt[data-pay="記帳"]');
  if (creditPayBtn) creditPayBtn.classList.toggle('hidden', !canDisc);
  if (!canDisc) {
    if ($('order-discount-input')) $('order-discount-input').value = '';
    if ($('order-discount-reason')) $('order-discount-reason').value = '';
    cart.forEach(item => { delete item.discountPrice; delete item.discountNote; });
    if (payment === '記帳') {
      payment = '現金';
      if ($('credit-box')) $('credit-box').classList.add('hidden');
      if ($('cash-calc-box')) $('cash-calc-box').classList.remove('hidden');
    }
  }

  // 後台唯讀／編輯表單顯隱（例如純「財務 / 會計」僅查帳核銷、不改庫存與商品主檔）
  const canStock = access.canManageStock;
  if ($('open-add-btn')) $('open-add-btn').classList.toggle('hidden', !canStock);
  if ($('seed-demo-btn')) $('seed-demo-btn').classList.toggle('hidden', !canStock);
  if ($('open-danger-zone-btn')) $('open-danger-zone-btn').classList.toggle('hidden', !access.isAdmin);
  if ($('cms-batch-del-btn')) $('cms-batch-del-btn').classList.toggle('hidden', !access.isAdmin);
  ['clear-batches-btn', 'clear-sales-btn'].forEach(id => { if ($(id)) $(id).classList.toggle('hidden', !access.isAdmin); });
  if ($('stockin-form')) $('stockin-form').classList.toggle('hidden', !canStock);
  if ($('batch-pay-status')) {
    if (!access.canAuditFinance) $('batch-pay-status').value = 'unpaid';
    $('batch-pay-status').disabled = !access.canAuditFinance;
  }
  if ($('purchase-scan-btn')) $('purchase-scan-btn').classList.toggle('hidden', !canStock);
  if ($('open-ai-purchase-btn')) $('open-ai-purchase-btn').classList.toggle('hidden', !canStock);
  if ($('supplier-form')) $('supplier-form').classList.toggle('hidden', !canStock);
  if ($('adjust-form')) $('adjust-form').classList.toggle('hidden', !canStock);
  if ($('toggle-batch-stocktake-btn')) $('toggle-batch-stocktake-btn').classList.toggle('hidden', !canStock);
  if (!canStock && $('batch-stocktake-card')) $('batch-stocktake-card').classList.add('hidden');

  if (access.admin && !access.tabs.includes(adminTab)) {
    adminTab = access.tabs[0] || 'products';
  }
  if (initialRoutePending) {
    const target = initialRoutePending;
    initialRoutePending = null;
    switchToPage(target.page, { tab: target.tab, replace: true });
    return;
  }
  const curOnAdmin = !$('page-admin').classList.contains('hidden');
  if (curOnAdmin && !access.admin) switchToPage('pos', { replace: true });
  else if (!curOnAdmin && !access.pos && access.admin) switchToPage('admin', { replace: true });
  else {
    renderPOS();
    if (curOnAdmin) renderAdmin();
  }
  document.body.classList.toggle('pos-mode', !$('page-pos').classList.contains('hidden'));
}

// Page navigation（攔截一般點擊走 SPA 路由，保留 Ctrl/Cmd+Click 開新分頁）
document.querySelectorAll('[data-page]').forEach(a => {
  a.addEventListener('click', e => {
    if (a.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
    if (a.tagName === 'A') e.preventDefault();
    switchToPage(a.dataset.page);
  });
});

// 監聽瀏覽器上一頁／下一頁與舊版 hash 切換
onRouteChange(route => {
  if (!currentUser) {
    initialRoutePending = route;
    return;
  }
  switchToPage(route.page, {
    tab: route.tab,
    skipHistory: !route.fromHash && !route.unknown,
    replace: route.fromHash || route.unknown
  });
});

// ---------------- POS ----------------
function updateStockBadge() {
  const sel = $('product-select');
  const badge = $('product-stock-display');
  const p = productById.get(sel.value);
  if (!p) { badge.textContent = ''; return; }
  const low = Number(p.lowStock ?? 5);
  badge.textContent = `庫存: ${p.stock}`;
  badge.className = 'stock-badge tabular-nums ' + (p.stock <= 0 ? 'stock-negative' : p.stock <= low ? 'stock-low' : '');
}

function getCartItemPricing(item, p) {
  const origPrice = Number(p?.price || 0);
  const hasDisc = typeof item.discountPrice === 'number' && Number.isFinite(item.discountPrice) && item.discountPrice >= 0 && item.discountPrice !== origPrice;
  const unitPrice = hasDisc ? item.discountPrice : origPrice;
  const unitDiscount = Math.max(0, origPrice - unitPrice);
  const lineSubtotal = Math.round(unitPrice * item.qty * 100) / 100;
  const lineDiscount = Math.round(unitDiscount * item.qty * 100) / 100;
  return { origPrice, unitPrice, unitDiscount, lineSubtotal, lineDiscount, hasDisc, note: item.discountNote || '' };
}

function getOrderDiscountAmount(subtotal) {
  const raw = Number($('order-discount-input')?.value || 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(Math.max(0, subtotal), Math.round(raw));
}

function renderPOS() {
  const filter = $('product-filter').value.trim().toLowerCase();
  const sel = $('product-select');
  if (lastRenderedSelectVer !== productsVersion || lastRenderedSelectFilter !== filter) {
    const prev = sel.value;
    const activeProducts = products.filter(p => p.active !== false);
    const list = filter
      ? activeProducts.filter(p => (p.name || '').toLowerCase().includes(filter) || (p.barcode || '').toLowerCase().includes(filter))
      : activeProducts;
    sel.innerHTML = list.length
      ? list.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)} — NT$${escHtml(p.price)}</option>`).join('')
      : `<option value="">（尚無商品，請至進銷存管理新增或匯入資料庫）</option>`;
    if (prev && productById.has(prev) && (!filter || list.some(p => p.id === prev))) sel.value = prev;
    lastRenderedSelectVer = productsVersion;
    lastRenderedSelectFilter = filter;
  }
  updateStockBadge();

  const canDisc = getEffectiveAccess().canDiscountOrCredit;
  document.querySelectorAll('.pay-opt').forEach(b => {
    const isCredit = b.dataset.pay === '記帳';
    b.className = 'btn pay-opt ' + (b.dataset.pay === payment ? 'btn-primary' : 'btn-outline-secondary') + (isCredit && !canDisc ? ' hidden' : '');
  });

  const ul = $('cart-items');
  let subtotal = 0;
  let itemDiscTotal = 0;
  if (!cart.length) {
    ul.innerHTML = `<li class="list-group-item text-center text-muted py-5">購物車是空的</li>`;
  } else {
    ul.innerHTML = cart.map((item, idx) => {
      const p = productById.get(item.id);
      if (!p) return '';
      const pr = getCartItemPricing(item, p);
      subtotal += pr.lineSubtotal;
      itemDiscTotal += pr.lineDiscount;
      const priceLine = pr.hasDisc
        ? `<span class="text-muted" style="text-decoration:line-through;font-size:0.75rem;">$${pr.origPrice}</span> <span class="text-danger font-weight-bold">NT$ ${pr.unitPrice}</span> × ${item.qty} = <strong>NT$ ${pr.lineSubtotal}</strong>${pr.note ? ` <span class="badge badge-danger py-0 px-1">${escHtml(pr.note)}</span>` : ''}`
        : `NT$ ${pr.unitPrice} × ${item.qty} = <strong>NT$ ${pr.lineSubtotal}</strong>`;
      return `
        <li class="list-group-item d-flex justify-content-between align-items-center">
          <div style="min-width:0;flex:1;" class="mr-2">
            <div class="font-weight-bold text-truncate">${escHtml(p.name)}</div>
            <div class="small text-muted tabular-nums">${priceLine}</div>
          </div>
          <div class="d-flex align-items-center flex-shrink-0" style="gap:4px;">
            ${canDisc ? `<button data-disc="${idx}" type="button" class="btn ${pr.hasDisc ? 'btn-danger' : 'btn-outline-info'} btn-sm py-0 px-2" title="單品折扣／改價">折</button>` : ''}
            <button data-dec="${idx}" type="button" class="btn btn-outline-secondary btn-sm py-0 px-2">−</button>
            <span class="px-1 small tabular-nums">${item.qty}</span>
            <button data-inc="${idx}" type="button" class="btn btn-outline-secondary btn-sm py-0 px-2">+</button>
            <button data-rm="${idx}" type="button" class="btn btn-link btn-sm text-danger p-0 ml-1">移除</button>
          </div>
        </li>`;
    }).join('');
    ul.querySelectorAll('[data-disc]').forEach(b => b.onclick = () => openDiscountModal(Number(b.dataset.disc)));
    ul.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => {
      const i = Number(b.dataset.dec);
      if (cart[i].qty > 1) cart[i].qty -= 1; else cart.splice(i, 1);
      renderPOS();
    });
    ul.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => {
      cart[Number(b.dataset.inc)].qty += 1;
      renderPOS();
    });
    ul.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => {
      cart.splice(Number(b.dataset.rm), 1);
      renderPOS();
    });
  }
  const orderDiscount = cart.length ? getOrderDiscountAmount(subtotal) : 0;
  const total = Math.max(0, Math.round((subtotal - orderDiscount) * 100) / 100);
  const discSumEl = $('order-discount-summary');
  if (discSumEl) {
    if (cart.length && (orderDiscount > 0 || itemDiscTotal > 0)) {
      const parts = [];
      if (itemDiscTotal > 0) parts.push(`單品已折 NT$ ${itemDiscTotal.toLocaleString('zh-TW')}`);
      if (orderDiscount > 0) parts.push(`小計 NT$ ${subtotal.toLocaleString('zh-TW')} − 整單折讓 NT$ ${orderDiscount.toLocaleString('zh-TW')}`);
      discSumEl.textContent = parts.join(' ｜ ');
      discSumEl.classList.remove('hidden');
    } else {
      discSumEl.classList.add('hidden');
    }
  }
  const countQty = cart.reduce((s, x) => s + x.qty, 0);
  const totalStr = total.toLocaleString('zh-TW');
  window._currentCartTotal = total;
  $('cart-count').textContent = `${countQty} 項`;
  $('total-amount').textContent = totalStr;
  $('checkout-btn').disabled = cart.length === 0;
  if ($('hold-order-btn')) $('hold-order-btn').disabled = cart.length === 0;
  if ($('cart-summary-total')) $('cart-summary-total').textContent = totalStr;
  if ($('cash-calc-box')) $('cash-calc-box').classList.toggle('hidden', payment !== '現金');
  if ($('credit-box')) $('credit-box').classList.toggle('hidden', payment !== '記帳');
  if (typeof updateCashCalc === 'function') updateCashCalc();

  // 同步更新相機掃描視窗內的即時購物車
  if ($('scanner-cart-count')) $('scanner-cart-count').textContent = countQty;
  if ($('scanner-cart-total')) $('scanner-cart-total').textContent = totalStr;
  if ($('scanner-checkout-btn')) $('scanner-checkout-btn').disabled = cart.length === 0;
  const sUl = $('scanner-cart-items');
  if (sUl) {
    if (!cart.length) {
      sUl.innerHTML = `<li class="list-group-item text-center text-muted small py-3">尚未掃描商品</li>`;
    } else {
      sUl.innerHTML = cart.map((item, idx) => {
        const p = productById.get(item.id);
        if (!p) return '';
        const pr = getCartItemPricing(item, p);
        return `
          <li class="list-group-item py-2 px-2 d-flex justify-content-between align-items-center" style="gap:6px;">
            <div style="min-width:0;flex:1;">
              <div class="small font-weight-bold text-truncate">${escHtml(p.name)}</div>
              <div class="text-muted tabular-nums" style="font-size:0.74rem;">${pr.hasDisc ? `<span class="text-danger">折後NT$${pr.unitPrice}</span>` : `NT$${pr.unitPrice}`} × ${item.qty} = <strong>NT$${pr.lineSubtotal}</strong></div>
            </div>
            <div class="d-flex align-items-center flex-shrink-0" style="gap:3px;">
              <button data-sdec="${idx}" type="button" class="btn btn-outline-secondary btn-sm py-0 px-2" style="min-height:26px;">−</button>
              <span class="px-1 small tabular-nums">${item.qty}</span>
              <button data-sinc="${idx}" type="button" class="btn btn-outline-secondary btn-sm py-0 px-2" style="min-height:26px;">+</button>
              <button data-srm="${idx}" type="button" class="btn btn-link btn-sm text-danger p-0 ml-1" style="font-size:0.75rem;">刪</button>
            </div>
          </li>`;
      }).join('');
      sUl.querySelectorAll('[data-sdec]').forEach(b => b.onclick = () => {
        const i = Number(b.dataset.sdec);
        if (cart[i].qty > 1) cart[i].qty -= 1; else cart.splice(i, 1);
        renderPOS();
      });
      sUl.querySelectorAll('[data-sinc]').forEach(b => b.onclick = () => {
        cart[Number(b.dataset.sinc)].qty += 1;
        renderPOS();
      });
      sUl.querySelectorAll('[data-srm]').forEach(b => b.onclick = () => {
        cart.splice(Number(b.dataset.srm), 1);
        renderPOS();
      });
    }
  }
}

function addToCart(pid, qty = 1) {
  const p = productById.get(pid);
  if (!p) return showMsg('error', '找不到商品資料');
  const existing = cart.find(c => c.id === pid);
  if (existing) existing.qty += qty;
  else cart.push({ id: pid, qty });
  renderPOS();
  showMsg('success', `已加入：${p.name} × ${qty}`);
}

function updateCashCalc() {
  const box = $('cash-change-display');
  const inp = $('cash-received');
  if (!box || !inp) return;
  const total = Number(window._currentCartTotal || 0);
  const raw = inp.value.trim();
  if (!raw) {
    box.textContent = 'NT$ 0';
    box.className = 'text-success';
    return;
  }
  const recv = Number(raw);
  const diff = recv - total;
  if (!Number.isFinite(recv) || diff < 0) {
    box.textContent = `尚缺 NT$ ${Math.abs(diff).toLocaleString('zh-TW')}`;
    box.className = 'text-danger';
  } else {
    box.textContent = `NT$ ${diff.toLocaleString('zh-TW')}`;
    box.className = 'text-success';
  }
}

let lastReceiptOptions = { isReprint: false };
function showReceiptModal(rcpt, options = {}) {
  lastReceiptData = rcpt;
  lastReceiptOptions = { ...options };
  renderSharedReceiptModal(rcpt, lastReceiptOptions);
}

// Keep unresolved requests across reloads in the same tab. Only a confirmed
// missing endpoint on the first call can start a separate Firestore transaction.
const activeSales = new Set();
async function submitSale(operation, payload) {
  const key = ['fycd.pending', currentUser.uid, operation, payload.saleId || 'cart'].join(':');
  if (activeSales.has(key)) throw new Error('交易處理中，請勿重複送出');
  activeSales.add(key);
  try {
    const previous = JSON.parse(sessionStorage.getItem(key) || 'null');
    const body = JSON.stringify(payload);
    if (previous && previous.body !== body) {
      const confirmed = await uiConfirm('上一筆交易結果不明。請先核對銷售及庫存紀錄。已核對並確定這是另一筆新交易嗎？');
      if (!confirmed) throw new Error('請先核對上一筆交易');
    }
    const retry = previous?.body === body;
    const requestId = retry ? previous.requestId : crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify({ body, requestId }));
    let response;
    try {
      response = await httpsCallable(functions, operation)({ ...payload, requestId });
    } catch (err) {
      if (!retry && ['functions/not-found', 'functions/unimplemented'].includes(err.code)) {
        sessionStorage.removeItem(key);
        return null;
      }
      if (!retry && ['functions/permission-denied', 'functions/invalid-argument',
          'functions/failed-precondition', 'functions/unauthenticated'].includes(err.code)) {
        sessionStorage.removeItem(key);
        throw err;
      }
    }
    if (!response?.data?.receiptNo) {
      throw new Error('結果待核對，請先查銷售紀錄。請勿換機重送，同分頁以相同內容重試可沿用交易碼 ' + requestId);
    }
    sessionStorage.removeItem(key);
    return response.data;
  } finally {
    activeSales.delete(key);
  }
}

async function checkout() {
  if (!cart.length || !currentUser) return;
  const acc = getEffectiveAccess();
  if (!acc.canDiscountOrCredit && payment === '記帳') {
    showMsg('error', '機動志工帳號僅開放原價現金或轉帳結帳');
    return;
  }
  const btn = $('checkout-btn');
  btn.disabled = true;
  try {
    const now = new Date().toISOString();
    const cashierName = getOperatorName();
    const terminalId = activeTerminalCode || 'POS-1';
    const creditCustomer = (payment === '記帳') ? ($('credit-customer')?.value.trim() || '') : '';
    const discountReason = acc.canDiscountOrCredit ? (($('order-discount-reason')?.value.trim() || '').slice(0, 200)) : '';
    const rawOrderDisc = acc.canDiscountOrCredit ? Number($('order-discount-input')?.value || 0) : 0;
    const reqOrderDisc = (Number.isFinite(rawOrderDisc) && rawOrderDisc > 0) ? Math.round(rawOrderDisc) : 0;
    const rawCashInput = (payment === '現金' && $('cash-received')?.value.trim()) ? Number($('cash-received').value) : null;
    if (rawCashInput !== null && !Number.isFinite(rawCashInput)) {
      showMsg('error', '實收金額格式錯誤');
      return;
    }
    if (cart.length > 50) {
      showMsg('error', '單筆結帳上限為 50 項商品，請分單結帳');
      btn.disabled = cart.length === 0;
      return;
    }
    if (!acc.canDiscountOrCredit && cart.length > 20) {
      showMsg('error', '機動志工單筆原價結帳上限為 20 項商品，請分單結帳');
      btn.disabled = cart.length === 0;
      return;
    }
    const cartSnapshot = cart.map(ci => ({
      id: ci.id,
      qty: ci.qty,
      discountPrice: (acc.canDiscountOrCredit && typeof ci.discountPrice === 'number' && Number.isFinite(ci.discountPrice) && ci.discountPrice >= 0) ? ci.discountPrice : null,
      discountNote: (acc.canDiscountOrCredit && ci.discountNote) ? String(ci.discountNote).slice(0, 60) : ''
    }));

    // 優先走 Cloud Function（posCheckout，後端 Admin SDK 驗證：一般 50 項／志工 20 項）
    // 若後端函式尚未部署（not-found / unimplemented），才自動退回本機交易相容模式
    let result = await submitSale('posCheckout', {
        payment,
        creditCustomer,
        discountReason,
        orderDiscount: reqOrderDisc,
        cashReceived: rawCashInput,
        terminalId,
        cashierName,
        items: cartSnapshot
      });
    if (!result) {
      if (!acc.canDiscountOrCredit && cartSnapshot.length > 4) {
        throw new Error('後端結帳函式（posCheckout）尚未部署，目前機動志工單筆上限為 4 項，請分單結帳或先部署 Cloud Functions');
      }
      if (acc.canDiscountOrCredit && cartSnapshot.length > 10) {
        throw new Error('後端結帳函式（posCheckout）尚未部署，若現行規則尚未更新至 50 項，請分單結帳或先部署 Cloud Functions');
      }
      result = await runTransaction(db, async tx => {
      // 1. 先讀取所有商品與當日序號（Firestore 交易規定：所有讀取必須在寫入前）
      const seqInfo = await allocateSeqTx(tx, 'S', now);
      const prodSnaps = [];
      for (const ci of cartSnapshot) {
        const pRef = doc(db, 'products', ci.id);
        const pSnap = await tx.get(pRef);
        if (!pSnap.exists()) throw new Error('購物車內有商品已被刪除，請重新確認');
        prodSnaps.push({ ref: pRef, snap: pSnap, qty: ci.qty, discountPrice: ci.discountPrice, discountNote: ci.discountNote });
      }

      let subtotal = 0, totalCost = 0;
      const items = [];
      const stockDeltas = {};
      for (const entry of prodSnaps) {
        const pd = entry.snap.data();
        if (pd.active === false) throw new Error(`商品「${pd.name}」已停用，無法結帳`);
        stockDeltas[entry.ref.id] = entry.qty;
        const origPrice = Number(pd.price || 0);
        const cost = Number(pd.cost || 0);
        const hasDisc = entry.discountPrice !== null && entry.discountPrice !== origPrice;
        const unitPrice = hasDisc ? entry.discountPrice : origPrice;
        const discount = Math.max(0, Math.round((origPrice - unitPrice) * 100) / 100);
        subtotal += unitPrice * entry.qty;
        totalCost += cost * entry.qty;
        items.push({
          productId: entry.ref.id,
          name: pd.name,
          qty: entry.qty,
          origPrice,
          price: unitPrice,
          cost,
          ...(discount > 0 ? { discount } : {}),
          ...(hasDisc && entry.discountNote ? { discountNote: entry.discountNote } : {})
        });
      }
      subtotal = Math.round(subtotal * 100) / 100;
      const orderDiscount = Math.min(subtotal, reqOrderDisc);
      const total = Math.max(0, Math.round((subtotal - orderDiscount) * 100) / 100);
      const profit = Math.round((total - totalCost) * 100) / 100;

      let received = total;
      let change = 0;
      if (payment === '現金' && rawCashInput !== null) {
        if (rawCashInput < total) {
          throw new Error(`實收金額不足（應收 NT$ ${total.toLocaleString('zh-TW')}）`);
        }
        received = rawCashInput;
        change = received - total;
      }

      // 2. 原子寫入：序號 + 扣庫（綁定 lastSaleId） + 異動流水（綁定 saleId） + 銷售單（含 stockDeltas）
      const saleRef = doc(collection(db, 'sales'));
      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      for (const entry of prodSnaps) {
        const pd = entry.snap.data();
        const beforeStock = Number(pd.stock || 0);
        const afterStock = beforeStock - entry.qty;
        tx.update(entry.ref, {
          stock: afterStock,
          updatedAt: serverTimestamp(),
          updatedBy: currentUser.uid,
          lastSaleId: saleRef.id
        });
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId: entry.ref.id,
          productName: pd.name,
          type: '銷售扣庫',
          beforeStock,
          delta: -entry.qty,
          afterStock,
          reason: `${terminalId} 結帳扣庫`,
          refNo: seqInfo.receiptNo,
          saleId: saleRef.id,
          operatorName: cashierName,
          terminalId,
          createdAt: serverTimestamp(),
          createdBy: currentUser.uid
        });
      }

      const saleData = {
        receiptNo: seqInfo.receiptNo,
        isVoid: false,
        payment,
        ...(payment === '記帳' ? { creditCustomer, creditStatus: 'unpaid' } : {}),
        subtotal,
        ...(orderDiscount > 0 ? { orderDiscount } : {}),
        ...(orderDiscount > 0 && discountReason ? { discountReason } : {}),
        total,
        profit,
        received,
        change,
        terminalId,
        cashierName,
        items,
        stockDeltas,
        productIds: items.map(i => i.productId),
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      };
      tx.set(saleRef, saleData);
      return { id: saleRef.id, ...saleData, createdAt: now };
      });
    }

    cart = [];
    if ($('cash-received')) $('cash-received').value = '';
    if ($('credit-customer')) $('credit-customer').value = '';
    if ($('order-discount-input')) $('order-discount-input').value = '';
    if ($('order-discount-reason')) $('order-discount-reason').value = '';
    renderPOS();
    showReceiptModal(result);
    const chgText = (result.payment === '現金' && result.change > 0) ? `，應找 NT$ ${result.change.toLocaleString('zh-TW')}` : '';
    showMsg('success', `結帳成功！單號 ${result.receiptNo}${chgText}`);
  } catch (err) {
    showMsg('error', '結帳失敗：' + (err.message || err));
  } finally {
    btn.disabled = cart.length === 0;
  }
}

// ---------------- CSV Helper ----------------
// ---------------- 進銷存管理後台 ----------------
async function voidSale(saleId) {
  if (!currentUser || !getEffectiveAccess().canProcessReturn) return;
  const orig = sales.find(s => s.id === saleId);
  if (!orig || orig.isVoid) return;
  if (sales.some(s => s.isVoid && s.voidOf === saleId)) {
    return showToast('error', '此單據已沖銷過，不可重複沖銷');
  }
  const noLabel = orig.receiptNo || orig.id.slice(0, 8);
  const reason = await uiPrompt(`確定要作廢／退貨沖銷單據「${noLabel}」（NT$ ${Number(orig.total).toLocaleString('zh-TW')}）嗎？\n請輸入沖銷原因：`, '退貨 / 結帳更正');
  if (reason === null) return;
  const now = new Date().toISOString();
  const operatorName = getOperatorName();
  try {
    let res = (await submitSale('posVoidSale', {
        saleId,
        reason: reason || '退貨沖銷',
        operatorName,
        terminalId: activeTerminalCode || orig.terminalId || 'ADMIN'
      }))?.receiptNo;
    if (!res) {
      res = await runTransaction(db, async tx => {
      const origRef = doc(db, 'sales', saleId);
      const origSnap = await tx.get(origRef);
      if (!origSnap.exists()) throw new Error('找不到原始銷售單');
      const origDoc = origSnap.data();
      if (origDoc.isVoid || origDoc.isFullyVoided || Number(origDoc.refundedTotal || 0) > 0 || Object.values(origDoc.returnedQty || {}).some(q => Number(q) > 0)) {
        throw new Error('此單據已沖銷或已有部分退貨，請改用單品「退此項」');
      }
      const seqInfo = await allocateSeqTx(tx, 'R', now);
      const qtyByPid = new Map();
      for (const it of (origDoc.items || [])) {
        if (!it.productId || !(Number(it.qty) > 0)) continue;
        const prev = qtyByPid.get(it.productId) || { qty: 0, name: it.name || '' };
        qtyByPid.set(it.productId, { qty: prev.qty + Number(it.qty), name: prev.name || it.name || '' });
      }
      const itemSnaps = [];
      for (const [pid, meta] of qtyByPid.entries()) {
        const pRef = doc(db, 'products', pid);
        const pSnap = await tx.get(pRef);
        if (pSnap.exists()) itemSnaps.push({ ref: pRef, snap: pSnap, qty: meta.qty, name: meta.name });
      }

      const revRef = doc(collection(db, 'sales'));
      // 全單沖銷：stockDeltas 必須與原單完全一致（規則比對），含已刪除商品之鍵
      const legacy = !Object.hasOwn(origDoc, 'stockDeltas');
      if (legacy && (!qtyByPid.size || qtyByPid.size !== origDoc.items.length || qtyByPid.size > 30 ||
          origDoc.items.some(it => !Number.isSafeInteger(it.qty) || it.qty > 200))) {
        throw new Error('舊單品項或數量不符合沖銷條件，請人工核對庫存');
      }
      const stockDeltas = legacy
        ? Object.fromEntries([...qtyByPid].map(([id, entry]) => [id, entry.qty]))
        : origDoc.stockDeltas;
      if (!stockDeltas || Object.keys(stockDeltas).length !== qtyByPid.size ||
          [...qtyByPid].some(([id, entry]) => stockDeltas[id] !== entry.qty)) {
        throw new Error('原單庫存異動與明細不符，請人工核對');
      }
      const absTotal = Math.abs(Number(origDoc.total || 0));
      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      tx.update(origRef, { refundedTotal: absTotal, isFullyVoided: true, returnedQty: stockDeltas, lastVoidId: revRef.id });
      for (const entry of itemSnaps) {
        const pd = entry.snap.data();
        const beforeStock = Number(pd.stock || 0);
        const afterStock = beforeStock + entry.qty;
        tx.update(entry.ref, {
          stock: afterStock, updatedAt: serverTimestamp(), updatedBy: currentUser.uid, lastSaleId: revRef.id
        });
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId: entry.ref.id,
          productName: entry.name || pd.name,
          type: '銷售退回',
          beforeStock,
          delta: entry.qty,
          afterStock,
          reason: `沖銷原單 ${noLabel}：${reason || '退貨沖銷'}`,
          refNo: seqInfo.receiptNo,
          saleId: revRef.id,
          operatorName,
          terminalId: activeTerminalCode || origDoc.terminalId || 'ADMIN',
          createdAt: serverTimestamp(),
          createdBy: currentUser.uid
        });
      }

      tx.set(revRef, {
        receiptNo: seqInfo.receiptNo,
        isVoid: true,
        voidOf: saleId,
        voidReason: reason || '退貨沖銷',
        payment: origDoc.payment,
        total: -absTotal,
        profit: -Number(origDoc.profit || 0),
        received: -Math.abs(Number(origDoc.received ?? origDoc.total ?? 0)),
        change: -Math.abs(Number(origDoc.change || 0)),
        terminalId: activeTerminalCode || origDoc.terminalId || 'ADMIN',
        cashierName: operatorName,
        items: origDoc.items,
        ...(legacy ? { productIds: [...qtyByPid.keys()] } : {}),
        stockDeltas,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      return seqInfo.receiptNo;
      });
    }
    showToast('success', `已建立沖銷單 ${res}，已回補仍在商品清單中的庫存`);
  } catch (err) {
    showToast('error', '沖銷失敗：' + (err?.message || err));
  }
}

async function partialReturnSale(saleId, itemIdx, maxQty) {
  if (!currentUser || !getEffectiveAccess().canProcessReturn) return;
  const orig = sales.find(s => s.id === saleId);
  if (!orig || orig.isVoid) return;
  const item = (orig.items || [])[itemIdx];
  if (!item) return;
  const alreadyRet = Number((orig.returnedQty || {})[item.productId] || 0);
  const retLeft = Math.min(Number(maxQty), Number(item.qty || 0) - alreadyRet);
  if (!(retLeft >= 1)) {
    return showToast('error', `「${item.name}」已全數退回，無可退數量（原購 ${item.qty} 件，已退 ${alreadyRet} 件）`);
  }
  const raw = await uiPrompt(`部分退貨「${item.name}」（原購 ${item.qty} 件，已退 ${alreadyRet} 件，最多可退 ${retLeft} 件）\n請輸入退貨數量（1～${retLeft}）：`, '1');
  if (raw === null) return;
  const rQty = Number(raw);
  if (!Number.isInteger(rQty) || rQty < 1 || rQty > retLeft) {
    return showToast('error', `請輸入 1 到 ${retLeft} 之間的整數（此品項最多還可退 ${retLeft} 件）`);
  }
  const now = new Date().toISOString();
  const operatorName = getOperatorName();
  const noLabel = orig.receiptNo || orig.id.slice(0, 8);
  try {
    let resNo = await submitSale('posPartialReturn', {
        saleId,
        itemIdx,
        qty: rQty,
        operatorName,
        terminalId: activeTerminalCode || orig.terminalId || 'ADMIN'
      });
    if (!resNo) {
      resNo = await runTransaction(db, async tx => {
      const origRef = doc(db, 'sales', saleId);
      const origSnap = await tx.get(origRef);
      if (!origSnap.exists()) throw new Error('找不到原始銷售單');
      const origDoc = origSnap.data();
      if (origDoc.isVoid || origDoc.isFullyVoided) throw new Error('此單據已沖銷或退貨完畢');
      const line = origDoc.items?.[itemIdx];
      if (!line || ['productId', 'price', 'cost', 'qty', 'name'].some(k => line[k] !== item[k])) {
        throw new Error('銷售明細已變更，請重新開啟原單');
      }
      if (origDoc.refundedTotal > 0 && !origDoc.returnedQty) {
        throw new Error('舊單缺少已退數量，請先人工核對');
      }
      const returned = Number(origDoc.returnedQty?.[item.productId] ?? 0);
      if (!Number.isSafeInteger(returned) || returned < 0 || returned + rQty > line.qty) {
        throw new Error('可退數量已變更，請重新開啟原單');
      }
      const origTotal = Math.max(0, Number(origDoc.total || 0));
      const prevRefunded = Math.max(0, Number(origDoc.refundedTotal || 0));
      const remaining = Math.max(0, Math.round((origTotal - prevRefunded) * 100) / 100);
      if (origTotal > 0 && remaining <= 0) throw new Error('此單據可退金額已退滿');
      const origSub = Number(origDoc.subtotal ?? origTotal) || 0;
      const ratio = (origSub > 0 && origTotal < origSub) ? (origTotal / origSub) : 1;
      const rawLineAmt = Number(item.price || 0) * rQty;
      const retTotal = origTotal > 0 ? Math.min(remaining, Math.round(rawLineAmt * ratio * 100) / 100) : 0;
      if (origTotal > 0 && retTotal < 0.01) {
        throw new Error('此品項可退金額為 0（免費品或折扣後金額為 0），無法單項退貨；請改用整單沖銷');
      }
      const retProfit = Math.round((retTotal - Number(item.cost || 0) * rQty) * 100) / 100;
      const nextRefunded = Math.round((prevRefunded + retTotal) * 100) / 100;
      const fullyReturned = origDoc.items.every(it =>
        Number(it.productId === item.productId ? returned + rQty : origDoc.returnedQty?.[it.productId] || 0) >= Number(it.qty));
      // Existing client rules cannot represent negative margin or a rounding adjustment.
      if (retProfit < 0 || fullyReturned !== (nextRefunded >= origTotal - 0.005)) {
        throw new Error('此筆退貨涉及成本或尾差，需待雲端退貨服務恢復後辦理');
      }

      const seqInfo = await allocateSeqTx(tx, 'R', now);
      const pRef = doc(db, 'products', item.productId);
      const pSnap = await tx.get(pRef);
      const revRef = doc(collection(db, 'sales'));
      const stockDeltas = { [item.productId]: rQty };
      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      const nextReturnedQty = { ...origDoc.returnedQty, [item.productId]: returned + rQty };
      tx.update(origRef, {
        refundedTotal: nextRefunded,
        ...(fullyReturned ? { isFullyVoided: true } : {}),
        returnedQty: nextReturnedQty,
        lastVoidId: revRef.id
      });
      if (pSnap.exists()) {
        const pd = pSnap.data();
        const beforeStock = Number(pd.stock || 0);
        const afterStock = beforeStock + rQty;
        tx.update(pRef, { stock: afterStock, updatedAt: serverTimestamp(), updatedBy: currentUser.uid, lastSaleId: revRef.id });
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId: pRef.id,
          productName: item.name || pd.name,
          type: '銷售退回',
          beforeStock,
          delta: rQty,
          afterStock,
          reason: `部分退貨（原單 ${noLabel}）`,
          refNo: seqInfo.receiptNo,
          saleId: revRef.id,
          operatorName,
          terminalId: activeTerminalCode || origDoc.terminalId || 'ADMIN',
          createdAt: serverTimestamp(),
          createdBy: currentUser.uid
        });
      }
      tx.set(revRef, {
        receiptNo: seqInfo.receiptNo,
        isVoid: true,
        voidOf: saleId,
        voidReason: `部分退貨：${item.name} × ${rQty}`,
        payment: origDoc.payment,
        total: -Math.abs(retTotal),
        profit: -retProfit,
        received: -Math.abs(retTotal),
        change: 0,
        terminalId: activeTerminalCode || origDoc.terminalId || 'ADMIN',
        cashierName: operatorName,
        items: [{ productId: item.productId, name: item.name, qty: rQty, price: Number(item.price || 0), cost: Number(item.cost || 0), lineIdx: itemIdx }],
        stockDeltas,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      return { receiptNo: seqInfo.receiptNo, restocked: pSnap.exists() };
      });
    }
    const note = resNo.restocked ? `已回補 ${item.name} +${rQty}` : '商品已刪除，僅記錄退貨，未回補庫存';
    showToast('success', `部分退貨完成（單號 ${resNo.receiptNo}），${note}`);
  } catch (err) {
    showToast('error', '部分退貨失敗：' + (err?.message || err));
  }
}

function outstandingCredit(o) {
  if (o.isVoid || o.isFullyVoided || o.payment !== '記帳' || o.creditStatus === 'paid') return 0;
  return Math.max(0, Math.round((Number(o.total) - Number(o.refundedTotal || 0)) * 100) / 100);
}

function remainingUnits(o, item) {
  return Math.max(0, Number(item.qty) - Number(o.returnedQty?.[item.productId] || 0));
}

function renderMonthlyAndARAP() {
  const mEl = $('monthly-date');
  const topEl = $('monthly-top-list');
  const kpiEl = $('monthly-kpi-inline');
  if (mEl && topEl) {
    if (!mEl.value) mEl.value = getTaipeiDateISO().slice(0, 7);
    const ym = mEl.value;
    const mSales = sales.filter(o => o.createdAt && getTaipeiDateISO(o.createdAt).startsWith(ym));
    const rev = mSales.reduce((s, o) => s + Number(o.total || 0), 0);
    const prof = mSales.reduce((s, o) => s + Number(o.profit || 0), 0);
    const cnt = mSales.filter(o => !o.isVoid).length;
    const margin = rev ? Math.round((prof / rev) * 100) : 0;
    if (kpiEl) kpiEl.textContent = `淨營業額 ${fmtMoney(rev)} · 毛利 ${fmtMoney(prof)}（${margin}%）· ${cnt} 筆`;
    const itemMap = new Map();
    mSales.forEach(o => {
      const sign = o.isVoid ? -1 : 1;
      (o.items || []).forEach(it => {
        const key = it.name || it.productId || '未命名';
        const cur = itemMap.get(key) || { name: key, qty: 0, rev: 0 };
        cur.qty += sign * Number(it.qty || 0);
        cur.rev += sign * Number(it.qty || 0) * Number(it.price || 0);
        itemMap.set(key, cur);
      });
    });
    const top = Array.from(itemMap.values()).filter(x => x.qty > 0).sort((a, b) => b.rev - a.rev).slice(0, 10);
    const maxRev = top[0]?.rev || 1;
    topEl.innerHTML = top.length ? top.map((it, idx) => `
      <div>
        <div class="d-flex justify-content-between small mb-1">
          <span class="font-weight-bold">${idx + 1}. ${escHtml(it.name)}</span>
          <span class="tabular-nums text-muted">${it.qty} 件 · <strong class="text-dark">${fmtMoney(it.rev)}</strong></span>
        </div>
        <div class="rank-bar-bg"><div class="rank-bar-fill" style="width:${Math.max(4, Math.round((it.rev / maxRev) * 100))}%;"></div></div>
      </div>`).join('') : '<div class="small text-muted text-center py-2">本月尚無銷售資料</div>';
  }

  const arBody = $('ar-summary-tbody');
  if (arBody) {
    const arMap = new Map();
    sales.filter(o => outstandingCredit(o) > 0).forEach(o => {
      const k = (o.creditCustomer || '未填寫對象').trim();
      const cur = arMap.get(k) || { name: k, count: 0, sum: 0 };
      cur.count += 1;
      cur.sum += outstandingCredit(o);
      arMap.set(k, cur);
    });
    const arRows = Array.from(arMap.values()).sort((a, b) => b.sum - a.sum);
    arBody.innerHTML = arRows.length ? arRows.map(r => `
      <tr><td class="small font-weight-bold">${escHtml(r.name)}</td><td class="text-right tabular-nums small">${r.count}</td><td class="text-right tabular-nums font-weight-bold text-danger">${fmtMoney(r.sum)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="text-center text-muted small py-2">無未收記帳</td></tr>';
  }

  const apBody = $('ap-summary-tbody');
  if (apBody) {
    const apMap = new Map();
    batches.filter(b => b.payStatus !== 'paid').forEach(b => {
      const k = (b.supplier || '未填寫供應商').trim();
      const cur = apMap.get(k) || { name: k, count: 0, sum: 0 };
      cur.count += 1;
      cur.sum += Number(b.qty || 0) * Number(b.cost || 0);
      apMap.set(k, cur);
    });
    const apRows = Array.from(apMap.values()).sort((a, b) => b.sum - a.sum);
    apBody.innerHTML = apRows.length ? apRows.map(r => `
      <tr><td class="small font-weight-bold">${escHtml(r.name)}</td><td class="text-right tabular-nums small">${r.count}</td><td class="text-right tabular-nums font-weight-bold text-warning">${fmtMoney(r.sum)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="text-center text-muted small py-2">無未付貨款</td></tr>';
  }
}

function getDailyCloseStats(dateStr) {
  const target = dateStr || getTaipeiDateISO();
  const daySales = sales.filter(o => o.createdAt && getTaipeiDateISO(o.createdAt) === target);
  const normalCount = daySales.filter(o => !o.isVoid).length;
  const voidCount = daySales.filter(o => o.isVoid).length;
  const netRev = daySales.reduce((s, o) => s + Number(o.total || 0), 0);
  const netProfit = daySales.reduce((s, o) => s + Number(o.profit || 0), 0);
  const voidAmt = daySales.filter(o => o.isVoid).reduce((s, o) => s + Number(o.total || 0), 0);
  const cash = daySales.filter(o => o.payment === '現金').reduce((s, o) => s + Number(o.total || 0), 0);
  const transfer = daySales.filter(o => o.payment === '轉帳').reduce((s, o) => s + Number(o.total || 0), 0);
  const credit = daySales.filter(o => o.payment === '記帳').reduce((s, o) => s + Number(o.total || 0), 0);
  return { target, daySales, normalCount, voidCount, netRev, netProfit, voidAmt, cash, transfer, credit };
}

function renderDailyClose() {
  const dateEl = $('daily-close-date');
  const grid = $('daily-close-grid');
  if (!dateEl || !grid) return;
  if (!dateEl.value) dateEl.value = getTaipeiDateISO();
  const st = getDailyCloseStats(dateEl.value);
  const cells = [
    { label: '當日淨營業額', val: fmtMoney(st.netRev), sub: `成交 ${st.normalCount} 筆`, cls: 'text-dark' },
    { label: '當日現金應收', val: fmtMoney(st.cash), sub: '現金淨額', cls: 'text-primary' },
    { label: '轉帳 / 記帳', val: `${fmtMoney(st.transfer)} / ${fmtMoney(st.credit)}`, sub: '非現金核對', cls: 'text-info' },
    { label: '退貨沖銷', val: fmtMoney(st.voidAmt), sub: `${st.voidCount} 筆沖銷單`, cls: st.voidCount ? 'text-danger' : 'text-muted' }
  ];
  grid.innerHTML = cells.map(c => `
    <div class="col-6 col-lg-3 mb-2 mb-lg-0">
      <div class="bg-white border rounded py-2 px-2 h-100">
        <div class="small text-muted">${c.label}</div>
        <div class="font-weight-bold tabular-nums ${c.cls}" style="font-size:0.95rem;">${c.val}</div>
        <div class="text-muted" style="font-size:0.72rem;">${c.sub}</div>
      </div>
    </div>`).join('');
  const closed = dailyCloses.get(st.target);
  const badge = $('dc-status-badge');
  if (badge) {
    badge.classList.toggle('hidden', !closed);
    if (closed) badge.textContent = `已關帳（差額 ${closed.cashDiff >= 0 ? '+' : ''}${closed.cashDiff}）`;
  }
  if (closed && $('dc-opening') && !$('dc-actual').dataset.touched) {
    $('dc-opening').value = closed.openingCash ?? 0;
    $('dc-actual').value = closed.actualCash ?? '';
  }
  updateDailyCloseDiff();
}

function updateDailyCloseDiff() {
  const dateStr = $('daily-close-date')?.value || getTaipeiDateISO();
  const st = getDailyCloseStats(dateStr);
  const opening = Number($('dc-opening')?.value || 0);
  const rawAct = $('dc-actual')?.value?.trim();
  const diffEl = $('dc-diff');
  if (!diffEl) return;
  if (!rawAct) {
    diffEl.textContent = `應有 NT$ ${(opening + st.cash).toLocaleString('zh-TW')}`;
    diffEl.className = 'font-weight-bold tabular-nums text-muted';
    return;
  }
  const actual = Number(rawAct);
  const diff = actual - (opening + st.cash);
  diffEl.textContent = diff === 0 ? 'NT$ 0（相符）' : `${diff > 0 ? '盤盈 +' : '盤虧 '}${diff.toLocaleString('zh-TW')}`;
  diffEl.className = 'font-weight-bold tabular-nums ' + (diff === 0 ? 'text-success' : diff > 0 ? 'text-primary' : 'text-danger');
}

function renderAdmin() {
  document.querySelectorAll('.admin-tab').forEach(a => a.classList.toggle('active', a.dataset.tab === adminTab));
  ['overview', 'products', 'purchases', 'sales', 'inventory', 'staff'].forEach(t => {
    $('admin-' + t).classList.toggle('hidden', t !== adminTab);
  });

  // Supplier datalist
  const supNames = Array.from(new Set([...suppliers.map(s => s.name), ...products.map(p => p.supplier).filter(Boolean)]));
  $('supplier-datalist').innerHTML = supNames.map(n => `<option value="${escHtml(n)}"></option>`).join('');

  // 1. Overview
  renderDailyClose();
  renderMonthlyAndARAP();
  if (typeof renderTrendChart === 'function') renderTrendChart();
  const totalRev = sales.reduce((s, o) => s + Number(o.total || 0), 0);
  const totalProfit = sales.reduce((s, o) => s + Number(o.profit || 0), 0);
  const invValue = products.reduce((s, p) => s + Math.max(0, Number(p.stock || 0)) * Number(p.cost || 0), 0);
  const lowList = products.filter(p => Number(p.stock || 0) <= Number(p.lowStock ?? 5));
  const marginPct = totalRev ? Math.round((totalProfit / totalRev) * 100) : 0;

  const kpis = [
    { label: '累計營業額', value: fmtMoney(totalRev), sub: `${sales.length} 筆銷售單`, cls: '' },
    { label: '預估毛利', value: fmtMoney(totalProfit), sub: `平均毛利率 ${marginPct}%`, cls: 'text-success' },
    { label: '庫存成本市值', value: fmtMoney(invValue), sub: `共 ${products.length} 項商品`, cls: 'text-primary' },
    { label: '低庫存警戒', value: `${lowList.length} 項`, sub: lowList.length ? '建議儘速進貨補齊' : '庫存水位健康', cls: lowList.length ? 'text-warning' : 'text-success' }
  ];
  $('kpi-grid').innerHTML = kpis.map(k => `
    <div class="col-6 col-lg-3 mb-2">
      <div class="kpi-card">
        <div class="kpi-label">${k.label}</div>
        <div class="kpi-value tabular-nums ${k.cls}">${k.value}</div>
        <div class="kpi-sub">${k.sub}</div>
      </div>
    </div>`).join('');

  // Per-terminal stats
  const termStats = {};
  terminals.forEach(t => { termStats[t.code] = { code: t.code, name: t.name, count: 0, rev: 0, profit: 0 }; });
  sales.forEach(s => {
    const c = s.terminalId || 'POS-1';
    if (!termStats[c]) termStats[c] = { code: c, name: c, count: 0, rev: 0, profit: 0 };
    termStats[c].count += 1;
    termStats[c].rev += Number(s.total || 0);
    termStats[c].profit += Number(s.profit || 0);
  });
  const statRows = Object.values(termStats).sort((a, b) => b.rev - a.rev);
  $('overview-terminals-tbody').innerHTML = statRows.length ? statRows.map(r => `
    <tr>
      <td><span class="badge badge-dark">${escHtml(r.code)}</span></td>
      <td>${escHtml(r.name)}</td>
      <td class="text-right tabular-nums">${r.count}</td>
      <td class="text-right font-weight-bold tabular-nums">${fmtMoney(r.rev)}</td>
      <td class="text-right text-success tabular-nums">${fmtMoney(r.profit)}</td>
      <td class="text-right tabular-nums">${totalRev ? Math.round((r.rev / totalRev) * 100) : 0}%</td>
    </tr>`).join('') : `<tr><td colspan="6" class="text-center text-muted py-3">尚無資料</td></tr>`;

  $('overview-lowstock-tbody').innerHTML = lowList.length ? lowList.map(p => `
    <tr>
      <td class="font-weight-bold">${escHtml(p.name)}</td>
      <td class="text-right tabular-nums ${p.stock <= 0 ? 'stock-negative' : 'stock-low'}">${escHtml(p.stock)}</td>
      <td class="text-right tabular-nums text-muted">${p.lowStock ?? 5}</td>
    </tr>`).join('') : `<tr><td colspan="3" class="text-center text-success py-3">目前所有商品庫存充足</td></tr>`;

  // 2. Products
  const q = $('cms-search').value.trim().toLowerCase();
  const cat = $('cms-cat-filter').value;
  const qf = window._cmsQuickFilter || 'all';
  const plist = products.filter(p => {
    if (cat && p.category !== cat) return false;
    if (qf === 'no-barcode' && p.barcode && !/^CY-/i.test(p.barcode) && !/^AI-/i.test(p.barcode)) return false;
    if (qf === 'low-stock' && !(Number(p.stock || 0) <= Number(p.lowStock ?? 5))) return false;
    if (qf === 'zero-stock' && !(Number(p.stock || 0) <= 0)) return false;
    if (!q) return true;
    return (p.name || '').toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q) || (p.supplier || '').toLowerCase().includes(q);
  });
  const adminAcc = getEffectiveAccess();
  const isAdminUser = adminAcc.isAdmin;
  if ($('cms-batch-del-btn')) $('cms-batch-del-btn').classList.toggle('hidden', !isAdminUser);
  const shownList = plist.slice(0, cmsPageSize);
  // 清除已不存在於目前商品庫的勾選 ID
  for (const sid of Array.from(selectedProductIds)) {
    if (!productById.has(sid)) selectedProductIds.delete(sid);
  }
  const updateCmsBatchBar = () => {
    const bar = $('cms-batch-bar');
    if (!bar) return;
    if (selectedProductIds.size === 0) {
      bar.classList.add('hidden');
    } else {
      bar.classList.remove('hidden');
      if ($('cms-sel-count')) $('cms-sel-count').textContent = String(selectedProductIds.size);
    }
    const selAllFilteredBtn = $('cms-select-all-filtered-btn');
    if (selAllFilteredBtn) {
      const allFilteredSelected = plist.length > 0 && plist.every(p => selectedProductIds.has(p.id));
      if (selectedProductIds.size > 0 && plist.length > shownList.length && !allFilteredSelected) {
        selAllFilteredBtn.textContent = `（點此一鍵全選全部 ${plist.length} 項）`;
        selAllFilteredBtn.classList.remove('hidden');
        selAllFilteredBtn.onclick = () => {
          plist.forEach(p => selectedProductIds.add(p.id));
          $('cms-tbody')?.querySelectorAll('.cms-row-chk').forEach(chk => { chk.checked = true; });
          updateCmsBatchBar();
        };
      } else {
        selAllFilteredBtn.classList.add('hidden');
      }
    }
    const checkAll = $('cms-check-all');
    if (checkAll && shownList.length) {
      checkAll.checked = shownList.every(p => selectedProductIds.has(p.id));
    } else if (checkAll) {
      checkAll.checked = false;
    }
  };
  $('cms-tbody').innerHTML = shownList.length ? shownList.map(p => {
    const m = Number(p.price) > 0 ? Math.round(((Number(p.price) - Number(p.cost)) / Number(p.price)) * 100) : 0;
    const low = Number(p.lowStock ?? 5);
    const needBc = !p.barcode || /^CY-/i.test(p.barcode) || /^AI-/i.test(p.barcode);
    const chkCell = `<td><input type="checkbox" class="cms-row-chk" data-chk-prod="${p.id}" ${selectedProductIds.has(p.id) ? 'checked' : ''} /></td>`;
    return `
      <tr>
        ${chkCell}
        <td class="small tabular-nums ${needBc ? 'text-warning' : 'text-muted'}">${escHtml(p.barcode || '未綁定')}</td>
        <td class="font-weight-bold">${escHtml(p.name)}</td>
        <td class="small">${escHtml(p.category)}</td>
        <td class="small text-muted">${escHtml(p.supplier || '—')}</td>
        <td class="text-right tabular-nums">NT${escHtml(p.cost)}</td>
        <td class="text-right tabular-nums font-weight-bold">NT${escHtml(p.price)}</td>
        <td class="text-right tabular-nums text-muted">${m}%</td>
        <td class="text-right tabular-nums ${p.stock <= 0 ? 'stock-negative' : p.stock <= low ? 'stock-low' : 'stock-ok'}">${escHtml(p.stock)}</td>
        <td class="text-right text-nowrap">
          ${(adminAcc.canManageStock && needBc) ? `<button data-bindbc="${p.id}" type="button" class="btn btn-outline-primary btn-sm py-0 px-2 mr-1">掃碼</button>` : ''}
          <button type="button" data-printlabel="${escHtml(p.id)}" class="cms-label-choice mr-1" aria-label="${escHtml(p.name)} 印標籤" aria-expanded="false" aria-haspopup="menu">印標籤</button>
          ${adminAcc.canManageStock ? `<button data-edit="${p.id}" type="button" class="btn btn-outline-secondary btn-sm py-0 px-2 mr-1">編輯</button>` : ''}
          ${adminAcc.isAdmin ? `<button data-del="${p.id}" type="button" class="btn btn-outline-danger btn-sm py-0 px-2">刪除</button>` : ''}
        </td>
      </tr>`;
  }).join('') : `<tr><td colspan="10" class="text-center text-muted py-4">沒有符合條件的商品。</td></tr>`;
  $('cms-tbody').onchange = e => {
    const chk = e.target.closest?.('.cms-row-chk');
    if (!chk) return;
    const id = chk.dataset.chkProd;
    if (chk.checked) selectedProductIds.add(id);
    else selectedProductIds.delete(id);
    updateCmsBatchBar();
  };
  const checkAllEl = $('cms-check-all');
  if (checkAllEl) {
    checkAllEl.onchange = () => {
      shownList.forEach(p => {
        if (checkAllEl.checked) selectedProductIds.add(p.id);
        else selectedProductIds.delete(p.id);
      });
      $('cms-tbody').querySelectorAll('.cms-row-chk').forEach(chk => { chk.checked = checkAllEl.checked; });
      updateCmsBatchBar();
    };
  }
  updateCmsBatchBar();
  const pagEl = $('cms-pagination');
  if (pagEl) {
    pagEl.innerHTML = `<span>顯示 ${shownList.length} / ${plist.length} 項商品</span>`
      + (plist.length > shownList.length
        ? `<button id="cms-load-more-btn" type="button" class="btn btn-outline-primary btn-sm py-0 px-3">載入更多 (+50)</button>`
        : '');
    const lm = $('cms-load-more-btn');
    if (lm) lm.onclick = () => { cmsPageSize += 50; renderAdmin(); };
  }
  $('cms-tbody').querySelectorAll('[data-bindbc]').forEach(b => b.onclick = () => {
    bindBarcodeTargetId = b.dataset.bindbc;
    scannerMode = 'bind';
    if ($('scanner-live-cart')) $('scanner-live-cart').classList.add('hidden');
    if ($('scanner-checkout-btn')) $('scanner-checkout-btn').classList.add('hidden');
    $('scanner-last-result').classList.add('hidden');
    $('scanner-modal').classList.remove('hidden');
    startCameraScanner();
  });
  $('cms-tbody').querySelectorAll('[data-printlabel]').forEach(button => {
    button.onclick = () => openChoiceMenu(button, [
      { label: '條碼標籤', value: 'barcode', icon: 'barcode', detail: '商品貼紙' },
      { label: '貨架小卡', value: 'shelf_small', icon: 'small', detail: '130.7 × 27.8 mm' },
      { label: '貨架大卡', value: 'shelf_large', icon: 'large', detail: '130.7 × 40.75 mm' }
    ], choice => {
      const product = productById.get(button.dataset.printlabel);
      if (product) launchProductsToLabels([product], choice === 'barcode' ? '' : choice);
    });
  });
  $('cms-tbody').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openProductModal(b.dataset.edit));
  $('cms-tbody').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!await uiConfirm('確定刪除此商品嗎？', { danger: true, okText: '刪除' })) return;
    await deleteDoc(doc(db, 'products', b.dataset.del));
  });

  // 3. Purchases & Suppliers
  const bp = $('batch-product');
  const prevBP = bp.value;
  bp.innerHTML = products.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)}（現存 ${escHtml(p.stock)}）</option>`).join('');
  if (prevBP && products.some(p => p.id === prevBP)) bp.value = prevBP;
  const curBP = products.find(p => p.id === bp.value);
  if (curBP && !$('batch-cost').value) $('batch-cost').value = curBP.cost;

  const voidedBatches = new Set(batches.filter(b => b.isVoid && b.voidOf).map(b => b.voidOf));
  $('batches-tbody').innerHTML = batches.length ? batches.map(b => {
    const isVoid = b.isVoid === true;
    const hasVoid = voidedBatches.has(b.id);
    const qtyNum = Number(b.qty || 0);
    const payCell = isVoid
      ? '<span class="badge badge-danger">紅字沖銷</span>'
      : hasVoid
        ? '<span class="badge badge-secondary">已作廢</span>'
        : b.payStatus === 'paid'
          ? '<span class="badge badge-success">已付</span>'
          : (adminAcc.canAuditFinance
            ? `<button type="button" data-paybatch="${b.id}" class="btn btn-outline-warning btn-sm py-0 px-2">未付→標記</button>`
            : '<span class="badge badge-warning">未付</span>');
    const printBtn = (!isVoid && !hasVoid)
      ? ` <button type="button" data-printbatch="${b.id}" class="btn btn-outline-dark btn-sm py-0 px-2" title="將本進貨單商品帶入條碼工作台套印">套印</button>`
      : '';
    const voidBtn = (!isVoid && !hasVoid && adminAcc.isAdmin)
      ? ` <button type="button" data-voidbatch="${b.id}" class="btn btn-outline-danger btn-sm py-0 px-2">作廢</button>`
      : '';
    const printBadge = b.printStatus
      ? `<div class="small text-info font-weight-bold">${escHtml(b.printStatus)}</div>`
      : '';
    return `
    <tr class="${isVoid ? 'table-danger' : hasVoid ? 'text-muted' : ''}">
      <td class="small text-muted tabular-nums">${escHtml(fmtTime(b.createdAt))}</td>
      <td class="font-weight-bold">${escHtml(b.productName)}${b.receiptNo ? `<div class="small text-muted font-weight-normal">${escHtml(b.receiptNo)}</div>` : ''}</td>
      <td>${escHtml(b.supplier)}</td>
      <td class="text-right ${isVoid ? 'text-danger' : 'text-success'} font-weight-bold tabular-nums">${qtyNum > 0 ? '+' : ''}${qtyNum}</td>
      <td class="text-right tabular-nums">NT$${escHtml(b.cost)}</td>
      <td class="text-right font-weight-bold tabular-nums">${fmtMoney(qtyNum * Number(b.cost))}</td>
      <td class="small text-muted">${escHtml(isVoid ? (b.voidReason || '作廢沖銷') : (b.note || '—'))}${printBadge}</td>
      <td class="small text-nowrap">${payCell}${printBtn}${voidBtn}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="8" class="text-center text-muted py-4">尚無進貨紀錄</td></tr>`;
  $('batches-tbody').querySelectorAll('[data-paybatch]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await updateDoc(doc(db, 'batches', btn.dataset.paybatch), {
          payStatus: 'paid', paidAt: serverTimestamp(), paidBy: currentUser.uid
        });
        showToast('success', '已標記廠商貨款為已付款');
      } catch (err) { showToast('error', '更新失敗：' + (err?.message || err)); }
    };
  });
  $('batches-tbody').querySelectorAll('[data-printbatch]').forEach(btn => {
    btn.onclick = () => {
      const target = batches.find(x => x.id === btn.dataset.printbatch);
      if (!target) return;
      const group = target.receiptNo
        ? batches.filter(x => x.receiptNo === target.receiptNo && !x.isVoid && !voidedBatches.has(x.id))
        : [target];
      const items = group.map(x => {
        const prod = productById.get(x.productId);
        const q = Math.max(1, Number(x.qty || 1));
        const baseItem = buildLabelPayloadItemFromProduct(
          prod || { id: x.productId, name: x.productName || '', supplier: x.supplier || '' },
          { isShelfCard: false, defaultCopies: q }
        );
        const batchExp = extractValidDateFromNote(x.note);
        if (batchExp) baseItem.validDate = batchExp;
        return baseItem;
      });
      openLabelStudioWithPayload({
        title: `進貨單套印 ${target.receiptNo || target.productName}`,
        receiptNo: target.receiptNo || '',
        batchIds: group.map(x => x.id),
        items
      });
    };
  });
  $('batches-tbody').querySelectorAll('[data-voidbatch]').forEach(btn => {
    btn.onclick = () => voidBatch(btn.dataset.voidbatch);
  });

  $('suppliers-tbody').innerHTML = suppliers.length ? suppliers.map(s => `
    <tr>
      <td>
        <div class="font-weight-bold small">${escHtml(s.name)}</div>
        <div class="text-muted" style="font-size:0.75rem;">${escHtml([s.contact, s.phone].filter(Boolean).join(' · ') || '—')}</div>
      </td>
      <td class="text-right text-nowrap">
        ${adminAcc.canManageStock ? `<button data-editsup="${s.id}" type="button" class="btn btn-outline-primary btn-sm py-0 px-2 mr-1">編輯</button>` : ''}
        ${adminAcc.isAdmin ? `<button data-delsup="${s.id}" type="button" class="btn btn-outline-danger btn-sm py-0 px-2">刪除</button>` : ''}
        ${(!adminAcc.canManageStock && !adminAcc.isAdmin) ? '<span class="small text-muted">唯讀</span>' : ''}
      </td>
    </tr>`).join('') : `<tr><td colspan="2" class="text-center text-muted py-3 small">尚未建立供應商</td></tr>`;
  $('suppliers-tbody').querySelectorAll('[data-editsup]').forEach(b => b.onclick = () => {
    const s = suppliers.find(x => x.id === b.dataset.editsup);
    if (!s) return;
    $('sup-edit-id').value = s.id;
    $('sup-name').value = s.name || '';
    $('sup-contact').value = s.contact || '';
    $('sup-phone').value = s.phone || '';
    $('sup-submit-btn').textContent = '儲存修改';
    $('sup-cancel-btn').classList.remove('hidden');
    $('sup-name').focus();
  });
  $('suppliers-tbody').querySelectorAll('[data-delsup]').forEach(b => b.onclick = async () => {
    if (!await uiConfirm('確定刪除此供應商？', { danger: true, okText: '刪除' })) return;
    await deleteDoc(doc(db, 'suppliers', b.dataset.delsup));
    showToast('success', '已刪除供應商');
  });

  // 4. Sales
  // Only a full reversal lacks a line index. Partial returns also carry voidOf.
  const voidedSet = new Set(sales.filter(s => s.isVoid && s.voidOf &&
    !s.items?.some(i => Number.isInteger(i.lineIdx))).map(s => s.voidOf));
  const termF = $('sales-terminal-filter').value;
  const payF = $('sales-pay-filter').value;
  const slist = sales.filter(o => {
    if (termF && (o.terminalId || 'POS-1') !== termF) return false;
    if (payF === '記帳-未收') return outstandingCredit(o) > 0;
    return !payF || o.payment === payF;
  });
  $('sales-tbody').innerHTML = slist.length ? slist.map(o => {
    const open = expandedSale === o.id;
    const isVoid = Boolean(o.isVoid);
    const reversed = !isVoid && voidedSet.has(o.id);
    const closed = reversed || Boolean(o.isFullyVoided);
    const partial = !isVoid && !closed && (Number(o.refundedTotal) > 0 || Object.keys(o.returnedQty || {}).length > 0);
    const noLabel = o.receiptNo || o.id.slice(0, 8);
    const status = isVoid ? '沖銷紅字' : reversed ? '已沖銷' : closed ? '已全退' : partial ? '部分退貨' : '';
    const badgeHtml = status ? ` <span class="badge badge-${isVoid ? 'danger' : partial ? 'warning' : 'secondary'} ml-1">${status}</span>` : '';
    const due = closed ? 0 : outstandingCredit(o);
    const canSettleCredit = adminAcc.canAuditFinance && due > 0;
    const canReturnSale = !isVoid && !closed && adminAcc.canProcessReturn;
    return `
      <tr data-sale="${o.id}" style="cursor:pointer;${isVoid ? 'background:#fff1f2;' : ''}">
        <td class="small font-weight-bold tabular-nums">${escHtml(noLabel)}${badgeHtml}</td>
        <td class="small text-muted tabular-nums">${escHtml(fmtTime(o.createdAt))}</td>
        <td><span class="badge badge-info">${escHtml(o.terminalId || 'POS-1')}</span></td>
        <td class="small">${escHtml(o.cashierName || '—')}</td>
        <td class="small">${escHtml(o.payment)}${o.payment === '記帳' && !o.isVoid ? (o.creditCustomer ? `（${escHtml(o.creditCustomer)}）` : '') + (o.creditStatus === 'paid' ? ' <span class="badge badge-success">已收</span>' : due > 0 ? ` <span class="badge badge-warning">未收 ${fmtMoney(due)}</span>` : ' 無餘額') : ''}</td>
        <td class="text-right font-weight-bold tabular-nums ${isVoid ? 'text-danger' : ''}">${fmtMoney(o.total)}</td>
        <td class="text-right tabular-nums ${isVoid ? 'text-danger' : 'text-success'}">${adminAcc.canAuditFinance ? fmtMoney(o.profit) : '—'}</td>
        <td class="text-right small text-primary">${open ? '收合 ▲' : '查看 ▼'}</td>
      </tr>
      ${open ? `<tr class="bg-light"><td colspan="8" class="px-4 py-2 small">
        ${(o.items || []).map((i, idx) => `<div class="d-flex justify-content-between align-items-center py-1" style="gap:8px;">
          <span>${escHtml(i.name)} × ${escHtml(i.qty)}（單價 NT${escHtml(i.price)}）</span>
          <span class="d-flex align-items-center" style="gap:8px;">
            <span class="tabular-nums">NT${Number(i.price) * i.qty}</span>
            ${(canReturnSale && i.productId && remainingUnits(o, i) > 0)
              ? `<button type="button" data-part-ret="${o.id}" data-part-idx="${idx}" data-part-qty="${remainingUnits(o, i)}" class="btn btn-outline-warning btn-sm py-0 px-2" style="font-size:0.72rem;">退此項（可退 ${remainingUnits(o, i)}）</button>` : ''}
          </span>
        </div>`).join('')}
        ${o.voidReason ? `<div class="text-danger mt-1">沖銷原因：${escHtml(o.voidReason)}</div>` : ''}
        <div class="text-right mt-2 pt-2 border-top d-flex flex-wrap justify-content-end" style="gap:8px;">
          <button type="button" data-reprint-sale="${o.id}" class="btn btn-outline-dark btn-sm font-weight-bold">🖨 列印明細（補印）</button>
          ${canSettleCredit ? `<button type="button" data-settle-credit="${o.id}" class="btn btn-success btn-sm">標記已收款 ${fmtMoney(due)}</button>` : ''}
          ${canReturnSale && !partial ? `<button type="button" data-void-sale="${o.id}" class="btn btn-outline-danger btn-sm">作廢／退貨沖銷（回補庫存）</button>` : ''}
        </div>
      </td></tr>` : ''}`;
  }).join('') : `<tr><td colspan="8" class="text-center text-muted py-4">沒有符合條件的銷售紀錄</td></tr>`;
  $('sales-tbody').querySelectorAll('[data-sale]').forEach(tr => tr.onclick = () => {
    expandedSale = expandedSale === tr.dataset.sale ? null : tr.dataset.sale;
    renderAdmin();
  });
  $('sales-tbody').querySelectorAll('[data-reprint-sale]').forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      const target = sales.find(x => x.id === btn.dataset.reprintSale);
      if (!target) return;
      const opts = { isReprint: true, reprintAt: new Date().toISOString() };
      showReceiptModal(target, opts);
      triggerReceiptPrint(target, opts);
    };
  });
  $('sales-tbody').querySelectorAll('[data-settle-credit]').forEach(btn => {
    btn.onclick = async e => {
      e.stopPropagation();
      try {
        const id = btn.dataset.settleCredit;
        const due = outstandingCredit(sales.find(o => o.id === id) || {});
        if (!due || !await uiConfirm(`確認已收取剩餘記帳款 ${fmtMoney(due)}？`)) return;
        await runTransaction(db, async tx => {
          const ref = doc(db, 'sales', id);
          const snap = await tx.get(ref);
          if (!snap.exists() || outstandingCredit(snap.data()) !== due) throw new Error('剩餘款項已變動，請重新核對');
          tx.update(ref, { creditStatus: 'paid', creditPaidAt: serverTimestamp(), creditPaidBy: currentUser.uid });
        });
        showToast('success', '記帳已核銷為已收款');
      } catch (err) { showToast('error', '核銷失敗：' + (err?.message || err)); }
    };
  });
  $('sales-tbody').querySelectorAll('[data-part-ret]').forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      partialReturnSale(btn.dataset.partRet, Number(btn.dataset.partIdx), Number(btn.dataset.partQty));
    };
  });
  $('sales-tbody').querySelectorAll('[data-void-sale]').forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      voidSale(btn.dataset.voidSale);
    };
  });

  // 5. Inventory & Adjustments
  const ap = $('adj-product');
  const prevAP = ap.value;
  ap.innerHTML = products.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)}（系統現存 ${escHtml(p.stock)}）</option>`).join('');
  if (prevAP && products.some(p => p.id === prevAP)) ap.value = prevAP;
  updateAdjPreview();

  const typeCls = {
    '盤點調整': 'badge-warning',
    '報廢耗損': 'badge-danger',
    '內部領用': 'badge-secondary',
    '期初入帳': 'badge-primary',
    '進貨入庫': 'badge-success',
    '銷售扣庫': 'badge-info'
  };
  const lossSum = adjustments.reduce((s, a) => {
    if (!['盤點調整', '報廢耗損', '內部領用'].includes(a.type) || Number(a.delta || 0) >= 0) return s;
    const amt = (typeof a.amount === 'number') ? Math.abs(a.amount) : (Math.abs(Number(a.delta || 0)) * Number(productById.get(a.productId)?.cost || 0));
    return s + amt;
  }, 0);
  if ($('adj-loss-total')) $('adj-loss-total').textContent = fmtMoney(Math.round(lossSum));
  $('adjustments-tbody').innerHTML = adjustments.length ? adjustments.map(a => `
    <tr>
      <td class="small text-muted tabular-nums">${fmtTime(a.createdAt)}</td>
      <td><span class="badge ${typeCls[a.type] || 'badge-secondary'}">${escHtml(a.type)}</span></td>
      <td class="font-weight-bold">${escHtml(a.productName)}</td>
      <td class="text-right tabular-nums text-muted">${escHtml(a.beforeStock)}</td>
      <td class="text-right tabular-nums font-weight-bold ${a.delta >= 0 ? 'text-success' : 'text-danger'}">${a.delta >= 0 ? '+' : ''}${escHtml(a.delta)}</td>
      <td class="text-right tabular-nums font-weight-bold">${escHtml(a.afterStock)}</td>
      <td class="small">${escHtml(a.terminalId || '—')} / ${escHtml(a.operatorName || '—')}</td>
      <td class="small text-muted">${escHtml(a.reason || '—')}</td>
    </tr>`).join('') : `<tr><td colspan="8" class="text-center text-muted py-4">尚無庫存異動紀錄</td></tr>`;

  // 6. Staff / Terminals
  $('terminals-tbody').innerHTML = terminals.length ? terminals.map(t => {
    const r = ROLE_LABEL[t.role] || ROLE_LABEL.staff;
    const isActive = t.active !== false;
    const perms = Object.entries(t.permissions || {}).filter(([, v]) => v).map(([k]) => `<span class="perm-chip">${PERM_LABEL[k] || k}</span>`).join('');
    return `
      <div class="terminal-card ${isActive ? '' : 'is-inactive'}">
        <div class="terminal-card-top">
          <span class="terminal-code-badge">${escHtml(t.code)}</span>
          <span class="badge ${isActive ? 'badge-success' : 'badge-secondary'} badge-pill px-2 py-1">${isActive ? '啟用中' : '已停用'}</span>
        </div>
        <div>
          <div class="terminal-name">${escHtml(t.name)}</div>
          <div class="terminal-meta mt-1">
            <span>指派：<strong>${escHtml(t.operatorName || '未指派')}</strong></span>
            <span class="badge ${r.cls} px-2 py-1">${r.text}</span>
          </div>
        </div>
        <div class="terminal-perms">
          ${perms || '<span class="small text-muted">尚未設定權限項目</span>'}
        </div>
        <div class="terminal-card-actions">
          <button data-editterm="${t.id}" type="button" class="btn btn-outline-secondary btn-sm">編輯</button>
          <button data-delterm="${t.id}" type="button" class="btn btn-outline-danger btn-sm">刪除</button>
        </div>
      </div>`;
  }).join('') : `<div class="staff-empty-state">尚未設定機台與崗位，請點右上方「匯入預設機台」或「+ 新增機台 / 崗位」。</div>`;
  $('terminals-tbody').querySelectorAll('[data-editterm]').forEach(b => b.onclick = () => openTerminalModal(b.dataset.editterm));
  $('terminals-tbody').querySelectorAll('[data-delterm]').forEach(b => b.onclick = async () => {
    if (!await uiConfirm('確定刪除此機台 / 人員設定嗎？', { danger: true, okText: '刪除' })) return;
    await deleteDoc(doc(db, 'terminals', b.dataset.delterm));
  });

  const pendingCount = usersList.filter(u => (u.status || 'pending') === 'pending').length;
  if ($('pending-count-badge')) {
    $('pending-count-badge').textContent = `${pendingCount} 待審核`;
    $('pending-count-badge').classList.toggle('hidden', pendingCount === 0);
  }
  if ($('preassign-count-badge')) {
    $('preassign-count-badge').textContent = `${preassignedList.length} 預先指派`;
    $('preassign-count-badge').classList.toggle('hidden', preassignedList.length === 0);
  }

  const amAdmin = adminAcc.isAdmin;
  const sortedUsers = [...usersList].sort((a, b) => {
    const score = u => (u.status === 'pending' || !u.status) ? 0 : u.status === 'approved' ? 1 : 2;
    return score(a) - score(b);
  });
  const termChoices = Array.from(new Set(['POS-1', 'POS-2', 'WH-1', 'FIN-1', 'ADMIN', ...terminals.map(t => t.code)]));

  if ($('preassign-form')) $('preassign-form').classList.toggle('hidden', !amAdmin);
  if ($('pre-terminal')) {
    const prevPT = $('pre-terminal').value || 'POS-1';
    $('pre-terminal').innerHTML = termChoices.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
    if (termChoices.includes(prevPT)) $('pre-terminal').value = prevPT;
  }

  const UI_ROLE_PICK_ORDER = ['pos', 'warehouse', 'accountant', 'staff', 'admin'];
  const renderRoleBadges = profile => getProfileRoles(profile).map(r => {
    const meta = ROLE_LABEL[r] || ROLE_LABEL.staff;
    return `<span class="badge ${meta.cls} badge-pill px-2 py-1">${meta.text}</span>`;
  }).join('');
  const renderRolePills = (profile, attrName, targetId, disabled = false, lockSelfAdmin = false) => {
    const activeSet = new Set(getProfileRoles(profile));
    return UI_ROLE_PICK_ORDER.map(r => {
      const isAct = activeSet.has(r);
      const isLocked = disabled || (lockSelfAdmin && r === 'admin');
      return `<button type="button" class="role-pill-toggle ${isAct ? 'is-active' : ''} ${isLocked ? 'is-disabled' : ''}" data-role-style="${r}" ${isLocked ? 'disabled' : `data-${attrName}="${targetId}" data-role-val="${r}"`}>${isAct ? '✓ ' : ''}${ROLE_LABEL[r]?.text || r}</button>`;
    }).join('');
  };
  const renderExtraPermPills = (profile, attrName, targetId, disabled = false) => {
    const perms = profile?.permissions || {};
    return Object.entries(USER_EXTRA_PERM_LABEL).map(([k, label]) => {
      const isAct = perms[k] === true;
      return `<button type="button" class="extra-perm-pill ${isAct ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}" ${disabled ? 'disabled' : `data-${attrName}="${targetId}" data-perm-key="${k}"`}>${isAct ? '✓ ' : '+'}${label}</button>`;
    }).join('');
  };

  const preBox = $('preassigned-tbody');
  if (preBox) {
    preBox.classList.toggle('hidden', !amAdmin || preassignedList.length === 0);
    preBox.innerHTML = preassignedList.map(p => {
      const disp = (p.displayName || p.email?.split('@')[0] || '?').trim();
      const init = disp ? disp.slice(0, 1) : '✉';
      return `
        <div class="user-card is-preassigned">
          <div class="user-identity">
            <div class="user-avatar">${escHtml(init)}</div>
            <div>
              <div class="user-name-row">
                <span class="user-display-name">${escHtml(p.displayName || `${p.email?.split('@')[0]}（預先指派）`)}</span>
                <span class="badge badge-info badge-pill px-2 py-1">預先指派 · 待首次登入</span>
                ${renderRoleBadges(p)}
              </div>
              <div class="user-email">${escHtml(p.email)}</div>
            </div>
          </div>
          <div class="user-controls" style="flex: 1 1 420px; justify-content: flex-end;">
            <div class="user-field" style="flex: 1 1 280px;">
              <label>指派角色（點擊可複選，一人多角）</label>
              <div class="role-pill-group">${renderRolePills(p, 'prerole-toggle', p.id)}</div>
              <div class="role-pill-group mt-1">${renderExtraPermPills(p, 'preperm-toggle', p.id)}</div>
            </div>
            <div class="user-field">
              <label>預設機台</label>
              <select data-preterm="${p.id}" class="form-control form-control-sm">
                ${termChoices.map(c => `<option value="${c}" ${p.terminalId === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
            <div class="user-action-wrap">
              <button data-predel="${p.id}" type="button" class="btn btn-outline-danger btn-sm user-action-btn">取消指派</button>
            </div>
          </div>
        </div>`;
    }).join('');

    preBox.querySelectorAll('[data-prerole-toggle]').forEach(btn => {
      btn.onclick = async () => {
        const id = btn.dataset.preroleToggle;
        const r = btn.dataset.roleVal;
        const item = preassignedList.find(x => x.id === id);
        if (!item) return;
        const cur = new Set(getProfileRoles(item));
        if (cur.has(r)) {
          if (cur.size <= 1) return showToast('warning', '請至少保留一個系統角色');
          cur.delete(r);
        } else {
          cur.add(r);
        }
        const { role, roles } = normalizeRoles([...cur]);
        try {
          await updateDoc(doc(db, 'preassigned_users', id), {
            role,
            roles,
            updatedAt: serverTimestamp()
          });
          showToast('success', '已更新預先指派角色');
        } catch (err) { showToast('error', '更新失敗：' + (err?.message || err)); renderAdmin(); }
      };
    });
    preBox.querySelectorAll('[data-preperm-toggle]').forEach(btn => {
      btn.onclick = async () => {
        const id = btn.dataset.prepermToggle;
        const k = btn.dataset.permKey;
        const item = preassignedList.find(x => x.id === id);
        if (!item) return;
        const nextPerms = sanitizeUserPermissions({ ...(item.permissions || {}), [k]: !(item.permissions?.[k] === true) });
        try {
          await updateDoc(doc(db, 'preassigned_users', id), {
            permissions: nextPerms,
            updatedAt: serverTimestamp()
          });
          showToast('success', '已更新預先指派細項權限');
        } catch (err) { showToast('error', '更新失敗：' + (err?.message || err)); renderAdmin(); }
      };
    });
    preBox.querySelectorAll('[data-preterm]').forEach(sel => {
      sel.onchange = async () => {
        try {
          await updateDoc(doc(db, 'preassigned_users', sel.dataset.preterm), {
            terminalId: sel.value,
            updatedAt: serverTimestamp()
          });
          showToast('success', '已更新預先指派機台');
        } catch (err) { showToast('error', '更新失敗：' + (err?.message || err)); renderAdmin(); }
      };
    });
    preBox.querySelectorAll('[data-predel]').forEach(btn => {
      btn.onclick = async () => {
        if (!await uiConfirm(`確定要取消「${btn.dataset.predel}」的預先指派嗎？`, { danger: true })) return;
        try {
          await deleteDoc(doc(db, 'preassigned_users', btn.dataset.predel));
          showToast('info', '已取消預先指派');
        } catch (err) { showToast('error', '取消失敗：' + (err?.message || err)); }
      };
    });
  }

  $('users-tbody').innerHTML = sortedUsers.length ? sortedUsers.map(u => {
    const st = u.status || 'pending';
    const isPending = st !== 'approved' && st !== 'rejected';
    const isDisabled = st === 'rejected' || (st === 'approved' && u.active === false);
    const stBadge = st === 'approved' && u.active !== false
      ? '<span class="badge badge-success badge-pill px-2 py-1">已核准</span>'
      : st === 'rejected'
        ? '<span class="badge badge-danger badge-pill px-2 py-1">已拒絕</span>'
        : st === 'approved' && u.active === false
          ? '<span class="badge badge-secondary badge-pill px-2 py-1">已停用</span>'
          : '<span class="badge badge-warning badge-pill px-2 py-1">待審核</span>';
    const isSelf = Boolean(currentUser && u.id === currentUser.uid);
    const label = (u.displayName || u.email || '?').trim();
    const initial = label ? label.slice(0, 1) : '?';
    return `
      <div class="user-card ${isPending ? 'is-pending' : ''} ${isDisabled ? 'is-disabled' : ''}">
        <div class="user-identity">
          <div class="user-avatar">${escHtml(initial)}</div>
          <div>
            <div class="user-name-row">
              <span class="user-display-name">${escHtml(u.displayName || '—')}</span>
              ${stBadge}
              ${renderRoleBadges(u)}
              ${isSelf ? '<span class="badge badge-info badge-pill px-2 py-1">您</span>' : ''}
            </div>
            <div class="user-email">${escHtml(u.email || '—')}</div>
          </div>
        </div>
        <div class="user-controls" style="flex: 1 1 420px; justify-content: flex-end;">
          <div class="user-field" style="flex: 1 1 280px;">
            <label>系統角色（點擊可複選，一人多角）</label>
            <div class="role-pill-group">${renderRolePills(u, 'urole-toggle', u.id, !amAdmin, isSelf)}</div>
            <div class="role-pill-group mt-1">${renderExtraPermPills(u, 'uperm-toggle', u.id, !amAdmin)}</div>
          </div>
          <div class="user-field">
            <label>預設機台</label>
            <select data-uterm="${u.id}" class="form-control form-control-sm" ${!amAdmin ? 'disabled' : ''}>
              ${termChoices.map(c => `<option value="${c}" ${u.terminalId === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="user-action-wrap">
            ${amAdmin ? `
              ${(st !== 'approved' || u.active === false)
                ? `<button data-uapprove="${u.id}" type="button" class="btn btn-success btn-sm user-action-btn">核准啟用</button>`
                : (!isSelf ? `<button data-ureject="${u.id}" type="button" class="btn btn-outline-danger btn-sm user-action-btn">停用帳號</button>` : '<span class="small text-muted d-inline-flex align-items-center" style="height:36px;padding:0 8px;">目前登入</span>')
              }
            ` : '<span class="small text-muted d-inline-flex align-items-center" style="height:36px;">僅管理員可操作</span>'}
          </div>
        </div>
      </div>`;
  }).join('') : `<div class="staff-empty-state">尚無帳號資料</div>`;

  $('users-tbody').querySelectorAll('[data-urole-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const uid = btn.dataset.uroleToggle;
      const r = btn.dataset.roleVal;
      const target = usersList.find(x => x.id === uid);
      if (!target) return;
      const isSelf = Boolean(currentUser && uid === currentUser.uid);
      const cur = new Set(getProfileRoles(target));
      if (cur.has(r)) {
        if (isSelf && r === 'admin') return showToast('warning', '無法移除自己目前的管理者權限');
        if (cur.size <= 1) return showToast('warning', '請至少保留一個系統角色');
        cur.delete(r);
      } else {
        cur.add(r);
      }
      const { role, roles } = normalizeRoles([...cur]);
      try {
        await updateDoc(doc(db, 'users', uid), {
          role,
          roles,
          updatedAt: serverTimestamp()
        });
        showToast('success', `已更新角色：${roles.map(x => ROLE_LABEL[x]?.text || x).join(' + ')}`);
      } catch (err) { showToast('error', '更新角色失敗：' + (err.message || err)); renderAdmin(); }
    };
  });
  $('users-tbody').querySelectorAll('[data-uperm-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const uid = btn.dataset.upermToggle;
      const k = btn.dataset.permKey;
      const target = usersList.find(x => x.id === uid);
      if (!target) return;
      const nextPerms = sanitizeUserPermissions({ ...(target.permissions || {}), [k]: !(target.permissions?.[k] === true) });
      try {
        await updateDoc(doc(db, 'users', uid), {
          permissions: nextPerms,
          updatedAt: serverTimestamp()
        });
        showToast('success', '已更新個人細項權限');
      } catch (err) { showToast('error', '更新權限失敗：' + (err.message || err)); renderAdmin(); }
    };
  });
  $('users-tbody').querySelectorAll('[data-uterm]').forEach(sel => {
    sel.onchange = async () => {
      try {
        await updateDoc(doc(db, 'users', sel.dataset.uterm), {
          terminalId: sel.value,
          updatedAt: serverTimestamp()
        });
      } catch (err) { showToast('error', '更新機台失敗：' + (err.message || err)); renderAdmin(); }
    };
  });
  $('users-tbody').querySelectorAll('[data-uapprove]').forEach(btn => {
    btn.onclick = async () => {
      const uid = btn.dataset.uapprove;
      const target = usersList.find(x => x.id === uid);
      const termEl = $('users-tbody').querySelector(`[data-uterm="${uid}"]`);
      const { role, roles } = normalizeRoles(getProfileRoles(target), target?.role || 'staff');
      try {
        await updateDoc(doc(db, 'users', uid), {
          status: 'approved',
          active: true,
          role,
          roles,
          terminalId: termEl ? termEl.value : (target?.terminalId || 'POS-1'),
          updatedAt: serverTimestamp()
        });
        showToast('success', '已核准啟用帳號');
      } catch (err) { showToast('error', '核准失敗：' + (err.message || err)); }
    };
  });
  $('users-tbody').querySelectorAll('[data-ureject]').forEach(btn => {
    btn.onclick = async () => {
      if (!await uiConfirm('確定要停用／拒絕此帳號嗎？', { danger: true })) return;
      try {
        await updateDoc(doc(db, 'users', btn.dataset.ureject), {
          status: 'rejected',
          active: false,
          updatedAt: serverTimestamp()
        });
      } catch (err) { showToast('error', '停用失敗：' + (err.message || err)); }
    };
  });
}

function updateAdjPreview() {
  const p = productById.get($('adj-product').value);
  const type = $('adj-type').value;
  const qtyVal = $('adj-qty').value;
  $('adj-qty-label').textContent = (type === '盤點調整' || type === '期初入帳') ? '實盤數量' : '扣除數量';
  if (!p || qtyVal === '') { $('adj-preview').textContent = ''; return; }
  const n = Number(qtyVal);
  const before = Number(p.stock || 0);
  const after = (type === '盤點調整' || type === '期初入帳') ? n : before - Math.abs(n);
  const delta = after - before;
  $('adj-preview').textContent = `試算預覽：${before} → ${after}（差異 ${delta >= 0 ? '+' : ''}${delta}）`;
}

const PRODUCT_LABEL_EXT_KEY = 'fycd_product_label_meta_v1';
const PRODUCTS_SYNC_CHANNEL = 'fycd_products_sync_v1';

function loadErpProductLabelMetaMap() {
  try {
    const raw = localStorage.getItem(PRODUCT_LABEL_EXT_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch {
    return {};
  }
}

function getErpProductExtMeta(p, mapOpt) {
  if (!p) return {};
  const map = mapOpt || loadErpProductLabelMetaMap();
  return (p.id && map[`id:${p.id}`])
    || (p.barcode && map[`bc:${String(p.barcode).trim()}`])
    || (p.name && map[`nm:${String(p.name).trim()}`])
    || {};
}

function saveErpProductExtMeta(docId, barcode, name, extObj) {
  try {
    const map = loadErpProductLabelMetaMap();
    const clean = {
      weight: String(extObj.weight || '').trim(),
      unit: String(extObj.unit || '').trim(),
      veget: String(extObj.veget || '全素').trim() || '全素',
      validDate: String(extObj.validDate || '').trim(),
      note: String(extObj.note || '').trim(),
      company: String(extObj.company || '').trim(),
      print: Math.max(1, Number(extObj.print) || 1),
      updatedAt: new Date().toISOString()
    };
    if (docId) map[`id:${docId}`] = clean;
    if (barcode) map[`bc:${String(barcode).trim()}`] = clean;
    if (name) map[`nm:${String(name).trim()}`] = clean;
    localStorage.setItem(PRODUCT_LABEL_EXT_KEY, JSON.stringify(map));
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
      bc.postMessage({ source: 'erp', ts: Date.now() });
      bc.close();
    }
  } catch {}
}

let productModalFromPurchase = false;
function openProductModal(id = null, opts = null) {
  productModalFromPurchase = Boolean(!id && opts?.fromPurchase);
  if (id) {
    const p = productById.get(id);
    if (!p) return;
    const ext = getErpProductExtMeta(p);
    let fallbackWeight = ext.weight || '';
    if (!fallbackWeight && p.name) {
      const m = String(p.name).match(/[（(]\s*(\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cc|公克|公斤|毫升|台斤|兩|入|粒|包|盒|罐|瓶)[^）)]*)\s*[）)]\s*$/i);
      if (m) fallbackWeight = m[1].trim();
    }
    $('modal-title').textContent = '編輯商品';
    $('edit-id').value = p.id;
    $('edit-barcode').value = p.barcode;
    $('edit-name').value = p.name;
    $('edit-category').value = p.category;
    $('edit-supplier').value = p.supplier || '';
    $('edit-cost').value = p.cost;
    $('edit-price').value = p.price;
    $('edit-stock').value = p.stock;
    $('edit-lowstock').value = p.lowStock ?? 5;
    if ($('edit-weight')) $('edit-weight').value = fallbackWeight;
    if ($('edit-unit')) $('edit-unit').value = ext.unit || '';
    if ($('edit-veget')) $('edit-veget').value = ext.veget || '全素';
    if ($('edit-validdate')) $('edit-validdate').value = ext.validDate || '';
    if ($('edit-labelnote')) $('edit-labelnote').value = ext.note || '';
  } else {
    $('modal-title').textContent = productModalFromPurchase ? '新增商品並帶入進貨' : '新增商品';
    $('product-form').reset();
    $('edit-id').value = '';
    $('edit-barcode').value = opts?.barcode || ('471' + String(Math.floor(1000000000 + Math.random() * 8999999999)));
    if (opts?.name) $('edit-name').value = opts.name;
    if (opts?.supplier) $('edit-supplier').value = opts.supplier;
    $('edit-stock').value = productModalFromPurchase ? 0 : ($('edit-stock').value || 0);
    $('edit-lowstock').value = 5;
    if ($('edit-weight')) $('edit-weight').value = '';
    if ($('edit-unit')) $('edit-unit').value = '包';
    if ($('edit-veget')) $('edit-veget').value = '全素';
    if ($('edit-validdate')) $('edit-validdate').value = '';
    if ($('edit-labelnote')) $('edit-labelnote').value = '';
  }
  $('product-modal').classList.remove('hidden');
}

function openTerminalModal(id = null) {
  if (id) {
    const t = terminals.find(x => x.id === id);
    if (!t) return;
    $('term-modal-title').textContent = `編輯：${t.code}`;
    $('term-edit-id').value = t.id;
    $('term-code').value = t.code;
    $('term-name').value = t.name;
    $('term-operator').value = t.operatorName || '';
    $('term-role').value = t.role || 'pos';
    $('term-active').value = String(t.active !== false);
    $('term-note').value = t.note || '';
    Object.keys(PERM_LABEL).forEach(k => { $('perm-' + k).checked = Boolean(t.permissions?.[k]); });
  } else {
    $('term-modal-title').textContent = '新增人員 / 機台';
    $('terminal-form').reset();
    $('term-edit-id').value = '';
    $('term-code').value = `POS-${terminals.filter(t => (t.code || '').startsWith('POS-')).length + 1}`;
    $('term-role').value = 'pos';
    $('term-active').value = 'true';
    Object.keys(PERM_LABEL).forEach(k => { $('perm-' + k).checked = (k === 'checkout'); });
  }
  $('terminal-modal').classList.remove('hidden');
}

// 相機掃條碼 (html5-qrcode)
let html5QrCode = null;
let cameraRunning = false;
let currentFacingMode = 'environment';
let lastScannedCode = '';
let lastScannedAt = 0;
let lastScannedSeenAt = 0;
let lastScannedLuma = null;
let lastAcceptedAnyAt = 0;
const recentScanMap = new Map(); // code -> { acceptedAt, lastSeenAt, luma }
let pendingScanCode = '';
let pendingScanCount = 0;
let pendingScanAt = 0;
const SAME_BARCODE_RELEASE_MS = 3500; // 同條碼須移開掃描框滿 3.5 秒才自動解鎖
const SAME_BARCODE_MIN_INTERVAL_MS = 3000; // 同條碼最短冷卻間隔（防條碼總表微微手震就解鎖）
const GLOBAL_SCAN_COOLDOWN_MS = 650; // 任意兩筆成功掃描間的最小冷卻間隔（防 A↔B 瞬間來回跳）
const FRAME_EUCLIDEAN_THRESHOLD = 0.38; // 去均值正規化歐式距離門檻（提高以抗條碼總表微幅位移）
const SCAN_CONFIRM_FRAMES = 2; // 連續 2 幀讀到同一條碼才正式採信（排除掠過邊緣的偏移誤掃）
const SCAN_CONFIRM_WINDOW_MS = 900; // 穩定確認時間窗
const RECENT_SCAN_TTL_MS = 10000; // 多碼冷卻表清理門檻
let scanSampleCanvas = null;

function sampleScannerLuma() {
  const video = document.querySelector('#camera-reader video');
  if (!video || !video.videoWidth || !video.videoHeight) return null;
  try {
    if (!scanSampleCanvas) {
      scanSampleCanvas = document.createElement('canvas');
      scanSampleCanvas.width = 16;
      scanSampleCanvas.height = 16;
    }
    const ctx = scanSampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // 僅取樣中央掃描框對應區域，避免框外鄰近條碼移動影響鎖定判斷
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const sx = Math.round(vw * 0.13);
    const sy = Math.round(vh * 0.30);
    const sw = Math.max(16, Math.round(vw * 0.74));
    const sh = Math.max(16, Math.round(vh * 0.40));
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    const out = new Float32Array(256);
    let mean = 0;
    for (let i = 0; i < 256; i++) {
      const p = i * 4;
      const g = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) / 255;
      out[i] = g;
      mean += g;
    }
    mean /= 256;
    // 去均值處理：降低手機自動曝光與燈光閃爍造成的距離誤判
    for (let i = 0; i < 256; i++) out[i] -= mean;
    return out;
  } catch {
    return null;
  }
}

function calcFrameEuclideanDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let sumSq = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / a.length);
}

function resetScannerLock() {
  lastScannedCode = '';
  lastScannedAt = 0;
  lastScannedSeenAt = 0;
  lastScannedLuma = null;
  lastAcceptedAnyAt = 0;
  recentScanMap.clear();
  pendingScanCode = '';
  pendingScanCount = 0;
  pendingScanAt = 0;
}

function showScanPopup(ok, title, sub) {
  const wrap = $('scan-popup');
  const card = $('scan-popup-card');
  const icon = $('scan-popup-icon');
  icon.textContent = ok ? '✓' : '!';
  icon.style.color = ok ? '#72efdd' : '#fbbf24';
  card.style.borderColor = ok ? '#72efdd' : '#fbbf24';
  $('scan-popup-title').textContent = title;
  $('scan-popup-sub').textContent = sub || '';
  wrap.classList.remove('hidden');
  clearTimeout(showScanPopup._t);
  showScanPopup._t = setTimeout(() => wrap.classList.add('hidden'), 500);
}

let scannerMode = 'pos'; // 'pos' | 'purchase'

async function handleDecodedBarcode(decodedText) {
  const code = String(decodedText || '').trim();
  if (!code) return;
  const now = Date.now();
  const curLuma = sampleScannerLuma();

  // 定期清理已逾期的多碼冷卻紀錄
  for (const [k, v] of recentScanMap) {
    if (now - v.lastSeenAt > RECENT_SCAN_TTL_MS) recentScanMap.delete(k);
  }

  // 1) 多碼記憶鎖：就算中間掃到別張條碼（A → B → A），仍記得近期掃過的 A，防止在條碼總表上來回 ping-pong 重複加入
  const prev = recentScanMap.get(code);
  if (prev) {
    const absentMs = now - prev.lastSeenAt;
    const elapsedMs = now - prev.acceptedAt;
    const dist = (prev.luma && curLuma) ? calcFrameEuclideanDistance(prev.luma, curLuma) : 0;
    prev.lastSeenAt = now;
    const unlockedByAbsence = absentMs >= SAME_BARCODE_RELEASE_MS;
    const unlockedBySceneChange = elapsedMs >= SAME_BARCODE_MIN_INTERVAL_MS && dist >= FRAME_EUCLIDEAN_THRESHOLD;
    if (!unlockedByAbsence && !unlockedBySceneChange) {
      pendingScanCode = '';
      pendingScanCount = 0;
      return;
    }
  }

  // 2) 全域防抖間隔：避免手在密集條碼總表上晃動時瞬間連跳兩筆
  if (now - lastAcceptedAnyAt < GLOBAL_SCAN_COOLDOWN_MS) {
    return;
  }

  // 3) 連續 2 幀一致性確認：排除移動過程中掠過掃描框邊緣的單幀偏移誤掃
  if (pendingScanCode === code && (now - pendingScanAt) <= SCAN_CONFIRM_WINDOW_MS) {
    pendingScanCount += 1;
  } else {
    pendingScanCode = code;
    pendingScanCount = 1;
  }
  pendingScanAt = now;
  if (pendingScanCount < SCAN_CONFIRM_FRAMES) {
    return;
  }

  pendingScanCode = '';
  pendingScanCount = 0;
  recentScanMap.set(code, { acceptedAt: now, lastSeenAt: now, luma: curLuma });
  lastAcceptedAnyAt = now;
  lastScannedCode = code;
  lastScannedAt = now;
  lastScannedSeenAt = now;
  lastScannedLuma = curLuma;

  playScanBeep();
  if (navigator.vibrate) navigator.vibrate(60);

  const p = products.find(x => (scannerMode !== 'pos' || x.active !== false) && String(x.barcode || '').trim() === code);

  // 庫存頁「掃碼補綁」模式：將真實條碼寫入目標商品
  if (scannerMode === 'bind' && bindBarcodeTargetId) {
    const targetId = bindBarcodeTargetId;
    bindBarcodeTargetId = null;
    await closeCameraScanner();
    const dup = products.find(x => x.id !== targetId && String(x.barcode || '').trim() === code);
    if (dup && !await uiConfirm(`條碼「${code}」已綁定於「${dup.name}」，確定仍要重複綁定嗎？`)) return;
    try {
      await updateDoc(doc(db, 'products', targetId), {
        barcode: code, updatedAt: serverTimestamp(), updatedBy: currentUser.uid
      });
      showToast('success', `已成功補綁條碼：${code}`);
    } catch (err) {
      showToast('error', '補綁條碼失敗：' + (err?.message || err));
    }
    return;
  }

  // 新增／編輯商品視窗掃條碼模式：填入 #edit-barcode，不關閉商品視窗
  if (scannerMode === 'product-edit') {
    await closeCameraScanner();
    $('edit-barcode').value = code;
    const editingId = $('edit-id')?.value || '';
    const dup = products.find(x => x.barcode === code && x.id !== editingId);
    if (dup) {
      showToast('warning', `注意：此條碼目前已綁定「${dup.name}」`);
    } else {
      showScanPopup(true, `已帶入條碼：${code}`, '請確認品名與售價後儲存');
    }
    scannerMode = 'pos';
    setTimeout(() => $('edit-name')?.focus(), 80);
    return;
  }

  // 進貨頁掃條碼模式：關閉相機 → 舊條碼直接帶入進貨；新條碼直接開啟「新增商品並帶入進貨」
  if (scannerMode === 'purchase') {
    await closeCameraScanner();
    scannerMode = 'pos';
    if (p) {
      $('batch-product').value = p.id;
      if ($('batch-product-search')) $('batch-product-search').value = p.name;
      $('batch-cost').value = p.cost ?? 0;
      if (p.supplier) $('batch-supplier').value = p.supplier;
      showScanPopup(true, `已帶入進貨：${p.name}`, `現存 ${p.stock} · 成本 NT$${p.cost}`);
      setTimeout(() => $('batch-qty')?.focus(), 80);
    } else {
      showToast('info', `新條碼 ${code} → 已開啟「新增商品並帶入進貨」`);
      openProductModal(null, {
        fromPurchase: true,
        barcode: code,
        supplier: ($('batch-supplier')?.value || '').trim()
      });
      setTimeout(() => $('edit-name')?.focus(), 80);
    }
    return;
  }

  // 填入條碼欄位
  $('barcode-input').value = code;

  const isContinuous = $('continuous-scan-toggle').checked;

  if (!isContinuous) {
    // 立刻關閉相機，再顯示 0.5 秒彈跳視窗
    await closeCameraScanner();
    if (p) {
      addToCart(p.id, 1);
      showScanPopup(true, `已加入：${p.name}`, `條碼：${code}`);
    } else {
      showMsg('error', `查無條碼：${code}`);
      showScanPopup(false, '查無此商品', `條碼 ${code} 已填入欄位`);
    }
    return;
  }

  const resultEl = $('scanner-last-result');
  if (p) {
    addToCart(p.id, 1);
    resultEl.className = 'alert alert-success py-1 px-2 small d-flex align-items-center justify-content-between mt-2 mb-0';
    resultEl.innerHTML = `<span class="text-truncate">✓ 已加入：<strong>${p.name}</strong></span><button type="button" id="scanner-add-one-btn" class="btn btn-success btn-sm py-0 px-2 ml-2 flex-shrink-0 font-weight-bold">再 +1 件</button>`;
    const plusBtn = $('scanner-add-one-btn');
    if (plusBtn) {
      plusBtn.onclick = () => {
        const ts = Date.now();
        addToCart(p.id, 1);
        lastScannedAt = ts;
        lastScannedSeenAt = ts;
        lastAcceptedAnyAt = ts;
        const entry = recentScanMap.get(code);
        if (entry) {
          entry.acceptedAt = ts;
          entry.lastSeenAt = ts;
        }
        showScanPopup(true, `再加 1 件：${p.name}`, `條碼：${code}`);
      };
    }
    resultEl.classList.remove('hidden');
    showScanPopup(true, `已加入：${p.name}`, `條碼：${code}`);
  } else {
    resultEl.className = 'alert alert-warning py-2 px-3 small text-center mt-2 mb-0';
    resultEl.textContent = `查無此條碼：${code}（已填入輸入框）`;
    resultEl.classList.remove('hidden');
    showMsg('error', `查無條碼：${code}`);
    showScanPopup(false, '查無此商品', `條碼 ${code} 已填入欄位`);
  }
}

async function startCameraScanner() {
  if (!window.Html5Qrcode) {
    $('scanner-status').textContent = '條碼掃描元件載入失敗，請重新整理網頁。';
    return;
  }
  resetScannerLock();
  if (!html5QrCode) html5QrCode = new Html5Qrcode('camera-reader');
  if (cameraRunning) {
    try { await html5QrCode.stop(); } catch {}
    cameraRunning = false;
  }
  $('scanner-status').textContent = '正在啟動相機…（請允許瀏覽器使用鏡頭）';
  try {
    await html5QrCode.start(
      { facingMode: currentFacingMode },
      {
        fps: 8,
        // 真正限制僅解碼中央掃描框內的條碼，避免 A4 條碼總表上的鄰近條碼被同時掃入
        qrbox: (viewfinderWidth, viewfinderHeight) => {
          const width = Math.max(160, Math.min(280, Math.round(viewfinderWidth * 0.74)));
          const height = Math.max(60, Math.min(92, Math.round(viewfinderHeight * 0.36)));
          return { width, height };
        }
      },
      handleDecodedBarcode,
      () => {}
    );
    cameraRunning = true;
    $('scanner-status').textContent = '請將單一條碼對準框內（僅掃描框內・連 2 幀確認防誤掃）';
  } catch (err) {
    cameraRunning = false;
    $('scanner-status').textContent = '無法開啟相機：' + (err?.message || err);
  }
}

async function closeCameraScanner() {
  $('scanner-modal').classList.add('hidden');
  resetScannerLock();
  if (html5QrCode && cameraRunning) {
    try { await html5QrCode.stop(); } catch {}
    cameraRunning = false;
  }
}

// Event bindings + 即時快速選單 (支援手機輸入法 Enter / 送出)
function findMatchingProducts(rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const exact = [];
  const partial = [];
  for (const p of products) {
    if (p.active === false) continue;
    const bc = String(p.barcode || '').toLowerCase();
    const nm = String(p.name || '').toLowerCase();
    if (bc === q) exact.push(p);
    else if (bc.includes(q) || nm.includes(q)) partial.push(p);
  }
  return [...exact, ...partial];
}

function bindQuickSuggest(inputEl, listEl, onPick, afterInput, onNotFound) {
  let activeIdx = -1;
  let currentMatches = [];
  const wrapEl = inputEl.closest('.quick-suggest-wrap');
  const cardEl = inputEl.closest('.light-card');

  function setOpenState(open) {
    if (wrapEl) wrapEl.classList.toggle('is-open', open);
    if (cardEl) cardEl.classList.toggle('has-open-suggest', open);
    const anyOpen = Boolean(document.querySelector('.quick-suggest-list:not(.hidden)'));
    document.body.classList.toggle('has-suggest-open', anyOpen);
  }

  function hide() {
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    activeIdx = -1;
    currentMatches = [];
    setOpenState(false);
  }

  function render() {
    const q = inputEl.value.trim();
    if (!q) { hide(); return; }
    currentMatches = findMatchingProducts(q).slice(0, 8);
    if (!currentMatches.length) {
      const hint = onNotFound ? '（按 Enter 直接新增為新進貨商品）' : '';
      listEl.innerHTML = `<li class="quick-suggest-item text-muted" style="cursor:${onNotFound ? 'pointer' : 'default'};" ${onNotFound ? 'data-notfound-create="1"' : ''}>找不到符合「${escHtml(q)}」的商品${hint}</li>`;
      listEl.classList.remove('hidden');
      setOpenState(true);
      activeIdx = -1;
      if (onNotFound) {
        const nf = listEl.querySelector('[data-notfound-create]');
        if (nf) nf.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); hide(); onNotFound(q); });
      }
      return;
    }
    if (activeIdx >= currentMatches.length) activeIdx = 0;
    listEl.innerHTML = currentMatches.map((p, idx) => {
      const stkCls = Number(p.stock) <= 0 ? 'text-danger' : Number(p.stock) <= Number(p.lowStock ?? 5) ? 'text-warning' : 'text-success';
      return `
        <li class="quick-suggest-item ${idx === activeIdx ? 'active' : ''}" data-sidx="${idx}">
          <div style="min-width:0;flex:1;">
            <div class="font-weight-bold text-truncate">${escHtml(p.name)}</div>
            <div class="quick-suggest-meta tabular-nums">${escHtml(p.barcode || '無條碼')} · <span class="${stkCls}">庫存 ${escHtml(p.stock)}</span></div>
          </div>
          <div class="font-weight-bold text-primary tabular-nums flex-shrink-0">NT$${p.price}</div>
        </li>`;
    }).join('');
    listEl.classList.remove('hidden');
    setOpenState(true);
    listEl.querySelectorAll('[data-sidx]').forEach(li => {
      let startX = 0, startY = 0, moved = false;
      li.addEventListener('touchstart', ev => {
        const t = ev.touches?.[0];
        if (!t) return;
        startX = t.clientX;
        startY = t.clientY;
        moved = false;
      }, { passive: true });
      li.addEventListener('touchmove', ev => {
        const t = ev.touches?.[0];
        if (!t) return;
        if (Math.abs(t.clientX - startX) > 8 || Math.abs(t.clientY - startY) > 8) {
          moved = true;
        }
      }, { passive: true });
      li.addEventListener('click', ev => {
        if (moved) { moved = false; return; }
        ev.preventDefault();
        ev.stopPropagation();
        const chosen = currentMatches[Number(li.dataset.sidx)];
        if (chosen) { onPick(chosen); hide(); }
      });
    });
  }

  function submitQuery() {
    const q = inputEl.value.trim();
    if (!q) return false;
    const matches = findMatchingProducts(q);
    const target = (activeIdx >= 0 && currentMatches[activeIdx]) ? currentMatches[activeIdx] : matches[0];
    if (target) {
      onPick(target);
      hide();
      return true;
    }
    if (onNotFound) {
      hide();
      onNotFound(q);
      return true;
    }
    showMsg('error', `查無商品或條碼：${q}`);
    hide();
    return false;
  }

  inputEl.addEventListener('input', () => {
    activeIdx = -1;
    if (afterInput) afterInput();
    render();
  });

  inputEl.addEventListener('focus', () => {
    if (inputEl.value.trim()) render();
  });

  inputEl.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' && currentMatches.length) {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % currentMatches.length;
      render();
    } else if (e.key === 'ArrowUp' && currentMatches.length) {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitQuery();
    } else if (e.key === 'Escape') {
      hide();
    }
  });

  document.addEventListener('click', e => {
    if (!inputEl.contains(e.target) && !listEl.contains(e.target)) hide();
  });

  return { submitQuery, hide };
}

const barcodeSuggest = bindQuickSuggest(
  $('barcode-input'),
  $('barcode-suggest'),
  p => {
    addToCart(p.id, 1);
    showScanPopup(true, `已加入：${p.name}`, `條碼：${p.barcode || '—'}`);
    $('barcode-input').value = '';
    $('barcode-input').blur();
  }
);

$('barcode-form').addEventListener('submit', e => {
  e.preventDefault();
  barcodeSuggest.submitQuery();
});

$('open-camera-btn').onclick = () => {
  scannerMode = 'pos';
  if ($('scanner-live-cart')) $('scanner-live-cart').classList.remove('hidden');
  if ($('scanner-checkout-btn')) $('scanner-checkout-btn').classList.remove('hidden');
  $('scanner-last-result').classList.add('hidden');
  $('scanner-modal').classList.remove('hidden');
  renderPOS();
  startCameraScanner();
};
if ($('scanner-checkout-btn')) {
  $('scanner-checkout-btn').onclick = async () => {
    await closeCameraScanner();
    if (!cart.length) return;
    const card = $('cart-card');
    if (card) {
      card.classList.add('expanded');
      if ($('cart-toggle-label')) $('cart-toggle-label').textContent = '收合 ▲';
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    showToast('info', '請確認付款方式後按「結帳 (F4)」');
  };
}
$('close-scanner-btn').onclick = closeCameraScanner;
$('done-scanner-btn').onclick = closeCameraScanner;
$('switch-camera-btn').onclick = () => {
  currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
  startCameraScanner();
};

bindQuickSuggest(
  $('product-filter'),
  $('filter-suggest'),
  p => {
    const qty = Math.max(1, Number($('quantity-input').value || 1));
    $('product-filter').value = '';
    renderPOS();
    $('product-select').value = p.id;
    updateStockBadge();
    addToCart(p.id, qty);
    $('quantity-input').value = 1;
    $('product-filter').blur();
  },
  renderPOS
);
$('product-select').addEventListener('change', updateStockBadge);
$('add-to-cart-btn').onclick = () => {
  const pid = $('product-select').value;
  if (!pid) return;
  addToCart(pid, Math.max(1, Number($('quantity-input').value || 1)));
  $('quantity-input').value = 1;
};
$('clear-cart-btn').onclick = e => { e.stopPropagation(); cart = []; renderPOS(); };
if ($('cart-header-toggle')) {
  $('cart-header-toggle').addEventListener('click', e => {
    if (window.innerWidth >= 768) return;
    if (e.target.closest('#clear-cart-btn, #hold-order-btn, #open-held-btn')) return;
    const card = $('cart-card');
    const expanded = card.classList.toggle('expanded');
    if ($('cart-toggle-label')) $('cart-toggle-label').textContent = expanded ? '收合 ▲' : '展開 ▼';
  });
}
document.querySelectorAll('.pay-opt').forEach(b => b.onclick = () => { payment = b.dataset.pay; renderPOS(); });
if ($('cash-received')) $('cash-received').addEventListener('input', updateCashCalc);
document.querySelectorAll('.quick-cash-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!$('cash-received')) return;
    const v = btn.dataset.cash;
    $('cash-received').value = v === 'exact' ? String(Number(window._currentCartTotal || 0)) : v;
    updateCashCalc();
  });
});
document.querySelectorAll('#cms-quick-filters .cms-filter-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('#cms-quick-filters .cms-filter-pill').forEach(x => x.classList.remove('active'));
    pill.classList.add('active');
    window._cmsQuickFilter = pill.dataset.qfilter || 'all';
    renderAdmin();
  });
});
function renderHeldOrders() {
  const badge = $('held-count-badge');
  const openBtn = $('open-held-btn');
  if (badge) badge.textContent = String(heldOrders.length);
  if (openBtn) {
    openBtn.classList.toggle('btn-warning', heldOrders.length > 0);
    openBtn.classList.toggle('btn-outline-warning', heldOrders.length === 0);
  }
  const listEl = $('held-orders-list');
  if (!listEl) return;
  if (!heldOrders.length) {
    listEl.innerHTML = '<div class="text-center text-muted py-4 small">目前沒有保留中的訂單</div>';
    return;
  }
  const canCreditHeld = getEffectiveAccess().canDiscountOrCredit;
  listEl.innerHTML = heldOrders.map(h => {
    const canActOnHeld = canCreditHeld || h.payment !== '記帳';
    const preview = (h.items || []).slice(0, 3).map(i => `${escHtml(i.name)}×${escHtml(i.qty)}`).join('、') + ((h.items || []).length > 3 ? '…' : '');
    return `
      <div class="border rounded p-3 bg-white">
        <div class="d-flex justify-content-between align-items-start mb-1" style="gap:8px;">
          <div style="min-width:0;">
            <strong class="text-dark">${escHtml(h.note || '未命名保留單')}</strong>
            <div class="small text-muted tabular-nums">${escHtml(fmtTime(h.createdAt))} · ${escHtml(h.operatorName || '—')}</div>
          </div>
          <span class="badge badge-info flex-shrink-0">${escHtml(h.terminalId || 'POS-1')}</span>
        </div>
        <div class="small text-muted mb-2">${preview}</div>
        <div class="d-flex justify-content-between align-items-center pt-2 border-top">
          <div class="small tabular-nums"><strong>${h.itemCount || 0}</strong> 項 · <strong class="text-primary">NT$ ${Number(h.total || 0).toLocaleString('zh-TW')}</strong></div>
          <div class="d-flex" style="gap:6px;">
            ${canActOnHeld
              ? `<button type="button" data-del-held="${h.id}" class="btn btn-outline-danger btn-sm py-1 px-2">刪除</button>
                 <button type="button" data-recall-held="${h.id}" class="btn btn-success btn-sm py-1 px-3 font-weight-bold">叫回結帳</button>`
              : `<span class="small text-muted">記帳掛單（需收銀員權限）</span>`}
          </div>
        </div>
      </div>`;
  }).join('');
  listEl.querySelectorAll('[data-recall-held]').forEach(btn => {
    btn.onclick = () => recallHeldOrder(btn.dataset.recallHeld);
  });
  listEl.querySelectorAll('[data-del-held]').forEach(btn => {
    btn.onclick = () => deleteHeldOrder(btn.dataset.delHeld);
  });
}

async function holdCurrentOrder() {
  if (!cart.length || !currentUser) return;
  const note = await uiPrompt('請輸入保留單備註（例如顧客姓名、桌號，可留空）：', '');
  if (note === null) return;
  const items = cart.map(ci => {
    const p = productById.get(ci.id);
    return {
      productId: ci.id,
      name: p?.name || '未知商品',
      qty: Number(ci.qty || 1),
      price: Number(p?.price || 0)
    };
  });
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const itemCount = items.reduce((s, i) => s + i.qty, 0);
  try {
    await addDoc(collection(db, 'held_orders'), {
      items,
      note: note.trim().slice(0, 200),
      payment,
      total,
      itemCount,
      terminalId: activeTerminalCode || 'POS-1',
      operatorName: getOperatorName(),
      createdAt: serverTimestamp(),
      createdBy: currentUser.uid
    });
    cart = [];
    if ($('cash-received')) $('cash-received').value = '';
    renderPOS();
    showToast('success', `已保留訂單${note.trim() ? '：' + note.trim() : ''}（不扣庫存）`);
  } catch (err) {
    showToast('error', '保留訂單失敗：' + (err?.message || err));
  }
}

async function recallHeldOrder(holdId) {
  if (!currentUser) return;
  if (cart.length && !await uiConfirm('目前購物車內已有商品，叫回保留單會「取代」目前購物車，確定嗎？')) return;
  try {
    const data = await runTransaction(db, async tx => {
      const ref = doc(db, 'held_orders', holdId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('此保留單已被其他機台叫回或刪除');
      const d = snap.data();
      tx.delete(ref);
      return d;
    });
    cart = (data.items || []).filter(i => i.productId).map(i => ({ id: i.productId, qty: Number(i.qty || 1) }));
    if (data.payment && ['現金', '轉帳', '記帳'].includes(data.payment)) payment = data.payment;
    $('held-orders-modal')?.classList.add('hidden');
    const card = $('cart-card');
    if (card) {
      card.classList.add('expanded');
      if ($('cart-toggle-label')) $('cart-toggle-label').textContent = '收合 ▲';
    }
    renderPOS();
    showToast('success', `已叫回保留單${data.note ? '：' + data.note : ''}`);
  } catch (err) {
    showToast('error', err?.message || '叫回失敗');
  }
}

async function deleteHeldOrder(holdId) {
  if (!await uiConfirm('確定要刪除此保留訂單嗎？', { danger: true, okText: '刪除' })) return;
  try {
    await deleteDoc(doc(db, 'held_orders', holdId));
    showToast('info', '已刪除保留訂單');
  } catch (err) {
    showToast('error', '刪除失敗：' + (err?.message || err));
  }
}

if ($('hold-order-btn')) $('hold-order-btn').onclick = holdCurrentOrder;
if ($('open-held-btn')) $('open-held-btn').onclick = () => {
  renderHeldOrders();
  $('held-orders-modal')?.classList.remove('hidden');
};
if ($('close-held-btn')) $('close-held-btn').onclick = () => $('held-orders-modal')?.classList.add('hidden');
if ($('done-held-btn')) $('done-held-btn').onclick = () => $('held-orders-modal')?.classList.add('hidden');

$('checkout-btn').onclick = checkout;

document.addEventListener('keydown', e => {
  if (e.key === 'F4' && !$('page-pos').classList.contains('hidden')) {
    e.preventDefault(); checkout();
  }
  if (e.key === 'Escape') {
    const np = $('numpad-overlay');
    if (np && !np.classList.contains('hidden')) return;
    $('product-modal').classList.add('hidden');
    $('terminal-modal').classList.add('hidden');
    if ($('ai-purchase-modal')) $('ai-purchase-modal').classList.add('hidden');
    if ($('receipt-modal')) $('receipt-modal').classList.add('hidden');
    if ($('held-orders-modal')) $('held-orders-modal').classList.add('hidden');
    if ($('discount-modal')) $('discount-modal').classList.add('hidden');
    if ($('restock-modal')) $('restock-modal').classList.add('hidden');
    closeCameraScanner();
  }
});

document.querySelectorAll('.admin-tab').forEach(a => a.onclick = e => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (!getRoleAccess().tabs.includes(a.dataset.tab)) return;
  const prev = adminTab;
  adminTab = a.dataset.tab;
  syncRouteUrl('admin', adminTab);
  renderAdmin();
  if (prev !== adminTab) triggerViewEnter($('admin-' + adminTab));
});
$('cms-search').addEventListener('input', debounce(renderAdmin, 120));
$('cms-cat-filter').addEventListener('change', renderAdmin);
$('sales-terminal-filter').addEventListener('change', renderAdmin);
$('sales-pay-filter').addEventListener('change', renderAdmin);

$('open-add-btn').onclick = () => openProductModal();
function openNewProductFromPurchase() {
  const q = ($('batch-product-search')?.value || '').trim();
  const isBarcode = /^\d{6,}$/.test(q);
  openProductModal(null, {
    fromPurchase: true,
    barcode: isBarcode ? q : '',
    name: isBarcode ? '' : q,
    supplier: ($('batch-supplier')?.value || '').trim()
  });
}
if ($('purchase-new-prod-btn')) $('purchase-new-prod-btn').onclick = openNewProductFromPurchase;
if ($('purchase-new-prod-link')) $('purchase-new-prod-link').onclick = openNewProductFromPurchase;
if ($('edit-barcode-scan-btn')) {
  $('edit-barcode-scan-btn').onclick = () => {
    scannerMode = 'product-edit';
    if ($('scanner-live-cart')) $('scanner-live-cart').classList.add('hidden');
    if ($('scanner-checkout-btn')) $('scanner-checkout-btn').classList.add('hidden');
    $('scanner-last-result')?.classList.add('hidden');
    $('scanner-modal').classList.remove('hidden');
    startCameraScanner();
  };
}
if ($('edit-barcode')) {
  $('edit-barcode').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = e.target.value.trim();
      const editingId = $('edit-id')?.value || '';
      const dup = code ? products.find(x => x.barcode === code && x.id !== editingId) : null;
      if (dup) showToast('warning', `注意：此條碼目前已綁定「${dup.name}」`);
      $('edit-name')?.focus();
    }
  });
}
$('close-modal-btn').onclick = () => $('product-modal').classList.add('hidden');
$('cancel-modal-btn').onclick = () => $('product-modal').classList.add('hidden');

$('open-terminal-btn').onclick = () => openTerminalModal();
$('close-term-modal-btn').onclick = () => $('terminal-modal').classList.add('hidden');
$('cancel-term-modal-btn').onclick = () => $('terminal-modal').classList.add('hidden');

// ---------------- 自由批次匯入（CSV / Excel / JSON 備份檔） ----------------
const IMPORT_FIELD_ALIASES = {
  barcode: ['條碼', 'barcode', 'code', 'ean', '商品條碼', '國際條碼'],
  name: ['商品名稱', '品名', '名稱', 'name', 'product_name', 'porduct_name', '產品名稱'],
  category: ['分類', '類別', 'category', 'cat'],
  supplier: ['預設供應商', '供應商', '廠商', 'supplier', 'vendor'],
  cost: ['成本', '進貨成本', '單價成本', 'cost'],
  price: ['售價', '價格', '單價', 'price'],
  stock: ['目前庫存', '庫存', '現存', '數量', 'stock', 'qty'],
  lowStock: ['安全庫存', '最低庫存', 'lowstock', 'low_stock', 'min_stock']
};

function normalizeImportKey(rawObj, field) {
  const aliases = IMPORT_FIELD_ALIASES[field] || [];
  for (const [k, v] of Object.entries(rawObj || {})) {
    const clean = String(k || '').replace(/^\uFEFF/, '').trim().toLowerCase();
    if (aliases.includes(clean)) return v;
  }
  return '';
}

function cleanImportNumber(v, fallback = 0) {
  if (v === '' || v === null || v === undefined) return fallback;
  const n = Number(String(v).replace(/[,$\sNTnt]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function cleanImportBarcode(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, '');
  return s;
}

function mapRawRowToProduct(raw) {
  const name = String(normalizeImportKey(raw, 'name') || '').trim();
  const barcode = cleanImportBarcode(normalizeImportKey(raw, 'barcode'));
  if (!name && !barcode) return null;
  return {
    barcode: barcode || ('CY-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 90 + 10)),
    name: name || barcode,
    category: String(normalizeImportKey(raw, 'category') || '未分類').trim() || '未分類',
    supplier: String(normalizeImportKey(raw, 'supplier') || '').trim(),
    cost: Math.max(0, cleanImportNumber(normalizeImportKey(raw, 'cost'), 0)),
    price: Math.max(0, cleanImportNumber(normalizeImportKey(raw, 'price'), 0)),
    stock: Math.round(cleanImportNumber(normalizeImportKey(raw, 'stock'), 0)),
    lowStock: Math.max(0, Math.round(cleanImportNumber(normalizeImportKey(raw, 'lowStock'), 5)))
  };
}

function renderImportPreview() {
  const wrap = $('import-preview-wrap');
  const tbody = $('import-preview-tbody');
  const summary = $('import-summary');
  const btn = $('confirm-import-btn');
  if (!wrap || !tbody || !summary || !btn) return;
  if (!pendingImportRows.length) {
    wrap.classList.add('hidden');
    btn.disabled = true;
    return;
  }
  const dupMode = $('import-dup-mode')?.value || 'upsert';
  let addCount = 0;
  let updCount = 0;
  let skipCount = 0;
  const rowsHtml = [];
  pendingImportRows.forEach((row, idx) => {
    const existing = row.barcode ? productByBarcode.get(row.barcode) : null;
    let action = '新增';
    let badgeCls = 'badge-success';
    if (existing) {
      if (dupMode === 'skip') { action = '略過'; badgeCls = 'badge-secondary'; skipCount++; }
      else { action = '更新'; badgeCls = 'badge-info'; updCount++; }
    } else {
      addCount++;
    }
    if (idx < 30) {
      rowsHtml.push(`
        <tr>
          <td><span class="badge ${badgeCls}">${action}</span></td>
          <td class="tabular-nums">${row.barcode}</td>
          <td class="font-weight-bold">${row.name}</td>
          <td>${row.category}</td>
          <td>${row.supplier || '—'}</td>
          <td class="text-right tabular-nums">${row.cost}</td>
          <td class="text-right tabular-nums">${row.price}</td>
          <td class="text-right tabular-nums">${row.stock}</td>
        </tr>`);
    }
  });
  summary.textContent = `共解析 ${pendingImportRows.length} 筆｜預計 新增 ${addCount} 筆 · 更新 ${updCount} 筆 · 略過 ${skipCount} 筆${pendingImportRows.length > 30 ? '（下方預覽前 30 筆）' : ''}`;
  tbody.innerHTML = rowsHtml.join('');
  wrap.classList.remove('hidden');
  btn.disabled = (addCount + updCount) === 0;
}

function resetImportModal() {
  pendingImportRows = [];
  if ($('import-file-input')) $('import-file-input').value = '';
  if ($('import-preview-wrap')) $('import-preview-wrap').classList.add('hidden');
  if ($('confirm-import-btn')) $('confirm-import-btn').disabled = true;
}

function openImportModal() {
  resetImportModal();
  $('import-data-modal')?.classList.remove('hidden');
}

$('seed-demo-btn').onclick = openImportModal;
if ($('close-import-modal-btn')) $('close-import-modal-btn').onclick = () => $('import-data-modal')?.classList.add('hidden');
if ($('cancel-import-modal-btn')) $('cancel-import-modal-btn').onclick = () => $('import-data-modal')?.classList.add('hidden');
if ($('import-dup-mode')) $('import-dup-mode').onchange = renderImportPreview;

if ($('import-download-sample-btn')) {
  $('import-download-sample-btn').onclick = () => {
    downloadCSV('商品匯入範例.csv', [
      ['條碼', '商品名稱', '分類', '供應商', '成本', '售價', '目前庫存', '安全庫存'],
      ['471000000001', '示範有機燕麥奶 1L', '飲品類', '崇元嚴選', 48, 65, 24, 5],
      ['471000000002', '示範綜合堅果包', '零食類', '自然小舖', 75, 110, 15, 5]
    ]);
  };
}

if ($('import-file-input')) {
  $('import-file-input').onchange = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      let rawList = [];
      if (ext === 'json') {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) rawList = parsed;
        else if (Array.isArray(parsed.products)) rawList = parsed.products;
        else throw new Error('JSON 格式無法辨識（需為陣列或含 products 欄位的備份檔）');
      } else {
        if (!window.XLSX) throw new Error('Excel 解析元件尚未載入完成，請稍候重試或改用 CSV');
        const buf = await file.arrayBuffer();
        const wb = window.XLSX.read(buf, { type: 'array', raw: false });
        const sheetName = wb.SheetNames[0];
        if (!sheetName) throw new Error('檔案中找不到工作表');
        rawList = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
      }
      pendingImportRows = rawList.map(mapRawRowToProduct).filter(Boolean);
      if (!pendingImportRows.length) {
        showToast('warning', '檔案中沒有可匯入的商品列，請確認標題列名稱');
      }
      renderImportPreview();
    } catch (err) {
      pendingImportRows = [];
      renderImportPreview();
      showToast('error', '讀取檔案失敗：' + (err?.message || err));
    }
  };
}

if ($('confirm-import-btn')) {
  $('confirm-import-btn').onclick = async () => {
    if (!currentUser || !pendingImportRows.length || importingCatalog) return;
    const dupMode = $('import-dup-mode')?.value || 'upsert';
    const autoSup = Boolean($('import-auto-suppliers')?.checked);
    importingCatalog = true;
    const btn = $('confirm-import-btn');
    btn.disabled = true;
    btn.textContent = '匯入中…';
    try {
      const now = new Date().toISOString();
      let added = 0;
      let updated = 0;
      const toWrite = [];
      const supNames = new Set();
      for (const row of pendingImportRows) {
        const existing = row.barcode ? productByBarcode.get(row.barcode) : null;
        if (existing) {
          if (dupMode === 'skip') continue;
          toWrite.push({ ref: doc(db, 'products', existing.id), data: { ...row, active: true, updatedAt: serverTimestamp(), updatedBy: currentUser.uid }, merge: true });
          updated++;
        } else {
          toWrite.push({ ref: doc(collection(db, 'products')), data: { ...row, active: true, updatedAt: serverTimestamp(), updatedBy: currentUser.uid }, merge: false });
          added++;
        }
        if (autoSup && row.supplier) supNames.add(row.supplier);
      }

      for (let i = 0; i < toWrite.length; i += 350) {
        const b = writeBatch(db);
        toWrite.slice(i, i + 350).forEach(op => {
          if (op.merge) b.set(op.ref, op.data, { merge: true });
          else b.set(op.ref, op.data);
        });
        await b.commit();
      }

      if (autoSup && supNames.size) {
        const existingSup = new Set(suppliers.map(s => String(s.name || '').trim().toLowerCase()));
        const newSups = Array.from(supNames).filter(n => !existingSup.has(n.toLowerCase()));
        for (let i = 0; i < newSups.length; i += 350) {
          const sb = writeBatch(db);
          newSups.slice(i, i + 350).forEach(name => {
            sb.set(doc(collection(db, 'suppliers')), { name, contact: '', phone: '', note: '批次匯入自動建立', createdAt: serverTimestamp(), createdBy: currentUser.uid });
          });
          await sb.commit();
        }
      }

      $('import-data-modal')?.classList.add('hidden');
      resetImportModal();
      showToast('success', `批次匯入完成：新增 ${added} 筆、更新 ${updated} 筆`);
    } catch (err) {
      showToast('error', '批次匯入失敗：' + (err?.message || err));
    } finally {
      importingCatalog = false;
      btn.textContent = '確認開始匯入';
      btn.disabled = false;
    }
  };
}

if ($('import-builtin-seed-btn')) {
  $('import-builtin-seed-btn').onclick = async () => {
    if (!await uiConfirm('確定要匯入內建原始示範資料庫（389 項商品與 42 家供應商）嗎？')) return;
    await importOriginalCatalog(false);
    $('import-data-modal')?.classList.add('hidden');
  };
}

function buildLabelPayloadItemFromProduct(p, { isShelfCard = false, defaultCopies = 1 } = {}) {
  const ext = getErpProductExtMeta(p);
  const rawName = String(p.name || '').trim();
  let cleanName = rawName;
  let weight = String(ext.weight || p.weight || p.spec || '').trim();
  const m = rawName.match(/[（(]\s*(\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cc|公克|公斤|毫升|台斤|兩|入|粒|包|盒|罐|瓶)[^）)]*)\s*[）)]\s*$/i);
  if (m) {
    if (!weight) weight = m[1].trim();
    cleanName = rawName.slice(0, m.index).trim() || rawName;
  }
  const sup = String(p.supplier || '').trim();
  const company = ext.company
    ? String(ext.company).trim()
    : ((sup && sup !== '福利社' && sup !== '未指定') ? sup : '');
  const copies = Number(ext.print) > 0 && defaultCopies === 1 ? Number(ext.print) : defaultCopies;
  return {
    id: p.id,
    name: isShelfCard ? cleanName : rawName,
    fullName: rawName,
    company,
    supplier: sup,
    barcode: p.barcode || '',
    price: p.price ?? '',
    weight,
    unit: ext.unit || p.unit || '',
    veget: ext.veget || p.veget || '全素',
    validDate: ext.validDate || '',
    note: ext.note || '',
    category: p.category || '',
    qty: copies,
    print: copies
  };
}

function launchSelectedProductsToLabels(presetKey = '') {
  const selected = Array.from(selectedProductIds).map(id => productById.get(id)).filter(Boolean);
  if (!selected.length) return showToast('warning', '請先勾選至少 1 項商品');
  launchProductsToLabels(selected, presetKey);
}

function launchProductsToLabels(selected, presetKey) {
  const isShelfCard = Boolean(presetKey);
  const defaultCopies = isShelfCard ? 1 : 3;
  const labelTitle = presetKey === 'shelf_small'
    ? `貨架小卡套印 (${selected.length} 項)`
    : presetKey === 'shelf_large'
      ? `貨架大卡套印 (${selected.length} 項)`
      : `商品批次套印 (${selected.length} 項)`;
  openLabelStudioWithPayload({
    title: selected.length === 1 ? `單品套印：${selected[0].name}` : labelTitle,
    labelKind: isShelfCard ? 'shelf' : 'barcode',
    presetKey,
    items: selected.map(p => buildLabelPayloadItemFromProduct(p, { isShelfCard, defaultCopies }))
  });
}

if ($('cms-print-shelf-small')) $('cms-print-shelf-small').onclick = () => launchSelectedProductsToLabels('shelf_small');
if ($('cms-print-shelf-large')) $('cms-print-shelf-large').onclick = () => launchSelectedProductsToLabels('shelf_large');
if ($('cms-print-stickers')) $('cms-print-stickers').onclick = () => launchSelectedProductsToLabels('');

// ---------------- 最高權限管理員：產品批次刪除 & 整批清空資料 ----------------
if ($('cms-clear-sel-btn')) {
  $('cms-clear-sel-btn').onclick = () => {
    selectedProductIds.clear();
    document.querySelectorAll('#cms-tbody .cms-row-chk').forEach(chk => { chk.checked = false; });
    if ($('cms-check-all')) $('cms-check-all').checked = false;
    $('cms-batch-bar')?.classList.add('hidden');
  };
}

if ($('cms-batch-del-btn')) {
  $('cms-batch-del-btn').onclick = async () => {
    if (!getEffectiveAccess().isAdmin) return showToast('error', '僅最高權限管理員可批次刪除商品');
    const ids = Array.from(selectedProductIds);
    if (!ids.length) return;
    if (!await uiConfirm(`確定要永久刪除已勾選的 ${ids.length} 項商品嗎？此動作無法復原。`, { danger: true, okText: '永久刪除' })) return;
    const btn = $('cms-batch-del-btn');
    btn.disabled = true;
    try {
      for (let i = 0; i < ids.length; i += 350) {
        const b = writeBatch(db);
        ids.slice(i, i + 350).forEach(id => b.delete(doc(db, 'products', id)));
        await b.commit();
      }
      selectedProductIds.clear();
      showToast('success', `已批次刪除 ${ids.length} 項商品`);
    } catch (err) {
      showToast('error', '批次刪除失敗：' + (err?.message || err));
    } finally {
      btn.disabled = false;
    }
  };
}

async function deleteEntireCollection(colName) {
  const snap = await getDocs(collection(db, colName));
  if (snap.empty) return 0;
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 350) {
    const b = writeBatch(db);
    docs.slice(i, i + 350).forEach(d => b.delete(d.ref));
    await b.commit();
  }
  return docs.length;
}

function syncDangerZeroStockCheckbox() {
  const prodChk = document.querySelector('.dz-chk[value="products"]');
  const zeroChk = $('dz-chk-zero-stock');
  if (!zeroChk) return;
  if (prodChk?.checked) {
    zeroChk.checked = false;
    zeroChk.disabled = true;
  } else {
    zeroChk.disabled = false;
  }
}

function updateDangerConfirmBtn() {
  syncDangerZeroStockCheckbox();
  const okText = ($('danger-confirm-input')?.value || '').trim() === '確認清空';
  const anyChecked = Boolean(document.querySelector('.dz-chk:checked'));
  if ($('execute-danger-wipe-btn')) $('execute-danger-wipe-btn').disabled = !(okText && anyChecked);
}

function askDangerSecondConfirm(names) {
  return new Promise(resolve => {
    const modal = $('danger-confirm2-modal');
    if (!modal) return resolve(false);
    const ul = $('danger-confirm2-list');
    ul.innerHTML = names.map(n => `<li>${String(n).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</li>`).join('');
    const onKey = e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(false);
      }
    };
    const onBackdrop = e => {
      if (e.target === modal) done(false);
    };
    const done = v => {
      modal.classList.add('hidden');
      if ($('danger-confirm2-ok')) $('danger-confirm2-ok').onclick = null;
      if ($('danger-confirm2-cancel')) $('danger-confirm2-cancel').onclick = null;
      if ($('danger-confirm2-close')) $('danger-confirm2-close').onclick = null;
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    if ($('danger-confirm2-ok')) $('danger-confirm2-ok').onclick = () => done(true);
    if ($('danger-confirm2-cancel')) $('danger-confirm2-cancel').onclick = () => done(false);
    if ($('danger-confirm2-close')) $('danger-confirm2-close').onclick = () => done(false);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey, true);
    modal.classList.remove('hidden');
    $('danger-confirm2-cancel')?.focus();
  });
}

function openDangerZone(preset = []) {
  if (!getEffectiveAccess().isAdmin) return showToast('error', '僅最高權限管理員可使用此功能');
  if ($('dz-cnt-products')) $('dz-cnt-products').textContent = String(products.length);
  if ($('dz-cnt-suppliers')) $('dz-cnt-suppliers').textContent = String(suppliers.length);
  if ($('dz-cnt-sales')) $('dz-cnt-sales').textContent = String(sales.length);
  if ($('dz-cnt-batches')) $('dz-cnt-batches').textContent = String(batches.length);
  if ($('dz-cnt-adjustments')) $('dz-cnt-adjustments').textContent = String(adjustments.length);
  if ($('dz-cnt-closes')) $('dz-cnt-closes').textContent = String(dailyCloses.size);
  if ($('dz-cnt-holds')) $('dz-cnt-holds').textContent = String(heldOrders.length);
  document.querySelectorAll('.dz-chk').forEach(chk => { chk.checked = preset.includes(chk.value); });
  if ($('danger-confirm-input')) $('danger-confirm-input').value = '';
  updateDangerConfirmBtn();
  $('danger-zone-modal')?.classList.remove('hidden');
}
if ($('open-danger-zone-btn')) $('open-danger-zone-btn').onclick = () => openDangerZone(['products']);
[
  ['clear-batches-btn', ['batches', 'inventory_adjustments']],
  ['clear-sales-btn', ['sales']]
].forEach(([id, preset]) => { if ($(id)) $(id).onclick = () => openDangerZone(preset); });
if ($('close-danger-modal-btn')) $('close-danger-modal-btn').onclick = () => $('danger-zone-modal')?.classList.add('hidden');
if ($('cancel-danger-modal-btn')) $('cancel-danger-modal-btn').onclick = () => $('danger-zone-modal')?.classList.add('hidden');
if ($('danger-zone-modal')) {
  $('danger-zone-modal').addEventListener('click', e => {
    if (e.target === $('danger-zone-modal')) $('danger-zone-modal').classList.add('hidden');
  });
}
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const m1 = $('danger-zone-modal');
  const m2 = $('danger-confirm2-modal');
  if (m1 && !m1.classList.contains('hidden') && (!m2 || m2.classList.contains('hidden'))) {
    m1.classList.add('hidden');
  }
});
if ($('danger-backup-btn')) $('danger-backup-btn').onclick = () => $('export-backup-btn')?.click();
if ($('danger-confirm-input')) $('danger-confirm-input').addEventListener('input', updateDangerConfirmBtn);
document.querySelectorAll('.dz-chk').forEach(chk => chk.addEventListener('change', updateDangerConfirmBtn));

if ($('execute-danger-wipe-btn')) {
  $('execute-danger-wipe-btn').onclick = async () => {
    if (!getEffectiveAccess().isAdmin) return showToast('error', '僅最高權限管理員可執行清空');
    if (($('danger-confirm-input')?.value || '').trim() !== '確認清空') return;
    const selected = Array.from(document.querySelectorAll('.dz-chk:checked')).map(c => c.value);
    if (!selected.length) return;
    // 第二次確認（高危險操作需二次確認）
    const labelMap = {
      products: '商品主檔',
      suppliers: '供應商',
      sales: '銷售與退貨紀錄',
      batches: '進貨紀錄',
      inventory_adjustments: '盤點調整紀錄',
      daily_closes_and_counters: '日結紀錄與單號計數器',
      held_orders: '保留訂單',
      zero_products_stock: '所有現有商品庫存數量歸零（保留商品主檔）'
    };
    if (!(await askDangerSecondConfirm(selected.map(k => labelMap[k] || k)))) return;
    const btn = $('execute-danger-wipe-btn');
    btn.disabled = true;
    btn.textContent = '清空中…';
    try {
      const targetCols = [];
      for (const k of selected) {
        if (k === 'zero_products_stock') continue;
        if (k === 'daily_closes_and_counters') {
          targetCols.push('daily_closes', 'counters');
        } else {
          targetCols.push(k);
        }
      }
      let totalDeleted = 0;
      for (const col of targetCols) {
        totalDeleted += await deleteEntireCollection(col);
      }

      const clearedProducts = selected.includes('products');
      let zeroedStockCount = 0;
      if (selected.includes('zero_products_stock') && !clearedProducts) {
        const snap = await getDocs(collection(db, 'products'));
        const docs = snap.docs;
        const nowIso = new Date().toISOString();
        for (let i = 0; i < docs.length; i += 350) {
          const b = writeBatch(db);
          docs.slice(i, i + 350).forEach(d => {
            const p = d.data() || {};
            b.set(d.ref, {
              barcode: String(p.barcode || '').slice(0, 100),
              name: String(p.name || '未命名').slice(0, 200),
              category: String(p.category || '未分類').slice(0, 100),
              supplier: String(p.supplier || '').slice(0, 150),
              cost: Math.max(0, Number(p.cost) || 0),
              price: Math.max(0, Number(p.price) || 0),
              stock: 0,
              lowStock: Math.max(0, Number(p.lowStock ?? 5) || 0),
              active: p.active !== false,
              updatedAt: serverTimestamp(),
              updatedBy: currentUser.uid
            });
          });
          await b.commit();
        }
        zeroedStockCount = docs.length;
      }

      selectedProductIds.clear();
      if (clearedProducts) {
        cart = [];
        renderPOS();
        $('cms-batch-bar')?.classList.add('hidden');
        if ($('cms-check-all')) $('cms-check-all').checked = false;
        try {
          localStorage.setItem(PRODUCTS_CACHE_KEY, '[]');
          localStorage.removeItem(PRODUCT_LABEL_EXT_KEY);
          localStorage.removeItem('fycd_sheets_row_pids_v1');
          localStorage.removeItem('fycd_label_handoff_v1');
        } catch {}
        await safeLocalRemove('fycd_univer_workbook_v1');
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
            bc.postMessage({ source: 'erp', ts: Date.now() });
            bc.close();
          }
        } catch {}
      } else if (zeroedStockCount > 0) {
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const bc = new BroadcastChannel(PRODUCTS_SYNC_CHANNEL);
            bc.postMessage({ source: 'erp', ts: Date.now() });
            bc.close();
          }
        } catch {}
      }

      $('danger-zone-modal')?.classList.add('hidden');
      const parts = [];
      if (totalDeleted > 0 || !zeroedStockCount) parts.push(`移除 ${totalDeleted} 筆資料`);
      if (zeroedStockCount > 0) parts.push(`已將 ${zeroedStockCount} 項商品庫存歸零`);
      showToast('success', `已完成清空，${parts.join('，')}`);
    } catch (err) {
      showToast('error', '清空失敗：' + (err?.message || err));
    } finally {
      btn.textContent = '確認執行清空';
      updateDangerConfirmBtn();
    }
  };
}

$('seed-terminals-btn').onclick = async () => {
  if (!currentUser) return;
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  DEMO_TERMINALS.forEach(item => {
    batch.set(doc(db, 'terminals', item.code), { ...item, updatedAt: serverTimestamp(), updatedBy: currentUser.uid });
  });
  await batch.commit();
  showToast('success', '已匯入預設機台：ADMIN / POS-1 / POS-2 / WH-1');
};

$('product-form').onsubmit = async e => {
  e.preventDefault();
  if (!currentUser) return;
  const id = $('edit-id').value;
  const payload = {
    barcode: $('edit-barcode').value.trim(),
    name: $('edit-name').value.trim(),
    category: $('edit-category').value,
    supplier: $('edit-supplier').value.trim(),
    cost: Number($('edit-cost').value || 0),
    price: Number($('edit-price').value || 0),
    stock: Number($('edit-stock').value || 0),
    lowStock: Number($('edit-lowstock').value || 5),
    active: true,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.uid
  };
  const extPayload = {
    weight: $('edit-weight')?.value?.trim() || '',
    unit: $('edit-unit')?.value?.trim() || '',
    veget: $('edit-veget')?.value || '全素',
    validDate: $('edit-validdate')?.value?.trim() || '',
    note: $('edit-labelnote')?.value?.trim() || ''
  };
  try {
    let savedId = id;
    if (id) {
      await updateDoc(doc(db, 'products', id), payload);
    } else {
      const ref = await addDoc(collection(db, 'products'), payload);
      savedId = ref.id;
      if (productModalFromPurchase) {
        productModalFromPurchase = false;
        const bp = $('batch-product');
        if (bp && ![...bp.options].some(o => o.value === ref.id)) {
          const opt = document.createElement('option');
          opt.value = ref.id;
          opt.textContent = `${payload.name}（現存 ${payload.stock}）`;
          bp.appendChild(opt);
        }
        if (bp) bp.value = ref.id;
        if ($('batch-product-search')) $('batch-product-search').value = payload.name;
        if ($('batch-cost')) $('batch-cost').value = payload.cost;
        if (payload.supplier && $('batch-supplier')) $('batch-supplier').value = payload.supplier;
        showToast('success', `已建立新商品「${payload.name}」並自動帶入進貨表單，請填進貨數量後入庫！`);
        setTimeout(() => $('batch-qty')?.focus(), 80);
      }
    }
    saveErpProductExtMeta(savedId, payload.barcode, payload.name, extPayload);
    $('product-modal').classList.add('hidden');
  } catch (err) { showToast('error', '儲存失敗：' + (err.message || err)); }
};

$('terminal-form').onsubmit = async e => {
  e.preventDefault();
  if (!currentUser) return;
  const id = $('term-edit-id').value;
  const code = $('term-code').value.trim().toUpperCase();
  const permissions = {};
  Object.keys(PERM_LABEL).forEach(k => { permissions[k] = $('perm-' + k).checked; });
  const payload = {
    code,
    name: $('term-name').value.trim(),
    operatorName: $('term-operator').value.trim(),
    role: $('term-role').value,
    active: $('term-active').value === 'true',
    permissions,
    note: $('term-note').value.trim(),
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.uid
  };
  try {
    await setDoc(doc(db, 'terminals', code), payload);
    if (id && id !== code) {
      await deleteDoc(doc(db, 'terminals', id));
    }
    $('terminal-modal').classList.add('hidden');
  } catch (err) { showToast('error', '儲存機台失敗：' + (err.message || err)); }
};

function resetSupplierForm() {
  $('supplier-form').reset();
  if ($('sup-edit-id')) $('sup-edit-id').value = '';
  if ($('sup-submit-btn')) $('sup-submit-btn').textContent = '+ 新增供應商';
  if ($('sup-cancel-btn')) $('sup-cancel-btn').classList.add('hidden');
}
if ($('sup-cancel-btn')) $('sup-cancel-btn').onclick = resetSupplierForm;
$('supplier-form').onsubmit = async e => {
  e.preventDefault();
  if (!currentUser) return;
  const name = $('sup-name').value.trim();
  const contact = $('sup-contact').value.trim();
  const phone = $('sup-phone').value.trim();
  if (!name) return;
  const editId = $('sup-edit-id')?.value.trim();
  try {
    if (editId) {
      await updateDoc(doc(db, 'suppliers', editId), { name, contact, phone });
      showToast('success', `已更新供應商「${name}」`);
    } else {
      await addDoc(collection(db, 'suppliers'), {
        name,
        contact,
        phone,
        note: '',
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      showToast('success', `已新增供應商「${name}」`);
    }
    resetSupplierForm();
  } catch (err) { showToast('error', '儲存供應商失敗：' + (err?.message || err)); }
};

$('batch-product').addEventListener('change', e => {
  const p = productById.get(e.target.value);
  if (p) {
    $('batch-cost').value = p.cost;
    if (p.supplier) $('batch-supplier').value = p.supplier;
  }
});

if ($('batch-product-search') && $('batch-suggest')) {
  bindQuickSuggest(
    $('batch-product-search'),
    $('batch-suggest'),
    p => {
      $('batch-product').value = p.id;
      $('batch-product-search').value = p.name;
      $('batch-cost').value = p.cost;
      if (p.supplier) $('batch-supplier').value = p.supplier;
      setTimeout(() => $('batch-qty')?.focus(), 50);
    },
    null,
    q => {
      const isBarcode = /^\d{6,}$/.test(q);
      showToast('info', isBarcode ? `新條碼 ${q} → 已開啟「新進貨商品」建檔` : `查無「${q}」→ 已開啟「新進貨商品」建檔`);
      openProductModal(null, {
        fromPurchase: true,
        barcode: isBarcode ? q : '',
        name: isBarcode ? '' : q,
        supplier: ($('batch-supplier')?.value || '').trim()
      });
    }
  );
}
if ($('adj-product-search') && $('adj-suggest')) {
  bindQuickSuggest($('adj-product-search'), $('adj-suggest'), p => {
    $('adj-product').value = p.id;
    $('adj-product-search').value = p.name;
    updateAdjPreview();
  });
}

const LABEL_HANDOFF_KEY = 'fycd_label_handoff_v1';
let lastInboundLabelPayload = null;

function extractValidDateFromNote(note) {
  const s = String(note || '');
  const mIso = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (mIso) return `${mIso[1]}${mIso[2].padStart(2, '0')}${mIso[3].padStart(2, '0')}`;
  const m8 = s.match(/\b(20\d{6})\b/);
  if (m8) return m8[1];
  return '';
}

function openLabelStudioWithPayload(payload) {
  try {
    localStorage.setItem(LABEL_HANDOFF_KEY, JSON.stringify(payload));
  } catch (err) {
    return showToast('error', '無法寫入套印暫存：' + (err?.message || err));
  }
  startNavProgress();
  window.location.href = '/labels';
}

function setLastInboundLabelPayload(payload) {
  lastInboundLabelPayload = payload;
  const btn = $('print-last-inbound-btn');
  if (!btn || !payload?.items?.length) return;
  const totalCopies = payload.items.reduce((s, it) => s + (Number(it.print ?? it.qty) || 0), 0);
  btn.textContent = `🖨 套印剛入庫標籤（${payload.items.length} 項 / ${totalCopies} 張）`;
  btn.classList.remove('hidden');
  btn.onclick = () => openLabelStudioWithPayload(lastInboundLabelPayload);
}

$('stockin-form').onsubmit = async e => {
  e.preventDefault();
  if (!currentUser) return;
  const pid = $('batch-product').value;
  if (!productById.get(pid)) return showToast('error', '請先選擇要進貨的商品');
  const qty = Number($('batch-qty').value);
  const cost = Number($('batch-cost').value);
  if (!Number.isFinite(qty) || qty <= 0) return showToast('error', '進貨數量必須大於 0');
  if (!Number.isFinite(cost) || cost < 0) return showToast('error', '單價成本不可為負數');
  const payStatus = (getEffectiveAccess().canAuditFinance && $('batch-pay-status')?.value === 'paid') ? 'paid' : 'unpaid';
  const supplier = $('batch-supplier').value.trim();
  const note = $('batch-note').value.trim();
  const now = new Date().toISOString();
  const operatorName = getOperatorName();
  try {
    const res = await runTransaction(db, async tx => {
      const seqInfo = await allocateSeqTx(tx, 'P', now);
      const pRef = doc(db, 'products', pid);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('找不到該商品');
      const pd = pSnap.data();
      const beforeStock = Number(pd.stock || 0);
      const oldCost = Number(pd.cost || 0);
      const afterStock = beforeStock + qty;
      const avgCost = calcWeightedAvgCost(beforeStock, oldCost, qty, cost);

      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      const bRef = doc(collection(db, 'batches'));
      tx.set(bRef, {
        receiptNo: seqInfo.receiptNo,
        productId: pid, productName: pd.name, supplier, qty, cost, note,
        payStatus,
        ...(payStatus === 'paid' ? { paidAt: serverTimestamp(), paidBy: currentUser.uid } : {}),
        terminalId: activeTerminalCode, createdAt: serverTimestamp(), createdBy: currentUser.uid
      });
      const pUpd = { stock: afterStock, cost: avgCost, updatedAt: serverTimestamp(), updatedBy: currentUser.uid };
      if (supplier) pUpd.supplier = supplier;
      tx.update(pRef, pUpd);
      const costNote = oldCost !== avgCost ? `（移動均價 ${oldCost} → ${avgCost}）` : '';
      tx.set(doc(collection(db, 'inventory_adjustments')), {
        productId: pid, productName: pd.name, type: '進貨入庫',
        beforeStock, delta: qty, afterStock,
        reason: (note || `供應商：${supplier}`) + costNote,
        refNo: seqInfo.receiptNo,
        operatorName,
        terminalId: activeTerminalCode, createdAt: serverTimestamp(), createdBy: currentUser.uid
      });
      return {
        batchId: bRef.id,
        name: pd.name,
        barcode: pd.barcode || '',
        price: pd.price ?? '',
        category: pd.category || '',
        receiptNo: seqInfo.receiptNo,
        avgCost
      };
    });
    $('batch-note').value = '';
    if ($('batch-product-search')) $('batch-product-search').value = '';
    setLastInboundLabelPayload({
      title: `進貨單套印 ${res.receiptNo}`,
      receiptNo: res.receiptNo,
      batchIds: [res.batchId],
      items: [{
        name: res.name,
        barcode: res.barcode,
        price: res.price,
        validDate: extractValidDateFromNote(note),
        category: res.category,
        qty,
        print: qty
      }]
    });
    showToast('success', `進貨 ${res.receiptNo}：${res.name} +${qty}（均價 NT$${res.avgCost}）`);
  } catch (err) { showToast('error', '進貨失敗：' + (err.message || err)); }
};

$('adj-product').addEventListener('change', updateAdjPreview);
$('adj-type').addEventListener('change', updateAdjPreview);
$('adj-qty').addEventListener('input', updateAdjPreview);

$('adjust-form').onsubmit = async e => {
  e.preventDefault();
  if (!currentUser) return;
  const pid = $('adj-product').value;
  const p = productById.get(pid);
  if (!p) return showToast('error', '請先選擇商品');
  const type = $('adj-type').value;
  const val = Number($('adj-qty').value);
  if (!Number.isFinite(val)) return showToast('error', '請輸入有效數量');
  const estBefore = Number(p.stock || 0);
  const estAfter = (type === '盤點調整' || type === '期初入帳') ? val : estBefore - Math.abs(val);
  const estDelta = estAfter - estBefore;
  if (estAfter < 0 && !await uiConfirm(`調整後庫存將為負數（${estAfter}），確定要執行嗎？`, { danger: true })) return;
  if (Math.abs(estDelta) >= 50 && !await uiConfirm(`本次異動量較大（${estBefore} → ${estAfter}），確定要執行嗎？`)) return;
  const reason = $('adj-reason').value.trim();
  const now = new Date().toISOString();
  const operatorName = getOperatorName();
  try {
    const res = await runTransaction(db, async tx => {
      const pRef = doc(db, 'products', pid);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('找不到該商品');
      const pd = pSnap.data();
      const beforeStock = Number(pd.stock || 0);
      const afterStock = (type === '盤點調整' || type === '期初入帳') ? val : beforeStock - Math.abs(val);
      const delta = afterStock - beforeStock;
      const unitCost = Number(pd.cost || 0);
      const amount = Math.round(delta * unitCost * 100) / 100;
      tx.update(pRef, { stock: afterStock, updatedAt: serverTimestamp(), updatedBy: currentUser.uid });
      tx.set(doc(collection(db, 'inventory_adjustments')), {
        productId: pid, productName: pd.name, type, beforeStock, delta, afterStock,
        unitCost, amount,
        reason: reason || type,
        operatorName,
        terminalId: activeTerminalCode, createdAt: serverTimestamp(), createdBy: currentUser.uid
      });
      return { name: pd.name, beforeStock, afterStock };
    });
    $('adjust-form').reset();
    if ($('adj-product-search')) $('adj-product-search').value = '';
    updateAdjPreview();
    showToast('success', `已調整：${res.name}（${res.beforeStock} → ${res.afterStock}）`);
  } catch (err) { showToast('error', '調整失敗：' + (err.message || err)); }
};

$('export-products-btn').onclick = () => {
  downloadCSV('fycd_products.csv', [
    ['條碼', '商品名稱', '分類', '供應商', '成本', '售價', '目前庫存', '安全庫存'],
    ...products.map(p => [p.barcode, p.name, p.category, p.supplier || '', p.cost, p.price, p.stock, p.lowStock ?? 5])
  ]);
};

if ($('close-receipt-btn')) $('close-receipt-btn').onclick = () => $('receipt-modal').classList.add('hidden');
if ($('receipt-ok-btn')) $('receipt-ok-btn').onclick = () => $('receipt-modal').classList.add('hidden');
if ($('monthly-date')) $('monthly-date').addEventListener('change', renderMonthlyAndARAP);
if ($('receipt-copy-btn')) $('receipt-copy-btn').onclick = async () => {
  if (!lastReceiptData) return;
  const lines = buildReceiptText(lastReceiptData, lastReceiptOptions);
  try {
    await navigator.clipboard.writeText(lines);
    showToast('success', lastReceiptOptions.isReprint ? '已複製銷售明細（補印），可直接貼到 LINE' : '已複製銷售明細，可直接貼到 LINE');
  } catch {
    await uiPrompt('請手動複製明細：', lines, { multiline: true, title: '複製明細' });
  }
};
if ($('receipt-print-btn')) $('receipt-print-btn').onclick = () => {
  triggerReceiptPrint(lastReceiptData, lastReceiptOptions);
};

// The batch rules require one quantity equal to the net stock change per product.
function aggregatePurchases(lines, note) {
  const products = new Map();
  for (const line of lines) {
    const group = products.get(line.productId) || { productId: line.productId, name: line.name, qty: 0, amount: 0, prices: [] };
    group.qty += line.qty;
    group.amount += line.qty * line.cost;
    group.prices.push(`${line.qty} × ${line.cost}`);
    products.set(line.productId, group);
  }
  return Array.from(products.values(), group => {
    const detail = group.prices.length > 1 ? [note, '分價明細 ' + group.prices.join('、')].filter(Boolean).join('｜') : note;
    if (detail.length > 1000) throw new Error('分價明細與備註過長，請縮短備註或分單');
    return { ...group, cost: group.amount / group.qty, note: detail };
  });
}

function renderPurchaseDraft() {
  const box = $('purchase-draft-box');
  const ul = $('purchase-draft-list');
  if (!box || !ul) return;
  box.classList.toggle('hidden', purchaseDraft.length === 0);
  $('pdraft-count').textContent = String(purchaseDraft.length);
  const sum = purchaseDraft.reduce((s, i) => s + i.qty * i.cost, 0);
  $('pdraft-total').textContent = fmtMoney(sum);
  ul.innerHTML = purchaseDraft.map((it, idx) => `
    <li class="list-group-item py-1 px-2 d-flex justify-content-between align-items-center small">
      <span><strong>${it.name}</strong> · ${it.qty} × NT${it.cost} = <strong class="tabular-nums">NT${it.qty * it.cost}</strong></span>
      <button type="button" data-rm-pdraft="${idx}" class="btn btn-link btn-sm text-danger p-0">移除</button>
    </li>`).join('');
  ul.querySelectorAll('[data-rm-pdraft]').forEach(b => b.onclick = () => {
    purchaseDraft.splice(Number(b.dataset.rmPdraft), 1);
    renderPurchaseDraft();
  });
}
if ($('batch-add-draft-btn')) $('batch-add-draft-btn').onclick = () => {
  const pid = $('batch-product').value;
  const p = productById.get(pid);
  if (!p) return showToast('error', '請先選擇商品');
  const qty = Number($('batch-qty').value);
  const cost = Number($('batch-cost').value);
  if (!Number.isFinite(qty) || qty <= 0) return showToast('error', '數量必須大於 0');
  if (!Number.isFinite(cost) || cost < 0) return showToast('error', '成本不可為負數');
  const exist = purchaseDraft.find(x => x.productId === pid && x.cost === cost);
  if (exist) exist.qty += qty;
  else purchaseDraft.push({ productId: pid, name: p.name, qty, cost });
  if ($('batch-product-search')) $('batch-product-search').value = '';
  renderPurchaseDraft();
  showToast('info', `已加入待入庫：${p.name} × ${qty}`);
};
if ($('clear-batch-draft-btn')) $('clear-batch-draft-btn').onclick = () => {
  purchaseDraft = [];
  renderPurchaseDraft();
};
if ($('commit-batch-draft-btn')) $('commit-batch-draft-btn').onclick = async () => {
  if (!purchaseDraft.length || !currentUser) return;
  const supplier = $('batch-supplier').value.trim() || '未指定供應商';
  const note = $('batch-note').value.trim();
  const payStatus = (getEffectiveAccess().canAuditFinance && $('batch-pay-status')?.value === 'paid') ? 'paid' : 'unpaid';
  const now = new Date().toISOString();
  const opName = getOperatorName();

  try {
    const draftCopy = aggregatePurchases(purchaseDraft, note);
    const resInfo = await runTransaction(db, async tx => {
      const seqInfo = await allocateSeqTx(tx, 'P', now);
      const snaps = [];
      for (const it of draftCopy) {
        const pRef = doc(db, 'products', it.productId);
        const pSnap = await tx.get(pRef);
        if (!pSnap.exists()) throw new Error(`找不到商品：${it.name}`);
        snaps.push({ ref: pRef, snap: pSnap, it });
      }
      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      const createdBatchIds = [];
      const handoffItems = [];
      for (const entry of snaps) {
        const pd = entry.snap.data();
        const beforeStock = Number(pd.stock || 0);
        const oldCost = Number(pd.cost || 0);
        const afterStock = beforeStock + entry.it.qty;
        const avgCost = calcWeightedAvgCost(beforeStock, oldCost, entry.it.qty, entry.it.cost);
        const bRef = doc(collection(db, 'batches'));
        createdBatchIds.push(bRef.id);
        handoffItems.push({
          name: pd.name,
          barcode: pd.barcode || '',
          price: pd.price ?? '',
          validDate: extractValidDateFromNote(note),
          category: pd.category || '',
          qty: entry.it.qty,
          print: entry.it.qty
        });
        tx.set(bRef, {
          receiptNo: seqInfo.receiptNo,
          productId: entry.ref.id, productName: pd.name, supplier,
          qty: entry.it.qty, cost: entry.it.cost, note: entry.it.note, payStatus,
          ...(payStatus === 'paid' ? { paidAt: serverTimestamp(), paidBy: currentUser.uid } : {}),
          terminalId: activeTerminalCode, createdAt: serverTimestamp(), createdBy: currentUser.uid
        });
        const pUpd = { stock: afterStock, cost: avgCost, updatedAt: serverTimestamp(), updatedBy: currentUser.uid };
        if (supplier) pUpd.supplier = supplier;
        tx.update(entry.ref, pUpd);
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId: entry.ref.id, productName: pd.name, type: '進貨入庫',
          beforeStock, delta: entry.it.qty, afterStock,
          reason: (note.slice(0, 400) || `整批進貨：${supplier}`) + (oldCost !== avgCost ? `（移動均價 ${oldCost} → ${avgCost}）` : ''),
          refNo: seqInfo.receiptNo,
          operatorName: opName,
          terminalId: activeTerminalCode, createdAt: serverTimestamp(), createdBy: currentUser.uid
        });
      }
      return { receiptNo: seqInfo.receiptNo, batchIds: createdBatchIds, items: handoffItems };
    });
    purchaseDraft = [];
    $('batch-note').value = '';
    renderPurchaseDraft();
    setLastInboundLabelPayload({
      title: `進貨單套印 ${resInfo.receiptNo}`,
      receiptNo: resInfo.receiptNo,
      batchIds: resInfo.batchIds,
      items: resInfo.items
    });
    showToast('success', `整批進貨完成！單號 ${resInfo.receiptNo}（共 ${draftCopy.length} 項）`);
  } catch (err) {
    showToast('error', '整批進貨失敗：' + (err?.message || err));
  }
};
if ($('daily-close-date')) $('daily-close-date').addEventListener('change', () => {
  if ($('dc-actual')) delete $('dc-actual').dataset.touched;
  renderDailyClose();
});
if ($('dc-opening')) $('dc-opening').addEventListener('input', updateDailyCloseDiff);
if ($('dc-actual')) $('dc-actual').addEventListener('input', () => {
  $('dc-actual').dataset.touched = '1';
  updateDailyCloseDiff();
});
if ($('close-day-btn')) $('close-day-btn').onclick = async () => {
  if (!currentUser || !getEffectiveAccess().canAuditFinance) return showToast('error', '僅管理者或財務／會計可執行日結關帳');
  const dateStr = $('daily-close-date')?.value || getTaipeiDateISO();
  const st = getDailyCloseStats(dateStr);
  const openingCash = Number($('dc-opening')?.value || 0);
  const rawAct = $('dc-actual')?.value?.trim();
  const actualCash = rawAct ? Number(rawAct) : (openingCash + st.cash);
  const cashDiff = Math.round((actualCash - (openingCash + st.cash)) * 100) / 100;
  try {
    await setDoc(doc(db, 'daily_closes', dateStr), {
      date: dateStr,
      netRev: st.netRev,
      netProfit: st.netProfit,
      cashExpected: openingCash + st.cash,
      openingCash,
      actualCash,
      cashDiff,
      transferTotal: st.transfer,
      creditTotal: st.credit,
      voidTotal: st.voidAmt,
      normalCount: st.normalCount,
      voidCount: st.voidCount,
      closedAt: serverTimestamp(),
      closedBy: currentUser.uid
    });
    showToast('success', `${dateStr} 已關帳存檔（長短款：${cashDiff >= 0 ? '+' : ''}${cashDiff}）`);
  } catch (err) {
    showToast('error', '關帳失敗：' + (err?.message || err));
  }
};
if ($('export-daily-btn')) $('export-daily-btn').onclick = () => {
  const dateStr = $('daily-close-date')?.value || getTaipeiDateISO();
  const st = getDailyCloseStats(dateStr);
  downloadCSV(`fycd_daily_${dateStr}.csv`, [
    ['日結日期', dateStr],
    ['成交筆數', st.normalCount],
    ['沖銷筆數', st.voidCount],
    ['淨營業額', st.netRev],
    ['淨毛利', st.netProfit],
    ['現金淨額', st.cash],
    ['轉帳淨額', st.transfer],
    ['記帳淨額', st.credit],
    ['沖銷金額', st.voidAmt],
    [],
    ['流水單號', '類型', '時間', '機台', '人員', '付款方式', '金額', '毛利', '備註'],
    ...st.daySales.map(o => [o.receiptNo || o.id.slice(0,8), o.isVoid ? '沖銷紅字' : '正常銷售', fmtTime(o.createdAt), o.terminalId || 'POS-1', o.cashierName || '', o.payment, o.total, o.profit, o.voidReason || ''])
  ]);
};

$('export-sales-btn').onclick = () => {
  downloadCSV('fycd_sales.csv', [
    ['單號', '時間', '機台', '收銀人員', '付款方式', '總金額', '預估毛利', '商品明細'],
    ...sales.map(o => [
      o.id, fmtTime(o.createdAt), o.terminalId || 'POS-1', o.cashierName || '', o.payment, o.total, o.profit,
      (o.items || []).map(i => `${i.name}x${i.qty}`).join('; ')
    ])
  ]);
};

// 進貨頁：相機掃條碼進貨
if ($('purchase-scan-btn')) {
  $('purchase-scan-btn').onclick = () => {
    scannerMode = 'purchase';
    if ($('scanner-live-cart')) $('scanner-live-cart').classList.add('hidden');
    if ($('scanner-checkout-btn')) $('scanner-checkout-btn').classList.add('hidden');
    $('scanner-last-result').classList.add('hidden');
    $('scanner-modal').classList.remove('hidden');
    startCameraScanner();
  };
}

// 進貨頁：拍照 AI 辨識 + Google Search 聯網查台灣市價
let aiImageData = null; // { base64, mimeType }
function updateAIMarginPreview() {
  const cost = Number($('ai-cost').value || 0);
  const price = Number($('ai-price').value || 0);
  if (price <= 0) {
    $('ai-margin-preview').textContent = '請輸入售價以試算毛利';
    return;
  }
  const profit = price - cost;
  const pct = Math.round((profit / price) * 100);
  $('ai-margin-preview').textContent = `單件毛利：NT$${profit.toFixed(1)}（毛利率 ${pct}%）`;
}

function resetAIModal() {
  aiImageData = null;
  $('ai-preview-wrap').classList.add('hidden');
  $('ai-status').classList.add('hidden');
  $('ai-error').classList.add('hidden');
  $('ai-result-form').classList.add('hidden');
  $('ai-analyze-btn').disabled = true;
  $('ai-camera-input').value = '';
  $('ai-file-input').value = '';
  $('ai-grounding-sources').innerHTML = '';
  $('ai-search-entry').innerHTML = '';
}

async function handleAIFileSelect(file) {
  if (!file) return;
  $('ai-error').classList.add('hidden');
  $('ai-result-form').classList.add('hidden');
  try {
    const res = await compressImageToBase64(file);
    aiImageData = { base64: res.base64, mimeType: res.mimeType };
    $('ai-preview-img').src = res.dataUrl;
    $('ai-preview-wrap').classList.remove('hidden');
    $('ai-analyze-btn').disabled = false;
  } catch (err) {
    $('ai-error').textContent = err.message || String(err);
    $('ai-error').classList.remove('hidden');
  }
}

async function runAIAnalyze() {
  if (!aiImageData) return;
  const btn = $('ai-analyze-btn');
  btn.disabled = true;
  $('ai-error').classList.add('hidden');
  $('ai-result-form').classList.add('hidden');
  $('ai-status').textContent = '正在辨識商品外觀／進貨單並聯網查詢台灣市價…（約 5～12 秒）';
  $('ai-status').classList.remove('hidden');

  try {
    const ai = getAIInstance();
    const prompt = `你是台灣福利社的進銷存採購助理。請仔細檢視這張照片（可能是商品包裝外觀、外箱標籤、或廠商紙本進貨單）。
1. 辨識商品名稱（盡量含規格／重量／入數）、品牌、條碼（若有）、分類（僅限：禮盒類、零食類、飲品類、素料類、原料類、佛堂類、民生類、未分類）、供應商（若有）、數量、進貨單價成本（若有標示）、效期或備註。
2. 請使用 Google 搜尋查詢台灣常見通路或電商（如 momo、PChome、蝦皮、全聯等）同款同規格商品目前的網路市價（新台幣 NT$），提供最低、最高與均價。
3. 僅回傳一段合法 JSON，不要其他文字，格式如下：
{
  "name": "商品名稱（規格）",
  "barcode": "",
  "category": "零食類",
  "supplier": "",
  "qty": 1,
  "unitCost": 0,
  "expiryOrNote": "",
  "marketPriceLow": 0,
  "marketPriceHigh": 0,
  "marketPriceAvg": 0,
  "suggestedPrice": 0,
  "marketSummary": "簡短說明查到的台灣通路價格區間與規格提醒"
}`;
    let usedSearchGrounding = true;
    let result;
    try {
      const searchModel = getGenerativeModel(ai, {
        model: 'gemini-3.5-flash-lite',
        tools: [{ googleSearch: {} }]
      });
      result = await searchModel.generateContent([
        prompt,
        { inlineData: { data: aiImageData.base64, mimeType: aiImageData.mimeType } }
      ]);
    } catch (firstErr) {
      const errStr = String(firstErr?.message || firstErr);
      if (errStr.includes('429') || errStr.toLowerCase().includes('quota') || errStr.toLowerCase().includes('billing')) {
        usedSearchGrounding = false;
        $('ai-status').textContent = '免費額度不支援即時 Google 搜尋，改用純圖片辨識＋AI 估算市價…';
        const freeModel = getGenerativeModel(ai, { model: 'gemini-3.5-flash-lite' });
        const freePrompt = prompt.replace('請使用 Google 搜尋查詢', '請依據台灣常見通路經驗估算');
        result = await freeModel.generateContent([
          freePrompt,
          { inlineData: { data: aiImageData.base64, mimeType: aiImageData.mimeType } }
        ]);
      } else {
        throw firstErr;
      }
    }
    const response = result.response;
    const parsed = extractFirstJson(response.text());
    if (!usedSearchGrounding) {
      parsed.marketSummary = '【免費額度模式】未啟用即時 Google 搜尋，以上為 AI 估算參考價；若於 Google AI Studio / Firebase 綁定帳單後將自動開啟聯網查價。' + (parsed.marketSummary ? ' ' + parsed.marketSummary : '');
    }

    // 比對現有商品
    const bc = String(parsed.barcode || '').trim();
    const nm = String(parsed.name || '').trim().toLowerCase();
    const matched = products.find(p => bc && String(p.barcode || '').trim() === bc)
      || products.find(p => nm && (String(p.name || '').toLowerCase().includes(nm.slice(0, 6)) || nm.includes(String(p.name || '').toLowerCase().slice(0, 6))));

    $('ai-matched-id').value = matched ? matched.id : '';
    $('ai-name').value = matched ? matched.name : (parsed.name || '');
    $('ai-barcode').value = matched ? (matched.barcode || bc) : bc;
    $('ai-category').value = ['禮盒類', '零食類', '飲品類', '素料類', '原料類', '佛堂類', '民生類', '未分類'].includes(parsed.category)
      ? parsed.category : (matched?.category || '未分類');
    $('ai-supplier').value = parsed.supplier || matched?.supplier || '福利社';
    $('ai-qty').value = Math.max(1, Number(parsed.qty || 1));
    $('ai-cost').value = Number(parsed.unitCost || matched?.cost || 0);
    const marketAvg = Number(parsed.marketPriceAvg || parsed.suggestedPrice || 0);
    $('ai-price').value = matched ? Number(matched.price || marketAvg || 0) : Math.round(Number(parsed.suggestedPrice || marketAvg || 0));
    $('ai-note').value = parsed.expiryOrNote || '';

    const banner = $('ai-match-banner');
    if (matched) {
      banner.className = 'alert alert-success py-2 px-3 small mb-2';
      banner.textContent = `✓ 已比對到現有商品「${matched.name}」（現存 ${matched.stock}，原售價 NT$${matched.price}）。預設保留原售價，勾選下方選項才覆蓋。`;
      $('ai-update-price-wrap').classList.remove('hidden');
      $('ai-update-price-check').checked = false;
      $('ai-confirm-btn').textContent = '確認進貨入庫';
    } else {
      banner.className = 'alert alert-warning py-2 px-3 small mb-2';
      banner.textContent = '尚未在商品庫找到相符品項，確認後將「自動建立新商品＋登錄進貨」。';
      $('ai-update-price-wrap').classList.add('hidden');
      $('ai-confirm-btn').textContent = '新增商品並入庫';
    }
    banner.classList.remove('hidden');

    // 顯示市價與 Google Grounding 來源連結
    const low = Number(parsed.marketPriceLow || 0);
    const high = Number(parsed.marketPriceHigh || 0);
    $('ai-market-range').textContent = (low || high)
      ? `NT$${low || marketAvg} ～ NT$${high || marketAvg}${marketAvg ? `（均 NT$${marketAvg}）` : ''}`
      : '未查到明確市價';
    $('ai-market-summary').textContent = parsed.marketSummary || '僅供管理者定價參考，請自行確認規格是否一致。';

    const gm = response.candidates?.[0]?.groundingMetadata;
    const srcWrap = $('ai-grounding-sources');
    srcWrap.innerHTML = '';
    if (gm?.groundingChunks?.length) {
      gm.groundingChunks.slice(0, 5).forEach(ch => {
        if (!ch.web?.uri) return;
        const a = document.createElement('a');
        a.href = ch.web.uri;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.className = 'badge badge-light border text-primary';
        a.textContent = ch.web.title || '價格來源';
        srcWrap.appendChild(a);
      });
    }
    const entryEl = $('ai-search-entry');
    entryEl.innerHTML = '';
    if (gm?.searchEntryPoint?.renderedContent) {
      entryEl.innerHTML = gm.searchEntryPoint.renderedContent;
    }

    updateAIMarginPreview();
    $('ai-status').classList.add('hidden');
    $('ai-result-form').classList.remove('hidden');
  } catch (err) {
    console.error('AI analyze error:', err);
    $('ai-status').classList.add('hidden');
    const msg = String(err?.message || err);
    if (msg.includes('App Check')) {
      $('ai-error').innerHTML = `<strong>App Check 驗證失敗：</strong>請確認 <a href="https://console.cloud.google.com/security/recaptcha?project=fycd-tc-shop-ic" target="_blank" rel="noopener">reCAPTCHA Enterprise</a> 金鑰網域已包含 <code>fycd-tc-shop-ic.web.app</code>、且瀏覽器未攔截驗證腳本，或稍後再試。<br><small class="text-muted">原始訊息：${msg}</small>`;
    } else if (msg.includes('PERMISSION_DENIED') || msg.includes('not been used')) {
      $('ai-error').innerHTML = `<strong>尚未啟用 Firebase AI Logic：</strong>請到 <a href="https://console.firebase.google.com/project/fycd-tc-shop-ic/ailogic" target="_blank" rel="noopener">Firebase Console → AI Logic</a> 點選啟用（Gemini Developer API 免費額度即可），啟用後再試一次。<br><small class="text-muted">原始訊息：${msg}</small>`;
    } else {
      $('ai-error').textContent = '辨識失敗：' + msg;
    }
    $('ai-error').classList.remove('hidden');
  } finally {
    btn.disabled = !aiImageData;
  }
}

if ($('open-ai-purchase-btn')) {
  $('open-ai-purchase-btn').onclick = () => {
    resetAIModal();
    $('ai-purchase-modal').classList.remove('hidden');
  };
}
if ($('close-ai-modal-btn')) $('close-ai-modal-btn').onclick = () => $('ai-purchase-modal').classList.add('hidden');
if ($('ai-cancel-btn')) $('ai-cancel-btn').onclick = () => $('ai-purchase-modal').classList.add('hidden');
if ($('ai-camera-input')) $('ai-camera-input').addEventListener('change', e => handleAIFileSelect(e.target.files?.[0]));
if ($('ai-file-input')) $('ai-file-input').addEventListener('change', e => handleAIFileSelect(e.target.files?.[0]));
if ($('ai-analyze-btn')) $('ai-analyze-btn').onclick = runAIAnalyze;
if ($('ai-cost')) $('ai-cost').addEventListener('input', updateAIMarginPreview);
if ($('ai-price')) $('ai-price').addEventListener('input', updateAIMarginPreview);

if ($('ai-result-form')) {
  $('ai-result-form').onsubmit = async e => {
    e.preventDefault();
    if (!currentUser) return;
    const matchedId = $('ai-matched-id').value;
    const name = $('ai-name').value.trim();
    const barcode = $('ai-barcode').value.trim();
    const category = $('ai-category').value;
    const supplier = $('ai-supplier').value.trim();
    const qty = Math.max(1, Number($('ai-qty').value || 1));
    const cost = Math.max(0, Number($('ai-cost').value || 0));
    const price = Math.max(0, Number($('ai-price').value || 0));
    const note = $('ai-note').value.trim();
    const now = new Date().toISOString();

    try {
      const opName = getOperatorName();
      const aiRes = await runTransaction(db, async tx => {
        const seqInfo = await allocateSeqTx(tx, 'P', now);
        let productId = matchedId;
        let beforeStock = 0;
        let oldCost = 0;
        let pSnap = null;
        let pRef = null;
        if (matchedId) {
          pRef = doc(db, 'products', matchedId);
          pSnap = await tx.get(pRef);
        }
        tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
        let finalCost = cost;
        if (pSnap && pSnap.exists()) {
          const pd = pSnap.data();
          beforeStock = Number(pd.stock || 0);
          oldCost = Number(pd.cost || 0);
          finalCost = calcWeightedAvgCost(beforeStock, oldCost, qty, cost);
          const upd = { stock: beforeStock + qty, cost: finalCost, updatedAt: serverTimestamp(), updatedBy: currentUser.uid };
          if ($('ai-update-price-check').checked) upd.price = price;
          if (supplier) upd.supplier = supplier;
          tx.update(pRef, upd);
        } else {
          const newRef = doc(collection(db, 'products'));
          productId = newRef.id;
          tx.set(newRef, {
            barcode, name, category, supplier, cost: finalCost, price,
            stock: qty, lowStock: 5, active: true,
            updatedAt: serverTimestamp(), updatedBy: currentUser.uid
          });
        }
        const bRef = doc(collection(db, 'batches'));
        tx.set(bRef, {
          receiptNo: seqInfo.receiptNo,
          productId, productName: name, supplier, qty, cost,
          note: note || 'AI 拍照辨識進貨',
          terminalId: activeTerminalCode,
          createdAt: serverTimestamp(), createdBy: currentUser.uid
        });
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId, productName: name, type: '進貨入庫',
          beforeStock, delta: qty, afterStock: beforeStock + qty,
          reason: (note || `AI 拍照進貨（${supplier}）`) + (oldCost !== finalCost ? `（移動均價 ${oldCost} → ${finalCost}）` : ''),
          refNo: seqInfo.receiptNo,
          operatorName: opName,
          terminalId: activeTerminalCode,
          createdAt: serverTimestamp(), createdBy: currentUser.uid
        });
        return { receiptNo: seqInfo.receiptNo, batchId: bRef.id };
      });
      setLastInboundLabelPayload({
        title: `進貨單套印 ${aiRes.receiptNo}`,
        receiptNo: aiRes.receiptNo,
        batchIds: [aiRes.batchId],
        items: [{
          name,
          barcode,
          price,
          validDate: extractValidDateFromNote(note),
          category,
          qty,
          print: qty
        }]
      });
      $('ai-purchase-modal').classList.add('hidden');
      showScanPopup(true, matchedId ? `已進貨入庫：${name}` : `已新增並入庫：${name}`, `+${qty} 件 · 成本 NT$${cost}`);
    } catch (err) {
      showToast('error', '入庫失敗：' + (err?.message || err));
    }
  };
}

// ---------------- v1.32.2: 單品折扣彈窗 + 整單折讓監聽 ----------------
let discTargetIdx = -1;
let discMode = 'percent'; // 'percent' | 'amount' | 'price'

function computeDiscountUnitPrice(origPrice, mode, rawVal) {
  const val = Number(rawVal);
  if (!Number.isFinite(val) || val < 0) return origPrice;
  if (mode === 'percent') return Math.max(0, Math.round(origPrice * (Math.min(100, val) / 100)));
  if (mode === 'amount') return Math.max(0, Math.round(origPrice - val));
  return Math.max(0, Math.round(val));
}

function updateDiscountPreview() {
  if (discTargetIdx < 0 || !cart[discTargetIdx]) return;
  const item = cart[discTargetIdx];
  const p = productById.get(item.id);
  if (!p) return;
  const orig = Number(p.price || 0);
  const cost = Number(p.cost || 0);
  const rawVal = $('disc-value').value.trim();
  const nextPrice = rawVal === '' ? orig : computeDiscountUnitPrice(orig, discMode, rawVal);
  const diff = orig - nextPrice;
  const estProfit = (nextPrice - cost) * item.qty;
  const acc = getEffectiveAccess();
  const showProfit = acc.canAuditFinance || acc.canManageStock;
  $('disc-preview').innerHTML = `折後單價：<strong class="${nextPrice < orig ? 'text-danger' : 'text-dark'}">NT$ ${nextPrice}</strong>（${diff >= 0 ? `省 NT$ ${diff}` : `加價 NT$ ${-diff}`}）`
    + (showProfit ? ` · 本項預估毛利：<strong class="${estProfit < 0 ? 'text-danger' : 'text-success'}">NT$ ${Math.round(estProfit)}</strong>` : '');
}

function setDiscountMode(mode) {
  discMode = mode;
  document.querySelectorAll('.disc-mode-btn').forEach(b => {
    const act = b.dataset.dmode === mode;
    b.className = 'btn disc-mode-btn ' + (act ? 'btn-primary' : 'btn-outline-secondary');
  });
  if ($('disc-quick-chips')) $('disc-quick-chips').classList.toggle('hidden', mode !== 'percent');
  const lbl = $('disc-val-label');
  const inp = $('disc-value');
  if (mode === 'percent') { lbl.textContent = '折扣百分比（例如 90 代表 9 折）'; inp.placeholder = '例如：90'; }
  else if (mode === 'amount') { lbl.textContent = '單件折價金額 (NT$)'; inp.placeholder = '例如：10'; }
  else { lbl.textContent = '直接輸入折後單價 (NT$)'; inp.placeholder = '例如：100'; }
  updateDiscountPreview();
}

function openDiscountModal(idx) {
  const acc = getEffectiveAccess();
  if (!acc.canDiscountOrCredit) return;
  const item = cart[idx];
  const p = item ? productById.get(item.id) : null;
  if (!item || !p) return;
  discTargetIdx = idx;
  $('disc-product-name').textContent = p.name;
  const showCost = acc.canAuditFinance || acc.canManageStock;
  $('disc-orig-info').textContent = `原價：NT$ ${p.price}` + (showCost ? ` · 成本：NT$ ${p.cost || 0}` : '') + ` · 數量：${item.qty}`;
  $('disc-note').value = item.discountNote || '';
  if (typeof item.discountPrice === 'number') {
    $('disc-value').value = String(item.discountPrice);
    setDiscountMode('price');
  } else {
    $('disc-value').value = '';
    setDiscountMode('percent');
  }
  $('discount-modal').classList.remove('hidden');
  setTimeout(() => $('disc-value')?.focus(), 40);
}

if ($('close-discount-btn')) $('close-discount-btn').onclick = () => $('discount-modal').classList.add('hidden');
if ($('cancel-discount-btn')) $('cancel-discount-btn').onclick = () => $('discount-modal').classList.add('hidden');
document.querySelectorAll('.disc-mode-btn').forEach(b => b.onclick = () => setDiscountMode(b.dataset.dmode));
document.querySelectorAll('[data-dquick]').forEach(b => b.onclick = () => {
  setDiscountMode('percent');
  $('disc-value').value = b.dataset.dquick;
  const pct = Number(b.dataset.dquick);
  if (!$('disc-note').value.trim()) {
    $('disc-note').value = pct === 50 ? '半價' : `${pct % 10 === 0 ? pct / 10 : pct}折`;
  }
  updateDiscountPreview();
});
if ($('disc-value')) $('disc-value').addEventListener('input', updateDiscountPreview);
if ($('disc-clear-btn')) $('disc-clear-btn').onclick = () => {
  if (discTargetIdx >= 0 && cart[discTargetIdx]) {
    delete cart[discTargetIdx].discountPrice;
    delete cart[discTargetIdx].discountNote;
    renderPOS();
  }
  $('discount-modal').classList.add('hidden');
};
if ($('apply-discount-btn')) $('apply-discount-btn').onclick = () => {
  if (!getEffectiveAccess().canDiscountOrCredit) return;
  if (discTargetIdx < 0 || !cart[discTargetIdx]) return;
  const item = cart[discTargetIdx];
  const p = productById.get(item.id);
  if (!p) return;
  const rawVal = $('disc-value').value.trim();
  const orig = Number(p.price || 0);
  if (rawVal === '') {
    delete item.discountPrice;
    delete item.discountNote;
  } else {
    const nextPrice = computeDiscountUnitPrice(orig, discMode, rawVal);
    if (nextPrice === orig) {
      delete item.discountPrice;
      delete item.discountNote;
    } else {
      item.discountPrice = nextPrice;
      const customNote = $('disc-note').value.trim();
      item.discountNote = customNote || (discMode === 'percent' ? `${Number(rawVal) % 10 === 0 ? Number(rawVal) / 10 : rawVal}折` : discMode === 'amount' ? `折$${orig - nextPrice}` : '特價');
    }
  }
  $('discount-modal').classList.add('hidden');
  renderPOS();
};
if ($('order-discount-input')) $('order-discount-input').addEventListener('input', renderPOS);

// ---------------- v1.32.2: 進貨單紅字作廢沖銷 ----------------
async function voidBatch(batchId) {
  if (!currentUser || !getEffectiveAccess().isAdmin) return;
  const orig = batches.find(b => b.id === batchId);
  if (!orig || orig.isVoid) return;
  if (batches.some(b => b.isVoid && b.voidOf === batchId)) {
    return showToast('error', '此進貨單已作廢沖銷過');
  }
  const reason = await uiPrompt(`確定要作廢進貨單「${orig.productName} (+${orig.qty})」並扣回庫存？\n請輸入作廢原因：`, '進貨數量誤填');
  if (reason === null) return;
  try {
    const now = new Date().toISOString();
    const opName = getOperatorName();
    await runTransaction(db, async tx => {
      const origBatchRef = doc(db, 'batches', batchId);
      const origBatchSnap = await tx.get(origBatchRef);
      if (!origBatchSnap.exists()) throw new Error('找不到原進貨單');
      const ob = origBatchSnap.data();
      if (ob.isVoid || ob.isFullyVoided) throw new Error('此進貨單已作廢沖銷過');
      const seqInfo = await allocateSeqTx(tx, 'P', now);
      const pRef = doc(db, 'products', ob.productId);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('找不到對應商品');
      const pd = pSnap.data();
      const beforeStock = Number(pd.stock || 0);
      const delta = -Math.abs(Number(ob.qty || 0));
      const afterStock = beforeStock + delta;

      tx.set(seqInfo.cRef, { seq: seqInfo.next, updatedAt: serverTimestamp() });
      tx.update(origBatchRef, { isFullyVoided: true });
      tx.update(pRef, { stock: afterStock, updatedAt: serverTimestamp(), updatedBy: currentUser.uid });
      tx.set(doc(collection(db, 'batches')), {
        productId: ob.productId,
        productName: ob.productName,
        supplier: ob.supplier || '未指定',
        qty: delta,
        cost: Number(ob.cost || 0),
        isVoid: true,
        voidOf: batchId,
        voidReason: (reason.trim() || '進貨作廢沖銷').slice(0, 300),
        receiptNo: seqInfo.receiptNo,
        terminalId: activeTerminalCode || 'BACKOFFICE',
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      tx.set(doc(collection(db, 'inventory_adjustments')), {
        productId: ob.productId,
        productName: ob.productName,
        type: '盤點調整',
        beforeStock,
        delta,
        afterStock,
        unitCost: Number(ob.cost || 0),
        amount: Math.round(delta * Number(ob.cost || 0)),
        reason: `進貨單作廢沖銷：${reason.trim() || '進貨誤填'}`.slice(0, 500),
        refNo: seqInfo.receiptNo,
        operatorName: opName,
        terminalId: activeTerminalCode || 'BACKOFFICE',
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
    });
    showToast('success', '進貨單已作廢並產生紅字沖銷紀錄');
  } catch (err) {
    showToast('error', '作廢進貨單失敗：' + (err?.message || err));
  }
}

// ---------------- v1.32.2: 低庫存叫貨清單 ----------------
let restockQtyMap = new Map();
function getLowStockItems() {
  return products
    .filter(p => p.active !== false && Number(p.stock || 0) <= Number(p.lowStock ?? 5))
    .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0));
}
function renderRestockModal() {
  const list = getLowStockItems();
  const tb = $('restock-tbody');
  if (!tb) return;
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">目前所有商品庫存充足 🎉</td></tr>';
    $('restock-summary').textContent = '共 0 項低庫存';
    return;
  }
  tb.innerHTML = list.map(p => {
    const defQty = Math.max(1, Number(p.lowStock ?? 5) * 2 - Math.max(0, Number(p.stock || 0)));
    const val = restockQtyMap.has(p.id) ? restockQtyMap.get(p.id) : defQty;
    restockQtyMap.set(p.id, val);
    return `
      <tr>
        <td class="font-weight-bold small">${escHtml(p.name)}<div class="text-muted font-weight-normal" style="font-size:0.72rem;">${escHtml(p.barcode || '無條碼')}</div></td>
        <td class="small">${escHtml(p.supplier || '未指定')}</td>
        <td class="text-right tabular-nums small"><span class="${Number(p.stock) <= 0 ? 'text-danger font-weight-bold' : 'text-warning font-weight-bold'}">${escHtml(p.stock)}</span> / ${escHtml(p.lowStock ?? 5)}</td>
        <td class="text-right"><input type="number" min="0" data-rqty="${p.id}" value="${val}" class="form-control form-control-sm text-right tabular-nums" style="height:28px;" /></td>
      </tr>`;
  }).join('');
  const totalQty = [...restockQtyMap.values()].reduce((s, n) => s + (Number(n) || 0), 0);
  $('restock-summary').textContent = `共 ${list.length} 項低庫存，建議叫貨總數：${totalQty} 件`;
  tb.querySelectorAll('[data-rqty]').forEach(inp => inp.addEventListener('input', () => {
    restockQtyMap.set(inp.dataset.rqty, Math.max(0, Number(inp.value) || 0));
    const t = list.reduce((s, p) => s + (restockQtyMap.get(p.id) || 0), 0);
    $('restock-summary').textContent = `共 ${list.length} 項低庫存，建議叫貨總數：${t} 件`;
  }));
}
if ($('open-restock-btn')) $('open-restock-btn').onclick = () => {
  restockQtyMap = new Map();
  renderRestockModal();
  $('restock-modal').classList.remove('hidden');
};
if ($('close-restock-btn')) $('close-restock-btn').onclick = () => $('restock-modal').classList.add('hidden');
if ($('done-restock-btn')) $('done-restock-btn').onclick = () => $('restock-modal').classList.add('hidden');
if ($('restock-copy-btn')) $('restock-copy-btn').onclick = async () => {
  const list = getLowStockItems().filter(p => (restockQtyMap.get(p.id) || 0) > 0);
  if (!list.length) return showToast('error', '目前沒有需要叫貨的品項');
  const bySup = new Map();
  list.forEach(p => {
    const sup = p.supplier || '未指定供應商';
    if (!bySup.has(sup)) bySup.set(sup, []);
    bySup.get(sup).push(p);
  });
  const lines = [`【崇元福利社智慧核】叫貨清單（${getTaipeiDateISO()}）`, '----------------'];
  for (const [sup, items] of bySup.entries()) {
    lines.push(`▸ 供應商：${sup}`);
    items.forEach(p => lines.push(`  - ${p.name} × ${restockQtyMap.get(p.id)} 件（現存 ${p.stock}）`));
  }
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showToast('success', '已複製叫貨單，可直接貼到 LINE 給供應商');
  } catch {
    await uiPrompt('請手動複製叫貨清單：', text, { multiline: true, title: '複製叫貨清單' });
  }
};
if ($('restock-csv-btn')) $('restock-csv-btn').onclick = () => {
  const list = getLowStockItems();
  if (!list.length) return showToast('error', '目前沒有低庫存品項');
  const rows = [['供應商', '條碼', '商品名稱', '現存庫存', '安全庫存', '建議叫貨量']];
  list.forEach(p => rows.push([p.supplier || '未指定', p.barcode || '', p.name, p.stock, p.lowStock ?? 5, restockQtyMap.get(p.id) || 0]));
  downloadCSV(`叫貨清單_${getTaipeiDateISO()}.csv`, rows);
};

// ---------------- v1.32.2: 批次實盤模式 ----------------
const batchStocktakeMap = new Map();
function renderBatchStocktake() {
  const tb = $('bst-tbody');
  if (!tb) return;
  const q = ($('bst-search')?.value || '').trim().toLowerCase();
  const list = (q ? products.filter(p => (p.name || '').toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q)) : products).slice(0, 80);
  tb.innerHTML = list.map(p => {
    const hasVal = batchStocktakeMap.has(p.id);
    const val = hasVal ? batchStocktakeMap.get(p.id) : '';
    const diff = hasVal ? Number(val) - Number(p.stock || 0) : null;
    const diffHtml = diff === null ? '—' : `<span class="${diff > 0 ? 'text-success' : diff < 0 ? 'text-danger' : 'text-muted'} font-weight-bold">${diff > 0 ? '+' : ''}${diff}</span>`;
    return `
      <tr>
        <td class="small"><strong>${escHtml(p.name)}</strong><div class="text-muted" style="font-size:0.72rem;">${escHtml(p.barcode || '無條碼')}</div></td>
        <td class="text-right small tabular-nums">${escHtml(p.stock)}</td>
        <td class="text-right"><input type="number" data-bst="${p.id}" value="${val}" placeholder="填實盤" class="form-control form-control-sm text-right tabular-nums" style="height:26px;" /></td>
        <td class="text-right small tabular-nums">${diffHtml}</td>
      </tr>`;
  }).join('') || '<tr><td colspan="4" class="text-center text-muted py-3 small">查無符合商品</td></tr>';
  const changedCount = [...batchStocktakeMap.entries()].filter(([pid, v]) => {
    const prod = productById.get(pid);
    return prod && Number(v) !== Number(prod.stock || 0);
  }).length;
  $('bst-diff-count').textContent = `已修改 ${changedCount} 項`;
  $('bst-commit-btn').disabled = changedCount === 0;
  tb.querySelectorAll('[data-bst]').forEach(inp => inp.addEventListener('input', () => {
    const pid = inp.dataset.bst;
    if (inp.value.trim() === '') batchStocktakeMap.delete(pid);
    else batchStocktakeMap.set(pid, Number(inp.value));
    const count = [...batchStocktakeMap.entries()].filter(([id, v]) => {
      const prod = productById.get(id);
      return prod && Number(v) !== Number(prod.stock || 0);
    }).length;
    $('bst-diff-count').textContent = `已修改 ${count} 項`;
    $('bst-commit-btn').disabled = count === 0;
    const row = inp.closest('tr');
    const prod = productById.get(pid);
    if (row && prod) {
      const d = inp.value.trim() === '' ? null : Number(inp.value) - Number(prod.stock || 0);
      row.cells[3].innerHTML = d === null ? '—' : `<span class="${d > 0 ? 'text-success' : d < 0 ? 'text-danger' : 'text-muted'} font-weight-bold">${d > 0 ? '+' : ''}${d}</span>`;
    }
  }));
}
if ($('toggle-batch-stocktake-btn')) $('toggle-batch-stocktake-btn').onclick = () => {
  const card = $('batch-stocktake-card');
  const open = card.classList.toggle('hidden') === false;
  $('toggle-batch-stocktake-btn').textContent = open ? '收合批次實盤' : '批次實盤模式';
  if (open) renderBatchStocktake();
};
if ($('bst-search')) $('bst-search').addEventListener('input', debounce(renderBatchStocktake, 120));
if ($('bst-clear-btn')) $('bst-clear-btn').onclick = () => { batchStocktakeMap.clear(); renderBatchStocktake(); };
if ($('bst-commit-btn')) $('bst-commit-btn').onclick = async () => {
  const targets = [...batchStocktakeMap.entries()].filter(([pid, v]) => {
    const p = productById.get(pid);
    return p && Number.isFinite(Number(v)) && Number(v) !== Number(p.stock || 0);
  });
  if (!targets.length) return;
  if (!await uiConfirm(`確定一次套用 ${targets.length} 項商品的實盤調整？`)) return;
  const btn = $('bst-commit-btn');
  btn.disabled = true;
  try {
    const now = new Date().toISOString();
    const reason = ($('bst-reason')?.value.trim() || '批次實盤調整').slice(0, 300);
    const opName = getOperatorName();
    await runTransaction(db, async tx => {
      const snaps = [];
      for (const [pid, actual] of targets) {
        const ref = doc(db, 'products', pid);
        const snap = await tx.get(ref);
        if (snap.exists()) snaps.push({ ref, snap, actual: Number(actual) });
      }
      for (const entry of snaps) {
        const pd = entry.snap.data();
        const beforeStock = Number(pd.stock || 0);
        const delta = entry.actual - beforeStock;
        if (delta === 0) continue;
        const unitCost = Number(pd.cost || 0);
        tx.update(entry.ref, { stock: entry.actual, updatedAt: serverTimestamp(), updatedBy: currentUser.uid });
        tx.set(doc(collection(db, 'inventory_adjustments')), {
          productId: entry.ref.id,
          productName: pd.name,
          type: '盤點調整',
          beforeStock,
          delta,
          afterStock: entry.actual,
          unitCost,
          amount: Math.round(delta * unitCost),
          reason,
          operatorName: opName,
          terminalId: activeTerminalCode || 'BACKOFFICE',
          createdAt: serverTimestamp(),
          createdBy: currentUser.uid
        });
      }
    });
    batchStocktakeMap.clear();
    if ($('bst-reason')) $('bst-reason').value = '';
    renderBatchStocktake();
    showToast('success', `已完成 ${targets.length} 項批次實盤調整`);
  } catch (err) {
    showToast('error', '批次實盤失敗：' + (err?.message || err));
  } finally {
    btn.disabled = batchStocktakeMap.size === 0;
  }
};

// ---------------- v1.32.2: 近 14 日營收趨勢 SVG 圖表 + 付款佔比 + JSON 備份 ----------------
function renderTrendChart() {
  const wrap = $('revenue-trend-svg');
  const mixEl = $('payment-mix-bar');
  const sumEl = $('trend-summary-inline');
  if (!wrap) return;
  const days = [];
  const now = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400 * 1000);
    const key = getTaipeiDateISO(d.toISOString());
    days.push({ key, label: key.slice(5).replace('-', '/'), rev: 0 });
  }
  const dayMap = new Map(days.map(d => [d.key, d]));
  let cashSum = 0, transferSum = 0, creditSum = 0;
  sales.forEach(s => {
    const amt = Number(s.total || 0);
    const dk = getTaipeiDateISO(s.createdAt);
    const slot = dayMap.get(dk);
    if (slot) slot.rev += amt;
    if (s.payment === '現金') cashSum += amt;
    else if (s.payment === '轉帳') transferSum += amt;
    else if (s.payment === '記帳') creditSum += amt;
  });
  const total14 = days.reduce((s, d) => s + d.rev, 0);
  const maxRev = Math.max(100, ...days.map(d => d.rev));
  if (sumEl) sumEl.textContent = `14 日淨額：${fmtMoney(total14)}`;

  const W = 700, H = 148, padL = 10, padR = 10, padT = 18, padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const bw = innerW / days.length;
  const bars = days.map((d, idx) => {
    const h = Math.max(d.rev > 0 ? 4 : 1, (Math.max(0, d.rev) / maxRev) * innerH);
    const x = padL + idx * bw + bw * 0.18;
    const y = padT + innerH - h;
    const w = bw * 0.64;
    return `
      <g>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${d.rev > 0 ? 'url(#revGrad)' : '#e2e8f0'}">
          <title>${d.key}: ${fmtMoney(d.rev)}</title>
        </rect>
        ${d.rev > 0 ? `<text x="${(x + w / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" font-size="9" fill="#334155">${d.rev >= 1000 ? `${(d.rev / 1000).toFixed(1)}k` : d.rev}</text>` : ''}
        <text x="${(x + w / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="#64748b">${d.label}</text>
      </g>`;
  }).join('');
  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:460px;height:auto;display:block;">
    <defs><linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0ea5e9"/><stop offset="100%" stop-color="#0284c7"/></linearGradient></defs>
    <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="#cbd5e1" stroke-width="1"/>
    ${bars}
  </svg>`;

  if (mixEl) {
    const payTot = Math.max(1, cashSum + transferSum + creditSum);
    const pc = Math.max(0, Math.round((cashSum / payTot) * 100));
    const pt = Math.max(0, Math.round((transferSum / payTot) * 100));
    const pk = Math.max(0, 100 - pc - pt);
    mixEl.innerHTML = `
      <div class="d-flex rounded overflow-hidden" style="height:8px;background:#e2e8f0;">
        <div style="width:${pc}%;background:#10b981;" title="現金 ${pc}%"></div>
        <div style="width:${pt}%;background:#0ea5e9;" title="轉帳 ${pt}%"></div>
        <div style="width:${pk}%;background:#f59e0b;" title="記帳 ${pk}%"></div>
      </div>
      <div class="d-flex flex-wrap justify-content-between small text-muted mt-1 tabular-nums" style="gap:8px;">
        <span><span style="color:#10b981;">●</span> 現金 ${fmtMoney(cashSum)}（${pc}%）</span>
        <span><span style="color:#0ea5e9;">●</span> 轉帳 ${fmtMoney(transferSum)}（${pt}%）</span>
        <span><span style="color:#f59e0b;">●</span> 記帳 ${fmtMoney(creditSum)}（${pk}%）</span>
      </div>`;
  }
}

if ($('export-backup-btn')) $('export-backup-btn').onclick = () => {
  const payload = {
    app: '崇元福利社智慧核',
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    products,
    suppliers,
    batches,
    sales,
    adjustments,
    terminals,
    dailyCloses: [...dailyCloses.entries()].map(([k, v]) => ({ id: k, ...v }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `fycd-backup-${getTaipeiDateISO()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast('success', '已匯出完整 JSON 備份檔');
};

// ---------------- 管理員預先指派帳號（Email 白名單免待審 · 支援一人多角與個人細項權限） ----------------
if ($('preassign-form')) {
  const preForm = $('preassign-form');
  preForm.querySelectorAll('input[name="pre-roles"]').forEach(chk => {
    chk.addEventListener('change', () => {
      const checked = [...preForm.querySelectorAll('input[name="pre-roles"]:checked')];
      if (!checked.length) {
        chk.checked = true;
        showToast('warning', '請至少勾選一個指派角色');
      }
      chk.closest('.role-pill-toggle')?.classList.toggle('is-active', chk.checked);
    });
  });
  preForm.querySelectorAll('input[name="pre-perms"]').forEach(chk => {
    chk.addEventListener('change', () => {
      chk.closest('.extra-perm-pill')?.classList.toggle('is-active', chk.checked);
    });
  });

  preForm.onsubmit = async e => {
    e.preventDefault();
    if (!currentUser || !getEffectiveAccess().isAdmin) {
      return showToast('error', '僅管理員可預先指派帳號');
    }
    const emailLower = ($('pre-email').value || '').trim().toLowerCase();
    const displayName = ($('pre-name').value || '').trim().slice(0, 100);
    const pickedRoles = [...preForm.querySelectorAll('input[name="pre-roles"]:checked')].map(c => c.value);
    const { role, roles } = normalizeRoles(pickedRoles, 'pos');
    const rawPerms = {};
    preForm.querySelectorAll('input[name="pre-perms"]:checked').forEach(c => { rawPerms[c.value] = true; });
    const permissions = sanitizeUserPermissions(rawPerms);
    const hasPerms = Object.keys(permissions).length > 0;
    const terminalId = $('pre-terminal').value || 'POS-1';
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(emailLower)) {
      return showToast('error', '請輸入有效的 Google 信箱格式');
    }
    const now = new Date().toISOString();
    try {
      // 若該信箱先前已登入過（例如已在待審核或一般清單中），直接核准並套用指派角色、多角色與細項權限
      const existingUser = usersList.find(u => (u.email || '').trim().toLowerCase() === emailLower);
      if (existingUser) {
        await updateDoc(doc(db, 'users', existingUser.id), {
          ...(displayName ? { displayName } : {}),
          role,
          roles,
          permissions,
          terminalId,
          status: 'approved',
          active: true,
          updatedAt: serverTimestamp()
        });
        const stalePre = preassignedList.find(p => p.id === emailLower);
        if (stalePre) {
          try { await deleteDoc(doc(db, 'preassigned_users', emailLower)); } catch {}
        }
        $('pre-email').value = '';
        $('pre-name').value = '';
        showToast('success', `${emailLower} 先前已登入過，已直接核准開通並套用角色！`);
        return;
      }

      const existingPre = preassignedList.find(p => p.id === emailLower);
      if (existingPre) {
        await updateDoc(doc(db, 'preassigned_users', emailLower), {
          ...(displayName ? { displayName } : {}),
          role,
          roles,
          ...(hasPerms ? { permissions } : ('permissions' in existingPre ? { permissions: {} } : {})),
          terminalId,
          updatedAt: serverTimestamp()
        });
        showToast('success', `已更新 ${emailLower} 的預先指派設定`);
      } else {
        await setDoc(doc(db, 'preassigned_users', emailLower), {
          email: emailLower,
          ...(displayName ? { displayName } : {}),
          role,
          roles,
          ...(hasPerms ? { permissions } : {}),
          terminalId,
          assignedBy: currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        showToast('success', `已預先指派 ${emailLower}（${roles.map(r => ROLE_LABEL[r]?.text || r).join(' + ')}）！首次登入即自動開通`);
      }
      $('pre-email').value = '';
      $('pre-name').value = '';
    } catch (err) {
      showToast('error', '預先指派失敗：' + (err?.message || err));
    }
  };
}

// 初始化 PWA 安裝與版本自動更新偵測
initPWA({ isCartEmpty: () => !Array.isArray(cart) || cart.length === 0 });
