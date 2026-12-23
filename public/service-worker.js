const APP_VERSION = '1.11.0';
const CACHE_NAME = `fycd-smartcore-v${APP_VERSION}`;
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/labels.html',
  '/guide.html',
  '/manifest.json',
  '/css/app.css?v=1.11.0',
  '/css/labels.css?v=1.11.0',
  '/js/app.js?v=1.11.0',
  '/js/config.js?v=1.11.0',
  '/js/firebase.js?v=1.11.0',
  '/js/utils.js?v=1.11.0',
  '/js/pwa.js?v=1.11.0',
  '/js/router.js?v=1.11.0',
  '/js/numpad.js?v=1.11.0',
  '/js/labels/barcode-engine.js?v=1.11.0',
  '/js/labels/btw-parser.js?v=1.11.0',
  '/js/labels/tspl-webusb.js?v=1.11.0',
  '/js/labels/labels-app.js?v=1.11.0',
  '/icons/icon-192.png?v=3',
  '/icons/icon-512.png?v=3'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Skip cross-origin requests (Firebase Auth/Firestore, CDNs)
  if (url.origin !== self.location.origin) return;

  // Always fetch version.json directly from network without caching
  if (url.pathname.endsWith('/version.json') || url.pathname === '/version.json') {
    event.respondWith(fetch(req, { cache: 'no-store' }));
    return;
  }

  const isNavigate = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/';
  const isAppShell =
    isNavigate ||
    url.pathname.endsWith('.json') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js');

  if (isAppShell) {
    // Network-first so updates land immediately, with safe offline fallback
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then(m => {
            if (m) return m;
            // Only fall back to index.html for navigation requests (never for JS/CSS!)
            if (isNavigate) return caches.match('/index.html');
            return new Response('Offline', { status: 503, statusText: 'Offline' });
          })
        )
    );
    return;
  }

  // Cache-first for icons and static same-origin assets
  event.respondWith(
    caches.match(req).then(cached =>
      cached ||
      fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      })
    )
  );
});
