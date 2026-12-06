// AngelAgent embedder model runner (consensus 2026-12-06 step 2).
//
// CLI CONTRACT (matches backend/src/embedder.js modelEmbed):
//   stdin  = the text to embed (any size; read to EOF)
//   stdout = ONE line: JSON array of 384 finite floats, unit-normalized
//   stderr = diagnostics only (never stdout pollution - stdout must stay
//            parseable as exactly one JSON line)
//   exit 0 = success; non-zero = failure (the seam degrades to the hash
//            embedder - model down is degradation, never data loss)
//
// MODEL: Xenova/all-MiniLM-L6-v2 - ONNX quantized (~25MB), 384-dim output,
// the same dimensionality as the hash embedder so the no-mix model tags can
// hold both generations of vectors in one store. Tokenizer + mean pooling +
// normalization all come from @xenova/transformers; this file is deliberately
// tiny. The model downloads once into ./models (pre-warm with `./install.sh`
// so the production cutover never hits a cold download).
//
// ONE-SHOT SPAWN NOTE: the seam spawns this process per embed. First-run
// model load dominates (~0.5-1.5s warm-cache), so production cutover sets
// ANGELAGENT_EMBEDDER_TIMEOUT_MS=8000 (the seam's default 2s is sized for
// nothing heavier than the hash embedder). If embed volume ever makes the
// per-call load visible in UX, the next step is a persistent-daemon protocol
// on the same seam (queued in TODO.md) - not needed at tenant-zero scale.

import { pipeline } from "@xenova/transformers";

const DIMS = 384;
const MODEL = process.env.ANGELAGENT_EMBED_MODEL || "Xenova/all-MiniLM-L6-v2";

async function main() {
	let text = "";
	process.stdin.setEncoding("utf8");
	for await (const chunk of process.stdin) text += chunk;
	if (!text.trim()) {
		// Empty input is a contract violation, not an empty embedding - the
		// seam must fall back rather than store a zero-signal vector.
		process.stderr.write("embed-runner: empty input\n");
		process.exit(2);
	}

	const extract = await pipeline("feature-extraction", MODEL);
	const out = await extract(text, { pooling: "mean", normalize: true });
	let vec = Array.from(out.data);
	if (vec.length !== DIMS || !vec.every(Number.isFinite)) {
		process.stderr.write(`embed-runner: bad output shape (${vec.length})\n`);
		process.exit(3);
	}
	// Belt-and-braces renormalize: float32 pooling can drift off unit norm.
	const norm = Math.hypot(...vec) || 1;
	vec = vec.map((v) => Number((v / norm).toFixed(6)));
	process.stdout.write(JSON.stringify(vec));
	process.exit(0);
}

main().catch((err) => {
	process.stderr.write(`embed-runner: ${err?.message || err}\n`);
	process.exit(1);
});
