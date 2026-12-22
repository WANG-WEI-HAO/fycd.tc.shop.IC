// PWA 安裝提示、Service Worker 註冊與版本自動更新偵測
import { APP_VERSION } from './config.js';
import { $, compareSemVer } from './utils.js';

const AUTO_RELOAD_GUARD_KEY = 'fycd_auto_reload_guard_v1';

export function initPWA({ isCartEmpty }) {
  // PWA 安裝提示
  let deferredInstallPrompt = null;
  const installBtn = $('pwa-install-btn');
  const mobileInstallBtn = $('mobile-pwa-install-btn');
  const handleInstallClick = async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => {});
    deferredInstallPrompt = null;
    if (installBtn) installBtn.classList.add('hidden');
    if (mobileInstallBtn) mobileInstallBtn.classList.add('hidden');
  };
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) installBtn.classList.remove('hidden');
    if (mobileInstallBtn) mobileInstallBtn.classList.remove('hidden');
  });
  if (installBtn) installBtn.addEventListener('click', handleInstallClick);
  if (mobileInstallBtn) mobileInstallBtn.addEventListener('click', handleInstallClick);
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installBtn) installBtn.classList.add('hidden');
    if (mobileInstallBtn) mobileInstallBtn.classList.add('hidden');
  });

  // 支援 PWA Shortcut (#pos / #admin)
  if (window.location.hash === '#admin') {
    const adminNav = document.querySelector('[data-page="admin"]');
    if (adminNav) adminNav.click();
  }

  document.querySelectorAll('[data-app-version-label]').forEach(el => {
    el.textContent = `v${APP_VERSION}`;
  });

  const pageLoadedAt = Date.now();
  let swRefreshing = false;

  const clearCachesAndReload = async () => {
    if (swRefreshing) return;
    swRefreshing = true;
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.update().catch(() => {})));
      }
    } catch {}
    window.location.reload();
  };

  const canAutoReloadFor = key => {
    try {
      const prev = sessionStorage.getItem(AUTO_RELOAD_GUARD_KEY);
      if (prev === key) return false;
      sessionStorage.setItem(AUTO_RELOAD_GUARD_KEY, key);
      return true;
    } catch {
      return false;
    }
  };

  const handleUpdateDetected = newVersion => {
    if (swRefreshing) return;
    const guardKey = newVersion || `sw-${APP_VERSION}`;
    const isJustOpened = (Date.now() - pageLoadedAt) < 10000;
    if (isJustOpened && isCartEmpty() && canAutoReloadFor(guardKey)) {
      clearCachesAndReload();
      return;
    }
    const banner = $('pwa-update-banner');
    if (!banner) return;
    banner.textContent = newVersion
      ? `發現新版本 v${newVersion}，點擊立即更新`
      : '發現新版本，點擊立即更新';
    banner.onclick = clearCachesAndReload;
    banner.classList.remove('hidden');
  };

  const checkRemoteVersion = async () => {
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.version && compareSemVer(data.version, APP_VERSION) > 0) {
        handleUpdateDetected(data.version);
      } else {
        try { sessionStorage.removeItem(AUTO_RELOAD_GUARD_KEY); } catch {}
      }
    } catch {}
  };

  checkRemoteVersion();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkRemoteVersion();
  });
  setInterval(checkRemoteVersion, 10 * 60 * 1000);

  if ('serviceWorker' in navigator) {
    const hadSWController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // 首次安裝 SW 不重整
      if (!hadSWController || swRefreshing) return;
      handleUpdateDetected('');
    });

    navigator.serviceWorker.register('service-worker.js').then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
      setInterval(() => { reg.update().catch(() => {}); }, 10 * 60 * 1000);
    }).catch(() => {});
  }
}
