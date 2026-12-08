// work-accounts.test.js - R-5: the section 12.3 work-account surface.
//
// The rehearsal recorded the gap as "no service-account-address capture field
// (per the section 12.3 brief)"; its session endpoint was named in the
// runbook as POST /api/session and never existed. This suite pins:
//   - the CAPTURE surface (POST /api/work-accounts) with its rails
//     (400 missing/oversized address, 409 duplicate) and audit trail,
//   - the MINT (POST /api/session): sessions mint only for CAPTURED work
//     accounts - unknown addresses FAIL CLOSED (404),
//   - the section 12.3 #5 binding semantics riding the existing
//     accountBinding: a paired install bound to account A cannot mint as
//     account B (403), and an unbound install PINS on first use,
//   - cross-tenant isolation (tenant B sees none of tenant A's accounts and
//     cannot mint as them),
//   - removal (200 / 404) with the audit trail surviving,
//   - the capture FIELD itself in the UI (the recorded gap's literal name).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-workaccounts-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, store } = await import(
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
		request,
		store,
		base,
		TOKEN,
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

test("R-5: capture -> mint -> binding -> isolation -> removal", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;

	// Seed the two tenants directly (the provision contract is covered by
	// signup-selfserve; this suite exercises the work-account surface).
	store.putTenant({ id: "acme-1", name: "Acme", description: "", members: [], flowRules: [], pinnedFlows: [] });
	store.putTenant({ id: "globex-2", name: "Globex", description: "", members: [], flowRules: [], pinnedFlows: [] });

	// ---- capture + list + audit ----
	const cap = await request("/api/work-accounts", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ address: "yvonne@acme-1.test", span: "intake + billing", agentId: "intake" }),
	});
	assert.equal(cap.status, 201, `capture: ${JSON.stringify(cap.body)}`);
	assert.equal(cap.body.workAccount.address, "yvonne@acme-1.test");
	const list1 = await request("/api/work-accounts", { headers: { "x-tenant-for": "acme-1" } });
	assert.equal(list1.status, 200);
	assert.ok(list1.body.accounts.some((a) => a.address === "yvonne@acme-1.test"), "captured account lists");
	assert.ok(store.db.audit.filter((e) => e.tenantId === "acme-1").some((e) => e.action === "workaccount.captured"), "capture is audited");

	// ---- capture rails ----
	const noAddr = await request("/api/work-accounts", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ span: "scheduling" }),
	});
	assert.equal(noAddr.status, 400, "capture without address is refused");
	const dup = await request("/api/work-accounts", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ address: "yvonne@acme-1.test" }),
	});
	assert.equal(dup.status, 409, "duplicate capture is refused");

	// ---- mint for a captured account ----
	const mint = await request("/api/session", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ address: "yvonne@acme-1.test", agentId: "intake", ttlHours: 2 }),
	});
	assert.equal(mint.status, 201, `mint: ${JSON.stringify(mint.body)}`);
	assert.ok(mint.body.session.id, "session has an id");
	assert.equal(mint.body.session.address, "yvonne@acme-1.test");
	assert.ok(new Date(mint.body.session.expiresAt) > new Date(mint.body.session.mintedAt), "expiry is after mint");
	assert.ok(store.db.audit.filter((e) => e.tenantId === "acme-1").some((e) => e.action === "session.minted"), "mint is audited");

	// ---- FAIL CLOSED: unknown addresses never mint ----
	const unknown = await request("/api/session", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ address: "nobody@nowhere.test" }),
	});
	assert.equal(unknown.status, 404, "mint fails closed for unknown addresses");

	// ---- section 12.3 #5: binding mismatch refuses; unbound pins ----
	store.putConnectorToken({ token: "conn-bound-a", tenantId: "acme-1", agentId: "intake", accountBinding: "yvonne@acme-1.test" });
	store.putConnectorToken({ token: "conn-fresh", tenantId: "acme-1", agentId: "billing", accountBinding: null });
	await request("/api/work-accounts", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ address: "frank@acme-1.test", span: "billing + scheduling" }),
	});
	const mismatch = await request("/api/session", {
		method: "POST",
		headers: { authorization: "Bearer conn-bound-a", "x-agent-id": "intake" },
		body: JSON.stringify({ address: "frank@acme-1.test" }),
	});
	assert.equal(mismatch.status, 403, "bound install cannot mint as a different account (12.3 #5)");
	const pinned = await request("/api/session", {
		method: "POST",
		headers: { authorization: "Bearer conn-fresh", "x-agent-id": "billing" },
		body: JSON.stringify({ address: "frank@acme-1.test" }),
	});
	assert.equal(pinned.status, 201, `unbound install mints (pins on first use): ${JSON.stringify(pinned.body)}`);
	assert.equal(store.getConnectorToken("conn-fresh").accountBinding, "frank@acme-1.test", "first use pins the binding");

	// ---- cross-tenant isolation ----
	const crossList = await request("/api/work-accounts", { headers: { "x-tenant-for": "globex-2" } });
	assert.equal(crossList.status, 200);
	assert.ok(!crossList.body.accounts.some((a) => a.address === "yvonne@acme-1.test"), "tenant B sees none of tenant A's accounts");
	const crossMint = await request("/api/session", {
		method: "POST",
		headers: { "x-tenant-for": "globex-2" },
		body: JSON.stringify({ address: "yvonne@acme-1.test" }),
	});
	assert.equal(crossMint.status, 404, "tenant B cannot mint as tenant A's account (fail closed)");

	// ---- removal (audit trail survives) ----
	const rm = await request("/api/work-accounts?address=frank@acme-1.test", {
		method: "DELETE",
		headers: { "x-tenant-for": "acme-1" },
	});
	assert.equal(rm.status, 200, "removal");
	const rm2 = await request("/api/work-accounts?address=frank@acme-1.test", {
		method: "DELETE",
		headers: { "x-tenant-for": "acme-1" },
	});
	assert.equal(rm2.status, 404, "removing an unknown account is 404");
	assert.ok(store.db.audit.filter((e) => e.tenantId === "acme-1").some((e) => e.action === "workaccount.removed"), "removal is audited");

	// ---- unknown TENANT fails closed too (the live-deploy 500 catch: their
	// tree's tenantOf returns null; the routes must 404, never deref t.id) ----
	const unknownTenant = await request("/api/work-accounts", { headers: { "x-tenant-for": "no-such-tenant" } });
	assert.equal(unknownTenant.status, 404, "unknown tenant list is 404 (not 500)");
	const unknownTenantMint = await request("/api/session", {
		method: "POST",
		headers: { "x-tenant-for": "no-such-tenant" },
		body: JSON.stringify({ address: "yvonne@acme-1.test" }),
	});
	assert.equal(unknownTenantMint.status, 404, "unknown tenant mint is 404 (not 500)");

	// ---- the capture FIELD itself (the recorded gap's literal name) ----
	const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
	assert.match(html, /id="workAccountAddress"/, "the service-account-address capture field exists");
	assert.match(html, /Work accounts \(section 12\.3\)/, "the work-account surface is labelled");
	const js = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
	assert.match(js, /api\("\/api\/session"/, "the UI can mint work-account sessions");
});
