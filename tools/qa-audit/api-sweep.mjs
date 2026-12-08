#!/usr/bin/env node
/**
 * tools/qa-audit/api-sweep.mjs — Phase 3 (cloud functions) of the standing
 * audit directive: every /api/* route against PRODUCTION, unauthenticated.
 *
 * What "pass" means without credentials:
 *   - /api/health (and other declared-public routes) answer honestly;
 *   - everything else FAILS CLOSED: 401/403/404/400 with a clear error body,
 *     never 500, never a silent 200 with data;
 *   - a garbage Bearer token is rejected (not treated as anonymous-succeed);
 *   - loopback-only routes (/api/connector/pair|claim) REFUSE a remote caller.
 *
 * NON-DESTRUCTIVE BY CONSTRUCTION: GET-only for inventory; POST bodies are
 * EMPTY ({}), which must produce validation rejections - creation cannot
 * happen. Destructive routes (import, scheduler/objectives run, push test)
 * are SKIPPED and listed as such in the report. No records are created, so
 * no cleanup is needed.
 *
 * Usage: node tools/qa-audit/api-sweep.mjs [baseUrl]
 */
const BASE = process.argv[2] || "https://unitedbeats.net";

// Public-by-design routes (SPEC client contracts): honest answers, no auth.
const PUBLIC = new Set(["/api/health", "/api/auth/status", "/api/push/vapid"]);

// Destructive or side-effecting routes: never touched by the sweep.
const DESTRUCTIVE = new Set([
	"/api/export/import", // overwrites the store
	"/api/scheduler/run", // triggers scheduled work
	"/api/objectives/run", // triggers objective runs
	"/api/push/test", // sends a real push
]);

// Exact-path inventory (from the server's route table) + known regex families
// sampled with a well-formed id that cannot exist.
const ROUTES = [
	"/api/health", "/api/auth/status", "/api/push/vapid",
	"/api/agents", "/api/agents/register", "/api/aggregates",
	"/api/approvals", "/api/audit", "/api/channels", "/api/channels/coordinator",
	"/api/connector/claim", "/api/connector/pair", "/api/connector/unpair",
	"/api/connectors", "/api/council", "/api/export",
	"/api/flow-rules", "/api/heartbeat", "/api/kernel", "/api/kernel/tools",
	"/api/memory", "/api/memory/backend", "/api/memory/search",
	"/api/messages", "/api/messages/inbox", "/api/messages/inbox/pull",
	"/api/meter", "/api/objectives", "/api/prompt",
	"/api/push/subscribe", "/api/push/subscriptions", "/api/push/unsubscribe",
	"/api/sandbox", "/api/sandbox/sessions", "/api/scheduler/run",
	"/api/session", "/api/sessions", "/api/spaces", "/api/tasks",
	"/api/tenant", "/api/tenants", "/api/tools", "/api/workflow", "/api/workflows",
	// regex families with a non-existent id (must 404/403, never 500):
	"/api/agents/qa-no-such/heartbeat",
	"/api/approvals/qa-no-such/decide",
	"/api/channels/qa-no-such/join",
	"/api/channels/qa-no-such/messages",
	"/api/memory/qa-no-such",
	"/api/sandbox/sessions/qa-no-such/exec",
	"/api/sessions/qa-no-such",
	"/api/tenants/qa-no-such",
	"/api/workspace/file/qa-no-such",
	"/spaces/qa-no-such",
];

const results = [];
async function probe(route, { method = "GET", token = null, body = null } = {}) {
	const headers = { accept: "application/json" };
	if (token) headers.authorization = `Bearer ${token}`;
	if (body) headers["content-type"] = "application/json";
	const t0 = Date.now();
	let status = 0, errField = null, note = "";
	try {
		const r = await fetch(BASE + route, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(10000),
		});
		status = r.status;
		const text = await r.text().catch(() => "");
		try {
			const j = JSON.parse(text);
			errField = j.error || null;
		} catch {
			note = text.slice(0, 60);
		}
	} catch (e) {
		note = String(e).slice(0, 80);
	}
	results.push({ route, method, token: token ? "garbage" : "-", status, errField, note, ms: Date.now() - t0 });
}

async function main() {
	console.log(`[api-sweep] base: ${BASE}`);

	// 1. full inventory, no auth
	for (const route of ROUTES) {
		if (DESTRUCTIVE.has(route)) {
			results.push({ route, method: "-", status: 0, note: "SKIPPED (destructive)" });
			continue;
		}
		await probe(route);
	}
	// 2. garbage-token rejection on a representative authenticated surface
	for (const route of ["/api/tenants", "/api/audit", "/api/sessions", "/api/messages"])
		await probe(route, { token: "qa-audit-garbage-token" });
	// 3. empty-body POSTs on safe create routes (must reject with validation)
	for (const route of ["/api/memory", "/api/sessions", "/api/channels", "/api/agents/register"])
		await probe(route, { method: "POST", body: {} });
	// 4. loopback-only pairing MUST refuse a remote caller (security property)
	for (const route of ["/api/connector/pair", "/api/connector/claim"])
		await probe(route, { method: "POST", body: { tenantId: "demo", code: "QA-AUDIT-TEST" } });

	// classify
	const findings = [];
	for (const r of results) {
		if (r.note === "SKIPPED (destructive)") continue;
		if (r.token === "garbage" && r.status < 400)
			findings.push({ ...r, why: "garbage token accepted" });
		else if (!PUBLIC.has(r.route) && r.token === "-" && r.status === 200 && r.method === "GET")
			findings.push({ ...r, why: "unauthenticated 200 on a protected route" });
		else if (r.status >= 500)
			findings.push({ ...r, why: "server error (fail-open path?)" });
		else if (r.route.startsWith("/api/connector/") && r.status === 200)
			findings.push({ ...r, why: "loopback-only route answered a REMOTE caller" });
	}

	const ok = results.filter((r) => r.status >= 200 && r.status < 400 && r.note !== "SKIPPED (destructive)").length;
	const denied = results.filter((r) => r.status >= 400 && r.status < 500).length;
	const skipped = results.filter((r) => r.note === "SKIPPED (destructive)").length;
	console.log(`\n=== API SWEEP: ${ok} answered, ${denied} fail-closed denials, ${skipped} destructive-skipped, ${findings.length} FINDINGS ===`);
	for (const r of results)
		console.log(
			`${String(r.status || "SKIP").padEnd(4)} ${r.method.padEnd(4)} ${r.route.padEnd(42)} ${(r.errField || r.note || "").slice(0, 60)}`,
		);
	if (findings.length) {
		console.log("\n--- FINDINGS ---");
		for (const f of findings) console.log(`!! ${f.route} -> ${f.status}: ${f.why}`);
	}
	process.exitCode = findings.length ? 1 : 0;
}

main().catch((e) => {
	console.error("[api-sweep] crashed:", e);
	process.exit(1);
});
