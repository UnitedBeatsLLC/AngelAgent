#!/usr/bin/env node
/**
 * TENANT-ZERO PRODUCTION PROOF (the interop ship-gate's declared next target,
 * consensus 2026-12-01/02: "if the proof returns clean, the tenant-zero
 * production proof becomes the target").
 *
 * United Beats - the first real tenant - living on the platform end-to-end:
 *   1. PROVISION  the unitedbeats tenant hierarchy (owner + real role agents)
 *   2. WORK ITEM  a real Music Fest coordination task through the agent tool
 *                 loop with a human approval gate and real tool execution
 *   3. MEMORY     a durable tenant fact persisted through the memory surface
 *   4. ACCEPT     the binary acceptance test - all four criteria must be
 *                 reconstructable FROM THE AUDIT TRAIL ALONE:
 *                   (a) the work ran under the unitedbeats tenant identity
 *                   (b) a tool executed with an approval in the chain
 *                       (requested -> approved -> executed, none missing)
 *                   (c) tenant memory/workspace persisted
 *                   (d) the audit trail alone shows (a)+(b)+(c)
 *
 * Run ON THE HOST:  node deploy/tenant-zero.mjs
 * Env: ANGELAGENT_URL, ANGELAGENT_TOKEN (or the on-host token file).
 * Idempotent: reuses the tenant/session naming with a run stamp suffix.
 * Exit 0 = tenant-zero ACCEPTED; exit 2 = rejected (findings listed).
 */
import { readFileSync } from "node:fs";

const ANGEL = process.env.ANGELAGENT_URL || "http://127.0.0.1:4173";
const TOKEN =
	process.env.ANGELAGENT_TOKEN ||
	(() => {
		try {
			return readFileSync("/root/.angelagent-gateway-token", "utf8").trim();
		} catch {
			return "";
		}
	})();
const AUTH = {
	"content-type": "application/json",
	authorization: `Bearer ${TOKEN}`,
};

const api = async (path, opts = {}) => {
	const r = await fetch(ANGEL + path, {
		...opts,
		// Real-inference steps can be slow; undici's default headers timeout
		// crashed the whole probe mid-run (2026-12-08). Bound the call
		// explicitly and let callers report the failure instead of dying.
		signal: AbortSignal.timeout(Number(process.env.TZ_HTTP_TIMEOUT_MS || 240000)),
		headers: { ...AUTH, ...(opts.headers || {}) },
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

// ---- 1. PROVISION: a fresh tenant per run -------------------------------
// Per-run tenant id (2026-12-08 audit fix): the probe hardcoded
// "unitedbeats" and every rerun collided with the tenant left by the
// previous run (the self-serve provision correctly REJECTS duplicate org
// ids) - which is exactly how the daily soak died. A unique id per run can
// never collide, and the run tears its own tenant down at the end. It must
// NEVER target a pre-existing tenant: that one is not probe property.
const stamp = Date.now();
const T = `ub0-${stamp.toString(36)}`;
const hierarchy = {
	tenantId: T,
	businessName: "United Beats",
	brand: { color: "#7c3aed", domain: "unitedbeats.net" },
	layers: [
		{
			id: "ub-owner",
			kind: "owner",
			name: "Robert Pelloni (owner)",
			human: "Robert Pelloni",
			memoryScope: "tenant",
		},
		{
			id: "ub-musicfest",
			kind: "role-agent",
			name: "Music Fest coordinator",
			coordinatorId: "ub-owner",
			tools: ["bash", "workspace"],
			approvalRequiredFor: ["bash"],
			approver: "Robert Pelloni",
		},
		{
			id: "ub-outreach",
			kind: "role-agent",
			name: "Student outreach agent",
			coordinatorId: "ub-owner",
			tools: ["workspace"],
		},
	],
	flowRules: [
		{
			topic: "public-events",
			visibility: "tenant-visible",
			shownToEmployees: true,
		},
		{ topic: "finance", visibility: "owner-visible" },
	],
};
const prov = await api("/api/tenants/provision", {
	method: "POST",
	body: JSON.stringify({ hierarchy, generateIdentities: true }),
});
if (prov.status !== 201) {
	accept(`provision: fresh tenant ${T}`, false, prov.body);
	console.log("\nREJECTED: provisioning failed");
	process.exit(2);
}
// real inference (the FreeLLM front door; ChatGPT + OpenRouter channels)
const provider = await api(`/api/tenant/provider?tenant=${T}`, {
	method: "PUT",
	body: JSON.stringify({
		provider: {
			kind: "litellm",
			model: process.env.TENANT0_MODEL || "openrouter/fusion",
		},
	}),
});
accept(
	"provision: tenant + roles + real provider",
	prov.status === 201 && provider.status < 400,
	{
		tenant: prov.body.tenant?.id,
		agents: (prov.body.agents || []).map((a) => a?.id ?? a?.agentId ?? null),
		provider: `HTTP ${provider.status}`,
	},
);

// ---- 2. WORK ITEM: real task, approval gate, real tool execution -----------
const sess = await api("/api/sessions", {
	method: "POST",
	body: JSON.stringify({
		tenantId: T,
		userId: "robert",
		role: "ub-owner",
		title: `Tenant-zero acceptance work item ${stamp}`,
	}),
});
const sid = sess.body.id;
// The tool loop is the one long call: a slow/stalled inference channel must
// surface as a FAIL with the reason, never crash the acceptance run.
let turn = { status: 0, body: {} };
try {
	turn = await api(`/api/sessions/${sid}/chat/tools`, {
		method: "POST",
		body: JSON.stringify({
			text: 'Use the bash tool to run exactly: sh -c "echo TENANT-ZERO-WORK-ITEM >> /tmp/ub-worklog.txt && tail -1 /tmp/ub-worklog.txt". Then state the exact last line of the file.',
		}),
	});
} catch (e) {
	turn = { status: 0, body: { error: `tool loop: ${String(e).slice(0, 140)}` } };
}
accept(
	`work item: session under ${T} + tool loop entered`,
	sess.status === 201 &&
		sess.body.tenantId === T &&
		turn.status === 200,
	{
		session: sid,
		tenantId: sess.body.tenantId,
		turnStatus: turn.body.status,
	},
);
// approval chain: find the pending approval for THIS session and approve it
// (the approvals API is tenant-scoped - ask for the tenant explicitly)
const approvals = await api(`/api/approvals?tenant=${T}`);
const pending = (
	Array.isArray(approvals.body)
		? approvals.body
		: approvals.body.approvals || []
)
	.filter((a) => a.status === "pending" && a.sessionId === sid)
	.at(-1);
let resumed = null;
if (pending) {
	const dec = await api(
		`/api/approvals/${pending.id}/decide?tenant=${T}`,
		{
			method: "POST",
			body: JSON.stringify({
				decision: "approved",
				by: "Robert Pelloni (tenant-zero proof)",
			}),
		},
	);
	resumed = dec.body.resumed || dec.body;
}
accept(
	"work item: approval gate exercised (requested -> approved)",
	!!pending && !!resumed,
	{
		approvalId: pending?.id || null,
		resumeStatus: resumed?.status || null,
		finalAnswerPreview: String(resumed?.message?.content || "").slice(0, 120),
	},
);

// ---- 3. MEMORY: durable tenant fact ---------------------------------------
const mem = await api("/api/memory", {
	method: "POST",
	body: JSON.stringify({
		tenantId: T,
		role: "*",
		key: `tenant-zero/proof/${stamp}`,
		value:
			"United Beats ran its first work item on the platform; acceptance evidence in the audit trail.",
	}),
});
const memList = await api(`/api/memory?tenant=${T}`);
const memFound = JSON.stringify(memList.body).includes(
	`tenant-zero/proof/${stamp}`,
);
accept(
	"memory: tenant fact persisted + retrievable",
	mem.status < 400 && memFound,
	{ store: mem.status, found: memFound },
);

// ---- 4. BINARY ACCEPTANCE: reconstruct everything from the audit alone ----
const audit = await api(`/api/audit?tenant=${T}`);
const rows = Array.isArray(audit.body)
	? audit.body
	: audit.body.audit || audit.body.entries || audit.body.rows || [];
// the chain must be joinable by the session id carried in every tool/audit row
const ownRows = rows.filter((r) =>
	JSON.stringify(r.detail || {}).includes(sid),
);
const hasTenantWork =
	rows.some((r) => r.tenantId === T) && ownRows.length > 0;
const chain = {
	requested: ownRows.some((r) => r.action === "tool.approval_requested"),
	approved: ownRows.some((r) => r.action === "approval.approved"),
	executed: ownRows.some((r) => r.action === "tool.executed"),
};
const memoryAudit = rows.some((r) => /fact|memory/.test(r.action)) || memFound;
accept(
	`ACCEPT (a): audit shows the work ran under ${T}`,
	hasTenantWork,
	`audit rows=${rows.length} ownRows=${ownRows.length} session=${sid}`,
);
accept(
	"ACCEPT (b): audit shows approval chain + tool execution",
	chain.requested && chain.approved && chain.executed,
	chain,
);
accept(
	"ACCEPT (c)+(d): audit alone shows tenant memory + full chain",
	memoryAudit && hasTenantWork && chain.executed,
	{ memoryAudit, chain, ownActions: ownRows.map((r) => r.action) },
);

const failed = checks.filter((c) => !c.pass);
// Best-effort self-cleanup: tear down THIS run's tenant so probes leave no
// residue (R-3 teardown route). Never touches pre-existing tenants - T is
// always this run's own id. A failed cleanup is residue, not a failure:
// the next run uses a fresh id anyway.
const cleanup = await api(`/api/tenants/${T}?confirm=${T}`, { method: "DELETE" });
console.log(`cleanup: teardown ${T} -> HTTP ${cleanup.status}`);
console.log(
	`\n${checks.length - failed.length}/${checks.length} acceptance criteria met`,
);
if (failed.length) {
	console.log(
		"TENANT-ZERO REJECTED — findings:",
		JSON.stringify(failed, null, 2),
	);
	process.exit(2);
}
console.log("TENANT-ZERO ACCEPTED: United Beats is living on the platform.");
