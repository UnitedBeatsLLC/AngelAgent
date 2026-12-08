// delete-surfaces.test.js - regression pack for v0.43.31:
//   1. DELETE /api/memory/:id and /api/tasks/:id work (single-row removal),
//   2. both are FAIL-CLOSED tenant-scoped (404 on cross-tenant, never a
//      foreign delete - the tenant-write-scope doctrine applied to deletes),
//   3. the PATCH /api/tasks/:id guard closes the unscoped-id-write hole
//      (any tenant could mutate any task by id - tests never PATCHed, so it hid).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-delete-"));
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
			headers: {
				authorization: `Bearer ${TOKEN}`,
				"content-type": "application/json",
				...(o.headers || {}),
			},
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return {
		request,
		store,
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

function seedTenants(store) {
	for (const id of ["del-a", "del-b"])
		store.putTenant({
			id,
			name: id.toUpperCase(),
			description: "",
			members: [],
			flowRules: [],
			pinnedFlows: [],
		});
}

test("facts + tasks delete happy path (200 + gone from the list)", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const fact = await request("/api/memory?tenant=del-a", {
		method: "POST",
		body: JSON.stringify({ key: "k1", value: "v1" }),
	});
	assert.equal(fact.status, 201);
	const task = await request("/api/tasks?tenant=del-a", {
		method: "POST",
		body: JSON.stringify({ title: "t1" }),
	});
	assert.ok([200, 201].includes(task.status));

	const dF = await request(`/api/memory/${fact.body.id}?tenant=del-a`, { method: "DELETE" });
	assert.equal(dF.status, 200);
	assert.equal(dF.body.ok, true);
	const listF = await request("/api/memory?tenant=del-a");
	assert.ok(!listF.body.some((f) => f.id === fact.body.id), "fact must be gone");

	const dT = await request(`/api/tasks/${task.body.id}?tenant=del-a`, { method: "DELETE" });
	assert.equal(dT.status, 200);
	const listT = await request("/api/tasks?tenant=del-a");
	assert.ok(!listT.body.some((x) => x.id === task.body.id), "task must be gone");
});

test("deletes are fail-closed: unknown id and cross-tenant are 404, no state change", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const fact = await request("/api/memory?tenant=del-a", {
		method: "POST",
		body: JSON.stringify({ key: "k2", value: "v2" }),
	});
	const task = await request("/api/tasks?tenant=del-a", {
		method: "POST",
		body: JSON.stringify({ title: "t2" }),
	});

	assert.equal((await request("/api/memory/nope?tenant=del-a", { method: "DELETE" })).status, 404);
	assert.equal((await request("/api/tasks/nope?tenant=del-a", { method: "DELETE" })).status, 404);

	// Cross-tenant: tenant B must NOT delete tenant A's rows (404, not 403 -
	// existence itself is not B's business).
	assert.equal(
		(await request(`/api/memory/${fact.body.id}?tenant=del-b`, { method: "DELETE" })).status,
		404,
	);
	assert.equal(
		(await request(`/api/tasks/${task.body.id}?tenant=del-b`, { method: "DELETE" })).status,
		404,
	);
	// ...and they still exist for their owner.
	assert.equal((await request("/api/memory?tenant=del-a")).body.length, 1);
	assert.equal((await request("/api/tasks?tenant=del-a")).body.length, 1);
});

test("PATCH /api/tasks/:id is tenant-scoped (the unscoped-id-write hole is closed)", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const task = await request("/api/tasks?tenant=del-a", {
		method: "POST",
		body: JSON.stringify({ title: "t3" }),
	});
	// Cross-tenant PATCH -> 404 (was: 200 + mutation - any tenant could).
	const cross = await request(`/api/tasks/${task.body.id}?tenant=del-b`, {
		method: "PATCH",
		body: JSON.stringify({ title: "hijacked" }),
	});
	assert.equal(cross.status, 404);
	// Unscoped PATCH -> fail-closed (tenant must be explicit).
	const unscoped = await request(`/api/tasks/${task.body.id}`, {
		method: "PATCH",
		body: JSON.stringify({ title: "hijacked" }),
	});
	assert.ok([400, 403].includes(unscoped.status), `got ${unscoped.status}`);
	// Owner PATCH still works.
	const owner = await request(`/api/tasks/${task.body.id}?tenant=del-a`, {
		method: "PATCH",
		body: JSON.stringify({ status: "done" }),
	});
	assert.equal(owner.status, 200);
	assert.equal(owner.body.status, "done");
});
