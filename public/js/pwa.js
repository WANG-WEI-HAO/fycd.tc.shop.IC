// PWA 安裝提示、Service Worker 註冊與版本更新通知（絕不自動觸發重整迴圈）
import { APP_VERSION } from './config.js?v=1.6.11';
import { $, compareSemVer } from './utils.js?v=1.6.11';

export function initPWA() {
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

  const showUpdateBanner = newVersion => {
    if (swRefreshing) return;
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
        showUpdateBanner(data.version);
      }
    } catch {}
  };

  // 延後 2 秒再檢查遠端版本，避免影響啟動畫面速度
  setTimeout(checkRemoteVersion, 2000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkRemoteVersion();
  });
  setInterval(checkRemoteVersion, 10 * 60 * 1000);

  if ('serviceWorker' in navigator) {
    const hadSWController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // 首次安裝 SW 不顯示提示；更新時改由使用者點擊更新橫幅，絕不自動重整
      if (!hadSWController || swRefreshing) return;
      showUpdateBanner('');
    });

    navigator.serviceWorker.register('service-worker.js').then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
      setInterval(() => { reg.update().catch(() => {}); }, 10 * 60 * 1000);
    }).catch(() => {});
  }
}
