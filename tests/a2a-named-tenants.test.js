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
//   A2T-5: delivery-path pin (HTTP -> bridge loop) - the gate consults ONLY
//          the RECIPIENT tenant; the SENDER tenant is NOT gated (known gap,
//          ESCALATED 2026-12-20 after council round 1 = 2x OBJECT).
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

// ---- A2T-5: delivery-path pin (HTTP POST /api/messages -> bridge loop) ----
// Behavioral evidence for the gate through PRODUCTION code (Xiaomi review
// objection 2, 2026-12-20). Two layers govern what reaches the HyperNexus bus:
//   1. messaging.send() enforces same-tenant for direct and channel sends
//      (messaging.js:454-461 direct cross-tenant deny; :471-481 channel
//      cross-tenant deny; :334-341 createChannel cross-tenant member deny).
//   2. server.js bridge loop consults a2aBridgeAllowed(recipient.tenantId)
//      ONLY (server.js:1545) - the sender's tenant is not consulted by the
//      gate itself.
// Layer 1 closes the literal "any non-named tenant -> unitedbeats agent"
// direct path Xiaomi described; that send 403s before the bridge loop runs.
// The gate's own effect is therefore recipient-side, on top of layer 1.
// Precise effect statement is an owner question (council round 1 = 2x
// OBJECT, ESCALATED 2026-12-20); this pin records what the code DOES.
test("A2T-5: delivery path - cross-tenant never bridges; allowlisted recipient does", async () => {
	const fsp = await import("node:fs");
	const os = await import("node:os");
	const pathMod = await import("node:path");
	const crypto = await import("node:crypto");
	const { fileURLToPath } = await import("node:url");
	const { generateIdentity, signEnvelope } = await import(
		new URL("../backend/src/messaging.js", import.meta.url).href
	);

	const dir = fsp.mkdtempSync(pathMod.join(os.tmpdir(), "aa-a2t5-"));
	const KERNEL = "http://127.0.0.1:9"; // never reached; fetch is stubbed for this prefix
	process.env.ANGELAGENT_A2A_TENANTS = "unitedbeats";
	process.env.ANGELAGENT_AUTH_TOKEN = `a2t5-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = pathMod.join(dir, "db.json");
	process.env.ANGELAGENT_KERNEL_URL = KERNEL;

	const captured = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (url, opts) => {
		const u = String(url);
		if (u.startsWith(KERNEL)) {
			let body = null;
			try {
				body = opts?.body ? JSON.parse(opts.body) : null;
			} catch {
				body = null;
			}
			captured.push({ url: u, body });
			return { ok: true, status: 200, json: async () => ({}) };
		}
		return realFetch(url, opts);
	};

	const { server, messaging, store } = await import(
		new URL("../backend/src/server.js", import.meta.url).href +
			`?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;

	try {
		const ids = [
			["ub-agent", "worker", "unitedbeats"],
			["ub-agent2", "worker", "unitedbeats"],
			["other-agent", "worker", "other"],
			["other-agent2", "worker", "other"],
		];
		const keys = {};
		for (const [id, role, tenantId] of ids) {
			const k = generateIdentity();
			keys[id] = k;
			messaging.registerAgent({ id, publicKeyPem: k.publicKeyPem, role, tenantId });
			store.putAgent({ ...store.getAgent(id), transportId: `tp-${id}` });
		}

		async function post(sender, to, body) {
			const env = {
				sender,
				to,
				channelId: "",
				ts: Date.now(),
				nonce: `a2t5-${crypto.randomBytes(6).toString("hex")}`,
				body,
			};
			const res = await realFetch(`${base}/api/messages`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${TOKEN}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					...env,
					signature: signEnvelope(keys[sender].privateKeyPem, env),
				}),
			});
			return res;
		}

		const bridgePosts = () =>
			captured.filter(
				(c) => c.url.includes("/api/sessions/bus/send") || c.url.includes("/api/agent/a2a/broadcast"),
			);

		// CASE A: direct cross-tenant (Xiaomi objection 1's literal path).
		// messaging.send denies this BEFORE the bridge loop - 403, no bus post.
		captured.length = 0;
		const resA = await post("other-agent", "ub-agent", "cross from outsider");
		assert.equal(
			resA.status,
			403,
			"direct cross-tenant send must be denied by messaging.send",
		);
		assert.equal(bridgePosts().length, 0, "denied send must never reach the bus");

		// CASE B: same-tenant, recipient NOT allowlisted - accepted locally, never bridges.
		captured.length = 0;
		const resB = await post("other-agent", "other-agent2", "same tenant outsider");
		assert.equal(resB.status, 201, "same-tenant send must accept");
		assert.equal(
			bridgePosts().length,
			0,
			"non-allowlisted recipient must never reach the bus (gate works)",
		);

		// CASE C: same-tenant, recipient allowlisted - accepted AND bridges.
		// This is the missing behavioral proof (Xiaomi objection 2).
		captured.length = 0;
		const resC = await post("ub-agent", "ub-agent2", "inside unitedbeats");
		assert.equal(resC.status, 201, "allowlisted same-tenant send must accept");
		const caseC = bridgePosts();
		assert.ok(
			caseC.length > 0,
			"allowlisted recipient must produce bus posts (gate works in production code)",
		);
		assert.ok(
			caseC.every((c) => c.body?.to === "tp-ub-agent2" || c.body?.recipient === "tp-ub-agent2"),
			"bus posts must target the allowlisted recipient transportId",
		);
	} finally {
		globalThis.fetch = realFetch;
		await new Promise((r) => server.close(r));
		delete process.env.ANGELAGENT_AUTH_TOKEN;
		delete process.env.ANGELAGENT_DB;
		delete process.env.ANGELAGENT_A2A_TENANTS;
		delete process.env.ANGELAGENT_KERNEL_URL;
		fsp.rmSync(dir, { recursive: true, force: true });
	}
});
