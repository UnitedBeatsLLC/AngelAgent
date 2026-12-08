// stakeholder-import.test.js - R-6: the section 12.3 existing-stakeholder
// import ("reconcile an existing circle of stakeholders at onboarding").
// Pins: bulk CSV import (added/reconciled/rejected counts), the reconcile
// semantic (re-imports update instead of duplicating — safe to re-run),
// validation rails (name required; row cap), cross-tenant isolation,
// unknown-tenant fail-closed (404, never 500), the audit trail, and the UI
// capture surface by name.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-stakeholders-"));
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

test("R-6: import -> reconcile -> isolate -> remove (the stakeholder circle contract)", async (t) => {
	const app = await boot();
	t.after(() => app.close());
	const { request, store } = app;

	store.putTenant({ id: "acme-1", name: "Acme", description: "", members: [], flowRules: [], pinnedFlows: [] });
	store.putTenant({ id: "globex-2", name: "Globex", description: "", members: [], flowRules: [], pinnedFlows: [] });

	// ---- bulk CSV import (with a header row + a nameless rejected row) ----
	const imp = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({
			text: "name,email,phone,role\nDana Client,dana@client.test,555-0101,client\nSam Partner,sam@partner.test,555-0102,partner\n,orphan@nobody.test,555-0103,client",
			source: "old CRM export",
		}),
	});
	assert.equal(imp.status, 201, `import: ${JSON.stringify(imp.body)}`);
	assert.equal(imp.body.added, 2, "two rows added (header skipped)");
	assert.equal(imp.body.rejected, 1, "the nameless row is rejected, not silently dropped");
	assert.ok(store.db.audit.filter((e) => e.tenantId === "acme-1").some((e) => e.action === "stakeholder.imported"), "import is audited");

	// ---- list ----
	const list1 = await request("/api/stakeholders", { headers: { "x-tenant-for": "acme-1" } });
	assert.equal(list1.status, 200);
	assert.equal(list1.body.stakeholders.length, 2, "both stakeholders list");

	// ---- RECONCILE: re-import the same circle with a filled-in field ----
	const imp2 = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ items: [{ name: "Dana Client", email: "dana@client.test", phone: "555-0101", role: "client-vip" }] }),
	});
	assert.equal(imp2.status, 201);
	assert.equal(imp2.body.added, 0, "no duplicate created");
	assert.equal(imp2.body.reconciled, 1, "the duplicate reconciles");
	const list2 = await request("/api/stakeholders", { headers: { "x-tenant-for": "acme-1" } });
	assert.equal(list2.body.stakeholders.length, 2, "still two stakeholders (idempotent import)");
	const dana = list2.body.stakeholders.find((s) => s.email === "dana@client.test");
	assert.equal(dana.role, "client-vip", "reconcile updates the field");
	assert.equal(dana.reconcileCount, 1, "reconcile is counted");

	// ---- validation rails ----
	const empty = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({}),
	});
	assert.equal(empty.status, 400, "empty import is refused");
	const oversized = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "acme-1" },
		body: JSON.stringify({ items: Array.from({ length: 501 }, (_, i) => ({ name: `n${i}` })) }),
	});
	assert.equal(oversized.status, 400, "the 500-row cap holds");

	// ---- cross-tenant isolation ----
	const crossList = await request("/api/stakeholders", { headers: { "x-tenant-for": "globex-2" } });
	assert.equal(crossList.status, 200);
	assert.equal(crossList.body.stakeholders.length, 0, "tenant B sees none of tenant A's circle");
	const crossImport = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "globex-2" },
		body: JSON.stringify({ items: [{ name: "Dana Client", email: "dana@client.test" }] }),
	});
	assert.equal(crossImport.body.added, 1, "the same person in tenant B is B's own record");
	const crossList2 = await request("/api/stakeholders", { headers: { "x-tenant-for": "globex-2" } });
	assert.equal(crossList2.body.stakeholders.length, 1, "tenant B has exactly its own record");
	assert.equal(list2.body.stakeholders.length, 2, "tenant A is unchanged");

	// ---- unknown tenant fails closed (the v0.43.25 lesson) ----
	const unknown = await request("/api/stakeholders", { headers: { "x-tenant-for": "no-such-tenant" } });
	assert.equal(unknown.status, 404, "unknown tenant is 404, never 500");
	const unknownImport = await request("/api/stakeholders/import", {
		method: "POST",
		headers: { "x-tenant-for": "no-such-tenant" },
		body: JSON.stringify({ items: [{ name: "x" }] }),
	});
	assert.equal(unknownImport.status, 404, "unknown tenant import is 404, never 500");

	// ---- removal (cross-tenant removal refuses) ----
	const crossRemove = await request(`/api/stakeholders?id=${encodeURIComponent(dana.id)}`, {
		method: "DELETE",
		headers: { "x-tenant-for": "globex-2" },
	});
	assert.equal(crossRemove.status, 404, "tenant B cannot remove tenant A's stakeholder");
	const rm = await request(`/api/stakeholders?id=${encodeURIComponent(dana.id)}`, {
		method: "DELETE",
		headers: { "x-tenant-for": "acme-1" },
	});
	assert.equal(rm.status, 200, "owner removal works");
	assert.ok(store.db.audit.filter((e) => e.tenantId === "acme-1").some((e) => e.action === "stakeholder.removed"), "removal is audited");

	// ---- the UI capture surface (the directive's representation rule) ----
	const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
	assert.match(html, /id="stakeholderCsv"/, "the CSV import surface exists");
	assert.match(html, /Import stakeholders \(section 12\.3\)/, "the import step is labelled");
	const js = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
	assert.match(js, /api\("\/api\/stakeholders\/import"/, "the UI can run the import");
});
