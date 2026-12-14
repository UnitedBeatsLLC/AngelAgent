// adapter-inject.test.js - BEHAVIORAL tests for the leg-2 injection path
// (connectors/extension/adapters/muse.js injectReply + the worker's
// fetchAcceptedEnvelope body fetch).
//
// Why this file exists: until 2026-12-08 the adapter had only SOURCE-SHAPE
// checks (connector-v02.test.js greps the file for strings), so a composer
// selector mismatch, a newest-first thread, and an inbox-filter bug all
// shipped green while the live demo sat at injected:false. These tests drive
// the REAL message path through a tiny DOM shim - the content script's own
// chrome.runtime.onMessage listener - not a copy of its logic.
//
// Run: node --test tests/adapter-inject.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = path.join(root, "connectors", "extension", "adapters", "muse.js");
const WORKER = path.join(root, "connectors", "extension", "worker.js");

// ---- DOM shim -------------------------------------------------------------
// The adapter queries by the exact selector strings it knows; each fake
// element declares which of those strings should match it. querySelectorAll
// splits compound lists ("a, b") so both halves match honestly.
class HTMLTextAreaElement {
	constructor() {
		this.tagName = "TEXTAREA";
		this._value = "";
		this.offsetParent = {}; // visible
		this.events = [];
		this.disabled = false;
	}
	focus() {
		this.focused = true;
	}
	dispatchEvent(e) {
		this.events.push(e);
		return true;
	}
	click() {
		if (this._onClick) this._onClick(this);
	}
	getAttribute() {
		return null;
	}
}
// The adapter reaches for the NATIVE value setter (trusted-input path) - the
// shim must expose the same descriptor shape or typeInto would fall through
// to the contenteditable branch.
Object.defineProperty(HTMLTextAreaElement.prototype, "value", {
	get() {
		return this._value;
	},
	set(v) {
		this._value = v;
	},
	configurable: true,
});

function el(opts = {}) {
	const e = {
		selectors: opts.selectors || [],
		textContent: opts.textContent || "",
		tagName: opts.tagName || "DIV",
		disabled: !!opts.disabled,
		offsetParent: {}, // visible
		events: [],
		_value: "",
		focused: false,
		// harvest path reads author/timestamp sub-nodes; fakes carry none
		querySelector() {
			return null;
		},
		focus() {
			this.focused = true;
		},
		dispatchEvent(ev) {
			this.events.push(ev);
			return true;
		},
		click() {
			// _onClick lets tests rebind after construction; opts.onClick is the
			// construction-time default
			if (this._onClick) this._onClick(this);
			else if (opts.onClick) opts.onClick(this);
		},
		getAttribute() {
			return null;
		},
	};
	return e;
}

function makeEnv({
	elements,
	pathname = "/chat/s1",
	textarea,
}) {
	const listeners = [];
	const matchOne = (e, part) => e.selectors.includes(part);
	const parts = (sel) =>
		String(sel)
			.split(",")
			.map((s) => s.trim());
	const document = {
		querySelector(sel) {
			for (const e of elements) {
				if (parts(sel).some((p) => matchOne(e, p))) return e;
			}
			return null;
		},
		querySelectorAll(sel) {
			return elements.filter((e) => parts(sel).some((p) => matchOne(e, p)));
		},
		body: el({ selectors: [] }),
	};
	const env = {
		document,
		pathname,
		elements,
		textarea,
		listeners,
		chrome: {
			runtime: {
				onMessage: {
					addListener(fn) {
						listeners.push(fn);
					},
				},
				sendMessage() {},
				lastError: null,
			},
		},
	};
	return env;
}

// ---- module loader (fresh instance per case: cache-bust query) -----------
let seq = 0;
async function loadAdapter(env) {
	globalThis.document = env.document;
	globalThis.location = { pathname: env.pathname };
	globalThis.chrome = env.chrome;
	globalThis.MutationObserver = class {
		observe() {}
		disconnect() {}
	};
	globalThis.HTMLTextAreaElement = HTMLTextAreaElement;
	await import(pathToFileURL(ADAPTER).href + `?v=${++seq}`);
	assert.ok(env.listeners.length > 0, "content script registered its listener");
	return env.listeners[0];
}

// Drive the listener the way the worker does; resolves with the adapter's
// response object. Also stubs setTimeout so the 20x250ms verify loop runs at
// setImmediate speed (the loop body is what we test, not its cadence).
function sendInject(handler, msg) {
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = (fn) => setImmediate(fn);
	return new Promise((resolve) => {
		const ret = handler(msg, {}, resolve);
		assert.equal(ret, true, "inject-reply handler is async (returns true)");
	}).finally(() => {
		globalThis.setTimeout = realSetTimeout;
	});
}

// ---- the fail-closed gates (§12.3 #1 / #5) -------------------------------

test("inject-reply fails closed on session mismatch - composer untouched", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const env = makeEnv({ elements: [composer] });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text: "hello from coordinator",
		targetSession: "/chat/some-other-session",
		targetAccount: null,
	});
	assert.equal(res.verified, false);
	assert.ok(
		res.reason.startsWith("session-mismatch"),
		`reason names the gate and suggests a fix, got: ${res.reason}`,
	);
	assert.equal(composer._value, "", "must not type into a non-target session");
});

test("inject-reply fails closed on account mismatch", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const account = el({
		selectors: ['[data-testid="account"]'],
		textContent: "acct-A",
	});
	const env = makeEnv({ elements: [composer, account] });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text: "hello",
		targetSession: "/chat/s1",
		targetAccount: "acct-B",
	});
	assert.equal(res.verified, false);
	assert.ok(res.reason.startsWith("account-mismatch"), res.reason);
	assert.equal(composer._value, "", "must not post as an unbound account");
});

test("composer-not-found reason is actionable and the worker keeps looking", async () => {
	// A thread-less muse page: message nodes exist, composer does not.
	const msgNode = el({ selectors: [".message-card"], textContent: "old turn" });
	const env = makeEnv({ elements: [msgNode] });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, { type: "inject-reply", text: "hi" });
	assert.equal(res.verified, false);
	assert.ok(res.reason.startsWith("composer-not-found"), res.reason);
	// The hint must exist AFTER the code so the worker's prefix match keeps
	// treating this as the wrong-tab case while humans still get guidance.
	assert.ok(res.reason.length > "composer-not-found:".length, "hint present");
});

// ---- happy paths ----------------------------------------------------------

test("textarea composer: typed via the native setter, sent, verified", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const send = el({
		selectors: ['button[aria-label*="send" i]'],
		textContent: "Send",
	});
	const before = el({ selectors: [".message-card"], textContent: "prior turn" });
	const elements = [before, composer, send];
	const text = "coordinator reply body";
	// append-style thread: the landing message joins the node list on send
	send._onClick = () => {
		elements.push(
			el({ selectors: [".message-card"], textContent: `↪ ${text}` }),
		);
	};
	const env = makeEnv({ elements });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text,
		targetSession: "/chat/s1",
		targetAccount: null,
	});
	assert.equal(res.verified, true, `got: ${JSON.stringify(res)}`);
	assert.ok(composer._value.includes(text), "text typed through native setter");
	assert.ok(composer._value.startsWith("↪ "), "reply is visually marked");
	assert.ok(
		composer.events.some((e) => e.type === "input"),
		"input event dispatched so framework state sees the edit",
	);
	assert.equal(composer.focused, true, "focus-type-send ordering kept");
});

test("contenteditable composer + label-scan send button", async () => {
	const composer = el({
		selectors: ['div[contenteditable="true"]'],
		tagName: "DIV",
	});
	const send = el({
		// no aria-label, no form - only a visible label (SPA style)
		selectors: ["button"],
		textContent: "Send",
	});
	const elements = [composer, send];
	send._onClick = () => {
		elements.push(
			el({
				selectors: [".message-card"],
				textContent: "↪ rich text reply",
			}),
		);
	};
	// el() builds onClick at construction; rebind cleanly for this case
	const send2 = el({
		selectors: ["button"],
		textContent: "Send",
		onClick: () => {
			elements.push(
				el({
					selectors: [".message-card"],
					textContent: "↪ rich text reply",
				}),
			);
		},
	});
	elements.length = 0;
	elements.push(composer, send2);
	const env = makeEnv({ elements });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text: "rich text reply",
	});
	assert.equal(res.verified, true, `got: ${JSON.stringify(res)}`);
	assert.ok(
		composer.textContent.includes("rich text reply"),
		"contenteditable received the text without innerHTML",
	);
	assert.ok(
		composer.events.some((e) => e.type === "input"),
		"editor frameworks see an input event",
	);
});

test("newest-first thread still verifies (last-node assumption gone)", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const send = el({ selectors: ['button[aria-label*="send" i]'] });
	const old1 = el({ selectors: [".message-card"], textContent: "older turn" });
	const old2 = el({ selectors: [".message-card"], textContent: "oldest turn" });
	const elements = [old1, old2, composer, send];
	send._onClick = () => {
		// newest-first rendering: the fresh message lands at INDEX 0
		elements.unshift(
			el({ selectors: [".message-card"], textContent: "↪ pinned reply" }),
		);
	};
	const env = makeEnv({ elements });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, { type: "inject-reply", text: "pinned reply" });
	assert.equal(
		res.verified,
		true,
		`newest-first must verify too, got: ${JSON.stringify(res)}`,
	);
});

test("message-did-not-appear is reported, never pretended (§1.2 rule 2)", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const send = el({ selectors: ['button[aria-label*="send" i]'] }); // click does nothing
	const elements = [composer, send];
	const env = makeEnv({ elements });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, { type: "inject-reply", text: "vanish" });
	assert.equal(res.verified, false);
	assert.ok(res.reason.startsWith("message-did-not-appear"), res.reason);
	assert.ok(/retry/.test(res.reason), "the reply stays queued - reason says so");
});

test("quoted-needle guard: stale text cannot fake verification", async () => {
	// The needle (first 40 chars) already sits in the thread BEFORE send - a
	// bare text hit would be stale. Only NEW evidence may verify.
	const stale = el({
		selectors: [".message-card"],
		textContent: "quoted: the quick brown fox jumps over the lazy dog",
	});
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const send = el({ selectors: ['button[aria-label*="send" i]'] }); // no-op click
	const env = makeEnv({ elements: [stale, composer, send] });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text: "the quick brown fox jumps over the lazy dog",
	});
	assert.equal(res.verified, false, "stale needle must not verify");
	assert.ok(res.reason.startsWith("message-did-not-appear"), res.reason);
});

// ---- worker body-fetch pin (the cross-machine leg-2 bug) ------------------

test("fetchAcceptedEnvelope filters the inbox by OUR agent id (regression pin)", () => {
	const workerSrc = fs.readFileSync(WORKER, "utf8");
	assert.match(
		workerSrc,
		/fetchAcceptedEnvelope\(\s*res\.id,\s*connector\.agentId,\s*connector\.token,/,
		"call site passes the connector's own agent id to the body fetch",
	);
	assert.ok(
		!/api\/messages\/inbox\?agent=\$\{encodeURIComponent\(id\)\}/.test(workerSrc),
		"the envelope-id inbox filter (leg-2 silent drop) stays gone",
	);
	// reason codes are matched by PREFIX in the worker (they carry hints now)
	assert.ok(
		workerSrc.includes('res?.reason?.startsWith("composer-not-found")'),
		"wrong-tab reason matched by code prefix, not fragile full-string equality",
	);
});

test("adapter keeps its dumb-by-contract boundary", () => {
	const src = fs.readFileSync(ADAPTER, "utf8");
	assert.ok(
		!/\.innerHTML\s*=|\.innerHTML\b\s*\(/.test(src),
		"no innerHTML assignments anywhere in the adapter (comments may name it)",
	);
	assert.ok(
		!/signEnvelope|privateKey|crypto\.subtle/.test(src),
		"adapter never signs or touches key material",
	);
});

test("inject-reply threads channelId to the adapter without breaking injection", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["textarea"];
	const send = el({
		selectors: ['button[aria-label*="send" i]'],
		textContent: "Send",
	});
	const before = el({ selectors: [".message-card"], textContent: "prior turn" });
	const elements = [before, composer, send];
	const text = "channel reply";
	send._onClick = () => {
		elements.push(
			el({ selectors: [".message-card"], textContent: `↪ ${text}` }),
		);
	};
	const env = makeEnv({ elements });
	const handler = await loadAdapter(env);
	const res = await sendInject(handler, {
		type: "inject-reply",
		text,
		targetSession: "/chat/s1",
		targetAccount: null,
		channelId: "chan-42",
	});
	assert.equal(res.verified, true, `got: ${JSON.stringify(res)}`);
	assert.ok(
		fs.readFileSync(ADAPTER, "utf8").includes("msg.channelId"),
		"adapter reads channelId from the inject-reply message (§3 threading)",
	);
});