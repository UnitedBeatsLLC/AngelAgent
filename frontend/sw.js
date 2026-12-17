// AngelAgent PWA service worker: app-shell cache, network-first for API,
// plus Web Push (approval interrupts) with click-through to the app.
const CACHE = "angelagent-v10"; // v6: front door (landing/topbar/sign-in) shell // v5: offline fallback fixed (v4 could resolve undefined into respondWith); v4 was network-first shell (v3 cache-first froze stale app.js forever)
const SHELL = [
	"./",
	"./index.html",
	"./styles.css",
	"./app.js",
	"./manifest.webmanifest",
];
self.addEventListener("install", (e) =>
	e.waitUntil(
		caches
			.open(CACHE)
			.then((c) => c.addAll(SHELL))
			.then(() => self.skipWaiting()),
	),
);
self.addEventListener("activate", (e) =>
	e.waitUntil(
		// Drop old shell caches so only the current strategy survives activation.
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
				),
			)
			.then(() => self.clients.claim()),
	),
);
self.addEventListener("fetch", (e) => {
	// Guarded parse: a request with an unparseable URL should fall through to
	// the default network handling, never throw inside the SW event.
	let pathname = "";
	try {
		pathname = new URL(e.request.url).pathname;
	} catch {
		return;
	}
	if (pathname.startsWith("/api/")) return; // network only
	// NETWORK-FIRST for the shell: the app must update on deploy (cache-first
	// silently froze clients on old app.js — found live when a UI change never
	// appeared); the cache is the offline fallback, refreshed on every success.
	e.respondWith(
		fetch(e.request)
			.then((res) => {
				const copy = res.clone();
				caches
					.open(CACHE)
					.then((c) => c.put(e.request, copy))
					.catch(() => {});
				return res;
			})
			.catch(async () => {
				// Offline fallback. ignoreSearch: view URLs (/?view=console) must
				// match the cached shell. Never resolve undefined here -
				// respondWith throws "Failed to convert value to 'Response'"
				// on it and the navigation dies as a network error.
				const cached = await caches.match(e.request, {
					ignoreSearch: true,
				});
				return cached || Response.error();
			}),
	);
});
self.addEventListener("push", (e) => {
	let data = { title: "AngelAgent", body: "You have a new notification." };
	try {
		data = { ...data, ...e.data.json() };
	} catch {
		try {
			data.body = e.data.text();
		} catch {
			/* keep default */
		}
	}
	e.waitUntil(
		self.registration.showNotification(data.title, {
			body: data.body,
			icon: undefined,
			data: { url: data.url || "/" },
		}),
	);
});
self.addEventListener("notificationclick", (e) => {
	e.notification.close();
	const url = e.notification.data?.url || "/";
	e.waitUntil(
		self.clients.matchAll({ type: "window" }).then((list) => {
			for (const client of list) {
				if ("focus" in client) {
					client.navigate(url);
					return client.focus();
				}
			}
			return self.clients.openWindow(url);
		}),
	);
});
