// tests/memory-wiring.test.js — pins the 2026-12-31 chat memory wiring:
// per-turn fact retrieval into the chat system prompt, and cue-gated
// auto-extraction of durable facts from user turns.
//
// WHY: the fact store (searchFacts/putFact) existed for months but no
// chat path consulted it — stored facts were invisible to conversations
// (proven live 2026-12-31: an API-stored fact could not be recalled in a
// new session). Retrieval must be synchronous and fail-open; extraction
// must be fire-and-forget, cue-gated, and strict (no mock facts).
import test from "node:test";
import assert from "node:assert/strict";
import {
	AgentRuntime,
	parseExtractedFacts,
	slugifyFactKey,
	MEMORY_CONTEXT_HEADER,
} from "../backend/src/agent.js";

function makeRuntime({ facts = [], extractReply = "[]" } = {}) {
	const stored = [];
	const systems = [];
	const messages = [];
	const store = {
		searchFacts: async () => facts,
		putFact: async (f) => {
			stored.push(f);
			return f;
		},
		pendingDeliveries: () => [],
		markDeliveries: () => {},
		addMessage: (sid, m) => {
			const msg = { id: `m${messages.length + 1}`, ts: new Date().toISOString(), ...m };
			messages.push(msg);
			return msg;
		},
		listMessages: () => messages,
		audit: () => {},
		updateSession: () => {},
	};
	const gateway = {
		complete: async (tenant, { system }) => {
			if (String(system).includes("Extract durable facts")) {
				return { text: extractReply, usage: { inputTokens: 1, outputTokens: 1 } };
			}
			systems.push(system);
			return { text: "answer", usage: { inputTokens: 1, outputTokens: 1 } };
		},
	};
	const runtime = new AgentRuntime(store, gateway, null, null, {
		promptFiles: () => ({}),
	});
	return { runtime, stored, systems, messages };
}

const tenant = { id: "t1", provider: { kind: "mock" } };
const session = { id: "s1", role: "owner", userId: "u1" };

test("chat injects retrieved facts into the system prompt", async () => {
	const { runtime, systems } = makeRuntime({
		facts: [{ key: "auto/project-codename", value: "The project codename is ZEPHYR-314" }],
	});
	await runtime.chat({ tenant, session, userText: "What is my project codename?" });
	assert.equal(systems.length, 1);
	assert.ok(systems[0].includes(MEMORY_CONTEXT_HEADER), "system carries the memory header");
	assert.ok(systems[0].includes("ZEPHYR-314"), "system carries the fact value");
});

test("chat leaves the system prompt untouched when no facts match", async () => {
	const { runtime, systems } = makeRuntime({ facts: [] });
	await runtime.chat({ tenant, session, userText: "Hello there" });
	assert.equal(systems.length, 1);
	assert.ok(!systems[0].includes(MEMORY_CONTEXT_HEADER));
});

test("a cued user turn auto-extracts durable facts via putFact", async () => {
	const { runtime, stored } = makeRuntime({
		extractReply: '[{"key":"project codename","value":"The project codename is ZEPHYR-314"}]',
	});
	await runtime.chat({
		tenant,
		session,
		userText: "Remember: my project codename is ZEPHYR-314",
	});
	await runtime.awaitFactExtractions();
	assert.equal(stored.length, 1);
	assert.equal(stored[0].key, "auto/project-codename");
	assert.ok(stored[0].value.includes("ZEPHYR-314"));
	assert.equal(stored[0].source.kind, "auto-extract");
	assert.equal(stored[0].tenantId, "t1");
});

test("an uncued user turn triggers no extraction call", async () => {
	const { runtime, stored } = makeRuntime({
		extractReply: '[{"key":"x","value":"y"}]',
	});
	await runtime.chat({ tenant, session, userText: "Please summarize this document for me." });
	await runtime.awaitFactExtractions();
	assert.equal(stored.length, 0);
});

test("parseExtractedFacts tolerates prose around the JSON and bad shapes", () => {
	assert.deepEqual(parseExtractedFacts("no json here"), []);
	assert.deepEqual(parseExtractedFacts('[{"key":"a","value":"b"}]'), [{ key: "a", value: "b", scope: "durable" }]);
	assert.deepEqual(
		parseExtractedFacts('Sure! [{"key":"My Key!","value":" v "}] done'),
		[{ key: "my-key", value: "v", scope: "durable" }],
	);
	assert.deepEqual(parseExtractedFacts('[{"key":"","value":"b"},{"value":"c"}]'), []);
	assert.equal(slugifyFactKey("Project Codename"), "project-codename");
});
