// PWA 安裝提示、Service Worker 註冊與版本更新通知（絕不自動觸發重整迴圈）
import { APP_VERSION } from './config.js?v=1.34.2';
import { $, compareSemVer } from './utils.js?v=1.34.2';

let navBarTimer = null;

function ensureNavProgressBar() {
  if (typeof document === 'undefined') return null;
  if (!document.getElementById('fycd-nav-anim-style')) {
    const st = document.createElement('style');
    st.id = 'fycd-nav-anim-style';
    st.textContent = `
      #fycd-nav-progress {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 3px;
        z-index: 99999;
        pointer-events: none;
        opacity: 0;
        transform-origin: left center;
        transform: scaleX(0);
        background: linear-gradient(90deg, #38bdf8 0%, #72efdd 55%, #10b981 100%);
        box-shadow: 0 0 10px rgba(114, 239, 221, 0.75), 0 0 4px rgba(56, 189, 248, 0.6);
        transition: transform 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease;
      }
      #fycd-nav-progress.is-active {
        opacity: 1;
      }
      @media print {
        #fycd-nav-progress { display: none !important; }
      }
      @media (prefers-reduced-motion: reduce) {
        #fycd-nav-progress { transition: opacity 0.12s linear !important; }
      }
    `;
    document.head.appendChild(st);
  }
  let bar = document.getElementById('fycd-nav-progress');
  if (!bar && document.body) {
    bar = document.createElement('div');
    bar.id = 'fycd-nav-progress';
    bar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bar);
  }
  return bar;
}

export function startNavProgress() {
  const bar = ensureNavProgressBar();
  if (!bar) return;
  if (navBarTimer) { clearTimeout(navBarTimer); navBarTimer = null; }
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(0.14)';
  bar.classList.add('is-active');
  void bar.offsetWidth;
  bar.style.transition = 'transform 1.6s cubic-bezier(0.12, 0.8, 0.24, 0.98), opacity 0.2s ease';
  bar.style.transform = 'scaleX(0.84)';
}

export function finishNavProgress() {
  const bar = ensureNavProgressBar();
  if (!bar) return;
  if (navBarTimer) { clearTimeout(navBarTimer); navBarTimer = null; }
  bar.classList.add('is-active');
  bar.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease';
  bar.style.transform = 'scaleX(1)';
  navBarTimer = setTimeout(() => {
    bar.classList.remove('is-active');
    navBarTimer = setTimeout(() => {
      bar.style.transition = 'none';
      bar.style.transform = 'scaleX(0)';
    }, 240);
  }, 160);
}

export function triggerViewEnter(el) {
  if (!el) return;
  el.classList.remove('fycd-view-enter');
  void el.offsetWidth;
  el.classList.add('fycd-view-enter');
  el.addEventListener('animationend', () => {
    el.classList.remove('fycd-view-enter');
  }, { once: true });
}

function initNavTransitions() {
  if (typeof document === 'undefined' || document.documentElement.dataset.navAnimBound) return;
  document.documentElement.dataset.navAnimBound = '1';
  const bar = ensureNavProgressBar();
  if (bar) {
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(0.38)';
    bar.classList.add('is-active');
    requestAnimationFrame(() => finishNavProgress());
  }
  window.addEventListener('pageshow', () => finishNavProgress());

  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    if (a.hasAttribute('data-page') || a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
    const rawHref = a.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) return;
    try {
      const url = new URL(a.href, window.location.origin);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      startNavProgress();
    } catch {}
  });
}

export function initPWA() {
  initNavTransitions();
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
        await Promise.all(keys.filter(k => k !== 'fycd-univer-vendor-1_7_0').map(k => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.update().catch(() => {})));
      }
      await fetch(window.location.href, { cache: 'reload' }).catch(() => {});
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
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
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

    navigator.serviceWorker.register('/service-worker.js').then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
      setInterval(() => { reg.update().catch(() => {}); }, 10 * 60 * 1000);
    }).catch(() => {});
  }
}
