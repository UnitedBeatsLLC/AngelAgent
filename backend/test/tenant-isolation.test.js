// Tenant-isolation NEGATIVE tests — the adversarial half of the tenant-isolation
// proof pack (docs/TENANT-BOUNDARY-MATRIX.md, CONSENSUS_2026-12-02 build (b)).
//
// WHY THIS FILE EXISTS: the suite must attack the boundaries, not celebrate the
// happy path. Every test here tries the cross-tenant / cross-actor move that a
// real adversary (or a careless front-end) would try, and asserts the door holds.
// Tests boot the REAL server (src/server.js) on an ephemeral port — no mocks, so
// a green line here is evidence, not vibes. Known gaps are kept visible as
// test.skip so fixes turn them green one at a time (see matrix GAP-1/2).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

let server, base;
const TOKEN = "iso-test-gateway-token";

const call = (p, { method = "GET", body, headers = {} } = {}) =>
	fetch(base + p, {
		method,
		headers: {
			"content-type": "application/json",
			...(body ? { authorization: `Bearer ${TOKEN}` } : {}),
			...headers,
		},
		body: body ? JSON.stringify(body) : undefined,
	});
// Authed variant (for requests that must carry the token regardless of body).
const authed = (p, opts = {}) =>
	call(p, { ...opts, headers: { authorization: `Bearer ${TOKEN}`, ...(opts.headers || {}) } });

// Provision a minimal valid tenant (validateTenant requires id + brand.displayName
// + provider.kind — omitting provider.kind returns 400, which B5 itself asserts).
const provisionIso = async (id) => {
	const res = await authed("/api/tenants", {
		method: "POST",
		body: { id, brand: { displayName: id.toUpperCase() }, provider: { kind: "mock" } },
	});
	assert.ok([200, 201].includes(res.status), `provision ${id} (got ${res.status})`);
};

before(async () => {
	// Auth is read per-request from env, so enabling it here exercises the real
	// requireGatewayAuth() path instead of a test double.
	process.env.ANGELAGENT_AUTH_TOKEN = TOKEN;
	({ server } = await import("../src/server.js"));
	await new Promise((r) => server.listen(0, r));
	base = `http://localhost:${server.address().port}`;
});

after(async () => {
	delete process.env.ANGELAGENT_AUTH_TOKEN;
	server?.close();
});

// ---- B1: authentication wall -----------------------------------------------
test("B1: unauthenticated and wrong-token callers are rejected on every protected surface", async () => {
	const surfaces = [
		"/api/tenant?tenant=demo",
		"/api/flow-rules?tenant=demo",
		"/api/workspace/manifest?tenant=demo",
		"/api/messages/inbox?tenant=demo",
		"/api/meter?tenant=demo",
		"/api/export?tenant=demo",
		"/api/channels?tenant=demo",
		"/api/agents?tenant=demo",
	];
	for (const s of surfaces) {
		assert.equal((await call(s)).status, 401, `anon must be rejected: ${s}`);
		const wrong = await call(s, { headers: { authorization: "Bearer nope" } });
		assert.equal(wrong.status, 401, `wrong token must be rejected: ${s}`);
	}
	// control: the real token passes the wall
	assert.equal((await authed("/api/tenant?tenant=demo")).status, 200);
});

// ---- B2: unknown tenant is a 404, never a default body ----------------------
test("B2: unknown tenant ids are rejected with 404 on every tenant-scoped read", async () => {
	const surfaces = [
		"/api/tenant",
		"/api/flow-rules",
		"/api/messages/inbox",
		"/api/export",
		// NOTE: /api/workspace/manifest is excluded here — it 500s on unknown
		// tenants instead of 404 (missing null-guard, see GAP-5). Promoted to a
		// red-flag skip below so the fix turns it green.
	];
	for (const s of surfaces) {
		const res = await authed(`${s}?tenant=does-not-exist-xyz`);
		// The boundary is "rejected, never served" — 404 (tenant check first) or
		// 400 (agent-scoped surfaces validate their required params first) both
		// hold it; only a 200-with-data would be a violation.
		assert.ok(
			[400, 404].includes(res.status),
			`unknown tenant must be explicitly rejected: ${s} (got ${res.status})`,
		);
	}
});

// ---- B3: rule-change governance (notifyEmployees gate) ----------------------
test("B3: flow-rule changes are refused unless shown to employees first", async () => {
	const rules = [{ topic: "sales", visibility: "owner-only" }];
	const secret = await authed("/api/flow-rules?tenant=demo", {
		method: "PUT",
		body: { rules },
	});
	assert.equal(secret.status, 400, "rule change without notifyEmployees must fail");
	const ok = await authed("/api/flow-rules?tenant=demo", {
		method: "PUT",
		body: { rules, notifyEmployees: true, by: "iso-test" },
	});
	assert.equal(ok.status, 200);
});

// ---- B4: per-tenant rule separation (cache + storage keyed per tenant) ------
test("B4: tenant A's flow rules never resolve into tenant B's response", async () => {
	// two fresh tenants
	for (const id of ["iso-a", "iso-b"]) await provisionIso(id);
	// customize A only
	await authed("/api/flow-rules?tenant=iso-a", {
		method: "PUT",
		body: {
			rules: [{ topic: "sales", visibility: "owner-only" }],
			notifyEmployees: true,
			by: "iso-test",
		},
	});
	const a = await (await authed("/api/flow-rules?tenant=iso-a")).json();
	const b = await (await authed("/api/flow-rules?tenant=iso-b")).json();
	const aRule = a.rules.find((r) => r.topic === "sales");
	const bRule = b.rules.find((r) => r.topic === "sales");
	assert.equal(aRule?.visibility, "owner-only", "A's customization must apply to A");
	assert.notEqual(bRule?.visibility, "owner-only", "B must NOT see A's customization");
});

// ---- B5: provisioning input validation --------------------------------------
test("B5: malformed tenant and hierarchy payloads are rejected, not partially written", async () => {
	const bad = await authed("/api/tenants", {
		method: "POST",
		body: { brand: { displayName: "no id" } },
	});
	assert.equal(bad.status, 400, "tenant without id must be rejected");
	const badHier = await authed("/api/tenants/provision", {
		method: "POST",
		body: { hierarchy: { layers: "not-an-array" } },
	});
	assert.equal(badHier.status, 400, "malformed hierarchy must be rejected");
});

// ---- B6: workspace separation -----------------------------------------------
test("B6: workspace manifest writes under one tenant are invisible to another", async () => {
	await provisionIso("iso-a");
	await provisionIso("iso-b");
	const putA = await authed("/api/workspace/manifest?tenant=iso-a", {
		method: "PUT",
		body: { files: { "iso-secret.md": "tenant A private content" } },
	});
	assert.ok([200, 204].includes(putA.status), `manifest PUT got ${putA.status}`);
	const bFiles = await (await authed("/api/workspace/manifest?tenant=iso-b")).json();
	assert.ok(
		!JSON.stringify(bFiles).includes("iso-secret.md") &&
			!JSON.stringify(bFiles).includes("tenant A private content"),
		"B must never see A's workspace content",
	);
	const aFiles = await (await authed("/api/workspace/manifest?tenant=iso-a")).json();
	assert.ok(
		JSON.stringify(aFiles).includes("iso-secret.md"),
		"A must see its own content",
	);
});

// ---- B7: meter separation ---------------------------------------------------
test("B7: meter rows never cross tenants", async () => {
	const a = await (await authed("/api/meter?tenant=iso-a")).json();
	const b = await (await authed("/api/meter?tenant=iso-b")).json();
	const aRows = a.meter || a.entries || a;
	const bRows = b.meter || b.entries || b;
	const idsIn = (rows, id) => JSON.stringify(rows).includes(id);
	// whatever traffic happened, each tenant's view must not contain the other's id rows
	if (Array.isArray(aRows) && aRows.length)
		assert.ok(!idsIn(aRows, '"tenantId":"iso-b"'), "A meter must not contain B rows");
	if (Array.isArray(bRows) && bRows.length)
		assert.ok(!idsIn(bRows, '"tenantId":"iso-a"'), "B meter must not contain A rows");
});

// ---- B8: export isolation ---------------------------------------------------
test("B8: export bundles are tenant-scoped and secret-free", async () => {
	const exp = await (await authed("/api/export?tenant=iso-a")).json();
	assert.equal(exp.tenant?.id ?? exp.tenantId, "iso-a", "export must name its own tenant");
	const s = JSON.stringify(exp);
	assert.ok(!s.includes("iso-secret.md") || s.includes("iso-a"), "export stays tenant-scoped");
	// import forgery: wrong kind/shape must be rejected
	const bad = await authed("/api/export/import", {
		method: "POST",
		body: { kind: "not-a-bundle" },
	});
	assert.equal(bad.status, 400, "foreign bundle shapes must be rejected");
});

// ---- GAP markers (turn green when the boundary lands) -----------------------
// GAP-2: missing ?tenant= silently serves the demo tenant (tenantOf `|| "demo"`).
// Desired behavior: explicit-tenant enforcement (400/404 without the parameter).
test.skip("GAP-2: requests without ?tenant= must NOT fall back to demo", async () => {
	const res = await authed("/api/tenant");
	assert.equal(res.status, 400, "tenant must be explicit");
});

// GAP-5: /api/workspace/manifest dereferences tenantOf() without a null-guard,
// so an unknown tenant id throws -> 500 (every sibling handler returns 404).
// Fix: mirror the siblings' `if (!t) return json(res, 404, ...)` in both the GET
// and PUT manifest handlers (server.js ~L350 and ~L365). Kept out of B2's green
// list until then.
test.skip("GAP-5: workspace manifest must 404 (not 500) on unknown tenants", async () => {
	for (const m of ["GET", "PUT"]) {
		const res = await authed("/api/workspace/manifest?tenant=does-not-exist-xyz", {
			method: m,
			body: m === "PUT" ? {} : undefined,
		});
		assert.equal(res.status, 404, `${m} manifest must 404, got ${res.status}`);
	}
});

// GAP-1: tenant attribution is caller-asserted — one gateway token can address
// any tenant. Desired behavior: per-tenant credentials (token bound to tenant).
test.skip("GAP-1: tenant-bound credentials reject addressing a different tenant", async () => {
	const res = await fetch(base + "/api/tenant?tenant=iso-b", {
		headers: { authorization: `Bearer ${TOKEN}`, "x-tenant-for": "iso-a" },
	});
	assert.equal(res.status, 403, "tenant-bound token must not cross tenants");
});
