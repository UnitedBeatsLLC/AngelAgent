// council-routing.test.js - regression pack for the 2026-12-08 live council
// defect: production /api/council returned models:[None], every answer
// ok=false "kernel 404", synthesis EMPTY - a dead council wearing the "1
// models, 0 tokens" success label. Root causes: discovery probed only
// ${kernel.baseUrl}/v1/models (404) and fell back to [kernel.model] which was
// undefined; answers went through KernelClient /v1/messages (404) instead of
// the tenant's actual provider. This pack pins the fixed contract:
//   A. discovery chains to the provider catalog (slash-y ids survive - the old
//      !id.includes("/") filter gutted them), roster sliced to 3, answers come
//      back per-model with usage summed into the result.
//   B. an all-failed council THROWS 502 (never an empty synthesis).
//   C. a council with no model source at all THROWS 502 honestly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-council-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	// Determinism: the roster fallback chain consults these envs - clear them
	// so the tests exercise only what the TENANT carries.
	delete process.env.ANGELAGENT_KERNEL_URL;
	delete process.env.ANGELAGENT_KERNEL_MODEL;
	delete process.env.PROXYGW_BASE_URL;
	delete process.env.PROXYGW_MODEL;
	const { server, store } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: {
				authorization: `Bearer ${TOKEN}`,
				"content-type": "application/json",
				...(o.headers || {}),
			},
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return {
		request,
		store,
		dir,
		close: () =>
			new Promise((r) =>
				server.close(() => {
					try {
						fs.rmSync(dir, { recursive: true, force: true });
					} catch {}
					r();
				}),
			),
	};
}

// OpenAI-shaped provider stub: a catalog with a namespaced id + a completions
// endpoint that echoes the model it was asked for and reports usage.
function startStub() {
	const calls = [];
	const stub = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			if (req.url === "/v1/models") {
				res.writeHead(200, { "content-type": "application/json" });
				return res.end(
					JSON.stringify({
						object: "list",
						data: [
							{ id: "alpha" },
							{ id: "org/beta" },
							{ id: "gamma" },
							{ id: "delta" },
						],
					}),
				);
			}
			if (req.url === "/v1/chat/completions") {
				const b = raw ? JSON.parse(raw) : {};
				calls.push(b.model);
				res.writeHead(200, { "content-type": "application/json" });
				return res.end(
					JSON.stringify({
						choices: [{ message: { content: `answer from ${b.model}` } }],
						usage: { prompt_tokens: 5, completion_tokens: 7 },
					}),
				);
			}
			res.writeHead(404);
			res.end();
		});
	});
	return new Promise((r) =>
		stub.listen(0, () => r({ stub, calls, url: `http://localhost:${stub.address().port}` })),
	);
}

test("A: catalog discovery (slash ids survive) + per-model answers via the provider + usage summed", async (t) => {
	const app = await boot();
	const { stub, url } = await startStub();
	t.after(async () => {
		stub.close();
		await app.close();
	});
	const { request } = app;
	const prov = await request("/api/tenants", {
		method: "POST",
		body: JSON.stringify({
			id: "lit-1",
			brand: { displayName: "Lit" },
			provider: { kind: "openai-compatible", baseUrl: url + "/v1", apiKey: "k", model: "fallback-model" },
		}),
	});
	assert.ok([200, 201].includes(prov.status), `provision (got ${prov.status})`);
	const out = await request("/api/council", {
		method: "POST",
		body: JSON.stringify({ tenantId: "lit-1", prompt: "What is 2+2?" }),
	});
	assert.equal(out.status, 200);
	// Roster: first 3 unique catalog ids, namespaced id INCLUDED.
	assert.deepEqual(out.body.models, ["alpha", "org/beta", "gamma"]);
	assert.equal(out.body.answers.length, 3);
	assert.ok(out.body.answers.every((a) => a.ok), JSON.stringify(out.body.answers));
	for (const a of out.body.answers)
		assert.match(a.text, new RegExp(`answer from ${a.model.replace("/", "\\/")}`));
	// Usage: 3 answers x (5 in / 7 out) - the old defect reported 0/0.
	assert.equal(out.body.usage.inputTokens, 15);
	assert.equal(out.body.usage.outputTokens, 21);
	assert.ok(out.body.synthesis.length > 0);
});

test("B: all-failed council THROWS 502 (no silently empty synthesis)", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	store.putTenant({
		id: "dead-1",
		name: "Dead",
		description: "",
		members: [],
		flowRules: [],
		pinnedFlows: [],
		provider: { kind: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: "m" },
	});
	const out = await request("/api/council", {
		method: "POST",
		body: JSON.stringify({ tenantId: "dead-1", prompt: "q", models: ["m1", "m2"] }),
	});
	assert.equal(out.status, 502);
	assert.match(out.body.error, /all council models failed/);
	assert.match(out.body.error, /m1/);
	assert.match(out.body.error, /m2/);
});

test("C: a council with no WORKING model source THROWS 502 honestly", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;
	store.putTenant({
		id: "empty-1",
		name: "Empty",
		description: "",
		members: [],
		flowRules: [],
		pinnedFlows: [],
		// kernel-kind with a dead base and no model: either honest failure may
		// fire - the roster-fallback may find KernelClient's constructor-default
		// model ("muse-spark-1.3-contributor", observed live in this suite) and
		// then fail all answers, or the roster may be empty outright. The pinned
		// contract is the one that killed the production defect: a dead council is
		// a 502 with a real error, NEVER a 200 whose empty synthesis wears the
		// "N models" success label.
		provider: { kind: "kernel", baseUrl: "http://127.0.0.1:1" },
	});
	const out = await request("/api/council", {
		method: "POST",
		body: JSON.stringify({ tenantId: "empty-1", prompt: "q" }),
	});
	assert.equal(out.status, 502);
	assert.match(out.body.error, /no council models available|all council models failed/);
	assert.equal(out.body.synthesis, undefined);
});
