// Tool-invocation contract probe (v0.44.29) — the master directive's
// "test all MCP tool invocations and return payloads, fixing any bugs or
// mismatches uncovered" line, made executable. Boots the real server in-process
// on a throwaway DB (test-boot pattern: port 0, fresh temp store, PG deleted)
// and pins the tool gateway's WHOLE observable contract:
//
//   T1  GET /api/tools catalog: 6 tools, schema-complete, approvalClass values
//       consistent with APPROVAL_KINDS = ['send','purchase','delete'].
//   T2  classifyKernelTool matrix: safe -> no approval; bash -> send (the
//       fail-closed default); *_delete -> delete; *_purchase -> purchase.
//   T3  Allowed path: memory.read under role with tools:['*'] -> status "allowed".
//   T4  Approval path + payload round-trip: message.send -> "approval_required",
//       kind "send", approval.payload carries toolName + the caller's payload.
//   T5  Delete class: record.delete -> approval kind "delete" (never direct).
//   T6  Fail-closed unknown: frobnicate.hack -> "denied" (unknown tool), and a
//       kernel-classified unknown -> send-class approval, never execution.
//   T7  Role gate: a role lacking the tool -> "denied" naming the role+tool.
//   T8  GET /api/kernel/tools payload honesty: {tools: array} on success OR
//       502 {error, tools: []} on kernel unavailability — never a lying shape.
//   T9  Audit trail: tool.allowed / tool.approval_requested / tool.denied all
//       land in the tenant audit log (the gate is accountable).
//
// Needle-bound throughout (the crud-probe false-green lesson): every assertion
// checks an exact expected value; nothing passes on presence alone.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "agtool-")), "db.json");
delete process.env.ANGELAGENT_PG;
// PORT=0 BEFORE the import: server.js's listen gate is a deliberate blocklist
// (only .test.js entries skip binding — pm2's fork-mode wrapper imports the
// module and still expects a bind), so this CLI gets a SELF-bind. Ephemeral
// port keeps the probe off 4173 (no dev-instance clash; probe-contract rule).
process.env.PORT = "0";

const { server, store } = await import("../../backend/src/server.js");
const { TOOL_REGISTRY, APPROVAL_KINDS, classifyKernelTool } = await import(
	"../../backend/src/tools.js"
);
if (!server.listening) await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

let pass = 0,
	fail = 0;
const ok = (name, cond, detail = "") => {
	if (cond) {
		pass++;
		console.log(`PASS ${name}`);
	} else {
		fail++;
		console.log(`FAIL ${name}${detail ? " — " + detail : ""}`);
	}
};

// Seed two tenants' worth of sessions directly through the store (the probe
// owns its data; nothing touches a shared or live origin).
store.putTenant({
	id: "qa-tools",
	name: "QA Tools Probe",
	roles: {
		owner: { tools: ["*"] },
		clerk: { tools: ["memory.read"] },
	},
});
const sOwner = store.createSession({
	tenantId: "qa-tools",
	userId: "qa-probe",
	role: "owner",
	title: "[QA-AUDIT-TEST] tool-invoke owner",
});
const sClerk = store.createSession({
	tenantId: "qa-tools",
	userId: "qa-probe",
	role: "clerk",
	title: "[QA-AUDIT-TEST] tool-invoke clerk",
});

const reqTool = (sessionId, body) =>
	fetch(`${base}/api/sessions/${sessionId}/tools`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}).then((r) => r.json());

// ---- T1 catalog shape ----
const cat = await (await fetch(`${base}/api/tools`)).json();
ok("T1a catalog count is exactly 6", cat.tools?.length === 6, `got ${cat.tools?.length}`);
ok(
	"T1b every tool schema-complete",
	(cat.tools || []).every(
		(t) =>
			typeof t.name === "string" &&
			typeof t.scope === "string" &&
			typeof t.description === "string" &&
			(t.approvalClass === null || APPROVAL_KINDS.includes(t.approvalClass)),
	),
);
const byName = Object.fromEntries((cat.tools || []).map((t) => [t.name, t]));
ok("T1c message.send = send class", byName["message.send"]?.approvalClass === "send");
ok("T1d purchase.create = purchase class", byName["purchase.create"]?.approvalClass === "purchase");
ok("T1e record.delete = delete class", byName["record.delete"]?.approvalClass === "delete");
ok(
	"T1f read/write/task classes are null",
	["memory.read", "memory.write", "task.create"].every((n) => byName[n]?.approvalClass === null),
);

// ---- T2 kernel classifier matrix ----
const k = (n) => classifyKernelTool(n);
ok("T2a safe tool runs direct", k("read").requiresApproval === false);
ok("T2b bash defaults to send-class gate", k("bash").approvalKind === "send");
ok("T2c delete-shaped names gate as delete", k("destroy_widget").approvalKind === "delete");
ok("T2c-bis rm shorthand stays OUT of the delete class (documented scope)", k("rm_widget").requiresApproval === true && k("rm_widget").approvalKind === "send");
ok("T2d purchase-shaped names gate as purchase", k("pay_now").approvalKind === "purchase");
ok("T2e unknown names fail CLOSED (send-class)", k("frobnicate").requiresApproval === true);

// ---- T3 allowed path ----
const r3 = await reqTool(sOwner.id, { toolName: "memory.read", summary: "probe read" });
ok("T3 memory.read allowed under '*'", r3.status === "allowed" && r3.toolName === "memory.read", JSON.stringify(r3));

// ---- T4 approval path + payload round trip ----
const r4 = await reqTool(sOwner.id, {
	toolName: "message.send",
	summary: "[QA-AUDIT-TEST] probe send",
	payload: { needle: "payload-round-trip-1" },
});
ok(
	"T4a message.send -> approval_required",
	r4.status === "approval_required" && r4.approval?.kind === "send",
	JSON.stringify(r4),
);
ok(
	"T4b payload round-trips into the approval",
	r4.approval?.payload?.toolName === "message.send" &&
		r4.approval?.payload?.needle === "payload-round-trip-1",
);

// ---- T5 delete class ----
const r5 = await reqTool(sOwner.id, { toolName: "record.delete", summary: "probe delete" });
ok(
	"T5 record.delete gates as delete-class",
	r5.status === "approval_required" && r5.approval?.kind === "delete",
	JSON.stringify(r5),
);

// ---- T6 fail-closed unknown ----
const r6 = await reqTool(sOwner.id, { toolName: "frobnicate.hack", summary: "probe unknown" });
ok("T6 unknown tool denied (not executed)", r6.status === "denied" && /unknown/.test(r6.reason || ""), JSON.stringify(r6));

// ---- T7 role gate ----
const r7 = await reqTool(sClerk.id, { toolName: "task.create", summary: "probe role gate" });
ok(
	"T7 restricted role denied, reason names role+tool",
	r7.status === "denied" && /clerk/.test(r7.reason || "") && /task\.create/.test(r7.reason || ""),
	JSON.stringify(r7),
);
const r7b = await reqTool(sClerk.id, { toolName: "memory.read", summary: "probe role allow" });
ok("T7b restricted role keeps its allowed tool", r7b.status === "allowed");

// ---- T8 kernel tools endpoint honesty ----
const r8 = await fetch(`${base}/api/kernel/tools`);
const b8 = await r8.json();
const honest =
	(r8.status === 200 && Array.isArray(b8.tools)) ||
	(r8.status === 502 && Array.isArray(b8.tools) && typeof b8.error === "string");
ok("T8 kernel tools payload honest (200-array or 502+error+empty)", honest, `status ${r8.status}`);

// ---- T9 audit trail ----
// Audit rows are { ..., action, detail } on the raw db.audit array — the
// store has a writer but no getAudit reader; read the honest source.
const events = (store.db?.audit || [])
	.filter((a) => a.tenantId === "qa-tools")
	.map((a) => a.action);
ok("T9a tool.allowed audited", events.includes("tool.allowed"), events.join(","));
ok("T9b tool.approval_requested audited", events.includes("tool.approval_requested"));
ok("T9c tool.denied audited", events.includes("tool.denied"));

console.log(`\nRESULT ${fail === 0 ? "PASS" : "FAIL"} — ${pass} pass / ${fail} fail`);
server.close();
process.exit(fail === 0 ? 0 : 1);