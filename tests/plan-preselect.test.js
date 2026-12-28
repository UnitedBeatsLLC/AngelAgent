// plan-preselect.test.js - signup plan step reads ?plan=&seats= (55e684f).
//
// Pricing pages (hypernexus.site) carry the visitor's plan choice in the URL.
// This pins the intake: the whitelist (annual|monthly only — never an open
// selector), the seats clamp (1-5 integer), and the HTML controls the code
// drives. The whitelist matters because pPlan is interpolated into a
// querySelector; an open value would be a selector-injection surface.
//
// Run: node --test tests/plan-preselect.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const js = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");

test("plan step exposes the controls the preselection drives", () => {
	assert.ok(html.includes('id="planStep"'), "index.html must expose #planStep");
	assert.ok(html.includes('id="planSeats"'), "index.html must expose #planSeats");
	assert.match(html, /name="planChoice"[^>]*value="monthly"/);
	assert.match(html, /name="planChoice"[^>]*value="annual"/);
});

test("preselection whitelists plan values before they reach querySelector", () => {
	// Exact-value gate, not a sanitizing pass: only these two literals may
	// ever land in the `value='${pPlan}'` selector.
	assert.match(js, /pPlan === "annual" \|\| pPlan === "monthly"/);
	assert.match(js, /input\[name='planChoice'\]\[value='\$\{pPlan\}'\]/);
	// The free-form string must NOT be interpolated without that gate.
	const unguarded = js.match(/querySelector\(`input\[name='planChoice'\]\[value='\$\{[^}]+'\}`\)/g) || [];
	for (const call of unguarded) {
		const idx = js.indexOf(call);
		const prior = js.slice(Math.max(0, idx - 400), idx);
		assert.ok(
			/pPlan === "annual" \|\| pPlan === "monthly"/.test(prior),
			"planChoice selector interpolation must sit behind the annual|monthly whitelist",
		);
	}
});

test("seats intake is clamped to a 1-5 integer", () => {
	assert.match(js, /Number\.isInteger\(pSeats\) && pSeats >= 1 && pSeats <= 5/);
	assert.match(js, /\$\("#planSeats"\)\.value = String\(pSeats\)/);
});
