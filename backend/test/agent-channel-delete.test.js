// Agent + channel delete-surface contract (v0.44.22) — the finding
// tools/qa-audit/form-mutate.mjs filed on 2026-12-09: the agent registry and
// channels had NO removal path (no DELETE route, no in-app affordance), the
// same "QA residue with no way out" gap memory had before v0.43.31. The
// contract pinned here mirrors memory.delete:
//
//   R-AG1: DELETE removes the row (200 + audit tombstone) — the registry
//          listing agrees afterwards.
//   R-AG2: DELETE on an unknown or CROSS-TENANT agent is 404 (isolation).
//   R-CH1: DELETE removes the channel AND sweeps its secure-message history
//          (no orphan rows outlive channelHistory, their only read path).
//   R-CH2: unknown / cross-tenant channel delete is 404.
//   R-CH3: a UI-shaped create (body without tenantId, ?tenant=demo) lands in
//          tenant "demo" — pins the v0.44.22 tenant-derivation fix (before it,
//          every UI-created channel silently landed in "default").
//
// Boot pattern: memory-role-visibility.test.js (local mode, fresh temp DB).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "agchdel-")), "db.json");
delete process.env.ANGELAGENT_PG;
const { server, store } = await import("../src/server.js");
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => server.close());

const agentId = "qa-del-agent";
const chanName = "[QA-AUDIT-TEST] del-channel";

test("R-AG1 delete removes the agent (200 + audit tombstone)", async () => {
	const reg = await fetch(`${base}/api/agents/register?tenant=demo`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ id: agentId, platform: "web", generateKey: true }),
	});
	assert.equal(reg.status, 201);

	const del = await fetch(`${base}/api/agents/${agentId}?tenant=demo`, { method: "DELETE" });
	assert.equal(del.status, 200);
	assert.equal((await del.json()).deleted, agentId);

	const list = await (await fetch(`${base}/api/agents`)).json();
	assert.ok(!list.some((a) => a.id === agentId), "deleted agent still in the registry listing");
	assert.ok(
		store.db.audit.some((e) => e.action === "agent.deleted"),
		"no audit tombstone for the agent delete",
	);
});

test("R-AG2 unknown and cross-tenant agent deletes are 404", async () => {
	const unknown = await fetch(`${base}/api/agents/no-such-agent?tenant=demo`, { method: "DELETE" });
	assert.equal(unknown.status, 404, "unknown agent must 404");

	// A second REAL tenant (needTenant 404s on nonexistent tenants, which
	// would not exercise the agent's own tenant mismatch).
	store.putTenant({ id: "t-two", name: "T Two", ui: { mode: "parity" } });
	await fetch(`${base}/api/agents/register?tenant=demo`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ id: "qa-cross-agent", platform: "web", generateKey: true }),
	});
	const cross = await fetch(`${base}/api/agents/qa-cross-agent?tenant=t-two`, { method: "DELETE" });
	assert.equal(cross.status, 404, "cross-tenant agent delete must 404");
	assert.ok(store.getAgent("qa-cross-agent"), "cross-tenant delete must not remove the row");
});

test("R-CH3 a UI-shaped create lands in the request tenant (not 'default')", async () => {
	const r = await fetch(`${base}/api/channels?tenant=demo`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: chanName, createdBy: agentId }),
	});
	assert.equal(r.status, 201);
	const ch = await r.json();
	assert.equal(ch.tenantId, "demo", `channel landed in tenant "${ch.tenantId}" — derivation regressed`);
});

test("R-CH1 delete sweeps the channel and its secure-message history", async () => {
	const ch = (await (await fetch(`${base}/api/channels`)).json()).find((c) => c.name === chanName);
	assert.ok(ch, "setup: the channel must exist before delete");

	// Seed a message in the channel's history — channelHistory reads exactly
	// this shape (messaging.channelHistory -> listSecureMessages by channelId).
	store.addSecureMessage({ id: "m-sweep-1", channelId: ch.id, sender: "x", to: "", ts: 1, nonce: "n", body: "hi", signature: "s" });
	assert.equal(store.listSecureMessages().filter((m) => m.channelId === ch.id).length, 1, "setup: seeded message");

	const del = await fetch(`${base}/api/channels/${ch.id}?tenant=demo`, { method: "DELETE" });
	assert.equal(del.status, 200);
	const ack = await del.json();
	assert.equal(ack.deleted, ch.id);
	assert.equal(ack.sweptMessages, 1, "the delete must report the swept message count");

	const list = await (await fetch(`${base}/api/channels`)).json();
	assert.ok(!list.some((c) => c.id === ch.id), "deleted channel still listed");
	assert.equal(
		store.listSecureMessages().filter((m) => m.channelId === ch.id).length,
		0,
		"orphan secure messages survived their channel",
	);
	assert.ok(
		store.db.audit.some((e) => e.action === "channel.deleted"),
		"no audit tombstone for the channel delete",
	);
});

test("R-CH2 unknown and cross-tenant channel deletes are 404", async () => {
	const unknown = await fetch(`${base}/api/channels/no-such-chan?tenant=demo`, { method: "DELETE" });
	assert.equal(unknown.status, 404, "unknown channel must 404");

	const r = await fetch(`${base}/api/channels?tenant=demo`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: "[QA-AUDIT-TEST] cross-chan", createdBy: agentId }),
	});
	assert.equal(r.status, 201);
	const ch = await r.json();
	const cross = await fetch(`${base}/api/channels/${ch.id}?tenant=t-two`, { method: "DELETE" });
	assert.equal(cross.status, 404, "cross-tenant channel delete must 404");
	assert.ok(store.getChannel(ch.id), "cross-tenant delete must not remove the row");
});