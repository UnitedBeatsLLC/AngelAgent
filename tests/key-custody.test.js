// key-custody.test.js - R-4: agent-key capture UI (the onboarding key step).
//
// The rehearsal recorded "R-4: no agent-key capture field in onboarding — the
// key generation UI (prod-4) has no place to PUT the keys". The one-time
// private keys were show-once with a manual "store it somewhere" instruction.
// This pins the custody surface: the signup capture button, the Key custody
// panel (list + recovery import + export file), and the security posture that
// makes it acceptable — keys are browser-side ONLY and never sent to the
// server (the server keeps public halves by design).
//
// Run: node --test tests/key-custody.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const js = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");

test("the landing surface exposes the key-custody capture step", () => {
	// The custody panel exists with the full recovery workflow.
	for (const id of ["keyCustodyList", "custodyImportTenant", "custodyImportAgent", "custodyImportPem", "custodyImportBtn", "custodyImportOut"]) {
		assert.ok(html.includes(`id="${id}"`), `index.html must expose #${id}`);
	}
	// Labels describe the custody semantics at the point of use.
	assert.match(html, /Key custody \(agent keys\)/);
	assert.match(html, /keys never touch the server/i);
});

test("the signup flow captures keys into custody instead of only show-once", () => {
	// The provision result rows offer capture (not just copy/show).
	assert.ok(js.includes('"Save to custody"'), "signup key rows must offer Save to custody");
	assert.ok(js.includes("custodyPut("), "capture must route through the custody vault");
	assert.ok(js.includes("✓ in custody"), "captured rows must confirm inline");
});

test("custody is browser-side only — no server round-trip carries a private key", () => {
	// The vault is localStorage-backed: every storage touch routes
	// through AA_STORE (top of app.js), which IS the native localStorage
	// whenever the browser allows site data — the 2026-12-17 storage-
	// resilience adapter. The adapter definition itself must return the
	// native store on a successful probe, so "localStorage-backed"
	// stays pinned one level up instead of at each call site.
	assert.ok(js.includes("AA_STORE.setItem(custodyKey("), "vault must write through the storage adapter");
	assert.ok(js.includes("return localStorage;"), "AA_STORE must be the native localStorage when storage is available");
	assert.ok(js.includes("angelagent:keycustody:"), "vault must use the namespaced key pattern");
	// ...and the custody code path never posts key material: no api()/fetch
	// call in the custody module mentions privateKeyPem. This is the posture
	// that makes the whole feature acceptable (server keeps public halves).
	const moduleStart = js.indexOf("R-4: agent-key custody vault");
	const moduleEnd = js.indexOf("Admin: whitelabel identity");
	const custodyCode = js.slice(moduleStart, moduleEnd);
	assert.ok(moduleStart > -1 && moduleEnd > moduleStart, "custody module must be findable");
	for (const line of custodyCode.split("\n")) {
		if (/api\(|fetch\(/.test(line)) {
			assert.fail(`custody module must not make server calls with keys — found: ${line.trim()}`);
		}
	}
});

// F9 (2026-12-10 QA): the custody intro used `.sub`'s -8px heading margin after
// <summary>, so the two lines collided at wide viewports (1920x1000). Pin the
// details-scoped override so the intro cannot slide back into the summary.
test("key-custody intro does not collide with its summary", () => {
	assert.ok(
		/details\s*>\s*\.sub\s*\{[^}]*margin:\s*6px/.test(css),
		"styles.css must reset .sub's negative heading margin inside <details>",
	);
});
