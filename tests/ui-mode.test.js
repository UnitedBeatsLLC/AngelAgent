// tests/ui-mode.test.js — contract tests for the RETIRED UI mode flag
// (frontend/ui_mode.js, spec: docs/UI_PARITY_SYSTEM.md — see its
// REVERSED banner).
//
// Robert ruled Dec 18, 2026: the parity/enhanced switch is retired
// fleet-wide. AngelAgent ALWAYS shows all functionality; nothing is
// gated behind a mode switch. ui_mode.js remains only so existing
// call sites keep working, permanently publishing the full surface.
// The hard contract these pin NOW:
//   1. the resolved mode is ALWAYS "enhanced" (the full surface), for
//      every input — no signal, junk signal, or tier can park the UI
//      in the reduced "parity" surface ever again;
//   2. no toggle is mounted and no storage-event sync exists — the
//      switch cannot quietly come back;
//   3. the exported vocabulary stays for call-site compatibility.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveUiMode, isEnhancedMode, UI_MODES, STORAGE_KEY } from "../frontend/ui_mode.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("the full surface is the only surface: no signals at all", () => {
	assert.equal(resolveUiMode("", null, null), "enhanced");
	assert.equal(resolveUiMode(), "enhanced");
});

test("no tier can select the reduced surface anymore", () => {
	assert.equal(resolveUiMode("?ui=enhanced", "parity", "parity"), "enhanced");
	assert.equal(resolveUiMode("?ui=parity", "enhanced", "enhanced"), "enhanced");
	assert.equal(resolveUiMode("?other=1", "parity", "parity"), "enhanced");
	assert.equal(resolveUiMode("?other=1", null, "parity"), "enhanced");
});

test("unrecognized values change nothing", () => {
	assert.equal(resolveUiMode("?ui=super", "invalid", "junk"), "enhanced");
	assert.equal(resolveUiMode("?ui=", "", ""), "enhanced");
	assert.equal(resolveUiMode("?ui=PARITY", null, null), "enhanced");
});

test("isEnhancedMode is always true", () => {
	assert.equal(isEnhancedMode("enhanced"), true);
	assert.equal(isEnhancedMode("parity"), true);
	assert.equal(isEnhancedMode(null), true);
	assert.equal(isEnhancedMode(), true);
});

test("the exported vocabulary is kept for call-site compatibility", () => {
	assert.deepEqual(UI_MODES, ["parity", "enhanced"]);
	assert.equal(STORAGE_KEY, "angelagent-ui-mode");
});

// The switch stays gone: a refactor must not resurrect the toggle, the
// storage listener, or a mode-dependent publish.
test("no toggle, no storage sync, publish is unconditional", () => {
	const src = fs.readFileSync(path.join(root, "frontend", "ui_mode.js"), "utf8");
	assert.ok(
		!/addEventListener\("storage"/.test(src),
		"the retired module must not listen for cross-tab storage events",
	);
	assert.ok(
		!/uiModeToggle/.test(src),
		"the retired module must not mount or refresh a mode toggle",
	);
	assert.ok(
		/dataset\.uiMode = "enhanced"/.test(src),
		"installUiMode must publish the full surface unconditionally",
	);
});
