# Embed Model Runner (consensus 2026-12-06, step 2)

The MiniLM-class embedding model binary the memory cutover needs. **Built and
baselined off-production; it stays dark until the 7-day soak closes** (~Dec 13),
per Robert's rulings (memory = "go", soak = "start it over").

## Why a separate directory

The backend is zero-dependency by architectural value (ARCHITECTURE.md #1), so
the model runtime (`@xenova/transformers` + ONNX) lives here, outside it. The
backend spawns this runner like it spawns `psql` for pgvector — a CLI seam, not
a library link. `backend/src/embedder.js` already speaks this contract
(`modelEmbed`); tests pin it (`embedder-flag-off.test.js`).

## Contract

- stdin: the text to embed
- stdout: ONE line — JSON array of 384 finite floats, unit-normalized
- stderr: diagnostics only
- exit 0 = success; non-zero = the seam falls back to the hash embedder
  (model down is degradation, never data loss)

## Baseline results (2026-12-06, pink + host)

| gate | result |
|---|---|
| contract | 384 dims, finite, unit norm ✓ |
| determinism | identical vectors on repeat ✓ |
| latency (one-shot spawn) | p50 666ms / p95 763ms ✓ (< 8s cutover timeout) |
| semantic: "flight delayed" vs "plane arrived late" | model **0.694** vs hash 0.204 |
| semantic: "reset password" vs "forgot credentials" | model **0.678** vs hash 0.195 |
| semantic: unrelated pairs | model 0.151 / 0.007 (hash 0.000) ✓ |

The hash-embedder column is the "garbage-in" evidence: it scores semantically
identical phrases at ~0.2. This table is what blend recalibration reads.

## Cutover config (post-soak only)

```bash
ANGELAGENT_EMBEDDER=model
ANGELAGENT_EMBEDDER_BIN=node
ANGELAGENT_EMBEDDER_ARGS=/var/www/angelagent/deploy/embed-model-runner/runner.mjs
ANGELAGENT_EMBEDDER_TIMEOUT_MS=8000
```

## Install / pre-warm

`bash install.sh` — npm install (isolated) + a first real embedding so the
model downloads into `./models` before production ever touches it.

## Gotchas found (2026-12-06)

- **pink's `NODE_OPTIONS=--tls-min-v1.3`** breaks npm TLS through the local
  middlebox (which negotiates TLS 1.2): run installs as `NODE_OPTIONS= npm ...`.
- **npm v11 install-scripts gate** leaves `protobufjs`/`sharp` postinstalls
  unapproved by default — neither is needed for text embeddings; ignore.
- One-shot spawn loads the model per call (~0.6-0.8s). Fine at tenant-zero
  scale; if embed volume ever shows in UX, the next step is a persistent-daemon
  protocol on the same seam (queued in TODO.md).

## Protocol evolution (called out in the consensus)

The seam's transport is the scaffold's one-shot CLI. A persistent daemon
(line-per-request) is the drop-in upgrade for latency; nothing outside
`embedder.js` changes when that day comes.
