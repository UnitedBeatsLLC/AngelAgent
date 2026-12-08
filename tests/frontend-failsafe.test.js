// tests/frontend-failsafe.test.js — source-contract pin for the signed-out
// visitor experience (2026-12-08).
//
// WHY: the first signed-out production sweep (tools/qa-audit/prod-audit.mjs,
// audit-1796762786979.json) recorded 5 uncaught promise rejections — every
// gated view (spaces/messages/config) fired api() without a session and the
// unhandledrejection hook skipped its own double-report but never called
// preventDefault(), so the BROWSER still logged "Uncaught (in promise)".
// The banner UX (api() -> showBanner + bannered flag) is intentional and
// preserved; what must never return is the uncaught noise.
//
// This pins the contract at source level: the bannered branch of the
// unhandledrejection hook must call e.preventDefault().
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_JS = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"frontend",
	"app.js",
);

test("bannered unhandled rejections are suppressed, not just de-duplicated", () => {
	const src = fs.readFileSync(APP_JS, "utf8");
	// Isolate the hook block so we assert on the bannered BRANCH specifically.
	const hookStart = src.indexOf('addEventListener("unhandledrejection"');
	assert.ok(hookStart > 0, "unhandledrejection hook must exist");
	const block = src.slice(hookStart, hookStart + 700);
	const banneredBranch = block.slice(block.indexOf("bannered"));
	assert.ok(
		banneredBranch.includes("preventDefault()"),
		"the bannered branch must call e.preventDefault() — without it the browser logs every gated view as an uncaught rejection (QA sweep 2026-12-08: 5 exceptions)",
	);
});
