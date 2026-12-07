// agent-register-hardening.test.js - /api/agents/register never files an
// agent under the "default" tenant silently.
//
// The route spread the request body into registerAgent, whose tenantId
// parameter defaults to "default" — so any caller omitting tenantId produced
// an agent OUTSIDE every tenant (the sibling of the P1 isolation bug:
// unscoped agents escape cross-tenant gating and teardown sweeps). The
// contract is now fail-closed:
//   - body tenantId wins,
//   - else the explicit request context (?tenant= or a connector pin) supplies
//     it (the frontend device form already sends ?tenant= via api()),
//   - with neither, 400 — never a silent "default".
//
// Run: node --test tests/agent-register-hardening.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { generateIdentity } from "../backend/src/messaging.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-hardening-"));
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

const dbOf = (app) => JSON.parse(fs.readFileSync(path.join(app.dir, "db.json"), "utf8"));
const provision = (app, id) =>
	app.request("/api/tenants/provision", {
		method: "POST",
		body: JSON.stringify({
			hierarchy: {
				tenantId: id,
				businessName: id,
				layers: [{ id: "owner", kind: "owner", name: "Owner", role: "x" }],
			},
		}),
	});

test("registration without any tenant fails closed (400, never 'default')", async () => {
	const app = await boot();
	try {
		const id = `dev-${Date.now()}`;
		const key = generateIdentity();
		const res = await app.request("/api/agents/register", {
			method: "POST",
			body: JSON.stringify({ id, platform: "web", role: "worker", publicKeyPem: key.publicKeyPem }),
		});
		assert.equal(res.status, 400, `no tenant anywhere must 400, got ${res.status}: ${JSON.stringify(res.body)}`);
		const db = dbOf(app);
		assert.ok(!db.agents[id], "a failed registration must leave no agent behind");
	} finally {
		await app.close();
	}
});

test("?tenant= supplies the scope when the body omits it (the device form)", async () => {
	const app = await boot();
	try {
		await provision(app, "scoped-llc");
		const id = `dev-${Date.now()}`;
		const key = generateIdentity();
		const res = await app.request("/api/agents/register?tenant=scoped-llc", {
			method: "POST",
			body: JSON.stringify({ id, platform: "web", role: "worker", publicKeyPem: key.publicKeyPem }),
		});
		assert.equal(res.status, 201, `scoped registration must succeed, got ${res.status}: ${JSON.stringify(res.body)}`);
		const db = dbOf(app);
		assert.equal(db.agents[id]?.tenantId, "scoped-llc", "the agent must carry the request context's tenant");
	} finally {
		await app.close();
	}
});

test("an explicit body tenantId wins and is recorded verbatim", async () => {
	const app = await boot();
	try {
		await provision(app, "body-llc");
		const id = `dev-${Date.now()}`;
		const key = generateIdentity();
		const res = await app.request("/api/agents/register", {
			method: "POST",
			body: JSON.stringify({ id, platform: "web", role: "worker", tenantId: "body-llc", publicKeyPem: key.publicKeyPem }),
		});
		assert.equal(res.status, 201);
		const db = dbOf(app);
		assert.equal(db.agents[id]?.tenantId, "body-llc");
	} finally {
		await app.close();
	}
});
