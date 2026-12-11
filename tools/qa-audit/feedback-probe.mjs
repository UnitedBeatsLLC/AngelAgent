#!/usr/bin/env node
/**
 * tools/qa-audit/feedback-probe.mjs — the F4 closing artifact (2026-12-09).
 *
 * The dual-agent audit (Muse crawl) reported ~17 controls as "silent no-ops"
 * signed-out while other forms "validate visibly". Code-side investigation
 * proved the named handlers ARE guarded (startChat try/catch + banner,
 * #sandboxForm try/catch + inlineFail, quiet:true only on the approvals
 * background refresh BY DESIGN, api() gate toasts on every non-quiet call).
 * What code reading cannot settle is per-control VISIBILITY in a signed-out
 * vantage — so this probe builds the mechanical truth table: for each listed
 * control it clicks it in a throwaway-profile SIGNED-OUT browser and records
 * exactly what appeared (toast / new body text / nothing).
 *
 * WHY headless + fresh profile: the user's Edge :9222 profile carries a real
 * gateway token (auth:true — clicking there would mutate their workspace).
 * A fresh --user-data-dir has no token = guaranteed gate-only behavior =
 * non-destructive by construction (every action fails at the auth gate; no
 * server state can change). Unique profile dir per run (the qa-rig stale-SW
 * lesson). The child Edge is this probe's own process — killed on exit only.
 *
 * Output: a truth table + RESULT line; rows verdicted visible|silent.
 * A "silent" row is a REAL F4 defect to fix; a "visible" row is exonerated
 * (and the Muse observation is a capture-timing artifact for that control).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = mkdtempSync(join(tmpdir(), "aa-feedback-profile-"));
const PORT = 9333; // rig port convention; distinct from :9222 (user) and :9333 collisions per-run are impossible (fresh boot)
const BASE = process.argv[2] || "https://unitedbeats.net";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- boot a throwaway signed-out Edge --------------------------------------
const child = spawn(
	EDGE,
	[
		`--user-data-dir=${PROFILE}`,
		`--remote-debugging-port=${PORT}`,
		"--headless=new",
		"--window-size=1920,1000", // Muse's overlap finding was at this size
		"--no-first-run",
		"--no-default-browser-check",
		"about:blank",
	],
	{ stdio: "ignore" },
);
const killSelf = () => {
	try {
		child.kill();
	} catch {}
	try {
		rmSync(PROFILE, { recursive: true, force: true });
	} catch {}
};
process.on("exit", killSelf);

const getJSON = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json();

// wait for the devtools endpoint
let target = null;
for (let i = 0; i < 40 && !target; i++) {
	await sleep(500);
	try {
		const list = await getJSON("/json/list");
		target = list.find((t) => t.type === "page");
	} catch {}
}
if (!target) {
	console.log("FAIL could not reach throwaway Edge devtools");
	killSelf();
	process.exit(1);
}

// minimal CDP session (native WebSocket — no dependency on tools/cdp.mjs API shape)
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const pending = new Map();
ws.onmessage = (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) {
		pending.get(m.id)(m.result);
		pending.delete(m.id);
	}
};
const send = (method, params = {}) =>
	new Promise((res) => {
		const id = ++seq;
		pending.set(id, res);
		ws.send(JSON.stringify({ id, method, params }));
	});

const evalJs = async (expr) => {
	const r = await send("Runtime.evaluate", {
		expression: expr,
		returnByValue: true,
		awaitPromise: true,
	});
	return r?.result?.value;
};

await send("Page.enable");
await send("Runtime.enable");

// ---- feedback snapshot: toast state + full body text ----------------------
const snap = () =>
	evalJs(`(() => {
		const b = document.getElementById('globalBanner');
		return JSON.stringify({
			toast: b && !b.classList.contains('hidden') ? b.textContent : null,
			body: (document.body.innerText || '').replace(/\\s+/g, ' ').trim(),
		});
	})()`);

// v2 (the probe verifies its OWN assumptions — the crud-probe lesson): v1's
// before-snap caught half-rendered pages so the boot shell text counted as
// "new feedback" (false VISIBLE), and empty-form submits were blocked by
// native validation before any handler ran (false SILENT). Fixes: (1) STABLE
// settle — two consecutive equal body snapshots before the before-snap;
// (2) auto-fill the button's form with harmless values so the handler
// actually reaches the auth gate (signed-out = server-side effect is
// impossible; gate is the whole point).
const settle = async () => {
	let prev = "";
	for (let i = 0; i < 12; i++) {
		const b = JSON.parse(await snap()).body;
		if (b === prev && b.length > 200) return;
		prev = b;
		await sleep(600);
	}
};

const gotoView = async (view) => {
	await evalJs(`location.href = ${JSON.stringify(`${BASE}/?view=${view}`)}`);
	await sleep(2500);
	await settle();
	// Hydration gate (flake fix 2026-12-10): settle() only proves body TEXT
	// is stable — the static HTML paints before app.js finishes wiring
	// handlers. Clicking a submit button on a cold view (first control of
	// automate) then does a native GET submit: no api() gate, no toast, a
	// false SILENT. Wait until the classic script has exposed its helpers
	// (function declarations land on window only after the script runs).
	for (let i = 0; i < 25; i++) {
		const ready = await evalJs(
			`typeof window.api === 'function' && typeof window.inlineFail === 'function'`,
		);
		if (ready) return;
		await sleep(200);
	}
};

// ---- the Muse-listed controls (label -> the view that hosts it) -----------
const CONTROLS = [
	["automate", "Create sandbox"],
	["automate", "Refresh"],
	["automate", "Add task"],
	["automate", "Add objective"],
	["automate", "Publish space"],
	["memory", "Add fact"],
	["admin", "Create tenant"],
	["admin", "Save brand"],
	["admin", "Save persona"],
	["admin", "Add role"],
	["admin", "Save roles"],
	["admin", "Enable push notifications"],
	["admin", "Send test push"],
	["console", "Checkpoints"],
	["console", "Copy"],
];

const results = [];
let lastView = null;
for (const [view, label] of CONTROLS) {
	if (view !== lastView) {
		await gotoView(view);
		lastView = view;
	}
	// v3: CLEAR the toast before the baseline — the gate toast text is
	// identical every time (SIGNED_OUT_MSG), so v2's text-inequality detection
	// marked every row SILENT once a prior row's 15s toast bled into the
	// baseline. Feedback = toast PRESENCE after the click (see line 194).
	await evalJs(`(() => { const b = document.getElementById('globalBanner'); if (b) { b.className = 'banner hidden'; b.textContent = ''; } })()`);
	await sleep(150);
	const before = JSON.parse(await snap());

	// fill the button's form with harmless values so native validation lets
	// the submit through to the handler (where the gate feedback lives)
	const clicked = await evalJs(`(() => {
		const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
		const els = [...document.querySelectorAll('button, input[type=submit]')];
		const el = els.find((e) => norm(e.textContent || e.value) === ${JSON.stringify(label.toLowerCase())} || norm(e.title) === ${JSON.stringify(label.toLowerCase())});
		if (!el) return 'NOT FOUND';
		const form = el.closest('form');
		if (form) for (const i of form.querySelectorAll('input, textarea, select')) {
			if (['hidden', 'submit', 'button', 'file'].includes(i.type)) continue;
			const proto = i.tagName === 'SELECT' ? HTMLSelectElement.prototype : i.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
			const setter = Object.getOwnPropertyDescriptor(proto, 'value');
			const val = i.type === 'number' ? '1' : i.type === 'checkbox' ? null : i.type === 'email' ? 'qa@example.com' : i.tagName === 'SELECT' ? (i.options[1] ? i.options[1].value : i.value) : 'qa-feedback-probe';
			if (i.type === 'checkbox') { if (!i.checked) i.click(); }
			else if (val !== null) { setter.set.call(i, val); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }
		}
		el.click();
		return 'clicked';
	})()`);
	await sleep(300);
	const mid = JSON.parse(await snap()); // toast lands fast
	await sleep(700);
	const after = JSON.parse(await snap()); // inline/render feedback lands slower
	const toast = mid.toast || after.toast || null; // v3: PRESENCE is feedback (identical gate text every time)
	const newBody = after.body.startsWith(before.body)
		? after.body.slice(before.body.length).trim()
		: ""; // v2: wholesale re-render is NOT feedback — only true growth counts
	const visible = Boolean(toast || (newBody && newBody.length > 2 && !/Get Started/.test(newBody)));
	const verdict = visible ? "visible" : clicked === "NOT FOUND" ? "not-found" : "SILENT";
	results.push({ view, label, clicked, toast, newBody: newBody.slice(0, 120), verdict });
	console.log(
		`${verdict === "visible" ? "VISIBLE" : verdict === "not-found" ? "NO-BTN " : "SILENT "} ${view}/${label} | click=${clicked}${toast ? " | toast: " + toast.slice(0, 60) : ""}${newBody ? " | new: " + newBody.slice(0, 80) : ""}`,
	);
}

const silent = results.filter((r) => r.verdict === "SILENT");
const missing = results.filter((r) => r.verdict === "not-found");
console.log(`\nTRUTH TABLE: ${results.filter((r) => r.verdict === "visible").length} visible / ${silent.length} silent / ${missing.length} not-found`);
for (const r of silent) console.log(`  SILENT ROW: ${r.view}/${r.label} (${r.clicked})`);
for (const r of missing) console.log(`  NO-BTN ROW: ${r.view}/${r.label} (control absent in this vantage — inventory mismatch, not a handler defect)`);
console.log(`RESULT ${silent.length === 0 ? "ALL-VISIBLE (Muse observations = capture-timing artifacts; see not-found notes)" : "DEFECTS FOUND — fix the silent rows"}`);
killSelf();
process.exit(0);