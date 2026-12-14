// tests/grok-adapter.test.js — BEHAVIORAL tests for the Grok surface
// adapter (connectors/extension/adapters/grok.js).
//
// Grok-specific: textarea composer, data-testid message/send markers,
// hosts grok.com + x.com/i/grok. Same DOM shim pattern as
// chatgpt-adapter.test.js / generic-adapter.test.js.
//
//   G-K1: injectReply verifies a message appears in the thread (happy path).
//   G-K2: injectReply returns composer-not-found when no composer exists.
//   G-K3: injectReply returns session-mismatch when targetSession differs.
//   G-K4: injectReply returns account-mismatch when targetAccount differs.
//   G-K5: the adapter's SELECTORS use Grok-specific patterns.
//   G-K6: the adapter is registered in registry.json + manifest.
//
// Run: node --test tests/grok-adapter.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = path.join(root, "connectors", "extension", "adapters", "grok.js");
const REGISTRY = path.join(root, "connectors", "extension", "adapters", "registry.json");
const MANIFEST = path.join(root, "connectors", "extension", "manifest.json");

// ---- DOM shim -------------------------------------------------------------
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
		_attrs: opts.attrs || {},
		querySelector() {
			return null;
		},
		getAttribute(name) {
			return this._attrs[name] ?? null;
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
	};
	return e;
}

function makeEnv({ elements, pathname = "/chat/abc" }) {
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

// ---- G-K1: happy path ------------------------------------------------------
test("G-K1: injectReply verifies a message appears in the thread", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ['textarea[data-testid="composer"]'];
	const send = el({
		selectors: ['button[data-testid="send-button"]'],
		textContent: "Send",
	});
	const elements = [composer, send];
	send._onClick = () => {
		elements.push(
			el({
				selectors: ["[data-testid*='message']"],
				textContent: "↪ hello from bus",
			}),
		);
	};
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hello from bus", "/chat/abc", "");
	assert.equal(res.verified, true);
});

// ---- G-K2: composer-not-found ---------------------------------------------
test("G-K2: injectReply returns composer-not-found when no composer exists", async () => {
	const elements = [
		el({
			selectors: ["[data-testid*='message']"],
			textContent: "turn",
		}),
	];
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/chat/abc", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /composer-not-found/);
});

// ---- G-K3: session-mismatch -----------------------------------------------
test("G-K3: injectReply returns session-mismatch when targetSession differs", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ['textarea[data-testid="composer"]'];
	const send = el({ selectors: ['button[data-testid="send-button"]'] });
	const env = makeEnv({ elements: [composer, send], pathname: "/chat/abc" });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/chat/OTHER", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /session-mismatch/);
});

// ---- G-K4: account-mismatch -----------------------------------------------
test("G-K4: injectReply returns account-mismatch when targetAccount differs", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ['textarea[data-testid="composer"]'];
	const send = el({ selectors: ['button[data-testid="send-button"]'] });
	const env = makeEnv({ elements: [composer, send] });
	const { injectReply } = await loadAdapter(env);
	// the page has no profile element → getAccountKey() returns ""
	// but targetAccount is "someone-else" → mismatch
	const res = await injectReply("hi", "/chat/abc", "someone-else");
	assert.equal(res.verified, false);
	assert.match(res.reason, /account-mismatch/);
});

// ---- G-K5: Grok-specific selectors -----------------------------------------
test("G-K5: the adapter's SELECTORS use Grok-specific patterns", () => {
	const src = fs.readFileSync(ADAPTER, "utf8");
	assert.match(src, /data-testid="composer"/, "Grok composer selector");
	assert.match(src, /data-testid\*='message'/, "Grok message testid selector");
	assert.match(src, /data-testid="send-button"/, "send button testid");
	assert.match(src, /grok\.com/, "Grok host reference");
	assert.match(src, /x\.com\/i\/grok/, "X-embedded Grok host reference");
	// must NOT use ChatGPT-specific selectors
	assert.doesNotMatch(src, /#prompt-textarea/, "no ChatGPT ProseMirror selector");
	assert.doesNotMatch(src, /\.message-card/, "no muse-specific selectors");
});

// ---- G-K6: registered in registry.json + manifest -------------------------
test("G-K6: the adapter is registered in registry.json + manifest", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	const entry = registry.adapters.find((a) => a.name === "grok");
	assert.ok(entry, "grok adapter is registered");
	assert.equal(entry.module, "grok.js");
	assert.ok(Array.isArray(entry.hosts) && entry.hosts.length > 0, "hosts declared");
	for (const h of entry.hosts) {
		assert.notEqual(h, "<all_urls>");
		assert.ok(!h.endsWith("://*"), `host ${h} must not be a scheme wildcard`);
	}

	const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
	for (const h of entry.hosts) {
		assert.ok(
			manifest.host_permissions.includes(h),
			`${h} must be inside manifest host_permissions (§12.3 #6)`,
		);
	}
	// content_scripts must declare grok.js
	const cs = manifest.content_scripts.find((c) => c.js.includes("adapters/grok.js"));
	assert.ok(cs, "content_scripts declares grok.js");
});
