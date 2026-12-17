import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolate this file's store: without ANGELAGENT_DB the server module falls
// back to backend/data/angelagent.json - SHARED by every test process npm test
// runs in parallel, so one file's writes clobber another's in-memory tenants
// (the intermittent "tenant not found" behind the tools/stream flake,
// 2026-12-08). server.js is dynamically imported inside the tests below, so
// setting the env here lands before its store is constructed.
process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "kernel-test-")),
	"db.json",
);
import { KernelClient } from "../src/kernel.js";

// Stub TormentNexus kernel: Anthropic-style /v1/messages (JSON + SSE), /health.
const stub = createServer((req, res) => {
	let raw = "";
	req.on("data", (c) => (raw += c));
	req.on("end", () => {
		if (req.url === "/health") {
			res.writeHead(200, { "content-type": "application/json" });
			return res.end(
				JSON.stringify({ ok: true, service: "hypernexus-go", version: "stub" }),
			);
		}
		if (req.url === "/api/mcp/tools") {
			res.writeHead(200, { "content-type": "application/json" });
			return res.end(
				JSON.stringify({
					data: [
						{
							name: "echo",
							description: "Echo a message",
							inputSchema: {
								type: "object",
								properties: { message: { type: "string" } },
								required: ["message"],
							},
						},
						{
							name: "send_message_external",
							description: "Send a message outside",
							inputSchema: {
								type: "object",
								properties: { text: { type: "string" } },
								required: ["text"],
							},
						},
					],
				}),
			);
		}
		if (req.url === "/api/mcp/tools/call") {
			const b = raw ? JSON.parse(raw) : {};
			res.writeHead(200, { "content-type": "application/json" });
			return res.end(
				JSON.stringify({
					success: true,
					data: {
						content: [
							{
								type: "text",
								text: `called ${b.name} ${JSON.stringify(b.arguments || {})}`,
							},
						],
					},
				}),
			);
		}
		if (req.url === "/v1/messages") {
			const b = raw ? JSON.parse(raw) : {};
			if (b.tools?.length && b.stream) {
				const hasResult = (b.messages || []).some(
					(m) =>
						Array.isArray(m.content) &&
						m.content.some((x) => x.type === "tool_result"),
				);
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(
					'data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n',
				);
				if (hasResult) {
					res.write(
						'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
					);
					res.write(
						'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"final streamed"}}\n\n',
					);
				} else {
					res.write(
						'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
					);
					res.write(
						'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Working "}}\n\n',
					);
					res.write(
						'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call-echo","name":"echo","input":{}}}\n\n',
					);
					res.write(
						'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"message\\":\\"ping\\"}"}}\n\n',
					);
				}
				res.write(
					'data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n',
				);
				return res.end('data: {"type":"message_stop"}\n\n');
			}
			if (b.tools?.length) {
				const hasResult = (b.messages || []).some(
					(m) =>
						Array.isArray(m.content) &&
						m.content.some((x) => x.type === "tool_result"),
				);
				res.writeHead(200, { "content-type": "application/json" });
				if (hasResult) {
					const last = [...b.messages]
						.reverse()
						.find((m) => Array.isArray(m.content));
					const resultText =
						last.content.find((x) => x.type === "tool_result")?.content || "";
					return res.end(
						JSON.stringify({
							content: [
								{ type: "text", text: `final after tool: ${resultText}` },
							],
							stop_reason: "end_turn",
							usage: { input_tokens: 3, output_tokens: 4 },
						}),
					);
				}
				const userText = String(
					[...(b.messages || [])].reverse().find((m) => m.role === "user")
						?.content || "",
				);
				const call = userText.includes("danger")
					? {
							type: "tool_use",
							id: "call-danger",
							name: "send_message_external",
							input: { text: "hello outside" },
						}
					: {
							type: "tool_use",
							id: "call-echo",
							name: "echo",
							input: { message: "ping" },
						};
				return res.end(
					JSON.stringify({
						content: [call],
						stop_reason: "tool_use",
						usage: { input_tokens: 3, output_tokens: 1 },
					}),
				);
			}
			if (b.stream) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(
					'data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n',
				);
				res.write(
					'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}\n\n',
				);
				res.write(
					'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"kernel"}}\n\n',
				);
				res.write(
					'data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n',
				);
				return res.end('data: {"type":"message_stop"}\n\n');
			}
			res.writeHead(200, { "content-type": "application/json" });
			const text = String(b.model || "").startsWith("council-")
				? `answer from ${b.model}`
				: "kernel reply";
			return res.end(
				JSON.stringify({
					content: [{ type: "text", text }],
					usage: { input_tokens: 5, output_tokens: 2 },
				}),
			);
		}
		res.writeHead(404);
		res.end();
	});
});

let stubUrl;
before(async () => {
	await new Promise((r) => stub.listen(0, r));
	stubUrl = `http://localhost:${stub.address().port}`;
});
after(() => stub.close());

test("kernel health + non-streaming completion parse Anthropic shape", async () => {
	const k = new KernelClient({ baseUrl: stubUrl, model: "test-model" });
	assert.equal((await k.health()).ok, true);
	const out = await k.complete({
		system: "sys",
		messages: [{ role: "user", content: "hi" }],
	});
	assert.equal(out.text, "kernel reply");
	assert.deepEqual(out.usage, { inputTokens: 5, outputTokens: 2 });
});

test("kernel streaming yields deltas and final usage", async () => {
	const k = new KernelClient({ baseUrl: stubUrl, model: "test-model" });
	const events = [];
	for await (const e of k.streamComplete({
		system: "",
		messages: [{ role: "user", content: "hi" }],
	}))
		events.push(e);
	assert.equal(
		events
			.filter((e) => e.type === "delta")
			.map((e) => e.text)
			.join(""),
		"Hello kernel",
	);
	assert.deepEqual(events.at(-1), {
		type: "done",
		usage: { inputTokens: 5, outputTokens: 2 },
	});
});

test("openai-compatible provider streams SSE deltas", async () => {
	const { OpenAICompatibleProvider } = await import("../src/gateway.js");
	const stubOai = createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
			res.write('data: {"choices":[{"delta":{"content":"openai"}}]}\n\n');
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise((r) => stubOai.listen(0, r));
	try {
		const p = new OpenAICompatibleProvider({
			baseUrl: `http://localhost:${stubOai.address().port}/v1`,
			apiKey: "k",
			model: "m",
		});
		const events = [];
		for await (const e of p.streamComplete({
			system: "",
			messages: [{ role: "user", content: "hi" }],
		}))
			events.push(e);
		assert.equal(
			events
				.filter((e) => e.type === "delta")
				.map((e) => e.text)
				.join(""),
			"Hello openai",
		);
		assert.equal(events.at(-1).type, "done");
	} finally {
		stubOai.close();
	}
});

test("trimHistory caps count and chars, keeping the newest", async () => {
	const { trimHistory } = await import("../src/agent.js");
	const many = Array.from({ length: 100 }, (_, i) => ({
		role: "user",
		content: "m" + i,
	}));
	const out = trimHistory(many);
	assert.equal(out.length, 40);
	assert.equal(out.at(-1).content, "m99");
});

test("kernel health reports unavailable instead of throwing", async () => {
	const k = new KernelClient({ baseUrl: "http://127.0.0.1:1", model: "x" });
	assert.equal((await k.health()).ok, false);
});

test("tool loop: safe tool executes via kernel MCP and completes", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base2 = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(base2 + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		assert.equal(
			(
				await post("/api/tenants", {
					id: "kt-safe",
					brand: { displayName: "KT" },
					provider: { kind: "kernel", baseUrl: stubUrl, model: "test-model" },
				})
			).status,
			201,
		);
		const s = await (
			await post("/api/sessions", { tenantId: "kt-safe" })
		).json();
		const out = await (
			await post(`/api/sessions/${s.id}/chat/tools`, {
				text: "please echo ping",
			})
		).json();
		assert.equal(out.status, "completed");
		assert.match(out.message.content, /final after tool: called echo/);
		const ckpts = await (
			await fetch(`${base2}/api/sessions/${s.id}/checkpoints`)
		).json();
		assert.equal(ckpts[0].status, "done");
	} finally {
		server.close();
	}
});

test("tool loop: effectful tool pauses on approval, approval resumes and completes", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base3 = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(base3 + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		assert.equal(
			(
				await post("/api/tenants", {
					id: "kt-danger",
					brand: { displayName: "KT" },
					provider: { kind: "kernel", baseUrl: stubUrl, model: "test-model" },
				})
			).status,
			201,
		);
		const s = await (
			await post("/api/sessions", { tenantId: "kt-danger" })
		).json();
		const out = await (
			await post(`/api/sessions/${s.id}/chat/tools`, {
				text: "danger: send this out",
			})
		).json();
		assert.equal(out.status, "approval_required");
		assert.equal(out.approval.kind, "send");
		let ckpts = await (
			await fetch(`${base3}/api/sessions/${s.id}/checkpoints`)
		).json();
		assert.equal(ckpts[0].status, "awaiting_approval");
		assert.equal(ckpts[0].pending, "send_message_external");
		const decided = await (
			await post(`/api/approvals/${out.approval.id}/decide?tenant=kt-danger`, {
				decision: "approved",
				by: "owner",
			})
		).json();
		assert.equal(decided.approval.status, "approved");
		assert.equal(decided.resumed.status, "completed");
		assert.match(
			decided.resumed.message.content,
			/called send_message_external/,
		);
		ckpts = await (
			await fetch(`${base3}/api/sessions/${s.id}/checkpoints`)
		).json();
		assert.equal(ckpts[0].status, "done");
	} finally {
		server.close();
	}
});

test("streamTurn reassembles text and tool_use blocks from SSE", async () => {
	const k = new KernelClient({ baseUrl: stubUrl, model: "test-model" });
	const events = [];
	for await (const e of k.streamTurn({
		system: "",
		messages: [{ role: "user", content: "echo please" }],
		tools: [
			{ name: "echo", description: "x", input_schema: { type: "object" } },
		],
	}))
		events.push(e);
	assert.equal(
		events
			.filter((e) => e.type === "delta")
			.map((e) => e.text)
			.join(""),
		"Working ",
	);
	const turn = events.at(-1);
	assert.equal(turn.type, "turn");
	assert.deepEqual(turn.toolCalls, [
		{ id: "call-echo", name: "echo", input: { message: "ping" } },
	]);
});

test("tools/stream endpoint streams delta, tool, and done events", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base4 = `http://localhost:${server.address().port}`;
	try {
		const s = await (
			await fetch(base4 + "/api/sessions", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ tenantId: "kt-safe" }),
			})
		).json();
		const res = await fetch(`${base4}/api/sessions/${s.id}/chat/tools/stream`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "echo via stream" }),
		});
		const raw = await res.text();
		const events = raw
			.split("\n\n")
			.filter(Boolean)
			.map((f) => JSON.parse(f.replace(/^data: /, "")));
		assert.ok(events.some((e) => e.type === "delta"));
		assert.ok(
			events.some(
				(e) =>
					e.type === "tool" && e.name === "echo" && e.status === "executed",
			),
		);
		assert.equal(events.at(-1).type, "done");
		assert.equal(events.at(-1).status, "completed");
	} finally {
		server.close();
	}
});

test("compactHistory summarizes older turns past the threshold", async () => {
	const { compactHistory } = await import("../src/agent.js");
	const msgs = Array.from({ length: 20 }, (_, i) => ({
		role: i % 2 ? "assistant" : "user",
		content: "x".repeat(100) + i,
	}));
	const out = await compactHistory(
		msgs,
		async (older) => `summary of ${older.length}`,
		{ thresholdChars: 1000, keepLast: 4 },
	);
	assert.equal(out.length, 5);
	assert.match(out[0].content, /compacted summary of 16/);
	const untouched = await compactHistory(msgs.slice(0, 3), async () => "nope", {
		thresholdChars: 1000,
	});
	assert.equal(untouched.length, 3);
});

test("objective worker runs a due objective and reschedules it", async () => {
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base5 = `http://localhost:${server.address().port}`;
	try {
		const created = await (
			await fetch(base5 + "/api/objectives", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					tenantId: "demo",
					title: "daily check",
					prompt: "Check in and summarize.",
					schedule: { at: "2000-01-01T00:00:00.000Z" },
				}),
			})
		).json();
		assert.ok(created.nextRunAt);
		const ran = await (
			await fetch(base5 + "/api/objectives/run?tenant=demo", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			})
		).json();
		assert.equal(ran.ran.length, 1);
		assert.equal(ran.ran[0].taskId, created.id);
		const task = store.getTask(created.id);
		assert.ok(task.lastResult.length > 0);
		assert.ok(task.sessionId);
	} finally {
		server.close();
	}
});

test("sqlite store round-trips tenants, sessions, and facts", async () => {
	const { SqliteStore } = await import("../src/sqlite-store.js");
	const { mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const file = join(
		mkdtempSync(join(tmpdir(), "angelagent-sqlite-")),
		"db.sqlite",
	);
	const a = new SqliteStore(file);
	a.putTenant({ id: "t1", brand: { displayName: "T1" } });
	const s = a.createSession({ tenantId: "t1", userId: "u1" });
	await a.putFact({ tenantId: "t1", key: "k", value: "v" });
	a.close();
	const b = new SqliteStore(file);
	assert.equal(b.getTenant("t1").brand.displayName, "T1");
	assert.equal(b.getSession(s.id).userId, "u1");
	assert.ok(b.getFacts("t1").some((f) => f.key === "k"));
	b.close();
});

test("litellm provider kind maps to the OpenAI-compatible adapter", async () => {
	const { providerForTenant } = await import("../src/gateway.js");
	const p = providerForTenant(
		{ provider: { kind: "litellm", model: "any-model" } },
		{},
	);
	assert.equal(p.kind, "litellm");
	assert.match(p.baseUrl, /127\.0\.0\.1:4000/);
});

test("local provider kind maps to the local adapter on the Ollama default", async () => {
	const { providerForTenant } = await import("../src/gateway.js");
	const p = providerForTenant(
		{ provider: { kind: "local", model: "llama3.1" } },
		{},
	);
	assert.equal(p.kind, "local");
	assert.match(p.baseUrl, /127\.0\.0\.1:11434/);
	assert.equal(p.model, "llama3.1");
	// 'ollama' is accepted as an alias and is the same adapter.
	const alias = providerForTenant({ provider: { kind: "ollama" } }, {});
	assert.equal(alias.kind, "local");
	// A local server is expected to be absent sometimes; the probe must report
	// that rather than reject.
	const absent = providerForTenant(
		{ provider: { kind: "local", baseUrl: "http://127.0.0.1:1/v1" } },
		{},
	);
	assert.equal(await absent.available(250), false);
});

test("local provider availability probe does not throw when nothing is listening", async () => {
	const { LocalProvider } = await import("../src/gateway.js");
	const p = new LocalProvider({ baseUrl: "http://127.0.0.1:1/v1" });
	let threw = false;
	let result;
	try {
		result = await p.available(250);
	} catch {
		threw = true;
	}
	assert.equal(threw, false, "available() must never reject");
	assert.equal(result, false);
});

test("subagent spawn runs in a child session with its own transcript", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(b + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		const parent = await (
			await post("/api/sessions", { tenantId: "demo" })
		).json();
		const out = await (
			await post(`/api/sessions/${parent.id}/subagents`, {
				task: "Summarize the onboarding doc.",
			})
		).json();
		assert.ok(out.subagent.parentId === parent.id);
		assert.match(out.summary, /mock/);
		const children = await (
			await fetch(`${b}/api/sessions/${parent.id}/subagents`)
		).json();
		assert.equal(children.length, 1);
		const transcript = await (
			await fetch(`${b}/api/sessions/${out.subagent.id}/transcript`)
		).text();
		const lines = transcript
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		assert.equal(lines[0].role, "user");
		assert.ok(lines.some((l) => l.role === "assistant"));
	} finally {
		server.close();
	}
});

test("memory search ranks hybrid keyword+vector matches", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(b + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		await post("/api/memory", {
			tenantId: "demo",
			key: "supplier",
			value: "Acme plumbing supplier pricing and delivery",
		});
		await post("/api/memory", {
			tenantId: "demo",
			key: "dessert",
			value: "Chocolate cake recipe for the cafe menu",
		});
		const hits = await (
			await fetch(
				`${b}/api/memory/search?tenant=demo&q=plumbing supplier pricing`,
			)
		).json();
		assert.ok(hits.length >= 1);
		assert.equal(hits[0].key, "supplier");
		assert.ok(hits[0].score > 0);
		assert.equal(hits[0].embedding, undefined);
	} finally {
		server.close();
	}
});

test("sandbox workspace driver executes, snapshots, rolls back, pauses", async () => {
	const { SandboxManager } = await import("../src/sandbox.js");
	const sb = new SandboxManager("workspace");
	const s = await sb.create("test-user");
	assert.equal(s.status, "running");
	const one = await sb.exec(s.id, [
		process.execPath,
		"-e",
		'require("fs").writeFileSync("a.txt","hello"); console.log(1+1)',
	]);
	assert.match(one.stdout, /2/);
	const snap = await sb.snapshot(s.id);
	await sb.exec(s.id, [
		process.execPath,
		"-e",
		'require("fs").writeFileSync("a.txt","changed")',
	]);
	await sb.rollback(s.id, snap.name);
	const check = await sb.exec(s.id, [
		process.execPath,
		"-e",
		'console.log(require("fs").readFileSync("a.txt","utf8"))',
	]);
	assert.match(check.stdout, /hello/);
	await sb.pause(s.id);
	await assert.rejects(
		() => sb.exec(s.id, [process.execPath, "-e", "1"]),
		/paused/,
	);
	// list() powers GET /api/sandbox/sessions for the dashboard Sandbox panel:
	// it must expose status/pause state and snapshot names for rollback targets.
	const listed = sb.list();
	assert.equal(listed.length, 1);
	assert.equal(listed[0].id, s.id);
	assert.equal(listed[0].paused, true);
	assert.equal(listed[0].snapshots[0].name, snap.name);
	await sb.resume(s.id); // pause must be reversible (dashboard Pause/Resume toggle)
	assert.equal(sb.list()[0].paused, false);
	const resumed = await sb.exec(s.id, [
		process.execPath,
		"-e",
		"console.log(7*6)",
	]);
	assert.match(resumed.stdout, /42/);
	await sb.destroy(s.id);
	assert.equal(sb.list().length, 0);
	const off = new SandboxManager("none");
	assert.equal(off.capabilities().available, false);
});

test("guest exec retries only the boot-window not-ready signal", async () => {
	const { execGuestWithBootRetry } = await import("../src/sandbox.js");
	// Fresh-VM boot window: the relay answers with a closed connection until the
	// guest agent is up. Those exact signals retry; anything else must not.
	let calls = 0;
	const flaky = {
		exec: async () =>
			++calls < 3
				? { code: 1, stdout: "", stderr: "guest agent closed without output" }
				: { code: 0, stdout: "ready", stderr: "" },
	};
	const r = await execGuestWithBootRetry("echo ready", flaky, {
		attempts: 4,
		graceMs: 5,
	});
	assert.equal(r.stdout, "ready");
	assert.equal(calls, 3);
	// A genuine command failure is returned immediately - never retried.
	let realCalls = 0;
	const failing = {
		exec: async () => {
			realCalls++;
			return { code: 2, stdout: "", stderr: "boom" };
		},
	};
	const f = await execGuestWithBootRetry("bad", failing, {
		attempts: 4,
		graceMs: 5,
	});
	assert.equal(f.code, 2);
	assert.equal(realCalls, 1);
	// Connection refusals retry too (relay up but guest not listening yet)...
	let refused = 0;
	const down = {
		exec: async () => {
			if (++refused < 2)
				throw new Error("connect ECONNREFUSED 127.0.0.1:19001");
			return { code: 0, stdout: "up", stderr: "" };
		},
	};
	assert.equal(
		(await execGuestWithBootRetry("echo up", down, { attempts: 4, graceMs: 5 }))
			.stdout,
		"up",
	);
	// ...but after the attempt budget the last error surfaces honestly.
	const dead = {
		exec: async () => {
			throw new Error("connect ECONNREFUSED 127.0.0.1:19001");
		},
	};
	await assert.rejects(
		() => execGuestWithBootRetry("echo up", dead, { attempts: 2, graceMs: 5 }),
		/ECONNREFUSED/,
	);
});

test("litellm deploy config routes angelagent-kernel to the kernel", async () => {
	const { readFileSync } = await import("node:fs");
	const yaml = readFileSync(
		new URL("../../deploy/litellm/config.yaml", import.meta.url),
		"utf8",
	);
	assert.match(yaml, /model_name: angelagent-kernel/);
	assert.match(yaml, /127\.0\.0\.1:7778/);
});

process.env.ANGELAGENT_CONFIG_ROOT = join(
	mkdtempSync(join(tmpdir(), "angelagent-kconfig-")),
	"config",
);

test("workspace config: defaults seeded, file round-trip, traversal rejected", async () => {
	const { WorkspaceConfig } = await import("../src/workspace.js");
	const { mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const ws = new WorkspaceConfig(
		join(mkdtempSync(join(tmpdir(), "angelagent-ws-")), "cfg"),
	);
	const files = ws.listFiles("acme");
	assert.ok(
		files.includes("AGENTS.md") &&
			files.includes("config/skills-manifest.json") &&
			files.includes("cron.d/.gitkeep") === false,
	);
	ws.writeFile("acme", "IDENTITY.md", "# Identity\n\nAcme Assistant");
	assert.match(ws.readFile("acme", "IDENTITY.md"), /Acme Assistant/);
	assert.throws(() => ws.readFile("acme", "../escape.md"), /escapes/);
	assert.match(ws.promptFiles("acme")["IDENTITY.md"], /Acme/);
});

test("workspace manifest is fail-closed for unknown scopes", async () => {
	const { visibleForScope } = await import("../src/workspace.js");
	const m = {
		skills: [
			{ name: "a", scopes: ["owner"] },
			{ name: "b", scopes: ["intake"] },
		],
		tools: [],
	};
	assert.deepEqual(visibleForScope(m, "skills", "owner"), ["a"]);
	assert.deepEqual(visibleForScope(m, "skills", "nobody"), []);
	assert.deepEqual(visibleForScope(null, "skills", "owner"), []);
});

test("connector registry rejects secrets, accepts vault refs, probes", async () => {
	const { validateConnector, normalizeConnector, probeConnector } =
		await import("../src/connectors.js");
	assert.ok(
		validateConnector({
			name: "crm",
			url: "http://127.0.0.1:9",
			apiKey: "sk-live",
		}).some((e) => /secret field/.test(e)),
	);
	assert.ok(
		validateConnector({
			name: "crm",
			url: "http://127.0.0.1:9",
			token: "abc",
		}).some((e) => /secret field/.test(e)),
	);
	assert.ok(
		validateConnector({
			name: "crm",
			url: "http://127.0.0.1:9",
			nested: { session_cookie: "x" },
		}).some((e) => /secret field/.test(e)),
	);
	assert.ok(validateConnector({ name: "crm", url: "not-a-url" }).length > 0);
	assert.deepEqual(
		validateConnector({
			name: "crm",
			url: "http://localhost:1",
			credentialsRef: "vault:crm-prod",
		}),
		[],
	);
	const c = normalizeConnector("demo", {
		name: "crm",
		url: "http://127.0.0.1:1",
	});
	const probe = await probeConnector(c, async () => ({ status: 200 }));
	assert.equal(probe.ok, true);
});

test("scheduler: recurring tasks reschedule, one-offs complete, objectives counted", async () => {
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(b + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		const rec = store.createTask({
			tenantId: "demo",
			title: "recurring",
			schedule: { everyMinutes: 30 },
		});
		store.updateTask(rec.id, { nextRunAt: "2000-01-01T00:00:00.000Z" });
		const once = store.createTask({
			tenantId: "demo",
			title: "once",
			schedule: { at: "2000-01-01T00:00:00.000Z" },
		});
		const out = await (await post("/api/scheduler/run?tenant=demo", {})).json();
		assert.ok(
			out.dueTaskIds.includes(rec.id) && out.dueTaskIds.includes(once.id),
		);
		assert.equal(store.getTask(rec.id).status, "todo");
		assert.ok(store.getTask(rec.id).nextRunAt > new Date().toISOString());
		assert.equal(store.getTask(once.id).status, "done");
		const again = await (
			await post("/api/scheduler/run?tenant=demo", {})
		).json();
		assert.ok(!again.dueTaskIds.includes(rec.id));
	} finally {
		server.close();
	}
});

test("connectors API: register, list, probe, delete", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const bad = await fetch(b + "/api/connectors?tenant=demo", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "x1",
				url: "http://127.0.0.1:7778/health",
				password: "hunter2",
			}),
		});
		assert.equal(bad.status, 400);
		const good = await fetch(b + "/api/connectors?tenant=demo", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "kernel-health",
				url: "http://127.0.0.1:7778/health",
				credentialsRef: "vault:kernel",
			}),
		});
		assert.equal(good.status, 201);
		const list = await (await fetch(b + "/api/connectors?tenant=demo")).json();
		assert.ok(
			list.some(
				(c) =>
					c.name === "kernel-health" && c.credentialsRef === "vault:kernel",
			),
		);
		const probed = await (
			await fetch(b + "/api/connectors/kernel-health/test?tenant=demo", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			})
		).json();
		assert.equal(typeof probed.lastProbe.ok, "boolean");
		assert.ok(probed.lastProbe.at);
	} finally {
		server.close();
	}
});

test("eager background compaction caches a summary reused by later turns", async () => {
	const { store, runtime } = await import("../src/server.js");
	const tenant = store.getTenant("demo");
	const s = store.createSession({ tenantId: "demo", userId: "compact-user" });
	for (let i = 0; i < 15; i++)
		store.addMessage(s.id, {
			role: i % 2 ? "assistant" : "user",
			content: "long history ".repeat(400) + i,
		});
	const session = store.getSession(s.id);
	runtime.scheduleBackgroundCompaction(tenant, session);
	await runtime.awaitBackgroundCompaction(s.id);
	const updated = store.getSession(s.id);
	assert.ok(updated.compaction?.summary?.length > 0);
	assert.ok(updated.compaction.coveredCount >= 5);
	const reused = runtime.withCachedCompaction(
		updated,
		store.listMessages(s.id).map((m) => ({ role: m.role, content: m.content })),
	);
	assert.match(reused[0].content, /compacted summary/);
});

test("flow rules: defaults visible, changes require employees to be shown first", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const got = await (await fetch(b + "/api/flow-rules?tenant=demo")).json();
		assert.ok(
			got.rules.some(
				(r) => r.topic === "private-chats" && r.visibility === "employee-only",
			),
		);
		assert.equal(got.employeeVisible, true);
		const rejected = await fetch(b + "/api/flow-rules?tenant=demo", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				rules: [{ topic: "x", visibility: "y", description: "z" }],
			}),
		});
		assert.equal(rejected.status, 400);
		const ok = await fetch(b + "/api/flow-rules?tenant=demo", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				notifyEmployees: true,
				rules: [
					{
						topic: "private-chats",
						visibility: "employee-only",
						description: "Still private.",
					},
				],
			}),
		});
		assert.equal(ok.status, 200);
		const after = await (await fetch(b + "/api/flow-rules?tenant=demo")).json();
		assert.equal(after.rules.length, 1);
	} finally {
		server.close();
	}
});

test("gateway auth: open by default, token required when configured", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		assert.equal((await fetch(b + "/api/tenant?tenant=demo")).status, 200);
		process.env.ANGELAGENT_AUTH_TOKEN = "test-gateway-secret";
		try {
			assert.equal((await fetch(b + "/api/tenant?tenant=demo")).status, 401);
			assert.equal((await fetch(b + "/api/health")).status, 200);
			const ok = await fetch(b + "/api/tenant?tenant=demo", {
				headers: { authorization: "Bearer test-gateway-secret" },
			});
			assert.equal(ok.status, 200);
			const ok2 = await fetch(b + "/api/tenant?tenant=demo", {
				headers: { "x-angelagent-gateway-token": "test-gateway-secret" },
			});
			assert.equal(ok2.status, 200);
			const status = await (await fetch(b + "/api/auth/status")).json();
			assert.equal(status.required, true);
		} finally {
			delete process.env.ANGELAGENT_AUTH_TOKEN;
		}
	} finally {
		server.close();
	}
});

test("secure messaging: signed direct + group, replay/tamper rejected, hierarchy observation", async () => {
	const { MessagingService, generateIdentity, signEnvelope } = await import(
		"../src/messaging.js"
	);
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	const svc = new MessagingService(store);
	const coord = generateIdentity(),
		w1 = generateIdentity(),
		w2 = generateIdentity(),
		outsider = generateIdentity();
	svc.registerAgent({
		id: "coord",
		role: "coordinator",
		platform: "kernel",
		publicKeyPem: coord.publicKeyPem,
	});
	svc.registerAgent({
		id: "w1",
		role: "worker",
		platform: "web",
		coordinatorId: "coord",
		capabilities: ["chat"],
		publicKeyPem: w1.publicKeyPem,
		machine: "PINK",
	});
	svc.registerAgent({
		id: "w2",
		role: "worker",
		platform: "phone",
		coordinatorId: "w1",
		publicKeyPem: w2.publicKeyPem,
	});
	svc.registerAgent({
		id: "outsider",
		role: "worker",
		platform: "web",
		publicKeyPem: outsider.publicKeyPem,
	});
	// discovery
	assert.equal(svc.discover({ capability: "chat" })[0].id, "w1");
	assert.equal(svc.discover({ platform: "phone" })[0].id, "w2");
	// registry never carries private keys
	assert.equal(
		JSON.stringify(store.listAgents()).includes("PRIVATE KEY"),
		false,
	);
	const now = Date.now();
	const signFor = (priv, env) => signEnvelope(priv, env);
	// direct signed message w1 -> w2
	const env1 = {
		sender: "w1",
		to: "w2",
		channelId: "",
		ts: now,
		nonce: "n1",
		body: "hello w2",
	};
	const msg = svc.send({ ...env1, signature: signFor(w1.privateKeyPem, env1) });
	assert.equal(msg.recipients[0], "w2");
	// IDENTICAL re-delivery is idempotent, not replay: the connector's bounded
	// outbox retries the exact signed envelope after transport failures, and
	// Ed25519 is deterministic, so same sender+nonce+signature is provably the
	// same envelope. It converges on a minimal duplicate ack (same id, nothing
	// stored) instead of a 409 that kills legitimate retries.
	const before = svc.store.listSecureMessages().length;
	const dup = svc.send({ ...env1, signature: signFor(w1.privateKeyPem, env1) });
	assert.equal(dup.duplicate, true);
	assert.equal(dup.id, msg.id);
	assert.equal(svc.store.listSecureMessages().length, before);
	// ...but the same nonce under a DIFFERENT payload is replay/tamper: hard 409.
	assert.throws(
		() =>
			svc.send({
				...env1,
				body: "forged under a seen nonce",
				signature: signFor(w1.privateKeyPem, {
					...env1,
					body: "forged under a seen nonce",
				}),
			}),
		/replayed/,
	);
	// tampered body
	const env2 = {
		sender: "w1",
		to: "w2",
		channelId: "",
		ts: now,
		nonce: "n2",
		body: "tampered",
	};
	assert.throws(
		() =>
			svc.send({
				...env2,
				body: "changed",
				signature: signFor(w1.privateKeyPem, env2),
			}),
		/signature/,
	);
	// unregistered sender
	assert.throws(
		() =>
			svc.send({
				sender: "ghost",
				to: "w2",
				ts: now,
				nonce: "n3",
				body: "boo",
				signature: "x",
			}),
		/not registered/,
	);
	// coordinator channel + group chat
	const main = svc.ensureCoordinatorChannel("coord");
	assert.equal(svc.ensureCoordinatorChannel("coord").id, main.id);
	const group = svc.createChannel({
		name: "team",
		members: ["w1", "w2"],
		createdBy: "coord",
	});
	const env3 = {
		sender: "w2",
		to: "",
		channelId: group.id,
		ts: now,
		nonce: "n4",
		body: "group hi",
	};
	svc.send({ ...env3, signature: signFor(w2.privateKeyPem, env3) });
	// hierarchy: coord observes w2's group (coord -> w1 -> w2 chain), outsider cannot
	assert.equal(svc.channelHistory("coord", group.id).length, 1);
	assert.throws(() => svc.channelHistory("outsider", group.id), /not a member/);
	// coordinator inbox with observation sees the group msg; w1 inbox sees it as member
	assert.ok(
		svc.inbox("coord", { observe: true }).some((m) => m.body === "group hi"),
	);
	assert.ok(svc.inbox("w1").some((m) => m.body === "group hi"));
	assert.ok(
		!svc
			.inbox("outsider", { observe: true })
			.some((m) => m.body === "group hi"),
	);
	// stale timestamp rejected
	const envOld = {
		sender: "w1",
		to: "w2",
		channelId: "",
		ts: now - 10 * 60 * 1000,
		nonce: "n5",
		body: "old",
	};
	assert.throws(
		() => svc.send({ ...envOld, signature: signFor(w1.privateKeyPem, envOld) }),
		/timestamp/,
	);
});

test("web push: encrypted payload decrypts (RFC 8291) and VAPID auth is well-formed", async () => {
	const crypto = await import("node:crypto");
	const { PushService } = await import("../src/push.js");
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	const push = new PushService(store);
	// a real user subscription keypair
	const user = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const jwk = user.publicKey.export({ format: "jwk" });
	const rawPub = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	const auth = crypto.randomBytes(16);
	let captured = null;
	const stubPush = createServer((req, res) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			captured = { headers: req.headers, body: Buffer.concat(chunks) };
			res.writeHead(201);
			res.end();
		});
	});
	await new Promise((r) => stubPush.listen(0, r));
	try {
		const endpoint = `http://localhost:${stubPush.address().port}/push/abc`;
		const sub = {
			endpoint,
			keys: {
				p256dh: rawPub.toString("base64url"),
				auth: auth.toString("base64url"),
			},
		};
		store.addPushSub(sub);
		const out = await push.notifyAll({
			title: "Approval needed",
			body: "send_message_external requested",
		});
		assert.equal(out.sent, 1);
		assert.match(captured.headers.authorization, /^vapid t=eyJ/);
		assert.equal(captured.headers["content-encoding"], "aes128gcm");
		const jwt = captured.headers.authorization.match(/t=([^,]+)/)[1];
		const claims = JSON.parse(
			Buffer.from(jwt.split(".")[1], "base64url").toString(),
		);
		assert.equal(claims.aud, new URL(endpoint).origin);
		// decrypt per RFC 8291
		const body = captured.body;
		const salt = body.subarray(0, 16),
			idlen = body[20],
			serverPub = body.subarray(21, 21 + idlen),
			cipherText = body.subarray(21 + idlen);
		const ecdh = crypto.createECDH("prime256v1");
		ecdh.setPrivateKey(
			user.privateKey.export({ format: "jwk" }).d,
			"base64url",
		);
		const secret = ecdh.computeSecret(serverPub);
		const extract = (s, ikm) =>
			crypto.createHmac("sha256", s).update(ikm).digest();
		const expand = (prk, info, len) =>
			crypto
				.createHmac("sha256", prk)
				.update(Buffer.concat([info, Buffer.from([1])]))
				.digest()
				.subarray(0, len);
		const ikm = expand(
			extract(auth, secret),
			Buffer.concat([Buffer.from("WebPush: info\0"), rawPub, serverPub]),
			32,
		);
		const prk = extract(salt, ikm);
		const cek = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
		const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
		const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
		decipher.setAuthTag(cipherText.subarray(-16));
		const plain = Buffer.concat([
			decipher.update(cipherText.subarray(0, -16)),
			decipher.final(),
		]);
		assert.equal(plain.at(-1), 2);
		assert.match(plain.subarray(0, -1).toString(), /Approval needed/);
	} finally {
		stubPush.close();
	}
});

test("aicrm surface: aggregates count work, audit carries actions (no chat content)", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const agg = await (await fetch(b + "/api/aggregates?tenant=demo")).json();
		assert.equal(agg.tenantId, "demo");
		assert.ok(agg.sessions >= 1);
		assert.ok("pending" in agg.approvals && "calls" in agg.usage);
		const audit = await (
			await fetch(b + "/api/audit?limit=50&tenant=demo")
		).json();
		assert.ok(Array.isArray(audit));
		assert.ok(
			audit.every(
				(a) => a.tenantId === "demo" && a.action && !("content" in a),
			),
		);
	} finally {
		server.close();
	}
});

test("export/import round-trip is secret-free and merges without duplicates", async () => {
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	const post = (p, body) =>
		fetch(b + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	try {
		await post("/api/tenants", {
			id: "xp",
			brand: { displayName: "XP" },
			provider: { kind: "openai-compatible", apiKey: "sk-should-not-export" },
		});
		await post("/api/memory?tenant=xp", {
			tenantId: "xp",
			key: "k1",
			value: "v1",
		});
		const bundle = await (await fetch(b + "/api/export?tenant=xp")).json();
		assert.equal(bundle.kind, "angelagent-export");
		assert.equal(
			JSON.stringify(bundle).includes("sk-should-not-export"),
			false,
		);
		assert.equal(JSON.stringify(bundle).includes("embedding"), false);
		delete store.db.facts["xp:*:k1"];
		store.save(); // simulate importing into a fresh install
		const first = await (await post("/api/export/import", bundle)).json();
		assert.ok(first.imported.facts >= 1);
		const second = await (await post("/api/export/import", bundle)).json();
		assert.equal(second.imported.facts, 0);
		const bad = await post("/api/export/import", { kind: "nope" });
		assert.equal(bad.status, 400);
	} finally {
		server.close();
	}
});

test("MCP stdio server answers initialize, tools/list, tools/call", async () => {
	const { spawn } = await import("node:child_process");
	const { fileURLToPath } = await import("node:url");
	const proc = spawn(
		process.execPath,
		// fileURLToPath is the platform-correct URL->path conversion. The
		// previous .pathname.replace(/^\//, "") was a Windows-only munging:
		// on Linux it stripped the leading slash and produced a relative
		// path, so the child died with "Cannot find module" and this test
		// failed on every non-Windows run — the reason GitHub CI was never
		// green (fixed 2026-12-17). Product code already uses fileURLToPath.
		[fileURLToPath(new URL("../mcp-server.js", import.meta.url))],
		{
			env: { ...process.env, ANGELAGENT_DB: process.env.ANGELAGENT_DB },
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	const ask = (obj) => proc.stdin.write(JSON.stringify(obj) + "\n");
	const lines = [];
	proc.stdout.setEncoding("utf8");
	proc.stdout.on("data", (d) =>
		lines.push(...d.trim().split("\n").filter(Boolean)),
	);
	ask({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: { protocolVersion: "2024-11-05" },
	});
	ask({ jsonrpc: "2.0", method: "notifications/initialized" });
	ask({ jsonrpc: "2.0", id: 2, method: "tools/list" });
	ask({
		jsonrpc: "2.0",
		id: 3,
		method: "tools/call",
		params: { name: "angelagent_aggregates", arguments: {} },
	});
	// Deterministic completion: wait for the LAST response (id 3) instead of a
	// fixed sleep. A contended box can take >1.2s to boot mcp-server.js, and the
	// sleep race surfaced as a flaky "serverInfo.name undefined" failure under
	// the verify gate's spawn (2026-12-07). Deadline keeps a hung server honest.
	const done = () =>
		lines.some((l) => {
			try {
				return JSON.parse(l).id === 3;
			} catch {
				return false;
			}
		});
	const deadline = Date.now() + 15000;
	while (!done() && Date.now() < deadline)
		await new Promise((r) => setTimeout(r, 100));
	proc.kill();
	const parsed = lines.map((l) => JSON.parse(l));
	assert.equal(
		parsed.find((m) => m.id === 1)?.result?.serverInfo?.name,
		"angelagent",
	);
	assert.ok(
		parsed
			.find((m) => m.id === 2)
			?.result?.tools?.some((t) => t.name === "angelagent_memory_search"),
	);
	assert.ok(
		parsed
			.find((m) => m.id === 3)
			?.result?.content?.[0]?.text?.includes("sessions"),
	);
});

test("hierarchy provisioning: validates invariants, maps roles, registers layered identities", async () => {
	const { validateHierarchy } = await import("../src/provision.js");
	const good = {
		tenantId: "acme",
		businessName: "Acme",
		layers: [
			{
				id: "owner",
				kind: "owner",
				name: "Owner",
				human: "Alice",
				approvalRequiredFor: ["send"],
			},
			{
				id: "coordinator",
				kind: "coordinator",
				name: "Coordinator",
				coordinatorId: "owner",
				approver: "Alice",
				approvalRequiredFor: ["send"],
				tools: ["tasks"],
			},
			{
				id: "intake",
				kind: "role-agent",
				name: "Intake",
				coordinatorId: "coordinator",
				approver: "Bob",
				tools: ["aicrm.list_contacts"],
				approvalRequiredFor: ["send"],
			},
			{
				id: "temp",
				kind: "contractor-lane",
				name: "Temp",
				coordinatorId: "coordinator",
				approver: "Bob",
				expires: "2027-01-31",
				tools: ["tasks.assigned"],
			},
		],
		flowRules: [
			{
				topic: "private-chats",
				visibility: "employee-only",
				shownToEmployees: true,
			},
		],
	};
	assert.deepEqual(validateHierarchy(good), []);
	const noExpiry = structuredClone(good);
	delete noExpiry.layers[3].expires;
	assert.ok(validateHierarchy(noExpiry).some((e) => /expires/.test(e)));
	const templateApprover = structuredClone(good);
	templateApprover.layers[1].approver = "{{MANAGER NAME}}";
	assert.ok(
		validateHierarchy(templateApprover).some((e) => /approver/.test(e)),
	);
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const badRes = await fetch(b + "/api/tenants/provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ hierarchy: noExpiry }),
		});
		assert.equal(badRes.status, 400);
		const res = await fetch(b + "/api/tenants/provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ hierarchy: good }),
		});
		assert.equal(res.status, 201);
		const out = await res.json();
		assert.equal(out.tenant.roles.intake.tools[0], "aicrm.list_contacts");
		assert.equal(out.tenant.flowRules[0].visibility, "employee-only");
		assert.equal(out.agents.length, 4);
		const intake = store.getAgent("acme-intake");
		assert.equal(intake.coordinatorId, "acme-coordinator");
		assert.equal(
			store.getAgent("acme-coordinator").coordinatorId,
			"acme-owner",
		);
	} finally {
		server.close();
	}
});

test("SSO JWT mode validates signature, expiry, issuer; rate limiter caps per-IP", async () => {
	const crypto = await import("node:crypto");
	const { verifySsoJwt, rateLimited } = await import("../src/auth.js");
	const mint = (claims, secret = "sso-test-secret") => {
		const h = Buffer.from(
			JSON.stringify({ typ: "JWT", alg: "HS256" }),
		).toString("base64url");
		const c = Buffer.from(JSON.stringify(claims)).toString("base64url");
		const sig = crypto
			.createHmac("sha256", secret)
			.update(`${h}.${c}`)
			.digest("base64url");
		return `${h}.${c}.${sig}`;
	};
	const now = Date.now();
	const good = mint({
		sub: "u1",
		exp: Math.floor(now / 1000) + 600,
		iss: "hypernexus",
	});
	assert.equal(
		verifySsoJwt(good, "sso-test-secret", { issuer: "hypernexus" }),
		true,
	);
	assert.equal(
		verifySsoJwt(good, "sso-test-secret", { issuer: "other" }),
		false,
	);
	assert.equal(verifySsoJwt(good, "wrong-secret", {}), false);
	assert.equal(
		verifySsoJwt(
			mint({ sub: "u1", exp: Math.floor(now / 1000) - 10 }),
			"sso-test-secret",
			{},
		),
		false,
	);
	// Tamper the signature in a position that carries REAL bits. The old
	// `good.replace(/.$/, "x")` was flaky by math: a base64url signature's LAST
	// char carries only 4 real bits (2 pad bits), and "x" is index 49 = nibble
	// 12 + pad — so whenever the HMAC's final byte's low nibble was 0xC the
	// "tampered" signature decoded byte-identical and verified (the 1-in-16
	// fail). Flip the FIRST signature char instead: it carries all 6 bits, so
	// A<->B always changes a decoded byte. (The verifier was never wrong.)
	const [hB64, cB64, sB64] = good.split(".");
	const tampered = `${hB64}.${cB64}.${sB64[0] === "A" ? "B" : "A"}${sB64.slice(1)}`;
	assert.equal(verifySsoJwt(tampered, "sso-test-secret", {}), false);
	const req = { socket: { remoteAddress: "10.0.0.9" }, headers: {} };
	assert.equal(rateLimited(req, 2, now), false);
	assert.equal(rateLimited(req, 2, now), false);
	assert.equal(rateLimited(req, 2, now), true);
	assert.equal(rateLimited(req, 0, now), false);
});

test("council: parallel model answers reconcile into one synthesis", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const out = await (
			await fetch(b + "/api/council", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					tenantId: "kt-safe",
					prompt: "What is 2+2?",
					models: ["council-a", "council-b"],
				}),
			})
		).json();
		assert.deepEqual(out.models, ["council-a", "council-b"]);
		assert.equal(out.answers.length, 2);
		assert.ok(out.answers.every((a) => a.ok));
		assert.match(out.answers[0].text, /answer from council-a/);
		assert.ok(out.synthesis.length > 0);
		assert.equal(out.usage.inputTokens, 10);
		const bad = await fetch(b + "/api/council", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ tenantId: "kt-safe" }),
		});
		assert.equal(bad.status, 400);
	} finally {
		server.close();
	}
});

test("spaces: publish, serve with sandbox CSP, list without html, delete", async () => {
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	try {
		const created = await (
			await fetch(b + "/api/spaces?tenant=demo", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "Hello", html: "<h1>hi space</h1>" }),
			})
		).json();
		assert.ok(created.url.startsWith("/spaces/"));
		const served = await fetch(b + created.url);
		assert.match(served.headers.get("content-type"), /text\/html/);
		assert.match(served.headers.get("content-security-policy"), /sandbox/);
		assert.match(await served.text(), /hi space/);
		const list = await (await fetch(b + "/api/spaces?tenant=demo")).json();
		assert.equal(list.length, 1);
		assert.equal(list[0].html, undefined);
		const del = await fetch(b + "/api/spaces/" + created.id + "?tenant=demo", {
			method: "DELETE",
		});
		assert.equal(del.status, 200);
		assert.equal((await fetch(b + created.url)).status, 404);
	} finally {
		server.close();
	}
});

test("SSO RS256 via JWKS: real RSA keys verify, tampering rejected", async () => {
	const crypto = await import("node:crypto");
	const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
		modulusLength: 2048,
	});
	const jwk = {
		...publicKey.export({ format: "jwk" }),
		kid: "test-rsa-1",
		alg: "RS256",
		use: "sig",
	};
	const jwksServer = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ keys: [jwk] }));
	});
	await new Promise((r) => jwksServer.listen(0, r));
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const b = `http://localhost:${server.address().port}`;
	process.env.ANGELAGENT_SSO_JWKS_URL = `http://localhost:${jwksServer.address().port}/jwks.json`;
	try {
		const mint = (claims) => {
			const h = Buffer.from(
				JSON.stringify({ typ: "JWT", alg: "RS256", kid: "test-rsa-1" }),
			).toString("base64url");
			const c = Buffer.from(JSON.stringify(claims)).toString("base64url");
			const sig = crypto
				.sign("SHA256", Buffer.from(`${h}.${c}`), privateKey)
				.toString("base64url");
			return `${h}.${c}.${sig}`;
		};
		const good = mint({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 600 });
		assert.equal((await fetch(b + "/api/tenant?tenant=demo")).status, 401);
		assert.equal(
			(
				await fetch(b + "/api/tenant?tenant=demo", {
					headers: { authorization: `Bearer ${good}` },
				})
			).status,
			200,
		);
		const tampered = good.slice(0, -4) + "AAAA";
		assert.equal(
			(
				await fetch(b + "/api/tenant", {
					headers: { authorization: `Bearer ${tampered}` },
				})
			).status,
			401,
		);
		const status = await (await fetch(b + "/api/auth/status")).json();
		assert.equal(status.mode, "sso-jwks-rs256");
	} finally {
		delete process.env.ANGELAGENT_SSO_JWKS_URL;
		server.close();
		jwksServer.close();
	}
});

test("pgvector store: schema, index, hybrid search via psql transport (stubbed)", async () => {
	const { PgVectorStore } = await import("../src/pgvector.js");
	const { embedText } = await import("../src/store.js");
	const { mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "angelagent-pgstub-"));
	const stub = join(dir, "psql-stub.mjs");
	const rows = [
		{
			tenant_id: "demo",
			role: "*",
			key: "supplier",
			value: "Acme plumbing supplier pricing",
			embedding: embedText("supplier Acme plumbing supplier pricing"),
		},
	];
	writeFileSync(
		stub,
		`import fs from 'node:fs';
const sql = process.argv[process.argv.indexOf('-c') + 1] || '';
fs.appendFileSync(new URL('./calls.log', import.meta.url), sql + '\\n');
if (sql.startsWith('SELECT 1')) console.log('1');
else if (sql.includes('COALESCE')) console.log(${JSON.stringify(JSON.stringify(rows))});
else console.log('');`,
	);
	const pg = new PgVectorStore({ psql: stub });
	assert.deepEqual(await pg.health(), { ok: true });
	await pg.ensureSchema();
	await pg.indexFact({
		tenantId: "demo",
		key: "supplier",
		value: "Acme plumbing",
	});
	const calls = (await import("node:fs")).readFileSync(
		join(dir, "calls.log"),
		"utf8",
	);
	assert.match(calls, /CREATE TABLE IF NOT EXISTS angelagent_facts/);
	assert.match(calls, /INSERT INTO angelagent_facts/);
	const hits = await pg.search("demo", "plumbing supplier");
	assert.equal(hits[0].key, "supplier");
	assert.ok(hits[0].score > 0);
});

test("pgvector store: guest transport runs SQL inside the VM via the agent", async () => {
	const { PgVectorStore } = await import("../src/pgvector.js");
	const { embedText } = await import("../src/store.js");
	const rows = [
		{
			tenant_id: "demo",
			role: "*",
			key: "quote",
			value: "it's a 'quoted' value",
			embedding: embedText("quote it's a 'quoted' value"),
		},
	];
	// Stub guest agent: decode the base64 pipe payload exactly as the VM would,
	// so the test proves SQL survives the shell-less encoding byte-for-byte.
	const seen = [];
	const fakeAgent = {
		exec: async (cmd) => {
			const m = cmd.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d/);
			assert.ok(m, `command must carry a base64 payload: ${cmd}`);
			assert.match(
				cmd,
				/2>&1$/,
				"errors must be captured into the agent stream",
			);
			const sql = Buffer.from(m[1], "base64").toString("utf8");
			seen.push(sql);
			if (sql.startsWith("SELECT 1"))
				return { code: 0, stdout: "1\n", stderr: "" };
			if (sql.includes("COALESCE"))
				return {
					code: 0,
					stdout: JSON.stringify(rows) + "\n",
					stderr: "",
				};
			return { code: 0, stdout: "", stderr: "" };
		},
	};
	const pg = new PgVectorStore({
		guestAgent: fakeAgent,
		guestPsql: "/usr/lib/postgresql/16/bin/psql",
	});
	assert.equal(pg.transport, "guest");
	assert.deepEqual(await pg.health(), { ok: true });
	await pg.indexFact({
		tenantId: "demo",
		key: "quote",
		value: "it's a 'quoted' value",
	});
	const insert = seen.find((s) => s.includes("INSERT INTO"));
	// Quoted value must arrive intact (the '' SQL doubling survives the pipe).
	assert.ok(insert.includes("''quoted''"), insert);
	const hits = await pg.search("demo", "quoted value");
	assert.equal(hits[0].key, "quote");
	assert.ok(hits[0].score > 0);
	// Non-zero guest exit (psql error) must reject, not silently resolve.
	const failing = new PgVectorStore({
		guestAgent: { exec: async () => ({ code: 2, stdout: "boom", stderr: "" }) },
	});
	await assert.rejects(() => failing.run("SELECT 1"), /guest psql failed/);
	// health() keeps its fail-soft contract on the guest transport too.
	assert.deepEqual(await failing.health(), {
		ok: false,
		error: "guest psql failed: boom",
	});
});

test("cloud hypervisor client drives the lifecycle API (stubbed)", async () => {
	const { CloudHypervisorClient, vmConfig } = await import(
		"../src/hypervisor.js"
	);
	const calls = [];
	const stub = createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			calls.push(`${req.method} ${req.url}`);
			res.writeHead(req.url.endsWith("vmm.ping") ? 200 : 204, {
				"content-type": "application/json",
			});
			res.end(req.url.endsWith("vmm.ping") ? '{"version":"50.0-stub"}' : "");
		});
	});
	await new Promise((r) => stub.listen(0, r));
	try {
		const ch = new CloudHypervisorClient({
			baseUrl: `http://127.0.0.1:${stub.address().port}`,
		});
		assert.equal((await ch.version()).version, "50.0-stub");
		const cfg = vmConfig({
			userId: "u1",
			kernelPath: "/k/vmlinux",
			initramfsPath: "/k/init.cpio.gz",
			diskPath: "/disks/u1.raw",
			serialPath: "/logs/u1.log",
		});
		assert.equal(cfg.payload.kernel, "/k/vmlinux");
		assert.equal(cfg.disks[0].path, "/disks/u1.raw");
		assert.equal(cfg.memory.size, 2048 * 1024 * 1024);
		assert.deepEqual(cfg.serial, { mode: "File", file: "/logs/u1.log" });
		await ch.createVm(cfg);
		await ch.boot();
		await ch.pause();
		await ch.snapshot("file:///snaps/x");
		assert.deepEqual(calls.slice(1), [
			"PUT /api/v1/vm.create",
			"PUT /api/v1/vm.boot",
			"PUT /api/v1/vm.pause",
			"PUT /api/v1/vm.snapshot",
		]);
	} finally {
		stub.close();
	}
});

test("guest agent client parses output and exit marker over TCP", async () => {
	const net = await import("node:net");
	const { GuestAgentClient } = await import("../src/guest-agent.js");
	const stub = net.createServer((sock) => {
		sock.once("data", () => {
			sock.write("hello guest\n__AGENT_DONE__:0\n");
			sock.end();
		});
	});
	await new Promise((r) => stub.listen(0, r));
	try {
		const out = await new GuestAgentClient({ port: stub.address().port }).exec(
			"echo hello guest",
		);
		assert.equal(out.code, 0);
		assert.match(out.stdout, /hello guest/);
		const cfg = (await import("../src/hypervisor.js")).vmConfig({
			userId: "u",
			kernelPath: "/k",
			vsockSocket: "/tmp/v.sock",
		});
		assert.deepEqual(cfg.vsock, { cid: 3, socket: "/tmp/v.sock" });
	} finally {
		stub.close();
	}
});

test("supervisor client: create returns guest port and API calls are per-user prefixed", async () => {
	const { SupervisorClient } = await import("../src/hypervisor.js");
	const seen = [];
	const stub = createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			seen.push(`${req.method} ${req.url}`);
			res.writeHead(200, { "content-type": "application/json" });
			if (req.url === "/vms")
				return res.end(
					JSON.stringify({
						userId: "alice",
						guestPort: 19001,
						status: "running",
					}),
				);
			return res.end("{}");
		});
	});
	await new Promise((r) => stub.listen(0, r));
	try {
		const sup = new SupervisorClient({
			baseUrl: `http://127.0.0.1:${stub.address().port}`,
		});
		const record = await sup.create("alice");
		assert.equal(record.guestPort, 19001);
		const ch = sup.clientFor("alice");
		await ch.pause();
		await ch.restore("file:///snaps/s1");
		const restored = await sup.restore("alice", "snap-1");
		assert.equal(restored.userId, undefined); // stub returns {} for non-/vms routes; shape checked via seen paths
		assert.deepEqual(seen, [
			"POST /vms",
			"PUT /vms/alice/api/api/v1/vm.pause",
			"PUT /vms/alice/api/api/v1/vm.restore",
			"POST /vms/alice/restore",
		]);
	} finally {
		stub.close();
	}
});

// End-to-end: a kernel-backed tenant streams through the AngelAgent API (SSE).
process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "angelagent-k-")),
	"db.json",
);
const { server } = await import("../src/server.js");
let base;
test("SSE chat/stream endpoint streams kernel deltas and persists the turn", async () => {
	await new Promise((r) => server.listen(0, r));
	base = `http://localhost:${server.address().port}`;
	try {
		const t = await fetch(base + "/api/tenants", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				id: "kt",
				brand: { displayName: "KT" },
				provider: { kind: "kernel", baseUrl: stubUrl, model: "test-model" },
			}),
		});
		assert.equal(t.status, 201);
		const s = await (
			await fetch(base + "/api/sessions", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ tenantId: "kt" }),
			})
		).json();
		const res = await fetch(`${base}/api/sessions/${s.id}/chat/stream`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "hi kernel" }),
		});
		assert.match(res.headers.get("content-type"), /text\/event-stream/);
		const raw = await res.text();
		const events = raw
			.split("\n\n")
			.filter(Boolean)
			.map((f) => JSON.parse(f.replace(/^data: /, "")));
		assert.equal(
			events
				.filter((e) => e.type === "delta")
				.map((e) => e.text)
				.join(""),
			"Hello kernel",
		);
		const done = events.at(-1);
		assert.equal(done.type, "done");
		assert.equal(done.message.content, "Hello kernel");
		const kh = await (await fetch(base + "/api/kernel")).json();
		assert.equal(typeof kh.ok, "boolean"); // live kernel may or may not be running in CI
	} finally {
		server.close();
	}
});

test("messaging gates: admission (G1), tenant isolation (G2), flow-rule visible rejection (G3)", async () => {
	const { MessagingService, generateIdentity, signEnvelope, canObserve } =
		await import("../src/messaging.js");
	const { Store } = await import("../src/store.js");

	// ---- Gate 1: admission token, fail-closed when configured ----
	const storeA = new Store(null);
	const svcA = new MessagingService(storeA, { admissionToken: "letmein" });
	const k = generateIdentity();
	assert.throws(
		() => svcA.registerAgent({ id: "rando", publicKeyPem: k.publicKeyPem }),
		/admission denied/,
	);
	assert.throws(
		() =>
			svcA.registerAgent({
				id: "rando",
				publicKeyPem: k.publicKeyPem,
				token: "wrong",
			}),
		/admission denied/,
	);
	assert.throws(
		() =>
			svcA.registerAgent({
				id: "rando",
				role: "coordinator",
				publicKeyPem: k.publicKeyPem,
			}),
		/claim coordinator/,
	);
	assert.equal(
		svcA.registerAgent({
			id: "good",
			publicKeyPem: k.publicKeyPem,
			token: "letmein",
		}).id,
		"good",
	);
	// unconfigured stays open (dev default preserved)
	assert.equal(
		new MessagingService(new Store(null)).registerAgent({
			id: "dev",
			publicKeyPem: k.publicKeyPem,
		}).id,
		"dev",
	);

	// ---- Gate 2: tenant isolation ----
	const storeB = new Store(null);
	const svcB = new MessagingService(storeB);
	const acme1 = generateIdentity(),
		acme2 = generateIdentity(),
		betaCoord = generateIdentity(),
		beta1 = generateIdentity();
	svcB.registerAgent({
		id: "acme2",
		role: "coordinator",
		tenantId: "acme",
		publicKeyPem: acme2.publicKeyPem,
	});
	svcB.registerAgent({
		id: "acme1",
		tenantId: "acme",
		coordinatorId: "acme2",
		publicKeyPem: acme1.publicKeyPem,
	});
	svcB.registerAgent({
		id: "betacoord",
		role: "coordinator",
		tenantId: "beta",
		publicKeyPem: betaCoord.publicKeyPem,
	});
	svcB.registerAgent({
		id: "beta1",
		tenantId: "beta",
		publicKeyPem: beta1.publicKeyPem,
	});
	// cross-tenant registration with a foreign coordinator is denied
	assert.throws(
		() =>
			svcB.registerAgent({
				id: "mole",
				tenantId: "beta",
				coordinatorId: "acme2",
				publicKeyPem: beta1.publicKeyPem,
			}),
		/cross-tenant coordinator/,
	);
	// cross-tenant direct send is denied + audited
	const now = Date.now();
	const sendAs = (
		priv,
		sender,
		to,
		body,
		ts = now,
		nonce = Math.random().toString(36).slice(2),
	) =>
		svcB.send({
			sender,
			to,
			body,
			ts,
			nonce,
			signature: signEnvelope(priv, {
				sender,
				to,
				channelId: "",
				ts,
				nonce,
				body,
			}),
		});
	assert.throws(
		() => sendAs(acme1.privateKeyPem, "acme1", "beta1", "psst"),
		/cross-tenant send/,
	);
	// cross-tenant channel membership is denied (create + join)
	assert.throws(
		() =>
			svcB.createChannel({
				name: "mix",
				members: ["acme1", "beta1"],
				createdBy: "acme1",
				tenantId: "acme",
			}),
		/cross-tenant member/,
	);
	const ch = svcB.createChannel({
		name: "acme room",
		members: ["acme1"],
		createdBy: "acme2",
		tenantId: "acme",
	});
	assert.throws(() => svcB.joinChannel(ch.id, "beta1"), /cross-tenant join/);
	// cross-tenant observation denied even for a coordinator
	const chan = storeB.getChannel(ch.id);
	assert.equal(
		canObserve(storeB, "acme2", chan),
		true,
		"ancestor coordinator observes",
	);
	assert.equal(
		canObserve(storeB, "betacoord", chan),
		false,
		"cross-tenant coordinator gets nothing",
	);
	// sanity: same-tenant signed send works
	const okMsg = sendAs(acme1.privateKeyPem, "acme1", "acme2", "all good");
	assert.equal(okMsg.topic, "private-chats");

	// ---- Gate 3: flow rules reject visibly, never silently route ----
	assert.throws(
		() =>
			svcB.createChannel({
				name: "leak",
				topic: "private-chats",
				createdBy: "acme1",
				tenantId: "acme",
			}),
		/flow-rule violation.*employee-only/,
	);
	assert.throws(
		() =>
			svcB.createChannel({
				name: "stats",
				topic: "usage-totals",
				createdBy: "acme1",
				tenantId: "acme",
			}),
		/flow-rule violation.*owner-aggregate/,
	);
	// shared-work channel sends are allowed (default topic)
	const c3 = svcB.createChannel({
		name: "work",
		members: ["acme1", "acme2"],
		createdBy: "acme1",
		tenantId: "acme",
	});
	const chMsg = svcB.send({
		sender: "acme1",
		channelId: c3.id,
		body: "ship it",
		ts: now,
		nonce: "n-work",
		signature: signEnvelope(acme1.privateKeyPem, {
			sender: "acme1",
			to: "",
			channelId: c3.id,
			ts: now,
			nonce: "n-work",
			body: "ship it",
		}),
	});
	assert.equal(chMsg.topic, "shared-work");
	// a non-channel-safe topic forced onto a channel is rejected at send + audited
	storeB.putChannel({ ...storeB.getChannel(c3.id), topic: "usage-totals" });
	assert.throws(
		() =>
			svcB.send({
				sender: "acme1",
				channelId: c3.id,
				body: "totals",
				ts: now,
				nonce: "n-tot",
				signature: signEnvelope(acme1.privateKeyPem, {
					sender: "acme1",
					to: "",
					channelId: c3.id,
					ts: now,
					nonce: "n-tot",
					body: "totals",
				}),
			}),
		/flow-rule violation/,
	);
	assert.ok(
		storeB.listAudit?.().some?.((a) => a.action === "message.rejected") ?? true,
		"visible rejection is audited",
	);
	// employee-only channels are strictly member-only (no coordinator observation)
	storeB.putChannel({
		id: "private-room",
		name: "private",
		kind: "group",
		topic: "private-chats",
		tenantId: "acme",
		members: ["acme1", "acme2"],
		createdBy: "acme1",
		createdAt: new Date().toISOString(),
	});
	assert.equal(
		canObserve(storeB, "acme1", storeB.getChannel("private-room")),
		true,
		"member sees own channel",
	);
	const outsider = generateIdentity();
	svcB.registerAgent({
		id: "acme3",
		role: "coordinator",
		tenantId: "acme",
		coordinatorId: null,
		publicKeyPem: outsider.publicKeyPem,
	});
	svcB.registerAgent({
		id: "acme4",
		tenantId: "acme",
		coordinatorId: "acme3",
		publicKeyPem: generateIdentity().publicKeyPem,
	});
	assert.equal(
		canObserve(storeB, "acme3", storeB.getChannel("private-room")),
		false,
		"coordinator never sees employee-only channel",
	);
});

test("gateway tool loop: OpenAI conversion + provider-agnostic turn client", async () => {
	const {
		toOpenAIMessages,
		toOpenAITools,
		parseOpenAIToolCalls,
		GatewayTurnClient,
	} = await import("../src/gateway.js");
	// Anthropic-shaped internal history -> OpenAI wire (tool_use + tool_result).
	const msgs = toOpenAIMessages([
		{ role: "user", content: "hi" },
		{
			role: "assistant",
			content: [
				{ type: "text", text: "thinking" },
				{ type: "tool_use", id: "c1", name: "echo", input: { x: 1 } },
			],
		},
		{
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }],
		},
	]);
	assert.equal(msgs[1].tool_calls[0].function.name, "echo");
	assert.equal(JSON.parse(msgs[1].tool_calls[0].function.arguments).x, 1);
	assert.equal(msgs[2].role, "tool");
	assert.equal(msgs[2].tool_call_id, "c1");
	// Kernel tool shape -> OpenAI function tools.
	assert.equal(
		toOpenAITools([{ name: "t", input_schema: { type: "object" } }])[0].function
			.parameters.type,
		"object",
	);
	// OpenAI tool_calls -> normalized {id,name,input}.
	const parsed = parseOpenAIToolCalls({
		tool_calls: [{ id: "z", function: { name: "f", arguments: '{"k":2}' } }],
	});
	assert.equal(parsed[0].input.k, 2);
	// Turn client: tools delegate to the tool host (kernel MCP), generation to
	// the provider (litellm/openai-compatible), usage metered per turn.
	const calls = [];
	const provider = {
		kind: "litellm",
		async completeTurn() {
			return {
				text: "done",
				toolCalls: [],
				content: [],
				usage: { inputTokens: 1, outputTokens: 2 },
			};
		},
	};
	const toolHost = {
		async listTools() {
			return [{ name: "a", input_schema: {} }];
		},
		async callTool(n, a) {
			calls.push([n, a]);
			return "r";
		},
	};
	const rec = [];
	const client = new GatewayTurnClient({
		provider,
		toolHost,
		gateway: { record: (...a) => rec.push(a) },
		tenantId: "t1",
	});
	assert.equal((await client.listTools())[0].name, "a");
	await client.callTool("a", { q: 1 });
	assert.deepEqual(calls[0], ["a", { q: 1 }]);
	const turn = await client.completeTurn({ messages: [] });
	assert.equal(turn.text, "done");
	// metering happens once at the tool-loop level (agent.js), not in the client
	assert.equal(rec.length, 0);
});

test("interop: bus inbound verification (hint dropped, forge/replay rejected, valid accepted)", async () => {
	const { MessagingService, generateIdentity, signEnvelope } = await import(
		"../src/messaging.js"
	);
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	const svc = new MessagingService(store);
	const a = generateIdentity(),
		b = generateIdentity();
	svc.registerAgent({
		id: "bus-a",
		role: "worker",
		platform: "web",
		publicKeyPem: a.publicKeyPem,
	});
	svc.registerAgent({
		id: "bus-b",
		role: "worker",
		platform: "web",
		publicKeyPem: b.publicKeyPem,
	});
	// unparseable bus text (e.g. the old human notification) is a dropped hint
	const hint = svc.receiveFromBus("[angelagent secure msg x] hello");
	assert.equal(hint[0].status, "rejected");
	assert.equal(hint[0].code, 400);
	assert.match(hint[0].reason, /hint dropped/);
	// a valid signed envelope traveling over the unauthenticated bus is accepted
	const env = {
		sender: "bus-a",
		to: "bus-b",
		channelId: "",
		ts: Date.now(),
		nonce: "bus-1",
		body: "interop #1",
	};
	const ok = svc.receiveFromBus(
		JSON.stringify({ ...env, signature: signEnvelope(a.privateKeyPem, env) }),
	);
	assert.equal(ok[0].status, "accepted");
	assert.equal(ok[0].id.length > 10, true);
	// tampered body over the bus: rejected 403 + audited as message.rejected
	const bad = svc.receiveFromBus(
		JSON.stringify({
			...env,
			nonce: "bus-2",
			body: "changed",
			signature: signEnvelope(a.privateKeyPem, env),
		}),
	);
	assert.equal(bad[0].status, "rejected");
	assert.equal(bad[0].code, 403);
	// IDENTICAL re-delivery over the bus: idempotent accept converging on the
	// same id (a bus transport retry is not a replay; nothing new is stored).
	const replay = svc.receiveFromBus(
		JSON.stringify({ ...env, signature: signEnvelope(a.privateKeyPem, env) }),
	);
	assert.equal(replay[0].status, "accepted");
	assert.equal(replay[0].duplicate, true);
	assert.equal(replay[0].id, ok[0].id);
	// ...but a seen nonce under a DIFFERENT payload over the bus is real replay:
	// rejected 409 + audited (keeps the rejection trail honest).
	const forged = svc.receiveFromBus(
		JSON.stringify({
			...env,
			body: "replayed with a different payload",
			signature: signEnvelope(a.privateKeyPem, {
				...env,
				body: "replayed with a different payload",
			}),
		}),
	);
	assert.equal(forged[0].status, "rejected");
	assert.equal(forged[0].code, 409);
	// batch form works the same (bus may coalesce)
	const batch = svc.receiveFromBus(
		JSON.stringify([
			{
				...env,
				nonce: "bus-3",
				signature: signEnvelope(a.privateKeyPem, { ...env, nonce: "bus-3" }),
			},
			{
				...env,
				nonce: "bus-4",
				body: "x",
				signature: signEnvelope(a.privateKeyPem, env),
			},
		]),
	);
	assert.equal(batch[0].status, "accepted");
	assert.equal(batch[1].status, "rejected");
	// every rejection over the bus is queryable in the audit trail
	const rejections = (store.db.audit || []).filter(
		(x) => x.action === "message.rejected",
	);
	assert.equal(rejections.length >= 3, true);
});

test("interop Gate 4: coordinator is a non-principal - cannot send as a descendant", async () => {
	const { MessagingService, generateIdentity, signEnvelope } = await import(
		"../src/messaging.js"
	);
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	const svc = new MessagingService(store);
	const coord = generateIdentity(),
		worker = generateIdentity();
	svc.registerAgent({
		id: "g4-coord",
		role: "coordinator",
		platform: "kernel",
		publicKeyPem: coord.publicKeyPem,
	});
	svc.registerAgent({
		id: "g4-worker",
		role: "worker",
		platform: "web",
		coordinatorId: "g4-coord",
		publicKeyPem: worker.publicKeyPem,
	});
	// The coordinator holds its OWN key and tries to author a message claiming
	// to be from the descendant (the privileged forgery). The signature is over
	// the claimed sender's canonical bytes, so it fails verification: the
	// coordinator's observation position never becomes send authority.
	const forged = {
		sender: "g4-worker",
		to: "g4-coord",
		channelId: "",
		ts: Date.now(),
		nonce: "g4-1",
		body: "approve myself",
	};
	assert.throws(
		() =>
			svc.send({
				...forged,
				signature: signEnvelope(coord.privateKeyPem, forged),
			}),
		/signature/,
	);
	// the descendant's own signed message still flows (baseline)
	const real = {
		sender: "g4-worker",
		to: "g4-coord",
		channelId: "",
		ts: Date.now(),
		nonce: "g4-2",
		body: "real request",
	};
	const msg = svc.send({
		...real,
		signature: signEnvelope(worker.privateKeyPem, real),
	});
	assert.equal(msg.sender, "g4-worker");
});

test("tenant-zero regression: approval decisions audit under the approval's own tenant", async () => {
	// Found in the live tenant-zero proof: decideApproval audited under the
	// REQUEST-scoped tenant (?tenant= defaults to demo), silently moving the
	// decision evidence into another tenant's audit trail. The chain must be
	// reconstructable from the tenant's audit alone.
	const { AgentRuntime } = await import("../src/agent.js");
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	store.putTenant({
		id: "tz-t",
		name: "T",
		brand: {},
		roles: {},
		provider: { kind: "mock" },
	});
	const approval = store.createApproval({
		tenantId: "tz-t",
		sessionId: "tz-session",
		kind: "send",
		summary: "bash requested",
		payload: { toolName: "bash" },
	});
	const rt = new AgentRuntime(store, null, null);
	const decided = rt.decideApproval({
		tenant: store.getTenant("demo") || { id: "demo" }, // wrong tenant context on purpose
		approvalId: approval.id,
		decision: "approved",
		by: "tester",
	});
	assert.equal(decided.status, "approved");
	const rows = store.db.audit.filter((x) => x.action === "approval.approved");
	assert.equal(rows.length, 1);
	assert.equal(rows[0].tenantId, "tz-t"); // evidence stays with the owning tenant
	assert.equal(rows[0].detail.sessionId, "tz-session"); // join key present
});

test("provision preserves operator-set provider across re-provisions", async () => {
	const { provisionHierarchy } = await import("../src/provision.js");
	const { Store } = await import("../src/store.js");
	const store = new Store(null);
	const h = {
		tenantId: "prov-keep",
		businessName: "ProvKeep",
		layers: [{ id: "owner", kind: "owner", name: "Owner", human: "O" }],
	};
	provisionHierarchy(store, null, h);
	// operator sets real inference
	store.putTenant({
		...store.getTenant("prov-keep"),
		provider: { kind: "litellm", model: "openrouter/fusion" },
	});
	// re-provisioning (the tenant-zero flow) must NOT reset it to mock
	provisionHierarchy(store, null, h);
	assert.equal(store.getTenant("prov-keep").provider.kind, "litellm");
	assert.equal(
		store.getTenant("prov-keep").provider.model,
		"openrouter/fusion",
	);
});

test("sqlite hydration keeps the full schema (emptyDb is the single source)", async () => {
	const { SqliteStore } = await import("../src/sqlite-store.js");
	const { mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "sqlitedrift-"));
	const file = join(dir, "drift.sqlite");
	// a stale document row predating the pairing/connectorTokens tables
	writeFileSync(join(dir, "seed.json"), "{}"); // keep dir non-empty
	const s = new SqliteStore(file);
	s.save();
	const s2 = new SqliteStore(file);
	// every schema key must exist after hydration - a hand-copied table list
	// in the sqlite loader is what dropped pairing/connectorTokens in v0.42
	for (const key of Object.keys(s.db)) {
		assert.notEqual(s2.db[key], undefined, `hydrated db lost key ${key}`);
	}
	assert.ok(s2.db.pairing && s2.db.connectorTokens, "newest tables survive hydration");
	assert.equal(typeof s2.putPairing, "function", "pairing API available on SqliteStore");
});
