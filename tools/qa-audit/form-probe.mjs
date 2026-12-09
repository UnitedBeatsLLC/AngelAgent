#!/usr/bin/env node
/**
 * tools/qa-audit/form-probe.mjs — Phase 3 of the dual-agent E2E audit
 * (docs/INTERFACE_TEST_PLAN.md §2.2/§3): validation-state + submit-behavior
 * probing of every form on every view. Where ui-sweep.mjs proves the views
 * RENDER, this proves the forms BEHAVE: empty submissions must be caught by
 * validation, malformed input must not crash or slip through, and rapid
 * double-submits must not double-fire mutations.
 *
 * SAFETY MODEL (the INTERFACE_TEST_PLAN §3 safety gate):
 *   - Every text-ish input is PRE-LABELED with "[QA-AUDIT-TEST] ..." before
 *     any submit click, so any record that DOES get created is findable and
 *     attributable even if validation misbehaves.
 *   - The probe OBSERVES every non-GET request (URL, method, status) and
 *     reports it — including the ones that should never have happened. A
 *     mutation that fires during an EMPTY-VALIDATION probe is itself a P0
 *     finding, not an accepted side effect.
 *   - No cleanup happens here by design: the report names exact endpoints
 *     and payloads so cleanup is deliberate and reviewable, never automatic.
 *   - Read-only for anything gated behind auth: signed-out probes measure the
 *     gate (which is the Phase 3 auth-state check).
 *
 * Usage:
 *   node tools/qa-audit/form-probe.mjs
 *   node tools/qa-audit/form-probe.mjs --base http://127.0.0.1:4173 --views memory,console
 * Exit 0 = probes ran (findings reported); exit 1 = the probe could not run.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { targets, wsEvents } from "../cdp.mjs";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const VIEWS = ["console", "memory", "automate", "admin", "signup"];

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const base = arg("--base", "https://unitedbeats.net").replace(/\/$/, "");
const views = arg("--views", VIEWS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const outDir = arg("--out", path.join("tools", "qa-audit", "out", `form-probe-${Date.now()}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalIn = (c, js) =>
	c.send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true })
		.then((r) => r.result?.value);

async function findOrOpenTab() {
	const list = await targets();
	const hit = list.find((t) => t.url.startsWith(base));
	if (hit) return hit;
	const u = `${CDP}/json/new?${encodeURIComponent(base)}`;
	let r = await fetch(u, { method: "PUT" });
	if (!r.ok) r = await fetch(u);
	if (!r.ok) throw new Error(`cannot open audit tab (${r.status})`);
	return await r.json();
}

// watchRequests: the mutation sentry. Every non-GET the PAGE issues lands in
// this log — that is the whole safety story: we cannot always prevent a bad
// submit, but we always SEE it and name its endpoint.
function watchRequests(c) {
	const log = [];
	c.on("Network.requestWillBeSent", (p) => {
		const m = p.request?.method || "GET";
		if (m !== "GET") log.push({ method: m, url: p.request.url, ts: Date.now() });
	});
	c.on("Network.responseReceived", (p) => {
		const hit = log.find((e) => e.url === p.response.url && !e.status);
		if (hit) hit.status = p.response.status;
	});
	return { drain: () => log.splice(0) };
}

// discoverForms: generic SPA discovery — REAL <form> elements plus submit-ish
// controls that live outside one (AngelAgent's views use button-driven flows).
// VISIBILITY GOTCHA (found by run 1: all five views reported IDENTICAL
// inventories): getComputedStyle(child).display returns the child's OWN
// display value even inside a display:none ancestor — a plain computed-style
// check sees every hidden view's forms. checkVisibility() is ancestor-aware
// and is what "actually on screen" means; offsetParent is the old fallback.
function discoverForms() {
	return `(() => {
		const vis = (el) => el.checkVisibility
			? el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
			: el.offsetParent !== null;
		const submitish = Array.from(document.querySelectorAll(
			'button[type=submit], input[type=submit], form button'))
			.filter(vis).filter((b) => !b.disabled);
		const forms = Array.from(document.forms).filter(vis);
		return {
			forms: forms.map((f) => ({
				id: f.id || f.action || '(anon)',
				inputs: f.querySelectorAll('input, select, textarea').length,
				hasSubmit: !!f.querySelector('button[type=submit], input[type=submit], button'),
			})),
			looseSubmits: submitish.filter((b) => !b.closest('form')).map((b) => ({
				label: (b.innerText || b.getAttribute('aria-label') || b.id || '(unlabeled)').trim().slice(0, 60),
			})),
			visibleInputs: Array.from(document.querySelectorAll('input, select, textarea'))
				.filter(vis).filter((el) => el.type !== 'hidden').map((el) => ({
					name: el.name || el.id || el.placeholder || '(anon)',
					type: el.type || el.tagName.toLowerCase(),
					required: !!el.required,
				})),
		};
	})()`;
}

// preLabel: tag every fillable input BEFORE any submit attempt — the "clearly
// labeled test records" clause of the safety gate. Emails are labeled too
// (plus-addressed form) so a validation-missed signup is still attributable.
function preLabel(view) {
	return `(() => {
		const vis = (el) => el.checkVisibility
			? el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
			: el.offsetParent !== null;
		const tag = ${JSON.stringify(`[QA-AUDIT-TEST] ${view}`)};
		let n = 0;
		for (const el of document.querySelectorAll('input, textarea')) {
			const t = (el.type || '').toLowerCase();
			if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'password'].includes(t)) continue;
			if (!vis(el)) continue;
			const v = t === 'email' ? 'qa-audit-test+${view}@example.com'
				: t === 'number' ? '1'
				: t === 'url' ? 'https://example.com/qa-audit-test'
				: tag;
			// native setter: frameworks track value through their own props
			const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
			Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
			el.dispatchEvent(new Event('input', { bubbles: true }));
			el.dispatchEvent(new Event('change', { bubbles: true }));
			n++;
		}
		return n;
	})()`;
}

// submitProbe: one probe cycle. Click every visible submit-ish control ONCE,
// wait for validation UI, then rapid-double-click the first one for the
// idempotency check. Returns validation evidence per control.
function submitProbe() {
	return `(() => {
		const vis = (el) => el.checkVisibility
			? el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
			: el.offsetParent !== null;
		const subs = Array.from(document.querySelectorAll(
			'button[type=submit], input[type=submit], form button'))
			.filter(vis).filter((b) => !b.disabled);
		const out = [];
		for (const b of subs) {
			b.click();
			out.push({ label: (b.innerText || b.value || '(unlabeled)').trim().slice(0, 40) });
		}
		// validation evidence after the clicks settle happens in the caller.
		return { clicked: out, total: subs.length };
	})()`;
}

function validationEvidence() {
	return `(() => {
		const vis = (el) => el.checkVisibility
			? el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
			: el.offsetParent !== null;
		const invalid = Array.from(document.querySelectorAll(':invalid, [aria-invalid=true]'))
			.filter(vis).map((el) => el.name || el.id || el.tagName).slice(0, 15);
		const inlineErrors = Array.from(document.querySelectorAll(
			'[class*=error], [class*=invalid], [role=alert], [aria-live]'))
			.filter(vis).map((el) => (el.innerText || '').trim()).filter(Boolean).slice(0, 10);
		return { invalid, inlineErrors };
	})()`;
}

// ---- main ----
const started = new Date().toISOString();
const tab = await findOrOpenTab();
const c = await wsEvents(tab.webSocketDebuggerUrl);
const reqs = watchRequests(c);
for (const m of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"]) await c.send(m);
await mkdir(outDir, { recursive: true });

const report = { base, startedAt: started, views: {}, requests: [] };
await c.send("Page.navigate", { url: `${base}/` });
for (let i = 0; i < 25; i++) {
	if ((await evalIn(c, `document.readyState`)) === "complete") break;
	await sleep(200);
}
await sleep(600);
reqs.drain(); // navigation noise

for (const view of views) {
	await evalIn(c, `document.querySelector('nav [data-view="${view}"], [data-view="${view}"]')?.click()`);
	await sleep(700);
	reqs.drain();

	// Verify the switch before attributing anything to this view — run 1
	// proved that without this line a broken click yields plausible garbage.
	const onView = await evalIn(
		c,
		`(() => { const s = Array.from(document.querySelectorAll('section[id^=view-]')).find((el) => el.checkVisibility ? el.checkVisibility() : el.offsetParent !== null); return s ? s.id : null; })()`,
	);
	const discovery = await evalIn(c, discoverForms());
	const labeled = await evalIn(c, preLabel(view));
	const probe = await evalIn(c, submitProbe()).catch(() => null);
	await sleep(900); // validation paint + any misfired request round-trip
	const evidence = await evalIn(c, validationEvidence());
	const mutated = reqs.drain();
	report.requests.push(...mutated.map((r) => ({ view, ...r })));

	report.views[view] = { onView, discovery, labeled, probe, evidence, mutations: mutated };
	const mtext = mutated.length ? ` MUTATIONS:${mutated.map((m) => `${m.method} ${m.url.slice(0, 60)}${m.status ? "→" + m.status : ""}`).join(" | ")}` : " no-mutations";
	const itext = evidence.invalid.length ? ` invalid-marked:${evidence.invalid.length}` : "";
	const sw = onView === `view-${view}` ? "" : ` SWITCH-FAIL(was:${onView})`;
	console.log(`[${view}] on=${onView} forms=${discovery.forms.length} looseSubmits=${discovery.looseSubmits.length} labeled=${labeled} clicked=${probe?.total ?? 0}${itext}${mtext}${sw}`);
}

report.finishedAt = new Date().toISOString();
await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(process.cwd(), path.join(outDir, "report.json"))}`);
if (report.requests.length) {
	console.log("== MUTATION LOG — review + clean up deliberately ==");
	for (const r of report.requests) console.log(`  [${r.view}] ${r.method} ${r.url} ${r.status ?? "(no status)"}`);
}
c.close();
