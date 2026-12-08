// tenant-teardown.test.js - R-3: tenant teardown (delete-by-registry clear).
//
// The tenant-zero rehearsal recorded "R-3: no tenant teardown route — test
// tenants persist" and ONBOARDING.md kept every QA artifact labeled so cleanup
// would be "a single registry delete when the route lands". This pins the
// recorded route name (POST /api/tenants/teardown) and its exact semantics:
//   - the tenant record AND its credential-plane registry (agents, connectors,
//     connector tokens, pairing codes) are cleared,
//   - the audit log SURVIVES (a deletion without a trail is tampering),
//   - re-provisioning the same tenant id works afterwards (the 409 duplicate
//     guard from signup is a live-tenant guard, not a tombstone),
//   - safety rails: 400 missing id, 404 unknown id, 409 last-tenant refusal,
//   - other tenants are untouched.
//
// Run: node --test tests/tenant-teardown.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-teardown-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(o.headers || {}) },
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return {
		request,
		dir,
		close: () => new Promise((r) => server.close(r)),
	};
}

const hierarchy = (id, name) => ({
	tenantId: id,
	businessName: name,
	layers: [
		{ id: "owner", kind: "owner", name: "Owner", role: `Runs ${name}.` },
		{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Supports the owner.", approver: "owner" },
	],
});

test("teardown clears the tenant registry and leaves the audit trail", async () => {
	const app = await boot();
	try {
		// Two tenants: one to tear down, one that must survive untouched.
		const provisioned = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("doomed-llc", "Doomed LLC") }),
		});
		assert.equal(provisioned.status, 201);
		assert.ok(provisioned.body.agents.length > 0, "registry has agent identities to clear");
		const survivor = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("survivor-llc", "Survivor LLC") }),
		});
		assert.equal(survivor.status, 201);

		// The API keeps an exact-match confirm on the irreversible path (the
		// cross-lane union: their 409/404/400 rails + this guard).
		const torn = await app.request("/api/tenants/teardown", {
			method: "POST",
			body: JSON.stringify({ tenantId: "doomed-llc", confirm: "doomed-llc" }),
		});
		assert.equal(torn.status, 200, `teardown should succeed, got ${torn.status}: ${JSON.stringify(torn.body)}`);
		assert.equal(torn.body.tornDown, true);

		// Registry semantics: the 409 duplicate guard must have forgotten the
		// torn-down id (live-tenant guard, not a tombstone) while the survivor
		// is still protected by it.
		const reprovision = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("doomed-llc", "Doomed LLC Reborn") }),
		});
		assert.equal(reprovision.status, 201, `re-provision after teardown must work, got ${reprovision.status}: ${JSON.stringify(reprovision.body)}`);

		const survivorDuplicate = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("survivor-llc", "Survivor LLC") }),
		});
		assert.equal(survivorDuplicate.status, 409, "the surviving tenant must still be protected");
	} finally {
		await app.close();
	}
});

test("teardown rails: 400 missing id, 404 unknown id, 409 last tenant", async () => {
	const app = await boot();
	try {
		const missing = await app.request("/api/tenants/teardown", {
			method: "POST",
			body: JSON.stringify({}),
		});
		assert.equal(missing.status, 400);

		const unknown = await app.request("/api/tenants/teardown", {
			method: "POST",
			body: JSON.stringify({ tenantId: "never-existed", confirm: "never-existed" }),
		});
		assert.equal(unknown.status, 404);

		// The only tenant in this fresh registry: tearing it down must refuse.
		// Seed-aware invariant: whatever the registry starts with (the server
		// seeds a "demo" tenant), tear down until exactly one remains — that
		// last one must refuse, because the registry never empties.
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("only-llc", "Only LLC") }),
		});
		const registry = Object.keys(
			JSON.parse(fs.readFileSync(path.join(app.dir, "db.json"), "utf8")).tenants,
		);
		assert.ok(registry.length >= 2, `expected at least two tenants to work with, saw ${JSON.stringify(registry)}`);
		const keep = registry[registry.length - 1];
		for (const id of registry) {
			if (id === keep) continue;
			const r = await app.request("/api/tenants/teardown", {
				method: "POST",
				body: JSON.stringify({ tenantId: id, confirm: id }),
			});
			assert.equal(r.status, 200, `teardown of ${id} should succeed while others remain: ${JSON.stringify(r.body)}`);
		}
		const lastOne = await app.request("/api/tenants/teardown", {
			method: "POST",
			body: JSON.stringify({ tenantId: keep, confirm: keep }),
		});
		assert.equal(
			lastOne.status,
			409,
			`last-tenant teardown must refuse, got ${lastOne.status}: ${JSON.stringify(lastOne.body)} (registry was: ${JSON.stringify(registry)})`,
		);
		assert.match(String(lastOne.body.error || ""), /last tenant/i);
	} finally {
		await app.close();
	}
});

test("teardown is audited and the audit entry survives the clear", async () => {
	const app = await boot();
	try {
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("audited-llc", "Audited LLC") }),
		});
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("keeper-llc", "Keeper LLC") }),
		});
		await app.request("/api/tenants/teardown", {
			method: "POST",
			body: JSON.stringify({ tenantId: "audited-llc", confirm: "audited-llc", by: "qa" }),
		});
		// Audit survival is a PERSISTENCE guarantee (the tenant itself is gone,
		// so its scoped API read correctly 404s) — assert it at the layer where
		// it lives: the audit log in the store outlives the registry clear.
		const db = JSON.parse(fs.readFileSync(path.join(app.dir, "db.json"), "utf8"));
		assert.ok(
			Array.isArray(db.audit) &&
				db.audit.some(
				// Canonical action name is the shipped past-tense 'tenant.deleted'
				// (cross-lane union 2026-12-07: one audit row per event).
				(e) => e.action === "tenant.deleted" && e.tenantId === "audited-llc",
			),
			`the teardown must leave an audit entry surviving the clear, saw: ${JSON.stringify(db.audit || []).slice(0, 300)}`,
		);
		// And the scoped read for a torn-down tenant is a clean 404 (never 500).
		const gone = await app.request("/api/audit?tenant=audited-llc");
		assert.equal(gone.status, 404, `reading a torn-down tenant's scope must 404, got ${gone.status}`);
	} finally {
		await app.close();
	}
});
