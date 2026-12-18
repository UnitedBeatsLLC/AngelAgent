// tests/tenant-uimode.test.js — the tenant UI-parity pin contract
// (backend/src/tenant.js model + server.js section route + frontend wiring;
// spec: docs/UI_PARITY_SYSTEM.md §2 "a tenant can ship parity-only branded
// apps"). Pinned here because the pin is a GOVERNANCE surface: a typo that
// slips through parks a branded app in a mode that does not exist, and a
// missing boot wiring silently loses the pin.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultTenant, validateTenant } from "../backend/src/tenant.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
const server = fs.readFileSync(path.join(root, "backend/src/server.js"), "utf8");

test("the default tenant pins parity (the safe whitelabel default)", () => {
	assert.equal(defaultTenant().uiMode, "parity");
});

test("validateTenant: both modes pass, anything else fails closed", () => {
	assert.deepEqual(validateTenant({ ...defaultTenant(), uiMode: "parity" }), []);
	assert.deepEqual(validateTenant({ ...defaultTenant(), uiMode: "enhanced" }), []);
	// Unknown string, wrong type, and empty value are all rejections - the
	// admin API must 400 on these, never store them.
	for (const bad of ["super", "", 42, null, ["enhanced"]]) {
		const errs = validateTenant({ ...defaultTenant(), uiMode: bad });
		assert.ok(errs.some((e) => e.includes("uiMode")), `should reject ${JSON.stringify(bad)}`);
	}
});

test("the section route serves and validates uiMode fail-closed", () => {
	// The GET/PUT section regex must include uiMode...
	assert.match(server, /brand\|persona\|roles\|provider\|uiMode/);
	// ...and the PUT handler gates it with the same both-layers shape as
	// persona/roles (explicit check + whole-tenant validateTenant below).
	assert.ok(server.includes('"uiMode"'), "the PUT branch must name the uiMode section");
	assert.match(server, /tenant\.uiMode must be/);
});

test("the admin UI carries the interface-mode control RETIRED (Dec 18 2026 ruling)", () => {
	assert.ok(html.includes('id="wlUiMode"'), "index.html must carry the select");
	// Robert retired the mode switch Dec 18 2026: the control stays in
	// the form (the backend field is still accepted) but is disabled,
	// and the annotation says plainly that there is no mode anymore.
	assert.ok(html.includes('<select id="wlUiMode" disabled>'), "the retired control must be disabled");
	assert.match(html, /Retired Dec 18 2026: all features are always shown/,
		"the annotation must record the retirement and its terms");
});

test("wiring: load, save, and the boot-time tenant pin all reach AAUi", () => {
	// Boot pin: loadTenant hands the tenant's mode to ui_mode.js.
	assert.ok(app.includes("AAUi.setTenantMode(t.uiMode)"),
		"loadTenant must apply the tenant pin via setTenantMode");
	// Load: the whitelabel form fetches the section.
	assert.ok(app.includes('/api/tenant/uiMode'), "loadWhitelabel must GET the section");
	// Save: the single Save button persists the mode and says so honestly.
	assert.ok(app.includes('body: JSON.stringify({ uiMode: $("#wlUiMode").value })'),
		"the brand save must persist uiMode alongside the brand");
	assert.match(app, /interface mode saved|interface mode REJECTED/,
		"the status line must report the mode save outcome");
});