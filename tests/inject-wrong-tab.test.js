// tests/inject-wrong-tab.test.js — wrong-tab reasons continue, not fail
// When multiple tabs of the same surface are open (different threads or
// accounts), session-mismatch and account-mismatch mean "not this tab" and
// the worker must keep looking — not abort with a terminal failure.
// Source-shape checks because worker.js is a service worker with chrome.*
// dependencies (not directly importable in Node tests).
//
//   I-W1: session-mismatch is a continue reason (wrong-tab, try next).
//   I-W2: account-mismatch is a continue reason (wrong-tab, try next).
//   I-W3: composer-not-found is still a continue reason.
//   I-W4: no hardcoded "muse" in user-facing notify strings.
//   I-W5: the no-tab notify uses generic "surface tab" wording.
//   I-W6: adapters emit session-mismatch and account-mismatch reasons.
//
// Run: node --test tests/inject-wrong-tab.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = path.join(root, "connectors", "extension", "worker.js");
const ADAPTERS = path.join(root, "connectors", "extension", "adapters");

// ---- I-W1: session-mismatch continues -------------------------------------
test("I-W1: session-mismatch is a continue reason in injectIntoSurface", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(
		src,
		/res\?\.reason\?\.startsWith\("session-mismatch"\)/,
		"session-mismatch is checked as a continue reason",
	);
});

// ---- I-W2: account-mismatch continues -------------------------------------
test("I-W2: account-mismatch is a continue reason in injectIntoSurface", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(
		src,
		/res\?\.reason\?\.startsWith\("account-mismatch"\)/,
		"account-mismatch is checked as a continue reason",
	);
});

// ---- I-W3: composer-not-found still continues -----------------------------
test("I-W3: composer-not-found is still a continue reason", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(
		src,
		/res\?\.reason\?\.startsWith\("composer-not-found"\)/,
		"composer-not-found remains a continue reason",
	);
});

// ---- I-W4: no hardcoded "muse" in user-facing strings --------------------
test("I-W4: no hardcoded \"muse\" in user-facing notify strings", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	// Extract notify("...") string literals and assert none say "muse".
	const notifyStrings = [...src.matchAll(/notify\(\s*`?"([^"`]+)`?"/g)].map(
		(m) => m[1],
	);
	assert.ok(notifyStrings.length > 0, "worker has notify() calls");
	for (const s of notifyStrings) {
		assert.ok(
			!/muse/i.test(s),
			`notify string "${s}" must not hardcode "muse" (worker is multi-adapter)`,
		);
	}
});

// ---- I-W5: generic "surface tab" wording ---------------------------------
test("I-W5: the no-tab notify uses generic surface-tab wording", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(
		src,
		/No surface tab with a live connector/,
		"no-tab notify says 'surface tab', not 'muse tab'",
	);
});

// ---- I-W6: adapters emit the wrong-tab reasons ---------------------------
test("I-W6: every adapter emits session-mismatch and account-mismatch reasons", () => {
	const files = fs.readdirSync(ADAPTERS).filter((f) => f.endsWith(".js"));
	assert.ok(files.length >= 4, "at least 4 adapters present");
	for (const f of files) {
		const src = fs.readFileSync(path.join(ADAPTERS, f), "utf8");
		assert.match(src, /session-mismatch/, `${f} must emit session-mismatch on wrong session`);
		assert.match(src, /account-mismatch/, `${f} must emit account-mismatch on wrong account`);
	}
});
