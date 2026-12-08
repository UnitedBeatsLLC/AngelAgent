#!/usr/bin/env node
// qa-fixture.mjs — agent-runnable regression fixture (IDEAS.md #6, landed
// 2026-12-08): the durable QA instruments behind ONE entry point any
// scheduler can invoke. "Product UI regressions join API regressions in the
// daily ledger."
//
//   Usage: node tools/qa-fixture.mjs [BASE_URL] [--rig] [--label NAME]
//
//   BASE_URL  default https://unitedbeats.net
//   --rig     also run tools/qa-rig/run-rig.mjs (A2A leg-1+2; needs the
//             extension harness, so it is opt-in, not default)
//   --label   label recorded in the ledger entry (e.g. soak-day-4)
//
// Contract (deliberately boring, so any harness can rely on it):
//   - every instrument runs in sequence and is timed;
//   - each result is PASS/FAIL by that instrument's OWN exit code
//     (all three follow the exit-0/exit-1 convention - no output parsing,
//     which is exactly the class of fragility that hid failures before);
//   - one JSON ledger entry is written to tools/qa-audit/out/fixture-<ts>.json
//     whether we pass or fail (failed runs must leave evidence too);
//   - process exits 1 if ANY instrument failed, 0 only when all passed.
//
// This wrapper adds NO new probes by design: the instruments are the source
// of truth and stay independently runnable. The fixture is the doorbell, not
// the house.

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");

const args = process.argv.slice(2);
const withRig = args.includes("--rig");
const labelIdx = args.indexOf("--label");
const label = labelIdx >= 0 ? args[labelIdx + 1] : null;
const BASE = args.find((a) => !a.startsWith("--") && a !== label && a !== (labelIdx >= 0 ? args[labelIdx + 1] : null)) ||
	"https://unitedbeats.net";

// Instrument roster: [name, script, args]. Order = cheap+fast first so a
// broken site fails the fixture in seconds, not minutes.
const instruments = [
	["api-sweep", "tools/qa-audit/api-sweep.mjs", [BASE]],
	["prod-audit", "tools/qa-audit/prod-audit.mjs", [BASE]],
];
if (withRig) instruments.push(["qa-rig", "tools/qa-rig/run-rig.mjs", []]);

const started = new Date().toISOString();
const results = [];
let failed = 0;

for (const [name, script, scriptArgs] of instruments) {
	const t0 = Date.now();
	let status;
	try {
		execFileSync(process.execPath, [join(REPO, script), ...scriptArgs], {
			cwd: REPO,
			stdio: "inherit", // live output is the point - the caller sees what broke
			timeout: 10 * 60 * 1000,
		});
		status = "PASS";
	} catch (err) {
		// A crash/timeout is a FAIL like any other - record it, keep going.
		// One broken instrument must not hide the state of the others.
		status = "FAIL";
		failed++;
	}
	results.push({ name, script, status, ms: Date.now() - t0 });
	console.log(`[fixture] ${name}: ${status}`);
}

const entry = {
	label,
	base: BASE,
	started,
	finished: new Date().toISOString(),
	results,
	summary: failed === 0 ? "PASS" : `FAIL (${failed}/${results.length})`,
};

const outDir = join(REPO, "tools", "qa-audit", "out");
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, `fixture-${Date.now()}.json`);
writeFileSync(outPath, JSON.stringify(entry, null, 2));
console.log(`[fixture] ${entry.summary} -> ${outPath}`);

process.exit(failed === 0 ? 0 : 1);
