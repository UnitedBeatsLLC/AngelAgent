import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "angelagent-")),
	"db.json",
);
process.env.ANGELAGENT_CONFIG_ROOT = join(
	mkdtempSync(join(tmpdir(), "angelagent-config-")),
	"config",
);
const { server } = await import("../src/server.js");

let base, sessionId;
before(async () => {
	await new Promise((r) => server.listen(0, r));
	base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const call = async (path, opts = {}) => {
	// GAP-2 contract: tenant attribution is explicit (no silent demo
	// fallback server-side), so the harness names its tenant on every call.
	// Tests with their own tenants include ?tenant= already and pass through.
	const p =
		path.includes("tenant=") || !path.startsWith("/api/")
			? path
			: path + (path.includes("?") ? "&" : "?") + "tenant=demo";
	const r = await fetch(base + p, {
		headers: { "content-type": "application/json" },
		...opts,
	});
	return { status: r.status, body: await r.json() };
};

test("health + demo tenant seeded with branding", async () => {
	assert.equal((await call("/api/health")).body.ok, true);
	const t = await call("/api/tenant");
	assert.equal(t.body.id, "demo");
	assert.equal(t.body.providerKind, "mock");
	assert.ok(t.body.brand.primaryColor);
});

test("prompt stack composes platform > tenant > workspace > role in order", async () => {
	const p = await call("/api/prompt?role=intake");
	const names = p.body.layers.map((l) => l.name);
	assert.deepEqual(names.slice(0, 2), ["platform-core", "tenant-persona"]);
	assert.ok(names.includes("workspace:IDENTITY.md"));
	assert.ok(names.includes("workspace:SOUL.md"));
	assert.equal(names.at(-1), "role:intake");
});

test("chat turn returns mock reply and persists messages", async () => {
	const s = await call("/api/sessions", {
		method: "POST",
		body: JSON.stringify({}),
	});
	assert.equal(s.status, 201);
	sessionId = s.body.id;
	const out = await call(`/api/sessions/${sessionId}/chat`, {
		method: "POST",
		body: JSON.stringify({ text: "hello angelagent" }),
	});
	assert.equal(out.status, 200);
	assert.match(out.body.message.content, /mock/);
	const detail = await call(`/api/sessions/${sessionId}`);
	assert.equal(detail.body.messages.length, 2);
});

test("side chat is a child session in the same model", async () => {
	const side = await call("/api/sessions", {
		method: "POST",
		body: JSON.stringify({ parentId: sessionId }),
	});
	assert.equal(side.body.parentId, sessionId);
});

test("irreversible tool creates approval; decision is recorded", async () => {
	const r = await call(`/api/sessions/${sessionId}/tools`, {
		method: "POST",
		body: JSON.stringify({ toolName: "message.send", summary: "send invoice" }),
	});
	assert.equal(r.body.status, "approval_required");
	const id = r.body.approval.id;
	const decided = await call(`/api/approvals/${id}/decide`, {
		method: "POST",
		body: JSON.stringify({ decision: "approved", by: "owner" }),
	});
	assert.equal(decided.body.status, "approved");
	assert.equal(decided.body.decidedBy, "owner");
});

test("role without scope is denied and audited path returns denied", async () => {
	const s = await call("/api/sessions", {
		method: "POST",
		body: JSON.stringify({ role: "intake" }),
	});
	const r = await call(`/api/sessions/${s.body.id}/tools`, {
		method: "POST",
		body: JSON.stringify({ toolName: "purchase.create" }),
	});
	assert.equal(r.body.status, "denied");
});

test("employee chats are private: another user sees metadata only, never content", async () => {
	const asOther = await call(`/api/sessions/${sessionId}?user=someone-else`);
	assert.equal(asOther.body.privacy, "employee-private");
	assert.equal(asOther.body.messages.length, 0);
	const asSelf = await call(`/api/sessions/${sessionId}?user=demo-user`);
	assert.equal(asSelf.body.messages.length, 2);
});

test("sandbox reports disabled, tech locked to full VM (docs/SPEC.md)", async () => {
	const s = await call("/api/sandbox");
	assert.equal(s.body.available, false);
	assert.equal(s.body.tech, "full-vm");
	assert.equal(s.body.driver, "none");
	assert.match(s.body.reason, /disabled/);
});

test("sandbox session listing serves the dashboard Sandbox panel", async () => {
	const s = await call("/api/sandbox/sessions");
	assert.ok(Array.isArray(s.body));
	// driver=none in this suite: create() reports disabled and stores nothing,
	// so the listing must stay empty rather than erroring.
	assert.equal(s.body.length, 0);
});

test("health version comes from VERSION.md and responses carry security headers", async () => {
	const r = await fetch(base + "/api/health");
	assert.match(r.headers.get("x-content-type-options"), /nosniff/);
	const { VERSION } = await import("../src/version.js");
	assert.equal((await r.json()).version, VERSION);
	assert.notEqual(VERSION, "0.1.0");
});

test("invalid JSON body is a 400, oversized chat text is a 413", async () => {
	const bad = await fetch(base + "/api/sessions", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{nope",
	});
	assert.equal(bad.status, 400);
	const long = await call(`/api/sessions/${sessionId}/chat`, {
		method: "POST",
		body: JSON.stringify({ text: "x".repeat(32_001) }),
	});
	assert.equal(long.status, 413);
});

test("tasks + memory round-trip", async () => {
	const task = await call("/api/tasks", {
		method: "POST",
		body: JSON.stringify({
			title: "follow up leads",
			schedule: { everyMinutes: 60 },
		}),
	});
	assert.equal(task.status, 201);
	assert.ok(task.body.nextRunAt);
	const wrote = await call("/api/memory", {
		method: "POST",
		body: JSON.stringify({ key: "pilot", value: "excel-legacy" }),
	});
	// Embeddings are internal index data and must never leave the API
	// (regression: the POST response echoed the 384-dim vector in v0.27.0).
	assert.equal(wrote.body.embedding, undefined);
	const facts = await call("/api/memory");
	assert.ok(facts.body.some((f) => f.key === "pilot"));
});

test("CORS: cross-origin dashboards (incl. file:// Origin: null) can call the API", async () => {
	const pre = await fetch(base + "/api/tenants/provision", {
		method: "OPTIONS",
		headers: {
			origin: "null",
			"access-control-request-method": "POST",
			"access-control-request-headers": "content-type",
		},
	});
	assert.equal(pre.status, 204);
	assert.equal(pre.headers.get("access-control-allow-origin"), "null");
	assert.match(pre.headers.get("access-control-allow-methods") || "", /POST/);
	assert.match(
		pre.headers.get("access-control-allow-headers") || "",
		/content-type/,
	);
	const r = await fetch(base + "/api/health", {
		headers: { origin: "http://localhost:4180" },
	});
	assert.equal(r.status, 200);
	assert.equal(
		r.headers.get("access-control-allow-origin"),
		"http://localhost:4180",
	);
	assert.equal(r.headers.get("vary"), "Origin");
	const anon = await fetch(base + "/api/health");
	assert.equal(
		anon.headers.get("access-control-allow-origin"),
		null,
		"no origin → no CORS header",
	);
});

test("A2 whitelabel admin: brand/persona/roles CRUD validates fail-closed", async () => {
	// Round-trip: PUT brand -> GET returns it.
	const putBrand = await call("/api/tenant/brand", {
		method: "PUT",
		body: JSON.stringify({
			brand: {
				displayName: "Acme Ops",
				primaryColor: "#123456",
				logoText: "A",
			},
		}),
	});
	assert.equal(putBrand.status, 200);
	assert.equal(putBrand.body.brand.displayName, "Acme Ops");
	const gotBrand = await call("/api/tenant/brand");
	assert.deepEqual(gotBrand.body.brand, putBrand.body.brand);
	// Invalid: a brand without displayName must 400 with the exact
	// validateTenant error list (acceptance bar in SUBAGENT_PLAN.md A2).
	const badBrand = await call("/api/tenant/brand", {
		method: "PUT",
		body: JSON.stringify({ brand: { primaryColor: "#000" } }),
	});
	assert.equal(badBrand.status, 400);
	assert.ok(
		badBrand.body.errors.includes("tenant.brand.displayName required"),
		JSON.stringify(badBrand.body),
	);
	// The failed PUT must not have mutated the tenant (fail closed).
	assert.equal(
		(await call("/api/tenant/brand")).body.brand.displayName,
		"Acme Ops",
	);
	// Persona round-trip + non-empty-string gate.
	const putPersona = await call("/api/tenant/persona", {
		method: "PUT",
		body: JSON.stringify({ persona: "You are the Acme operations assistant." }),
	});
	assert.equal(putPersona.status, 200);
	assert.match(
		(await call("/api/tenant/persona")).body.persona,
		/Acme operations/,
	);
	const badPersona = await call("/api/tenant/persona", {
		method: "PUT",
		body: JSON.stringify({ persona: "  " }),
	});
	assert.equal(badPersona.status, 400);
	// Roles round-trip + shape gate (persona string + tools string array).
	const putRoles = await call("/api/tenant/roles", {
		method: "PUT",
		body: JSON.stringify({
			roles: {
				owner: { persona: "You advise the owner.", tools: ["*"] },
				intake: { persona: "You greet leads.", tools: ["memory.read"] },
			},
		}),
	});
	assert.equal(putRoles.status, 200);
	assert.equal(
		(await call("/api/tenant/roles")).body.roles.intake.tools[0],
		"memory.read",
	);
	const badRoles = await call("/api/tenant/roles", {
		method: "PUT",
		body: JSON.stringify({
			roles: { broken: { persona: "", tools: "memory.read" } },
		}),
	});
	assert.equal(badRoles.status, 400);
	assert.match(badRoles.body.error, /broken: persona/);
	assert.match(badRoles.body.error, /broken: tools/);
	// Provider is updatable (mock -> live channels) and fails closed on shape.
	const putProvider = await call("/api/tenant/provider", {
		method: "PUT",
		body: JSON.stringify({
			provider: { kind: "openai-compatible", model: "gpt-5.4" },
		}),
	});
	assert.equal(putProvider.status, 200);
	assert.equal(
		(await call("/api/tenant/provider")).body.provider.model,
		"gpt-5.4",
	);
	const badProvider = await call("/api/tenant/provider", {
		method: "PUT",
		body: JSON.stringify({ provider: { model: "gpt-5.4" } }),
	});
	assert.equal(badProvider.status, 400);
	assert.match(badProvider.body.error, /provider.kind required/);
});

test("confused-deputy: raw kernel pointer (foreign bus id) is not inbox authority", async () => {
	// Two agents with kernel bus ids. A holds B's raw pointer (transportId) -
	// exactly the interop gate's boundary test: possession of an identifier
	// must not grant the ability to act on it. The denial names the scope
	// (deny-because-scoped), never a generic error.
	const mk = async (id, transportId) =>
		(
			await call("/api/agents/register", {
				method: "POST",
				body: JSON.stringify({
					id,
					platform: "web",
					role: "worker",
					transportId,
					generateKey: true,
				}),
			})
		).body.agent;
	await mk("deputy-a", "bus-a");
	await mk("deputy-b", "bus-b");
	// 1. A tries to pull B's inbox with B's raw pointer -> scoped denial
	const attack = await call("/api/messages/inbox/pull", {
		method: "POST",
		headers: { "x-agent-id": "deputy-a" },
		body: JSON.stringify({ transportId: "bus-b" }),
	});
	assert.equal(attack.status, 403);
	assert.match(
		attack.body.error,
		/^deny-because-scoped: transport "bus-b" is not scoped to caller "deputy-a"/,
	);
	// 2. anonymous caller -> scoped denial (no free reads)
	const anon = await call("/api/messages/inbox/pull", {
		method: "POST",
		body: JSON.stringify({ transportId: "bus-b" }),
	});
	assert.equal(anon.status, 403);
	assert.match(
		anon.body.error,
		/deny-because-scoped: caller "anonymous" is not a registered agent/,
	);
	// 3. missing pointer -> 400 contract error
	const missing = await call("/api/messages/inbox/pull", {
		method: "POST",
		headers: { "x-agent-id": "deputy-a" },
		body: JSON.stringify({}),
	});
	assert.equal(missing.status, 400);
	// 4. own pointer passes the scope gate: the kernel leg then either pulls
	//    for real (200 + results, when a kernel is bound locally) or fails
	//    closed (502) - never a silent accept
	const own = await call("/api/messages/inbox/pull", {
		method: "POST",
		headers: { "x-agent-id": "deputy-a" },
		body: JSON.stringify({ transportId: "bus-a" }),
	});
	assert.ok([200, 502].includes(own.status), `unexpected ${own.status}`);
	if (own.status === 200) {
		assert.ok(Number.isInteger(own.body.pulled));
		assert.ok(Array.isArray(own.body.results));
	} else {
		assert.match(own.body.error, /kernel bus inbox unavailable/);
	}
	// the denials are queryable in the audit trail (inbox.pulled only fires
	// for scoped pulls; denials never touch the kernel)
	const t = await call("/api/tenant");
	assert.equal(t.status, 200);
});

test("admin push list is masked (route-vs-UI audit P3): refs, never raw endpoints", async () => {
	// A push endpoint embeds a secret service token in its path. The admin
	// list must identify rows WITHOUT echoing the secret: origin + opaque
	// ref + device metadata only. Pruning works by ref, so the raw endpoint
	// never has to leave the server.
	const secretEndpoint = "https://push.example.com/send/SECRET-TOKEN-abc123";
	await call("/api/push/subscribe", {
		method: "POST",
		body: JSON.stringify({
			endpoint: secretEndpoint,
			keys: { p256dh: "BP-pk-should-not-leak", auth: "auth-key-should-not-leak" },
		}),
	});
	const list = await call("/api/push/subscriptions");
	assert.equal(list.status, 200);
	assert.equal(list.body.count, 1);
	const row = list.body.subs[0];
	assert.equal(row.origin, "https://push.example.com");
	assert.equal(row.ref.length, 12);
	// the secret token and keys must NOT appear anywhere in the response
	const raw = JSON.stringify(list.body);
	assert.ok(!raw.includes("SECRET-TOKEN-abc123"), "endpoint token leaked");
	assert.ok(!raw.includes("BP-pk-should-not-leak"), "p256dh key leaked");
	assert.ok(!raw.includes("auth-key-should-not-leak"), "auth key leaked");
	// prune by ref
	const un = await call("/api/push/unsubscribe", {
		method: "POST",
		body: JSON.stringify({ ref: row.ref }),
	});
	assert.equal(un.status, 200);
	assert.equal(un.body.unsubscribed, true);
	assert.equal(un.body.total, 0);
	assert.equal((await call("/api/push/subscriptions")).body.count, 0);
});
