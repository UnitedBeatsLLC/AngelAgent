#!/usr/bin/env node
// tools/cdp.mjs — minimal CDP (Chrome DevTools Protocol) client for the Edge
// automation browser on 127.0.0.1:9222. Used by autonomous lanes to coordinate
// with muse.ai / ChatGPT / Gemini tabs without a heavyweight automation stack.
//
// Commands:
//   node tools/cdp.mjs targets                     # list page targets
//   node tools/cdp.mjs open <url>                  # open a new tab
//   node tools/cdp.mjs eval <urlSubstr> <js>       # Runtime.evaluate JS in a tab
//   node tools/cdp.mjs post <urlSubstr> <message>  # type into the composer and click Send
//
// post() is deliberately heuristic: each site rejects synthetic DOM events
// differently (muse.ai needs trusted input), so we (1) focus the composer via a
// real CDP mouse click at its center, (2) insert text through Input.insertText
// (trusted IME-level input — survives frameworks that filter JS key events),
// (3) click the Send button the same way. That chain works on muse.ai,
// ChatGPT, and Gemini (verified pattern across lanes).
// Main-module guard (2026-12-08): importing this file used to RUN the CLI
// dispatch and process.exit() — any script importing it died silently with
// "usage:" on stdout. Importing is now side-effect free; the CLI still works.
import { pathToFileURL } from "node:url";

const CDP = "http://127.0.0.1:9222";

// Library exports (2026-12-08): the CLI IIFE below still works unchanged, but
// scripts like tools/muse-peek.mjs need the functions as a module. Function
// declarations hoist, so this is valid regardless of placement.
export { targets, ws, wsEvents, withPage, clickEl, post };

const cmd = process.argv[2];
const arg1 = process.argv[3];
const arg2 = process.argv.slice(4).join(" ");

async function targets() {
	const r = await fetch(`${CDP}/json/list`);
	return (await r.json()).filter((t) => t.type === "page");
}

function ws(url) {
	// Node 22 ships a global WebSocket client.
	return new Promise((resolve, reject) => {
		const sock = new WebSocket(url);
		let id = 0;
		const pending = new Map();
		sock.onopen = () =>
			resolve({
				send(method, params = {}) {
					return new Promise((res, rej) => {
						const mid = ++id;
						pending.set(mid, { res, rej });
						sock.send(JSON.stringify({ id: mid, method, params }));
					});
				},
				close: () => sock.close(),
			});
		sock.onmessage = (e) => {
			// Defensive parse: one malformed frame must not kill the handler and
			// strand every pending promise on the connection.
			let msg;
			try {
				msg = JSON.parse(e.data);
			} catch {
				return;
			}
			if (msg.id && pending.has(msg.id)) {
				const { res, rej } = pending.get(msg.id);
				pending.delete(msg.id);
				msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
			}
		};
		sock.onerror = (err) => reject(err);
	});
}

// wsEvents: like ws(), but unsolicited CDP EVENTS (Runtime.consoleAPICalled,
// Runtime.exceptionThrown, Log.entryAdded, Network.loadingFailed,
// Network.responseReceived...) are dispatched to registered handlers instead
// of being dropped. ws() resolves only request/response by id, so any audit
// that must HEAR the page (error sweeps) needs this variant. Additive on
// purpose: existing ws() callers keep their exact behavior.
function wsEvents(url) {
	return new Promise((resolve, reject) => {
		const sock = new WebSocket(url);
		let id = 0;
		const pending = new Map();
		const listeners = new Map(); // method -> [fn]
		sock.onopen = () =>
			resolve({
				send(method, params = {}) {
					return new Promise((res, rej) => {
						const mid = ++id;
						pending.set(mid, { res, rej });
						sock.send(JSON.stringify({ id: mid, method, params }));
					});
				},
				on(method, fn) {
					if (!listeners.has(method)) listeners.set(method, []);
					listeners.get(method).push(fn);
				},
				close: () => sock.close(),
			});
		sock.onmessage = (e) => {
			// Defensive parse: one malformed frame must not kill the handler and
			// strand every pending promise on the connection.
			let msg;
			try {
				msg = JSON.parse(e.data);
			} catch {
				return;
			}
			if (msg.id && pending.has(msg.id)) {
				const { res, rej } = pending.get(msg.id);
				pending.delete(msg.id);
				msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
				return;
			}
			// Event fan-out: a listener that throws must not take down the socket
			// (the sweep is the thing being kept alive, not the handlers).
			if (msg.method) {
				for (const fn of listeners.get(msg.method) || []) {
					try {
						fn(msg.params);
					} catch {
						/* keep listening */
					}
				}
			}
		};
		sock.onerror = (err) => reject(err);
	});
}

async function withPage(urlSubstr, fn) {
	const list = await targets();
	const t = list.find(
		(x) =>
			x.url.includes(urlSubstr) ||
			(x.title || "").toLowerCase().includes(urlSubstr.toLowerCase()),
	);
	if (!t)
		throw new Error(
			`no page target matching "${urlSubstr}" (have: ${list.map((x) => x.url.slice(0, 60)).join(", ")})`,
		);
	const c = await ws(t.webSocketDebuggerUrl);
	try {
		return await fn(c, t);
	} finally {
		c.close();
	}
}

// evalIn: run JS in the page and return the JSON result.
const evalIn = (c, js) =>
	c
		.send("Runtime.evaluate", {
			expression: js,
			returnByValue: true,
			awaitPromise: true,
		})
		.then((r) => r.result?.value);

// clickEl: trusted mouse click at an element's center (real Input events, not
// DOM .click() — sites that ignore synthetic events still accept these).
async function clickEl(c, selectorJs) {
	const box = await evalIn(
		c,
		`(() => { const el = ${selectorJs}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
	);
	if (!box) throw new Error("click target not found");
	await c.send("Input.dispatchMouseEvent", {
		type: "mousePressed",
		x: box.x,
		y: box.y,
		button: "left",
		clickCount: 1,
	});
	await c.send("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		x: box.x,
		y: box.y,
		button: "left",
		clickCount: 1,
	});
	return box;
}

// Composer + Send-button locators per site. Order matters: first match wins.
const COMPOSERS = [
	"document.querySelector('[contenteditable=\"true\"]')",
	"document.querySelector('textarea')",
];
const SENDERS = [
	"document.querySelector('button[aria-label=\"Send\"]')",
	"document.querySelector('button[aria-label=\"Send message\"]')",
	"document.querySelector('button[aria-label*=\"Send\"]')",
	"[...document.querySelectorAll('button')].find(b => /^send$/i.test((b.textContent || '').trim()))",
	"[...document.querySelectorAll('button')].find(b => /send/i.test(b.getAttribute('aria-label') || ''))",
];

async function post(urlSubstr, message) {
	await withPage(urlSubstr, async (c) => {
		await c.send("Page.bringToFront").catch(() => {});
		// See tools/cdp-audit.cjs note (2026-12-06): bringToFront alone is insufficient when the
		// Edge WINDOW is occluded — hidden visibilityState throttles fetch/timers to a hang.
		await c.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
		// 1) focus the composer with a real click
		let clicked = null;
		for (const sel of COMPOSERS) {
			try {
				clicked = await clickEl(c, sel);
				if (clicked) break;
			} catch {
				/* try next */
			}
		}
		if (!clicked) throw new Error("composer not found");
		await new Promise((r) => setTimeout(r, 300));
		// 2) trusted text insertion (IME-level; survives synthetic-event filters)
		await c.send("Input.insertText", { text: message });
		await new Promise((r) => setTimeout(r, 300));
		// 3) click Send
		let sent = false;
		for (const sel of SENDERS) {
			try {
				const disabled = await evalIn(
					c,
					`(() => { const el = ${sel}; return el ? !!el.disabled : null; })()`,
				);
				if (disabled === null || disabled === true) continue;
				await clickEl(c, sel);
				sent = true;
				break;
			} catch {
				/* try next */
			}
		}
		if (!sent) throw new Error("send button not found or disabled");
		console.log(`posted to ${urlSubstr} (${message.length} chars)`);
	});
}

const isMain =
	process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain)
	(async () => {
		try {
			if (cmd === "targets") {
			for (const t of await targets()) console.log(`${t.title} | ${t.url}`);
		} else if (cmd === "open") {
			// Guard added 2026-12-08: a RELATIVE path here gets MSYS-mangled by
			// git-bash (`/dashboard/settings` -> `c/Program Files/Git/dashboard/
			// settings`) and lands as a garbage tab URL (observed live:
			// `https://...sitec/Program Files/Git/dashboard/settings`). Refuse
			// anything that is not an absolute URL with a known scheme.
			if (!arg1 || !/^(https?|file|about|data):/i.test(arg1)) {
				throw new Error(
					`open requires an ABSOLUTE url (got ${JSON.stringify(arg1)}). ` +
					"Relative paths are mangled by git-bash MSYS path conversion - " +
					"pass a full https://... URL (or set MSYS_NO_PATHCONV=1 in the caller).",
				);
			}
			const list = await targets();
			if (!list.length) throw new Error("no page target to piggyback on");
			const c = await ws(list[0].webSocketDebuggerUrl);
			const created = await c.send("Target.createTarget", { url: arg1 });
			c.close();
			console.log(`opened ${arg1} (target ${created.targetId})`);
		} else if (cmd === "eval") {
			console.log(
				JSON.stringify(await withPage(arg1, (c) => evalIn(c, arg2)), null, 2),
			);
		} else if (cmd === "post") {
			await post(arg1, arg2);
		} else {
			console.error(
				"usage: cdp.mjs targets | open <url> | eval <urlSubstr> <js> | post <urlSubstr> <message>",
			);
			process.exit(2);
		}
		process.exit(0);
	} catch (err) {
		console.error("cdp.mjs:", err.message);
		process.exit(1);
	}
})();
