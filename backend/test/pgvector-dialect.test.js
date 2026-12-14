// pgvector dialect migration (TODO L136 remainder) — pins the native
// `vector(384)` + `<=>` path against the stock `REAL[]` + JS-cosine fallback.
//
// The contract (backend/src/pgvector.js header): the schema keeps embeddings
// in REAL[] so it works on stock Postgres without the extension, and migrates
// to `vector(384)` + `<=>` distance when pgvector IS installed — same
// table/columns. The dialect is a property of the Postgres installation (the
// guest image), not the tenant, so it is probed once at ensureSchema time and
// shared by every tenant on that image.
//
// Detection is `SELECT to_regtype('vector')` — a type lookup, never a silent
// CREATE EXTENSION (installing extensions is a superuser/ops decision). A
// probe that errors fails soft to the REAL[] dialect.
//
// Test seam: the same `.mjs` psql stub the failsoft suite uses (a `.mjs` psql
// path runs through process.execPath — see PgVectorStore.run). A mode file
// selects "pgvector" (extension present) or "stock" (absent), and a SQL
// receipt log is the only honest way to assert which dialect shipped.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { PgVectorStore } = await import("../src/pgvector.js");
const { embedText } = await import("../src/store.js");

function makeStub() {
	const dir = mkdtempSync(join(tmpdir(), "angelagent-pgvec-"));
	const stub = join(dir, "psql-stub.mjs");
	const modeFile = join(dir, "mode.txt");
	const coltypeFile = join(dir, "coltype.txt");
	const logFile = join(dir, "sql.log");
	writeFileSync(modeFile, "pgvector");
	writeFileSync(coltypeFile, "USER-DEFINED");
	writeFileSync(logFile, "");
	writeFileSync(
		stub,
		`import fs from 'node:fs';
const mode = fs.readFileSync(new URL('./mode.txt', import.meta.url), 'utf8').trim();
const coltype = fs.readFileSync(new URL('./coltype.txt', import.meta.url), 'utf8').trim();
const sql = process.argv[process.argv.indexOf('-c') + 1] || '';
fs.appendFileSync(new URL('./sql.log', import.meta.url), sql + '\\n');
if (sql.includes('to_regtype')) { console.log(mode === 'pgvector' ? 'vector' : ''); process.exit(0); }
if (sql.includes('information_schema.columns')) { console.log(coltype); process.exit(0); }
if (sql.startsWith('SELECT 1')) { console.log('1'); process.exit(0); }
if (sql.includes('COALESCE')) {
  const rows = mode === 'pgvector'
    ? [{ tenant_id: 'demo', role: '*', key: 'k', value: 'v', vec_sim: 0.9 }]
    : [{ tenant_id: 'demo', role: '*', key: 'k', value: 'v', embedding: ${JSON.stringify(embedText("k v"))} }];
  console.log(JSON.stringify(rows));
  process.exit(0);
}
console.log('');`,
	);
	return {
		dir,
		stub,
		logFile,
		setMode: (m) => writeFileSync(modeFile, m),
		setColtype: (c) => writeFileSync(coltypeFile, c),
		log: () => readFileSync(logFile, "utf8"),
		resetLog: () => writeFileSync(logFile, ""),
	};
}

// V-D1: probe finds pgvector -> schema uses native vector(384).
test("V-D1 pgvector present: ensureSchema creates embedding vector(384)", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("pgvector");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	resetLog();
	await pg.ensureSchema();
	assert.equal(pg.vectorEnabled, true, "probe must detect the extension");
	assert.equal(pg.vectorMode, "pgvector");
	assert.match(log(), /CREATE TABLE IF NOT EXISTS angelagent_facts/i);
	assert.match(log(), /embedding\s+vector\(384\)\s+NOT NULL/i);
	assert.doesNotMatch(log(), /embedding\s+REAL\[\]/i);
});

// V-D2: probe finds nothing -> schema stays on stock REAL[].
test("V-D2 pgvector absent: ensureSchema keeps embedding REAL[]", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("stock");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	resetLog();
	await pg.ensureSchema();
	assert.equal(pg.vectorEnabled, false, "absent extension must fall back");
	assert.equal(pg.vectorMode, "real");
	assert.match(log(), /embedding\s+REAL\[\]\s+NOT NULL/i);
	assert.doesNotMatch(log(), /vector\(384\)/i);
});

// V-D3: a probe that ERRORS (bad psql, down database) fails soft to REAL[] —
// never throws out of ensureSchema, never half-selects a dialect.
test("V-D3 probe error fails soft to the REAL[] dialect", async () => {
	const pg = new PgVectorStore({
		psql: "/nonexistent/psql-not-here",
		vector: "auto",
	});
	// ensureSchema itself will reject (psql is missing) — the point is that
	// _detectVector does not throw BEFORE the create, and the resolved dialect
	// is the safe one.
	await assert.rejects(() => pg.ensureSchema(), /psql failed/);
	// After the failed probe the dialect is resolved to real, not left hanging.
	assert.equal(pg.vectorEnabled, false);
});

// V-D4: indexFact emits a ::vector literal in the pgvector dialect.
test("V-D4 indexFact writes '::vector' under pgvector", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("pgvector");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	await pg.ensureSchema();
	resetLog();
	await pg.indexFact({ tenantId: "demo", key: "k", value: "v" });
	assert.match(log(), /::vector/);
	assert.doesNotMatch(log(), /::real\[\]/);
});

// V-D5: indexFact keeps the ARRAY[...]::real[] literal on the stock path.
test("V-D5 indexFact writes '::real[]' under stock", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("stock");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	await pg.ensureSchema();
	resetLog();
	await pg.indexFact({ tenantId: "demo", key: "k", value: "v" });
	assert.match(log(), /::real\[\]/);
	assert.doesNotMatch(log(), /::vector/);
});

// V-D6: search computes the vector component with <=> (and returns vec_sim)
// in the pgvector dialect — the native operator does the distance work.
test("V-D6 search uses '<=>' + vec_sim under pgvector", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("pgvector");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	await pg.ensureSchema();
	resetLog();
	const hits = await pg.search("demo", "k v");
	assert.match(log(), /<=>/);
	assert.match(log(), /vec_sim/);
	assert.equal(hits.length, 1);
	// Scoring contract is unchanged: 0.5*keyword + 0.5*vec_sim. "k v" matches
	// both terms -> keyword 1.0; vec_sim 0.9 -> 0.5 + 0.45 = 0.95.
	assert.equal(hits[0].score, 0.95);
	assert.equal(hits[0].key, "k");
});

// V-D7: search keeps the JS-cosine over the embedding round-trip on the
// stock path, and the score still follows the same blend.
test("V-D7 search uses JS cosine over embedding under stock", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("stock");
	const pg = new PgVectorStore({ psql: stub, vector: "auto" });
	await pg.ensureSchema();
	resetLog();
	const hits = await pg.search("demo", "k v");
	assert.doesNotMatch(log(), /<=>/);
	assert.match(log(), /embedding/);
	assert.equal(hits.length, 1);
	// keyword 1.0 (both terms match "k v"); cosine of a vector with itself is
	// 1.0 -> 0.5 + 0.5 = 1.0.
	assert.equal(hits[0].score, 1);
});

// V-D8: the REAL[] -> vector(384) migration ALTER fires only when the column
// is still an array type. An already-migrated table must NOT be rewritten.
test("V-D8 migration ALTER only for a lingering REAL[] column", async () => {
	const { stub, setMode, setColtype, log, resetLog } = makeStub();
	setMode("pgvector");

	// Case A: column is still ARRAY -> ALTER fires.
	setColtype("ARRAY");
	const pgA = new PgVectorStore({ psql: stub, vector: "auto" });
	resetLog();
	await pgA.ensureSchema();
	assert.match(
		log(),
		/ALTER TABLE angelagent_facts ALTER COLUMN embedding TYPE vector\(384\)/i,
		"a lingering REAL[] column must be migrated in place",
	);

	// Case B: column is already USER-DEFINED (vector) -> no ALTER. Running it
	// would needlessly rewrite the table.
	setColtype("USER-DEFINED");
	const pgB = new PgVectorStore({ psql: stub, vector: "auto" });
	resetLog();
	await pgB.ensureSchema();
	assert.doesNotMatch(log(), /ALTER TABLE/i);
});

// V-D9: an explicit constructor dialect overrides the probe entirely —
// the test seam never talks to the database about dialect at all.
test("V-D9 forced dialect skips detection", async () => {
	const { stub, setMode, log, resetLog } = makeStub();
	setMode("stock"); // probe would say 'real'...
	const pg = new PgVectorStore({ psql: stub, vector: "pgvector" }); // ...but we force pgvector
	resetLog();
	await pg.ensureSchema();
	assert.equal(pg.vectorEnabled, true);
	assert.match(log(), /embedding\s+vector\(384\)/i);
	assert.doesNotMatch(log(), /to_regtype/i, "forced dialect must not probe");
});
