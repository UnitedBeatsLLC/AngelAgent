// tests/background-delivery.test.js — push-based result bus (docs/MUSE_INTERNALS.md
// §1.1, TODO Muse follow-through (c)): background results arrive in a later
// turn's context, the model never polls for them, and a restart cannot drop one.
//
//   D-V1: a pending delivery is flushed into the next turn's model-visible
//         history as a `[runtime delivery: ...]` row.
//   D-V2: it is marked delivered — the following turn does not re-send it.
//   D-V3: restart-recovery — a pending delivery survives a store reload and
//         flushes on the first turn after the reload.
//   D-V4: a subagent's result lands in the PARENT session through the bus.
//   D-V5: an objective's result is delivered to its notify session (not only
//         recorded as `lastResult`).
//   D-V6: delivery rows are NOT time-tagged — they are not user arrivals.
//   D-V7: the prompt contract names the delivery envelope, never-poll, and
//         restart recovery (source pin).
//
// Boot pattern: real Store on a temp file (restart-recovery needs durability)
// + a fake gateway that captures the model-visible history.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../backend/src/store.js";
import {
	AgentRuntime,
	deliveryEnvelope,
	modelMessages,
} from "../backend/src/agent.js";

const dbPath = join(mkdtempSync(join(tmpdir(), "bg-delivery-")), "db.json");
const tenant = { id: "demo", provider: { kind: "mock" }, persona: "p" };

function runtimeOn(store, sent) {
	const gateway = {
		async complete(_t, opts) {
			sent.push(opts);
			return {
				text: "ok",
				usage: { inputTokens: 1, outputTokens: 1 },
				fallback: false,
			};
		},
	};
	return new AgentRuntime(store, gateway, null);
}

test("D-V1 pending delivery lands in the next turn's model context", async () => {
	const store = new Store(dbPath);
	const rt = runtimeOn(store, []);
	const session = store.createSession({ tenantId: "demo", userId: "u1" });
	store.addDelivery({
		tenantId: "demo",
		sessionId: session.id,
		kind: "objective",
		refId: "task-1",
		title: "Daily standup",
		content: "3 blockers cleared",
	});

	const sent = [];
	const rt2 = runtimeOn(store, sent);
	await rt2.chat({ tenant, session, userText: "anything new?" });

	assert.equal(sent.length, 1);
	const rows = sent[0].messages.filter((m) =>
		String(m.content).includes("[runtime delivery:"),
	);
	assert.equal(rows.length, 1, "the delivery must reach the model");
	assert.match(rows[0].content, /^\[runtime delivery: objective task-1\]/);
	assert.ok(rows[0].content.includes("Daily standup"));
	assert.ok(rows[0].content.includes("3 blockers cleared"));
	// the delivery precedes the user turn it arrived before
	const idx = sent[0].messages.findIndex((m) =>
		String(m.content).includes("[runtime delivery:"),
	);
	const userIdx = sent[0].messages.findIndex((m) =>
		String(m.content).includes("anything new?"),
	);
	assert.ok(idx < userIdx, "delivery must arrive in context, not after the turn");
});

test("D-V2 a delivered result is not re-sent on the next turn", async () => {
	const store = new Store(dbPath);
	const session = store.createSession({ tenantId: "demo", userId: "u1" });
	store.addDelivery({
		tenantId: "demo",
		sessionId: session.id,
		kind: "objective",
		refId: "task-2",
		content: "once only",
	});
	const sent = [];
	const rt = runtimeOn(store, sent);
	await rt.chat({ tenant, session, userText: "first" });
	await rt.chat({ tenant, session, userText: "second" });

	assert.equal(sent.length, 2);
	const first = sent[0].messages.filter((m) =>
		String(m.content).includes("[runtime delivery:"),
	);
	const second = sent[1].messages.filter((m) =>
		String(m.content).includes("[runtime delivery:"),
	);
	assert.equal(first.length, 1, "first turn delivers it");
	assert.equal(
		second.length,
		1,
		"second turn sees it once in history, never a duplicate re-flush",
	);
	assert.equal(
		store.pendingDeliveries(session.id).length,
		0,
		"the bus holds nothing left to deliver",
	);

	// and the bus row is marked delivered
	const raw = JSON.parse(readFileSync(dbPath, "utf8"));
	const row = Object.values(raw.deliveries).find((d) => d.refId === "task-2");
	assert.equal(row.status, "delivered");
	assert.ok(row.deliveredAt, "delivered rows carry their delivery time");
});

test("D-V3 restart-recovery: a pending delivery survives a store reload", async () => {
	const store = new Store(dbPath);
	const session = store.createSession({ tenantId: "demo", userId: "u1" });
	store.addDelivery({
		tenantId: "demo",
		sessionId: session.id,
		kind: "scheduled",
		refId: "job-9",
		content: "survives restart",
	});
	assert.equal(store.pendingDeliveries(session.id).length, 1);

	// "restart": a brand-new Store over the same file
	const reloaded = new Store(dbPath);
	assert.equal(
		reloaded.pendingDeliveries(session.id).length,
		1,
		"an undelivered result must still be pending after a reload",
	);

	const sent = [];
	const rt = runtimeOn(reloaded, sent);
	await rt.chat({
		tenant,
		session: reloaded.getSession(session.id),
		userText: "did anything finish?",
	});
	const rows = sent[0].messages.filter((m) =>
		String(m.content).includes("survives restart"),
	);
	assert.equal(rows.length, 1, "the reloaded delivery must land on the next turn");
	assert.match(rows[0].content, /^\[runtime delivery: scheduled job-9\]/);
});

test("D-V4 a subagent result is delivered into the parent session", async () => {
	const store = new Store(dbPath);
	const rt = runtimeOn(store, []);
	const parent = store.createSession({ tenantId: "demo", userId: "u1" });
	const out = await rt.spawnSubagent({
		tenant,
		session: parent,
		task: "summarize the doc",
	});
	assert.ok(out.subagent.parentId === parent.id);

	const rows = store
		.listMessages(parent.id)
		.filter((m) => String(m.content).includes("[runtime delivery:"));
	assert.equal(rows.length, 1, "parent session gets the delivery row");
	assert.match(rows[0].content, /^\[runtime delivery: subagent /);
	assert.ok(rows[0].content.includes("summarize the doc"));
	assert.equal(rows[0].meta?.delivery, true, "row is marked as a runtime delivery");
	assert.equal(rows[0].meta?.kind, "subagent");
	// nothing left pending — the sync path flushed it
	assert.equal(store.pendingDeliveries(parent.id).length, 0);
});

test("D-V5 objective results are delivered to the notify session", async () => {
	const store = new Store(dbPath);
	const inbox = store.createSession({ tenantId: "demo", userId: "u1" });
	const task = store.createTask({
		tenantId: "demo",
		title: "nightly digest",
		objectivePrompt: "compile the digest",
		schedule: { everyMinutes: 60 },
		nextRunAt: "2020-01-01T00:00:00.000Z", // due now
		notifySessionId: inbox.id,
	});
	const rt = runtimeOn(store, []);
	const ran = await rt.runObjectives(tenant);

	assert.equal(ran.length, 1, "the objective must run");
	const updated = store.getTask(task.id);
	assert.ok(updated.lastResult, "the run records lastResult");

	const pending = store.pendingDeliveries(inbox.id);
	assert.equal(pending.length, 1, "the result is queued for the notify session");
	assert.equal(pending[0].kind, "objective");
	assert.equal(pending[0].refId, task.id);
	assert.equal(pending[0].sessionId, inbox.id);
	assert.ok(
		pending[0].content.length > 0,
		"the delivered content is the run's result",
	);
});

test("D-V6 delivery rows are not time-tagged (not user arrivals)", () => {
	const d = {
		kind: "objective",
		refId: "t1",
		title: "Title",
		content: "body",
	};
	const tagged = modelMessages([
		{
			role: "user",
			content: deliveryEnvelope(d),
			ts: new Date().toISOString(),
		},
	]);
	assert.ok(
		tagged[0].content.startsWith("[runtime delivery:"),
		"the envelope must stay at the head — no time tag in front of it",
	);

	// a real user turn still gets its tag
	const taggedUser = modelMessages([
		{ role: "user", content: "hello", ts: new Date().toISOString() },
	]);
	assert.match(
		taggedUser[0].content,
		/^\[(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) /,
	);
});

test("D-V7 prompt names the delivery contract (envelope, never-poll, restart)", async () => {
	const tenantSrc = readFileSync(
		new URL("../backend/src/tenant.js", import.meta.url),
		"utf8",
	);
	assert.ok(
		tenantSrc.includes("[runtime delivery: ...]"),
		"PLATFORM_CORE_PROMPT must name the delivery envelope",
	);
	assert.ok(
		/Never poll or chase/.test(tenantSrc),
		"PLATFORM_CORE_PROMPT must forbid polling for results",
	);
	assert.ok(
		/survive a restart/.test(tenantSrc),
		"PLATFORM_CORE_PROMPT must name the restart-recovery contract",
	);

	const promptDoc = readFileSync(
		new URL("../docs/SYSTEM_PROMPT.md", import.meta.url),
		"utf8",
	);
	assert.ok(
		promptDoc.includes("[runtime delivery: ...]"),
		"SYSTEM_PROMPT.md must name the delivery envelope",
	);
	assert.ok(
		/never poll or chase/.test(promptDoc),
		"SYSTEM_PROMPT.md must forbid polling for results",
	);
	assert.ok(
		/restart does not lose/.test(promptDoc),
		"SYSTEM_PROMPT.md must name the restart-recovery contract",
	);
});
