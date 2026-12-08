// Embedder seam (2026-12-06 multi-model consensus, verdict (c) 2-1).
//
// The consensus decision: swap the EMBEDDER, not the database. Today's
// "vector" half of hybrid search is a deterministic 384-dim FNV hashing
// embedder - token overlap, no semantics. This module puts a REAL embedding
// model behind the same seam (`embedTextAsync`) with the hash embedder as the
// degradation fallback, so "search by meaning" becomes true without a second
// database, a migration, or any new npm dependency (the backend stays
// zero-dep: model inference runs in an EXTERNAL binary, the same CLI-transport
// pattern PgVectorStore uses for psql).
//
// BINDING CONDITIONS (adopted from the consensus dissent, unanimous):
//   - This ships FLAG-OFF. `ANGELAGENT_EMBEDDER=model` enables the model path;
//     anything else (unset/`hash`) keeps today's exact behavior.
//   - Production cutover is gated on the tenant-zero soak close (2026-12-10)
//     AND a disk-margin gate - those gates live in TODO.md and are enforced by
//     humans, not code. Flag-off code is behavior-identical and safe to deploy.
//   - NEVER mix model vectors and hash vectors in one cosine search (ChatGPT's
//     sharpest catch): facts carry `embeddingModel`, and searchFacts only
//     cosine-scores facts whose tag matches the query's embedder. Everything
//     else contributes keyword score only. Cross-model cosine is meaningless.
//
// Transport contract (CLI): the binary receives the text on stdin and prints
// ONE line of JSON: an array of finite numbers (the model's dimensionality -
// MiniLM-class = 384, same shape as the hash embedder). Optional
// ANGELAGENT_EMBEDDER_ARGS passes arguments (e.g. `node runner.js`,
// `python embed.py model.onnx`) so the transport works for scripts and
// interpreters on every OS, not just native executables. Non-zero exit,
// timeout (ANGELAGENT_EMBEDDER_TIMEOUT_MS, default 2000), malformed output,
// or a dimensionality mismatch all fail closed to the hash fallback - model
// down is degradation, never data loss and never a dropped write.

import { spawn } from "node:child_process";

export const EMBED_HASH = "fnv-hash-v1";
export const EMBED_MODEL = "minilm-onnx-v1";
const DIMS = 384;

// Deterministic 384-dim hashing embedder (the pre-existing dev stand-in; kept
// byte-identical so flag-off scores do not drift).
export function hashEmbed(text) {
  const vec = new Array(DIMS).fill(0);
  for (const token of String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) { h ^= token.charCodeAt(i); h = Math.imul(h, 16777619); }
    vec[Math.abs(h) % DIMS] += 1;
    vec[Math.abs(h >> 8) % DIMS] += 0.5;
  }
  const norm = Math.hypot(...vec) || 1;
  return vec.map(v => Number((v / norm).toFixed(6)));
}

function modelEnabled() {
  return process.env.ANGELAGENT_EMBEDDER === "model" && Boolean(process.env.ANGELAGENT_EMBEDDER_BIN);
}

// One model inference through the CLI transport. Throws on ANY anomaly -
// the caller (embedTextAsync) owns the fallback decision.
function modelEmbed(text) {
  const bin = process.env.ANGELAGENT_EMBEDDER_BIN;
  const args = String(process.env.ANGELAGENT_EMBEDDER_ARGS || '').split(/\s+/).filter(Boolean);
  const timeoutMs = Number(process.env.ANGELAGENT_EMBEDDER_TIMEOUT_MS || 2000);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    let settled = false;
    const done = (fn, arg) => { if (!settled) { settled = true; clearTimeout(timer); fn(arg); } };
    const timer = setTimeout(() => { child.kill(); done(reject, new Error("embedder timeout")); }, timeoutMs);
    child.on("error", (err) => done(reject, err));
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => {
      if (code !== 0) return done(reject, new Error(`embedder exit ${code}`));
      try {
        const vec = JSON.parse(out.trim().split("\n").pop());
        if (!Array.isArray(vec) || vec.length !== DIMS || !vec.every(Number.isFinite))
          return done(reject, new Error(`embedder output invalid (want ${DIMS} finite numbers)`));
        const norm = Math.hypot(...vec) || 1;
        done(resolve, vec.map(v => Number((v / norm).toFixed(6))));
      } catch (err) { done(reject, new Error(`embedder output not JSON: ${err.message}`)); }
    });
    child.stdin.on("error", () => {}); // broken pipe is a failure path like any other
    child.stdin.write(String(text));
    child.stdin.end();
  });
}

// The seam: model when enabled and healthy, hash otherwise. Returns the
// vector AND its model tag so writers can stamp facts and search can enforce
// the no-mix rule. Model failure degrades to hash silently-but-honestly: the
// tag records WHICH embedder produced the vector, so a degraded write is
// discoverable (facts tagged fnv-hash-v1 while the flag says model = the
// model was down at write time).
//
// flagModel() answers "what does the flag INTEND for new writes" without
// spawning the runner (a health check must not cost a 666ms model load).
// The runtime truth lives in the per-fact tags - /api/memory/backend reports
// both so the cutover probe can verify the path is actually live
// ("do not trust the flag alone", MEMORY_CUTOVER_RUNBOOK §2).
export function flagModel() {
  return modelEnabled() ? EMBED_MODEL : EMBED_HASH;
}
export async function embedTextAsync(text) {
  if (modelEnabled()) {
    try {
      return { vector: await modelEmbed(text), model: EMBED_MODEL };
    } catch {
      // degrade, never drop
    }
  }
  return { vector: hashEmbed(text), model: EMBED_HASH };
}
