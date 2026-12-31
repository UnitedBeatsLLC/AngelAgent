// artifacts.test.js — parity S2 canvas v1:
//   1. store CRUD for artifacts, tenant-scoped fail-closed (cross-tenant
//      update/delete refuse, list never leaks foreign rows),
//   2. /api/artifacts routes follow the tasks doctrine: id-addressed
//      access verifies ownership (cross-tenant id = 404), unknown
//      tenant = 404, list strips content (bytes only),
//   3. artifact.create / artifact.read are classified local + ungated
//      and dispatch locally in the agent loop (never via the kernel).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Store } from "../backend/src/store.js";
import { classifyKernelTool, ARTIFACT_TOOL_DEFS } from "../backend/src/tools.js";
import { AgentRuntime } from "../backend/src/agent.js";

test("store: artifact CRUD + tenant isolation", () => {
	const store = new Store(null);
	const a = store.createArtifact({
		tenantId: "t-a",
		sessionId: "s1",
		title: "Launch notes",
		kind: "markdown",
		content: "# Hello",
	});
	assert.ok(a.id);
	assert.equal(a.kind, "markdown");
	// unknown kinds coerce to markdown, never persist raw
	const b = store.createArtifact({
		tenantId: "t-a",
		title: "Weird",
		kind: "spreadsheet",
		content: "x",
	});
	assert.equal(b.kind, "markdown");
	assert.equal(store.getArtifact(a.id).title, "Launch notes");
	// list is tenant-scoped and session-filterable
	assert.equal(store.listArtifacts("t-a").length, 2);
	assert.equal(store.listArtifacts("t-a", "s1").length, 1);
	assert.equal(store.listArtifacts("t-b").length, 0);
	// update: owner only; id/tenantId/createdAt are not patchable
	const upd = store.updateArtifact(a.id, "t-a", {
		title: "Launch notes v2",
		tenantId: "t-b",
	});
	assert.equal(upd.title, "Launch notes v2");
	assert.equal(upd.tenantId, "t-a");
	assert.equal(store.updateArtifact(a.id, "t-b", { title: "hijack" }), null);
	assert.equal(store.getArtifact(a.id).title, "Launch notes v2");
	// delete: owner only
	assert.equal(store.deleteArtifact(a.id, "t-b"), false);
	assert.ok(store.getArtifact(a.id));
	assert.equal(store.deleteArtifact(a.id, "t-a"), true);
	assert.equal(store.getArtifact(a.id), null);
});

test("artifact tools are classified local + ungated", () => {
	for (const name of ["artifact.create", "artifact.read"]) {
		const cls = classifyKernelTool(name, {});
		assert.equal(cls.requiresApproval, false, `${name} must not gate`);
	}
	assert.ok(ARTIFACT_TOOL_DEFS.some((t) => t.name === "artifact.create"));
	assert.ok(ARTIFACT_TOOL_DEFS.every((t) => t.input_schema));
});

test("dispatchToolCall executes artifact.create/read locally, never via kernel", async () => {
	const store = new Store(null);
	const runtime = new AgentRuntime(store, {}, null, {
		callTool: async () => {
			throw new Error("kernel must not be called for artifact tools");
		},
		listTools: async () => [],
	}, { promptFiles: () => ({}) });
	const tenant = { id: "t1", provider: { kind: "mock" } };
	const created = JSON.parse(
		await runtime.dispatchToolCall(tenant, {
			name: "artifact.create",
			input: { title: "Spec", kind: "code", content: "let x = 1;" },
		}),
	);
	assert.equal(created.ok, true);
	assert.equal(created.kind, "code");
	const read = JSON.parse(
		await runtime.dispatchToolCall(tenant, {
			name: "artifact.read",
			input: { id: created.id },
		}),
	);
	assert.equal(read.content, "let x = 1;");
	// another tenant's artifact is invisible through the tool as well
	const foreign = await runtime.dispatchToolCall(
		{ id: "t2", provider: { kind: "mock" } },
		{ name: "artifact.read", input: { id: created.id } },
	);
	assert.match(foreign, /^Error: artifact not found/);
	// a missing title is a fail-soft error string, not a throw
	const noTitle = await runtime.dispatchToolCall(tenant, {
		name: "artifact.create",
		input: { content: "orphan" },
	});
	assert.match(noTitle, /^Error: artifact\.create requires a title/);
});

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-artifacts-"));
	process.env.ANGELAGENT_AUTH_TOKEN = "artifacts-test-token";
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
	for (const id of ["art-a", "art-b"])
		store.putTenant({
			id,
			name: id.toUpperCase(),
			description: "",
			members: [],
			flowRules: [],
			pinnedFlows: [],
		});
}

test("routes: artifacts CRUD happy path + list strips content", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const created = await request("/api/artifacts?tenant=art-a", {
		method: "POST",
		body: JSON.stringify({
			title: "Report",
			kind: "markdown",
			content: "# Body",
			sessionId: "sess-1",
		}),
	});
	assert.equal(created.status, 201);
	assert.equal(created.body.content, "# Body");
	const id = created.body.id;
	const list = await request("/api/artifacts?tenant=art-a");
	assert.equal(list.status, 200);
	assert.equal(list.body.length, 1);
	assert.equal(list.body[0].content, undefined);
	assert.equal(list.body[0].bytes, 6);
	const bySession = await request("/api/artifacts?tenant=art-a&session=sess-1");
	assert.equal(bySession.body.length, 1);
	const otherSession = await request("/api/artifacts?tenant=art-a&session=nope");
	assert.equal(otherSession.body.length, 0);
	const got = await request(`/api/artifacts/${id}?tenant=art-a`);
	assert.equal(got.status, 200);
	assert.equal(got.body.content, "# Body");
	const patched = await request(`/api/artifacts/${id}?tenant=art-a`, {
		method: "PATCH",
		body: JSON.stringify({ title: "Report v2" }),
	});
	assert.equal(patched.status, 200);
	assert.equal(patched.body.title, "Report v2");
	const del = await request(`/api/artifacts/${id}?tenant=art-a`, {
		method: "DELETE",
	});
	assert.equal(del.status, 200);
	const gone = await request(`/api/artifacts/${id}?tenant=art-a`);
	assert.equal(gone.status, 404);
});

test("routes: cross-tenant id access is 404 and never mutates", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	seedTenants(store);
	const created = await request("/api/artifacts?tenant=art-a", {
		method: "POST",
		body: JSON.stringify({ title: "Private", content: "secret body" }),
	});
	const id = created.body.id;
	for (const method of ["GET", "PATCH", "DELETE"]) {
		const r = await request(`/api/artifacts/${id}?tenant=art-b`, {
			method,
			body: method === "PATCH" ? JSON.stringify({ title: "hijack" }) : undefined,
		});
		assert.equal(r.status, 404, `${method} cross-tenant must 404`);
	}
	// untouched by the foreign PATCH/DELETE attempts
	const still = await request(`/api/artifacts/${id}?tenant=art-a`);
	assert.equal(still.status, 200);
	assert.equal(still.body.title, "Private");
	// foreign list stays empty; unknown tenant 404s
	const foreignList = await request("/api/artifacts?tenant=art-b");
	assert.equal(foreignList.body.length, 0);
	const unknown = await request("/api/artifacts?tenant=ghost");
	assert.equal(unknown.status, 404);
	// validation: missing title/content is a 400, oversized content a 413
	const bad = await request("/api/artifacts?tenant=art-a", {
		method: "POST",
		body: JSON.stringify({ title: "no content" }),
	});
	assert.equal(bad.status, 400);
	const big = await request("/api/artifacts?tenant=art-a", {
		method: "POST",
		body: JSON.stringify({ title: "big", content: "x".repeat(200_001) }),
	});
	assert.equal(big.status, 413);
});
