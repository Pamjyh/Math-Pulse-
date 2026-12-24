// ============================================================================
// MathFlow ป.4-6 — v5.8.1 Service Worker (Network-first HTML + SWR App Shell)
// ============================================================================
const SW_CACHE = 'mathflow-shell-v5.8.1';
const PRECACHE_URLS = [
  './',
  './index.html',
  './parent.html',
  './classroom.html',
  './scan.html',
  './retest-sheet.html',
  './css/styles.css?v=3.6',
  './css/scan.css?v=3.7',
  './js/config.js?v=3.3',
  './js/api.js?v=5.1',
  './js/icons.js?v=3.3',
  './js/csv-utils.js?v=2.4',
  './js/qinfo-export.js?v=4.7',
  './js/grading-trail.js?v=4.5',
  './js/rapid-grader.js?v=5.0',
  './js/card-export.js?v=3.3',
  './js/daily.js?v=3.3',
  './js/exams.js?v=5.8',
  './js/scan.js?v=5.4',
  './js/reports.js?v=3.3',
  './js/teacher.js?v=5.8',
  './js/parent.js?v=3.3',
  './js/classroom.js?v=3.3',
  './icon.svg',
  './apple-touch-icon.png',
  './manifest.json',
  './manifest-parent.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SW_CACHE).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== SW_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first for HTML pages so every device always sees the latest deployed version on a single refresh
  const isHtml = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/');
  if (isHtml) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(SW_CACHE).then((cache) => cache.put(req, clone));
        }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // Cache-first (SWR) for versioned JS/CSS/images (?v=...)
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(SW_CACHE).then((cache) => cache.put(req, clone));
        }
        return res;
      }).catch(() => cached);
      return cached || networkFetch;
    })
  );
});
