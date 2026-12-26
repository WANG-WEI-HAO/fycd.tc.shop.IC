const APP_VERSION = '1.34.6';
const CACHE_NAME = `fycd-smartcore-v${APP_VERSION}`;
const UNIVER_CACHE_NAME = 'fycd-univer-vendor-1_7_0';
const STATIC_ASSETS = [
  '/css/choices.css?v=1.34.6',
  '/js/choices.js?v=1.34.6',
  '/',
  '/index.html',
  '/labels.html',
  '/guide.html',
  '/manifest.json',
  '/css/app.css?v=1.34.6',
  '/css/labels.css?v=1.34.6',
  '/js/app.js?v=1.34.6',
  '/js/config.js?v=1.34.6',
  '/js/firebase.js?v=1.34.6',
  '/js/utils.js?v=1.34.6',
  '/js/pwa.js?v=1.34.6',
  '/js/router.js?v=1.34.6',
  '/js/numpad.js?v=1.34.6',
  '/js/receipt.js?v=1.34.6',
  '/js/labels/barcode-engine.js?v=1.34.6',
  '/js/labels/btw-parser.js?v=1.34.6',
  '/js/labels/docx-parser.js?v=1.34.6',
  '/js/labels/docx-export.js?v=1.34.6',
  '/js/office-export.js?v=1.34.6',
  '/js/office-touch.js?v=1.34.6',
  '/js/collab-engine.js?v=1.34.6',
  '/js/labels/tspl-webusb.js?v=1.34.6',
  '/js/labels/labels-app.js?v=1.34.6',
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
        keys.filter(key => key !== CACHE_NAME && key !== UNIVER_CACHE_NAME).map(key => caches.delete(key))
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

  // Always fetch version.json and emergency reset.html directly from network without caching
  if (url.pathname.endsWith('/version.json') || url.pathname === '/version.json' || url.pathname === '/reset.html') {
    event.respondWith(fetch(req, { cache: 'no-store' }));
    return;
  }

  // Immutable self-hosted Univer v1.7.0 bundles: cache-first in dedicated cache so routine releases never re-download ~15 MB
  if (url.pathname.startsWith('/vendor/univer/')) {
    event.respondWith(
      caches.open(UNIVER_CACHE_NAME).then(cache =>
        cache.match(req).then(cached =>
          cached ||
          fetch(req).then(res => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
        )
      )
    );
    return;
  }

  const isNavigate = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/';
  const isAppShell =
    isNavigate ||
    url.pathname.endsWith('.json') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js');

  if (isAppShell) {
    // Network-first with ETag revalidation (cache: 'no-cache') so updates land immediately, with safe offline fallback
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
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
            // Route-aware offline fallback for navigation requests (never for JS/CSS!)
            if (isNavigate) {
              if (url.pathname === '/labels' || url.pathname.startsWith('/labels/') || url.pathname === '/labels.html') {
                return caches.match('/labels.html');
              }
              if (url.pathname === '/sheets' || url.pathname.startsWith('/sheets/') || url.pathname === '/sheets.html') {
                return caches.match('/sheets.html');
              }
              if (url.pathname === '/docs' || url.pathname.startsWith('/docs/') || url.pathname === '/docs.html') {
                return caches.match('/docs.html');
              }
              if (url.pathname === '/guide.html') {
                return caches.match('/guide.html');
              }
              return caches.match('/index.html');
            }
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
