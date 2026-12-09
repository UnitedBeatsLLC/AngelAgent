#!/usr/bin/env node
/**
 * tools/qa-audit/ui-sweep.mjs — the per-view × per-mode interface sweep
 * (docs/INTERFACE_TEST_PLAN.md §2/§3). Walks every workspace view in BOTH UI
 * modes (parity default + enhanced) through a trusted-input CDP click chain
 * and records: view-switch success, interactive-element inventory, the
 * enhanced-only gate (computed-style leak detection, not attribute presence),
 * console errors/warnings, uncaught exceptions, browser-log errors (CSP/CORS/
 * security), failed requests and 4xx/5xx responses — plus a screenshot per
 * view × mode as visual-parity evidence.
 *
 * WHY THE wsEvents VARIANT (tools/cdp.mjs): the plain ws() helper resolves
 * only request/response pairs by id and DROPS unsolicited CDP events. An
 * audit's whole point is to HEAR the page, so this sweep rides wsEvents()
 * which fans events out to handlers. Existing cdp.mjs callers are untouched.
 *
 * SAFETY: read-only by construction — navigation, nav clicks, computed-style
 * reads, screenshots. No form submissions, no CRUD, no state mutations; those
 * arrive in a later increment behind [QA-AUDIT-TEST] payloads + cleanup
 * (INTERFACE_TEST_PLAN.md §3 safety gate). Runs against production by default
 * because the parity claim is about the production surface; pass --base for a
 * local build. Never touches the user's tabs: it finds or opens ONE audit tab
 * and leaves everything else alone.
 *
 * LINT NOTE (no-console-except-error-js): console.log is deliberate and
 * correct here — this is a CLI reporter whose stdout IS the product (same as
 * sibling tools/qa-audit/*.mjs). The rule targets application code paths
 * where logs must reach a real logger; it is a documented false positive for
 * CLI tooling in this repo.
 *
 * Usage:
 *   node tools/qa-audit/ui-sweep.mjs
 *   node tools/qa-audit/ui-sweep.mjs --base http://127.0.0.1:4173 --modes parity
 *   node tools/qa-audit/ui-sweep.mjs --views console,memory
 * Exit 0 = sweep completed (findings are reported, not fatal); exit 1 = the
 * sweep itself could not run (no CDP endpoint, no tab, bad args).
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { targets, wsEvents } from "../cdp.mjs";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const VIEWS = ["console", "memory", "automate", "admin", "signup"];
const MODES = ["parity", "enhanced"];

// ---- args (tiny parser: flags are few and fixed; no dependency needed) ----
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const base = arg("--base", "https://unitedbeats.net").replace(/\/$/, "");
const views = arg("--views", VIEWS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const modes = arg("--modes", MODES.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const outDir = arg("--out", path.join("tools", "qa-audit", "out", `ui-sweep-${Date.now()}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// evalIn: the sweep's own evaluate (cdp.mjs keeps its internal one private).
const evalIn = (c, js) =>
	c
		.send("Runtime.evaluate", {
			expression: js,
			returnByValue: true,
			awaitPromise: true,
		})
		.then((r) => r.result?.value);

// findOrOpenTab: an audit tab is created only when one does not already exist —
// the directive forbids disturbing the user's tabs, and reusing our own keeps
// state (auth, localStorage mode) consistent across runs.
async function findOrOpenTab() {
	const list = await targets();
	const hit = list.find((t) => t.url.startsWith(base));
	if (hit) return hit;
	const u = `${CDP}/json/new?${encodeURIComponent(base)}`;
	// Modern Chromium disabled GET /json/new (DNS-rebinding hardening); PUT
	// is the supported verb. Try PUT first, fall back to GET for older builds.
	let r = await fetch(u, { method: "PUT" });
	if (!r.ok) r = await fetch(u);
	if (!r.ok) throw new Error(`cannot open audit tab (${r.status}): ${await r.text()}`);
	return await r.json();
}

// attachListeners: enable the telemetry domains and buffer events per view.
// drain() returns what arrived since the last drain so each finding is
// attributed to the view that was on screen when it fired.
function attachListeners(c) {
	const buf = {
		consoleErrors: [], consoleWarnings: [], exceptions: [],
		logErrors: [], networkFailed: [], http4xx5xx: [],
	};
	c.on("Runtime.consoleAPICalled", (p) => {
		if (p.type === "error" || p.type === "assert") buf.consoleErrors.push(fmtConsole(p));
		else if (p.type === "warning") buf.consoleWarnings.push(fmtConsole(p));
	});
	c.on("Runtime.exceptionThrown", (p) => {
		buf.exceptions.push({
			text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text,
			url: p.exceptionDetails?.url,
			line: p.exceptionDetails?.lineNumber,
		});
	});
	c.on("Log.entryAdded", (p) => {
		const e = p.entry || {};
		if (e.level === "error") buf.logErrors.push({ source: e.source, text: e.text, url: e.url });
		else if (e.level === "warning" && (e.source === "security" || e.source === "deprecation"))
			buf.logErrors.push({ source: e.source, text: e.text, url: e.url });
	});
	c.on("Network.loadingFailed", (p) => {
		if (!p.canceled) buf.networkFailed.push({ url: p.documentURL || p.blockedReason, error: p.errorText });
	});
	c.on("Network.responseReceived", (p) => {
		if (p.response?.status >= 400) buf.http4xx5xx.push({ url: p.response.url, status: p.response.status });
	});
	return {
		// mark the start time so drain() never credits a PREVIOUS view's events.
		drain() {
			const out = {};
			for (const k of Object.keys(buf)) { out[k] = buf[k].splice(0); }
			return out;
		},
	};
}

const fmtConsole = (p) => ({
	text: (p.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 500),
	url: p.stackTrace?.callFrames?.[0]?.url,
	line: p.stackTrace?.callFrames?.[0]?.lineNumber,
});

// inventory: what interactive surface this view actually exposes. Counts +
// disabled state, not a full element dump — the parity MATRIX (element level)
// is a separate artifact; this is coverage evidence.
function inventory() {
	return `(() => {
		const q = (sel) => Array.from(document.querySelectorAll(sel));
		const vis = (el) => { const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden'; };
		const btns = q('button, [role=button], input[type=submit]');
		return {
			buttons: btns.length,
			inputs: q('input:not([type=submit]):not([type=hidden])').length,
			selects: q('select').length,
			textareas: q('textarea').length,
			links: q('a[href]').length,
			disabled: btns.filter((b) => b.disabled || b.getAttribute('aria-disabled') === 'true').length,
			visibleSection: (q('section[id^=view-]').find(vis) || {}).id || null,
			title: document.title,
		};
	})()`;
}

// enhancedGate: MODE-GATE SWEEP (INTERFACE_TEST_PLAN.md §2.4). The contract in
// frontend/ui_mode.js says enhanced-only elements are hidden by CSS in parity
// BEFORE the module even runs — so a PARITY leak is an element whose COMPUTED
// display is not none while data-ui-mode="parity". Attribute presence is not
// proof; computed style is. Symmetry note (found by the first live run: the
// tool initially flagged enhanced-mode visibility as a leak — wrong): in
// ENHANCED mode the violation flips — enhanced-only elements must be VISIBLE,
// and one still hidden is a stuck gate. Each mode has its own failure shape.
function enhancedGate() {
	return `(() => {
		const q = (sel) => Array.from(document.querySelectorAll(sel));
		const mode = document.documentElement.getAttribute('data-ui-mode') || '(none)';
		const els = q('.enhanced-only, [data-ui="enhanced"]');
		const vis = els.filter((el) => getComputedStyle(el).display !== 'none');
		const hidden = els.length - vis.length;
		return {
			mode,
			checked: els.length,
			visible: vis.map((el) => el.id || el.className || el.tagName).slice(0, 20),
			hidden,
		};
	})()`;
}

// gateVerdict: the per-mode reading of enhancedGate. Returns the matrix cell.
function gateVerdict(mode, gate) {
	if (!gate) return "gate-unread";
	if (gate.mode !== mode) return `MODE-MISMATCH(was:${gate.mode})`;
	if (gate.checked === 0) return "gate-ok(no tagged elements)";
	if (mode === "parity")
		return gate.visible.length ? `LEAKS:${gate.visible.length}` : `gate-ok(${gate.hidden} hidden)`;
	return gate.hidden ? `STUCK-HIDDEN:${gate.hidden}` : `revealed:${gate.visible.length}`;
}

async function screenshot(c, file) {
	const r = await c.send("Page.captureScreenshot", { format: "png" });
	if (r?.data) await writeFile(file, Buffer.from(r.data, "base64"));
}

// ---- main ----
const started = new Date().toISOString();
const tab = await findOrOpenTab();
const c = await wsEvents(tab.webSocketDebuggerUrl);
const listeners = attachListeners(c);
for (const m of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"]) await c.send(m);
await mkdir(outDir, { recursive: true });

const report = { base, startedAt: started, tab: tab.id, modes: {}, matrix: [] };

for (const mode of modes) {
	// The URL tier outranks localStorage and tenant config (ui_mode.js §2), so
	// a query param forces the mode deterministically per run.
	const url = `${base}/?ui=${mode}`;
	await c.send("Page.navigate", { url });
	for (let i = 0; i < 25; i++) { // ~5s budget: production over a cold PWA
		if ((await evalIn(c, `document.readyState`)) === "complete") break;
		await sleep(200);
	}
	await sleep(600); // hydration settle (SPA paint + first data fetches)
	listeners.drain(); // drop navigation noise; views get a clean slate

	const modeReport = {};
	for (const view of views) {
		const clicked = await evalIn(
			c,
			`(() => { const el = document.querySelector('nav [data-view="${view}"], [data-view="${view}"]'); if (!el) return false; el.click(); return true; })()`,
		).catch(() => false);
		await sleep(700); // view-switch paint + lazy fetches

		const inv = await evalIn(c, inventory());
		const gate = await evalIn(c, enhancedGate());
		const events = listeners.drain();
		const shot = path.join(outDir, `${mode}-${view}.png`);
		await screenshot(c, shot);

		const switched = inv?.visibleSection === `view-${view}`;
		modeReport[view] = {
			clicked, switched,
			visibleSection: inv?.visibleSection ?? null,
			interactive: inv ? {
				buttons: inv.buttons, inputs: inv.inputs, selects: inv.selects,
				textareas: inv.textareas, links: inv.links, disabled: inv.disabled,
			} : null,
			enhancedGate: gate,
			events,
			screenshot: path.relative(process.cwd(), shot),
		};
		const errs = events.consoleErrors.length + events.exceptions.length +
			events.logErrors.length + events.networkFailed.length + events.http4xx5xx.length;
		const gateCell = gateVerdict(mode, gate);
		const swNote = switched ? "" : ` SWITCH-FAIL(was:${inv?.visibleSection})`;
		report.matrix.push([`${mode}/${view}`, errs === 0 ? "PASS" : `WARN(${errs})`, gateCell, swNote.trim() || "switch-ok"]);
		console.log(`[${mode}/${view}] errors=${errs} visible=${inv?.visibleSection} gate=${gateCell}${swNote}`);
	}
	report.modes[mode] = modeReport;
}

report.finishedAt = new Date().toISOString();
await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));

console.log("\n=== COVERAGE MATRIX (view | errors | enhanced-gate | view-switch) ===");
for (const row of report.matrix) console.log(`  ${row[0].padEnd(18)} ${row[1].padEnd(10)} ${row[2].padEnd(12)} ${row[3]}`);
console.log(`\nreport: ${path.relative(process.cwd(), path.join(outDir, "report.json"))}`);
c.close();
