// tests/people-index.test.js — two-tier relationship memory (MUSE_INTERNALS §1.5).
//
// WHY: people live as files in memory/people/ with a cut-down INDEX.md injected
// into the composed prompt; full profiles are read on demand, never injected.
// This is the staff/people profile surface (Muse follow-through (e)). The pins
// guard the cut-down boundary (index in context, profiles out) and the
// read-before-answering contract in the seeds and docs.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WorkspaceConfig } from "../backend/src/workspace.js";
import { composePrompt } from "../backend/src/prompts.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function boot() {
	const ws = new WorkspaceConfig(
		join(mkdtempSync(join(tmpdir(), "angelagent-people-")), "cfg"),
	);
	ws.ensure("acme");
	return ws;
}

const TENANT = {
	id: "acme",
	persona: "Acme helper",
	roles: { owner: { persona: "Owner overlay" } },
};

test("P-I1: ensure() seeds memory/people/INDEX.md with the two-tier contract", () => {
	const ws = boot();
	assert.ok(
		existsSync(ws.safePath("acme", "memory/people")),
		"memory/people/ directory must be created",
	);
	const idx = ws.readFile("acme", "memory/people/INDEX.md");
	assert.ok(idx, "INDEX.md must be seeded into memory/people/");
	assert.match(idx, /read the person's file before answering/i);
	assert.match(idx, /no-surprises/i);
	assert.ok(
		ws.listFiles("acme").includes("memory/people/INDEX.md"),
		"listFiles must surface the people index",
	);
});

test("P-I2: promptFiles() injects the index only (cut-down — full profiles stay out)", () => {
	const ws = boot();
	// Full profile = the on-demand tier. It must never ride into the prompt.
	ws.writeFile(
		"acme",
		"memory/people/ada.md",
		"# Ada Lovelace\n\nAnalytical engine. Prefers email in the morning.\n",
	);
	const pf = ws.promptFiles("acme");
	assert.ok(pf["memory/people/INDEX.md"], "cut-down index must be injected");
	assert.equal(
		pf["memory/people/ada.md"],
		undefined,
		"full profile must NOT be injected (cut-down index only)",
	);
	assert.ok(pf["USER.md"], "existing workspace layers still inject");
});

test("P-I3: composePrompt() carries the people index as a workspace layer", () => {
	const ws = boot();
	const workspaceFiles = ws.promptFiles("acme");
	const p = composePrompt({
		tenant: TENANT,
		role: "owner",
		workspaceFiles,
	});
	const names = p.layers.map((l) => l.name);
	assert.ok(
		names.includes("workspace:memory/people/INDEX.md"),
		`layers must include the people index, got ${JSON.stringify(names)}`,
	);
	const idxLayer = p.layers.find((l) => l.name === "workspace:memory/people/INDEX.md");
	assert.match(idxLayer.text, /read the person's file before answering/i);
	// Order contract (same as backend/test/server.test.js): platform > tenant >
	// workspace > role.
	assert.deepEqual(names.slice(0, 2), ["platform-core", "tenant-persona"]);
	assert.equal(names.at(-1), "role:owner");
});

test("P-I4: full profiles are readable on demand (the second tier)", () => {
	const ws = boot();
	ws.writeFile(
		"acme",
		"memory/people/ada.md",
		"# Ada Lovelace\n\nAnalytical engine.\n",
	);
	const full = ws.readFile("acme", "memory/people/ada.md");
	assert.match(full, /Analytical engine/);
	assert.match(full, /Ada Lovelace/);
	// The on-demand tier is a normal workspace file: safePath accepts the nested
	// path (this is what GET /api/workspace/file/memory/people/<slug>.md serves).
	assert.ok(existsSync(ws.safePath("acme", "memory/people/ada.md")));
	// And a sibling profile does not leak into the injected set either.
	assert.equal(ws.promptFiles("acme")["memory/people/ada.md"], undefined);
});

test("P-I5: the read-before-answering contract is pinned in the seeds and docs", () => {
	const wsSrc = readFileSync(join(ROOT, "backend", "src", "workspace.js"), "utf8");
	const coreSrc = readFileSync(join(ROOT, "backend", "src", "tenant.js"), "utf8");
	const sysSrc = readFileSync(join(ROOT, "docs", "SYSTEM_PROMPT.md"), "utf8");
	const re = /read (the person's|their)\s+file/i;
	assert.match(wsSrc, re, "workspace.js seed must carry the read-their-file contract");
	assert.match(coreSrc, re, "PLATFORM_CORE_PROMPT must carry the read-their-file contract");
	assert.match(sysSrc, re, "SYSTEM_PROMPT.md must carry the read-their-file contract");
	assert.match(sysSrc, /no-surprises/i, "SYSTEM_PROMPT.md must carry the no-surprises bar");
	assert.match(
		sysSrc,
		/## People and relationships/i,
		"SYSTEM_PROMPT.md must have the People and relationships section",
	);
	assert.match(wsSrc, /memory\/people\/INDEX\.md/, "workspace.js must seed and inject the people index");
});
