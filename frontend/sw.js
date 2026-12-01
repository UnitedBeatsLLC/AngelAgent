// AngelAgent PWA service worker: app-shell cache, network-first for API,
// plus Web Push (approval interrupts) with click-through to the app.
const CACHE = 'angelagent-v3'; // v3: 2026-11-30 consolidated dashboard - force-refresh stale v2 shells
const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).pathname.startsWith('/api/')) return; // network only
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
self.addEventListener('push', e => {
  let data = { title: 'AngelAgent', body: 'You have a new notification.' };
  try { data = { ...data, ...e.data.json() }; } catch { try { data.body = e.data.text(); } catch { /* keep default */ } }
  e.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: undefined, data: { url: data.url || '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(list => {
    for (const client of list) { if ('focus' in client) { client.navigate(url); return client.focus(); } }
    return self.clients.openWindow(url);
  }));
});
