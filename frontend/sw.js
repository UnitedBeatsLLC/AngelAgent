// AngelAgent PWA service worker: app-shell cache, network-first for API,
// plus Web Push (approval interrupts) with click-through to the app.
//
// STORAGE RESILIENCE (2026-12-17): every Cache Storage touch in this file is
// failure-proofed. In a storage-blocked browser context (per-site site-data
// block, strict tracking prevention), caches.open() REJECTS with "Access to
// storage is not allowed from this context" — and an install/activate
// waitUntil that rejects means the new worker NEVER activates, so the client
// stays pinned to whatever ancient worker it already has, serving a stale
// shell forever (found live: the owner's Edge, stuck on a pre-shim build
// while v10 sat uninstalled). Install and activate must therefore complete
// even when every cache operation fails: the worker activates cache-less
// and the fetch handler degrades to plain network. Caching is an
// optimization; activation is the lifeline.
const CACHE = "angelagent-v56"; // v56: session menu width fix (clear the header menu right:0 pull) // // v55: session list "..." menu (rename + delete) and tenant provider keys (BYOK) // // v54: .linklike specificity fix (hero sign-in + duplicate-tenant link render as true text links across classic + Prism) and Admin #tenantProvider replaces retired proxygw option with local (ollama) // v53: artifacts/canvas panel (parity S2 v1 - artifact.create/read agent tools + workspace panel) // v52: landing claim softening (guarantee + white-label "available by scope") and sign-in demoted to a text link under the trial CTA // v21: primary buttons actually fill (specificity fix vs the base button rule) // v20: claim copy button ticks only on a successful clipboard write // v19: UX phase 2 (Admin grouped + Billing first, one primary per view, session search, claim steps) // v18: claim restore survives the URL strip (session pointer in sessionStorage) // v17: mode switch removed (all features always shown), tenant context bar, claim panel survives reload in-tab // v15: claim panel re-asserts its view at render (cold-landing fix) // v14: tenant sign-in token (claim panel + Admin>Billing) // v13: duplicate-tenant 409 routes to sign-in/claim // v12: signup clarity pass (form-first, step headers, focus layout) // v12: signup clarity pass (form-first, step headers, focus layout) // v11: storage-resilient install/activate // v10: network-first shell + skipWaiting // v6: front door (landing/topbar/sign-in) shell // v5: offline fallback fixed (v4 could resolve undefined into respondWith); v4 was network-first shell (v3 cache-first froze stale app.js forever)
const SHELL = [
	"./",
	"./index.html",
	"./styles.css",
	"./app.js",
"./scroll_physics.js",
	"./manifest.webmanifest",
];
self.addEventListener("install", (e) =>
	e.waitUntil(
		caches
			.open(CACHE)
			.then((c) => c.addAll(SHELL))
			.catch(() => {
				/* cache unavailable (storage blocked): install anyway */
			})
			.then(() => self.skipWaiting()),
	),
);
self.addEventListener("activate", (e) =>
	e.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
				),
			)
			.catch(() => {
				/* cache unavailable: nothing to clean, still claim clients */
			})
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
				// on it and the navigation dies as a network error. Cache
				// Storage itself may be blocked: a throw here must still
				// resolve to a Response, never reject respondWith.
				try {
					const cached = await caches.match(e.request, {
						ignoreSearch: true,
					});
					return cached || Response.error();
				} catch {
					return Response.error();
				}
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
