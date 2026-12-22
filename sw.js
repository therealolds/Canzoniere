// Simple offline cache for the songbook. Bump CACHE when app files change.
const CACHE = 'canzoniere-v39';
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './src/style.css',
  './src/app.js',
  './src/chordpro.js',
  './src/tuner.js',
  './src/importer.js',
  './songs.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/mark.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Stale-while-revalidate for same-origin GETs: instant load, refresh in background.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  event.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => {
            if (res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || network;
      })
    )
  );
});
