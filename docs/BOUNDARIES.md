# Source-of-Truth & Boundary Matrix

> Added from the 2026-12-01 three-model consensus (Gemini's call: "an explicit
> contract showing which service owns what — preventing split-brain state or
> duplicated enforcement"). This is the living version of that contract.

## Ownership matrix

| Concern | Owner (source of truth) | Consumers | Rule |
|---|---|---|---|
| Tenant config, roles, flow rules | **AngelAgent `tenant.js` / store** (Node tenant API) | prompts, messaging policy, aicrm aggregates | Flow rules may only change after the change is shown to affected employees (2026-11-24) |
| Identity, admissions, signed envelopes, channels | **AngelAgent `messaging.js`** | HyperNexus bus (bridge copy), future platform adapters | The signed envelope in the AngelAgent store is authoritative; bus copies are notifications |
| Prompt composition (platform-core → tenant → workspace ×9 → role → session) | **AngelAgent `prompts.js` + `workspace.js`** | agent runtime | Every seeded workspace file composes; layer names are test-pinned |
| Agent inference loop, tool dispatch, approvals | **AngelAgent `agent.js` / `kernel.js`** | chat surfaces | Fail-closed tool classification; approval-gated effects |
| Per-user VM lifecycle (create/exec/snapshot/rollback/pause) | **AngelAgent `sandbox.js`/`hypervisor.js`/`guest-agent.js`** (Cloud Hypervisor client) | agent runtime | Snapshot rollback is the recoverability primitive |
| Vector/keyword memory store | **AngelAgent `pgvector.js` / `sqlite-store.js`** | memory search, prompts | Hybrid ranking; tenant-scoped |
| Cross-session bus, session lifecycle, MCP catalog | **HyperNexus Go kernel (:7778)** | lanes, bridge | Bus transport is NOT the trust layer — unsigned bus traffic is an unauthenticated hint |
| Runtime base (Go kernel + Node tenant API), routing | **TormentNexus kernel + LiteLLM/Bifrost** (locked 2026-11-25) | everything | AngelAgent must not duplicate provider/routing plumbing (Gemini's drift warning) |
| Sandboxes for the platform (full VM per user) | Locked 2026-11-25 decision | | |
| Memory/state backend | **Postgres/pgvector** (locked 2026-11-25) | | |

## Hard boundaries (enforced, negative-tested)

1. **Tenant wall**: cross-tenant sends, channel membership, joins, and
   observation are denied (403) — `messaging.js`, "messaging gates" test.
2. **Employee-private wall**: `private-chats` content never fans out to
   channels and employee-only channels are strictly member-only (coordinators
   excluded) — flow rules, enforced at send + observe time.
3. **Secret wall**: vault references only; secrets rejected at connector
   registration; export/import is secret-free by design.
4. **Non-principal coordinator**: observation is read-only; every send needs
   the sender's own signature.
5. **Model-name wall**: no third-party model name is ever surfaced as the
   product (prompt contract + tests).

## Failure-mode & fault-injection backlog (Gemini's addition, to be tested)

- VM pause/rollback mid-tool-call: what does the tool loop see? (checkpointed turns exist; verify)
- LiteLLM/Bifrost timeout/rate-limit mid-stream: SSE degradation path
- Postgres/pgvector degradation: memory search fail-soft behavior
- Worker/supervisor restart: objective + message delivery recovery (background result delivery is still TODO)
- Noisy-neighbor quota/backpressure: per-tenant limits (none yet)
- PII/chat-content boundary tests: aicrm aggregates + observation surfaces must never carry chat payloads (design says no; prove it)
