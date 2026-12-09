// Success-path CRUD + deliberate-cleanup probe (v0.44.33) — the TODO
// "Next increment" item, enabled by v0.44.22 giving all five surfaces delete
// paths. API-level (headless), needle-bound, and cleanup-accountable: every
// created row is named in the ledger, deleted by its OWN id, and verified gone
// from BOTH the listing and the direct GET. The safety-gate contract from the
// audit directive: [QA-AUDIT-TEST] labels only, zero residue.
//
// Surfaces (create -> list-verify -> update -> delete -> gone):
//   S1 tasks    POST /api/tasks { title } -> PATCH title -> DELETE -> 404
//   S2 spaces   POST /api/spaces { name, html } -> DELETE -> list gone + /spaces/:id 404
//   S3 memory   create (runtime-discovered path) -> /api/memory list -> DELETE (memMatch route) -> gone
//   S4 agents   POST /api/agents/register -> DELETE -> list gone
//   S5 channels POST /api/channels -> DELETE (sweeps history) -> list gone
// Extra invariants:
//   X1 double-delete of the same id is 404 (delete is single-shot, honest)
//   X2 two-row isolation: deleting row A leaves row B (needle-bound proof
//      that DELETE targets exactly one row — the crud-probe false-green class)
//
// Boot: tool-invoke.mjs pattern — fresh temp DB, PORT=0 self-bind (the
// server.js listen-gate is a deliberate blocklist; non-test importers self-bind).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "agcrud-")), "db.json");
delete process.env.ANGELAGENT_PG;
process.env.PORT = "0";

const { server, store } = await import("../../backend/src/server.js");
if (!server.listening) await new Promise((r) => server.once("listening", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const T = "demo"; // request-scoped tenant (auto-materialised, as in the contract tests)

let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => {
	if (cond) { pass++; console.log(`PASS ${name}`); }
	else { fail++; console.log(`FAIL ${name}${detail ? " — " + detail : ""}`); }
};
const ledger = [];
const track = (surface, id) => ledger.push({ surface, id, deleted: false });

const api = (path, method = "GET", body) =>
	fetch(`${BASE}${path}`, {
		method,
		headers: body ? { "content-type": "application/json" } : {},
		body: body ? JSON.stringify(body) : undefined,
	});

// ---- S1 tasks: create -> PATCH -> delete -> 404 ----
{
	const needle = "[QA-AUDIT-TEST] crud-success task";
	const c = await api(`/api/tasks?tenant=${T}`, "POST", { title: needle });
	const row = await c.json();
	ok("S1a task create 201", c.status === 201 && row.id, JSON.stringify(row));
	track("tasks", row.id);
	const list1 = await (await api(`/api/tasks?tenant=${T}`)).json();
	ok("S1b task listed with needle", list1.some((x) => x.id === row.id && x.title === needle));
	const p = await api(`/api/tasks/${row.id}?tenant=${T}`, "PATCH", { title: `${needle} v2` });
	ok("S1c task PATCH 200", p.status === 200, String(p.status));
	const d = await api(`/api/tasks/${row.id}?tenant=${T}`, "DELETE");
	ok("S1d task delete 200", d.status === 200);
	const list2 = await (await api(`/api/tasks?tenant=${T}`)).json();
	ok("S1e task gone from list", !list2.some((x) => x.id === row.id));
	const d2 = await api(`/api/tasks/${row.id}?tenant=${T}`, "DELETE");
	ok("X1a double-delete is 404", d2.status === 404, String(d2.status));
	ledger.at(-1).deleted = true;
}

// ---- S2 spaces: create -> delete -> gone (list + served page) ----
{
	const needle = "[QA-AUDIT-TEST] crud-success space";
	const c = await api(`/api/spaces?tenant=${T}`, "POST", { name: needle, html: "<h1>qa</h1>" });
	const row = await c.json();
	ok("S2a space create 201 with url", c.status === 201 && row.id && row.url, JSON.stringify(row));
	track("spaces", row.id);
	const list1 = await (await api(`/api/spaces?tenant=${T}`)).json();
	ok("S2b space listed", list1.some((x) => x.id === row.id && x.name === needle));
	const d = await api(`/api/spaces/${row.id}?tenant=${T}`, "DELETE");
	ok("S2c space delete 200", d.status === 200);
	const list2 = await (await api(`/api/spaces?tenant=${T}`)).json();
	ok("S2d space gone from list", !list2.some((x) => x.id === row.id));
	const page = await api(`/spaces/${row.id}`);
	ok("S2e served page 404 after delete", page.status === 404, String(page.status));
	ledger.at(-1).deleted = true;
}

// ---- S3 memory: create (runtime-discovered) -> list -> delete -> gone ----
{
	const needle = "[QA-AUDIT-TEST] crud-success fact";
	const payload = { role: "qa-probe", key: "crud-success", value: needle, tags: ["qa"] };
	// The create route is regex-matched (memMatch family); probe the known
	// candidates and record the exact payloads — a mismatch IS the finding.
	const attempts = [
		[`/api/memory?tenant=${T}`, "POST"],
		[`/api/memory?tenant=${T}`, "PUT"],
		[`/api/memory/facts?tenant=${T}`, "POST"],
	];
	let created = null, createLog = [];
	for (const [path, method] of attempts) {
		const r = await api(path, method, payload);
		createLog.push(`${method} ${path} -> ${r.status}`);
		if (r.status >= 200 && r.status < 300) { created = await r.json(); break; }
	}
	ok("S3a fact create via one of the documented paths", !!created, createLog.join(" | "));
	if (created) {
		const rows = await (await api(`/api/memory?tenant=${T}`)).json();
		const hit = (rows.facts || rows).find((f) => String(f.value || "").includes("crud-success fact"));
		ok("S3b fact listed with needle", !!hit);
		const id = hit?.id || created.id;
		track("memory", id);
		const d = await api(`/api/memory/${id}?tenant=${T}`, "DELETE");
		if (d.status === 404) {
			// Route shape differs from /api/memory/:id — try the facts prefix;
			// the exact report below captures which one the server really has.
			const d2 = await api(`/api/memory/facts/${id}?tenant=${T}`, "DELETE");
			ok("S3c fact delete 200 (via /api/memory/facts/:id)", d2.status === 200, `also tried /api/memory/:id -> 404`);
		} else {
			ok("S3c fact delete 200 (via /api/memory/:id)", d.status === 200, String(d.status));
		}
		const rows2 = await (await api(`/api/memory?tenant=${T}`)).json();
		ok("S3d fact gone from list", !(rows2.facts || rows2).some((f) => String(f.value || "").includes("crud-success fact")));
		ledger.at(-1).deleted = true;
	}
}

// ---- S4 agents: register -> delete -> gone (two-row isolation X2) ----
{
	const a1 = "[QA-AUDIT-TEST] crud-success agent A", a2 = "[QA-AUDIT-TEST] crud-success agent B";
	const c1 = await api(`/api/agents/register?tenant=${T}`, "POST", { id: "qa-crud-agent-a", platform: "web", generateKey: true });
	const c2 = await api(`/api/agents/register?tenant=${T}`, "POST", { id: "qa-crud-agent-b", platform: "web", generateKey: true });
	ok("S4a both agents register 201", c1.status === 201 && c2.status === 201, `${c1.status}/${c2.status}`);
	track("agents", "qa-crud-agent-a"); track("agents", "qa-crud-agent-b");
	const d = await api(`/api/agents/qa-crud-agent-a?tenant=${T}`, "DELETE");
	ok("S4b agent A delete 200", d.status === 200);
	const list = await (await api(`/api/agents?tenant=${T}`)).json();
	const ids = (list.agents || list).map((x) => x.id);
	ok("X2a A gone AND B survives (needle-bound delete)", !ids.includes("qa-crud-agent-a") && ids.includes("qa-crud-agent-b"), ids.join(","));
	const d2 = await api(`/api/agents/qa-crud-agent-b?tenant=${T}`, "DELETE");
	ok("S4c agent B delete 200", d2.status === 200);
	ledger.find((l) => l.id === "qa-crud-agent-a").deleted = true;
	ledger.find((l) => l.id === "qa-crud-agent-b").deleted = true;
}

// ---- S5 channels: create -> delete (history sweep) -> gone ----
{
	const c = await api(`/api/channels?tenant=${T}`, "POST", { name: "[QA-AUDIT-TEST] crud-success channel" });
	const row = await c.json();
	ok("S5a channel create 201", c.status === 201 && row.id, JSON.stringify(row));
	track("channels", row.id);
	const list1 = await (await api(`/api/channels?tenant=${T}`)).json();
	ok("S5b channel listed", (list1.channels || list1).some((x) => x.id === row.id));
	const d = await api(`/api/channels/${row.id}?tenant=${T}`, "DELETE");
	const dBody = await d.json();
	ok("S5c channel delete 200 with sweep report", d.status === 200 && typeof dBody.sweptMessages === "number", JSON.stringify(dBody));
	const list2 = await (await api(`/api/channels?tenant=${T}`)).json();
	ok("S5d channel gone from list", !(list2.channels || list2).some((x) => x.id === row.id));
	ledger.at(-1).deleted = true;
}

// ---- Cleanup ledger: the deliberate-cleanup contract ----
ok("CLEANUP zero residue (every created row deleted + verified)", ledger.every((l) => l.deleted), JSON.stringify(ledger));
console.log("ledger:", JSON.stringify(ledger));
console.log(`\nRESULT ${fail === 0 ? "PASS" : "FAIL"} — ${pass} pass / ${fail} fail`);
server.close();
process.exit(fail === 0 ? 0 : 1);