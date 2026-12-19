// tests/observation-writer.test.js - Fix 3 observation writer (TODO L116;
// ruled Dec 15, 2026: FULL capture, tenant-scoped, retention-capped,
// sampling a config knob defaulting to FULL).
//
//   O-1: a verified surface.observation is recorded in full by default.
//   O-2: non-observation messages are not recorded.
//   O-3: an idempotent re-delivery does not double-record.
//   O-4: the sampling knob is deterministic and defaults to full capture.
//   O-5: the per-tenant retention cap prunes oldest first.
//   O-6: records are tenant-scoped - no cross-tenant leakage in reads.
//   O-7: a failed record write fails the send visibly, and the retry
//        (duplicate-ack path) still lands the record exactly once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../backend/src/store.js";
import { MessagingService, generateIdentity, signEnvelope } from "../backend/src/messaging.js";
import { sampledIn } from "../backend/src/observations.js";

function boot() {
	const store = new Store(join(mkdtempSync(join(tmpdir(), "obs-writer-")), "db.json"));
	const svc = new MessagingService(store);
	const w = generateIdentity();
	const c = generateIdentity();
	svc.registerAgent({ id: "obs-worker", publicKeyPem: w.publicKeyPem, role: "worker", tenantId: "demo" });
	svc.registerAgent({ id: "coord", publicKeyPem: c.publicKeyPem, role: "coordinator", tenantId: "demo" });
	const w2 = generateIdentity();
	const c2 = generateIdentity();
	svc.registerAgent({ id: "obs-other", publicKeyPem: w2.publicKeyPem, role: "worker", tenantId: "other" });
	svc.registerAgent({ id: "coord-other", publicKeyPem: c2.publicKeyPem, role: "coordinator", tenantId: "other" });
	return { store, svc, keys: { "obs-worker": w, "obs-other": w2 } };
}

let seq = 0;
function sendObs(svc, keys, sender, to, payload = {}) {
	const body = JSON.stringify({ kind: "surface.observation", origin: "muse.ai", observation: { text: "page text", ...payload } });
	const env = { sender, to, channelId: "", ts: Date.now(), nonce: `obs-${++seq}-${Date.now()}`, body };
	return svc.send({ ...env, signature: signEnvelope(keys[sender].privateKeyPem, env) });
}

test("O-1 full capture by default", () => {
	const { store, svc, keys } = boot();
	const m = sendObs(svc, keys, "obs-worker", "coord", { text: "hello world" });
	const rows = store.listObservations("demo");
	assert.equal(rows.length, 1);
	assert.equal(rows[0].id, m.id);
	assert.equal(rows[0].sender, "obs-worker");
	assert.equal(rows[0].origin, "muse.ai");
	assert.equal(rows[0].body.observation.text, "hello world");
	assert.equal(rows[0].tenantId, "demo");
});

test("O-2 non-observation messages are not recorded", () => {
	const { store, svc, keys } = boot();
	const env = { sender: "obs-worker", to: "coord", channelId: "", ts: Date.now(), nonce: `plain-${Date.now()}`, body: "just a chat message" };
	svc.send({ ...env, signature: signEnvelope(keys["obs-worker"].privateKeyPem, env) });
	assert.equal(store.listObservations("demo").length, 0);
});

test("O-3 re-delivery does not double-record", () => {
	const { store, svc, keys } = boot();
	const body = JSON.stringify({ kind: "surface.observation", observation: { text: "x" } });
	const env = { sender: "obs-worker", to: "coord", channelId: "", ts: Date.now(), nonce: `dup-${Date.now()}`, body };
	const sig = signEnvelope(keys["obs-worker"].privateKeyPem, env);
	svc.send({ ...env, signature: sig });
	const again = svc.send({ ...env, signature: sig });
	assert.equal(again.duplicate, true);
	assert.equal(store.listObservations("demo").length, 1);
});

test("O-4 sampling knob: deterministic, default full", () => {
	assert.equal(sampledIn("any-id", 1), true);
	assert.equal(sampledIn("any-id", 0), false);
	assert.equal(sampledIn("stable-id", 0.5), sampledIn("stable-id", 0.5));
	const { store, svc, keys } = boot();
	process.env.ANGELAGENT_OBSERVATION_SAMPLE = "0";
	try {
		sendObs(svc, keys, "obs-worker", "coord");
		assert.equal(store.listObservations("demo").length, 0);
	} finally {
		delete process.env.ANGELAGENT_OBSERVATION_SAMPLE;
	}
	sendObs(svc, keys, "obs-worker", "coord");
	assert.equal(store.listObservations("demo").length, 1);
});

test("O-5 retention cap prunes oldest first", () => {
	const { store, svc, keys } = boot();
	process.env.ANGELAGENT_OBSERVATION_CAP = "3";
	try {
		const ids = [];
		for (let i = 0; i < 5; i++) ids.push(sendObs(svc, keys, "obs-worker", "coord", { text: `n${i}` }).id);
		const rows = store.listObservations("demo", 10);
		assert.equal(rows.length, 3);
		assert.deepEqual(rows.map((r) => r.id).sort(), [ids[2], ids[3], ids[4]].sort());
	} finally {
		delete process.env.ANGELAGENT_OBSERVATION_CAP;
	}
});

test("O-6 tenant isolation on reads", () => {
	const { store, svc, keys } = boot();
	sendObs(svc, keys, "obs-other", "coord-other");
	assert.equal(store.listObservations("demo").length, 0);
	assert.equal(store.listObservations("other").length, 1);
});

test("O-7 failed write fails visibly; retry converges", () => {
	const { store, svc, keys } = boot();
	const body = JSON.stringify({ kind: "surface.observation", observation: { text: "fragile" } });
	const env = { sender: "obs-worker", to: "coord", channelId: "", ts: Date.now(), nonce: `fail-${Date.now()}`, body };
	const sig = signEnvelope(keys["obs-worker"].privateKeyPem, env);
	const original = store.recordObservation.bind(store);
	store.recordObservation = () => { throw new Error("disk on fire"); };
	assert.throws(() => svc.send({ ...env, signature: sig }), /disk on fire/);
	store.recordObservation = original;
	const ack = svc.send({ ...env, signature: sig });
	assert.equal(ack.duplicate, true);
	const rows = store.listObservations("demo");
	assert.equal(rows.length, 1);
	assert.equal(rows[0].body.observation.text, "fragile");
});
