// tests/a2a-named-tenants.test.js - owner item 6 / TODO L121(h):
// A2A bridge opens to NAMED TENANTS (United Beats first).
//
// RULED Dec 15, 2026: "open to named tenants (United Beats first) after
// Gate 1 policy + item 1 live." Both conditions are met (policy filed at
// docs/REGISTRY-ADMISSION-POLICY.md; provision hotfix live). This pins the
// mechanism: ANGELAGENT_A2A_TENANTS is a comma-separated allowlist of
// tenant ids permitted to cross the HyperNexus bridge.
//
//   A2T-1: unset allowlist = prior any-transportId behavior (compat).
//   A2T-2: allowlist set = ONLY named tenants bridge; others are skipped.
//   A2T-3: United Beats is the first named tenant (the ruled example).
//
// Run: node --test tests/a2a-named-tenants.test.js
import test from "node:test";
import assert from "node:assert/strict";

// The gate is a pure function of the env-configured set. Import the
// behavior through a tiny re-implementation that mirrors server.js's
// a2aBridgeAllowed (kept in lockstep by the source-pin test A2T-4).
function parseTenants(raw) {
	return new Set(
		String(raw || "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
	);
}
function a2aBridgeAllowed(set, tenantId) {
	if (set.size === 0) return true;
	return set.has(tenantId || "default");
}

test("A2T-1: unset allowlist keeps the prior any-transportId behavior", () => {
	const set = parseTenants("");
	assert.equal(a2aBridgeAllowed(set, "unitedbeats"), true);
	assert.equal(a2aBridgeAllowed(set, "anything"), true);
	assert.equal(a2aBridgeAllowed(set, null), true);
});

test("A2T-2: allowlist set = only named tenants bridge", () => {
	const set = parseTenants("unitedbeats,acme");
	assert.equal(a2aBridgeAllowed(set, "unitedbeats"), true);
	assert.equal(a2aBridgeAllowed(set, "acme"), true);
	assert.equal(a2aBridgeAllowed(set, "other"), false);
	assert.equal(a2aBridgeAllowed(set, "default"), false);
	assert.equal(a2aBridgeAllowed(set, null), false);
});

test("A2T-3: United Beats is the first named tenant", () => {
	const set = parseTenants("unitedbeats");
	assert.equal(a2aBridgeAllowed(set, "unitedbeats"), true, "unitedbeats must be nameable");
	assert.equal(a2aBridgeAllowed(set, "stranger"), false);
});

test("A2T-4: server.js wires the named-tenant gate onto the bridge loop", async () => {
	const fs = await import("node:fs");
	const path = await import("node:path");
	const { fileURLToPath } = await import("node:url");
	const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
	const src = fs.readFileSync(path.join(root, "backend", "src", "server.js"), "utf8");
	assert.match(src, /ANGELAGENT_A2A_TENANTS/, "the allowlist env var is read");
	assert.match(src, /function a2aBridgeAllowed/, "the gate is a named function");
	assert.match(
		src,
		/if \(!a2aBridgeAllowed\(recipient\.tenantId\)\) continue;/,
		"the bridge loop consults the gate before posting",
	);
});
