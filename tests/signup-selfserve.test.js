// signup-selfserve.test.js - R-1: self-serve signup on the landing page.
//
// The tenant-zero rehearsal recorded "R-1: no self-serve signup on the landing
// page" and the ONBOARDING.md runbook existed as the manual bridge. This file
// pins the closed gap from both halves so it cannot silently regress:
//   1. the API contract the signup form drives (POST /api/tenants/provision
//      with a form-shaped starter hierarchy -> 201 + tenant + ONE-TIME agent
//      keys + warning), and
//   2. the landing-page surface itself (the signup view, form fields, and
//      handler wiring all exist in frontend/).
//
// Why provision and not a new endpoint: the rehearsal proved provisioning
// works end-to-end (201 in 362ms); R-1 was purely a UI gap, so the signup is a
// thin, honest front end over the existing contract rather than a parallel
// account system the product does not have (auth here is token-based).
//
// Run: node --test tests/signup-selfserve.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-signup-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(o.headers || {}) },
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return {
		base,
		request,
		close: () => new Promise((r) => server.close(r)),
	};
}

// The exact payload the landing-page form builds: slug tenantId derived from
// the business name, and a preset layer list (small-team shape).
const signupPayload = () => ({
	generateIdentities: true,
	hierarchy: {
		tenantId: "acme-demo",
		businessName: "Acme Demo",
		layers: [
			{ id: "owner", kind: "owner", name: "Owner", role: "Runs the business and approves what matters." },
			{ id: "sales", kind: "coordinator", name: "Sales Lead", role: "Owns the pipeline and hands off to delivery.", approver: "owner" },
			{ id: "delivery", kind: "coordinator", name: "Delivery Lead", role: "Owns delivery and escalates to the owner.", approver: "owner" },
			{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Supports every layer with research and drafting.", approver: "owner" },
		],
	},
});

test("signup contract: provision via the form payload returns one-time credentials", async () => {
	const app = await boot();
	try {
		const { status, body } = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify(signupPayload()),
		});
		assert.equal(status, 201, `provision should accept the signup payload, got ${status}: ${JSON.stringify(body)}`);
		assert.equal(body.tenant?.id, "acme-demo");
		assert.ok(Array.isArray(body.agents) && body.agents.length > 0, "agents array with generated identities");
		// The one-time-key contract the signup UI must surface verbatim.
		assert.ok(
			String(body.warning || "").toLowerCase().includes("once"),
			"response must carry the store-once warning the signup UI shows",
		);
		for (const a of body.agents) {
			assert.ok(a.privateKeyPem, `agent ${a.agentId} must carry its one-time private key`);
			assert.ok(a.layerId && a.agentId, "agent entries carry layer/agent identity");
		}
	} finally {
		await app.close();
	}
});

test("signup contract: a second signup with the same tenantId is rejected (no silent overwrite)", async () => {
	const app = await boot();
	try {
		await app.request("/api/tenants/provision", { method: "POST", body: JSON.stringify(signupPayload()) });
		const { status, body } = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify(signupPayload()),
		});
		assert.notEqual(status, 201, `duplicate tenant must not quietly re-provision, got ${status}: ${JSON.stringify(body)}`);
	} finally {
		await app.close();
	}
});

test("signup is pre-credential but respects invite-only admission", async () => {
	const app = await boot();
	// The live probe that drove this fix: /api/tenants/provision used to 401
	// like every other /api/* route — but a NEW customer has no credential yet,
	// so signup must run pre-credential (the connector/claim precedent), and
	// deployments wanting a closed signup set ANGELAGENT_ADMISSION_TOKEN.
	try {
		process.env.ANGELAGENT_ADMISSION_TOKEN = "";
		delete process.env.ANGELAGENT_ADMISSION_TOKEN;
		const open = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: { ...signupPayload().hierarchy, tenantId: "open-signup" } }),
		});
		assert.equal(open.status, 201, `open signup must not require a credential, got ${open.status}: ${JSON.stringify(open.body)}`);

		process.env.ANGELAGENT_ADMISSION_TOKEN = "invite-only-token";
		const denied = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy: { ...signupPayload().hierarchy, tenantId: "closed-signup" } }),
		});
		assert.equal(denied.status, 403, `invite-only signup must reject a bare signup, got ${denied.status}`);
		assert.match(String(denied.body.error || ""), /admission/i, "the refusal must name the admission gate");

		const admitted = await app.request("/api/tenants/provision", {
			method: "POST",
			headers: { "x-admission-token": "invite-only-token" },
			body: JSON.stringify({ hierarchy: { ...signupPayload().hierarchy, tenantId: "closed-signup" } }),
		});
		assert.equal(admitted.status, 201, `a valid admission token must complete signup, got ${admitted.status}: ${JSON.stringify(admitted.body)}`);
	} finally {
		delete process.env.ANGELAGENT_ADMISSION_TOKEN;
		await app.close();
	}
});

test("landing page exposes the self-serve signup surface", () => {
	const index = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
	const app = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");

	// The view + form exist with the fields the handler reads.
	for (const needle of ["view-signup", "signupForm", "signupBusiness", "signupOwner", "signupEmail", "signupSize"]) {
		assert.ok(index.includes(needle), `index.html must expose ${needle}`);
	}
	// The handler wires the proven provisioning contract and surfaces the
	// one-time keys (the store-once warning), not a fake success path.
	assert.ok(app.includes("signupForm"), "app.js must wire the signup form handler");
	assert.ok(app.includes("/api/tenants/provision"), "app.js must drive the provisioning endpoint");
	assert.ok(/privateKeyPem/.test(app), "app.js must render the one-time agent keys");
});

// F7 (2026-12-10 QA): org-id auto-fill used to silently strip/replace
// characters ("Acme & Co" → "acme-co") with no notice. Pin the hint surface
// so the clean is never silent again (zero-ambiguity affordance).
test("org-id auto-clean announces itself instead of stripping silently", () => {
	const index = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
	const app = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
	assert.ok(index.includes('id="signupSlugHint"'), "index.html must expose the org-id clean hint node");
	assert.ok(app.includes("flagSlugClean"), "app.js must route slug cleans through flagSlugClean");
	assert.ok(
		app.includes("flagSlugClean(raw, cleaned)") || app.includes("flagSlugClean(e.target.value"),
		"both the auto-fill path and the manual slug input must flag a clean",
	);
});

// ---- regression: armed signup + provision token wiring (2026-12-15) --------
// Production defect: with ANGELAGENT_ADMISSION_TOKEN set at server boot (the
// armed invite gate), an invited signup with a VALID token still failed —
// provisionHierarchy called messaging.registerAgent WITHOUT the token, so
// Gate 1 403'd AFTER putTenant (half-provisioned tenant). The prior test
// armed only the route (env set post-boot); MessagingService was constructed
// unarmed. This test sets the token BEFORE boot so BOTH consumers see it.
test("armed signup: valid token provisions with coordinator agents; failures leave no tenant", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-armed-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	// Arm BEFORE boot: the server constructs MessagingService with this value.
	process.env.ANGELAGENT_ADMISSION_TOKEN = `invite-${crypto.randomBytes(6).toString("hex")}`;
	const ARMED = process.env.ANGELAGENT_ADMISSION_TOKEN;
	const { server } = await import(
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
	try {
		// 1. No token -> 403 (bare signup refused).
		const bare = await request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({
				...signupPayload(),
				hierarchy: { ...signupPayload().hierarchy, tenantId: "armed-bare" },
			}),
		});
		assert.equal(bare.status, 403, `bare signup must 403, got ${bare.status}`);

		// 2. Wrong token -> 403.
		const wrong = await request("/api/tenants/provision", {
			method: "POST",
			headers: { "x-admission-token": "not-the-token" },
			body: JSON.stringify({
				...signupPayload(),
				hierarchy: { ...signupPayload().hierarchy, tenantId: "armed-wrong" },
			}),
		});
		assert.equal(wrong.status, 403, `wrong token must 403, got ${wrong.status}`);

		// 3. Atomicity: the failed attempts must leave NO tenant behind.
		const listAfterFail = await request("/api/tenants");
		const allTenants = listAfterFail.body.tenants || listAfterFail.body || [];
		for (const id of ["armed-bare", "armed-wrong"]) {
			assert.ok(!allTenants.find?.((t) => t.id === id), `failed signup must not leave tenant "${id}" behind`);
		}

		// 4. Valid token -> 201 with coordinator agents registered.
		const ok = await request("/api/tenants/provision", {
			method: "POST",
			headers: { "x-admission-token": ARMED },
			body: JSON.stringify({
				...signupPayload(),
				hierarchy: { ...signupPayload().hierarchy, tenantId: "armed-ok" },
			}),
		});
		assert.equal(ok.status, 201, `valid token must provision, got ${ok.status}: ${JSON.stringify(ok.body)}`);
		assert.ok(Array.isArray(ok.body.agents) && ok.body.agents.length > 0, "agents must be registered");
		const coordinatorAgents = ok.body.agents.filter((a) => a.layerId === "owner" || a.layerId === "sales" || a.layerId === "delivery");
		assert.ok(coordinatorAgents.length > 0, "coordinator agents must be present");
		// The tenant must exist after a successful provision (no GET /:id route;
		// use the list).
		const list = await request("/api/tenants");
		const found = (list.body.tenants || list.body || []).find?.((t) => t.id === "armed-ok");
		assert.ok(found, "successful provision must persist the tenant");
	} finally {
		delete process.env.ANGELAGENT_ADMISSION_TOKEN;
		await new Promise((r) => server.close(r));
	}
});

// ---- regression: mid-loop atomicity (2026-12-15, council objection #3) ----
// The hotfix moved putTenant AFTER the registration loop so a Gate 1 failure
// leaves no orphaned TENANT. This test pins the tenant-atomicity contract:
// a failure on the 2nd registerAgent call must leave NO tenant record.
// Note: the mock does not persist agents (it only counts calls), so this
// test witnesses the tenant half of the contract; the orphaned-agent residue
// from real registerAgent calls is a known pre-existing limitation.
test("mid-loop registration failure leaves no tenant (atomicity)", async () => {
	const { provisionHierarchy } = await import("../backend/src/provision.js");
	const { Store } = await import("../backend/src/store.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-midloop-"));
	const store = new Store(path.join(dir, "db.json"));

	let callCount = 0;
	const mockMessaging = {
		registerAgent(opts) {
			callCount++;
			if (callCount >= 2) {
				throw Object.assign(new Error("admission denied: simulated mid-loop failure"), { status: 403 });
			}
			return { id: opts.id, coordinatorId: opts.coordinatorId, tenantId: opts.tenantId };
		},
	};

	const hierarchy = {
		tenantId: "midloop-test",
		businessName: "Midloop Test",
		layers: [
			{ id: "owner", kind: "owner", name: "Owner", role: "Runs the business." },
			{ id: "sales", kind: "coordinator", name: "Sales", role: "Owns pipeline.", approver: "owner" },
			{ id: "delivery", kind: "coordinator", name: "Delivery", role: "Owns delivery.", approver: "owner" },
		],
	};

	assert.throws(
		() => provisionHierarchy(store, mockMessaging, hierarchy, { generateIdentities: true, admissionToken: "tok" }),
		/mid-loop failure/,
		"provisionHierarchy must propagate the registration failure",
	);
	assert.equal(callCount, 2, "registerAgent must have been called twice (1 success + 1 failure)");
	const tenant = store.getTenant("midloop-test");
	assert.ok(!tenant, "mid-loop failure must leave NO tenant record (atomicity)");
});
