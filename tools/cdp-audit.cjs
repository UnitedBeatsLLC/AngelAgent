#!/usr/bin/env node
/**
 * tools/cdp-audit.cjs - live dashboard audit against an EXISTING browser CDP
 * endpoint (Edge :9222 by default). Scope rules baked in:
 *
 *   - opens a DEDICATED audit tab and closes only that tab (user tabs are
 *     never touched - the shared desktop browser belongs to the user);
 *   - non-destructive payloads only, labeled [QA-AUDIT-TEST];
 *   - the gateway token is read from a FILE (AA_TOKEN_FILE) and injected
 *     straight into the page - it never reaches stdout, logs, or reports.
 *
 * Telemetry captured per phase: console errors/warnings/asserts, uncaught
 * exceptions (full stack), browser Log entries (CORS/CSP/security), network
 * failures and every 4xx/5xx. Output is a structured report on stdout.
 *
 * Usage: AA_TOKEN_FILE=/tmp/aa-gw-token node tools/cdp-audit.cjs [url]
 */
const fs = require("node:fs");

const BASE = process.argv[2] || process.env.AA_AUDIT_URL || "https://unitedbeats.net/";
const CDP = process.env.AA_CDP || "http://127.0.0.1:9222";
const TOKEN_FILE = process.env.AA_TOKEN_FILE || "";

const findings = [];
const t0 = Date.now();
const note = (kind, where, detail) => {
	findings.push({ kind, where, detail, at: Date.now() - t0 });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdpSession(ws) {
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

function onEvent(method, params) {
	if (method === "Runtime.consoleAPICalled") {
		const type = params.type;
		if (type === "error" || type === "warning" || type === "assert") {
			const text = (params.args || [])
				.map((a) => a.value ?? a.description ?? "")
				.join(" ")
				.slice(0, 300);
			note(`console.${type}`, "page", text);
		}
	} else if (method === "Runtime.exceptionThrown") {
		const d = params.exceptionDetails || {};
		note("exception", "page", {
			text: String(d.text || "").slice(0, 200),
			url: d.url,
			line: d.lineNumber,
			stack: (d.exception?.callFrames || [])
				.slice(0, 4)
				.map((f) => `${f.functionName}@${f.url}:${f.lineNumber}`)
				.join(" <- ")
				.slice(0, 300),
		});
	} else if (method === "Log.entryAdded") {
		const e = params.entry || {};
		if (e.level === "error" || e.level === "warning")
			note(`log.${e.level}`, e.source || "browser", {
				text: String(e.text || "").slice(0, 300),
				url: e.url,
			});
	} else if (method === "Network.loadingFailed") {
		note("net.failed", "network", {
			url: params.blockedReason || params.type,
			error: String(params.errorText || "").slice(0, 120),
		});
	} else if (method === "Network.responseReceived") {
		const r = params.response || {};
		if (r.status >= 400)
			note(`net.${r.status}`, "network", {
				method: r.requestMethod || "?",
				url: String(r.url || "").slice(0, 160),
			});
	}
}

async function main() {
	// 1. dedicated audit tab (PUT is the modern /json/new verb; GET for older)
	let tab = null;
	for (const method of ["PUT", "GET"]) {
		const r = await fetch(`${CDP}/json/new?${encodeURIComponent(BASE)}`, { method }).catch(() => null);
		if (r?.ok) {
			tab = await r.json().catch(() => null);
			if (tab?.webSocketDebuggerUrl) break;
		}
	}
	if (!tab?.webSocketDebuggerUrl) throw new Error("could not open a dedicated audit tab");
	const tabId = tab.id;
	const report = { url: BASE, tabId, phases: [], findings };

	const ws = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((r, reject) => {
		ws.addEventListener("open", r, { once: true });
		ws.addEventListener("error", reject, { once: true });
	});
	const { send } = cdpSession(ws);

	// 2. telemetry listeners BEFORE any interaction
	for (const domain of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"])
		await send(domain);
	// Focus emulation (hard-won, 2026-12-06 rehearsal): an OCCLUDED Edge window keeps
	// document.visibilityState=hidden, which throttles/freezees in-page fetch + timers;
	// promise-returning Runtime.evaluate then hangs until timeout while sync evals answer
	// instantly. Page.bringToFront alone is INSUFFICIENT (it reorders tabs within Edge, not
	// the OS window). This makes the page believe it is focused regardless of OS state.
	await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
	await send("Page.bringToFront").catch(() => {});
	await sleep(2500); // let first paint + boot fetches settle

	// phase: shell load (unauthenticated state + gate UX)
	const shell = await send("Runtime.evaluate", {
		expression: `(() => ({
			title: document.title,
			areas: [...document.querySelectorAll('[data-view]')].map(b => b.dataset.view),
			gated: document.body.innerText.includes('gated'),
			tooltips: [...document.querySelectorAll('[title]')].length,
			lang: document.documentElement.lang,
		}))()`,
		returnByValue: true,
	});
	report.phases.push({ phase: "shell", result: shell.result?.value });

	// 3. inject the gateway token (if provided) and reload to cross the gate.
	// Verification is a REAL authed call, not a word-match on the page: the
	// product's status banner legitimately says "gated" on a gated DEPLOYMENT
	// even when the visitor holds a valid token (deployment-gated vs
	// visitor-locked-out are different states - the old includes('gated')
	// check could not tell them apart and reported false positives).
	if (TOKEN_FILE && fs.existsSync(TOKEN_FILE)) {
		const token = fs.readFileSync(TOKEN_FILE, "utf8").trim();
		await send("Runtime.evaluate", {
			expression: `localStorage.setItem('angelagent-gateway-token', ${JSON.stringify(token)}); 'stored'`,
		});
		await send("Page.reload", { ignoreCache: true });
		await sleep(3500);
		const after = await send("Runtime.evaluate", {
			expression: `(async () => {
				const t = localStorage.getItem('angelagent-gateway-token') || '';
				if (!t) return { tokenStored: false, authenticated: false };
				const r = await fetch('/api/tenants', { headers: { authorization: 'Bearer ' + t } });
				const body = await r.json().catch(() => ({}));
				return { tokenStored: true, authenticated: r.status === 200 && Array.isArray(body.tenants), status: r.status };
			})()`,
			returnByValue: true,
			awaitPromise: true,
		});
		report.phases.push({ phase: "auth", result: after.result?.value });
	}

	// 4. sweep every workspace area + capture per-area render state
	for (const view of ["console", "automate", "memory", "admin"]) {
		const before = findings.length;
		const state = await send("Runtime.evaluate", {
			expression: `(async () => {
				const btn = document.querySelector('button[data-view="${view}"]');
				if (!btn) return { error: 'nav button missing' };
				btn.click();
				await new Promise(r => setTimeout(r, 1800)); // lazy panels + fetches
				const panel = document.querySelector('.view:not([hidden]), [data-view-panel="${view}"], main');
				return {
					view: '${view}',
					active: btn.classList.contains('active'),
					panelText: (panel?.innerText || '').replace(/\\s+/g, ' ').slice(0, 400),
					empty: (panel?.innerText || '').trim().length < 20,
				};
			})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		report.phases.push({ phase: `view:${view}`, result: state.result?.value, newFindings: findings.length - before });
	}

	// 5. read-only actions per area (NON-DESTRUCTIVE: health/audit/export metadata)
	const before = findings.length;
	const actions = await send("Runtime.evaluate", {
		expression: `(async () => {
			const out = {};
			// Admin: refresh system status + audit + memory backend facts
			const q = async (label, expr) => {
				try { out[label] = await eval(expr); } catch (e) { out[label] = 'ERR ' + e.message.slice(0, 80); }
			};
			// NOTE: raw fetch() does not carry the gateway token - the page's api()
			// helper injects it from localStorage. Route through it (or the
			// header) so an auth miss is a REAL finding, not a driver artifact.
			const authed = "fetch('/api/health', { headers: { authorization: 'Bearer ' + localStorage.getItem('angelagent-gateway-token') } }).then(r => r.json())";
			await q('health', authed.replace('/api/health', '/api/health'));
			await q('memoryBackend', authed.replace('/api/health', '/api/memory/backend'));
			return out;
		})()`,
		awaitPromise: true,
		returnByValue: true,
	});
	report.phases.push({ phase: "actions", result: actions.result?.value, newFindings: findings.length - before });

	// 6. close ONLY our audit tab
	await fetch(`${CDP}/json/close/${tabId}`).catch(() => {});
	ws.close();

	const summary = {
		totalFindings: findings.length,
		byKind: findings.reduce((m, f) => ((m[f.kind] = (m[f.kind] || 0) + 1), m), {}),
	};
	console.log(JSON.stringify({ summary, findings, phases: report.phases }, null, 1));
}

main().catch((e) => {
	console.error("AUDIT DRIVER FAILED:", e.message);
	process.exit(1);
});
