#!/usr/bin/env node
/**
 * tools/qa-audit/crud-probe.mjs — the labeled CRUD success-path round trip
 * (INTERFACE_TEST_PLAN.md §3 safety gate, executed against a THROWAWAY
 * topology). Where form-probe proves invalid submits do NOT mutate, this
 * proves valid ones DO — create, verify, delete, verify gone — through the
 * real UI code paths, with every mutation observed by the request sentry.
 *
 * TOPOLOGY (the qa-rig pattern): spawns backend/src/server.js with a fresh
 * temp ANGELAGENT_DB and empty auth token (open-dev). server.js serves the
 * REAL frontend and the API on one origin (server.js:2170 static handler), so
 * CDP drives production code against a disposable store. Production is never
 * touched and the store dies with the process.
 *
 * THE SCENARIO (memory view):
 *   1. factForm: create a fact keyed "[QA-AUDIT-TEST] crud-<ts>" — labeled,
 *      unique per run, so retries and leftovers are always attributable.
 *   2. memSearchForm: search the label — the fact must RENDER.
 *   3. removeFact on that result row (app.js:942 — the in-app cleanup path;
 *      its existence is what licenses this probe at all).
 *   4. Search again — the fact must be GONE.
 * Assertions: exactly one non-GET per mutation, 2xx each, render-after-
 * create true, render-after-delete false. The sentry names the real
 * endpoints so the report doubles as the API documentation trail.
 *
 * Usage: node tools/qa-audit/crud-probe.mjs [--port 4177] [--keep-server]
 * Exit 0 = scenario PASS; exit 1 = scenario FAIL or the probe could not run.
 *
 * LINT NOTE (no-console-except-error-js): console.log is deliberate — this
 * is a CLI reporter whose stdout IS the product (same as sibling
 * tools/qa-audit/*.mjs); documented false positive for CLI tooling.
 */
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wsEvents } from "../cdp.mjs";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const ROOT = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const PORT = arg("--port", "4177");
const BASE = `http://127.0.0.1:${PORT}`;
const LABEL = `[QA-AUDIT-TEST] crud-${Date.now()}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalIn = (c, js) =>
	c.send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true })
		.then((r) => r.result?.value);

// spawnBackend: the qa-rig topology — fresh temp store, open-dev auth. The
// ONLY process this script owns and may kill (workspace guardrails).
async function spawnBackend() {
	const dir = await mkdtemp(join(tmpdir(), "crud-probe-"));
	// PORT must be passed explicitly: server.js defaults to 4173
	// (process.env.PORT || 4173) and the probe would poll the wrong origin
	// forever — run 1 died exactly this way.
	let stderr = "";
	const child = spawn(process.execPath, [join(ROOT, "backend", "src", "server.js")], {
		env: { ...process.env, PORT, ANGELAGENT_DB: join(dir, "store.json"), ANGELAGENT_AUTH_TOKEN: "" },
		stdio: ["ignore", "ignore", "pipe"],
	});
	child.stderr.on("data", (d) => (stderr += d));
	for (let i = 0; i < 60; i++) {
		try {
			const r = await fetch(`${BASE}/`);
			if (r.ok) return { child, dir };
		} catch { /* not up yet */ }
		await sleep(250);
	}
	child.kill();
	throw new Error(`backend never became ready on ${BASE}${stderr ? ` — stderr: ${stderr.slice(0, 400)}` : ""}`);
}

function watchRequests(c) {
	const log = [];
	const apiLog = []; // ALL /api/ traffic (incl. GET) — the post-delete search audit
	const byId = new Map(); // requestId -> entry: URL matching misses redirects
	c.on("Network.requestWillBeSent", (p) => {
		const m = p.request?.method || "GET";
		const url = p.request?.url || "";
		if (url.includes("/api/")) {
			const e2 = { method: m, url, status: null, cache: null };
			apiLog.push(e2);
			byId.set(p.requestId, e2);
		}
		if (m !== "GET") {
			const entry = { method: m, url, status: null };
			log.push(entry);
			byId.set(p.requestId + "#mut", entry);
		}
	});
	c.on("Network.responseReceived", (p) => {
		const a = byId.get(p.requestId);
		if (a) { a.status = p.response.status; a.cache = p.response.headers?.["cache-control"] || p.response.headers?.["age"] || ""; }
		const b = byId.get(p.requestId + "#mut");
		if (b) b.status = p.response.status;
	});
	return {
		// settle: wait for every observed response before asserting on
		// statuses — run 6 drained while the create response was in flight
		// and read status=null from a request that had in fact returned 201.
		settle: async (ms = 4000) => {
			const end = Date.now() + ms;
			while (Date.now() < end) {
				if (log.every((e) => e.status !== null) && apiLog.every((e) => e.status !== null)) return;
				await sleep(150);
			}
		},
		drain: () => log.splice(0),
		drainApi: () => apiLog.splice(0),
	};
}

const assert = (name, ok, detail) => {
	console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
	return ok;
};

// ---- main ----
console.log(`crud-probe: label=${LABEL}`);
const { child } = await spawnBackend();
console.log(`backend up on ${BASE} (fresh temp store, open-dev)`);

let allPass = true;
try {
	const u = `${CDP}/json/new?${encodeURIComponent(BASE)}`;
	let r = await fetch(u, { method: "PUT" });
	if (!r.ok) r = await fetch(u);
	if (!r.ok) throw new Error(`cannot open probe tab (${r.status})`);
	const tab = await r.json();
	const c = await wsEvents(tab.webSocketDebuggerUrl);
	const reqs = watchRequests(c);
	for (const m of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"]) await c.send(m);

	for (let i = 0; i < 40; i++) {
		if ((await evalIn(c, `document.readyState`)) === "complete") break;
		await sleep(250);
	}
	await sleep(500);
	// OPEN-DEV TOPOLOGY AFFORDANCE (run 1 died here with zero requests): the
	// frontend's api() wrapper short-circuits CLIENT-SIDE when signed out
	// (PUBLIC_UNAUTHED gate, app.js:197-213) — an open-dev backend does not
	// bypass the frontend's own gate. Seed the token key the gate reads;
	// the throwaway open-dev backend accepts it. Scoped to this throwaway
	// origin's localStorage — no production origin is touched.
	await evalIn(c, `localStorage.setItem('angelagent-gateway-token', 'qa-probe-open-dev')`);
	await c.send("Page.navigate", { url: `${BASE}/` });
	for (let i = 0; i < 40; i++) {
		if ((await evalIn(c, `document.readyState`)) === "complete") break;
		await sleep(250);
	}
	await sleep(500);
	await evalIn(c, `document.querySelector('nav [data-view="memory"], [data-view="memory"]')?.click()`);
	await sleep(500);

	// STEP 1 — create the labeled fact through factForm.
	const created = await evalIn(c, `(() => {
		const set = (id, v) => {
			const el = document.getElementById(id);
			if (!el) return false;
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
			el.dispatchEvent(new Event('input', { bubbles: true }));
			return true;
		};
		const ok = set('factKey', ${JSON.stringify(LABEL)}) & set('factValue', 'created by tools/qa-audit/crud-probe.mjs — safe to delete') & set('factRole', 'qa-probe');
		const form = document.getElementById('factForm');
		if (!form) return 'no factForm';
		// requestSubmit() fires the REAL submit path (validation + onsubmit
		// handler) regardless of which button carries type=submit.
		form.requestSubmit ? form.requestSubmit() : form.querySelector('button')?.click();
		return ok ? 'submitted' : 'inputs missing';
	})()`);
	await sleep(1200);
	await reqs.settle();
	const mut1 = reqs.drain();
	allPass = assert("create submitted", created === "submitted", String(created)) && allPass;
	// The app's create path is a session-bootstrap POST + the memory POST
	// (run 2 observed both at 201) — assert the memory write specifically,
	// not a bare request count.
	const memPost = mut1.find((m) => /\/api\/memory/.test(m.url));
	allPass = assert("create fired (memory POST present, all 2xx)", !!memPost && mut1.every((m) => m.status >= 200 && m.status < 300), JSON.stringify(mut1)) && allPass;
	allPass = assert("memory POST returned 2xx", memPost?.status >= 200 && memPost?.status < 300, `status=${memPost?.status}`) && allPass;

	// STEP 2 — search the label; the fact must render (UI-observable truth).
	const seenAfterCreate = await evalIn(c, `(() => {
		const q = document.getElementById('memQuery');
		if (!q) return 'no memQuery';
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(q, ${JSON.stringify(LABEL)});
		q.dispatchEvent(new Event('input', { bubbles: true }));
		const f = document.getElementById('memSearchForm');
		f?.requestSubmit ? f.requestSubmit() : f?.querySelector('button')?.click();
		return 'searched';
	})()`);
	await sleep(1200);
	// Renders-check scoped to the results list (#facts), case-insensitive
	// (the list may render keys case-transformed — run 3's lesson).
	const visible1 = await evalIn(c, `(() => {
		const t = (document.getElementById('facts')?.innerText || '').toLowerCase();
		return t.includes(${JSON.stringify(LABEL.toLowerCase())}) || document.body.innerText.includes(${JSON.stringify(LABEL)});
	})()`);
	allPass = assert("fact renders after create", visible1 === true, `search=${seenAfterCreate}`) && allPass;

	// STEP 3 — delete through the in-app removeFact affordance. The button
	// lives inside the RESULT ROW carrying the label (app.js:1181); find the
	// row by label proximity, then the button inside it (multiple selector
	// candidates — the adapter-hardening lesson: never trust one selector).
	// Server truth BEFORE the click: the created fact's id is the round-trip
	// target the delete must hit (the seeded 'company' fact must NOT die).
	const beforeRows = await fetch(`${BASE}/api/memory?tenant=demo`)
		.then((r) => r.json())
		.catch(() => []);
	const expectedId = beforeRows.find((f) => f.key === LABEL)?.id || "?";
	const deleted = await evalIn(c, `(() => {
		// The remove affordance is an exact DOM contract (app.js:1175-1184):
		// one "×" button per fact li, title "Remove this fact from the tenant
		// memory". The button MUST be bound to the probe fact's row by label —
		// no sole-candidate fallback: the demo tenant seeds a 'company' fact on
		// boot (tenant.js seedDemoTenant), so a fallback once deleted THAT row
		// and the probe passed on someone else's round trip (false green,
		// 2026-12-09). A miss is a FAIL, never a best-effort click.
		const needle = ${JSON.stringify(LABEL.toLowerCase())};
		const cands = Array.from(document.querySelectorAll('button[title*="Remove this fact"]'));
		const hit = cands.find((b) => ((b.closest('li') || b.parentElement).innerText || '').toLowerCase().includes(needle));
		if (hit) { hit.click(); return 'clicked: ' + (hit.title || hit.innerText) + ' (candidates=' + cands.length + ')'; }
		const li = Array.from(document.querySelectorAll('li')).find((el) => el.innerText.toLowerCase().includes(needle));
		return 'no remove button bound to the probe fact (title-candidates=' + cands.length + ', label-row=' + (li ? 1 : 0) + ', row-text=' + (li ? li.innerText.slice(0, 60).replace(/\\s+/g, ' ') : 'none') + ')';
	})()`);
	await sleep(1200);
	await reqs.settle();
	const mut2 = reqs.drain();
	allPass = assert("delete clicked", deleted.startsWith("clicked"), deleted) && allPass;
	allPass = assert("exactly one delete request", mut2.length === 1, JSON.stringify(mut2)) && allPass;
	allPass = assert("delete returned 2xx", mut2[0]?.status >= 200 && mut2[0]?.status < 300, `status=${mut2[0]?.status}`) && allPass;
	const deletedId = (mut2[0]?.url || "").match(/memory\/([\w-]+)/)?.[1] || "?";
	// ID ROUND TRIP: the deleted id must be the CREATED fact's id (server
	// truth captured before the click) — the invariant the 2026-12-09 false
	// green violated (it deleted the demo seed fact instead).
	allPass = assert("deleted the created fact (id round trip)", deletedId === expectedId, `deleted=${deletedId} created=${expectedId}`) && allPass;

	// STEP 4 — search again; the fact must be GONE. Scope the check to the
	// RESULTS LIST (#facts) and the remove-button count: run 4's body-wide
	// includes matched the search-mode ECHO line (the query rendered as a
	// label — app.js:1190), not a surviving row. Case-insensitive, because
	// the list may render keys case-transformed (run 3's lesson).
	await evalIn(c, `(() => {
		const q = document.getElementById('memQuery');
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(q, ${JSON.stringify(LABEL)});
		q.dispatchEvent(new Event('input', { bubbles: true }));
		const f = document.getElementById('memSearchForm');
		f?.requestSubmit ? f.requestSubmit() : f?.querySelector('button')?.click();
	})()`);
	await sleep(2500); // generous render settle for the final verdict
	const gone = await evalIn(c, `(() => {
		const needle = ${JSON.stringify(LABEL.toLowerCase())};
		const facts = (document.getElementById('facts')?.innerText || '').toLowerCase();
		// Count only rows INSIDE #facts (the results list). A body-wide scan
		// also matches the search-mode ECHO line, which legitimately renders
		// the query as a label (app.js:1190) — run 5's labelRows=1 was that
		// echo, with factsHas=false and removeButtons=0 proving the fact gone.
		const rows = Array.from(document.querySelectorAll('#facts li')).filter((el) => el.innerText.toLowerCase().includes(needle)).length;
		const btns = document.querySelectorAll('button[title*="Remove this fact"]').length;
		const strays = Array.from(document.querySelectorAll('li')).filter((el) => !el.closest('#facts') && el.innerText.toLowerCase().includes(needle))
			.map((el) => ({ where: el.parentElement?.id || el.parentElement?.className || 'anon', text: el.innerText.slice(0, 50).replace(/\\s+/g, ' ') }));
		// Disambiguate the #memResults stray: a search-mode ECHO line (query
		// rendered as a label — app.js:1190) is cosmetic; a RESULT row carrying
		// the fact's VALUE would mean search returned a deleted fact.
		const mr = document.getElementById('memResults');
		return {
			factsHas: facts.includes(needle), labelRows: rows, removeButtons: btns, strays,
			memResultsText: (mr?.innerText || '').slice(0, 240).replace(/\\s+/g, ' '),
			memResultsRows: (mr?.querySelectorAll('li') || []).length,
		};
	})()`);
	// SERVER TRUTH: the facts endpoint decides whether the delete took effect.
	// A stale UI render is a tool/UX note; a fact still in the store after a
	// 200 DELETE is a product bug and must fail the probe.
	const server = await fetch(`${BASE}/api/memory?tenant=demo`).then((r) => r.json()).catch((e) => ({ error: String(e) }));
	const serverHas = JSON.stringify(server).toLowerCase().includes(LABEL.toLowerCase());
	// SEARCH-PATH TRUTH: fetch the search endpoint DIRECTLY from node (bypasses
	// any browser HTTP cache). If the server itself still scores the deleted
	// fact, the search read path is stale vs the store (product bug); if clean,
	// the stale UI row is browser replay of the pre-delete GET (cache headers).
	const srvSearch = await fetch(`${BASE}/api/memory/search?q=${encodeURIComponent(LABEL)}&tenant=demo`).then((r) => r.json()).catch((e) => ({ error: String(e) }));
	const serverSearchHas = JSON.stringify(srvSearch).toLowerCase().includes(LABEL.toLowerCase());
	// Did a FRESH search request actually fire after the delete? If none did,
	// #memResults is a stale client render (the form dedups or never re-queried);
	// if one fired 2xx and still scored the deleted fact, the search path has
	// its own staleness — a product bug worth reporting.
	await reqs.settle();
	const postApi = reqs.drainApi().map((m) => `${m.method} ${m.url.replace(BASE, '')} -> ${m.status}${m.cache ? ` [${m.cache}]` : ''}`);
	const freshSearch = postApi.some((s) => /search/i.test(s));
	// Gone-check predicate: the PROBE fact must be absent everywhere. The
	// seeded 'company' fact legitimately keeps its own remove button —
	// demanding removeButtons===0 would flag its presence as failure.
	allPass = assert("fact gone after delete (UI + server + search)", gone.factsHas === false && gone.labelRows === 0 && !serverHas && !serverSearchHas, JSON.stringify({ ...gone, serverHas, serverSearchHas, postApi })) && allPass;
	if (gone.strays.length || gone.memResultsText.toLowerCase().includes(LABEL.toLowerCase()))
		console.log(`  WARN  strays outside #facts: ${JSON.stringify(gone.strays)} | fresh-search-after-delete=${freshSearch} | serverSearchHas=${serverSearchHas} | #memResults now: "${gone.memResultsText}"`);
	// The surviving search hit identifies itself: searchFacts spreads the full
	// fact ({...f, score}) — id + role tell whether this is a double-write
	// (same create, two rows; delete removed one) or a failed delete.
	console.log(`  INFO  srvSearch=${JSON.stringify(srvSearch).slice(0, 500)}`);
	// Double-write forensics: list rows per role and the ids each surface
	// shows. One POST must mint exactly ONE row — any second id proves the
	// handler chain writes twice (role '*' + body role).
	const [byStar, byProbe] = await Promise.all([
		fetch(`${BASE}/api/memory?tenant=demo&role=*`).then((r) => r.json()).catch(() => []),
		fetch(`${BASE}/api/memory?tenant=demo&role=qa-probe`).then((r) => r.json()).catch(() => []),
	]);
	console.log(`  INFO  rows role=*: ${JSON.stringify(byStar.map((f) => f.id))} | role=qa-probe: ${JSON.stringify(byProbe.map((f) => f.id))} | deleted=${deletedId}`);

	console.log(`\nmutation endpoints observed: ${[...mut1, ...mut2].map((m) => `${m.method} ${m.url.replace(BASE, "")} -> ${m.status}`).join(" | ")}`);
	console.log(`RESULT: ${allPass ? "PASS" : "FAIL"}  (${LABEL})`);
	c.close();
} finally {
	if (!argv.includes("--keep-server")) child.kill();
}

process.exit(allPass ? 0 : 1);
