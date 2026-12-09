// pgvector COMPOSITION contract — the test the pgvector-failsoft.test.js SCOPE
// NOTE promised "the day it is wired" (and it IS wired: server.js composes
// store.putFact — the authoritative local write — with pg.indexFact as a
// best-effort vector index). The contracts pinned here:
//
//   C-PV1 (no data loss): a memory write during a vector-store OUTAGE still
//         persists to the local store — 201, readable back, nothing lost.
//   C-PV2 (composition is real): a healthy write actually reaches the vector
//         index — proven via the stub's SQL log, not assumed.
//   C-PV3 (search fail-soft): search during the outage falls through to the
//         local keyword index — 200 with local results, never a 500.
//   C-PV4 (v0.27.1 leak contract): embeddings never leave the API surface.
//
// Same test seam as pgvector-failsoft.test.js: a `.mjs` psql path runs through
// process.execPath (PgVectorStore.run), so a stub script with a mode control
// file injects ok | down per call. The stub additionally appends every SQL it
// receives to a log file — the only honest way to assert C-PV2.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---- stub psql transport (ok | down) with an SQL receipt log ---------------
const stubDir = mkdtempSync(join(tmpdir(), "angelagent-pgcomp-"));
const stub = join(stubDir, "psql-stub.mjs");
const modeFile = join(stubDir, "mode.txt");
const logFile = join(stubDir, "sql.log");
writeFileSync(modeFile, "ok");
writeFileSync(
	stub,
	`import fs from 'node:fs';
const mode = fs.readFileSync(new URL('./mode.txt', import.meta.url), 'utf8').trim();
if (mode === 'down') { process.stderr.write('connection refused: server down'); process.exit(2); }
const sql = process.argv[process.argv.indexOf('-c') + 1] || '';
fs.appendFileSync(new URL('./sql.log', import.meta.url), sql + '\\n');
if (sql.startsWith('SELECT 1')) console.log('1');
else if (sql.includes('COALESCE')) console.log(JSON.stringify([{ tenant_id: 'demo', role: '*', key: 'k', value: 'v', embedding: [] }]));
else console.log('');`,
);
const setMode = (m) => writeFileSync(modeFile, m);

// ---- boot ONCE with the composed pg enabled -------------------------------
process.env.ANGELAGENT_PG = "on";
process.env.ANGELAGENT_PSQL = stub;
process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "pgcomp-")), "db.json");
const { server, store } = await import("../src/server.js");
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => server.close());

const write = (key, value) =>
	fetch(`${base}/api/memory`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ tenantId: "demo", role: "*", key, value }),
	});

test("C-PV1 write during vector-store outage persists locally (no data loss)", async () => {
	setMode("down");
	const r = await write("outage-key", "outage-value");
	assert.equal(r.status, 201);
	const fact = await r.json();

	// The authoritative local write happened despite the outage.
	const back = store.getFact(fact.id);
	assert.ok(back, `fact ${fact.id} missing from the local store after the outage write`);
	assert.equal(back.value, "outage-value");

	// And it is visible through the API (nothing hidden in a failed state).
	const list = await (await fetch(`${base}/api/memory?tenant=demo`)).json();
	assert.ok(
		JSON.stringify(list).includes("outage-key"),
		"outage write not visible via GET /api/memory",
	);
});

test("C-PV2 healthy write reaches the vector index (composition is real)", async () => {
	setMode("ok");
	writeFileSync(logFile, ""); // reset the receipt log for a clean assertion
	const r = await write("indexed-key", "indexed-value");
	assert.equal(r.status, 201);
	const sqlLog = readFileSync(logFile, "utf8");
	assert.match(
		sqlLog,
		/INSERT INTO angelagent_facts/i,
		"vector index never received the write - composition is decorative",
	);
	assert.ok(
		sqlLog.includes("indexed-key"),
		"the index write is not for the fact that was posted",
	);
});

test("C-PV3 search during the outage falls through to the local index", async () => {
	setMode("ok");
	await write("searchable-key", "searchable-value");
	setMode("down"); // outage AFTER the write: only search is affected
	const r = await fetch(`${base}/api/memory/search?tenant=demo&q=searchable-value`);
	assert.equal(r.status, 200, "search must fail soft, never 500");
	const hits = JSON.stringify(await r.json());
	assert.ok(
		hits.includes("searchable-value"),
		"local fall-through did not return the persisted fact",
	);
});

test("C-PV4 embeddings never leave the API (v0.27.1 leak contract)", async () => {
	setMode("ok");
	const r = await write("leak-canary", "leak-canary-value");
	const fact = await r.json();
	assert.equal(fact.embedding, undefined, "POST response echoed the embedding");
	assert.equal(fact.embeddingModel, undefined, "POST response echoed the model id");
});

test("C-PV5 delete un-indexes the mirror (v0.44.12 staleness contract)", async () => {
	setMode("ok");
	// The stub's fixed COALESCE row (key 'k') plays the mirror; the store must
	// agree for it to be searchable. Before the delete it passes read-repair.
	const r = await write("k", "v");
	assert.equal(r.status, 201);
	const fact = await r.json();
	const before = await (
		await fetch(`${base}/api/memory/search?tenant=demo&q=k`)
	).json();
	assert.ok(
		JSON.stringify(before).includes('"k"'),
		"control: mirror hit passes read-repair while the store has the fact",
	);

	writeFileSync(logFile, ""); // reset the receipt log for a clean assertion
	const del = await fetch(`${base}/api/memory/${fact.id}?tenant=demo`, {
		method: "DELETE",
	});
	assert.equal(del.status, 200);
	const sqlLog = readFileSync(logFile, "utf8");
	assert.match(
		sqlLog,
		/DELETE FROM angelagent_facts/i,
		"mirror delete never reached the vector index - delete is single-write",
	);
	assert.ok(
		sqlLog.includes("'k'"),
		"the mirror delete is not for the deleted fact's key",
	);

	// The stub STILL returns its fixed row — the exact shape of a legacy
	// stale mirror row (what every release before v0.44.12 left behind). Read-repair
	// must drop it now that the store no longer has the fact.
	const after = await (
		await fetch(`${base}/api/memory/search?tenant=demo&q=k`)
	).json();
	assert.deepEqual(
		after,
		[],
		`deleted fact still searchable via the mirror: ${JSON.stringify(after)}`,
	);
});

test("C-PV6 mirror-delete outage stays fail-soft (store is authoritative)", async () => {
	setMode("ok");
	const r = await write("failsoft-del", "x");
	assert.equal(r.status, 201);
	const fact = await r.json();
	setMode("down"); // mirror unreachable at delete time
	const del = await fetch(`${base}/api/memory/${fact.id}?tenant=demo`, {
		method: "DELETE",
	});
	assert.equal(
		del.status,
		200,
		"mirror outage must not fail the delete - the store is authoritative",
	);
	assert.equal(
		store.getFact(fact.id),
		null,
		"authoritative delete did not happen during the mirror outage",
	);
});
