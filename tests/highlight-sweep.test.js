// tests/highlight-sweep.test.js - the highlight hue sweep (Robert,
// Dec 19, 2026): the house highlight drifts through the full hue wheel
// every 8 seconds from ONE animated source (--hue), so every highlight
// (all of them read var(--brand)) stays in sync. Saturation/lightness
// are the standing brass values; tenant brand colors are not swept;
// prefers-reduced-motion disables the sweep.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "frontend/styles.css"), "utf8");
const app = readFileSync(join(root, "frontend/app.js"), "utf8");

test("S-1 --hue is a registered angle property resting at the brass hue", () => {
	assert.match(css, /@property --hue \{\s*syntax: "<angle>";/);
	assert.match(css, /initial-value: 43deg;/);
});

test("S-2 --brand derives from --hue at the standing brass S/L", () => {
	assert.match(css, /--brand: hsl\(var\(--hue\) 63\.7% 33\.5%\);/);
	assert.match(css, /--brand-soft: color-mix\(in srgb, var\(--brand\) 10%, white\);/);
	assert.doesNotMatch(css, /--brand: #/);
});

test("S-3 the sweep runs a full wheel over 8s, linear, infinite", () => {
	assert.match(css, /animation: hue-sweep 8s linear infinite;/);
	assert.match(css, /from \{ --hue: 43deg; \}/);
	assert.match(css, /to \{ --hue: 403deg; \}/);
});

test("S-4 reduced motion disables the sweep in CSS and in the JS fallback", () => {
	assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{ animation: none; \}/);
	assert.match(app, /prefers-reduced-motion: reduce/);
	assert.match(app, /sweepReduced/);
});

test("S-5 JS fallback drives --hue only where @property is unavailable", () => {
	assert.match(app, /CSSPropertyRule/);
	assert.match(app, /registerProperty/);
	assert.match(app, /setProperty\("--hue"/);
	assert.match(app, /8000/);
});
test("S-6 platform-default brand colors do NOT pin --brand (the sweep stays visible)", () => {
	assert.match(app, /PLATFORM_DEFAULT_BRANDS = \["#6d28d9", "#7c3aed"\]/);
	assert.match(app, /removeProperty\("--brand"\)/);
});

test("S-7 a tenant-chosen brand color still pins --brand", () => {
	assert.match(app, /!PLATFORM_DEFAULT_BRANDS\.includes\(tenantBrand\)/);
	assert.match(app, /setProperty\("--brand", t\.brand\.primaryColor\)/);
});
