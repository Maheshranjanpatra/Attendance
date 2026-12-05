/**
 * service-worker.js
 * Cache-first app shell. All actual attendance data lives in IndexedDB
 * (see db.js), never behind this cache, so it survives cache purges.
 * Bump CACHE_VERSION whenever any shell file changes to force an update.
 *
 * Update lifecycle (user-controlled):
 *  1. New SW installs and precaches SHELL_FILES (stays in "waiting")
 *  2. Page shows "Update available"
 *  3. User taps Update → page posts { type: 'SKIP_WAITING' }
 *  4. This SW activates, claims clients; page reloads on controllerchange
 */
importScripts('./js/config.js');
const CACHE_VERSION = `myattendance-v${APP_CONFIG.version}`;
const SHELL_FILES = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/install.js',
  './js/config.js',
  './js/icons.js',
  './js/engine.js',
  './js/db.js',
  './js/app.js',
  './js/screenshot-import.js',
  './js/ui.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  // Do NOT call skipWaiting() here — wait for the user to accept the update.
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      cache.addAll(SHELL_FILES.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('myattendance-') && k !== CACHE_VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Cache-first, falling back to network, falling back to the cached shell
// page for navigations (so a fresh install still opens offline once cached).
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.open(CACHE_VERSION).then((cache) => cache.match(event.request)).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => {
          if (event.request.mode === 'navigate') {
            return caches.open(CACHE_VERSION).then((cache) => cache.match('./index.html'));
          }
        });
    })
  );
});
