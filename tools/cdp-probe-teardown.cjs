#!/usr/bin/env node
/**
 * tools/cdp-probe-teardown.cjs - LIVE e2e proof of the v0.43.24 surfaces:
 * R-4 credentials-once key capture + R-3 tenant teardown, exercised through
 * the real UI against an EXISTING CDP endpoint (Edge :9222).
 *
 * Why a separate tool (not a cdp-audit.cjs phase): cdp-audit.cjs is
 * deliberately NON-DESTRUCTIVE. This probe's whole job is the labeled
 * create-then-destroy flow - keeping that capability out of the general audit
 * tool is a scope guarantee, not duplication. Shared bits (session wrapper,
 * focus emulation) are copied proven-as-is; the flow is unique to this probe.
 *
 * Safety: provisions ONE tenant id `qa-audit-test-<epoch>` (labeled
 * [QA-AUDIT-TEST]) and tears it down through the same UI action it verifies.
 * If any assertion fails mid-flow the probe still attempts the teardown in
 * its finally block so production is not left with test data.
 *
 * Telemetry: console errors/warnings/asserts, uncaught exceptions, browser
 * log errors, and every 4xx/5xx seen during the flow are reported.
 *
 * Usage: AA_TOKEN_FILE=/c/tmp/aa-gw-token node tools/cdp-probe-teardown.cjs
 */
const fs = require("node:fs");

const CDP = process.env.AA_CDP || "http://127.0.0.1:9222";
const BASE = process.env.AA_AUDIT_URL || "https://unitedbeats.net/";
const TOKEN_FILE = process.env.AA_TOKEN_FILE || "";
const TENANT_ID = `qa-audit-test-${Date.now().toString(36)}`;

const findings = [];
const t0 = Date.now();
const note = (kind, where, detail) => findings.push({ kind, where, detail, at: Date.now() - t0 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdpSession(ws, onEvent) {
	let seq = 0;
	const pending = new Map();
	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) {
			const { resolve, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
			return;
		}
		if (msg.method) onEvent(msg.method, msg.params);
	});
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = ++seq;
			pending.set(id, { resolve, reject });
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send };
}

// The teardown confirm is a window.prompt - a JS dialog BLOCKS the page's JS
// thread until it is handled, so the handler must be armed before the click.
function makeEventHandler() {
	return (method, params) => {
		if (method === "Page.javascriptDialogOpening") {
			dialogQueue.push(params);
		} else if (method === "Runtime.consoleAPICalled") {
			const type = params.type;
			if (type === "error" || type === "warning" || type === "assert") {
				const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300);
				note(`console.${type}`, "page", text);
			}
		} else if (method === "Runtime.exceptionThrown") {
			const d = params.exceptionDetails || {};
			note("exception", "page", {
				text: String(d.text || "").slice(0, 200),
				line: d.lineNumber,
				stack: (d.exception?.callFrames || []).slice(0, 4)
					.map((f) => `${f.functionName}@${f.url}:${f.lineNumber}`)
					.join(" <- ")
					.slice(0, 300),
			});
		} else if (method === "Log.entryAdded") {
			const e = params.entry || {};
			if (e.level === "error" || e.level === "warning")
				note(`log.${e.level}`, e.source || "browser", { text: String(e.text || "").slice(0, 300), url: e.url });
		} else if (method === "Network.loadingFailed") {
			note("net.failed", "network", { error: String(params.errorText || "").slice(0, 120) });
		} else if (method === "Network.responseReceived") {
			const r = params.response || {};
			if (r.status >= 400)
				note(`net.${r.status}`, "network", {
					method: r.requestMethod || "?",
					url: String(r.url || "").slice(0, 160),
				});
		}
	};
}
const dialogQueue = [];

async function main() {
	if (!TOKEN_FILE || !fs.existsSync(TOKEN_FILE))
		throw new Error("AA_TOKEN_FILE required (gateway token file - never printed)");
	const token = fs.readFileSync(TOKEN_FILE, "utf8").trim();

	// dedicated probe tab (user tabs untouched)
	let tab = null;
	for (const method of ["PUT", "GET"]) {
		const r = await fetch(`${CDP}/json/new?${encodeURIComponent(BASE)}`, { method }).catch(() => null);
		if (r?.ok) {
			tab = await r.json().catch(() => null);
			if (tab?.webSocketDebuggerUrl) break;
		}
	}
	if (!tab?.webSocketDebuggerUrl) throw new Error("could not open a dedicated probe tab");
	const tabId = tab.id;

	const ws = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((r, reject) => {
		ws.addEventListener("open", r, { once: true });
		ws.addEventListener("error", reject, { once: true });
	});
	const { send } = cdpSession(ws, makeEventHandler());

	const phases = [];
	let tornDown = false;
	try {
		for (const domain of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"])
			await send(domain);
		// occluded-window gotcha (proven 2026-12-06): focus emulation or the
		// page's async fetch/evaluate path hangs while the tab is hidden
		await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
		await send("Page.bringToFront").catch(() => {});

		// auth: inject the gateway token and reload across the gate
		await send("Runtime.evaluate", {
			expression: `localStorage.setItem('angelagent-gateway-token', ${JSON.stringify(token)}); 'stored'`,
		});
		await send("Page.reload", { ignoreCache: true });
		await sleep(3000);

		// ---- Phase A: R-4 keys capture through the Admin provision UI --------
		const provision = await send("Runtime.evaluate", {
			expression: `(async () => {
				document.querySelector('button[data-view="admin"]')?.click();
				await new Promise(r => setTimeout(r, 800));
				const ta = document.querySelector('#hierarchyJson');
				if (!ta) return { error: '#hierarchyJson missing' };
				ta.value = JSON.stringify({
					tenantId: ${JSON.stringify(TENANT_ID)},
					businessName: "[QA-AUDIT-TEST] Probe Co",
					layers: [
						{ id: "owner", kind: "owner", name: "Probe Owner" },
						{ id: "ops", kind: "role-agent", name: "Probe Ops", coordinatorId: "owner" }
					]
				});
				document.querySelector('#provisionBtn')?.click();
				for (let i = 0; i < 30; i++) {
					await new Promise(r => setTimeout(r, 300));
					if (document.querySelector('#provisionKeys h3')) break;
				}
				const box = document.querySelector('#provisionKeys');
				const keys = [...(box?.querySelectorAll('li') || [])];
				return {
					outText: document.querySelector('#provisionOut')?.textContent || '',
					panelTitle: box?.querySelector('h3')?.textContent || null,
					downloadBtn: [...(box?.querySelectorAll('button') || [])].map(b => b.textContent).find(t => t.includes('Download')) || null,
					keyRows: keys.length,
					copyBtns: keys.filter(li => li.querySelector('button')).length,
					showKey: keys.filter(li => li.querySelector('details')).length,
					innerHTMLUsed: box ? box.innerHTML.includes('<script') : null
				};
			})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		phases.push({ phase: "provision-keys-panel", result: provision.result?.value });

		// ---- Phase B: R-3 inventory render ------------------------------------
		const inventory = await send("Runtime.evaluate", {
			expression: `(async () => {
				document.querySelector('#loadTenantsBtn')?.click();
				for (let i = 0; i < 20; i++) {
					await new Promise(r => setTimeout(r, 300));
					const lis = [...document.querySelectorAll('#tenantList li')];
					if (lis.some(li => li.textContent.includes(${JSON.stringify(TENANT_ID)}))) break;
				}
				const lis = [...document.querySelectorAll('#tenantList li')];
				const mine = lis.find(li => li.textContent.includes(${JSON.stringify(TENANT_ID)}));
				return {
					status: document.querySelector('#tenantListOut')?.textContent || '',
					rows: lis.length,
					testRow: !!mine,
					rowText: mine ? mine.textContent.replace(/\\s+/g, ' ').slice(0, 200) : null,
					teardownBtn: !!mine && [...mine.querySelectorAll('button')].some(b => b.textContent.includes('Teardown'))
				};
			})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		phases.push({ phase: "tenant-inventory", result: inventory.result?.value });

		// ---- Phase C: R-3 teardown with the typed-confirm dialog -------------
		// Arm the dialog auto-handler BEFORE clicking (a pending prompt blocks
		// the page's JS thread and the click's await would never resolve).
		const dialogWatcher = setInterval(() => {
			const d = dialogQueue.shift();
			if (d) {
				send("Page.handleJavaScriptDialog", {
					accept: true,
					promptText: TENANT_ID, // typed exact match - the UI's fail-closed guard
				}).catch(() => {});
				note("dialog", "page", `handled ${d.type} prompt`);
			}
		}, 150);
		const teardown = await send("Runtime.evaluate", {
			expression: `(async () => {
				const lis = [...document.querySelectorAll('#tenantList li')];
				const mine = lis.find(li => li.textContent.includes(${JSON.stringify(TENANT_ID)}));
				if (!mine) return { error: 'test tenant row missing' };
				const btn = [...mine.querySelectorAll('button')].find(b => b.textContent.includes('Teardown'));
				btn?.click();
				for (let i = 0; i < 30; i++) {
					await new Promise(r => setTimeout(r, 300));
					const st = mine.querySelector('.status')?.textContent || '';
					if (st.includes('deleted') || st.includes('refused')) {
						return { rowStatus: st, purgedShown: st.includes('purged') };
					}
				}
				return { rowStatus: mine.querySelector('.status')?.textContent || '', purgedShown: false, timedOut: true };
			})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		clearInterval(dialogWatcher);
		tornDown = true;
		phases.push({ phase: "teardown-flow", result: teardown.result?.value });

		// ---- Phase D: API post-conditions ------------------------------------
		const post = await send("Runtime.evaluate", {
			expression: `(async () => {
				const h = { authorization: 'Bearer ' + localStorage.getItem('angelagent-gateway-token') };
				const list = await (await fetch('/api/tenants', { headers: h })).json();
				const gone = await fetch('/api/tenants/${TENANT_ID}?confirm=${TENANT_ID}', { method: 'DELETE', headers: h });
				return {
					stillListed: (list.tenants || []).some(t => t.id === ${JSON.stringify(TENANT_ID)}),
					redeleteStatus: gone.status // 404 = tombstone-clean; 200 would mean the UI delete never ran
				};
			})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		phases.push({ phase: "post-conditions", result: post.result?.value });
	} finally {
		// leave production clean even when an assertion above threw
		if (!tornDown) {
			await send("Runtime.evaluate", {
				expression: `(async () => {
					const h = { authorization: 'Bearer ' + localStorage.getItem('angelagent-gateway-token') };
					await fetch('/api/tenants/${TENANT_ID}?confirm=${TENANT_ID}', { method: 'DELETE', headers: h });
					return 'cleaned';
				})()`,
				awaitPromise: true,
				returnByValue: true,
			}).catch(() => {});
		}
		await fetch(`${CDP}/json/close/${tabId}`).catch(() => {});
		ws.close();
	}

	const summary = {
		tenant: TENANT_ID,
		totalFindings: findings.length,
		byKind: findings.reduce((m, f) => ((m[f.kind] = (m[f.kind] || 0) + 1), m), {}),
	};
	console.log(JSON.stringify({ summary, findings, phases }, null, 1));
}

main().catch((e) => {
	console.error("PROBE FAILED:", e.message);
	process.exit(1);
});
