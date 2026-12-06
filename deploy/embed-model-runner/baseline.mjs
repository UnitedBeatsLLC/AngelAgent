// Baseline harness (consensus 2026-12-06 step 4 precondition).
//
// Measures the runner against the acceptance gates the consensus set, and
// produces the side-by-side evidence for the blend recalibration later:
//   1. contract: 384 finite floats, unit norm, one JSON line
//   2. determinism: same text twice -> identical vector
//   3. latency: p50/p95 over N one-shot spawns (the production call shape)
//   4. semantic sanity: similar pairs score HIGH, unrelated pairs LOW - and
//      the hash embedder is shown scoring the SAME pairs (the "garbage-in"
//      evidence that motivated the swap)
//
// Run: node baseline.mjs   (after install.sh)

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = join(HERE, "runner.mjs");

function embedOnce(text) {
	const t0 = performance.now();
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [RUNNER], { stdio: ["pipe", "pipe", "ignore"] });
		let out = "";
		child.on("error", reject);
		child.stdout.on("data", (d) => (out += d));
		child.on("close", (code) => {
			const ms = performance.now() - t0;
			if (code !== 0) return reject(new Error(`runner exit ${code}`));
			try { resolve({ vec: JSON.parse(out.trim().split("\n").pop()), ms }); }
			catch (e) { reject(e); }
		});
		child.stdin.write(text);
		child.stdin.end();
	});
}

// Same FNV hash embedder as backend/src/embedder.js (kept in sync by the
// flag-off parity test) for the side-by-side comparison.
function hashEmbed(text) {
	const dims = 384;
	const vec = new Array(dims).fill(0);
	for (const token of String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
		let h = 2166136261;
		for (let i = 0; i < token.length; i++) { h ^= token.charCodeAt(i); h = Math.imul(h, 16777619); }
		vec[Math.abs(h) % dims] += 1;
		vec[Math.abs(h >> 8) % dims] += 0.5;
	}
	const norm = Math.hypot(...vec) || 1;
	return vec.map((v) => Number((v / norm).toFixed(6)));
}
const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

const PAIRS = [
	["the flight was delayed three hours", "the plane arrived late", true],
	["reset my password please", "I forgot my login credentials", true],
	["the flight was delayed three hours", "invoice payment is due Friday", false],
	["reset my password please", "the band plays at nine", false],
];

console.log("== contract + determinism");
const a = await embedOnce("the quick brown fox");
const b = await embedOnce("the quick brown fox");
console.log(`  dims=${a.vec.length} finite=${a.vec.every(Number.isFinite)} norm=${Math.hypot(...a.vec).toFixed(4)}`);
console.log(`  deterministic=${JSON.stringify(a.vec) === JSON.stringify(b.vec)}`);

console.log("== latency over 5 one-shot spawns (production call shape)");
const times = [];
for (let i = 0; i < 5; i++) times.push((await embedOnce(`latency probe ${i}`)).ms);
times.sort((x, y) => x - y);
console.log(`  p50=${times[2].toFixed(0)}ms p95=${times[4].toFixed(0)}ms`);

console.log("== semantic sanity: model vs hash on the same pairs");
for (const [x, y, shouldMatch] of PAIRS) {
	const [vx, vy] = [await embedOnce(x), await embedOnce(y)];
	const m = cosine(vx.vec, vy.vec);
	const h = cosine(hashEmbed(x), hashEmbed(y));
	const verdict = (shouldMatch ? m > 0.5 : m < 0.35) ? "PASS" : "FAIL";
	console.log(`  ${verdict} model=${m.toFixed(3)} hash=${h.toFixed(3)} | "${x.slice(0, 30)}..." vs "${y.slice(0, 30)}..."`);
}
