// tests/adapter-health.test.js - A§5 adapter-broken hybrid (spec §5;
// ruled Dec 15, 2026). Negative tests required by the ruling are H-3
// (a falsely-marked adapter recovers) and H-6/H-7 (a broken adapter
// does not keep signing or injecting - worker gate pins).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createAdapterHealth } from "../connectors/extension/adapter-health.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("H-1 hard failure marks broken immediately, per-surface", () => {
	const h = createAdapterHealth();
	const r = h.recordHardFailure("muse.ai");
	assert.equal(r.changed, true);
	assert.equal(h.isBroken("muse.ai"), true);
	assert.equal(h.isBroken("chatgpt.com"), false);
	assert.equal(h.recordHardFailure("muse.ai").changed, false);
});

test("H-2 soft failures are notice-only until the threshold", () => {
	const h = createAdapterHealth({ softThreshold: 3 });
	assert.equal(h.recordSoftFailure("grok.com").state, "ok");
	assert.equal(h.recordSoftFailure("grok.com").softFailures, 2);
	const third = h.recordSoftFailure("grok.com");
	assert.equal(third.state, "broken");
	assert.equal(third.changed, true);
	assert.equal(h.isBroken("grok.com"), true);
});

test("H-3 a falsely-marked adapter recovers on re-probe (auto-clear)", () => {
	const h = createAdapterHealth();
	h.recordHardFailure("muse.ai");
	assert.equal(h.isBroken("muse.ai"), true);
	const r = h.recordSuccess("muse.ai");
	assert.equal(r.cleared, true);
	assert.equal(h.isBroken("muse.ai"), false);
	assert.equal(h.state("muse.ai").softFailures, 0);
});

test("H-4 operator can force either state at any time", () => {
	const h = createAdapterHealth();
	h.force("chatgpt.com", "broken");
	assert.equal(h.isBroken("chatgpt.com"), true);
	assert.equal(h.state("chatgpt.com").forced, true);
	h.force("chatgpt.com", "ok");
	assert.equal(h.isBroken("chatgpt.com"), false);
	h.recordHardFailure("chatgpt.com");
	h.force("chatgpt.com", "ok");
	assert.equal(h.isBroken("chatgpt.com"), false);
});

test("H-5 snapshot/restore round-trips (worker persistence shape)", () => {
	const a = createAdapterHealth();
	a.recordHardFailure("muse.ai");
	a.recordSoftFailure("grok.com");
	const b = createAdapterHealth();
	b.restore(a.snapshot());
	assert.equal(b.isBroken("muse.ai"), true);
	assert.equal(b.state("grok.com").softFailures, 1);
});

test("H-6 worker gates signing and injection on the broken state", () => {
	const src = readFileSync(join(root, "connectors/extension/worker.js"), "utf8");
	assert.match(src, /from "\.\/adapter-health\.js"/);
	assert.match(src, /adapter-broken: surface .* is marked adapter-broken - refusing to sign/);
	assert.match(src, /isBroken\(adapter\.id\)/);
	assert.match(src, /refusing injection/);
	assert.match(src, /msg\?\.type !== "adapter-report"/);
	assert.match(src, /msg\?\.type !== "adapter-force"/);
	assert.match(src, /recordHardFailure/);
	assert.match(src, /recordSoftFailure/);
});

test("H-7 every adapter reports root health to the worker", () => {
	for (const name of ["muse", "chatgpt", "grok", "generic"]) {
		const src = readFileSync(join(root, "connectors/extension/adapters", `${name}.js`), "utf8");
		assert.match(src, /type: "adapter-report"/, `${name} sends adapter-report`);
		assert.match(src, /root-missing/, `${name} reports root-missing`);
		assert.match(src, /reportRootHealth/, `${name} has the health reporter`);
	}
});
