# Memory Cutover Runbook — model embedder go-live (post-soak)

**Status: READY, NOT EXECUTED.** Executes only after the tenant-zero soak v2
closes (~2026-12-13, day 7 accepted). Everything below is pre-staged: the seam
is shipped (v0.43.9-10), the model runner is built, baselined, and **warm on
the host** (`/var/www/angelagent/deploy/embed-model-runner`, model cached in
`./models`), disk margin is met (12G free). The cutover is a flag flip plus
these verifications — no new code lands during the window.

Decision provenance: `docs/MEMORY-BACKEND-CONSENSUS.md` (verdict (c), Robert's
ruling 2026-12-06: swap the embedder, not the database). Baseline evidence:
`deploy/embed-model-runner/README.md` (model 0.69 vs hash 0.20 on identical
phrases — the hash column is the "garbage-in" measurement motivating all of
this).

---

## 0. Pre-flight (all GREEN as of 2026-12-06)

- [x] Embedder seam `backend/src/embedder.js` shipped; flag-off parity locked
      by `backend/test/embedder-flag-off.test.js` (3 cases).
- [x] Store carries `model` tags on every embedding ("no-mix" rule: one fact =
      one model generation per retrieval; mixed generations never blend).
- [x] Model runner live + warm on the host; contract verified there
      (384 finite floats, unit norm, one JSON line).
- [x] Disk margin: 12G free on `/` (gate was 12GB+).
- [ ] Soak v2 day 7 SOAK-OK (auto-runs 09:00 daily; close ~2026-12-13).
      **A security failure at any point resets this clock — do not cut over
      on a broken chain.**

## 1. Flag flip

```bash
# on hetzner, in the pm2 environment for 'angelagent':
ANGELAGENT_EMBEDDER=model
ANGELAGENT_EMBEDDER_BIN=node
ANGELAGENT_EMBEDDER_ARGS=/var/www/angelagent/deploy/embed-model-runner/runner.mjs
ANGELAGENT_EMBEDDER_TIMEOUT_MS=8000
```

Then `pm2 restart angelagent --update-env` and confirm `/api/health` is ok.

The flag is additive by design: with it unset (or the runner down) the store
silently falls back to the hash embedder — model-down is **degradation, never
data loss**. That property is what makes this window low-risk.

## 2. Verify the model path is actually live (do not trust the flag alone)

- Write one memory fact, read it back, and confirm its embedding is tagged
  `minilm-onnx-v1` — NOT `fnv-hash-v1` (those are the real tags `embedder.js`
  stamps; this doc's earlier `model:all-MiniLM-L6-v2`/`hash-v1` names were
  prose shorthand). New writes prove the path; they do NOT re-embed old
  facts (see §4). The v0.27.1 no-leak contract strips embeddings from every
  API surface, so the observable proof is `/api/memory/backend`'s `embedder`
  block: `{ flag, flagModel, factsByModel: { "fnv-hash-v1": N, "minilm-onnx-v1": M }, blend }` —
  `flagModel` is what the flag INTENDS, `factsByModel` is the runtime truth
  (write a fact, watch the model tag's count move — "do not trust the flag
  alone"). `deploy/cutover-probes.mjs` CP-1 automates exactly this.
- The agent runs as pm2 service `angelagent` on this host (NOT
  hypernexus-kernel): `pm2 logs angelagent --nostream --lines 400 | grep -i
  "embed fallback"` should be ABSENT. Fallback events mean the runner failed —
  check `deploy/embed-model-runner` stderr before proceeding.
- Search latency sanity: `/api/memory/search?q=<probe>` should return well
  under 2s (runner one-shot p50 666ms + store scan). MEASURED 2026-12-09 on
  hetzner (n=30, warm model, one-shot spawn per call): min 544ms / p50 574ms
  / p95 865ms / max 914ms — the p95-margin debt is CLOSED with data: even
  p95 + a store scan stays comfortably under the 2s gate.

## 3. Blend recalibration (the measured default)

`backend/src/store.js` `searchFacts()` blends keyword + vector scores
(`BLEND_KEYWORD`/`BLEND_VECTOR` = 50/50 today — chosen when the "vector" leg
was the hash embedder itself, i.e. when both legs were the same weak signal).
The weights are env-configurable: `ANGELAGENT_MEMORY_BLEND="vector/keyword"`
(e.g. `"0.7/0.3"`; default 0.5/0.5 so flag-off is byte-identical, invalid
values warn loudly and use the default). With a real model the measured
basis changes (baseline: 0.69 vs 0.20 on identical phrases), so set:

**vector 0.7 / keyword 0.3** — vector-heavy, but the keyword leg stays as the
exact-token safety net (IDs, names, rare strings that embeddings blur).

Verify with three probe classes against the store before/after the change
(this is the acceptance for the new blend):

1. **Paraphrase** ("the flight was delayed" vs a fact written as "plane
   arrived late") — must rank top-3 with the model; will fail with hash.
2. **Exact token** (a fact ID or a distinctive name) — must STILL rank top-1.
   This is what the keyword leg protects; do not drop it.
3. **Unrelated** (semantically distant query) — no fact should score above
   ~0.4 cosine-equivalent; guards against hubness.

If probe 2 regresses, keep the blend at 0.5/0.5 and file the finding in TODO —
do not chase the number for its own sake.

The three probe classes are executable as CP-4/CP-5/CP-6 in
`deploy/cutover-probes.mjs` (it provisions a clean `cp-<ts>` tenant, runs
§2 as CP-1..CP-3 and the no-leak contract as CP-7, then tears everything
down — same hygiene as `deploy/tenant-zero.mjs`):

```bash
ssh hetzner 'cd /var/www/angelagent && ANGELAGENT_URL=https://unitedbeats.net node deploy/cutover-probes.mjs'
```

## 4. Model-tag backfill (eager vs lazy)

Existing facts keep their `hash-v1` vectors until rewritten. Two honest paths:

- **Lazy (default, zero-risk):** facts re-embed when next written/updated.
  Retrieval never mixes generations (the no-mix tag rule) — old facts simply
  search on the hash vector until touched. Fine at tenant-zero volume.
- **Eager (optional, at cutover):** iterate facts via the memory API and
  re-PUT each with its own content to force re-embedding under the model.
  Only do this AFTER §3's probes pass. Watch for duplicate/history entries
  the write path may create — verify on a single fact first.

## 5. 24h soak of the model path

Leave the flag on for 24 hours and watch:

- embed fallback events (want: zero),
- p95 search latency (want: < 2s),
- the tenant-zero PII sentinel (want: clean — the runner sees query text;
  it is a local model, nothing leaves the box),
- one human sanity search from the PWA ("search by meaning" should actually
  behave like it).

## 6. Rollback (single command, always safe)

Unset `ANGELAGENT_EMBEDDER` and `pm2 restart angelagent --update-env`. The
hash embedder resumes; model-tagged vectors are simply ignored by the no-mix
rule; no data is lost or corrupted in either direction. This property — that
rollback is boring — is why verdict (c) won.

---

## Open items this runbook deliberately defers

- Persistent-daemon runner protocol (drops the ~600ms per-call model load) —
  queued in TODO.md; not needed at tenant-zero scale.
- sqlite-vec / kernel-side vectors — parked per the consensus (blast radius
  vs benefit at zero tenants).
