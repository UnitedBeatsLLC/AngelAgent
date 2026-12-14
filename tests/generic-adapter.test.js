// tests/generic-adapter.test.js — BEHAVIORAL tests for the generic web-chat
// adapter (connectors/extension/adapters/generic.js).
//
// The generic adapter is the template for standard web chat UIs (§1.2).
// These tests drive the REAL content-script path through the same DOM shim
// pattern as adapter-inject.test.js — not a copy of its logic.
//
//   G-A1: injectReply verifies a message appears in the thread (happy path).
//   G-A2: injectReply returns composer-not-found when no composer exists.
//   G-A3: injectReply returns session-mismatch when targetSession differs.
//   G-A4: injectReply returns account-mismatch when targetAccount differs.
//   G-A5: the adapter's SELECTORS use generic heuristic patterns.
//   G-A6: the adapter is registered in registry.json.
//
// Run: node --test tests/generic-adapter.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = path.join(root, "connectors", "extension", "adapters", "generic.js");
const REGISTRY = path.join(root, "connectors", "extension", "adapters", "registry.json");

// ---- DOM shim (same pattern as adapter-inject.test.js) --------------------
class HTMLTextAreaElement {
	constructor() {
		this.tagName = "TEXTAREA";
		this._value = "";
		this.offsetParent = {};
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
		offsetParent: {},
		events: [],
		_value: "",
		focused: false,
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
			if (this._onClick) this._onClick(this);
			else if (opts.onClick) opts.onClick(this);
		},
		getAttribute() {
			return null;
		},
	};
	return e;
}

function makeEnv({ elements, pathname = "/chat/s1" }) {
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
		listeners,
		chrome: {
			runtime: {
				onMessage: {
					addListener(fn) {
						listeners.push(fn);
					},
				},
				sendMessage(_msg, cb) {
					if (cb) cb();
				},
				lastError: null,
			},
		},
		location: { pathname },
		fetch: () => Promise.reject(new Error("no native API")),
		InputEvent: class InputEvent extends Event {
			constructor(type, opts = {}) {
				super(type);
				this.data = opts.data;
			}
		},
		HTMLTextAreaElement,
		HTMLTextAreaElementDescriptor: Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		),
	};
	return env;
}

async function loadAdapter(env) {
	const src = fs.readFileSync(ADAPTER, "utf8");
	const fn = new Function(
		"chrome",
		"document",
		"location",
		"fetch",
		"InputEvent",
		"HTMLTextAreaElement",
		"MutationObserver",
		src + "\nreturn { injectReply };",
	);
	return fn(
		env.chrome,
		env.document,
		env.location,
		env.fetch,
		env.InputEvent,
		env.HTMLTextAreaElement,
		class {
			observe() {}
		},
	);
}

function sendInject(listeners, text, targetSession = "/chat/s1", targetAccount = "") {
	return new Promise((resolve) => {
		for (const fn of listeners) {
			fn(
				{ type: "inject-reply", text, targetSession, targetAccount, channelId: "" },
				{},
				resolve,
			);
		}
	});
}

// ---- G-A1: happy path ------------------------------------------------------
test("G-A1: injectReply verifies a message appears in the thread", async () => {
	const composer = new HTMLTextAreaElement();
	const send = el({
		selectors: ['button[aria-label*="send" i]'],
		textContent: "Send",
	});
	send._onClick = () => {
		elements.push(
			el({ selectors: ["[data-message]"], textContent: "↪ hello from bus" }),
		);
	};
	const elements = [
		el({ selectors: ["[data-message]"], textContent: "existing turn" }),
		composer,
		send,
	];
	// composer needs to match the generic selector list
	composer.selectors = ["textarea"];
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hello from bus", "/chat/s1", "");
	assert.equal(res.verified, true);
});

// ---- G-A2: composer-not-found ---------------------------------------------
test("G-A2: injectReply returns composer-not-found when no composer exists", async () => {
	const elements = [el({ selectors: ["[data-message]"], textContent: "turn" })];
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/chat/s1", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /composer-not-found/);
});

// ---- G-A3: session-mismatch -----------------------------------------------
test("G-A3: injectReply returns session-mismatch when targetSession differs", async () => {
	const elements = [el({ selectors: ["textarea"] }), el({ selectors: ['button[aria-label*="send" i]'] })];
	const env = makeEnv({ elements, pathname: "/chat/s1" });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/chat/OTHER", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /session-mismatch/);
});

// ---- G-A4: account-mismatch -----------------------------------------------
test("G-A4: injectReply returns account-mismatch when targetAccount differs", async () => {
	const elements = [el({ selectors: ["textarea"] }), el({ selectors: ['button[aria-label*="send" i]'] })];
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	// the page has no account element → getAccountKey() returns ""
	// but targetAccount is "someone-else" → mismatch
	const res = await injectReply("hi", "/chat/s1", "someone-else");
	assert.equal(res.verified, false);
	assert.match(res.reason, /account-mismatch/);
});

// ---- G-A5: generic selectors ----------------------------------------------
test("G-A5: the adapter's SELECTORS use generic heuristic patterns", () => {
	const src = fs.readFileSync(ADAPTER, "utf8");
	// generic adapter must use heuristic message patterns, not site-specific ones
	assert.match(src, /\[data-message\]/, "generic message selector");
	assert.match(src, /\.message/, "generic .message class selector");
	assert.match(src, /textarea/, "generic textarea composer fallback");
	assert.match(src, /contenteditable/, "generic contenteditable composer");
	// must NOT hardcode muse.ai selectors
	assert.doesNotMatch(src, /\.message-card/, "no muse-specific selectors");
	assert.doesNotMatch(src, /\.msg-name/, "no muse-specific selectors");
});

// ---- G-A6: registered in registry.json ------------------------------------
test("G-A6: the adapter is registered in registry.json", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	const entry = registry.adapters.find((a) => a.name === "generic");
	assert.ok(entry, "generic adapter is registered");
	assert.equal(entry.module, "generic.js");
	assert.ok(Array.isArray(entry.hosts) && entry.hosts.length > 0, "hosts declared");
	// §12.3 #6: never <all_urls> or scheme-wide wildcard
	for (const h of entry.hosts) {
		assert.notEqual(h, "<all_urls>");
		assert.ok(!h.endsWith("://*"), `host ${h} must not be a scheme wildcard`);
	}
});
