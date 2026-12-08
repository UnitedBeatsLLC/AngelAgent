// pgvector fail-soft fault harness — the last unchecked backlog item from the
// docs/BOUNDARIES.md failure-mode list, now executable evidence (same
// philosophy as fault-injection.test.js: inject a real fault, assert the
// contract under it).
//
// The boundary being pinned: PgVectorStore is the SPEC B2 production target
// for tenant L2 memory (per-VM Postgres over the vsock guest agent). When its
// transport breaks — psql missing, database down, garbage output, a hang —
// the component must (a) fail LOUD and descriptively at method level,
// (b) keep health() fail-soft, (c) bound a hanging child (kill path),
// (d) leave no poisoned state: recovery needs no restart.
//
// SCOPE NOTE (updated 2026-12-08): PgVectorStore IS composed now - server.js
// writes store.putFact first (authoritative) and pg.indexFact best-effort.
// The composition-level contract promised below lives in
// pgvector-composition.test.js right beside this file (C-PV1..C-PV4: no data
// loss on outage, the index really receives writes, search fail-soft, no
// embedding leak). What is pinned here is the component contract that
// composition relies on.
//
// The stub psql is the module's own test seam (a `.mjs` psql path runs through
// process.execPath — see PgVectorStore.run). Mode control file beside the stub
// switches behavior per call: ok | down | garbage | hang.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { PgVectorStore } = await import("../src/pgvector.js");
const { embedText } = await import("../src/store.js");

function makeStub() {
	const dir = mkdtempSync(join(tmpdir(), "angelagent-pgfailsoft-"));
	const stub = join(dir, "psql-stub.mjs");
	writeFileSync(
		stub,
		`import fs from 'node:fs';
const mode = fs.readFileSync(new URL('./mode.txt', import.meta.url), 'utf8').trim();
if (mode === 'hang') { await new Promise(r => setTimeout(r, 8000)); }
if (mode === 'down') { process.stderr.write('connection refused: server down'); process.exit(2); }
const sql = process.argv[process.argv.indexOf('-c') + 1] || '';
if (mode === 'garbage') { console.log('{truncated-row'); process.exit(0); }
if (sql.startsWith('SELECT 1')) console.log('1');
else if (sql.includes('COALESCE')) console.log(JSON.stringify([{
  tenant_id: 'demo', role: '*', key: 'k', value: 'v',
  embedding: ${JSON.stringify(embedText("k v"))}
}]));
else console.log('');`,
	);
	const modeFile = join(dir, "mode.txt");
	writeFileSync(modeFile, "ok");
	return { dir, stub, setMode: (m) => writeFileSync(modeFile, m) };
}

// F-PV1: psql binary MISSING (ENOENT) — the "tool is not installed" fault.
test("F-PV1 psql missing: run() rejects descriptively, health() stays fail-soft", async () => {
	const pg = new PgVectorStore({ psql: "/nonexistent/psql-not-here" });
	await assert.rejects(() => pg.run("SELECT 1"), /psql failed/);
	const h = await pg.health();
	assert.equal(h.ok, false);
	assert.match(String(h.error), /psql failed/);
});

// F-PV2: database OUTAGE (non-zero exit with stderr) — the mid-soak "stream
// death" class of fault against the vector store.
test("F-PV2 database down: index + search reject loudly, never silent", async () => {
	const { stub, setMode } = makeStub();
	setMode("down");
	const pg = new PgVectorStore({ psql: stub });
	await assert.rejects(
		() => pg.indexFact({ tenantId: "demo", key: "k", value: "v" }),
		/psql failed: .*server down/,
	);
	await assert.rejects(() => pg.search("demo", "q"), /psql failed/);
});

// F-PV3: GARBAGE rows back from psql — the guarded-parse path (a truncated
// response must surface as the descriptive error, never a raw SyntaxError).
test("F-PV3 garbage rows: search() rejects with the guarded parse error", async () => {
	const { stub, setMode } = makeStub();
	setMode("garbage");
	const pg = new PgVectorStore({ psql: stub });
	await assert.rejects(
		() => pg.search("demo", "q"),
		/fact rows were not valid JSON/,
	);
});

// F-PV4: HANGING psql — execFile must kill the child at timeoutMs and reject;
// a hung transport must never wedge the caller indefinitely.
test("F-PV4 hanging psql: killed at the timeout, bounded wall time", async () => {
	const { stub, setMode } = makeStub();
	setMode("hang");
	const pg = new PgVectorStore({ psql: stub, timeoutMs: 300 });
	const t0 = Date.now();
	await assert.rejects(() => pg.run("SELECT 1"), /psql failed/);
	const elapsed = Date.now() - t0;
	assert.ok(elapsed < 5000, `kill path took ${elapsed}ms — must be bounded`);
});

// F-PV5: RECOVERY — the outage must be transient: the same instance works
// once the transport recovers, no restart, no poisoned state.
test("F-PV5 recovery: same store instance works after the outage clears", async () => {
	const { stub, setMode } = makeStub();
	const pg = new PgVectorStore({ psql: stub });
	setMode("down");
	await assert.rejects(() => pg.health().then((h) => {
		if (!h.ok) throw new Error(h.error);
	}), /server down/);
	setMode("ok");
	assert.deepEqual(await pg.health(), { ok: true });
	await pg.indexFact({ tenantId: "demo", key: "k", value: "v" });
	const hits = await pg.search("demo", "k");
	assert.equal(hits[0].key, "k");
	assert.ok(hits[0].score > 0);
});
