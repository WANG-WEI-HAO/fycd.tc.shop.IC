// 崇元福利社智慧核 — 前端 History API 路由管理（支援深層連結、上一頁／下一頁與權限導向）

export const VALID_ADMIN_TABS = ['overview', 'products', 'purchases', 'sales', 'inventory', 'staff'];

const TAB_TITLE = {
  overview: '營運總覽',
  products: '產品管理',
  purchases: '進貨管理',
  sales: '銷售紀錄',
  inventory: '盤點與異動',
  staff: '人員與機台'
};

/**
 * 解析網址路徑（並相容舊版 #pos / #admin hash），回傳 { page, tab, fromHash }
 */
export function parseRoute(pathname = window.location.pathname, hash = window.location.hash) {
  const cleanHash = String(hash || '').replace(/^#\/?/, '').trim().toLowerCase();
  const cleanPath = String(pathname || '/').replace(/\/+$/, '') || '/';

  // 相容舊版 hash 捷徑（#pos / #admin / #admin/products）
  if (cleanHash === 'pos') return { page: 'pos', tab: 'overview', fromHash: true };
  if (cleanHash === 'admin') return { page: 'admin', tab: 'overview', fromHash: true };
  if (cleanHash.startsWith('admin/')) {
    const t = cleanHash.slice(6);
    if (VALID_ADMIN_TABS.includes(t)) return { page: 'admin', tab: t, fromHash: true };
  }

  // 標準路徑路由
  if (cleanPath === '/' || cleanPath === '/index.html' || cleanPath === '/pos') {
    return { page: 'pos', tab: 'overview', fromHash: false };
  }
  if (cleanPath === '/admin') {
    return { page: 'admin', tab: 'overview', fromHash: false };
  }
  if (cleanPath.startsWith('/admin/')) {
    const seg = cleanPath.slice(7).split('/')[0].toLowerCase();
    return {
      page: 'admin',
      tab: VALID_ADMIN_TABS.includes(seg) ? seg : 'overview',
      fromHash: false
    };
  }
  // 未知路徑預設導回 POS 收銀台
  return { page: 'pos', tab: 'overview', fromHash: false, unknown: true };
}

/**
 * 依據 page / tab 產生標準 URL 路徑
 */
export function buildPath(page, tab = 'overview') {
  if (page === 'admin') {
    const safeTab = VALID_ADMIN_TABS.includes(tab) ? tab : 'overview';
    return `/admin/${safeTab}`;
  }
  return '/pos';
}

/**
 * 依據目前路由更新瀏覽器分頁標題
 */
export function updateDocumentTitle(page, tab = 'overview') {
  if (page === 'admin') {
    const label = TAB_TITLE[tab] || '進銷存管理';
    document.title = `${label}｜崇元福利社智慧核`;
  } else {
    document.title = 'POS 收銀台｜崇元福利社智慧核';
  }
}

/**
 * 寫入或替換瀏覽器歷史紀錄（僅在網址真的改變時執行）
 */
export function syncRouteUrl(page, tab = 'overview', { replace = false } = {}) {
  const nextPath = buildPath(page, tab);
  const current = window.location.pathname + window.location.hash;
  if (current === nextPath) {
    updateDocumentTitle(page, tab);
    return;
  }
  try {
    if (replace) {
      window.history.replaceState({ page, tab }, '', nextPath);
    } else {
      window.history.pushState({ page, tab }, '', nextPath);
    }
  } catch {
    // 某些受限環境忽略 history API 錯誤
  }
  updateDocumentTitle(page, tab);
}

/**
 * 綁定瀏覽器上一頁／下一頁監聽
 */
export function onRouteChange(handler) {
  window.addEventListener('popstate', () => {
    handler(parseRoute());
  });
  window.addEventListener('hashchange', () => {
    const r = parseRoute();
    if (r.fromHash) handler(r);
  });
}
