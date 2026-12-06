# Memory-Backend Multi-Model Consensus — 2026-12-06

> **Provenance:** verbatim extraction from the Muse thread
> `https://muse.ai/thread/1d9321db-a53e-496f-a265-dfaffb977046` via CDP DOM
> read on 2026-12-06 (the plan previously existed ONLY in that chat thread —
> this artifact was created so the ruling is made on readable evidence).
> Participants: Muse (facilitator), ChatGPT, Gemini, Bobbi.
> **Ruling is Robert's** — this document is the evidence, not the decision.
>
> **See also:** `docs/MEMORY-BACKEND-CONSENSUS.md` (v0.43.7) — the curated
> decision doc (question, three plans, verdict) written by the lane that
> captured this topic first. This file is the verbatim evidence appendix to
> that document.

## Verbatim discussion (full memory-backend section)

memory backend. Production (single Hetzner box, unitedbeats.net) currently runs the local-store: persistent SQLite, keyword/FTS search only, vectorSearch=false. The UI claimed "search by meaning / hybrid keyword + vector ranking" and we just made the copy honest instead of wiring the feature. Question: for a white-label SMB agent platform at $0 revenue, pre-first-paying-customer, mid capability-freeze, with the tenant-zero soak running (ends 12-10) and disk pressure on the host, should we (a) wire Postgres + pgvector on production now for hybrid vector search, (b) stay keyword-only until the first paying tenant and revisit, or (c) something smarter — e.g., sqlite-vec embedded in the existing store, or kernel-side vectors via the HyperNexus Go kernel that already runs on the box (:7778)? Consider: ops burden on a one-person fleet, the freeze's spirit (no new capability vs. closing a truth gap), search quality's direct effect on agent memory usefulness, migration cost either way, and blast radius if a tenant grows. Return: your consensus recommendation with the strongest dissent on record, failure modes of EACH option (a/b/c), and if (a) or (c): a concrete minimal implementation plan with verification steps. Keep it decision-dense.

Both outside legs are out — ChatGPT and Gemini each got the question verbatim with the verified codebase facts. While they deliberate, here's the ground truth I pulled from the code firsthand, because it reframes the question, plus my own leg.

What the code actually says (verified today, pink repo):

The production store isn't really "SQLite search" — SqliteStore is the same JSON document persisted as one row in SQLite. Fact search is an in-memory scan.
The "vector" half of today's hybrid is a 384-dim FNV hashing bag-of-words — token-overlap in a trench coat. Zero semantics. The honest copy was correct; vectorSearch=false is arguably still generous, since hash-cosine is being blended 50/50 into scores.
PgVectorStore already exists — stock Postgres 18, embeddings as REAL[] (no pgvector extension needed), psql-CLI transport, zero npm deps, env-gated, unused. It was built expecting a real embedding model behind the existing embedText interface.
The Go kernel has no embedding pipeline at all. Kernel-side vectors is the biggest build on the table, not the smallest.

My blunt leg: (c) — swap the embedder, not the database. The missing feature was never Postgres. It's a real embedding model. embedText is a designed swap point: drop in a local MiniLM-class ONNX embedder (384-dim, same shape — literally the Muse reference setup), keep the hash embedder as offline fallback, keep the store exactly as-is, re-embed facts on write, backfill lazily. That closes the truth gap — "search by meaning" becomes true — with no new service to babysit, no migration, no freeze violation in spirit (it's completing a stubbed interface, not adding capability surface), and zero blast-radius change. sqlite-vec is a mirage right now: search is an in-memory scan over a document store, so an embedded vector index means rewriting the store's shape to buy performance nobody needs at zero tenants. Option (a) buys you a second database to patch, back up, and feed disk to — on a disk-pressured box, mid-soak — to store embeddings produced by a model you still haven't wired. Option (b) is defensible but leaves agent memory — the product's core promise — running on token overlap while you sell "agents that remember."

Full consensus with the strongest dissent, failure modes for all three, and the minimal plan lands when the Gemini and ChatGPT legs come back.

Browser
Completed · Review AngelAgent memory backend and search claims
Open preview
Browser
Completed · Review AngelAgent memory backend and search claims
Open preview
You:

Note: the audit task message that just re-appeared was an accidental duplicate from my tooling — IGNORE it, do NOT re-run the audit. Your memory-backend consensus answer is the only thing I'm waiting on.

Noted — audit stays closed, no re-run. The only open item is the memory-backend consensus: ChatGPT and Gemini legs are both still running, and the synthesis lands the moment they report back.

Consensus is in. Full record:

Decision Consensus — AngelAgent Production Memory Backend (Dec 6, 2026)

Question: (a) wire Postgres + pgvector on production now, (b) stay keyword/hash-only until first paying tenant, or (c) something smarter.

Legs: Muse (Bobbi — code-verified brief), ChatGPT (verbatim leg via browser, Dec 6), Gemini (verbatim leg via browser, Dec 6). Ground facts verified firsthand from the pink repo Dec 6: SqliteStore persists the whole DB as ONE JSON document row in SQLite; Store.searchFacts blends keyword + cosine over a deterministic 384-dim FNV hashing embedder (no semantics); PgVectorStore exists (stock Postgres 18, REAL[], psql-CLI transport, env-gated, unused); the Go kernel has no embedding pipeline.

Verdict: (c), 2–1 — with the dissent's timing constraint adopted as binding

Consensus recommendation: Swap the embedder, not the database. Put a real local MiniLM-class ONNX embedding model behind the existing embedText interface, keep the current store, keep the hash embedder as fallback — BUT build and baseline it off-production now, and cut production over only AFTER the tenant-zero soak closes (Dec 10), behind a feature flag. Postgres/pgvector, sqlite-vec, and kernel-side vectors are all deferred/rejected for now, unanimously.

Muse: (c), deploy as a narrow truth-gap closure.
ChatGPT: (c), full plan + acceptance gates (below).
Gemini: (b) — DISSENT (see below). Its soak-timing and disk/RAM objections are adopted as binding conditions on the (c) plan even though its headline recommendation lost.
Unanimous (3/3)
NOT (a) now: pgvector wired to the FNV embedder is garbage-in with a second daemon's ops bill; disk pressure + mid-soak timing make it the worst option on the table.
Kernel-side vectors rejected: the Go kernel has zero vector infrastructure; building it there is a greenfield scope explosion and couples product memory semantics into the runtime.
sqlite-vec deferred: native-extension fragility in node:sqlite, and pointless while search i
MEMORY-BACKEND-CONSENSUS-2026-12-06.md
MD

Verdict: (c), 2–1 — swap the embedder, not the database. Me and ChatGPT for (c); Gemini dissents for (b), and its two hardest objections are adopted as binding conditions anyway.

Where all three agree (unanimous):

(a) is out. PgVectorStore wired to the FNV hash embedder is garbage-in with a second daemon's ops bill. Postgres fixes storage; the defect is semantic. Wrong problem first.
Kernel vectors are out — zero infrastructure there, greenfield build, couples product memory into the runtime.
sqlite-vec is out for now — native-extension fragility in node:sqlite, and pointless while search is an in-memory scan over a document blob.
The end-state direction is identical in all three legs: real embeddings behind embedText on the existing store; storage migration later, when measured, not imagined.

The (c) plan, tight: quantized MiniLM-class ONNX behind the existing embedText seam, inference off the event loop, hash embedder as fallback, per-fact model/version metadata, idempotent background re-embed (never mix FNV and model vectors in one search — ChatGPT's sharpest catch), blend weights recalibrated on a real baseline corpus instead of assuming 50/50, cross-tenant isolation and model-down degradation tested, cutover behind a flag with flag-off rollback.

The dissent, on record (Gemini): the truth gap is already closed — by the honest copy. What's left is a quality upgrade, and freezes defer quality upgrades. ONNX on that box costs 150–400 MB disk and 300–500 MB RSS against known disk pressure, and touching prod mid-soak muddies the baseline for a feature zero customers are bottlenecked on. Its path: first paying tenant → normalize the SQLite schema first → embeddings after.

How the consensus resolves it: build and baseline (c) NOW on pink, but the production cutover is gated on two things — the soak closing Dec 10, and a hard disk gate: if Hetzner can't absorb the runtime + model with real margin, it stops and Gemini's API-embedder variant or plain waiting wins by default.

One thing all three legs flagged independently, and it's the sleeper issue: the single-blob JSON store's write amplification will bite before vector scale ever does. First paying tenant, a ~2–5 MB blob, or measured write stalls — any one triggers schema normalization, and that's the next decision you'll owe.

Message
Bobbi
