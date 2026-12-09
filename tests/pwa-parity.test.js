// tests/pwa-parity.test.js — the PWA/mobile parity budget
// (docs/UI_PARITY_SYSTEM.md §6). The reference products ship seamless mobile
// chrome and 44px-class touch targets; this pins the two drift-prone facts:
//
//   1. theme-color DISCIPLINE: the browser-chrome tint must equal the app's
//      real first paint. It drifted twice silently (meta kept the retired
//      dark #0b0d10, manifest said brand purple #6d28d9 while the app paints
//      #ffffff) — mobile chrome painted dark against a white app.
//   2. the touch-target floor under coarse pointers.
//
// Plus the manifest's install-prompt completeness (PLAN.md P5 install moment).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
const manifest = JSON.parse(
	fs.readFileSync(path.join(root, "frontend/manifest.webmanifest"), "utf8"),
);

const hex = (s) => String(s).trim().toLowerCase();

test("theme-color: meta == manifest == the app's real first paint", () => {
	const meta = html.match(/<meta name="theme-color" content="([^"]+)" \/>/);
	assert.ok(meta, "index.html must carry a theme-color meta");
	// The real first paint is styles.css's --bg token.
	const bg = css.match(/--bg:\s*(#[0-9a-fA-F]{3,8})/);
	assert.ok(bg, "styles.css must define --bg");
	assert.equal(hex(meta[1]), hex(bg[1]),
		"theme-color meta must match the app background (mobile chrome seam otherwise)");
	assert.equal(hex(manifest.theme_color), hex(bg[1]),
		"manifest theme_color must match the app background too");
	assert.equal(hex(manifest.background_color), hex(bg[1]),
		"manifest background_color (splash) must match the app background");
});

test("touch targets: 44px-class floor under coarse pointers", () => {
	assert.match(css, /@media \(pointer: coarse\)/,
		"styles.css must scope a coarse-pointer block");
	assert.match(css, /min-height: 2\.75rem/,
		"the floor must be 2.75rem = 44px at a 16px root");
	// The floor must cover the real action surfaces, not just buttons.
	for (const sel of ["button", "select", "textarea"]) {
		assert.ok(css.includes(sel), `the coarse-pointer floor must cover ${sel}`);
	}
});

test("manifest carries the install-prompt essentials (PLAN.md P5)", () => {
	assert.ok(manifest.name, "name");
	assert.ok(manifest.short_name, "short_name");
	assert.ok(manifest.start_url, "start_url");
	assert.equal(manifest.display, "standalone", "display must be standalone");
	assert.ok(manifest.description, "description");
	const icons = manifest.icons || [];
	assert.ok(icons.length > 0, "at least one icon");
	assert.ok(
		icons.some((i) => String(i.purpose || "").includes("maskable")),
		"at least one maskable icon (Android install)",
	);
});

test("the viewport meta keeps mobile scaling honest", () => {
	assert.match(html, /<meta name="viewport" content="[^"]*width=device-width[^"]*" \/>/);
});
