// Role-visibility contract (v0.44.12) — the 2026-12-09 crud-probe finding:
// getFacts treated role='*' as "only untagged" while searchFacts treated it as
// "all roles", so a role-tagged fact (POST /api/memory with role:'qa-probe'):
//   - VANISHED from GET /api/memory (the UI list),
//   - was DROPPED by /api/export (portability data loss),
//   - yet kept scoring in /api/memory/search,
// producing the "deleted but still searchable" symptom (the visible row got
// deleted while the tagged twin survived). The contract pinned here:
//
//   R-V1: role='*' is a WILDCARD — the default list shows every role.
//   R-V2: an explicit ?role= still filters (own-role + shared '*').
//   R-V3: export carries every role (no silent drops).
//   R-V4: the delete id round-trips the created fact's id across all reads.
//
// Boot pattern copied from pgvector-composition.test.js, minus pg (local mode).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "rolevis-")),
	"db.json",
);
delete process.env.ANGELAGENT_PG; // local mode: the split lives in getFacts
const { server } = await import("../src/server.js");
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => server.close());

const post = (body) =>
	fetch(`${base}/api/memory`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ tenantId: "demo", ...body }),
	});

const KEY = "[TEST] role-visibility-fact";
const VALUE = "tagged with role qa-probe";

test("R-V1 default list shows role-tagged facts (wildcard semantics)", async () => {
	const r = await post({ key: KEY, value: VALUE, role: "qa-probe" });
	assert.equal(r.status, 201);
	const fact = await r.json();
	assert.equal(fact.role, "qa-probe");

	const list = await (await fetch(`${base}/api/memory?tenant=demo`)).json();
	assert.ok(
		list.some((f) => f.id === fact.id),
		`role-tagged fact missing from the default list: ${JSON.stringify(list.map((f) => f.key))}`,
	);
});

test("R-V2 explicit role still filters (own-role + shared, not all)", async () => {
	const mine = await (await fetch(`${base}/api/memory?tenant=demo&role=qa-probe`)).json();
	assert.ok(
		mine.some((f) => f.key === KEY),
		"own-role query must show the tagged fact",
	);
	const other = await (await fetch(`${base}/api/memory?tenant=demo&role=other`)).json();
	assert.ok(
		!other.some((f) => f.key === KEY),
		"a foreign role query must NOT show the tagged fact",
	);
});

test("R-V3 export carries every role (no silent portability drops)", async () => {
	const ex = await (await fetch(`${base}/api/export?tenant=demo`)).json();
	assert.ok(
		Array.isArray(ex.facts) && ex.facts.some((f) => f.key === KEY),
		`export dropped the role-tagged fact: ${JSON.stringify((ex.facts || []).map((f) => f.key))}`,
	);
});

test("R-V4 delete round-trips the created id across list and search", async () => {
	const list = await (await fetch(`${base}/api/memory?tenant=demo`)).json();
	const fact = list.find((f) => f.key === KEY);
	assert.ok(fact, "setup: the tagged fact must be listed before delete");

	const del = await fetch(`${base}/api/memory/${fact.id}?tenant=demo`, {
		method: "DELETE",
	});
	assert.equal(del.status, 200);
	const { deleted } = await del.json();
	assert.equal(deleted, fact.id, "delete acknowledged a different id");

	const after = await (await fetch(`${base}/api/memory?tenant=demo`)).json();
	assert.ok(
		!after.some((f) => f.id === fact.id),
		"deleted fact still in the default list",
	);
	const search = await (
		await fetch(`${base}/api/memory/search?tenant=demo&q=role-visibility-fact`)
	).json();
	assert.ok(
		!search.some((f) => f.key === KEY),
		`deleted fact still searchable: ${JSON.stringify(search)}`,
	);
});