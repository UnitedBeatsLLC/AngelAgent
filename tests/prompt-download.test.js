// tests/prompt-download.test.js — source-contract pin for the composed-prompt
// download affordance (transparency contract, 2026-12-10).
//
// WHY: /api/prompt has always served the exact layered system prompt the agent
// runs with (platform core -> tenant persona -> workspace layers -> role), but
// the owner had to curl it. Muse's own runtime hands the composed prompt over
// on request; this is the matching door in the dashboard. Zero-ambiguity rule
// applies: every outcome must hit the status span — empty text, download
// success (with layer count), or failure. A silent no-op here would hide
// whether the transparency contract is actually working.
//
// Scope: source only (frontend/index.html + frontend/app.js). The backend
// contract is already covered by backend/test/server.test.js (/api/prompt).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");

test("index.html exposes the prompt-download button and status span", () => {
	assert.ok(
		html.includes('id="promptDownloadBtn"'),
		"button #promptDownloadBtn must exist in the System panel",
	);
	assert.ok(
		html.includes('id="promptDownloadOut"'),
		"status span #promptDownloadOut must exist next to the button (zero-ambiguity)",
	);
	assert.ok(
		html.includes("Download composed prompt"),
		"button label must name the action (composed prompt download)",
	);
	// The explanatory copy must say WHY this exists — transparency contract.
	assert.ok(
		/owned to read|yours to read|composed system prompt/i.test(html),
		"the System panel must explain that the composed prompt is the owner's to read",
	);
});

test("app.js wires the button to /api/prompt and never fails silently", () => {
	const start = app.indexOf('$("#promptDownloadBtn").onclick');
	assert.ok(start > 0, "handler must be wired to #promptDownloadBtn");
	// Isolate the handler block so we assert on THIS affordance only.
	const block = app.slice(start, start + 1600);

	assert.ok(
		block.includes('api("/api/prompt?role=owner")'),
		"handler must fetch the owner-role composed prompt from /api/prompt",
	);
	assert.ok(
		block.includes("promptDownloadOut"),
		"handler must write outcomes into #promptDownloadOut",
	);
	// Empty text must be reported, not treated as a silent success.
	assert.ok(
		block.includes("empty"),
		"empty composed-prompt text must hit the status span (no silent no-op)",
	);
	// Failure path must also report.
	assert.ok(
		block.includes("catch") && block.includes("Download failed"),
		"fetch/parse failures must report 'Download failed' into the status span",
	);
	// Download artifact naming: composed-prompt-<version>.txt
	assert.ok(
		/composed-prompt-\$\{?version\}?\.txt/.test(block) ||
			block.includes("composed-prompt-") && block.includes(".txt"),
		"download filename must be composed-prompt-<version>.txt",
	);
	// Success must surface layer provenance (transparency, not just a file).
	assert.ok(
		block.includes("layers"),
		"success message must report layer count/names from composePrompt().layers",
	);
});
