// MCP client tests (plan A9): stdio + streamable-HTTP transports against stub
// servers. The stubs are real JSON-RPC conversations (NDJSON over pipes / HTTP
// POST), so framing bugs surface here instead of in production.
import test from "node:test";
import assert from "node:assert/strict";
import { McpClient, clientForConnector, probeMcp } from "../src/mcp-client.js";
import { validateConnector, normalizeConnector } from "../src/connectors.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Stub MCP stdio server: speaks NDJSON JSON-RPC with cursor-paginated tools.
const dir = mkdtempSync(join(tmpdir(), "angelagent-mcp-"));
const stubPath = join(dir, "mcp-stub.mjs");
writeFileSync(
	stubPath,
	`import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') reply(msg.id, { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'stub-mcp', version: '1' } });
  else if (msg.method === 'notifications/initialized') { /* notification: no reply */ }
  else if (msg.method === 'tools/list') reply(msg.id, msg.params?.cursor ? { tools: [{ name: 'multiply', description: 'Multiply', inputSchema: { type: 'object' } }] } : { tools: [{ name: 'add', description: 'Add', inputSchema: { type: 'object' } }], nextCursor: 'p2' });
  else if (msg.method === 'tools/call') reply(msg.id, { content: [{ type: 'text', text: String((msg.params.arguments?.a ?? 0) + (msg.params.arguments?.b ?? 0)) }] });
  else reply(msg.id, { error: { code: -32601, message: 'unknown method ' + msg.method } });
});`,
);

test("mcp client: stdio handshake, paginated tools/list, tools/call", async () => {
	const client = new McpClient({ command: process.execPath, args: [stubPath] });
	const init = await client.connect();
	assert.equal(init.serverInfo?.name, "stub-mcp");
	assert.equal(init.protocolVersion, "2025-03-26");
	// Pagination must be followed to exhaustion (two pages in the stub).
	const tools = await client.listTools();
	assert.deepEqual(
		tools.map((t) => t.name),
		["add", "multiply"],
	);
	const result = await client.callTool("add", { a: 40, b: 2 });
	assert.match(result.content[0].text, /42/);
	client.close();
});

test("mcp client: HTTP transport speaks plain-JSON JSON-RPC", async () => {
	const { createServer } = await import("node:http");
	const calls = [];
	const srv = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			const msg = JSON.parse(body);
			calls.push(msg.method);
			let result = null;
			if (msg.method === "initialize")
				result = {
					protocolVersion: "2025-03-26",
					capabilities: { tools: {} },
					serverInfo: { name: "http-stub", version: "2" },
				};
			else if (msg.method === "tools/list")
				result = { tools: [{ name: "ping", inputSchema: { type: "object" } }] };
			else if (msg.method === "tools/call")
				result = { content: [{ type: "text", text: "pong" }] };
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
		});
	});
	await new Promise((r) => srv.listen(0, r));
	const client = new McpClient({
		url: `http://127.0.0.1:${srv.address().port}/mcp`,
	});
	await client.connect();
	const tools = await client.listTools();
	assert.equal(tools[0].name, "ping");
	assert.equal((await client.callTool("ping")).content[0].text, "pong");
	// The handshake notification travels over HTTP too (spec: initialized is a
	// notification, not a request — no response, but it is still sent).
	assert.deepEqual(calls, [
		"initialize",
		"notifications/initialized",
		"tools/list",
		"tools/call",
	]);
	client.close();
	srv.close();
});

test("mcp client: streamable-HTTP SSE frames resolve the matching id", async () => {
	const { createServer } = await import("node:http");
	const srv = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			const msg = JSON.parse(body);
			res.writeHead(200, { "content-type": "text/event-stream" });
			// A decoy frame first (different id) then ours: id matching is the contract.
			res.write(
				`data: ${JSON.stringify({ jsonrpc: "2.0", id: 9999, result: { tools: [] } })}\n\n`,
			);
			res.end(
				`data: ${JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: "2025-03-26",
						capabilities: { tools: {} },
						serverInfo: { name: "sse-stub", version: "3" },
					},
				})}\n\n`,
			);
		});
	});
	await new Promise((r) => srv.listen(0, r));
	const client = new McpClient({
		url: `http://127.0.0.1:${srv.address().port}/sse`,
	});
	const init = await client.connect();
	assert.equal(init.serverInfo?.name, "sse-stub");
	client.close();
	srv.close();
});

test("mcp probe never throws and reports honest failure", async () => {
	// Dead command: probeMcp degrades to { ok: false, error }.
	const dead = await probeMcp({
		kind: "mcp-stdio",
		command: "definitely-not-a-real-mcp-server",
	});
	assert.equal(dead.ok, false);
	assert.ok(dead.error);
	// Live stub: probe reports server + tools.
	const live = await probeMcp({
		kind: "mcp-stdio",
		command: process.execPath,
		args: [stubPath],
	});
	assert.equal(live.ok, true);
	assert.equal(live.server, "stub-mcp");
	assert.equal(live.toolCount, 2);
	assert.ok(live.tools.includes("add"));
});

test("mcp client: timeouts reject instead of wedging", async () => {
	const silent = join(dir, "silent.mjs");
	writeFileSync(
		silent,
		`import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', () => { /* never respond */ });`,
	);
	const client = new McpClient({
		command: process.execPath,
		args: [silent],
		timeoutMs: 300,
	});
	await assert.rejects(() => client.connect(), /timed out/);
	client.close();
});

test("connector registry: mcp-stdio shape validation and normalization", async () => {
	// stdio connectors need a spawnable command; args must be strings.
	assert.ok(
		validateConnector({ name: "srv", kind: "mcp-stdio" }).some((e) =>
			e.includes("command required"),
		),
	);
	assert.ok(
		validateConnector({
			name: "srv",
			kind: "mcp-stdio",
			command: "node",
			args: ["ok", 7],
		}).some((e) => e.includes("args must be")),
	);
	// Command with shell metacharacters is rejected (registry entries are data,
	// spawned directly — a substitution pattern must never pass validation).
	assert.ok(
		validateConnector({
			name: "srv",
			kind: "mcp-stdio",
			command: "node $(whoami)",
		}).some((e) => e.includes("command required")),
	);
	// Valid stdio connector normalizes with command + args carried through.
	const norm = normalizeConnector("demo", {
		name: "srv",
		kind: "mcp-stdio",
		command: "node",
		args: ["server.js", "--port", "1234"],
	});
	assert.equal(norm.command, "node");
	assert.deepEqual(norm.args, ["server.js", "--port", "1234"]);
	assert.equal(norm.url, null);
	// HTTP connectors still require a URL, and the secret scan still bites.
	assert.ok(validateConnector({ name: "web", url: "not-a-url" }).length > 0);
	assert.ok(
		validateConnector({
			name: "web",
			url: "http://x.test",
			apiKey: "sneaky",
		}).some((e) => e.includes("secret field")),
	);
	// clientForConnector picks the transport from the record shape.
	assert.equal(
		clientForConnector({ kind: "mcp-stdio", command: "node" }).command,
		"node",
	);
	assert.equal(
		clientForConnector({ url: "http://x.test" }).url,
		"http://x.test",
	);
});
