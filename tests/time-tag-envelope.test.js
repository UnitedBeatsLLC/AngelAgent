// tests/time-tag-envelope.test.js — source + behavior pin for the context
// envelope time tags (docs/MUSE_INTERNALS.md §1.9, TODO "time tags").
//
// WHY: without a trusted time tag, the model guesses "now" from wall-clock
// sense or stale history and then guesses weekdays on top of that. Inbound
// user turns must carry `[Day YYYY-MM-DD HH:MM:SS TZ]` synthesized from the
// message's stored arrival `ts` — never from the replay clock — so re-sending
// history cannot rewrite when a turn arrived. Synthetic rows (compaction
// summaries) must stay untagged; already-tagged content must never double-tag.
import test from "node:test";
import assert from "node:assert/strict";
import {
	timeTagFor,
	withTimeTag,
	modelMessages,
	AgentRuntime,
} from "../backend/src/agent.js";

test("timeTagFor renders [Day YYYY-MM-DD HH:MM:SS TZ]", () => {
	const when = new Date("2026-12-12T20:30:45.000Z");
	const tag = timeTagFor(when);
	assert.ok(tag, "tag must exist for a valid date");
	assert.match(
		tag,
		/^\[(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} .+\]$/,
		`unexpected tag shape: ${tag}`,
	);
	// Weekday is derived, never guessed — pin it to the Date's own getDay().
	const days = [
		"Sunday",
		"Monday",
		"Tuesday",
		"Wednesday",
		"Thursday",
		"Friday",
		"Saturday",
	];
	const expectedDay = days[when.getDay()];
	assert.ok(
		tag.startsWith(`[${expectedDay} `),
		`weekday must be ${expectedDay}, got ${tag}`,
	);
});

test("timeTagFor returns null on garbage input", () => {
	assert.equal(timeTagFor("not-a-date"), null);
});

test("withTimeTag prepends the tag and preserves body", () => {
	const when = new Date("2026-12-12T20:30:45.000Z");
	const out = withTimeTag("hello", when);
	const lines = out.split("\n");
	assert.equal(lines[0], timeTagFor(when), "first line must be exactly the tag");
	assert.equal(lines.slice(1).join("\n"), "hello");
});

test("withTimeTag never double-tags already-tagged content", () => {
	const once = withTimeTag("hello", new Date("2026-12-12T20:30:45.000Z"));
	const twice = withTimeTag(once, new Date("2026-12-13T01:00:00.000Z"));
	assert.equal(twice, once, "second pass must be a no-op");
});

test("modelMessages tags user turns from arrival ts, leaves others alone", () => {
	const when = new Date("2026-12-12T20:30:45.000Z");
	const ts = when.toISOString();
	const tag = timeTagFor(when);
	const preTagged = "[Sunday 2026-12-13 08:00:00 America/New_York]\nalready tagged";
	const out = modelMessages([
		{ role: "user", content: "do the thing", ts },
		{ role: "assistant", content: "doing it" },
		{ role: "user", content: "[compacted summary of 12 earlier messages]\n…" },
		{ role: "user", content: "no-ts synthetic" },
		{ role: "user", content: preTagged, ts },
	]);
	assert.ok(out[0].content.startsWith(tag), `user turn must be tagged: ${out[0].content}`);
	assert.ok(out[0].content.includes("\ndo the thing"), "body must survive under the tag");
	assert.equal(out[1].content, "doing it", "assistant rows pass through");
	assert.ok(
		out[2].content.startsWith("[compacted summary"),
		"synthetic compaction summary must stay untagged",
	);
	assert.equal(out[3].content, "no-ts synthetic", "missing ts means no tag");
	assert.equal(out[4].content, preTagged, "already-tagged content must not double-tag");
});

test("chat() sends model-visible history with the time tag on the user turn", async () => {
	const when = new Date("2026-12-12T20:30:45.000Z");
	const tag = timeTagFor(when);
	const sent = [];
	const store = {
		addMessage(_sid, msg) {
			return { id: "m1", ts: when.toISOString(), ...msg };
		},
		listMessages() {
			return [{ role: "user", content: "ping", ts: when.toISOString() }];
		},
		pendingDeliveries() {
			return [];
		},
		audit() {},
	};
	const gateway = {
		async complete(_tenant, opts) {
			sent.push(opts);
			return { text: "pong", usage: { inputTokens: 1, outputTokens: 1 }, fallback: false };
		},
	};
	const rt = new AgentRuntime(store, gateway, null);
	await rt.chat({
		tenant: { id: "demo", provider: { kind: "mock" } },
		session: { id: "s1", role: "owner", userId: "u1" },
		userText: "ping",
	});
	assert.equal(sent.length, 1, "gateway.complete must be called once");
	const userMsg = sent[0].messages.find((m) => m.role === "user");
	assert.ok(userMsg, "history must include the user turn");
	assert.ok(
		userMsg.content.startsWith(tag),
		`gateway must see the time tag, got: ${userMsg.content}`,
	);
	assert.ok(userMsg.content.includes("\nping"), "raw body must be under the tag");
});
