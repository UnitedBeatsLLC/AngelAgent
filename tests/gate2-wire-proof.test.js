// tests/gate2-wire-proof.test.js - GATE 2 cross-implementation proof.
//
// Spec docs/A2A_EXTENSION_SPEC.md Gate 2: authorization independent of
// signature (the confused-deputy lesson). canObserve (messaging.js) is
// the mechanism - member or ancestor-coordinator, hard tenant-scoped,
// private-chats member-only - but every prior test exercised it from
// INSIDE the codebase (service imports, provisioned identities, the
// repo's own signEnvelope helper). This proof is the second
// implementation: a wire client written from docs/MESSAGING.md alone.
// It imports NOTHING from backend/src except the server under test,
// generates its own Ed25519 identities with node:crypto, builds the
// canonical envelope itself, and speaks only public HTTP. If an
// independent implementer can drive the protocol and the gate still
// holds - coordinators observe their chain, nobody else observes
// anything - Gate 2 is proven at the boundary where it matters.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---- the second implementation's client (spec-only, no repo code) ----
function newIdentity() {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	return {
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
	};
}
const canonical = ({ sender, to = "", channelId = "", ts, nonce, body }) =>
	[sender, to, channelId, ts, nonce, body].join("|");
function sign(id, env) {
	return crypto
		.sign(null, Buffer.from(canonical(env)), crypto.createPrivateKey(id.privateKeyPem))
		.toString("base64");
}

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-gate2-"));
	process.env.ANGELAGENT_AUTH_TOKEN = "g2-operator-token";
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const call = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: {
				authorization: "Bearer g2-operator-token",
				"content-type": "application/json",
				...(o.headers || {}),
			},
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return { call, close: () => new Promise((r) => server.close(r)) };
}

// Scenario: two tenants, each with a coordinator -> worker chain and an
// unlinked peer. The worker posts to a shared-work channel and to a
// private-chats channel. Returns everything the assertions need.
async function scenario(app) {
	const ids = {};
	const reg = async (id, tenantId, extra = {}) => {
		ids[id] = newIdentity();
		const r = await app.call("/api/agents/register", {
			method: "POST",
			body: JSON.stringify({ id, tenantId, publicKeyPem: ids[id].publicKeyPem, ...extra }),
		});
		assert.equal(r.status, 201, `register ${id}: ${JSON.stringify(r.body)}`);
	};
	await reg("g2-coord-a", "g2-alpha", { role: "coordinator" });
	await reg("g2-worker-a", "g2-alpha", { coordinatorId: "g2-coord-a" });
	await reg("g2-peer-a", "g2-alpha");
	await reg("g2-coord-b", "g2-beta", { role: "coordinator" });
	await reg("g2-worker-b", "g2-beta", { coordinatorId: "g2-coord-b" });
	const mkChan = async (name, tenantId, members, topic) => {
		const r = await app.call("/api/channels", {
			method: "POST",
			body: JSON.stringify({ name, tenantId, members, topic }),
		});
		assert.equal(r.status, 201, `channel ${name}: ${JSON.stringify(r.body)}`);
		return r.body.id;
	};
	const workA = await mkChan("g2-work-a", "g2-alpha", ["g2-worker-a"], "shared-work");
	const workB = await mkChan("g2-work-b", "g2-beta", ["g2-worker-b"], "shared-work");
	const post = async (from, channelId, bodyText) => {
		const env = {
			sender: from,
			to: "",
			channelId,
			ts: Date.now(),
			nonce: `g2-${crypto.randomBytes(6).toString("hex")}`,
			body: bodyText,
		};
		return app.call("/api/messages", {
			method: "POST",
			body: JSON.stringify({ ...env, signature: sign(ids[from], env) }),
		});
	};
	const sentWork = await post("g2-worker-a", workA, "g2 secret work note");
	assert.equal(sentWork.status, 201, `worker post to work channel: ${JSON.stringify(sentWork.body)}`);
	// Private traffic at the wire level is a DM (send with `to`): the
	// flow rules refuse to form channels on the private-chats topic at
	// all (visibility "employee-only" is not channel-safe), so no
	// private-chats channel can even be created over the API - the
	// member-only canObserve rule for such rows guards store-level
	// data, and the wire-reachable private surface is the DM below.
	const dmEnv = {
		sender: "g2-worker-a",
		to: "g2-peer-a",
		channelId: "",
		ts: Date.now(),
		nonce: `g2-${crypto.randomBytes(6).toString("hex")}`,
		body: "g2 secret dm note",
	};
	const sentDm = await app.call("/api/messages", {
		method: "POST",
		body: JSON.stringify({ ...dmEnv, signature: sign(ids["g2-worker-a"], dmEnv) }),
	});
	assert.equal(sentDm.status, 201, `worker DM: ${JSON.stringify(sentDm.body)}`);
	const history = (agent, channelId) =>
		app.call(`/api/channels/${channelId}/messages`, { headers: { "x-agent-id": agent } });
	return { ids, post, history, workA, workB };
}

test("G2-1 a member reads their own channel history over the wire", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const h = await s.history("g2-worker-a", s.workA);
		assert.equal(h.status, 200);
		assert.ok(JSON.stringify(h.body).includes("g2 secret work note"));
	} finally { await app.close(); }
});

test("G2-2 an ancestor coordinator OBSERVES a subordinate's shared-work channel", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const h = await s.history("g2-coord-a", s.workA);
		assert.equal(h.status, 200, `coordinator observation must pass: ${JSON.stringify(h.body)}`);
		assert.ok(JSON.stringify(h.body).includes("g2 secret work note"));
		const inbox = await app.call("/api/messages/inbox?agent=g2-coord-a&observe=true");
		assert.equal(inbox.status, 200);
		assert.ok(JSON.stringify(inbox.body).includes("g2 secret work note"));
	} finally { await app.close(); }
});

test("G2-3 an unlinked peer in the same tenant is denied", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const h = await s.history("g2-peer-a", s.workA);
		assert.equal(h.status, 403, `peer must be denied: ${JSON.stringify(h.body)}`);
		const inbox = await app.call("/api/messages/inbox?agent=g2-peer-a&observe=true");
		assert.ok(!JSON.stringify(inbox.body).includes("g2 secret work note"));
	} finally { await app.close(); }
});

test("G2-4 private traffic is not observable - the coordinator's observe inbox excludes DMs", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const coordInbox = await app.call("/api/messages/inbox?agent=g2-coord-a&observe=true");
		assert.equal(coordInbox.status, 200);
		assert.ok(
			!JSON.stringify(coordInbox.body).includes("g2 secret dm note"),
			"coordinator observation must never reach a subordinate's private DM",
		);
		const peerInbox = await app.call("/api/messages/inbox?agent=g2-peer-a");
		assert.ok(JSON.stringify(peerInbox.body).includes("g2 secret dm note"), "the DM recipient does receive it");
	} finally { await app.close(); }
});

test("G2-5 the confused deputy: a cross-tenant coordinator is denied outright", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const h = await s.history("g2-coord-b", s.workA);
		assert.equal(h.status, 403, `cross-tenant coordinator must be denied: ${JSON.stringify(h.body)}`);
		const back = await s.history("g2-coord-a", s.workB);
		assert.equal(back.status, 403);
		const member = await s.history("g2-worker-b", s.workA);
		assert.equal(member.status, 403);
	} finally { await app.close(); }
});

test("G2-6 an unregistered viewer identity is denied, not defaulted in", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const h = await s.history("g2-ghost", s.workA);
		assert.equal(h.status, 403, `ghost viewer must be denied: ${JSON.stringify(h.body)}`);
	} finally { await app.close(); }
});

test("G2-7 the wire path itself verifies signatures (tampered envelope rejected)", async () => {
	const app = await boot();
	try {
		const s = await scenario(app);
		const env = {
			sender: "g2-worker-a",
			to: "",
			channelId: s.workA,
			ts: Date.now(),
			nonce: `g2-${crypto.randomBytes(6).toString("hex")}`,
			body: "original",
		};
		const forged = await app.call("/api/messages", {
			method: "POST",
			body: JSON.stringify({ ...env, body: "tampered", signature: sign(s.ids["g2-worker-a"], env) }),
		});
		assert.ok(forged.status >= 400, `tampered envelope must be rejected, got ${forged.status}`);
		const h = await s.history("g2-worker-a", s.workA);
		assert.ok(!JSON.stringify(h.body).includes("tampered"));
	} finally { await app.close(); }
});
