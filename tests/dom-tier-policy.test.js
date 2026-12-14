// tests/dom-tier-policy.test.js — deliveredVia as POLICY INPUT (A2A_EXTENSION_SPEC §12.2).
//
// DOM-tier content (web surface adapters) is observation + drafts only; flow
// rules must be able to refuse it for gated topics and approvals. The
// transport tier is classified from the `via` parameter (set by the route
// from the authenticated caller, never from the body).
//
//   D-T1: DOM-tier send on the approvals topic is refused (403 + audit).
//   D-T2: native-tier send on the approvals topic is accepted.
//   D-T3: local (internal) send on the approvals topic is accepted.
//   D-T4: the flow-rules resolver receives the transport tier as 3rd arg.
//   D-T5: DOM-tier send on shared-work is accepted (not a restricted topic).
//   D-T6: receiveFromBus carries the native tier (approvals not refused).
//   D-T7: transportTierFor classifies extension/local/natives correctly.
//
// Boot: real Store on a temp file + MessagingService (channel-discretion pattern).
// Run: node --test tests/dom-tier-policy.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../backend/src/store.js";
import {
	MessagingService,
	generateIdentity,
	transportTierFor,
	TRANSPORT_TIER,
	signEnvelope,
	canonicalEnvelope,
} from "../backend/src/messaging.js";

function boot(flowRules = null) {
	const store = new Store(
		join(mkdtempSync(join(tmpdir(), "dom-tier-")), "db.json"),
	);
	const svc = new MessagingService(store, { flowRules });
	const a = generateIdentity();
	const b = generateIdentity();
	svc.registerAgent({ id: "sender", publicKeyPem: a.publicKeyPem, role: "worker", tenantId: "demo" });
	svc.registerAgent({ id: "recv", publicKeyPem: b.publicKeyPem, role: "coordinator", tenantId: "demo" });
	return { store, svc, senderKey: a, recvKey: b };
}

function makeEnvelope(senderKey, senderId, channelId, bodyText) {
	const env = {
		sender: senderId,
		to: "",
		channelId,
		ts: Date.now(),
		nonce: `n-${Math.random().toString(36).slice(2)}`,
		body: bodyText,
	};
	const sig = signEnvelope(senderKey.privateKeyPem, env);
	return { ...env, signature: sig };
}

test("D-T1 DOM-tier send on approvals topic is refused (403 + audit)", () => {
	const { svc, store, senderKey } = boot();
	const ch = svc.createChannel({
		name: "approvals-room",
		topic: "approvals",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "surface.observation", text: "hi" }));
	assert.throws(
		() => svc.send({ ...env, via: "extension" }),
		(err) => {
			assert.equal(err.status, 403);
			assert.match(err.message, /DOM-tier/);
			return true;
		},
	);
	const rejected = store.db.audit.find((e) => e.action === "message.rejected");
	assert.ok(rejected, "audit entry written");
	assert.match(rejected.detail.reason, /DOM-tier/);
});

test("D-T2 native-tier send on approvals topic is accepted", () => {
	const { svc, senderKey } = boot();
	const ch = svc.createChannel({
		name: "approvals-room",
		topic: "approvals",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "tool.result", text: "done" }));
	const msg = svc.send({ ...env, via: "hypernexus-bus" });
	assert.ok(msg.id, "native-tier approvals send accepted");
});

test("D-T3 local send on approvals topic is accepted", () => {
	const { svc, senderKey } = boot();
	const ch = svc.createChannel({
		name: "approvals-room",
		topic: "approvals",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "tool.result", text: "ok" }));
	const msg = svc.send({ ...env, via: "local" });
	assert.ok(msg.id, "local approvals send accepted");
});

test("D-T4 flow-rules resolver receives the transport tier as 3rd arg", () => {
	const seen = [];
	const { svc, senderKey } = boot((topic, tenantId, tier) => {
		seen.push({ topic, tenantId, tier });
		return "tenant-visible";
	});
	const ch = svc.createChannel({
		name: "general",
		topic: "shared-work",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	// createChannel also resolves visibility (tier defaults to LOCAL); the
	// assertion is about the SEND call — clear and drive one send.
	seen.length = 0;
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "surface.observation", text: "hey" }));
	svc.send({ ...env, via: "extension" });
	assert.ok(seen.length >= 1, "resolver called during send");
	assert.equal(seen[0].tier, TRANSPORT_TIER.DOM, "tier passed as 3rd argument");
	assert.equal(seen[0].topic, "shared-work");
});

test("D-T5 DOM-tier send on shared-work is accepted (not restricted)", () => {
	const { svc, senderKey } = boot();
	const ch = svc.createChannel({
		name: "general",
		topic: "shared-work",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "surface.observation", text: "hello" }));
	const msg = svc.send({ ...env, via: "extension" });
	assert.ok(msg.id, "DOM-tier shared-work send accepted");
});

test("D-T6 receiveFromBus carries the native tier (approvals not refused)", () => {
	const { svc, senderKey } = boot();
	const ch = svc.createChannel({
		name: "approvals-room",
		topic: "approvals",
		members: ["sender", "recv"],
		createdBy: "sender",
		tenantId: "demo",
	});
	const env = makeEnvelope(senderKey, "sender", ch.id, JSON.stringify({ kind: "tool.result", text: "bus" }));
	const results = svc.receiveFromBus(JSON.stringify(env));
	assert.equal(results[0].status, "accepted", "bus envelope accepted on approvals");
});

test("D-T7 transportTierFor classifies extension/local/native correctly", () => {
	assert.equal(transportTierFor("extension"), TRANSPORT_TIER.DOM);
	assert.equal(transportTierFor("extension:muse.ai"), TRANSPORT_TIER.DOM);
	assert.equal(transportTierFor("local"), TRANSPORT_TIER.LOCAL);
	assert.equal(transportTierFor(undefined), TRANSPORT_TIER.LOCAL);
	assert.equal(transportTierFor(""), TRANSPORT_TIER.LOCAL);
	assert.equal(transportTierFor("hypernexus-bus"), TRANSPORT_TIER.NATIVE);
	assert.equal(transportTierFor("native"), TRANSPORT_TIER.NATIVE);
});
