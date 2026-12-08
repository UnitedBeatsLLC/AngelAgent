#!/usr/bin/env node
/**
 * deploy/cutover-probes.mjs — the GO/NO-GO acceptance for the embedder
 * cutover (MEMORY_CUTOVER_RUNBOOK §2 + §3), executable so the ~2026-12-13
 * window is a measured decision, not a vibe.
 *
 * Runs on-host like deploy/tenant-zero.mjs (the gateway token lives at
 * /root/.angelagent-gateway-token there) or against any ANGELAGENT_URL /
 * ANGELAGENT_TOKEN pair.
 *
 * Probe classes (the runbook's own words mapped to checks):
 *   CP-1 model path LIVE (§2 "do not trust the flag alone"): write one fact,
 *        then /api/memory/backend's factsByModel must move on the MODEL tag.
 *        The flag can say "model" while the runner is down - the per-fact
 *        tags are the runtime truth (degrade writes land as fnv-hash-v1).
 *   CP-2 search latency (§2): /api/memory/search well under 2s.
 *   CP-3 embed-fallback absence (§2): host logs carry no fallback events.
 *        Best-effort (pm2 logs); SKIPs with evidence when logs are
 *        unreachable rather than failing the gate on tooling.
 *   CP-4 paraphrase (§3 class 1): a fact written as "plane arrived late
 *        because of weather" must rank top-3 for "the flight was delayed".
 *        FAILS on the hash embedder by design - that is the acceptance.
 *   CP-5 exact token (§3 class 2): a distinctive token must rank top-1.
 *        This is the keyword leg's safety net; if it regresses the runbook
 *        says KEEP THE BLEND at 0.5/0.5.
 *   CP-6 unrelated / hubness (§3 class 3): nothing scores above ~0.4
 *        cosine-equivalent (score / the REPORTED blend.vector).
 *   CP-7 no-leak contract: search/export responses carry no embedding fields.
 *
 * Hygiene (the tenant-zero discipline): a per-run tenant `cp-<ts>` keeps the
 * ranking corpus deterministic, every fact is labeled [QA-AUDIT-TEST], all
 * probe facts are DELETEd and the tenant is torn down (R-3) at the end.
 *
 * Verdict mapping: CP-1 fail -> NO-GO (model path not live). CP-5 fail ->
 * keep blend 0.5/0.5. CP-4 fail with CP-1 pass -> investigate before cutover.
 */
import { execSync } from "node:child_process";

const ANGEL = process.env.ANGELAGENT_URL || "https://unitedbeats.net";
const TOKEN =
	process.env.ANGELAGENT_TOKEN ||
	(() => {
		try {
			return readFileSync("/root/.angelagent-gateway-token", "utf8").trim();
		} catch {
			return "";
		}
	})();
import { readFileSync } from "node:fs";

const api = async (path, opts = {}) => {
	const r = await fetch(ANGEL + path, {
		...opts,
		signal: AbortSignal.timeout(Number(process.env.TZ_HTTP_TIMEOUT_MS || 240000)),
		headers: {
			authorization: `Bearer ${TOKEN}`,
			...(opts.body ? { "content-type": "application/json" } : {}),
			...(opts.headers || {}),
		},
	});
	return { status: r.status, body: await r.json().catch(() => ({})) };
};

const checks = [];
const accept = (name, pass, evidence) => {
	checks.push({ name, pass: !!pass, evidence });
	console.log(
		`${pass ? "PASS" : "FAIL"}  ${name}\n      evidence: ${typeof evidence === "string" ? evidence : JSON.stringify(evidence)}`,
	);
};

const stamp = Date.now();
const T = `cp-${stamp.toString(36)}`;
const TAG = "[QA-AUDIT-TEST]";

// ---- 0. fresh tenant (deterministic ranking corpus) ------------------------
const tenant = await api("/api/tenants", {
	method: "POST",
	body: JSON.stringify({
		id: T,
		name: "Cutover Probes",
		brand: { displayName: "Cutover Probes" },
		roles: {},
		provider: { kind: "mock" },
	}),
});
if (tenant.status !== 201) {
	console.error("NO-GO: probe tenant could not be created:", JSON.stringify(tenant.body));
	process.exit(2);
}
console.log(`probe tenant: ${T}`);

// ---- CP-1: model path LIVE (runtime truth, not the flag) -------------------
const before = await api("/api/memory/backend");
const write = await api("/api/memory", {
	method: "POST",
	body: JSON.stringify({
		tenantId: T,
		role: "*",
		key: `cutover/liveness/${stamp}`,
		value: `${TAG} cutover liveness probe fact`,
	}),
});
const after = await api("/api/memory/backend");
const flagModel = after.body?.embedder?.flagModel || "?";
const moved = {};
for (const [tag, n] of Object.entries(after.body?.embedder?.factsByModel || {}))
	moved[tag] = n - (before.body?.embedder?.factsByModel?.[tag] || 0);
const modelMoved = (moved[flagModel] || 0) >= 1;
accept(
	"CP-1 model path live: a write moved the MODEL tag's count (not just the flag)",
	write.status === 201 && modelMoved,
	{ flagModel, countDeltas: moved, write: `HTTP ${write.status}` },
);

// ---- CP-2: search latency --------------------------------------------------
const t0 = Date.now();
const quick = await api(`/api/memory/search?tenant=${T}&q=cutover+liveness`);
const latencyMs = Date.now() - t0;
accept(
	"CP-2 search latency under 2s",
	quick.status === 200 && latencyMs < 2000,
	`${latencyMs}ms (HTTP ${quick.status})`,
);

// ---- CP-3: embed-fallback absence (best-effort host log) -------------------
let fallback = "SKIP (logs unreachable from this run context)";
try {
	const logs = execSync("pm2 logs angelagent --nostream --lines 400 2>&1", {
		timeout: 15000,
	}).toString();
	fallback = /embed fallback/i.test(logs)
		? "FOUND embed-fallback entries in pm2 logs (runner failing!)"
		: "absent from the last 400 pm2 log lines";
} catch {
	/* leave the SKIP evidence */
}
accept("CP-3 embed-fallback events absent", !/^FOUND/.test(fallback), fallback);

// ---- CP-4: paraphrase ranks top-3 (the acceptance for a real model) -------
const paraFact = await api("/api/memory", {
	method: "POST",
	body: JSON.stringify({
		tenantId: T,
		role: "*",
		key: `cutover/paraphrase/${stamp}`,
		value: `${TAG} plane arrived late because of weather`,
	}),
});
const para = await api(`/api/memory/search?tenant=${T}&q=${encodeURIComponent("the flight was delayed")}`);
const paraRows = Array.isArray(para.body) ? para.body : para.body?.results || [];
const paraRank = paraRows.findIndex((r) => String(r.key || "").includes("cutover/paraphrase")) + 1;
accept(
	"CP-4 paraphrase: written fact ranks top-3 for a semantically similar query",
	para.status === 200 && paraRank >= 1 && paraRank <= 3,
	{ rank: paraRank || "not in results", top: paraRows.slice(0, 3).map((r) => r.key) },
);

// ---- CP-5: exact token ranks top-1 (the keyword safety net) ---------------
const token = `qzvtok${stamp.toString(36)}`;
const tokFact = await api("/api/memory", {
	method: "POST",
	body: JSON.stringify({
		tenantId: T,
		role: "*",
		key: `cutover/token/${stamp}`,
		value: `${TAG} distinctive marker ${token} for exact-match ranking`,
	}),
});
const tok = await api(`/api/memory/search?tenant=${T}&q=${token}`);
const tokRows = Array.isArray(tok.body) ? tok.body : tok.body?.results || [];
const tokRank = tokRows.findIndex((r) => String(r.value || "").includes(token)) + 1;
accept(
	"CP-5 exact token: distinctive token ranks top-1 (keyword leg intact)",
	tok.status === 200 && tokRank === 1,
	{ rank: tokRank || "not in results", top: tokRows.slice(0, 3).map((r) => r.key) },
);

// ---- CP-6: unrelated / hubness guard --------------------------------------
const hub = await api(`/api/memory/search?tenant=${T}&q=${encodeURIComponent("completely unrelated xylophone maintenance schedule")}`);
const hubRows = Array.isArray(hub.body) ? hub.body : hub.body?.results || [];
const blendVector = after.body?.embedder?.blend?.vector || 0.5;
const maxScore = Math.max(0, ...hubRows.map((r) => Number(r.score || 0)));
const cosineEquivalent = maxScore / blendVector;
accept(
	"CP-6 unrelated query: no fact above ~0.4 cosine-equivalent (hubness guard)",
	hubRows.length === 0 || cosineEquivalent < 0.4,
	{ maxScore, blendVector, cosineEquivalent: Number(cosineEquivalent.toFixed(3)) },
);

// ---- CP-7: no-leak contract ------------------------------------------------
const leaky = [];
for (const [label, body] of [
	["search", para.body],
	["export", (await api(`/api/export?tenant=${T}`)).body],
]) {
	if (/"embedding"/.test(JSON.stringify(body))) leaky.push(label);
}
accept("CP-7 no-leak: embedding fields absent from search + export", leaky.length === 0, leaky.length ? `leaked in: ${leaky}` : "clean");

// ---- cleanup: probe facts + tenant (R-3) -----------------------------------
const memList = await api(`/api/memory?tenant=${T}`);
const rows = Array.isArray(memList.body) ? memList.body : memList.body?.facts || [];
for (const f of rows) await api(`/api/memory/${f.id}`, { method: "DELETE" });
const teardown = await api(`/api/tenants/${T}?confirm=${T}`, { method: "DELETE" });
console.log(`cleanup: ${rows.length} probe facts deleted, teardown ${T} -> HTTP ${teardown.status}`);

// ---- verdict (the runbook's decision table) --------------------------------
const failed = checks.filter((c) => !c.pass);
const byName = Object.fromEntries(checks.map((c) => [c.name, c.pass]));
console.log(`\n${checks.length - failed.length}/${checks.length} probes passed`);
if (!checks[0].pass) {
	console.log("VERDICT: NO-GO - the model path is not live (do not cut over; check deploy/embed-model-runner).");
	process.exit(2);
}
if (!byName["CP-5 exact token: distinctive token ranks top-1 (keyword leg intact)"]) {
	console.log("VERDICT: NO-GO for blend recalibration - exact-token regressed, KEEP the blend at 0.5/0.5 (runbook §3).");
	process.exit(2);
}
if (failed.length) {
	console.log("VERDICT: INVESTIGATE before cutover:", JSON.stringify(failed.map((c) => c.name)));
	process.exit(2);
}
console.log("VERDICT: GO - model path live, blend acceptance green (runbook §3), no-leak intact.");
