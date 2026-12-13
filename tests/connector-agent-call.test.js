// tests/connector-agent-call.test.js — agent-initiated connector calls through
// approval intents (TODO.md: A9 follow-up). Owner-driven calls
// (POST /api/connectors/{name}/call) already exist; this wires the TOOL LOOP to
// mcp-client with fail-closed classification: discovery (connector.list /
// connector.tools) is safe, connector.call always raises an approval intent
// (kind classified from the inner connector tool name, defaulting to send).

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyKernelTool, CONNECTOR_TOOL_DEFS } from "../backend/src/tools.js";
import { AgentRuntime } from "../backend/src/agent.js";
import { Store } from "../backend/src/store.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---- C-A1: fail-closed classification (pure) -------------------------------

test("C-A1: connector classification is fail-closed", () => {
	// Discovery is safe (read-only registry / tools/list).
	assert.deepEqual(classifyKernelTool("connector.list", {}), {
		requiresApproval: false,
		approvalKind: null,
	});
	assert.deepEqual(classifyKernelTool("connector.tools", { connector: "x" }), {
		requiresApproval: false,
		approvalKind: null,
	});
	// connector.call ALWAYS requires approval; the kind follows the INNER tool name.
	const send = classifyKernelTool("connector.call", { tool: "search_contacts" });
	assert.equal(send.requiresApproval, true);
	assert.equal(send.approvalKind, "send");
	const del = classifyKernelTool("connector.call", { tool: "delete_record" });
	assert.equal(del.requiresApproval, true);
	assert.equal(del.approvalKind, "delete");
	const buy = classifyKernelTool("connector.call", { tool: "pay_invoice" });
	assert.equal(buy.requiresApproval, true);
	assert.equal(buy.approvalKind, "purchase");
	// Missing inner tool name still fails closed to send.
	const bare = classifyKernelTool("connector.call", {});
	assert.equal(bare.requiresApproval, true);
	assert.equal(bare.approvalKind, "send");
});

// ---- stub MCP server (streamable HTTP, plain-JSON JSON-RPC) ----------------

function startStubMcp() {
	const calls = [];
	const srv = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			const msg = JSON.parse(body);
			calls.push({ method: msg.method, tool: msg.params?.name });
			let result = null;
			if (msg.method === "initialize")
				result = {
					protocolVersion: "2025-03-26",
					capabilities: { tools: {} },
					serverInfo: { name: "stub-mcp", version: "1" },
				};
			else if (msg.method === "tools/list")
				result = {
					tools: [{ name: "add", inputSchema: { type: "object" } }],
				};
			else if (msg.method === "tools/call")
				result = {
					content: [
						{
							type: "text",
							text: String(
								(msg.params.arguments?.a ?? 0) + (msg.params.arguments?.b ?? 0),
							),
						},
					],
				};
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
		});
	});
	return new Promise((resolve) => {
		srv.listen(0, () =>
			resolve({
				srv,
				calls,
				url: `http://127.0.0.1:${srv.address().port}`,
			}),
		);
	});
}

function bootRuntime() {
	const store = new Store(join(mkdtempSync(join(tmpdir(), "conn-agent-")), "db.json"));
	const runtime = new AgentRuntime(store, { record() {} }, null);
	return { store, runtime };
}

// ---- C-A2/C-A3: local dispatch through mcp-client --------------------------

test("C-A2: dispatchToolCall routes connector.list locally (no kernel)", async () => {
	const { store, runtime } = bootRuntime();
	store.putConnector({
		tenantId: "t1",
		name: "crm",
		kind: "mcp-http",
		url: "http://127.0.0.1:1",
	});
	const out = await runtime.dispatchToolCall(
		{ id: "t1" },
		{ name: "connector.list", input: {} },
	);
	const parsed = JSON.parse(out);
	assert.deepEqual(parsed, [{ name: "crm", kind: "mcp-http" }]);
});

test("C-A3: dispatchToolCall routes connector.call through mcp-client + audits", async () => {
	const stub = await startStubMcp();
	try {
		const { store, runtime } = bootRuntime();
		store.putConnector({
			tenantId: "t1",
			name: "calc",
			kind: "mcp-http",
			url: stub.url,
		});
		const out = await runtime.dispatchToolCall(
			{ id: "t1" },
			{
				name: "connector.call",
				input: { connector: "calc", tool: "add", arguments: { a: 40, b: 2 } },
			},
		);
		assert.match(out, /42/);
		assert.ok(
			stub.calls.some((c) => c.method === "tools/call" && c.tool === "add"),
			"MCP tools/call must have reached the stub",
		);
		// Audited as an agent-initiated call (owner-driven calls audit as "api").
		const hit = store.db.audit.find((a) => a.action === "connector.tool_called");
		assert.ok(hit, "connector.tool_called must be audited");
		assert.equal(hit.actor, "agent");
	} finally {
		stub.srv.close();
	}
});

test("C-A3b: connector.call against a missing connector is an error string, not a throw", async () => {
	const { runtime } = bootRuntime();
	const out = await runtime.dispatchToolCall(
		{ id: "t1" },
		{ name: "connector.call", input: { connector: "nope", tool: "x" } },
	);
	assert.match(out, /^Error: connector not found/);
});

// ---- C-A5: the tool surface the model sees ---------------------------------

test("C-A5: CONNECTOR_TOOL_DEFS exposes list/tools/call with a call schema", () => {
	const names = CONNECTOR_TOOL_DEFS.map((t) => t.name);
	assert.deepEqual(names, ["connector.list", "connector.tools", "connector.call"]);
	const callDef = CONNECTOR_TOOL_DEFS.find((t) => t.name === "connector.call");
	assert.ok(callDef.input_schema.required.includes("connector"));
	assert.ok(callDef.input_schema.required.includes("tool"));
	// The tool loop appends these to the kernel tool list (agent.js runToolLoop).
	const src = readFileSync(join(ROOT, "backend", "src", "agent.js"), "utf8");
	assert.match(src, /CONNECTOR_TOOL_DEFS/);
	assert.match(src, /dispatchToolCall/);
	assert.match(src, /clientForConnector/);
});

// ---- C-A4: full tool-loop approval flow (stub kernel + real server) --------

test("C-A4: agent-initiated connector.call raises an approval intent and runs on approve", async () => {
	// Env must be set BEFORE the server module loads (shared-store isolation).
	process.env.ANGELAGENT_DB = join(
		mkdtempSync(join(tmpdir(), "conn-loop-")),
		"db.json",
	);
	delete process.env.ANGELAGENT_PG;

	const stubMcp = await startStubMcp();

	// Stub kernel: returns a connector.call tool_use on turn 1, final text after
	// the tool_result lands (same hasResult shape as kernel.test.js).
	const stubKernel = createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			const b = raw ? JSON.parse(raw) : {};
			if (req.url === "/health") {
				res.writeHead(200, { "content-type": "application/json" });
				return res.end(JSON.stringify({ ok: true, service: "hypernexus-go" }));
			}
			if (req.url === "/api/mcp/tools") {
				res.writeHead(200, { "content-type": "application/json" });
				return res.end(JSON.stringify({ data: [] }));
			}
			if (req.url === "/api/mcp/tools/call") {
				res.writeHead(200, { "content-type": "application/json" });
				return res.end(
					JSON.stringify({
						success: true,
						data: { content: [{ type: "text", text: "kernel-call" }] },
					}),
				);
			}
			if (req.url === "/v1/messages") {
				const hasResult = (b.messages || []).some(
					(m) =>
						Array.isArray(m.content) &&
						m.content.some((x) => x.type === "tool_result"),
				);
				res.writeHead(200, { "content-type": "application/json" });
				if (hasResult) {
					const last = [...b.messages].reverse().find((m) => Array.isArray(m.content));
					const resultText =
						last.content.find((x) => x.type === "tool_result")?.content || "";
					return res.end(
						JSON.stringify({
							content: [{ type: "text", text: `done ${resultText}` }],
						}),
					);
				}
				return res.end(
					JSON.stringify({
						content: [
							{
								type: "tool_use",
								id: "call-conn",
								name: "connector.call",
								input: {
									connector: "calc",
									tool: "add",
									arguments: { a: 40, b: 2 },
								},
							},
						],
					}),
				);
			}
			res.writeHead(404).end();
		});
	});
	await new Promise((r) => stubKernel.listen(0, r));
	const kernelUrl = `http://127.0.0.1:${stubKernel.address().port}`;

	const { server } = await import("../backend/src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base = `http://127.0.0.1:${server.address().port}`;
	const post = (p, body) =>
		fetch(base + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body || {}),
		});

	try {
		// Register the stub MCP connector in the tenant.
		assert.equal(
			(await post("/api/connectors", {
				tenantId: "demo",
				name: "calc",
				kind: "mcp-http",
				url: stubMcp.url,
			})).status,
			201,
		);
		// Tenant with the stub kernel as its provider.
		const tRes = await fetch(base + "/api/tenants", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				id: "conn-loop",
				brand: { displayName: "CL" },
				provider: { kind: "kernel", baseUrl: kernelUrl, model: "test-model" },
			}),
		});
		assert.equal(tRes.status, 201);

		// Register the connector under the loop tenant too.
		assert.equal(
			(await post("/api/connectors", {
				tenantId: "conn-loop",
				name: "calc",
				kind: "mcp-http",
				url: stubMcp.url,
			})).status,
			201,
		);

		const s = await (await post("/api/sessions", { tenantId: "conn-loop" })).json();
		const out = await (
			await post(`/api/sessions/${s.id}/chat/tools`, {
				text: "use the calc connector",
				tenantId: "conn-loop",
			})
		).json();

		// The agent cannot run an external call directly: it pauses for approval.
		assert.equal(out.status, "approval_required", JSON.stringify(out));
		assert.equal(out.approval.kind, "send", "fail-closed default kind is send");

		const decided = await (
			await post(`/api/approvals/${out.approval.id}/decide?tenant=conn-loop`, {
				decision: "approved",
				by: "owner",
			})
		).json();
		assert.equal(decided.approval.status, "approved");
		assert.equal(decided.resumed.status, "completed", JSON.stringify(decided.resumed));
		// The MCP stub's 40+2=42 comes back through mcp-client into the turn.
		assert.match(decided.resumed.message.content, /42|done/);
		assert.ok(
			stubMcp.calls.some((c) => c.method === "tools/call" && c.tool === "add"),
			"the approved call must reach the MCP stub",
		);
	} finally {
		stubMcp.srv.close();
		stubKernel.close();
		server.close();
	}
});
