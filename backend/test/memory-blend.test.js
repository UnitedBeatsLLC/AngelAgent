// memory-blend.test.js — cutover enablement (MEMORY_CUTOVER_RUNBOOK §2-3):
// the search blend is env-configurable (`ANGELAGENT_MEMORY_BLEND="vector/keyword"`,
// default 0.5/0.5 so flag-off stays byte-identical) and the embedder's
// per-fact tags are observable as aggregate counts, so the cutover probe can
// verify the model path is ACTUALLY live ("do not trust the flag alone")
// without leaking embedding vectors (the v0.27.1 no-leak contract holds:
// counts are metadata, vectors never leave the API).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readBlend } = await import("../src/store.js");
process.env.ANGELAGENT_DB = join(
	mkdtempSync(join(tmpdir(), "mem-blend-")),
	"db.json",
);
const { server, store } = await import("../src/server.js");
await new Promise((r) => server.listen(0, r));
test.after(() => server.close());

test("B-1 readBlend parses vector/keyword and fails loud on garbage", () => {
	assert.deepEqual(readBlend("0.7/0.3"), { vector: 0.7, keyword: 0.3 });
	assert.deepEqual(readBlend("0.5/0.5"), { vector: 0.5, keyword: 0.5 });
	// default (unset): the original constants
	assert.deepEqual(readBlend(""), { vector: 0.5, keyword: 0.5 });
	// garbage and out-of-range warn and use the default (never silent):
	assert.deepEqual(readBlend("garbage"), { vector: 0.5, keyword: 0.5 });
	assert.deepEqual(readBlend("0/0"), { vector: 0.5, keyword: 0.5 });
	assert.deepEqual(readBlend("1.2/0.3"), { vector: 0.5, keyword: 0.5 });
	assert.deepEqual(readBlend("0.7"), { vector: 0.5, keyword: 0.5 });
});

test("B-2 factsByModel counts embedder tags (runtime truth)", async () => {
	const before = store.factsByModel();
	await store.putFact({ tenantId: "mb", role: "*", key: "k1", value: "v1" });
	await store.putFact({ tenantId: "mb", role: "*", key: "k2", value: "v2" });
	const after = store.factsByModel();
	// flag off in tests: both writes are fnv-hash-v1 and the count moved by
	// EXACTLY two - the probe's liveness assertion in miniature.
	const moved = (after["fnv-hash-v1"] || 0) - (before["fnv-hash-v1"] || 0);
	assert.equal(moved, 2);
});

test("B-3 /api/memory/backend reports embedder observability, never vectors", async () => {
	const base = `http://127.0.0.1:${server.address().port}`;
	const r = await fetch(`${base}/api/memory/backend`);
	assert.equal(r.status, 200);
	const body = await r.json();
	assert.ok(body.embedder, "embedder block missing from /api/memory/backend");
	assert.equal(typeof body.embedder.flagModel, "string");
	assert.ok(body.embedder.factsByModel, "factsByModel counts missing");
	assert.deepEqual(body.embedder.blend, { vector: 0.5, keyword: 0.5 });
	// no-leak: the response carries tag COUNTS; embedding fields must not
	// appear anywhere (search/export strip them; this surface must too).
	assert.ok(
		!/"embedding"/.test(JSON.stringify(body)),
		"embedding vectors leaked into /api/memory/backend",
	);
});
