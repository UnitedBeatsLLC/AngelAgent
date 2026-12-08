// R-3 tenant teardown (ONBOARDING.md finding R-3): the exit path.
// Two layers of evidence:
//   1. Store cascade unit - every tenant-owned surface is purged, a sibling
//      tenant sharing a name PREFIX ("acme" vs "acme2") survives untouched,
//      and a second teardown is a clean null (idempotence).
//   2. Live HTTP route - fail-closed guards (confirm exact-match, unknown
//      404, cross-tenant pin 403 deny-because-scoped, connector-token 403)
//      and the operator path with the audit tombstone + workspace purge.
// The cascade must stay ONE implementation in Store for both backends -
// asserting through the real Store class is what keeps SqliteStore honest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.js";

function populateTenant(store, id) {
	// the tenant record first - the cascade refuses to run without it
	store.putTenant({
		id,
		name: id,
		brand: {},
		roles: {},
		provider: { kind: "mock" },
	});
	// one row on every tenant-owned surface the cascade claims to purge
	const s = store.createSession({ tenantId: id, userId: `${id}-user` });
	store.addMessage(s.id, { role: "user", content: "hello" });
	store.createTask({ tenantId: id, title: `${id} task` });
	store.createApproval({ tenantId: id, sessionId: s.id, kind: "send", summary: "x" });
	store.createCheckpoint({ tenantId: id, sessionId: s.id, messages: [] });
	store.putConnector({ tenantId: id, name: "c1", kind: "mcp" });
	store.putAgent({ id: `${id}-owner`, tenantId: id, role: "coordinator" });
	store.putChannel({ id: `${id}-chan`, tenantId: id, members: [] });
	store.addSecureMessage({
		id: `${id}-sm`,
		sender: `${id}-owner`,
		to: `${id}-worker`,
		tenantId: id,
		deliveredVia: [],
	});
	store.recordNonce(`${id}-owner`, "nonce-1", "sig-1");
	store.putPairing({ code: `${id}-code`, tenantId: id });
	store.putConnectorToken({ token: `${id}-ctok`, tenantId: id });
	store.putSpace({ id: `${id}-space`, tenantId: id });
	store.audit(id, "test", "test.event", {});
	return s;
}

test("R-3 cascade unit: full purge, sibling-prefix survival, idempotence", async () => {
	const store = new Store(); // memory-only: no file, nothing to clean up
	populateTenant(store, "acme");
	populateTenant(store, "acme2"); // shares the "acme" prefix on purpose
	await store.putFact({ tenantId: "acme", key: "k", value: "v" });

	const purged = store.deleteTenantCascade("acme", "tester");
	assert.ok(purged, "cascade reports counts for a live tenant");
	// every surface in the inventory must show up in the counts
	for (const surface of [
		"sessions",
		"messages",
		"tasks",
		"approvals",
		"facts",
		"checkpoints",
		"connectors",
		"agents",
		"channels",
		"secureMessages",
		"nonces",
		"pairing",
		"connectorTokens",
		"spaces",
		"audit",
	]) {
		assert.ok(purged[surface] >= 1, `${surface} purged (got ${purged[surface]})`);
	}

	// the tenant record itself is gone; the tombstone audit row survives
	assert.equal(store.getTenant("acme"), null);
	const tombstone = store.db.audit.filter((a) => a.action === "tenant.deleted");
	assert.equal(tombstone.length, 1, "exactly one tombstone");
	assert.equal(tombstone[0].actor, "tester");
	assert.equal(tombstone[0].detail.purged.sessions, 1, "tombstone carries the counts");

	// sibling prefix collision: "acme2" must be COMPLETELY intact
	assert.ok(store.getTenant("acme2"), "sibling tenant survives");
	assert.equal(store.getFacts("acme2").length, 0, "(acme2 has no facts - sanity)");
	assert.equal(store.listSessions("acme2").length, 1, "sibling session survives");
	assert.ok(store.getAgent("acme2-owner"), "sibling agent survives");
	assert.ok(store.seenNonce("acme2-owner", "nonce-1"), "sibling replay nonce survives");
	assert.ok(store.db.pairing["acme2-code"], "sibling pairing code survives");

	// idempotence: a repeat teardown is a clean null, not a throw
	assert.equal(store.deleteTenantCascade("acme", "tester"), null);
});

test("R-3 route: fail-closed guards + operator teardown with tombstone", async () => {
	const dir = mkdtempSync(join(tmpdir(), "aa-teardown-"));
	process.env.ANGELAGENT_AUTH_TOKEN = "teardown-platform-token";
	process.env.ANGELAGENT_DB = join(dir, "db.json");
	process.env.ANGELAGENT_CONFIG_ROOT = join(dir, "config");
	const { server, store } = await import("../src/server.js");
	// server.js keeps workspace private; the module computes its base at import
	// time from ANGELAGENT_CONFIG_ROOT (set above), so this instance is the
	// same tree the route purges through.
	const { WorkspaceConfig } = await import("../src/workspace.js");
	const workspace = new WorkspaceConfig();
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const PLATFORM = { authorization: "Bearer teardown-platform-token", "content-type": "application/json" };
	const del = (id, { token, confirm, body } = {}) =>
		fetch(`${base}/api/tenants/${id}${confirm ? `?confirm=${confirm}` : ""}`, {
			method: "DELETE",
			headers: token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : PLATFORM,
			body: JSON.stringify(body || {}),
		});

	try {
		// two tenants with pinned apiTokens, seeded across surfaces
		for (const id of ["acme", "acme2"]) {
			populateTenant(store, id);
			// pin a tenant apiToken for the cross-tenant-pin guard cases
			store.putTenant({ ...store.getTenant(id), apiToken: `tok-${id}` });
			mkdirSync(workspace.dirFor(id), { recursive: true });
		}
		store.putConnectorToken({ token: "conn-acme", tenantId: "acme" });

		// 1. no confirm -> 400, nothing destroyed
		let r = await del("acme");
		assert.equal(r.status, 400, "teardown without confirmation refuses");
		assert.ok(store.getTenant("acme"), "refused teardown destroys nothing");

		// 2. wrong confirm -> 400 (exact-match discipline)
		r = await del("acme", { confirm: "acmee" });
		assert.equal(r.status, 400, "confirm must match exactly");

		// 3. unknown tenant -> 404
		r = await del("ghost", { confirm: "ghost" });
		assert.equal(r.status, 404);

		// 4. cross-tenant pin -> 403 deny-because-scoped (GAP-1 wording)
		r = await del("acme", { token: "tok-acme2", confirm: "acme" });
		assert.equal(r.status, 403);
		assert.match((await r.json()).error, /deny-because-scoped/);

		// 5. connector token (extension) can never tear down its own tenant
		r = await del("acme", { token: "conn-acme", confirm: "acme" });
		assert.equal(r.status, 403, "connector tokens are not tenant admin");
		assert.match((await r.json()).error, /deny-because-scoped/);

		// 6. a tenant owner CAN tear down their own tenant (self-serve exit)
		r = await del("acme", { token: "tok-acme", confirm: "acme" });
		assert.equal(r.status, 200);
		const out = await r.json();
		assert.equal(out.deleted, true);
		assert.ok(out.purged.sessions >= 1 && out.purged.agents >= 1, "counts reported");
		assert.ok(out.workspaceRemoved, "workspace tree removed and reported");

		// post-conditions: acme gone everywhere, acme2 intact
		assert.equal(store.getTenant("acme"), null);
		assert.ok(store.getTenant("acme2"), "sibling intact after live teardown");
		assert.equal(store.listSessions("acme2").length, 1);
		assert.ok(existsSync(workspace.dirFor("acme2")), "sibling workspace intact");
		assert.ok(!existsSync(workspace.dirFor("acme")), "teardown workspace gone");

		// 7. re-provision after teardown works (no stale 409 ghost)
		r = await fetch(`${base}/api/tenants/provision`, {
			method: "POST",
			headers: PLATFORM,
			body: JSON.stringify({
				tenantId: "acme",
				businessName: "Acme Again",
				layers: [{ id: "owner", kind: "owner", name: "Owner" }],
			}),
		});
		assert.equal(r.status, 201, "a torn-down tenant id can be provisioned fresh");

		// 8. tombstone survives as the audit evidence of the deletion
		const tomb = store.db.audit.filter((a) => a.action === "tenant.deleted");
		assert.equal(tomb.length, 1);
		assert.equal(tomb[0].actor, "tenant-owner", "actor reflects the pinned caller");
	} finally {
		server.close();
	}
});
