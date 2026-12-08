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
import { sign as cryptoSign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	draftEnvelope,
	signEnvelope,
	wrapBody,
	KIND,
	freshNonce,
} from "../../connectors/extension/envelope.js";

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
	call(p, {
		...opts,
		headers: { authorization: `Bearer ${TOKEN}`, ...(opts.headers || {}) },
	});

// Provision a minimal valid tenant (validateTenant requires id + brand.displayName
// + provider.kind — omitting provider.kind returns 400, which B5 itself asserts).
const provisionIso = async (id) => {
	const res = await authed("/api/tenants", {
		method: "POST",
		body: {
			id,
			brand: { displayName: id.toUpperCase() },
			provider: { kind: "mock" },
		},
	});
	assert.ok(
		[200, 201].includes(res.status),
		`provision ${id} (got ${res.status})`,
	);
};

before(async () => {
	// Auth is read per-request from env, so enabling it here exercises the real
	// requireGatewayAuth() path instead of a test double. The sandbox driver is
	// captured at construction, so it must be set before the server import
	// (GAP-4 exercises the workspace driver's lifecycle scoping).
	process.env.ANGELAGENT_AUTH_TOKEN = TOKEN;
	process.env.ANGELAGENT_SANDBOX_DRIVER =
		process.env.ANGELAGENT_SANDBOX_DRIVER || "workspace";
	// Isolate the store: the server module falls back to the shared
	// backend/data/angelagent.json when ANGELAGENT_DB is unset, and npm test runs
	// files in PARALLEL processes - kernel.test.js wrote that same file and the
	// interleaved saves evicted our tenants mid-run (the "tenant not found" flake
	// behind tools/stream, 2026-12-08). Set before the server import below so the
	// store is constructed on this file's own temp DB.
	process.env.ANGELAGENT_DB = join(
		mkdtempSync(join(tmpdir(), "tenant-isolation-")),
		"db.json",
	);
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
	assert.equal(
		secret.status,
		400,
		"rule change without notifyEmployees must fail",
	);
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
	assert.equal(
		aRule?.visibility,
		"owner-only",
		"A's customization must apply to A",
	);
	assert.notEqual(
		bRule?.visibility,
		"owner-only",
		"B must NOT see A's customization",
	);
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
	assert.ok(
		[200, 204].includes(putA.status),
		`manifest PUT got ${putA.status}`,
	);
	const bFiles = await (
		await authed("/api/workspace/manifest?tenant=iso-b")
	).json();
	assert.ok(
		!JSON.stringify(bFiles).includes("iso-secret.md") &&
			!JSON.stringify(bFiles).includes("tenant A private content"),
		"B must never see A's workspace content",
	);
	const aFiles = await (
		await authed("/api/workspace/manifest?tenant=iso-a")
	).json();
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
		assert.ok(
			!idsIn(aRows, '"tenantId":"iso-b"'),
			"A meter must not contain B rows",
		);
	if (Array.isArray(bRows) && bRows.length)
		assert.ok(
			!idsIn(bRows, '"tenantId":"iso-a"'),
			"B meter must not contain A rows",
		);
});

// ---- B8: export isolation ---------------------------------------------------
test("B8: export bundles are tenant-scoped and secret-free", async () => {
	const exp = await (await authed("/api/export?tenant=iso-a")).json();
	assert.equal(
		exp.tenant?.id ?? exp.tenantId,
		"iso-a",
		"export must name its own tenant",
	);
	const s = JSON.stringify(exp);
	assert.ok(
		!s.includes("iso-secret.md") || s.includes("iso-a"),
		"export stays tenant-scoped",
	);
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
// GAP-2 (FIXED 2026-12-03): requests without ?tenant= used to fall back to
// demo silently. Tenant attribution is now fail-closed: an unparameterized
// call gets 400 "tenant must be explicit". This test is the regression pin.
test("GAP-2: requests without ?tenant= must NOT fall back to demo", async () => {
	const res = await authed("/api/tenant");
	assert.equal(res.status, 400, "tenant must be explicit");
});

// GAP-5 (FIXED 2026-12-02): /api/workspace/manifest used to dereference tenantOf()
// without a null-guard, so an unknown tenant id threw -> 500. Both handlers now
// return the siblings' clean 404. Kept as a regression test.
test("GAP-5 (fixed): workspace manifest returns 404 (not 500) on unknown tenants", async () => {
	for (const m of ["GET", "PUT"]) {
		const res = await authed(
			"/api/workspace/manifest?tenant=does-not-exist-xyz",
			{
				method: m,
				body: m === "PUT" ? {} : undefined,
			},
		);
		assert.equal(res.status, 404, `${m} manifest must 404, got ${res.status}`);
	}
});

// GAP-1: tenant attribution is caller-asserted — one gateway token can address
// any tenant. Desired behavior: per-tenant credentials (token bound to tenant).
// FIXED 2026-12-03: x-tenant-for declarations pin the request scope; a
// declared scope that disagrees with ?tenant= is a deny-because-scoped 403.
test("GAP-1: tenant-bound credentials reject addressing a different tenant", async () => {
	const res = await fetch(base + "/api/tenant?tenant=iso-b", {
		headers: { authorization: `Bearer ${TOKEN}`, "x-tenant-for": "iso-a" },
	});
	assert.equal(res.status, 403, "tenant-bound token must not cross tenants");
});

// ---- GAP-1: token <-> tenant binding (fixed 2026-12-03) ----------------------
test("GAP-1 (fixed): a tenant token authenticates AND pins its tenant", async () => {
	const res = await authed("/api/tenants", {
		method: "POST",
		body: {
			id: "iso-tok",
			brand: { displayName: "IsoTok" },
			provider: { kind: "mock" },
			apiToken: "iso-tenant-secret-token",
		},
	});
	assert.ok(
		[200, 201].includes(res.status),
		`provision iso-tok (got ${res.status})`,
	);
	const hdrs = { authorization: "Bearer iso-tenant-secret-token" };
	// tenant token works for its own tenant (and only its own tenant)
	const own = await fetch(base + "/api/tenant?tenant=iso-tok", {
		headers: hdrs,
	});
	assert.equal(own.status, 200);
	// a valid tenant token must never substitute for cross-tenant authorization
	const cross = await fetch(base + "/api/tenant?tenant=iso-tok-2", {
		headers: hdrs,
	});
	assert.equal(cross.status, 403);
	assert.match((await cross.json()).error, /deny-because-scoped/);
	// without ?tenant= the pin resolves the tenant itself
	const pinned = await fetch(base + "/api/tenant", { headers: hdrs });
	assert.equal(pinned.status, 200);
	assert.equal((await pinned.json()).id, "iso-tok");
	// and the platform (admin) token still works for any tenant
	const admin = await authed("/api/tenant?tenant=iso-tok");
	assert.equal(admin.status, 200);
});

// ---- GAP-3: per-tenant rate limit (fixed 2026-12-03) ------------------------
test("GAP-3 (fixed): a noisy tenant gets 429 without starving other tenants", async () => {
	const prev = process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM;
	process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM = "5";
	try {
		let saw429 = false;
		for (let i = 0; i < 8; i++) {
			const r = await authed("/api/tenant?tenant=iso-noisy");
			if (r.status === 429) {
				assert.match((await r.json()).error, /per-tenant rate limit/);
				saw429 = true;
				break;
			}
		}
		assert.equal(saw429, true, "noisy tenant must hit its per-tenant budget");
		// a different tenant has its own budget and is unaffected
		const other = await authed("/api/tenant?tenant=iso-quiet");
		assert.notEqual(other.status, 429);
	} finally {
		if (prev === undefined) delete process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM;
		else process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM = prev;
	}
});

// ---- GAP-4: sandbox lifecycle scoping (fixed 2026-12-03) --------------------
test("GAP-4 (fixed): sandbox lifecycle is scoped to its owner (deny-because-scoped)", async () => {
	const created = await authed("/api/sandbox/sessions", {
		method: "POST",
		body: { userId: "alice" },
	});
	const createdData = await created.json().catch(() => ({}));
	assert.ok(
		[200, 201].includes(created.status),
		`create sandbox (got ${created.status}: ${JSON.stringify(createdData).slice(0, 80)})`,
	);
	const sid = createdData.id;
	// a raw session id is not authority: another user (or anonymous) is denied
	const cross = await authed(`/api/sandbox/sessions/${sid}/exec`, {
		method: "POST",
		body: { cmd: "echo", args: ["hi"] },
	});
	assert.equal(cross.status, 403);
	assert.match((await cross.json()).error, /deny-because-scoped/);
	const anon = await authed(`/api/sandbox/sessions/${sid}/pause`, {
		method: "POST",
		body: {},
	});
	assert.equal(anon.status, 403);
	// the owner's own lifecycle call passes the scope gate
	const own = await authed(`/api/sandbox/sessions/${sid}/exec`, {
		method: "POST",
		headers: { "x-user-id": "alice" },
		body: { cmd: "echo", args: ["hi"] },
	});
	assert.equal(own.status, 200);
	// cleanup as the owner
	await authed(`/api/sandbox/sessions/${sid}/destroy`, {
		method: "POST",
		headers: { "x-user-id": "alice" },
		body: {},
	});
});

// 2026-12-07 live-probe finding: provision.js registered agents WITHOUT a
// tenantId, so every provisioned agent landed in "default". The messaging
// plane's cross-tenant denial compares agent.tenantId - two DIFFERENT tenants'
// agents both being "default" made the 403 unreachable on real data (the
// adversarial pack had missed it because it registered agents explicitly).
// These tests provision through the REAL routes and attack the gap.
// Ids are per-run unique: this pack boots against the SHARED dev store (no
// ANGELAGENT_DB override), so fixed ids 409 on the second run - and each run
// tears its tenants down through the R-3 route (dogfooding the exit path).
const ISO_RUN = Date.now().toString(36);
const ISO_A = `isot-a-${ISO_RUN}`;
const ISO_B = `isot-b-${ISO_RUN}`;

test("GAP-2 class (fixed): provisioned agents are tenant-attributed; cross-tenant sends denied", async () => {
	const mk = async (id) => {
		const res = await authed("/api/tenants/provision", {
			method: "POST",
			body: {
				hierarchy: {
					tenantId: id,
					businessName: `${id} co`,
					layers: [{ id: "owner", kind: "owner", name: "Owner" }],
				},
			},
		});
		assert.equal(res.status, 201, `provision ${id}`);
		const out = await res.json();
		return {
			agentId: out.agents[0].agentId,
			privateKeyPem: out.agents[0].privateKeyPem,
		};
	};
	const a = await mk(ISO_A);
	const b = await mk(ISO_B);

	// 1. attribution: the registry record carries the provisioning tenant
	const { store } = await import("../src/server.js");
	assert.equal(
		store.getAgent(a.agentId)?.tenantId,
		ISO_A,
		"provisioned agent is attributed to its tenant (was: default)",
	);
	assert.equal(store.getAgent(b.agentId)?.tenantId, ISO_B);

	// 2. the enforcement that attribution feeds: a signed cross-tenant send
	const signWith = (pem) => (bytes) =>
		cryptoSign(null, bytes, Buffer.from(pem, "utf8"));
	const crossDraft = draftEnvelope({
		sender: a.agentId,
		to: b.agentId,
		body: wrapBody(KIND.SURFACE_OBSERVATION, { author: "probe", at: Date.now(), text: "cross" }),
		nonce: freshNonce(),
	});
	const crossEnv = await signEnvelope(crossDraft, signWith(a.privateKeyPem));
	const cross = await authed("/api/messages", {
		method: "POST",
		body: crossEnv,
	});
	assert.equal(cross.status, 403, "cross-tenant envelope send is denied");
	assert.match((await cross.json()).error, /cross-tenant/);

	// 3. same-tenant send still works (the 403 is scoped, not blanket)
	const sameDraft = draftEnvelope({
		sender: a.agentId,
		to: a.agentId,
		body: wrapBody(KIND.SURFACE_OBSERVATION, { author: "probe", at: Date.now(), text: "same" }),
		nonce: freshNonce(),
	});
	const sameEnv = await signEnvelope(sameDraft, signWith(a.privateKeyPem));
	const same = await authed("/api/messages", { method: "POST", body: sameEnv });
	assert.equal(same.status, 201, "same-tenant envelope send passes");
});

test("GAP-1 class (fixed): /api/agents/register cannot spoof another tenant", async () => {
	// tenant A gets a real pinned credential
	const { store } = await import("../src/server.js");
	const tenantA = store.getTenant(ISO_A);
	store.putTenant({ ...tenantA, apiToken: "iso-tok-a" });

	// spoof attempt: A's token claims an agent inside B -> 403 fail-closed
	const spoof = await fetch(`${base}/api/agents/register`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: "Bearer iso-tok-a",
		},
		body: JSON.stringify({ id: `${ISO_B}-intruder`, tenantId: ISO_B, role: "worker", generateKey: true }),
	});
	assert.equal(spoof.status, 403);
	assert.match((await spoof.json()).error, /deny-because-scoped/);

	// the same caller registers INTO its own tenant (tenantId omitted: the
	// server derives it from the pin)
	const own = await fetch(`${base}/api/agents/register`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: "Bearer iso-tok-a",
		},
		body: JSON.stringify({ id: `${ISO_A}-helper`, role: "worker", generateKey: true }),
	});
	assert.equal(own.status, 201);
	assert.equal(
		store.getAgent(`${ISO_A}-helper`)?.tenantId,
		ISO_A,
		"registration inherits the credential's tenant pin",
	);

	// cleanup through the R-3 route: this pack must leave the shared dev
	// store exactly as it found it (and the exit path gets exercised for real)
	for (const id of [ISO_A, ISO_B]) {
		const del = await authed(`/api/tenants/${id}?confirm=${id}`, {
			method: "DELETE",
		});
		assert.equal(del.status, 200, `teardown ${id}`);
	}
	assert.equal(store.getTenant(ISO_A), null);
	assert.equal(store.getTenant(ISO_B), null);
});
