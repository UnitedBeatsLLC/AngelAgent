// tests/memory-provenance.test.js — source + supersede chain on facts and the
// memory_explain endpoint (docs/MUSE_INTERNALS.md §1.4, TODO Muse follow-through
// (b)). Contract pinned here:
//
//   P-V1: a write stamps provenance — source (who/what wrote it) + createdAt.
//   P-V2: overwriting a live (tenantId, role, key) ARCHIVES the prior version:
//         the new fact's `supersedes` points at the old id and `history` keeps
//         the replaced versions (newest first). Nothing is silently dropped.
//   P-V3: GET /api/memory/<id>/explain walks the chain oldest -> newest with
//         the live fact last, each entry naming what superseded it, and the
//         live entry flagged `current`.
//   P-V4: explain is tenant-scoped (404 across tenants / unknown id) and never
//         leaks embeddings.
//   P-V5: export/import carries the lineage — a round-tripped bundle keeps
//         source + the full chain.
//
// Boot pattern copied from memory-role-visibility.test.js (local mode, no pg).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "provenance-")),
	"db.json",
);
delete process.env.ANGELAGENT_PG;
const { server } = await import("../backend/src/server.js");
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => server.close());

const post = (body) =>
	fetch(`${base}/api/memory`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ tenantId: "demo", ...body }),
	});
const explain = (id, tenant = "demo") =>
	fetch(`${base}/api/memory/${id}/explain?tenant=${tenant}`);

const KEY = "[TEST] provenance-fact";

test("P-V1 write stamps source + createdAt", async () => {
	const r = await post({
		key: KEY,
		value: "v1",
		source: { kind: "agent", ref: "sess-1", note: "first write" },
	});
	assert.equal(r.status, 201);
	const f = await r.json();
	assert.deepEqual(f.source, { kind: "agent", ref: "sess-1", note: "first write" });
	assert.ok(f.createdAt, "createdAt must be stamped");
	assert.ok(f.updatedAt, "updatedAt must be stamped");
	assert.equal(f.supersedes, null);
	assert.deepEqual(f.history, []);
	assert.ok(!("embedding" in f), "embeddings never leave the API");
});

test("P-V1b a write with no source still records the surface as source", async () => {
	const r = await post({ key: `${KEY} unsourced`, value: "x" });
	assert.equal(r.status, 201);
	const f = await r.json();
	assert.deepEqual(f.source, { kind: "api", ref: null });
});

test("P-V2 overwrite archives the prior version (supersedes + history)", async () => {
	const key = `${KEY} overwrite`;
	const first = await (await post({ key, value: "v1" })).json();
	const second = await (
		await post({
			key,
			value: "v2",
			source: { kind: "user", ref: "sess-2" },
		})
	).json();

	assert.equal(second.supersedes, first.id, "new fact must link the one it replaced");
	assert.equal(second.history.length, 1, "prior version must be archived, not dropped");
	assert.equal(second.history[0].id, first.id);
	assert.equal(second.history[0].value, "v1");
	assert.equal(second.history[0].supersedes, null);
	assert.equal(second.source.ref, "sess-2", "the new write's own source wins");
	assert.equal(second.value, "v2");
});

test("P-V3 explain walks the chain oldest -> newest, live fact last", async () => {
	const a = await (await post({ key: `${KEY} chain`, value: "a" })).json();
	const b = await (await post({ key: `${KEY} chain`, value: "b" })).json();
	const c = await (await post({ key: `${KEY} chain`, value: "c" })).json();

	const r = await explain(c.id);
	assert.equal(r.status, 200);
	const { fact, chain } = await r.json();

	assert.equal(fact.id, c.id);
	assert.equal(fact.value, "c");
	assert.equal(fact.versions, 3);

	assert.equal(chain.length, 3);
	assert.deepEqual(
		chain.map((e) => e.value),
		["a", "b", "c"],
		"chain must read oldest -> newest with the live fact last",
	);
	assert.deepEqual(
		chain.map((e) => e.id),
		[a.id, b.id, c.id],
	);
	assert.equal(chain[0].supersededBy, b.id, "each entry names what replaced it");
	assert.equal(chain[1].supersededBy, c.id);
	assert.equal(chain[2].supersededBy, null);
	assert.equal(chain[2].current, true, "live entry is flagged current");
	assert.equal(chain[1].supersedes, a.id);
	assert.equal(chain[2].supersedes, b.id);
});

test("P-V4 explain is tenant-scoped and 404s on unknown ids", async () => {
	const f = await (await post({ key: `${KEY} scoped`, value: "v" })).json();
	const ok = await explain(f.id);
	assert.equal(ok.status, 200);

	const foreign = await explain(f.id, "other-tenant");
	assert.equal(foreign.status, 404);

	const missing = await explain("no-such-id");
	assert.equal(missing.status, 404);
});

test("P-V4b explain response carries no embeddings", async () => {
	const f = await (await post({ key: `${KEY} no-embed`, value: "v" })).json();
	const { fact, chain } = await (await explain(f.id)).json();
	const flat = JSON.stringify({ fact, chain });
	assert.ok(!flat.includes("embedding"), "explain must not leak index vectors");
});

test("P-V5 export carries the lineage", async () => {
	const ex = await (await fetch(`${base}/api/export?tenant=demo`)).json();
	const row = ex.facts.find((f) => f.key === `${KEY} chain`);
	assert.ok(row, "chained fact must be exported");
	assert.ok(row.supersedes, "the live fact keeps its supersedes link");
	assert.ok(row.history?.length >= 2, "export must carry the archived versions");
	assert.ok(row.source, "export must carry the source");
	assert.ok(row.createdAt, "export must carry createdAt");
	assert.ok(!("embedding" in row), "export stays secret-free");
});

test("P-V5b import preserves source and the full chain", async () => {
	// A bundle for a fresh tenant whose fact already has a 2-deep chain: import
	// must not flatten it (putFact passthrough, not rebuild).
	const tenantId = "import-probe";
	const oldest = {
		id: "imp-1",
		value: "old",
		source: { kind: "seed", ref: "t0" },
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
		supersedes: null,
	};
	const bundle = {
		kind: "angelagent-export",
		tenant: { id: tenantId },
		facts: [
			{
				id: "imp-2",
				tenantId,
				role: "*",
				key: "[TEST] imported",
				value: "new",
				source: { kind: "agent", ref: "sess-9" },
				createdAt: "2026-12-02T00:00:00.000Z",
				updatedAt: "2026-12-02T00:00:00.000Z",
				supersedes: "imp-1",
				history: [oldest],
			},
		],
	};
	const r = await fetch(`${base}/api/export/import`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(bundle),
	});
	assert.equal(r.status, 200);

	const { fact, chain } = await (await explain("imp-2", tenantId)).json();
	assert.deepEqual(fact.source, { kind: "agent", ref: "sess-9" });
	assert.equal(fact.supersedes, "imp-1");
	assert.equal(fact.createdAt, "2026-12-02T00:00:00.000Z");
	assert.deepEqual(
		chain.map((e) => e.id),
		["imp-1", "imp-2"],
		"imported chain must survive the round trip, oldest -> newest",
	);
	assert.equal(chain[0].supersededBy, "imp-2");
	assert.equal(chain[1].current, true);
});
