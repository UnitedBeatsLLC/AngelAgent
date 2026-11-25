// Minimal PWA service worker: app-shell cache, network-first for API.
const CACHE = 'ironbeat-v1';
const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).pathname.startsWith('/api/')) return; // network only
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
