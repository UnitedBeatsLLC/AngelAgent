// tests/family-links.test.js - naming rule + family cross-links
// (Robert, Dec 19, 2026; canonical project list 2026-12-19): the
// company displays as "United Beats Technology Company", NEVER
// "Corporation", and the app shell's footer carries the headline
// family cross-links, each verified live before shipping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "frontend/index.html"), "utf8");

test("F-1 the dead name never appears in the app shell", () => {
	assert.doesNotMatch(html, /United Beats Technology Corporation/);
});

test("F-2 the page title carries the correct company name", () => {
	assert.match(html, /<title>AngelAgent — United Core · United Beats Technology Company<\/title>/);
});

test("F-3 the sidebar footer carries the five family links in canonical order", () => {
	const links = [
		"https://unitedbeats.org",
		"https://hypernexus.site",
		"https://bobsgame.com",
		"https://fwber.online",
		"https://robertpelloni.com",
	];
	const block = html.slice(html.indexOf('class="sidebar-foot family"'));
	assert.ok(block.length > 0, "family block exists");
	let last = -1;
	for (const href of links) {
		const i = block.indexOf(`href="${href}"`);
		assert.ok(i > last, `${href} present in the family block, in canonical order`);
		last = i;
	}
});
