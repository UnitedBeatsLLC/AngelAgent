# Memory Backend Consensus — 2026-12-06 (captured from the muse thread before the ruling)

> Status: **RULING RECEIVED (2026-12-06, Robert: "go" — verdict (c), swap the
> embedder, not the database).** Companion rulings same day: soak "start it
> over" (v2 clock, day 1 = 2026-12-06), disk cleanup authorized.
> **Execution:** step 1 (embedder seam + store model tags) SHIPPED v0.43.9-10
> (flag-off parity locked; no-mix model tags; blend deferred to calibration).
> step 2 (model runner) COMPLETE 2026-12-06: `deploy/embed-model-runner/`
> (MiniLM 384-dim, zero-dep backend preserved via CLI spawn), baseline 4/4
> semantic sanity (model 0.69 vs hash 0.20 on identical phrases; p50 666ms),
> host-warm at `/var/www/angelagent/deploy/embed-model-runner` but DARK.
> **Cutover gates:** disk MARGIN MET (12G free); soak v2 closes ~2026-12-13.
> Then: no-mix backfill + blend recalibration + flag flip + 24h soak.
> This file is the durable copy of the debate that lived only in the muse side-chat
> thread. Nothing below adopts anything: the capability freeze stands, production
> memory behavior is unchanged (the v0.43.7 embedder seam ships FLAG-OFF), and
> adoption happens only when Robert rules.

## The question

AngelAgent's L2 memory is a hash-embedding keyword/vector hybrid over two storage
plumbs (JSON file + node:sqlite). Three plans were on the table:

- **(a) Do nothing / keyword-only** — declare honest scope: this is tag search,
  not semantic search. Cheapest; closes the honesty gap by labeling it.
- **(b) Ship (a) + a hybrid vector index (hnswlib-node / vectra / USearch)** —
  real cosine over real vectors in-process, no database. Adds a native npm dep.
- **(c) Ship (a) + Postgres pgvector in the tenant's own VM** — semantic vectors
  per tenant on infrastructure the tenant already owns and controls.

## The consensus: **(c)-lite = swap the EMBEDDER, not the database**

The core diagnosis everyone agreed on: the vector half of "hybrid" search is a
deterministic 384-dim FNV hashing embedder — token overlap, no semantics. The
bottleneck is the embedder, not the store. Plan (c)'s DATABASE step was voted
over-engineered RIGHT NOW; plan (c)'s semantic intent survives as a pure
embedder swap behind the existing `embedText` seam (`backend/src/embedder.js`,
shipped flag-off in v0.43.7):

1. Hash embedder stays as the degradation fallback (model down = hash search,
   never data loss, never a dropped write).
2. Model path = quantized MiniLM-class ONNX in an EXTERNAL binary via CLI
   transport (`ANGELAGENT_EMBEDDER=model` + `ANGELAGENT_EMBEDDER_BIN`/`_ARGS`,
   stdin text in, 384-float JSON out, 2s timeout) — the backend stays
   zero-dependency, same pattern as PgVectorStore's psql transport. Inference
   off the event loop.
3. Facts stamp `embeddingModel`; search only cosine-scores within one embedder
   (the no-mix rule, below). Old facts default to `fnv-hash-v1`.
4. Then re-embed + baseline + recalibrate the 50/50 blend on a real corpus.

## The dissent (Gemini, valid — its conditions were ADOPTED UNANIMOUSLY)

- **The no-mix rule (ChatGPT's sharpest catch):** model vectors and hash vectors
  must never share one cosine space — the demo corpus would embed one way and
  queries another. Adopted: per-fact `embeddingModel` tags + same-model-only
  scoring (done in v0.43.7, tested).
- **Model-down semantics:** degradation must be explicit and observable, never
  silent drift in search quality. Adopted: the write's tag records WHICH
  embedder produced it (a fact tagged `fnv-hash-v1` while the flag says
  `model` = the model was down at write time — discoverable, not silent).
- **Resource/cold-start shape:** MiniLM in a VM eats RAM and model load costs
  latency on the zero-dep budget. Accepted risk; the external-binary transport
  means the model's runtime (and memory) lives OUTSIDE the Node process.

## BINDING CONDITIONS (adopted from the dissent; the gates)

Production cutover (`ANGELAGENT_EMBEDDER=model` + a shipped model binary) happens
ONLY when ALL of:

1. **Tenant-zero soak closes 2026-12-10** (security failure resets the clock).
2. **Disk margin gate: 12GB+ free on the host** (cutover steps included in the
   runbook; housekeeping steps there resolve the `big-data + postgres` low-margin
   warnings from the 2026-12-05 hygiene scan).
3. **No-mix guard live** (done — v0.43.7).
4. **Baseline + blend recalibration on a real corpus** (consensus step 4; pending).

## Not adopted (recorded so nobody re-argues them)

- The pgvector-in-tenant-VM DATABASE step (plan (c)'s original form).
- The pure keyword-only stance (plan (a)) — the honesty gap is closed instead by
  the seam: the product's hybrid search now has a real semantic path with honest
  fallback labeling.

## Multi-model votes

| Model | Vote | Notes |
|---|---|---|
| Muse | (c) | embedder swap first; pgvector later |
| ChatGPT | (c) | added the no-mix rule (adopted) |
| Gemini | (a) with (c) fallback | conditions above (adopted) |
