// tests/ui-mode.test.js — contract tests for the UI parity flag
// (frontend/ui_mode.js, spec: docs/UI_PARITY_SYSTEM.md).
//
// The hard contract these pin:
//   1. parity is the TOTAL default — no input, bad input, or blocked storage
//      ever parks the UI in enhanced mode;
//   2. the tier order is URL > localStorage > tenant > default;
//   3. only whitelisted mode strings are honored at every tier (a stale or
//      hand-edited store cannot select a mode that does not exist).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveUiMode, isEnhancedMode, UI_MODES, STORAGE_KEY } from "../frontend/ui_mode.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("parity is the default with no signals at all", () => {
	assert.equal(resolveUiMode("", null, null), "parity");
	assert.equal(resolveUiMode(), "parity");
});

test("tier order: URL beats stored beats tenant", () => {
	assert.equal(resolveUiMode("?ui=enhanced", "parity", "parity"), "enhanced");
	assert.equal(resolveUiMode("?ui=parity", "enhanced", "enhanced"), "parity");
	assert.equal(resolveUiMode("?other=1", "enhanced", "parity"), "enhanced");
	assert.equal(resolveUiMode("?other=1", null, "enhanced"), "enhanced");
});

test("unrecognized values fall through instead of erroring", () => {
	// A stale localStorage row or hand-edited ?ui= must never select a mode
	// that does not exist — the fall-through lands on the hard default.
	assert.equal(resolveUiMode("?ui=super", "invalid", "junk"), "parity");
	assert.equal(resolveUiMode("?ui=", "", ""), "parity");
	assert.equal(resolveUiMode("?ui=PARITY", null, null), "parity");
	// ...but a valid lower tier still applies when the upper tier is junk.
	assert.equal(resolveUiMode("?ui=super", "enhanced", null), "enhanced");
});

test("isEnhancedMode matches exactly the enhanced mode", () => {
	assert.equal(isEnhancedMode("enhanced"), true);
	assert.equal(isEnhancedMode("parity"), false);
	assert.equal(isEnhancedMode(null), false);
});

test("the exported vocabulary is the whole vocabulary", () => {
	assert.deepEqual(UI_MODES, ["parity", "enhanced"]);
	assert.equal(STORAGE_KEY, "angelagent-ui-mode");
});

// F6 (2026-12-10 QA): the enhanced-features toggle desynced across tabs —
// localStorage is shared but each tab only republished on its own setMode().
// Pin the storage-event sync so a refactor cannot drop it again.
test("cross-tab toggle sync: storage events on the UI key republish the mode", () => {
	const src = fs.readFileSync(path.join(root, "frontend", "ui_mode.js"), "utf8");
	assert.ok(
		/addEventListener\("storage"/.test(src),
		"installUiMode must listen for cross-tab storage events",
	);
	assert.ok(
		/e\.key !== STORAGE_KEY/.test(src) || /e\.key !== null && e\.key !== STORAGE_KEY/.test(src),
		"the storage handler must filter to the UI-mode key (or a full clear)",
	);
	assert.ok(
		/getElementById\("uiModeToggle"\)/.test(src),
		"the storage handler must refresh the toggle checkbox, not only <html data-ui-mode>",
	);
});
