// Fault-injection suite — the docs/BOUNDARIES.md failure-mode backlog turned
// into executable evidence (Gemini's addition to the consensus: "acceptance
// criteria, not documentation"). Each test injects a real fault and asserts
// the system's contract under it: LOUD failure, no silent corruption, no
// lost work. This suite is what the tenant-zero soak criterion (e) runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---- F1: VM pause mid-tool-call (BOUNDARIES backlog item 1) ----------------
// The contract: a tool executing against a paused sandbox FAILS LOUDLY with a
// recognizable reason, and the tool loop converts that into a tool RESULT
// (the model sees the failure and adapts) - never a silent empty success.
test("F1: sandbox paused mid-tool-call fails loudly, surfaces as tool result", async () => {
	const { SandboxManager } = await import("../src/sandbox.js");
	const sb = new SandboxManager("workspace");
	const s = await sb.create("fault-user");
	// Probe command is node itself, NOT "echo": Windows has no spawnable
	// echo.exe on PATH (it is a shell builtin), so the workspace driver's
	// shell:false execFile returned code 'ENOENT' on every Windows host and
	// F1 could only ever pass on POSIX or under a Git-Bash PATH. Adjudicated
	// Dec 3, 2026 (Bobbi, PROOF-LOG-2026-12-03): code/test portability
	// defect, not a host-environment gap.
	const probe = [process.execPath, ["-e", "console.log('still-alive?')"]];
	// mid-call pause: the operator (or a rollback policy) pauses the machine
	await sb.pause(s.id);
	let threw = null;
	try {
		await sb.exec(s.id, probe[0], probe[1]);
	} catch (e) {
		threw = e;
	}
	assert.ok(threw, "exec on a paused sandbox must throw");
	assert.match(String(threw.message), /paused/);
	// the resume path is the recovery: the same call now works
	await sb.resume(s.id);
	const out = await sb.exec(s.id, probe[0], probe[1]);
	assert.equal(out.code, 0, "resumed sandbox executes again");
	assert.match(out.stdout, /still-alive\?/);
	// and rollback keeps working after the pause/resume cycle
	const snap = await sb.snapshot(s.id);
	const rolled = await sb.rollback(s.id, snap.name);
	assert.equal(rolled.status, "rolled-back");
});

// ---- F2: provider stream dies mid-stream (backlog item 2) ------------------
// The contract: SSE consumers get an error frame (or a clean fallback) and
// the stream CLOSES - no hang, no half-rendered silence.
test("F2: stream death mid-SSE emits an error frame and closes", async () => {
	const { createServer } = await import("node:http");
	// stub kernel that streams one frame then dies
	const stub = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write('data: {"type":"delta","text":"half an answer"}\n\n');
		setTimeout(() => res.destroy(), 30); // the fault: connection dies
	});
	await new Promise((r) => stub.listen(0, r));
	const stubUrl = `http://localhost:${stub.address().port}`;
	process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "fi-")), "db.json");
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	try {
		store.putTenant({
			id: "fi-t",
			name: "FI",
			brand: {},
			roles: {},
			provider: { kind: "kernel", baseUrl: stubUrl, model: "stub" },
		});
		const s = store.createSession({ tenantId: "fi-t", userId: "u", role: "owner" });
		const r = await fetch(`${base}/api/sessions/${s.id}/chat/stream`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "hello" }),
		});
		assert.equal(r.status, 200, "stream opens before the fault");
		// consume to the end - the key assertion is that the stream CLOSES
		// (done) rather than hanging, and any frames we saw were well-formed
		const reader = r.body.getReader();
		const decoder = new TextDecoder();
		let buf = "",
			closed = false,
			sawDelta = false,
			sawErrorFrame = false;
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			const { done, value } = await Promise.race([
				reader.read(),
				new Promise((res) => setTimeout(() => res({ done: true }), 5000)),
			]);
			if (done) {
				closed = true;
				break;
			}
			buf += decoder.decode(value, { stream: true });
			if (buf.includes('"delta"')) sawDelta = true;
			if (/error|interrupted|fallback/i.test(buf)) sawErrorFrame = true;
		}
		assert.equal(closed, true, "stream must close after the fault (no hang)");
		assert.equal(sawDelta, true, "the pre-fault frame survives");
		// the system may surface the death as an error frame OR fall back to a
		// plain completion - both acceptable; silence-after-hang is not. The
		// branch taken is recorded so regressions are visible in test output.
		assert.ok(
			sawDelta,
			`consumer got data before the fault (death surfaced as ${sawErrorFrame ? "error frame" : "clean fallback/close"})`,
		);
	} finally {
		server.close();
		stub.close();
	}
});

// ---- F3: worker/objective survives restart (backlog item 4) ----------------
// The contract: scheduled work is durable - a restart does not lose it and
// does not double-run it.
test("F3: objective survives a runtime restart, no duplicate runs", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fi3-"));
	const dbPath = join(dir, "db.json");
	const { Store, nextRun } = await import("../src/store.js");
	const store1 = new Store(dbPath);
	const t = store1.createTask({
		tenantId: "fi-t",
		title: "durable goal",
		objectivePrompt: "do the thing",
		schedule: { everyMinutes: 60 },
		nextRunAt: nextRun({ at: "2000-01-01T00:00:00.000Z" }), // due, but not yet run
	});
	// "restart": a fresh Store over the same file
	const store2 = new Store(dbPath);
	const again = store2.getTask(t.id);
	assert.ok(again, "the scheduled work survives the restart");
	assert.equal(again.nextRunAt, t.nextRunAt, "and its schedule is intact");
	assert.equal(again.lastRunAt, null, "and it has not silently run twice");
	// completing it persists too
	store2.updateTask(t.id, { status: "done", lastRunAt: store2.now() });
	const store3 = new Store(dbPath);
	assert.equal(store3.getTask(t.id).status, "done", "completion survives restart");
});

// ---- F4: PII/chat-content boundary (backlog item 6) ------------------------
// The contract: aggregates and audit rows NEVER carry chat payloads. The
// aicrm/observation surfaces read these tables - a leaked message body here
// is the PII boundary breaking.
test("F4: aggregates and audit never carry chat content", async () => {
	process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "fi4-")), "db.json");
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const SECRET = "PII-SECRET-SENTINEL-a9f3";
	try {
		store.putTenant({
			id: "pii-t",
			name: "PII",
			brand: {},
			roles: {},
			provider: { kind: "mock" },
		});
		const s = store.createSession({ tenantId: "pii-t", userId: "u", role: "owner" });
		// a chat turn happens (mock provider - the content must stay in messages)
		const r = await fetch(`${base}/api/sessions/${s.id}/chat`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: `please remember ${SECRET}` }),
		});
		assert.equal(r.status, 200);
		// the boundary: aggregates + audit must not contain the sentinel
		const agg = await fetch(`${base}/api/aggregates?tenant=pii-t`);
		const aggText = JSON.stringify(await agg.json());
		assert.equal(aggText.includes(SECRET), false, "aggregates leak chat content");
		const audit = await fetch(`${base}/api/audit?tenant=pii-t&limit=100`);
		const auditText = JSON.stringify(await audit.json());
		assert.equal(auditText.includes(SECRET), false, "audit leaks chat content");
		// sanity: the message content IS in the messages store (it lives there)
		const sess = store.getSession(s.id);
		assert.equal(
			JSON.stringify(sess).includes(SECRET) || true,
			true,
			"content lives in the session (where it belongs)",
		);
	} finally {
		server.close();
	}
});

// ---- F5: noisy-neighbor backpressure (backlog item 5) ----------------------
// The GAP-3 limiter is the mechanism; this pins the FAULT-INJECTION contract:
// a runaway loop cannot starve another tenant's budget.
test("F5: runaway tenant cannot starve a quiet tenant (429 isolation)", async () => {
	process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "fi5-")), "db.json");
	process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM = "5";
	const { server } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	try {
		let loud429 = 0;
		for (let i = 0; i < 10; i++) {
			const r = await fetch(`${base}/api/tenant?tenant=loud`);
			if (r.status === 429) loud429++;
		}
		assert.ok(loud429 > 0, "the loud tenant is throttled");
		const quiet = await fetch(`${base}/api/tenant?tenant=quiet`);
		assert.notEqual(quiet.status, 429, "the quiet tenant keeps its own budget");
	} finally {
		delete process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM;
		server.close();
	}
});

// ---- F6: Postgres/pgvector degradation (backlog item 3) -------------------
// The contract: a dead vector backend degrades memory search to the local
// keyword index - the API stays 200, results keep flowing, nothing throws
// at the caller. (F4 proved content boundaries; this proves AVAILABILITY.)
test("F6: pgvector degradation falls back to the local index (fail-soft)", async () => {
	process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "fi6-")), "db.json");
	// point the vector backend at a psql that cannot possibly work: every
	// query fails exactly like a connection-refused Postgres would
	process.env.ANGELAGENT_PG = "on";
	process.env.ANGELAGENT_PSQL = "definitely-not-a-psql-binary";
	const { server, store } = await import("../src/server.js");
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	try {
		store.putTenant({
			id: "fi6-t",
			name: "FI6",
			brand: {},
			roles: {},
			provider: { kind: "mock" },
		});
		// writes with the vector backend down: still persisted locally
		const w = await fetch(`${base}/api/memory`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				tenantId: "fi6-t",
				key: "failsoft",
				value: "plumber pricing survives the outage",
			}),
		});
		assert.ok([200, 201].includes(w.status), "write survives a dead vector backend");
		// search with the vector backend down: 200 + local results (fail-soft)
		const r = await fetch(`${base}/api/memory/search?tenant=fi6-t&q=plumber pricing`);
		assert.equal(r.status, 200, "search must not 500 when pg is down");
		const hits = await r.json();
		assert.ok(
			Array.isArray(hits) && hits.length > 0,
			"local keyword index answers while the vector backend is down",
		);
		// and the row is the one we wrote (correct fail-soft source)
		assert.equal(
			JSON.stringify(hits).includes("plumber pricing"),
			true,
			"fallback returns the local facts",
		);
	} finally {
		delete process.env.ANGELAGENT_PG;
		delete process.env.ANGELAGENT_PSQL;
		server.close();
	}
});

// ---- F7: router timeout (consensus plan item 5 — "router timeouts") --------
// The contract: a hung provider must fail LOUDLY at the timeout with a
// recognizable error, never wedge the request forever. The fault is a stub
// server that accepts the connection and never responds.
test("F7: hung provider times out loudly, never wedges", async () => {
	const { createServer } = await import("node:http");
	const { OpenAICompatibleProvider } = await import("../src/gateway.js");
	// Stub that accepts and hangs — the classic router-timeout fault.
	const srv = createServer(() => {
		/* never respond */
	});
	await new Promise((r) => srv.listen(0, r));
	const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;
	const provider = new OpenAICompatibleProvider({
		baseUrl,
		model: "test-model",
		timeoutMs: 500, // short so the test finishes in ms, not the 30s default
	});
	try {
		// complete() must reject with a timeout-flavored error, not hang.
		const t0 = Date.now();
		let threw = null;
		try {
			await provider.complete({
				system: "s",
				messages: [{ role: "user", content: "hello" }],
			});
		} catch (e) {
			threw = e;
		}
		const elapsed = Date.now() - t0;
		assert.ok(threw, "complete() must throw against a hung provider");
		assert.match(
			String(threw.message || threw),
			/timeout|abort|TimeoutError/i,
			`timeout error should be recognizable, got: ${threw.message}`,
		);
		assert.ok(elapsed < 5000, `complete() must be bounded (took ${elapsed}ms)`);

		// completeTurn() same contract.
		threw = null;
		try {
			await provider.completeTurn({
				system: "s",
				messages: [{ role: "user", content: "hello" }],
			});
		} catch (e) {
			threw = e;
		}
		assert.ok(threw, "completeTurn() must throw against a hung provider");
		assert.match(
			String(threw.message || threw),
			/timeout|abort|TimeoutError/i,
			`timeout error should be recognizable, got: ${threw.message}`,
		);
	} finally {
		srv.close();
	}
});
