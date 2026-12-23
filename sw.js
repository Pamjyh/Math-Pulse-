// ============================================================================
// MathFlow ป.4-6 — v3.3 Service Worker (Instant App Shell SWR Cache)
// ============================================================================
const SW_CACHE = 'mathflow-shell-v4.3';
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
  './js/api.js?v=4.3',
  './js/icons.js?v=3.3',
  './js/csv-utils.js?v=2.4',
  './js/qinfo-export.js?v=3.4',
  './js/grading-trail.js?v=3.6',
  './js/rapid-grader.js?v=4.1',
  './js/card-export.js?v=3.3',
  './js/daily.js?v=3.3',
  './js/exams.js?v=4.3',
  './js/scan.js?v=3.7',
  './js/reports.js?v=3.3',
  './js/teacher.js?v=3.6',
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
