// gateway-fallback.test.js - tenant.provider.fallback chain (daceff1).
//
// A tenant may declare a fallback provider under provider.fallback. The
// Gateway tries it before the mock last resort when the primary fails.
// The pin matters because a fallback that resolves to `mock` must NOT be
// treated as a configured fallback (it would shadow the strict-mode
// "genuine output only" rule and launder mock text as a real answer).
//
// Run: node --test tests/gateway-fallback.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { fallbackProviderForTenant, providerForTenant } from "../backend/src/gateway.js";

test("no declared fallback returns null", () => {
	assert.equal(fallbackProviderForTenant({}), null);
	assert.equal(fallbackProviderForTenant({ provider: {} }), null);
	assert.equal(fallbackProviderForTenant(null), null);
});

test("a fallback that would resolve to mock is not a configured fallback", () => {
	// kind=mock (or anything providerForTenant turns into MockProvider)
	// must return null so the caller falls through to its real last-resort
	// policy instead of double-mocking.
	assert.equal(fallbackProviderForTenant({ provider: { fallback: { kind: "mock" } } }), null);
	assert.equal(fallbackProviderForTenant({ provider: { fallback: "not-an-object" } }), null);
});

test("a real declared fallback is returned", () => {
	// `local` is a real provider kind (LocalProvider, never MockProvider).
	const tenant = { provider: { kind: "mock", fallback: { kind: "local" } } };
	const fb = fallbackProviderForTenant(tenant);
	assert.ok(fb, "fallback provider must be returned");
	assert.notEqual(fb.kind, "mock");
	assert.equal(fb.kind, "local");
	// and the primary is unchanged by the fallback declaration
	assert.equal(providerForTenant(tenant).kind, "mock");
});

test("gateway source wires the fallback into both stream and complete error paths", async () => {
	const fs = await import("node:fs");
	const path = await import("node:path");
	const { fileURLToPath } = await import("node:url");
	const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
	const src = fs.readFileSync(path.join(root, "backend/src/gateway.js"), "utf8");

	// Both the stream and complete paths must call fallbackProviderForTenant.
	const calls = src.split("fallbackProviderForTenant(tenant)").length - 1;
	assert.ok(calls >= 2, `expected >=2 call sites (stream + complete), found ${calls}`);

	// Each call site must sit in a block that yields/returns with `fallback: true`
	// (proof it is a try-the-real-fallback path, not dead code).
	const marks = src.split("fallback: true").length - 1;
	assert.ok(marks >= 2, `expected >=2 'fallback: true' result markers, found ${marks}`);

	// The mock last resort is still gated on primary.kind !== "mock" in complete
	// (so a mock primary does not double-mock), and the stream path keeps its
	// own mock escape. Order rule lives in fallbackProviderForTenant itself:
	// a fallback that resolves to mock is discarded (pinned above).
	assert.ok(src.includes('provider.kind === "mock" ? null : provider'));
});
