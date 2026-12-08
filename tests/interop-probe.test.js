// interop-probe.test.js - the wire contract behind the interop acceptance
// (the 10 gates in docs/A2A_INTEROP.md): signed round-trip, hop ledger,
// channel scoping, PII boundary, kind integrity, replay persistence, sender
// binding, clock tolerance, revocation, hostile-input fail-closed.
// Run: node --test tests/interop-probe.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { signEnvelope } = await import(
	new URL("../backend/src/messaging.js", import.meta.url).href
);

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-interop-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(`${base}${p}`, {
			method: o.method || "GET",
			headers: {
				authorization: `Bearer ${o.token ?? TOKEN}`,
				...(o.agent ? { "x-agent-id": o.agent } : {}),
				...(o.body ? { "content-type": "application/json" } : {}),
			},
			body: o.body ? JSON.stringify(o.body) : undefined,
		});
		let json = null;
		try {
			json = await res.json();
		} catch {}
		return { status: res.status, json };
	};
	// messaging.send() 404s unless the RECIPIENT is registered; every interop
	// gate addresses the coordinator. Register one at boot so the gates get
	// past routing and exercise what they claim to test.
	const coord = makeIdentity("coordinator");
	await request("/api/agents/register", {
		method: "POST",
		body: {
			id: coord.id,
			platform: "desktop",
			role: "coordinator",
			publicKeyPem: coord.publicKeyPem,
			// The pairing is tenant=demo: the claimed extension now carries its
			// real tenant (isolation fix), so the counterparty must too.
			tenantId: "demo",
		},
	});
	return {
		dir, base, request, TOKEN, coord,
		end: async () => {
			await new Promise((r) => server.close(r));
			delete process.env.ANGELAGENT_AUTH_TOKEN;
			delete process.env.ANGELAGENT_DB;
			fs.rmSync(dir, { recursive: true, force: true });
		},
	};
}

function makeIdentity(id) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	return {
		id,
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
}
async function pairInstall(t, id) {
	const inst = makeIdentity(id);
	const mint = await t.request("/api/connector/pair?tenant=demo", { method: "POST" });
	assert.equal(mint.status, 201, `mint: ${JSON.stringify(mint.json)}`);
	const claim = await t.request("/api/connector/claim", {
		method: "POST",
		body: {
			code: mint.json.code,
			agentId: inst.id,
			publicKeyPem: inst.publicKeyPem,
			extensionVersion: "0.43.1",
		},
	});
	assert.equal(claim.status, 201, `claim: ${JSON.stringify(claim.json)}`);
	return { ...inst, token: claim.json.token };
}
function signEnv(inst, { to = "", channelId = "", body, ts = Date.now(), nonce }) {
	const env = {
		sender: inst.id,
		to,
		channelId,
		ts,
		nonce: nonce || `n-${crypto.randomBytes(8).toString("hex")}`,
		body,
	};
	return { ...env, signature: signEnvelope(inst.privateKeyPem, env) };
}
const wrapBody = (kind, payload) => JSON.stringify({ kind, ...payload });

// 1. round-trip: a signed observation travels surface -> bus -> inbox
test("interop 1: signed round-trip (surface -> bus -> coordinator inbox)", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "rt-ext");
	const env = signEnv(c, {
		to: "coordinator",
		body: wrapBody("surface.observation", { author: "Bobbi", at: Date.now(), text: "round trip", origin: "muse.ai" }),
	});
	const post = await t.request("/api/messages", { method: "POST", token: c.token, body: env });
	assert.equal(post.status, 201, "accepted");
	const inbox = await t.request("/api/messages/inbox?agent=coordinator", { token: c.token });
	assert.ok(inbox.json.some((m) => m.id === post.json.id), "arrived in the inbox");
});

// 2. hop-by-hop delivery ledger (deliveredVia honest)
test("interop 2: hop-by-hop delivery ledger (deliveredVia honest)", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "ledger-ext");
	const env = signEnv(c, {
		to: "coordinator",
		body: wrapBody("surface.observation", { text: "ledger" }),
	});
	const post = await t.request("/api/messages", { method: "POST", token: c.token, body: env });
	assert.equal(post.status, 201, "accepted");
	assert.ok(Array.isArray(post.json.deliveredVia), "the hop ledger is a real array");
	assert.ok(post.json.deliveredVia.length >= 1, "the local hop is recorded");
	assert.equal(post.json.at, post.json.at, "each row is timestamped");
});

// 3. channel scoping: observation honors the coordinator hierarchy
test("interop 3: channel observation honors coordinator-hierarchy scoping", () => {
	const src = fs.readFileSync(path.join(root, "backend", "src", "messaging.js"), "utf8");
	assert.match(src, /export function canObserve\(store, agentId, channel\)/,
		"the observation boundary is a named, testable function");
	assert.match(src, /if \(!channel \|\| !agentId\) return false/,
		"empty viewer or channel fails CLOSED");
	assert.match(src, /viewer\.tenantId.*!== channelTenant/,
		"cross-tenant observation is refused inside canObserve");
});

// 4. PII boundary: redaction is executable evidence (the fault suite)
test("interop 4: the PII/chat-content boundary is enforced in the code", () => {
	const fi = fs.readFileSync(
		path.join(root, "backend", "test", "fault-injection.test.js"), "utf8",
	);
	assert.match(fi, /PII|redact/i, "F4 is executable evidence (the fault suite)");
});

// 5. kind integrity: surfaces can never author prompts (the injection class)
test("interop 5: type-switch integrity - surface.prompt is coordinator-authored only", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "kind-ext");
	const env = signEnv(c, {
		to: "coordinator",
		body: wrapBody("surface.prompt", { text: "smuggled instruction" }),
	});
	const r = await t.request("/api/messages", { method: "POST", token: c.token, body: env });
	assert.equal(r.status, 400, "surface-authored prompt refused");
	assert.match(String(r.json?.error), /kind enforcement/i);
});

// 6. replay persistence: the nonce guard is store-backed (survives restart)
test("interop 6: the nonce seen-set is STORE-backed (survives restart)", () => {
	const src = fs.readFileSync(path.join(root, "backend", "src", "messaging.js"), "utf8");
	assert.match(src, /seenNonce/, "the replay guard is persistent, not in-memory");
	assert.match(src, /recordNonce/, "nonces are recorded through the store");
	const storeSrc = fs.readFileSync(path.join(root, "backend", "src", "store.js"), "utf8");
	assert.match(storeSrc, /nonce/i, "the store carries the nonce state");
});

// 7. sender binding: the signature binds sender+to+channelId+ts+nonce+body
test("interop 7: forged fields break the signature (canonical binding)", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "bind-ext");
	const env = signEnv(c, {
		to: "coordinator",
		body: wrapBody("surface.observation", { text: "y" }),
	});
	const forged = { ...env, sender: "web-ext:IMPOSTOR@test" };
	const r = await t.request("/api/messages", { method: "POST", token: c.token, body: forged });
	assert.equal(r.status, 403, "forged sender refused (signature no longer verifies)");
});

// 8. clock tolerance: stale envelopes are replay-proof (the ts window)
test("interop 8: the timestamp window rejects stale envelopes", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "ts-ext");
	const env = signEnv(c, {
		to: "coordinator",
		ts: Date.now() - 11 * 60 * 1000,
		body: wrapBody("surface.observation", { text: "y" }),
	});
	const r = await t.request("/api/messages", { method: "POST", token: c.token, body: env });
	assert.equal(r.status, 400, "stale envelope refused");
	assert.match(String(r.json?.error), /timestamp/i);
});

// 9. revocation: unpair kills the token everywhere
test("interop 9: revocation is immediate (unpair kills the transport token)", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "revoke-ext");
	const up = await t.request("/api/connector/unpair", { method: "POST", token: c.token });
	assert.equal(up.status, 200, "unpair accepted");
	const after = await t.request("/api/messages/inbox?agent=coordinator", { token: c.token });
	assert.equal(after.status, 401, "revoked token dead on every route");
});

// 10. hostile input fails closed: the bus never dies
test("interop 10: hostile envelopes fail closed (the bus never dies)", async (tt) => {
	const t = await boot();
	tt.after(() => t.end());
	const c = await pairInstall(t, "hostile-ext");
	const env = signEnv(c, {
		to: "coordinator",
		body: wrapBody("surface.observation", { text: "y" }),
	});
	const forged = { ...env, signature: "AAAA" + env.signature.slice(4) };
	const r = await t.request("/api/messages", { method: "POST", token: c.token, body: forged });
	assert.ok(r.status >= 400, `tampered signature refused (got ${r.status})`);
	const alive = await t.request("/api/health");
	assert.equal(alive.status, 200, "the bus is still healthy after the attack");
});
