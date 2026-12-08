# Reference-Architecture Reality Matrix

> **Purpose:** an honest map of where the implementation actually stands against
> the Muse reference architecture (docs/SPEC.md) and the target backend
> architecture, as of **v0.43.37 (2026-12-08)**. The honesty doctrine applies:
> nothing here is aspirational. `BUILT` = exercised by tests or live probes;
> `PARTIAL` = real code exists but a named gap remains; `GAP` = spec/notes only.
> Update this file when a row changes state.

## B1 — Runtime & front door

| Component | State | Evidence / named gap |
|---|---|---|
| Node tenant API (tenants, prompt, sessions, tasks, approvals, memory, export, hierarchy, council) | **BUILT** | production at unitedbeats.net; VERIFY 200+ tests |
| Streaming tool-calling loop + checkpointed turns + approval resume | **BUILT** | live-proven (model paused → approval → resumed) |
| Objective workers + heartbeat scheduler | **BUILT** | durable claim/reschedule/complete; Web Push |
| Eager background compaction (its own small model, Muse-style) | **PARTIAL** | 50k-char threshold compaction exists; no dedicated compaction model |
| Per-subagent transcripts | **BUILT** | subagent transcripts landed v0.7.0 (JSONL-style history) |
| HyperNexus gateway as the tenancy/auth front door | **PARTIAL** | kernel + MCP manifest gate live; full front-door role (API keys, rate limits) is the K-series kernel work |

## B2 — Inference & memory

| Component | State | Evidence / named gap |
|---|---|---|
| LiteLLM sidecar routing/fallback/metering | **BUILT** | deployed + verified live (`deploy/litellm/`) |
| Bifrost embedded-Go alternative | **GAP** | evaluated on paper only (deliberate: LiteLLM works) |
| Per-VM Postgres + pgvector as primary memory | **GAP** | interface swap exists; deployment-blocked (needs the VM host); production uses SQLite central store |
| Hybrid vector search (384-dim + keyword, no-mix model tags) | **BUILT** | embedder cutover staged dark; seam proven live on the deployed tree |
| Local ONNX sidecars (safety/injection classifiers, reranker) | **PARTIAL** | MiniLM runner built + baselined (0.69 vs 0.20 hash); ONNX runtime honestly disabled; classifiers on the roadmap |

## B3 — VM manager

| Component | State | Evidence / named gap |
|---|---|---|
| SandboxManager interface (exec/snapshot/rollback/pause) | **BUILT** | workspace dev driver; labeled never-for-untrusted-tenants |
| Cloud Hypervisor microVM path | **PARTIAL** | proven end-to-end on the dev host (create/exec/snapshot/destroy, guest vsock exec, per-user supervisor); NOT the production hosting path yet |
| Reliable Volume (LUKS2 graft/replace rollouts) | **GAP** | design in SPEC; nothing built |
| Identityless pre-boot + identity graft (~40 s ready) | **GAP** | design in SPEC |
| Leased browser VM + a11y-tree driving + action guard | **GAP** | design in SPEC; the A2A connector covers the DOM-surface direction instead |

## B4 — Config, connectors, egress, credentials

| Component | State | Evidence / named gap |
|---|---|---|
| Workspace config files (AGENTS/SOUL/IDENTITY/USER/MEMORY/… layering) | **BUILT** | seeded per tenant, prompt-wired, traversal-safe |
| Fail-closed scoped skills/tools manifest | **BUILT** | CI guard enforces least privilege |
| Connector registry (vault refs only, live probe) | **BUILT** | secret fields rejected; A2A extension + conformance 27/27 |
| Per-tenant MCP client registry + OAuth flows + progressive disclosure | **PARTIAL** | MCP manifest gate live; per-tenant registry + OAuth open |
| Surrogate credentials (authd-style; model never sees tokens) | **PARTIAL** | R-5 work-account service-address capture + session mint; full SO_PEERCRED surrogate pattern is future |
| Sentinel-style egress (MITM allowlist + eBPF floor + fake-IP DNS) | **GAP** | the kernel/tool gateway is the intended owner; per-host allowlists + tainted-content → approval are the first slice |
| Per-topic information-flow rules (employee-visible) | **BUILT** | rules shown to employees; changes audited |

## B5 — Scheduler/heartbeat

| Component | State | Evidence / named gap |
|---|---|---|
| Durable scheduled-task runner | **BUILT** | v0.8.0; live soak (7-day tenant-zero) runs on it |
| Web Push notifications | **BUILT** | R-2 done (alerts + heartbeat push) |

## Cross-cutting

| Component | State | Evidence / named gap |
|---|---|---|
| Signed agent identity (Ed25519 envelopes, replay rejection, A2A) | **BUILT** | extension v0.2 + two-implementation conformance; QA-RIG proves both legs on prod |
| Multi-model council (`POST /api/council`) | **BUILT** | consensus runs done (Hermes ratified as harness-connector, not core) |
| Secret-free tenant export/import | **BUILT** | export strips provider/embeddings; demo-seed restore verified |
| Honest status surfaces (no capability claims without evidence) | **BUILT** | memory/backend reports which store answered; ONNX disabled shown in the checklist |

## The honest gap list (what the next milestones actually are)

1. **Per-VM Postgres/pgvector** — the single biggest architecture delta left. Everything else in B2 is done or deliberately deferred.
2. **Production VM hosting** (Cloud Hypervisor on the server + Reliable Volume) — B3's remaining half.
3. **Egress governance** (allowlist + eBPF floor + tainted-content approval) — B1/B4 security layer.
4. **Surrogate credentials + per-tenant MCP/OAuth** — B4 completion.
5. **ONNX classifier sidecars** — safety layer, on the roadmap behind the cutover.

Everything in the "client contracts" section is satisfied by the live API today.
