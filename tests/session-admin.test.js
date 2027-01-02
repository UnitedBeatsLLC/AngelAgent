// session-admin.test.js - 2027-01-02 pack:
//   1. PATCH /api/sessions/:id renames a session (tenant-scoped),
//   2. DELETE /api/sessions/:id removes session + messages + checkpoints,
//   3. both are FAIL-CLOSED tenant-scoped (cross-tenant id = 404),
//   4. tenant provider keys (BYOK): GET /api/tenant/provider never returns
//      the stored apiKey (apiKeySet only), a PUT that omits apiKey keeps
//      the stored key, an explicit empty apiKey clears it,
//   5. providerForTenant prefers the tenant's own key over the global env.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { providerForTenant } from "../backend/src/gateway.js";

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-sessadmin-"));
	process.env.ANGELAGENT_AUTH_TOKEN = "test-token-sessadmin";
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
	for (const id of ["sa-a", "sa-b"])
		store.putTenant({
			id,
			name: id.toUpperCase(),
			brand: { displayName: id.toUpperCase() },
			description: "",
			members: [],
			flowRules: [],
			pinnedFlows: [],
			provider: { kind: "mock", model: "mock-1" },
		});
}

test("session rename + delete happy path (incl. messages/checkpoints cleanup)", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const s = store.createSession({ tenantId: "sa-a", userId: "demo-user", title: "Old name" });
	store.addMessage(s.id, { role: "user", content: "hi" });
	store.createCheckpoint({ tenantId: "sa-a", sessionId: s.id, messages: [] });

	const ren = await request(`/api/sessions/${s.id}?tenant=sa-a`, {
		method: "PATCH",
		body: JSON.stringify({ title: "New name" }),
	});
	assert.equal(ren.status, 200);
	assert.equal(ren.body.session.title, "New name");
	assert.equal(store.getSession(s.id).title, "New name");

	const empty = await request(`/api/sessions/${s.id}?tenant=sa-a`, {
		method: "PATCH",
		body: JSON.stringify({ title: "  " }),
	});
	assert.equal(empty.status, 400);

	const del = await request(`/api/sessions/${s.id}?tenant=sa-a`, { method: "DELETE" });
	assert.equal(del.status, 200);
	assert.equal(del.body.ok, true);
	assert.equal(del.body.removed.messages, 1);
	assert.equal(del.body.removed.checkpoints, 1);
	assert.equal(store.getSession(s.id), null);
	assert.deepEqual(store.listMessages(s.id), []);
	assert.equal(store.listCheckpoints(s.id).length, 0);
	// Second delete: gone is gone.
	assert.equal((await request(`/api/sessions/${s.id}?tenant=sa-a`, { method: "DELETE" })).status, 404);
});

test("session rename/delete are fail-closed across tenants", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const s = store.createSession({ tenantId: "sa-a", userId: "demo-user", title: "Mine" });

	assert.equal(
		(await request(`/api/sessions/${s.id}?tenant=sa-b`, {
			method: "PATCH",
			body: JSON.stringify({ title: "Hijacked" }),
		})).status,
		404,
	);
	assert.equal(
		(await request(`/api/sessions/${s.id}?tenant=sa-b`, { method: "DELETE" })).status,
		404,
	);
	assert.equal(store.getSession(s.id).title, "Mine");
});

test("tenant provider key: redacted reads, preserve-on-omit, clear-on-empty", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const KEY = "tenant-secret-key-123";

	const put1 = await request("/api/tenant/provider?tenant=sa-a", {
		method: "PUT",
		body: JSON.stringify({
			provider: {
				kind: "openai-compatible",
				baseUrl: "https://example.invalid/v1",
				model: "m1",
				apiKey: KEY,
			},
		}),
	});
	assert.equal(put1.status, 200);
	assert.equal(put1.body.provider.apiKeySet, true);
	assert.ok(!JSON.stringify(put1.body).includes(KEY), "PUT response must not echo the key");
	assert.equal(store.getTenant("sa-a").provider.apiKey, KEY);

	const got = await request("/api/tenant/provider?tenant=sa-a");
	assert.equal(got.status, 200);
	assert.equal(got.body.provider.apiKeySet, true);
	assert.equal(got.body.provider.model, "m1");
	assert.ok(!JSON.stringify(got.body).includes(KEY), "GET must not leak the key");

	// Round-trip without the key (what a settings form would send): preserved.
	const put2 = await request("/api/tenant/provider?tenant=sa-a", {
		method: "PUT",
		body: JSON.stringify({
			provider: { kind: "openai-compatible", baseUrl: "https://example.invalid/v1", model: "m2" },
		}),
	});
	assert.equal(put2.status, 200);
	assert.equal(store.getTenant("sa-a").provider.model, "m2");
	assert.equal(store.getTenant("sa-a").provider.apiKey, KEY);

	// Explicit empty string clears it.
	const put3 = await request("/api/tenant/provider?tenant=sa-a", {
		method: "PUT",
		body: JSON.stringify({
			provider: { kind: "openai-compatible", baseUrl: "https://example.invalid/v1", model: "m2", apiKey: "" },
		}),
	});
	assert.equal(put3.status, 200);
	assert.equal(put3.body.provider.apiKeySet, false);
	assert.equal(store.getTenant("sa-a").provider.apiKey, undefined);
});

test("providerForTenant prefers the tenant key over the global env key", () => {
	const env = { ANGELAGENT_PROVIDER_API_KEY: "env-key-should-lose" };
	const tenant = {
		provider: {
			kind: "openai-compatible",
			baseUrl: "https://example.invalid/v1",
			model: "m1",
			apiKey: "tenant-key-wins",
		},
	};
	const p = providerForTenant(tenant, env);
	assert.equal(p.apiKey, "tenant-key-wins");
	const p2 = providerForTenant(
		{ provider: { kind: "openai-compatible", baseUrl: "https://example.invalid/v1", model: "m1" } },
		env,
	);
	assert.equal(p2.apiKey, "env-key-should-lose");
});
