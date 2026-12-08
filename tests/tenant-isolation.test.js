// tenant-isolation.test.js - agent tenant scoping is real, not nominal.
//
// Found while automating the heartbeat pre-warm: provision.js registered layer
// agents WITHOUT tenantId, so registerAgent's "default" fallback put EVERY
// provisioned agent outside its tenant. Consequences:
//   - the cross-tenant send gate compared "default" !== "default" -> different
//     customers' agents could message each other,
//   - R-3's teardown sweep (a.tenantId === id) never found them, so "delete-
//     by-registry clear" silently left every provisioned agent behind.
// This pins both: provisioned agents carry their tenant, cross-tenant traffic
// is refused VISIBLY (message.rejected audit), and teardown sweeps them.
//
// Run: node --test tests/tenant-isolation.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { signEnvelope, canonicalEnvelope } from "../backend/src/messaging.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-isolation-"));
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
const hierarchy = (id, name) => ({
	tenantId: id,
	businessName: name,
	layers: [
		{ id: "owner", kind: "owner", name: "Owner", role: "Runs it." },
		{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Helps.", approver: "owner" },
	],
});

test("provisioned agents carry their tenant id (the registerAgent pin)", async () => {
	const app = await boot();
	try {
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ generateIdentities: true, hierarchy: hierarchy("acme-llc", "Acme LLC") }),
		});
		const db = dbOf(app);
		const agents = Object.values(db.agents).filter((a) => a.id.startsWith("acme-llc-"));
		assert.ok(agents.length >= 2, `expected provisioned agents, saw ${JSON.stringify(Object.keys(db.agents))}`);
		for (const a of agents) {
			assert.equal(a.tenantId, "acme-llc", `agent ${a.id} must belong to its tenant, got ${a.tenantId}`);
		}
	} finally {
		await app.close();
	}
});

test("cross-tenant sends between different customers are refused visibly", async () => {
	const app = await boot();
	try {
		const prov = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ generateIdentities: true, hierarchy: hierarchy("one-llc", "One LLC") }),
		});
		// Second tenant; its owner agent is the foreign recipient.
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ generateIdentities: true, hierarchy: hierarchy("two-llc", "Two LLC") }),
		});
		const sender = prov.body.agents[0]; // one-llc owner, with its one-time key
		const env = {
			sender: sender.agentId,
			to: "two-llc-owner",
			channelId: "",
			ts: Date.now(),
			nonce: `xtenant-${Date.now()}`,
			body: "[QA] cross-tenant probe — must be refused",
		};
		const res = await app.request("/api/messages", {
			method: "POST",
			body: JSON.stringify({ ...env, signature: signEnvelope(sender.privateKeyPem, env) }),
		});
		assert.equal(res.status, 403, `cross-tenant send must 403, got ${res.status}: ${JSON.stringify(res.body)}`);
		assert.match(String(res.body.error || ""), /cross-tenant/i);

		// The refusal is VISIBLE: a message.rejected audit entry names it.
		const db = dbOf(app);
		const rejection = db.audit.find(
			(e) => e.action === "message.rejected" && /cross-tenant/i.test(JSON.stringify(e.detail || {})),
		);
		assert.ok(rejection, `cross-tenant refusal must be audited, saw: ${JSON.stringify(db.audit.map((e) => e.action))}`);
	} finally {
		await app.close();
	}
});

test("teardown sweeps provisioned agents (R-3 clear is real)", async () => {
	const app = await boot();
	try {
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ generateIdentities: true, hierarchy: hierarchy("doomed-llc", "Doomed LLC") }),
		});
		await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ generateIdentities: true, hierarchy: hierarchy("keeper-llc", "Keeper LLC") }),
		});
		const torn = await app.request("/api/tenants/teardown", {
			method: "POST",
			// confirm is the deliberate exact-match guard on the irreversible
			// path (both transports enforce it) - a stray request cannot destroy
			body: JSON.stringify({ tenantId: "doomed-llc", confirm: "doomed-llc" }),
		});
		assert.equal(torn.status, 200);
		const db = dbOf(app);
		const leftovers = Object.keys(db.agents).filter((id) => id.startsWith("doomed-llc-"));
		assert.deepEqual(leftovers, [], `teardown must sweep the tenant's agents, left behind: ${JSON.stringify(leftovers)}`);
		const survivors = Object.keys(db.agents).filter((id) => id.startsWith("keeper-llc-"));
		assert.ok(survivors.length >= 2, "other tenants' agents must be untouched");
	} finally {
		await app.close();
	}
});
