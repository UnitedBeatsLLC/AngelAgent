// tests/transport-demotion.test.js — acceptance gate 3 (A2A_EXTENSION_SPEC §9).
//
// "DOM-fallback demotion test: with the native API stubbed out, the adapter
//  demotes to DOM transport and deliveredVia[] records it (transport hierarchy
//  §2)."
//
// Transport hierarchy §2: native API (tier 1) > DOM fallback (tier 3).
// The adapter probes the native API; when unavailable it demotes to DOM and
// the message's deliveredVia[] hop ledger records the transport used.
//
//   D-F1: selectTransport demotes to DOM when the probe throws.
//   D-F2: selectTransport demotes to DOM when the probe returns non-OK.
//   D-F3: selectTransport stays native when the probe returns OK.
//   D-F4: deliveredVia[] records the `via` transport on message creation.
//   D-F5: deliveredVia[] deduplicates the transport identifier.
//   D-F6: selectTransport is idempotent (same input, same output).
//
// Boot: envelope.js (pure JS) + MessagingService on a temp Store.
// Run: node --test tests/transport-demotion.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	selectTransport,
	TRANSPORT,
} from "../connectors/extension/envelope.js";
import {
	MessagingService,
	generateIdentity,
	signEnvelope,
} from "../backend/src/messaging.js";
import { Store } from "../backend/src/store.js";

// ---- D-F1: probe throws → DOM demotion -----------------------------------
test("D-F1: selectTransport demotes to DOM when the probe throws", async () => {
	const fetchFn = () => {
		throw new Error("network unreachable");
	};
	const result = await selectTransport(fetchFn);
	assert.equal(result.tier, TRANSPORT.DOM);
	assert.equal(result.demoted, true);
});

// ---- D-F2: probe returns non-OK → DOM demotion ---------------------------
test("D-F2: selectTransport demotes to DOM when the probe returns non-OK", async () => {
	const fetchFn = () => Promise.resolve({ ok: false, status: 404 });
	const result = await selectTransport(fetchFn);
	assert.equal(result.tier, TRANSPORT.DOM);
	assert.equal(result.demoted, true);
});

// ---- D-F3: probe returns OK → native (no demotion) ----------------------
test("D-F3: selectTransport stays native when the probe returns OK", async () => {
	const fetchFn = () => Promise.resolve({ ok: true, status: 200 });
	const result = await selectTransport(fetchFn);
	assert.equal(result.tier, TRANSPORT.NATIVE);
	assert.equal(result.demoted, false);
});

// ---- D-F4: deliveredVia[] records the via transport ----------------------
function boot() {
	const store = new Store(
		join(mkdtempSync(join(tmpdir(), "transport-")), "db.json"),
	);
	const svc = new MessagingService(store);
	const a = generateIdentity();
	const b = generateIdentity();
	svc.registerAgent({
		id: "sender",
		publicKeyPem: a.publicKeyPem,
		role: "worker",
		tenantId: "demo",
	});
	svc.registerAgent({
		id: "recv",
		publicKeyPem: b.publicKeyPem,
		role: "coordinator",
		tenantId: "demo",
	});
	return { store, svc, senderKey: a };
}

function makeEnvelope(senderKey, senderId, to, bodyText) {
	const env = {
		sender: senderId,
		to,
		channelId: "",
		ts: Date.now(),
		nonce: `n-${Math.random().toString(36).slice(2)}`,
		body: bodyText,
	};
	const sig = signEnvelope(senderKey.privateKeyPem, env);
	return { ...env, signature: sig };
}

test("D-F4: deliveredVia[] records the via transport on message creation", () => {
	const { svc, senderKey } = boot();
	const env = makeEnvelope(senderKey, "sender", "recv", "hello");
	const msg = svc.send({ ...env, via: "extension:muse.ai" });
	assert.ok(Array.isArray(msg.deliveredVia));
	assert.ok(msg.deliveredVia.includes("extension:muse.ai"));
	// the local hop is always present (the message originates locally)
	assert.ok(msg.deliveredVia.includes("angelagent-local"));
});

// ---- D-F5: deliveredVia[] deduplicates the transport identifier ----------
test("D-F5: deliveredVia[] deduplicates the transport identifier", () => {
	const { store, svc, senderKey } = boot();
	const env = makeEnvelope(senderKey, "sender", "recv", "hello");
	const msg = svc.send({ ...env, via: "extension:muse.ai" });
	// markDelivered with the same via must not duplicate
	store.markDelivered(msg.id, "extension:muse.ai");
	const stored = store.listSecureMessages().find((m) => m.id === msg.id);
	assert.equal(stored.deliveredVia.filter((v) => v === "extension:muse.ai").length, 1);
});

// ---- D-F6: selectTransport is idempotent --------------------------------
test("D-F6: selectTransport is idempotent (same input, same output)", async () => {
	const fetchFn = () => Promise.resolve({ ok: false, status: 500 });
	const r1 = await selectTransport(fetchFn);
	const r2 = await selectTransport(fetchFn);
	assert.deepEqual(r1, r2);
});
