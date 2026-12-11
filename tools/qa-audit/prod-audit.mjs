#!/usr/bin/env node
/**
 * tools/qa-audit/prod-audit.mjs — Phase 1-3 of the standing dual-agent E2E
 * audit directive: a zero-shortcut browser sweep of the deployed site with
 * persistent CDP telemetry listeners (Runtime / Log / Network / Page).
 *
 * WHY THIS SHAPE (2026-12-08): the directive names CDP :9222 on the user's
 * default-profile Edge, but Chromium 136+ IGNORES --remote-debugging-port on
 * the default profile by design (recorded wall), and the directive forbids
 * killing/relaunching the user's browser. The only CDP-capable Edge on this
 * workstation is a throwaway-profile instance, so the tool auto-probes :9222
 * first (as instructed) and falls back to the rig's :9333 with the fallback
 * recorded in the report. Honesty over pretense: the coverage matrix says
 * which surface each result came from.
 *
 * Coverage per view: click navigation, render sanity (empty/white screen,
 * leftover skeleton loaders), lazy sections (scroll), interactive toggles
 * (tabs/accordions/details/modals, bounded), broken images/fonts, and EVERY
 * console error/warning/assert, uncaught exception, browser-level Log entry
 * (CSP/CORS/security/worker), failed request, and HTTP 4xx/5xx.
 *
 * Usage: node tools/qa-audit/prod-audit.mjs [baseUrl] [cdpPort]
 * Output: tools/qa-audit/out/audit-<ts>.json + a markdown summary on stdout.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BASE = process.argv[2] || "https://unitedbeats.net";
const OUT_DIR = join(ROOT, "tools", "qa-audit", "out");

const log = (...a) => console.log("[audit]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- CDP plumbing (same wire as tools/qa-rig/run-rig.mjs) -----------------
function cdpSession(ws) {
	let seq = 0;
	const pending = new Map();
	const events = [];
	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) {
			const { resolve: res, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			msg.error ? reject(new Error(msg.error.message)) : res(msg.result);
			return;
		}
		if (msg.method) events.push(msg);
	});
	const send = (method, params = {}) =>
		new Promise((res, reject) => {
			const id = ++seq;
			pending.set(id, { resolve: res, reject });
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send, events };
}

async function attach(wsUrl) {
	const ws = new WebSocket(wsUrl);
	await new Promise((r, j) => {
		ws.addEventListener("open", r, { once: true });
		ws.addEventListener("error", () => j(new Error("cdp ws connect failed")), { once: true });
	});
	return { ws, ...cdpSession(ws) };
}

// ---- CDP endpoint discovery: :9222 (directive primary) -> :9333 (fallback) -
async function findCdp() {
	for (const port of process.argv[3] ? [Number(process.argv[3])] : [9222, 9333]) {
		try {
			const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2500) });
			if (r.ok) return { port, version: await r.json() };
		} catch {}
	}
	return null;
}

const listTargets = async (port) =>
	(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) || [];

// ---- telemetry collection -------------------------------------------------
// Buckets are keyed per view so the report attributes each finding to the
// route/action that triggered it (the directive's "specific routes/actions").
function newBuckets() {
	return { console: [], exceptions: [], log: [], netFailed: [], httpErrors: [], other: [] };
}

// requestId -> URL correlation (added 2026-12-08): netFailed events carried
// errorText/type/requestId but NOT the URL, making failures unactionable
// (observed live: a real non-canceled failure printed as empty). requestWillBeSent
// is the only place CDP names the URL; map it here so loadingFailed can too.
const reqUrls = new Map();

function routeEvents(buckets, ev, view) {
	const at = { view, at: new Date().toISOString() };
	switch (ev.method) {
		case "Runtime.consoleAPICalled": {
			const p = ev.params;
			if (!["error", "warning", "assert"].includes(p.type)) return;
			buckets.console.push({
				...at,
				level: p.type,
				text: (p.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ").slice(0, 300),
				source: `${p.stackTrace?.callFrames?.[0]?.url || "?"}:${p.stackTrace?.callFrames?.[0]?.lineNumber ?? "?"}`,
			});
			return;
		}
		case "Runtime.exceptionThrown": {
			const d = ev.params.exceptionDetails;
			buckets.exceptions.push({
				...at,
				text: String(d.exception?.description || d.text).slice(0, 500),
				source: `${d.url || "?"}:${d.lineNumber ?? "?"}`,
			});
			return;
		}
		case "Log.entryAdded": {
			const e = ev.params.entry;
			if (e.level === "error" || e.level === "warning")
				buckets.log.push({ ...at, level: e.level, source: e.source, text: String(e.text).slice(0, 300) });
			return;
		}
		case "Network.requestWillBeSent": {
			reqUrls.set(ev.params.requestId, ev.params.request.url);
			return;
		}
		case "Network.loadingFailed": {
			const p = ev.params;
			if (p.canceled) return; // our own tab closes don't count
			buckets.netFailed.push({
				...at,
				errorText: p.errorText,
				type: p.type,
				requestId: p.requestId,
				url: (reqUrls.get(p.requestId) || "(url unknown - never saw requestWillBeSent)").slice(0, 160),
			});
			return;
		}
		case "Network.responseReceived": {
			const r = ev.params.response;
			if (r.status >= 400)
				buckets.httpErrors.push({
					...at,
					url: r.url.slice(0, 160),
					status: r.status,
					mime: r.mimeType,
					type: ev.params.type,
				});
			return;
		}
	}
}

// ---- per-view driver ------------------------------------------------------
// Runs inside the page: click the nav item, then measure render sanity.
// Every expression is error-transparent: an evaluate failure surfaces its
// exceptionDetails in the snapshot (the first run silently produced {} for
// every view - an empty snapshot must never masquerade as a clean page).
async function evalJson(session, expression) {
	const r = await session.send("Runtime.evaluate", {
		expression,
		returnByValue: true,
	});
	if (r.exceptionDetails)
		return { __error: String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300) };
	try {
		return JSON.parse(r.result?.value || "{}");
	} catch (e) {
		return { __error: `parse: ${String(e).slice(0, 120)} raw: ${String(r.result?.value).slice(0, 120)}` };
	}
}

async function clickView(session, view) {
	return evalJson(
		session,
		`(() => {
			const nav = document.querySelector('[data-view="${view}"]');
			if (!nav) return JSON.stringify({ ok: false, reason: "nav item missing" });
			nav.click();
			return JSON.stringify({ ok: true });
		})()`,
	);
}

async function snapshot(session) {
	return evalJson(
		session,
		`(() => {
			try {
				// Prefer the nav button itself. The old bare [data-view].active
				// query was ambiguous: index.html carries TWO data-view="console"
				// buttons (Console + the Approvals jump), so a first-match sample
				// can report the wrong segment (2026-12-09 audit: the signup
				// segment read activeView:"console" while the signup panel was
				// visibly loaded). Fall back only if no .nav is marked active.
				const active = document.querySelector('.nav[data-view].active')
					|| document.querySelector('[data-view].active, [data-view][aria-selected="true"]');
				const viewOf = (name) => {
					const el = document.getElementById('view-' + name);
					if (!el) return null;
					const s = getComputedStyle(el);
					return s.display !== 'none' && s.visibility !== 'hidden' && !el.classList.contains('hidden');
				};
				return JSON.stringify({
					visibleViews: [...document.querySelectorAll('[data-view]')].filter(n => {
						const s = getComputedStyle(n); return s.display !== 'none' && s.visibility !== 'hidden';
					}).map(n => n.getAttribute('data-view')),
					activeView: active ? active.getAttribute('data-view') : null,
					// panel truth (independent of nav highlight) so a desync is
					// visible in the report instead of being inferred later
					panelView: ['signup','console','automate','memory','admin'].find(viewOf) || null,
					skeletons: document.querySelectorAll('.skeleton, .loading, [class*="skeleton"]').length,
					brokenImages: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => (i.src || '').slice(0, 100)),
					bodyTextLen: (document.body.innerText || '').length,
					title: document.title,
					hash: location.hash
				});
			} catch (e) { return JSON.stringify({ __error: String(e) }); }
		})()`,
	);
}

// Poll until the nav highlight AND the view panel agree we are on `view`.
// Fixed sleeps sampled the stale console highlight on the signup segment
// (P2 nit, 2026-12-09). Never blocks forever; on timeout we still snapshot
// and stamp settled:false so the report says the click did not land.
async function awaitViewSettle(session, view, budgetMs = 4000) {
	const t0 = Date.now();
	while (Date.now() - t0 < budgetMs) {
		const s = await snapshot(session);
		if (!s.__error && s.activeView === view && s.panelView === view) {
			return { settled: true, settleWaitMs: Date.now() - t0 };
		}
		await sleep(150);
	}
	return { settled: false, settleWaitMs: Date.now() - t0 };
}

async function inspectView(session, view) {
	let settle = { settled: true, settleWaitMs: 0, note: "initial-load (no click)" };
	if (view !== "_initial_") {
		await clickView(session, view);
		settle = await awaitViewSettle(session, view);
	}
	await sleep(1800); // render + view fetches
	// scroll to trigger lazy sections
	await session.send("Runtime.evaluate", {
		expression: `window.scrollTo(0, document.body.scrollHeight)`,
	});
	await sleep(600);
	// bounded interactive toggles: tabs/accordions/details (first 6 per view)
	await session.send("Runtime.evaluate", {
		expression: `(() => {
			const els = [...document.querySelectorAll('details summary, [role="tab"], .tab-btn, button[data-toggle]')].slice(0, 6);
			els.forEach(el => { try { el.click(); } catch {} });
			return els.length;
		})()`,
		returnByValue: true,
	});
	await sleep(700);
	// render sanity snapshot (error-transparent), stamped with settle outcome
	const snap = await snapshot(session);
	return { ...snap, ...settle };
}

// ---- main -----------------------------------------------------------------
async function main() {
	const cdp = await findCdp();
	if (!cdp) {
		console.error("[audit] FAIL: no CDP endpoint on :9222 or :9333 - see report note");
		process.exit(1);
	}
	log(`CDP on :${cdp.port} (${cdp.version.Browser || "unknown"})`);
	log(`:9222 primary used: ${cdp.port === 9222 ? "yes" : "no - fallback (default-profile CDP wall)"}`);

	// One dedicated audit tab (never reuse/close user tabs).
	await fetch(`http://127.0.0.1:${cdp.port}/json/new?${encodeURIComponent(BASE)}`, { method: "PUT" });
	await sleep(2500);
	const target = (await listTargets(cdp.port))
		.filter((t) => t.type === "page" && t.url?.startsWith(BASE))
		.at(-1);
	if (!target) {
		console.error(`[audit] FAIL: no tab opened for ${BASE}`);
		process.exit(1);
	}
	const session = await attach(target.webSocketDebuggerUrl);
	const { send, events, ws } = session;

	// Telemetry ON before we touch anything (directive: listeners first).
	await send("Runtime.enable");
	await send("Log.enable");
	await send("Network.enable");
	await send("Page.enable");
	events.length = 0; // discard pre-enable noise

	const buckets = newBuckets();
	// Positive wire evidence: count healthy traffic too, so a zero-findings
	// report proves the listeners were alive (an empty bucket is not a clean
	// page unless the wire demonstrably carried traffic).
	let traffic = { responses: 0, consoleAll: 0, pageEvents: 0 };
	const routeEventsWrapped = (ev, view) => {
		if (ev.method === "Network.responseReceived") traffic.responses++;
		if (ev.method === "Runtime.consoleAPICalled") traffic.consoleAll++;
		if (ev.method.startsWith("Page.")) traffic.pageEvents++;
		routeEvents(buckets, ev, view);
	};
	const views = ["signup", "console", "automate", "memory", "admin"];
	const snapshots = {};
	// initial load already happened; attribute whatever fired to "/"
	for (const ev of events.splice(0)) routeEventsWrapped(ev, "/ (initial load)");
	await send("Page.reload", { ignoreCache: false });
	await sleep(2500);
	for (const ev of events.splice(0)) routeEventsWrapped(ev, "/ (reload)");
	snapshots["/"] = await inspectView(session, "_initial_").catch((e) => ({ __error: String(e) }));

	for (const view of views) {
		snapshots[view] = await inspectView(session, view).catch((e) => ({ __error: String(e) }));
		for (const ev of events.splice(0)) routeEventsWrapped(ev, view);
		log(`view ${view}: ${JSON.stringify(snapshots[view]).slice(0, 140)}`);
	}

	ws.close();

	const report = {
		base: BASE,
		cdpPort: cdp.port,
		primary9222: cdp.port === 9222,
		browser: cdp.version.Browser,
		at: new Date().toISOString(),
		snapshots,
		findings: buckets,
		traffic,
		counts: {
			console: buckets.console.length,
			exceptions: buckets.exceptions.length,
			log: buckets.log.length,
			netFailed: buckets.netFailed.length,
			httpErrors: buckets.httpErrors.length,
		},
	};
	mkdirSync(OUT_DIR, { recursive: true });
	const file = join(OUT_DIR, `audit-${Date.now()}.json`);
	writeFileSync(file, JSON.stringify(report, null, 2));

	// markdown summary to stdout
	console.log("\n=== BROWSER SWEEP SUMMARY ===");
	console.log(`base: ${BASE} | cdp: :${cdp.port} | report: ${file}`);
	console.log(`wire evidence: ${traffic.responses} responses, ${traffic.consoleAll} console calls, ${traffic.pageEvents} page events`);
	console.log(`console errors/warnings: ${report.counts.console}`);
	console.log(`uncaught exceptions: ${report.counts.exceptions}`);
	console.log(`browser log entries: ${report.counts.log}`);
	console.log(`failed requests: ${report.counts.netFailed}`);
	console.log(`http 4xx/5xx: ${report.counts.httpErrors}`);
	for (const [k, v] of Object.entries(buckets)) {
		for (const item of v.slice(0, 8))
			console.log(`  [${k}] ${item.view}: ${(item.text || item.errorText || item.url || "").slice(0, 110)}`);
	}
}

main().catch((e) => {
	console.error("[audit] crashed:", e);
	process.exit(1);
});
