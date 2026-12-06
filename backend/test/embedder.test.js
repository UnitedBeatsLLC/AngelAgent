// Embedder seam tests (2026-12-06 consensus step 1, flag-gated scaffold).
//
// Covers the acceptance gates the consensus set for the swap:
//   - flag-off parity (behavior identical to the pre-swap hash embedder)
//   - model transport works through the CLI contract (fake bin fixture)
//   - model-down degrades to hash (never drops a write, never throws)
//   - the no-mix rule: cosine only within one embedder's vectors
//   - keyword-only scoring still works when vectors are not comparable
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { hashEmbed, embedTextAsync, EMBED_HASH, EMBED_MODEL } = await import("../src/embedder.js");
const { SqliteStore } = await import("../src/sqlite-store.js");

// Fake model runner: a Node script that reads text on stdin and prints a fixed
// 384-dim unit vector. Runs through the real CLI transport via the
// ANGELAGENT_EMBEDDER_ARGS mechanism (`node runner.js`) so the fixture works
// on Windows too (spawn cannot execute a bare shebang script there).
function fakeModelBin() {
	const dir = mkdtempSync(join(tmpdir(), "angelagent-embedbin-"));
	const script = join(dir, "embed.js");
	writeFileSync(
		script,
		"let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{\n" +
			"  const v=new Array(384).fill(0); v[0]=1;\n" +
			"  process.stdout.write(JSON.stringify(v));\n" +
			"});\n",
	);
	return { bin: process.execPath, args: script };
}

function useFakeModel() {
	const { bin, args } = fakeModelBin();
	process.env.ANGELAGENT_EMBEDDER = "model";
	process.env.ANGELAGENT_EMBEDDER_BIN = bin;
	process.env.ANGELAGENT_EMBEDDER_ARGS = args;
}

function clearModelEnv() {
	delete process.env.ANGELAGENT_EMBEDDER;
	delete process.env.ANGELAGENT_EMBEDDER_BIN;
	delete process.env.ANGELAGENT_EMBEDDER_ARGS;
}

function freshStore() {
	const dir = mkdtempSync(join(tmpdir(), "angelagent-embed-store-"));
	// SqliteStore extends Store, so the async embedder seam is inherited.
	return new SqliteStore(join(dir, "db.sqlite"));
}

test("flag-off: embedTextAsync is the hash embedder, tagged fnv-hash-v1", async () => {
	delete process.env.ANGELAGENT_EMBEDDER;
	delete process.env.ANGELAGENT_EMBEDDER_BIN;
	const a = await embedTextAsync("hello world");
	assert.equal(a.model, EMBED_HASH);
	assert.deepEqual(a.vector, hashEmbed("hello world"));
	assert.equal(a.vector.length, 384);
});

test("model flag: CLI transport returns the model vector, tagged minilm-onnx-v1", async () => {
	useFakeModel();
	try {
		const a = await embedTextAsync("anything");
		assert.equal(a.model, EMBED_MODEL);
		assert.equal(a.vector[0], 1); // fixture's fixed unit vector
		assert.equal(a.vector.length, 384);
	} finally {
		clearModelEnv();
	}
});

test("model-down: missing binary degrades to hash, never throws", async () => {
	process.env.ANGELAGENT_EMBEDDER = "model";
	process.env.ANGELAGENT_EMBEDDER_BIN = join(tmpdir(), "no-such-embedder-bin");
	try {
		const a = await embedTextAsync("degraded");
		assert.equal(a.model, EMBED_HASH); // honest tag: the model was down
		assert.deepEqual(a.vector, hashEmbed("degraded"));
	} finally {
		clearModelEnv();
	}
});

test("model-down: garbage output degrades to hash (fail closed on shape)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "angelagent-embedbad-"));
	const script = join(dir, "embed.js");
	writeFileSync(script, "process.stdout.write('not json');\n");
	process.env.ANGELAGENT_EMBEDDER = "model";
	process.env.ANGELAGENT_EMBEDDER_BIN = process.execPath;
	process.env.ANGELAGENT_EMBEDDER_ARGS = script;
	try {
		const a = await embedTextAsync("bad");
		assert.equal(a.model, EMBED_HASH);
	} finally {
		clearModelEnv();
	}
});

test("no-mix rule: cosine only within one embedder's vectors", async () => {
	const store = freshStore();
	// hash-tagged fact (flag off at write time)
	await store.putFact({ tenantId: "t", key: "alpha", value: "the quick brown fox" });
	// model-tagged fact (flag on at write time)
	useFakeModel();
	let modelFact;
	try {
		modelFact = await store.putFact({ tenantId: "t", key: "beta", value: "the quick brown fox" });
	} finally {
		clearModelEnv();
	}
	assert.equal(modelFact.embeddingModel, EMBED_MODEL);

	// Query embeds as hash (flag off): the model fact must NOT get vector credit
	// (its fixture vector is e1 - cosine against any hash query is meaningless),
	// but keyword scoring still applies to both.
	const hits = await store.searchFacts("t", "quick brown");
	const alpha = hits.find(h => h.key === "alpha");
	const beta = hits.find(h => h.key === "beta");
	assert.ok(alpha && beta, "both facts still reachable via keyword");
	assert.ok(alpha.score > beta.score, "same-model fact outscores the cross-model fact");
});

test("search returns no raw vectors and honors limit", async () => {
	const store = freshStore();
	for (let i = 0; i < 5; i++) await store.putFact({ tenantId: "t", key: `k${i}`, value: "common term" });
	const hits = await store.searchFacts("t", "common", "*", 2);
	assert.equal(hits.length, 2);
	for (const h of hits) {
		assert.equal(h.embedding, undefined);
		assert.equal(h.embeddingModel, undefined);
	}
});
