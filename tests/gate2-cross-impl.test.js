// tests/gate2-cross-impl.test.js - Gate 2 cross-implementation proof
// (TODO L121c; owner-ruled Dec 15, 2026 as a normal cycle item).
//
// Gate 2 (docs/A2A_INTEROP.md): hierarchical observation is a cross-tenant
// read path and ships only with tenant-scoped authorization proof. Required
// negatives: (1) a coordinator from tenant A cannot observe tenant B
// channels; (2) a non-ancestor observer is denied.
//
// "Cross-implementation" here means two independent authorization surfaces
// must agree on every allow/deny decision:
//   - INTERNAL: MessagingService.canObserve / inbox({observe:true})
//     (the canonical JS implementation other code paths import)
//   - EXTERNAL: GET /api/messages/inbox?observe=true
//     (the HTTP surface any second implementation, bridge, or extension hits)
// plus the tenant-scoped observation log read (GET /api/observations).
//
// Run: node --test tests/gate2-cross-impl.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { MessagingService, generateIdentity, signEnvelope, canObserve } = await import(
	new URL("../backend/src/messaging.js", import.meta.url).href
);
const { Store } = await import(new URL("../backend/src/store.js", import.meta.url).href);

function makeChannel(id, tenantId, members, topic = "shared-work") {
	return { id, tenantId, topic, members };
}

// Fresh two-tenant hierarchy:
//   acme  : acme-coord -> acme-w1 -> acme-w2  (coord is ancestor of both)
//   beta  : beta-coord  -> beta-w1            (separate tenant)
// Channel `acme-chan` lives in acme with members acme-w2 + acme-w1.
function bootInternal() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-gate2-"));
	const store = new Store(path.join(dir, "db.json"));
	const svc = new MessagingService(store);
	const ids = [
		["acme-coord", "coordinator", "acme"],
		["acme-w1", "worker", "acme"],
		["acme-w2", "worker", "acme"],
		["beta-coord", "coordinator", "beta"],
		["beta-w1", "worker", "beta"],
		["stranger", "worker", "acme"],
	];
	const keys = {};
	for (const [id, role, tenantId] of ids) {
		const k = generateIdentity();
		keys[id] = k;
		svc.registerAgent({ id, publicKeyPem: k.publicKeyPem, role, tenantId });
	}
	// hierarchy: acme-w1 reports to acme-coord; acme-w2 reports to acme-w1
	store.putAgent({ ...store.getAgent("acme-w1"), coordinatorId: "acme-coord" });
	store.putAgent({ ...store.getAgent("acme-w2"), coordinatorId: "acme-w1" });
	store.putAgent({ ...store.getAgent("beta-w1"), coordinatorId: "beta-coord" });
	const acmeChan = svc.createChannel({
		id: "acme-chan",
		name: "acme team",
		members: ["acme-w1", "acme-w2"],
		createdBy: "acme-coord",
		tenantId: "acme",
	});
	const privateChan = makeChannel("acme-private", "acme", ["acme-w1"], "private-chats");
	store.putChannel(privateChan);
	return { dir, store, svc, keys, acmeChan, privateChan };
}

function sendGroup(svc, keys, sender, channelId, text) {
	const env = {
		sender,
		to: "",
		channelId,
		ts: Date.now(),
		nonce: `g2-${crypto.randomBytes(4).toString("hex")}`,
		body: text,
	};
	return svc.send({ ...env, signature: signEnvelope(keys[sender].privateKeyPem, env) });
}

function sendObs(svc, keys, sender, to, text) {
	const body = JSON.stringify({
		kind: "surface.observation",
		origin: "muse.ai",
		observation: { text },
	});
	const env = {
		sender,
		to,
		channelId: "",
		ts: Date.now(),
		nonce: `g2o-${crypto.randomBytes(4).toString("hex")}`,
		body,
	};
	return svc.send({ ...env, signature: signEnvelope(keys[sender].privateKeyPem, env) });
}

// ---- G2-A: canObserve negative matrix (the required Gate 2 negatives) ----
test("G2-A: canObserve denies cross-tenant coordinators and non-ancestors", () => {
	const { store, acmeChan, privateChan } = bootInternal();

	// member observes own channel
	assert.equal(canObserve(store, "acme-w2", acmeChan), true, "member observes");
	// ancestor coordinator (acme-coord -> acme-w1 -> acme-w2) observes
	assert.equal(canObserve(store, "acme-coord", acmeChan), true, "ancestor coordinator observes");

	// NEGATIVE 1: coordinator from tenant A cannot observe tenant B channels
	assert.equal(
		canObserve(store, "beta-coord", acmeChan),
		false,
		"cross-tenant coordinator gets nothing",
	);
	assert.equal(
		canObserve(store, "beta-w1", acmeChan),
		false,
		"cross-tenant worker gets nothing",
	);

	// NEGATIVE 2: a non-ancestor observer is denied
	assert.equal(
		canObserve(store, "stranger", acmeChan),
		false,
		"non-ancestor same-tenant observer is denied",
	);

	// private-chats are never hierarchy-readable
	assert.equal(
		canObserve(store, "acme-coord", privateChan),
		false,
		"coordinator cannot observe private-chats",
	);
});

// ---- G2-B: internal inbox and HTTP inbox agree on every observer ----
test("G2-B: internal inbox and HTTP inbox agree (cross-implementation proof)", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-gate2b-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `g2-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, messaging, store: httpStore } = await import(
		new URL("../backend/src/server.js", import.meta.url).href +
			`?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;

	try {
		// Seed one hierarchy + channel on the shared store. INTERNAL
		// (messaging.inbox / canObserve) and EXTERNAL (HTTP) face the
		// same corpus, so any disagreement is an authorization bug.
		const ids = [
			["acme-coord", "coordinator", "acme"],
			["acme-w1", "worker", "acme"],
			["acme-w2", "worker", "acme"],
			["beta-coord", "coordinator", "beta"],
			["stranger", "worker", "acme"],
		];
		const httpKeys = {};
		for (const [id, role, tenantId] of ids) {
			const k = generateIdentity();
			httpKeys[id] = k;
			messaging.registerAgent({ id, publicKeyPem: k.publicKeyPem, role, tenantId });
		}
		httpStore.putAgent({ ...httpStore.getAgent("acme-w1"), coordinatorId: "acme-coord" });
		httpStore.putAgent({ ...httpStore.getAgent("acme-w2"), coordinatorId: "acme-w1" });
		const chan = messaging.createChannel({
			id: "acme-chan",
			name: "acme team",
			members: ["acme-w1", "acme-w2"],
			createdBy: "acme-coord",
			tenantId: "acme",
		});

		const env = {
			sender: "acme-w2",
			to: "",
			channelId: chan.id,
			ts: Date.now(),
			nonce: `g2h-${crypto.randomBytes(4).toString("hex")}`,
			body: "group hi from w2",
		};
		messaging.send({
			...env,
			signature: signEnvelope(httpKeys["acme-w2"].privateKeyPem, env),
		});

		const observers = [
			["acme-w2", true, "member"],
			["acme-coord", true, "ancestor coordinator"],
			["beta-coord", false, "cross-tenant coordinator"],
			["stranger", false, "non-ancestor"],
		];

		for (const [agentId, expectSee, label] of observers) {
			// INTERNAL implementation
			const internal = messaging.inbox(agentId, { observe: true });
			const internalSees = internal.some((m) => m.body === "group hi from w2");
			assert.equal(
				internalSees,
				expectSee,
				`INTERNAL ${label}: expected see=${expectSee}, got ${internalSees}`,
			);

			// EXTERNAL implementation (HTTP)
			const res = await fetch(
				`${base}/api/messages/inbox?observe=true&agent=${encodeURIComponent(agentId)}`,
				{ headers: { authorization: `Bearer ${TOKEN}` } },
			);
			assert.equal(res.status, 200, `HTTP inbox for ${label} must answer`);
			const rows = await res.json();
			const httpSees = Array.isArray(rows) && rows.some((m) => m.body === "group hi from w2");
			assert.equal(
				httpSees,
				expectSee,
				`HTTP ${label}: expected see=${expectSee}, got ${httpSees}`,
			);

			// CROSS-IMPLEMENTATION AGREEMENT (the proof)
			assert.equal(
				internalSees,
				httpSees,
				`cross-impl disagreement for ${label}: internal=${internalSees} http=${httpSees}`,
			);
		}
	} finally {
		await new Promise((r) => server.close(r));
		delete process.env.ANGELAGENT_AUTH_TOKEN;
		delete process.env.ANGELAGENT_DB;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

// ---- G2-C: observation log reads are tenant-scoped on the HTTP surface ----
test("G2-C: GET /api/observations never leaks another tenant's records", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-gate2c-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `g2c-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, messaging, store } = await import(
		new URL("../backend/src/server.js", import.meta.url).href +
			`?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;

	try {
		store.putTenant({
			id: "tenant-a",
			name: "Tenant A",
			provider: { kind: "mock" },
		});
		store.putTenant({
			id: "tenant-b",
			name: "Tenant B",
			provider: { kind: "mock" },
		});
		const wA = generateIdentity();
		const wB = generateIdentity();
		messaging.registerAgent({
			id: "obs-a",
			publicKeyPem: wA.publicKeyPem,
			role: "worker",
			tenantId: "tenant-a",
		});
		messaging.registerAgent({
			id: "obs-b",
			publicKeyPem: wB.publicKeyPem,
			role: "worker",
			tenantId: "tenant-b",
		});
		sendObs(messaging, { "obs-a": wA }, "obs-a", "obs-a", "secret from A");
		sendObs(messaging, { "obs-b": wB }, "obs-b", "obs-b", "secret from B");

		for (const [tenant, mustHave, mustNotHave] of [
			["tenant-a", "secret from A", "secret from B"],
			["tenant-b", "secret from B", "secret from A"],
		]) {
			const res = await fetch(`${base}/api/observations?tenant=${tenant}`, {
				headers: { authorization: `Bearer ${TOKEN}` },
			});
			assert.equal(res.status, 200, `observations for ${tenant} must answer`);
			const body = await res.json();
			const texts = (body.observations || []).map((o) => o.body?.observation?.text);
			assert.ok(
				texts.includes(mustHave),
				`${tenant} must see its own observation, got ${JSON.stringify(texts)}`,
			);
			assert.ok(
				!texts.includes(mustNotHave),
				`${tenant} must NOT see the other tenant's observation, got ${JSON.stringify(texts)}`,
			);
		}
	} finally {
		await new Promise((r) => server.close(r));
		delete process.env.ANGELAGENT_AUTH_TOKEN;
		delete process.env.ANGELAGENT_DB;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
