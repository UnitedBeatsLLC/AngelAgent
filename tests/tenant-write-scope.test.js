// tenant-write-scope.test.js - P0 regression pin (2026-12-07 live finding):
// POST /api/memory + POST /api/tasks resolved their tenant from the REQUEST
// BODY (defaulting to "demo") instead of the caller's authenticated scope —
// every fact/task written from any tenant landed in DEMO (silent data
// misdirection) and a pinned tenant token could write into ANY tenant by
// naming it in the body (isolation breach). Both now resolve through
// tenantFromBody (body > ?tenant= > pin, 403 on pin mismatch).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-writescope-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, store } = await import(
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
		store,
		dir,
		close: () =>
			new Promise((r) =>
				server.close(() => {
					try {
						fs.rmSync(dir, { recursive: true, force: true });
					} catch {}
					r();
				}),
			),
	};
}

test("P0: memory + task writes land in the CALLER's tenant, never a body-named one", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;

	store.putTenant({ id: "acme-1", name: "Acme", description: "", members: [], flowRules: [], pinnedFlows: [] });
	store.putTenant({ id: "globex-2", name: "Globex", description: "", members: [], flowRules: [], pinnedFlows: [] });

	// 1) The live bug: ?tenant=acme-1 with NO body tenantId must land in
	//    acme-1 (it used to default to "demo" — the fact vanished from the
	//    caller's own list).
	const mem = await request("/api/memory", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ key: "scope-probe", value: "v" }),
	});
	assert.equal(mem.status, 201, `memory write: ${JSON.stringify(mem.body)}`);
	assert.equal(mem.body.tenantId, "acme-1", "the write lands in the caller's tenant (was: demo)");

	const list = await request("/api/memory", { headers: { "x-tenant-for": "acme-1" } });
	assert.equal(list.status, 200);
	assert.ok(list.body.some((f) => f.key === "scope-probe"), "the fact appears in the caller's own list");

	// 2) Tasks: same contract.
	const task = await request("/api/tasks", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ text: "scope probe task" }),
	});
	assert.equal(task.status, 201, `task write: ${JSON.stringify(task.body)}`);
	assert.equal(task.body.tenantId, "acme-1", "the task lands in the caller's tenant (was: demo)");

	// 3) Isolation: a pinned scope (the gate turns x-tenant-for into
	//    req.tenantPin) naming ANOTHER tenant in the body is refused
	//    (403 deny-because-scoped) — the credential never substitutes for
	//    authorization.
	const cross = await request("/api/memory", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ tenantId: "globex-2", key: "cross", value: "v" }),
	});
	assert.equal(cross.status, 403, "a pinned scope cannot write into another tenant by naming it in the body");

	// 4) Unknown tenant in body -> refused (403 pin mismatch), never a crash
	//    (the null-deref class).
	const unknown = await request("/api/memory", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ tenantId: "no-such-tenant", key: "x", value: "v" }),
	});
	assert.equal(unknown.status, 403, "a body-named foreign tenant is refused (403), not honored");
});
