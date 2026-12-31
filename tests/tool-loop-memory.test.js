// tests/tool-loop-memory.test.js — pins the 2026-12-31 slice-2 fixes:
// tenant-local memory tools in the agent tool loop + GatewayTurnClient
// turn timeout/retry.
//
// WHY: memory.read was offered to the model but (a) misclassified as an
// approval-gated "send" by classifyKernelTool and (b) dispatched to the
// kernel, which 503s it ("unsupported tool fallback"). And tool turns ran
// on the 30s chat timeout, aborting approval resumes mid-loop.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyKernelTool, MEMORY_TOOL_DEFS } from "../backend/src/tools.js";
import { GatewayTurnClient } from "../backend/src/gateway.js";
import { AgentRuntime } from "../backend/src/agent.js";

test("memory tools are classified local + ungated", () => {
	for (const name of ["memory.read", "memory.write", "memory.explain"]) {
		const cls = classifyKernelTool(name, {});
		assert.equal(cls.requiresApproval, false, `${name} must not gate`);
	}
	assert.ok(MEMORY_TOOL_DEFS.some((t) => t.name === "memory.read"));
	assert.ok(MEMORY_TOOL_DEFS.every((t) => t.input_schema));
	// unknown effectful tools still fail closed
	assert.equal(classifyKernelTool("bash", {}).requiresApproval, true);
});

test("GatewayTurnClient floors the turn timeout at 120s", () => {
	const provider = { kind: "openai-compatible", timeoutMs: 30_000, completeTurn: async () => ({ text: "ok", toolCalls: [], usage: {} }) };
	new GatewayTurnClient({ provider, toolHost: {} });
	assert.equal(provider.timeoutMs, 120_000);
});

test("GatewayTurnClient retries a turn once on abort", async () => {
	let calls = 0;
	const provider = {
		kind: "openai-compatible",
		timeoutMs: 30_000,
		completeTurn: async () => {
			calls += 1;
			if (calls === 1) {
				const e = new Error("The operation was aborted due to timeout");
				e.name = "AbortError";
				throw e;
			}
			return { text: "recovered", toolCalls: [], usage: {} };
		},
	};
	const client = new GatewayTurnClient({ provider, toolHost: {} });
	const out = await client.completeTurn({ system: "", messages: [], tools: [] });
	assert.equal(out.text, "recovered");
	assert.equal(calls, 2);
	// a non-timeout error is NOT retried
	let calls2 = 0;
	const provider2 = {
		kind: "openai-compatible",
		timeoutMs: 30_000,
		completeTurn: async () => { calls2 += 1; throw new Error("provider 401: bad key"); },
	};
	const client2 = new GatewayTurnClient({ provider: provider2, toolHost: {} });
	await assert.rejects(() => client2.completeTurn({ system: "", messages: [], tools: [] }));
	assert.equal(calls2, 1);
});

test("dispatchToolCall executes memory.read/write locally, never via kernel", async () => {
	const facts = new Map();
	const store = {
		searchFacts: async (tenantId, q) =>
			[...facts.values()].filter((f) => JSON.stringify(f).toLowerCase().includes(String(q).toLowerCase())),
		putFact: async (f) => {
			const fact = { id: "fact-1", ...f };
			facts.set(f.key, fact);
			return fact;
		},
		explainFact: () => null,
	};
	const runtime = new AgentRuntime(store, {}, null, {
		callTool: async () => { throw new Error("kernel must not be called for memory tools"); },
		listTools: async () => [],
	}, { promptFiles: () => ({}) });
	const tenant = { id: "t1", provider: { kind: "mock" } };
	const w = await runtime.dispatchToolCall(tenant, { name: "memory.write", input: { key: "auto/x", value: "hello" } });
	assert.ok(JSON.parse(w).ok);
	const r = await runtime.dispatchToolCall(tenant, { name: "memory.read", input: { query: "hello" } });
	const parsed = JSON.parse(r);
	assert.equal(parsed.length, 1);
	assert.equal(parsed[0].key, "auto/x");
});
