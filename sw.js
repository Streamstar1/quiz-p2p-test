// Offline-Cache: Nach dem ersten Laden mit Internet funktioniert die Seite ohne Internet.
// Bei Änderungen an den Dateien VERSION erhöhen.
const VERSION = 'qa-p2p-v2';
const FILES = ['./', './index.html', './style.css', './app.js', './codec.js', './vendor/qrcode.js', './vendor/jsQR.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      if (e.request.mode === 'navigate') return caches.match('./index.html');
      return fetch(e.request);
    })
  );
});
