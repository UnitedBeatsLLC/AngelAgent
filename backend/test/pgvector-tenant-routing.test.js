// Per-tenant in-VM Postgres routing (TODO L136) — pins the guestPortFor seam.
//
// The boundary: when PgVectorStore runs in 'guest' transport (psql inside the
// tenant's VM via the vsock guest agent), every SQL call must reach THAT
// tenant's Postgres port, not a single shared default. A wrong port is a
// cross-tenant data leak or a silent write into another tenant's memory.
//
// Test seam: `guestAgent` is injectable (PgVectorStore constructor), so a stub
// that records the shell command lets us assert the exact `-p <port>` the
// call shipped with — no real VM needed.

import { test } from "node:test";
import assert from "node:assert/strict";

const { PgVectorStore } = await import("../src/pgvector.js");

// A guestAgent stub that records every command and returns a healthy psql
// result. The command string is the only observable — that is exactly the
// surface the routing bug would corrupt.
function makeGuestStub(stdout = "") {
	const calls = [];
	return {
		calls,
		exec: async (cmd) => {
			calls.push(String(cmd));
			return { code: 0, stdout, stderr: "" };
		},
	};
}

// Pull the `-p <port>` value back out of a recorded guest command.
function portOf(cmd) {
	const m = cmd.match(/(?:^|\s)-p\s+(\d+)/);
	return m ? Number(m[1]) : null;
}

// G-R1: two tenants map to two distinct guestPorts — indexFact routes each
// write to its own tenant's Postgres, never the shared default.
test("G-R1 indexFact routes to the per-tenant guestPort", async () => {
	const stub = makeGuestStub();
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: (t) => (t === "alpha" ? 6001 : 6002),
		guestPort: 5433, // shared default — must NOT appear in the routed calls
	});

	await pg.indexFact({ tenantId: "alpha", key: "k", value: "v" });
	await pg.indexFact({ tenantId: "beta", key: "k", value: "v" });

	assert.equal(stub.calls.length, 2, "expected one guest call per indexFact");
	assert.equal(portOf(stub.calls[0]), 6001, "alpha should route to 6001");
	assert.equal(portOf(stub.calls[1]), 6002, "beta should route to 6002");
});

// G-R2: search routes the SELECT to the queried tenant's port.
test("G-R2 search routes to the per-tenant guestPort", async () => {
	const stub = makeGuestStub("[]");
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: (t) => (t === "alpha" ? 6001 : 6002),
		guestPort: 5433,
	});

	await pg.search("beta", "hello");
	assert.equal(stub.calls.length, 1);
	assert.equal(portOf(stub.calls[0]), 6002, "search for beta must hit 6002");
});

// G-R3: deleteFact routes the DELETE to the owning tenant's port.
test("G-R3 deleteFact routes to the per-tenant guestPort", async () => {
	const stub = makeGuestStub();
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: (t) => (t === "alpha" ? 6001 : 6002),
		guestPort: 5433,
	});

	await pg.deleteFact({ tenantId: "alpha", key: "k" });
	assert.equal(stub.calls.length, 1);
	assert.equal(portOf(stub.calls[0]), 6001);
});

// G-R4: with NO guestPortFor (legacy behavior), every tenant shares the
// single guestPort default. This is the regression guard — the routing seam
// must be opt-in, not a silent change to existing deployments.
test("G-R4 no guestPortFor: all tenants share the default guestPort", async () => {
	const stub = makeGuestStub();
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPort: 5433,
		// guestPortFor deliberately omitted
	});

	await pg.indexFact({ tenantId: "alpha", key: "k", value: "v" });
	await pg.indexFact({ tenantId: "beta", key: "k", value: "v" });

	assert.equal(stub.calls.length, 2);
	assert.equal(portOf(stub.calls[0]), 5433, "alpha falls back to the shared default");
	assert.equal(portOf(stub.calls[1]), 5433, "beta falls back to the shared default");
});

// G-R5: a null/undefined tenantId (schema, health, infra calls) also falls
// back to the shared default even when guestPortFor is set — the callback is
// never invoked without a tenant to look up.
test("G-R5 null tenantId falls back to the shared guestPort", async () => {
	const stub = makeGuestStub("1");
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: () => 9999,
		guestPort: 5433,
	});

	await pg.health();
	assert.equal(stub.calls.length, 1);
	assert.equal(portOf(stub.calls[0]), 5433, "health() must not route through guestPortFor");
});

// G-R6: ensureSchema accepts an optional tenantId and routes accordingly.
test("G-R6 ensureSchema routes to the per-tenant guestPort when given", async () => {
	const stub = makeGuestStub();
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: (t) => (t === "alpha" ? 6001 : 6002),
		guestPort: 5433,
	});

	await pg.ensureSchema("alpha");
	assert.equal(portOf(stub.calls[0]), 6001);
});

// G-R7: a guestPortFor that returns null/undefined (tenant has no dedicated
// VM) must fall back to the shared guestPort — never ship `-p null` to psql.
test("G-R7 guestPortFor returning null falls back to the shared guestPort", async () => {
	const stub = makeGuestStub();
	const pg = new PgVectorStore({
		guestAgent: stub,
		guestPortFor: (t) => (t === "has-vm" ? 6001 : null),
		guestPort: 5433,
	});

	await pg.indexFact({ tenantId: "has-vm", key: "k", value: "v" });
	await pg.indexFact({ tenantId: "no-vm", key: "k", value: "v" });
	await pg.indexFact({ tenantId: "undefined-vm", key: "k", value: "v" });

	assert.equal(portOf(stub.calls[0]), 6001, "mapped tenant routes to its port");
	assert.equal(portOf(stub.calls[1]), 5433, "null from guestPortFor falls back to shared");
	// The same guard covers `undefined` (an arrow that just doesn't return).
	assert.notEqual(portOf(stub.calls[2]), null, "must never emit -p null");
	assert.equal(portOf(stub.calls[2]), 5433, "undefined from guestPortFor falls back to shared");
});

// ---- SandboxManager wiring (L136): tenant -> sandbox session -> guestPort ---

const { SandboxManager } = await import("../src/sandbox.js");

// Inject a sandbox session record the way the supervisor path would create
// one — the Map is the test seam, no hypervisor needed.
function sandboxWithSessions(...sessions) {
	const sb = new SandboxManager("none");
	for (const s of sessions) sb.sessions.set(s.id, s);
	return sb;
}

// G-R8: portForTenant resolves a tenant to its sandbox session's guestPort.
test("G-R8 SandboxManager.portForTenant maps tenant -> guestPort", async () => {
	const sb = sandboxWithSessions(
		{ id: "s1", userId: "u1", tenantId: "alpha", guestPort: 6001, snapshots: [] },
		{ id: "s2", userId: "u2", tenantId: "beta", guestPort: 6002, snapshots: [] },
	);

	assert.equal(sb.portForTenant("alpha"), 6001);
	assert.equal(sb.portForTenant("beta"), 6002);
	assert.equal(sb.portForTenant("gamma"), null, "unknown tenant maps to null");
	assert.equal(sb.portForTenant(null), null, "null tenant maps to null");
});

// G-R9: a session with no guestPort (workspace driver, or pre-port session)
// maps to null so PgVectorStore falls back — never a bogus port.
test("G-R9 portForTenant ignores sessions without a guestPort", async () => {
	const sb = sandboxWithSessions(
		{ id: "s1", userId: "u1", tenantId: "alpha", snapshots: [] }, // no guestPort
		{ id: "s2", userId: "u2", tenantId: "alpha", guestPort: 6001, snapshots: [] },
	);

	// s1 has no port; s2 does — the lookup must find s2's port, not null and
	// not a fabricated one.
	assert.equal(sb.portForTenant("alpha"), 6001);
});

// G-R10: create() threads tenantId onto the session record so the lookup has
// something to match on. The "none" driver returns a disabled stub — the
// tenantId must still ride along.
test("G-R10 create() carries tenantId on the session record", async () => {
	const sb = new SandboxManager("none");
	const s = await sb.create("u1", "alpha");
	assert.equal(s.tenantId, "alpha", "tenantId must be on the created session");
	assert.equal(s.userId, "u1");
});

// G-R11: the server.js wiring — PgVectorStore must be constructed with a
// guestPortFor that delegates to sandbox.portForTenant. Source pin (same
// philosophy as the people-index pins): the glue is a one-liner, but if it is
// dropped the per-tenant routing silently degrades to shared-port.
test("G-R11 server.js wires guestPortFor to sandbox.portForTenant", async () => {
	const { readFileSync } = await import("node:fs");
	const src = readFileSync(
		new URL("../src/server.js", import.meta.url),
		"utf8",
	);
	assert.match(
		src,
		/new PgVectorStore\(\{\s*guestPortFor:\s*\(tenantId\)\s*=>\s*sandbox\.portForTenant\(tenantId\)\s*\}\)/,
		"server.js must construct PgVectorStore with guestPortFor wired to sandbox.portForTenant",
	);
	assert.match(
		src,
		/sandbox\.create\(b\.userId \|\| "demo-user",\s*b\.tenantId \|\| null\)/,
		"the sandbox create route must pass tenantId through",
	);
});
