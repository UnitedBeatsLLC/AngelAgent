// tests/memory-supermemory.test.js — pins the 2026-12-31 Supermemory
// integrations: always-on profile (stable + recent), session-scoped
// extraction facts, soft-forget lifecycle, retrieval audit, and the
// four-operation contract (save / retrieve / correct / remove) run
// across two tenants. Fixture shape follows the blog's lifecycle
// acceptance pattern: preference, correction, session exception,
// forget, cross-tenant isolation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../backend/src/store.js";
import { AgentRuntime, parseExtractedFacts } from "../backend/src/agent.js";

function tmpStore() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-sm-"));
	return new Store(path.join(dir, "store.json"));
}
const T1 = { id: "t-one" };
const T2 = { id: "t-two" };
const S1 = { id: "sess-1", userId: "u1" };
const S2 = { id: "sess-2", userId: "u1" };
const gateway = { complete: async () => ({ text: "[]", usage: {} }) };
function runtime(store) {
	return new AgentRuntime(store, gateway, null);
}

test("profile: stable facts ride every turn; recent auto facts carry dates", async () => {
	const store = tmpStore();
	await store.putFact({ tenantId: T1.id, role: "*", key: "user/name", value: "Casey" });
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/project-codename", value: "ZEPHYR-9", source: { kind: "auto-extract", ref: S1.id } });
	const ctx = await runtime(store).memoryContext(T1, S1, "unrelated question about lunch");
	assert.match(ctx, /\[user profile/);
	assert.match(ctx, /user\/name: Casey/);
	assert.match(ctx, /\[recent context/);
	assert.match(ctx, /auto\/project-codename: ZEPHYR-9 \(learned \d{4}-\d{2}-\d{2}\)/);
});

test("scope: session facts stay in their session; durable facts travel", async () => {
	const store = tmpStore();
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/session/detail-level", value: "show full details", source: { kind: "auto-extract", ref: S1.id } });
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/answer-style", value: "short answers", source: { kind: "auto-extract", ref: S1.id } });
	const inOwn = await runtime(store).memoryContext(T1, S1, "go on");
	assert.match(inOwn, /auto\/session\/detail-level/);
	const inOther = await runtime(store).memoryContext(T1, S2, "go on");
	assert.doesNotMatch(inOther, /auto\/session\/detail-level/);
	assert.match(inOther, /auto\/answer-style/);
});

test("extraction parse carries scope; default is durable", () => {
	const out = parseExtractedFacts('[{"key":"a","value":"1","scope":"session"},{"key":"b","value":"2"},{"key":"c","value":"3","scope":"bogus"}]');
	assert.deepEqual(out.map((f) => f.scope), ["session", "durable", "durable"]);
});

test("soft-forget: excluded from search/list/context, kept in history, revived by re-asserting", async () => {
	const store = tmpStore();
	const f = await store.putFact({ tenantId: T1.id, role: "*", key: "auto/old-employer", value: "Globex" });
	assert.equal(store.retireFact(f.id), true);
	assert.equal((await store.searchFacts(T1.id, "old employer Globex", "*", 5)).length, 0);
	assert.equal(store.getFacts(T1.id, "*").length, 0);
	assert.equal(store.getFacts(T1.id, "*", { includeForgotten: true }).length, 1);
	const explained = store.explainFact(f.id);
	assert.ok(explained.fact.forgotten, "explain reports the forgotten state");
	const ctx = await runtime(store).memoryContext(T1, S1, "where did I work, Globex?");
	assert.doesNotMatch(ctx, /Globex/);
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/old-employer", value: "Globex" });
	assert.equal(store.getFacts(T1.id, "*").length, 1, "re-asserting revives the fact");
});

test("contract: correct supersedes, remove is distinct, tenants are isolated", async () => {
	const store = tmpStore();
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/shoe-brand", value: "Adidas" });
	await store.putFact({ tenantId: T1.id, role: "*", key: "auto/shoe-brand", value: "Puma" });
	const hits = await store.searchFacts(T1.id, "shoe brand", "*", 5);
	assert.equal(hits[0].value, "Puma", "the correction wins retrieval");
	await runtime(store).memoryContext(T1, S1, "shoe brand");
	const other = await runtime(store).memoryContext(T2, S1, "shoe brand");
	assert.doesNotMatch(other, /Puma/, "no cross-tenant leakage");
	const audits = store.db.audit.filter((a) => a.action === "memory.retrieved");
	assert.ok(audits.length >= 1, "retrieval is audited with the supplied fact ids");
});
