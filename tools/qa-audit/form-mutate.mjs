#!/usr/bin/env node
/**
 * tools/qa-audit/form-mutate.mjs — the labeled MUTATION round trip for the
 * remaining CRUD forms (INTERFACE_TEST_PLAN.md §3, mutation phase). Where
 * form-probe proves invalid submits do NOT mutate and crud-probe proves the
 * memory view's full round trip, this proves the OTHER forms' success paths:
 * create through the real submit path, verify the row renders, exercise the
 * row's own action affordance, clean up through the in-app remove affordance,
 * verify gone — every mutation observed by the request sentry.
 *
 * TOPOLOGY: identical to crud-probe.mjs (the qa-rig pattern) — fresh temp
 * ANGELAGENT_DB, open-dev auth, REAL frontend served by the same origin,
 * throwaway tab via CDP. The store dies with the process; production is
 * never touched.
 *
 * THE MATRIX (collision-safe set — 2026-12-09):
 *   taskForm   (view=automate): POST /api/tasks -> PATCH done -> DELETE  [full]
 *   spaceForm  (view=automate): POST /api/spaces -> DELETE              [full]
 *   agentForm  (view=memory):   POST /api/agents/register -> heartbeat  [no delete surface]
 *   chanForm   (view=memory):   POST /api/channels                      [no delete surface]
 * wlBrandForm/tenantForm are deliberately EXCLUDED (a parallel lane owns the
 * whitelabel/uiMode surfaces — live-lane guardrail), connForm is the
 * connector chain's (tools/qa-rig owns it), msgForm/objectiveForm have no
 * cleanup affordance, sandboxForm spawns heavyweight VMs.
 *
 * The no-delete surfaces are an intentional FINDING, not a probe failure:
 * agents and channels accumulate with no in-app or API removal path (the
 * same "QA residue with no way out" gap the memory view had before
 * v0.43.31). The probe records them as WARN rows and leaves the labeled
 * residue in the throwaway store only.
 *
 * INVARIANTS (same as crud-probe): the delete must bind to the probe's OWN
 * row by label — no sole-candidate fallback — and the deleted id must equal
 * the created id (id round trip). A miss is a FAIL, never a best-effort click.
 *
 * Usage: node tools/qa-audit/form-mutate.mjs [--port 4187] [--keep-server]
 * Exit 0 = all scenarios PASS (WARNs allowed); exit 1 = any FAIL or the
 * probe could not run.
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
const PORT = arg("--port", "4187");
const BASE = `http://127.0.0.1:${PORT}`;
const TS = Date.now();
const LABEL = `[QA-AUDIT-TEST] form-${TS}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalIn = (c, js) =>
	c.send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true })
		.then((r) => r.result?.value);

// spawnBackend: fresh temp store + open-dev. The ONLY process this script
// owns and may kill (workspace guardrails).
async function spawnBackend() {
	const dir = await mkdtemp(join(tmpdir(), "form-mutate-"));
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

// watchRequests: request-id tracking (URL matching misses redirects), with
// settle() so no assertion ever races a response still in flight.
function watchRequests(c) {
	const log = [];
	const byId = new Map();
	c.on("Network.requestWillBeSent", (p) => {
		const m = p.request?.method || "GET";
		if (m === "GET") return;
		const entry = { method: m, url: p.request?.url || "", status: null };
		log.push(entry);
		byId.set(p.requestId, entry);
	});
	c.on("Network.responseReceived", (p) => {
		const hit = byId.get(p.requestId);
		if (hit) hit.status = p.response.status;
	});
	return {
		settle: async (ms = 4000) => {
			const end = Date.now() + ms;
			while (Date.now() < end) {
				if (log.every((e) => e.status !== null)) return;
				await sleep(150);
			}
		},
		drain: () => log.splice(0),
	};
}

const assert = (name, ok, detail) => {
	console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
	return ok;
};
const warn = (name, detail) => console.log(`  WARN  ${name}${detail ? ` — ${detail}` : ""}`);

// Field fillers: inputs and textareas have DIFFERENT value prototypes —
// the setter trick must pick the right one or the value silently sticks.
const FILL = `(field, v) => {
	const el = document.getElementById(field);
	if (!el) return 'no ' + field;
	const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
	el.dispatchEvent(new Event('input', { bubbles: true }));
	return 'set ' + field;
}`;

const SUBMIT = `(formId) => {
	const f = document.getElementById(formId);
	if (!f) return 'no ' + formId;
	f.requestSubmit ? f.requestSubmit() : f.querySelector('button')?.click();
	return 'submitted';
}`;

// ---- the matrix ----
// Each scenario: owning view, form + fields, create endpoint (for sentry
// filtering and the id round trip), list container, row action, cleanup.
const SCENARIOS = [
	{
		name: "taskForm",
		view: "automate",
		form: "taskForm",
		fields: [["taskTitle", LABEL], ["taskEvery", ""]],
		create: /\/api\/tasks(\?|$)/,
		list: "#tasks",
		listApi: "/api/tasks?tenant=demo",
		match: (row) => row.title === LABEL,
		// Full round trip incl. the state toggle the row promises.
		action: { title: "Mark this task complete", patch: /\/api\/tasks\/([\w-]+)(\?|$)/, want: /\[done\]/ },
		remove: { title: "Remove this task entirely" },
	},
	{
		name: "spaceForm",
		view: "automate",
		form: "spaceForm",
		fields: [["spaceName", LABEL], ["spaceHtml", "<h1>[QA-AUDIT-TEST] safe to delete</h1>"]],
		create: /\/api\/spaces(\?|$)/,
		list: "#spaceList",
		listApi: "/api/spaces?tenant=demo",
		match: (row) => row.name === LABEL,
		remove: { title: "Unpublish this Space" },
	},
	{
		name: "agentForm",
		view: "memory",
		form: "agentForm",
		// agentId goes into URL paths — bracketed labels would break routing,
		// so the id gets a slug and the LABEL discipline rides the platform.
		fields: [["agentId", `qa-audit-test-${TS}`], ["agentPlatform", LABEL]],
		create: /\/api\/agents\/register(\?|$)/,
		list: "#agentList",
		listApi: "/api/agents?tenant=demo",
		match: (row) => row.id === `qa-audit-test-${TS}`,
		action: { title: "Refresh this agent's heartbeat" },
		// v0.44.19 ships the registry delete surface — this probe now proves the
		// FULL round trip (the pre-v0.44.19 WARN finding is resolved).
		remove: { title: "Remove this agent from the registry" },
	},
	{
		name: "chanForm",
		view: "memory",
		form: "chanForm",
		fields: [["chanName", LABEL]],
		create: /\/api\/channels(\?|$)/,
		list: "#channelList",
		listApi: "/api/channels?tenant=demo",
		match: (row) => row.name === LABEL,
		// v0.44.19: channel delete surface (row + secure-message history sweep).
		remove: { title: "Remove this channel entirely" },
	},
];

// ---- main ----
console.log(`form-mutate: label=${LABEL}`);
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
	// The frontend's api() gate blocks signed-out callers CLIENT-SIDE
	// (crud-probe run 1's lesson) — seed the token key on this throwaway
	// origin only.
	await evalIn(c, `localStorage.setItem('angelagent-gateway-token', 'qa-probe-open-dev')`);
	await c.send("Page.navigate", { url: `${BASE}/` });
	for (let i = 0; i < 40; i++) {
		if ((await evalIn(c, `document.readyState`)) === "complete") break;
		await sleep(250);
	}
	await sleep(500);

	for (const S of SCENARIOS) {
		console.log(`\n--- ${S.name} (${S.view}) ---`);
		// Owning view must be VISIBLE: innerText truth is empty on hidden
		// elements and a hidden form's success banner is unobservable.
		await evalIn(c, `document.querySelector('nav [data-view="${S.view}"], [data-view="${S.view}"]')?.click()`);
		await sleep(500);

		// CREATE through the real submit path.
		const fillLog = [];
		for (const [field, value] of S.fields) fillLog.push(await evalIn(c, `(${FILL})(${JSON.stringify(field)}, ${JSON.stringify(value)})`));
		const submitted = await evalIn(c, `(${SUBMIT})(${JSON.stringify(S.form)})`);
		await sleep(1200);
		await reqs.settle();
		const muts = reqs.drain();
		const createPost = muts.find((m) => S.create.test(m.url));
		allPass = assert(`${S.name}: submitted`, submitted === "submitted", `${submitted}; fill=${JSON.stringify(fillLog)}`) && allPass;
		allPass = assert(`${S.name}: create fired once, 2xx`, !!createPost && muts.filter((m) => S.create.test(m.url)).length === 1 && muts.every((m) => m.status >= 200 && m.status < 300), JSON.stringify(muts)) && allPass;

		// SERVER TRUTH: the created row's id is the round-trip target.
		const rows = await fetch(`${BASE}${S.listApi}`).then((x) => x.json()).catch(() => []);
		const created = Array.isArray(rows) ? rows.find(S.match) : null;
		allPass = assert(`${S.name}: row exists on server`, !!created, `id=${created?.id || "?"}`) && allPass;

		// RENDER truth: the list shows the labeled row.
		const rendered = await evalIn(c, `(document.querySelector(${JSON.stringify(S.list)})?.textContent || '').includes(${JSON.stringify(LABEL)}) || (document.querySelector(${JSON.stringify(S.list)})?.textContent || '').includes(${JSON.stringify(`qa-audit-test-${TS}`)})`);
		allPass = assert(`${S.name}: row renders in ${S.list}`, rendered === true) && allPass;

		if (S.action) {
			// Row action round trip (tasks: Done toggle -> PATCH; agents: heartbeat).
			const acted = await evalIn(c, `(() => {
				const needle = ${JSON.stringify(LABEL.toLowerCase())};
				const alt = ${JSON.stringify(`qa-audit-test-${TS}`)};
				const cands = Array.from(document.querySelectorAll('button')).filter((b) => (b.title || '').includes(${JSON.stringify(S.action.title)}));
				const hit = cands.find((b) => {
					const t = ((b.closest('li') || b.parentElement)?.textContent || '').toLowerCase();
					return t.includes(needle) || t.includes(alt);
				});
				if (hit) { hit.click(); return 'clicked'; }
				return 'no action button bound to the row (candidates=' + cands.length + ')';
			})()`);
			await sleep(1000);
			await reqs.settle();
			const actMuts = reqs.drain();
			allPass = assert(`${S.name}: row action clicked`, acted === "clicked", acted) && allPass;
			if (S.action.patch) {
				const patch = actMuts.find((m) => S.action.patch.test(m.url));
				allPass = assert(`${S.name}: action round trip 2xx`, !!patch && patch.status >= 200 && patch.status < 300, JSON.stringify(actMuts)) && allPass;
				const toggled = await evalIn(c, `(document.querySelector(${JSON.stringify(S.list)})?.textContent || '').match(${S.action.want}) !== null`);
				allPass = assert(`${S.name}: state toggle visible`, toggled === true) && allPass;
			} else {
				allPass = assert(`${S.name}: action round trip 2xx`, actMuts.length > 0 && actMuts.every((m) => m.status >= 200 && m.status < 300), JSON.stringify(actMuts)) && allPass;
			}
		}

		if (S.remove) {
			// CLEANUP: label-bound remove affordance only — never a fallback
			// click (crud-probe's false-green lesson).
			const clicked = await evalIn(c, `(() => {
				const needle = ${JSON.stringify(LABEL.toLowerCase())};
				const cands = Array.from(document.querySelectorAll('button')).filter((b) => (b.title || '').includes(${JSON.stringify(S.remove.title)}));
				const hit = cands.find((b) => ((b.closest('li') || b.parentElement)?.textContent || '').toLowerCase().includes(needle));
				if (hit) { hit.click(); return 'clicked (candidates=' + cands.length + ')'; }
				return 'no remove button bound to the probe row (candidates=' + cands.length + ')';
			})()`);
			await sleep(1200);
			await reqs.settle();
			const delMuts = reqs.drain();
			const del = delMuts.find((m) => m.method === "DELETE");
			allPass = assert(`${S.name}: remove clicked`, clicked.startsWith("clicked"), clicked) && allPass;
			allPass = assert(`${S.name}: delete fired once, 2xx`, !!del && delMuts.filter((m) => m.method === "DELETE").length === 1 && del.status >= 200 && del.status < 300, JSON.stringify(delMuts)) && allPass;
			const deletedId = (del?.url || "").match(/([\w-]{8,})/g)?.slice(-1)[0] || "?";
			allPass = assert(`${S.name}: id round trip`, !!created && deletedId === created.id, `deleted=${deletedId} created=${created?.id}`) && allPass;

			// GONE: UI + server.
			await sleep(400);
			const afterRows = await fetch(`${BASE}${S.listApi}`).then((x) => x.json()).catch(() => []);
			const serverGone = !(Array.isArray(afterRows) && afterRows.some(S.match));
			const uiGone = await evalIn(c, `!(document.querySelector(${JSON.stringify(S.list)})?.textContent || '').includes(${JSON.stringify(LABEL)})`);
			allPass = assert(`${S.name}: gone after delete (UI + server)`, serverGone && uiGone === true, JSON.stringify({ serverGone, uiGone })) && allPass;
		} else {
			// FINDING: no cleanup surface exists — recorded, never faked.
			warn(`${S.name}: no delete surface (finding)`, `created id=${created?.id || "?"} remains in the throwaway store only; agents/channels have no DELETE route or in-app remove affordance (same gap memory had before v0.43.31)`);
		}
	}

	console.log(`\nRESULT: ${allPass ? "PASS" : "FAIL"}  (${LABEL})`);
	c.close();
} finally {
	if (!argv.includes("--keep-server")) child.kill();
}

process.exit(allPass ? 0 : 1);
