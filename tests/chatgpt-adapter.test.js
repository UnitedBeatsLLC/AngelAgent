// tests/chatgpt-adapter.test.js — BEHAVIORAL tests for the ChatGPT surface
// adapter (connectors/extension/adapters/chatgpt.js).
//
// ChatGPT-specific: ProseMirror composer (#prompt-textarea),
// data-message-author-role for author, data-testid="send-button".
// Same DOM shim pattern as adapter-inject.test.js / generic-adapter.test.js.
//
//   C-G1: injectReply verifies a message appears in the thread (happy path).
//   C-G2: injectReply returns composer-not-found when no composer exists.
//   C-G3: injectReply returns session-mismatch when targetSession differs.
//   C-G4: injectReply returns account-mismatch when targetAccount differs.
//   C-G5: the adapter's SELECTORS use ChatGPT-specific patterns.
//   C-G6: the adapter is registered in registry.json + manifest.
//
// Run: node --test tests/chatgpt-adapter.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = path.join(root, "connectors", "extension", "adapters", "chatgpt.js");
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

function makeEnv({ elements, pathname = "/c/abc" }) {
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

// ---- C-G1: happy path ------------------------------------------------------
test("C-G1: injectReply verifies a message appears in the thread", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["#prompt-textarea"];
	const send = el({
		selectors: ['button[data-testid="send-button"]'],
		textContent: "Send",
	});
	const elements = [composer, send];
	send._onClick = () => {
		elements.push(
			el({
				selectors: ["[data-message-author-role]"],
				textContent: "↪ hello from bus",
				attrs: { "data-message-author-role": "user" },
			}),
		);
	};
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hello from bus", "/c/abc", "");
	assert.equal(res.verified, true);
});

// ---- C-G2: composer-not-found ---------------------------------------------
test("C-G2: injectReply returns composer-not-found when no composer exists", async () => {
	const elements = [
		el({
			selectors: ["[data-message-author-role]"],
			textContent: "turn",
			attrs: { "data-message-author-role": "user" },
		}),
	];
	const env = makeEnv({ elements });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/c/abc", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /composer-not-found/);
});

// ---- C-G3: session-mismatch -----------------------------------------------
test("C-G3: injectReply returns session-mismatch when targetSession differs", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["#prompt-textarea"];
	const send = el({ selectors: ['button[data-testid="send-button"]'] });
	const env = makeEnv({ elements: [composer, send], pathname: "/c/abc" });
	const { injectReply } = await loadAdapter(env);
	const res = await injectReply("hi", "/c/OTHER", "");
	assert.equal(res.verified, false);
	assert.match(res.reason, /session-mismatch/);
});

// ---- C-G4: account-mismatch -----------------------------------------------
test("C-G4: injectReply returns account-mismatch when targetAccount differs", async () => {
	const composer = new HTMLTextAreaElement();
	composer.selectors = ["#prompt-textarea"];
	const send = el({ selectors: ['button[data-testid="send-button"]'] });
	const env = makeEnv({ elements: [composer, send] });
	const { injectReply } = await loadAdapter(env);
	// the page has no profile element → getAccountKey() returns ""
	// but targetAccount is "someone-else" → mismatch
	const res = await injectReply("hi", "/c/abc", "someone-else");
	assert.equal(res.verified, false);
	assert.match(res.reason, /account-mismatch/);
});

// ---- C-G5: ChatGPT-specific selectors -------------------------------------
test("C-G5: the adapter's SELECTORS use ChatGPT-specific patterns", () => {
	const src = fs.readFileSync(ADAPTER, "utf8");
	assert.match(src, /#prompt-textarea/, "ProseMirror composer selector");
	assert.match(src, /data-message-author-role/, "role attribute selector");
	assert.match(src, /data-testid="send-button"/, "send button testid");
	assert.match(src, /data-message-author-role.*user.*assistant/, "role harvest maps user/assistant");
	// must NOT use muse-specific selectors
	assert.doesNotMatch(src, /\.message-card/, "no muse-specific selectors");
});

// ---- C-G6: registered in registry.json + manifest -------------------------
test("C-G6: the adapter is registered in registry.json + manifest", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	const entry = registry.adapters.find((a) => a.name === "chatgpt");
	assert.ok(entry, "chatgpt adapter is registered");
	assert.equal(entry.module, "chatgpt.js");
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
	// content_scripts must declare chatgpt.js
	const cs = manifest.content_scripts.find((c) => c.js.includes("adapters/chatgpt.js"));
	assert.ok(cs, "content_scripts declares chatgpt.js");
});
