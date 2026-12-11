// tests/prod-audit-settle.test.js — contract pin for the view-segment
// sampling fix (P2 nit, 2026-12-09).
//
// The bug: prod-audit.mjs sampled `activeView` via a bare
// `[data-view].active` first-match and did it on a fixed sleep after the
// nav click. Two facts made that lie:
//   1. index.html carries TWO data-view="console" buttons (Console + the
//      Approvals jump), so first-match is ambiguous;
//   2. the signup segment was snapshotted before the nav highlight
//      settled — the report said activeView:"console" while the signup
//      panel was clearly loaded (bodyTextLen 1624, title flipped).
//
// Pin the two halves of the fix so a refactor cannot silently drop them:
// the precise selector, and the settle-poll (nav highlight AND #view-*
// panel must agree, bounded, honest `settled:false` on timeout).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "tools", "qa-audit", "prod-audit.mjs"), "utf8");

test("activeView prefers the nav button, not a bare [data-view] first-match", () => {
	assert.ok(
		src.includes(".nav[data-view].active"),
		"snapshot must prefer .nav[data-view].active (two data-view=console buttons make bare [data-view].active ambiguous)",
	);
});

test("snapshot reports panel truth independent of the nav highlight", () => {
	assert.ok(
		/panelView:/.test(src),
		"snapshot must stamp panelView (the #view-* visibility truth) so nav/panel desync is visible",
	);
});

test("inspectView polls for settle instead of sampling on a fixed sleep", () => {
	assert.ok(
		/awaitViewSettle/.test(src),
		"inspectView must await awaitViewSettle after clickView",
	);
	assert.ok(
		/s\.activeView === view && s\.panelView === view/.test(src),
		"settle condition must require BOTH nav highlight and panel to match the expected view",
	);
	assert.ok(
		/settled: false/.test(src),
		"settle timeout must stamp settled:false (honest miss) rather than silently returning the stale sample",
	);
});

test("settle is bounded — the probe cannot hang on a dead click", () => {
	assert.ok(
		/budgetMs\s*=\s*4000/.test(src),
		"awaitViewSettle must carry a bounded default budget (4s)",
	);
});
