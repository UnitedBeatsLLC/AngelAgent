# AngelAgent — Subagent Execution Plan

> Purpose: decompose the remaining work into **self-contained units** that a
> subagent can pick up cold and execute against a testable acceptance bar.
> Each unit is scoped so one writer touches it in isolation (no two units
> below edit the same file), which is what makes parallel execution safe.

**Verify everything:** `cd backend && npm test` (53/53 today) · `node tools/verify.mjs backend` (repo root)

---

## 0. Correction to TODO.md (read first)

`TODO.md` is **stale** — it lists P0/P1 items that are already built. Verified present:

| TODO claims | Reality |
|---|---|
| P0 tenant config model | `backend/src/tenant.js` — `defaultTenant`, `validateTenant`, `seedDemoTenant`, `brand`, `domain`, `persona`, `roles` (per-role persona + tool allowlist), `DEFAULT_FLOW_RULES` |
| P0 model-gateway interface | `backend/src/gateway.js` — `Gateway`, `providerForTenant`, `MockProvider`, `OpenAICompatibleProvider` |
| P1 tool gateway + approval + audit | `tools.js`, `agent.js` approval intents, audit across 11 files |
| P1 scheduled tasks / heartbeat | scheduler loop behind `ANGELAGENT_SCHEDULER_MS`, 8 files |
| P2 sandbox VM spike | **done** — `sandbox.js`, `hypervisor.js`, `deploy/vm-supervisor.py` (v0.21.0–v0.26.0) |
| P4 whitelabel admin (data model) | present in `tenant.js`; **the admin surface is what's missing** |

So the plan below reflects the *actual* gaps.

---

## Units

### A1 — Local model provider adapter

- **Gap:** only `MockProvider` + `OpenAICompatibleProvider` exist; TODO asks for "2: one hosted, one local". Only 1 file mentions a local provider.
- **Scope:** add `OllamaProvider` (or a named `LocalProvider`) to `backend/src/gateway.js`, selected by `tenant.provider.kind = 'local'` / `'ollama'`, reading `ANGELAGENT_PROVIDER_BASE_URL` defaulting to `http://127.0.0.1:11434`. Reuse the existing streaming contract from `OpenAICompatibleProvider`.
- **Touches:** `backend/src/gateway.js`, `backend/test/kernel.test.js`
- **Acceptance:**
  1. `npm test` green, +2 tests: provider selected by kind; graceful "unavailable" (not throw) when nothing is listening.
  2. No change to any other provider's behaviour (existing tests untouched).
- **Deps:** none · **Size:** S · **Class:** mechanical · **Parallel-safe:** yes

### A2 — Whitelabel admin API + surface

- **Gap:** brand/domain/persona/roles exist in the tenant model but there is no admin CRUD.
- **Scope:** `GET/PUT /api/tenant/brand`, `/persona`, `/roles`, persisted through `store`, fail-closed on validation errors (400 with the `validateTenant` error list).
- **Touches:** `backend/src/server.js`, `backend/test/server.test.js`
- **Acceptance:**
  1. Round-trip test: PUT brand → GET returns it.
  2. Invalid tenant → 400 + the exact `validateTenant` errors.
  3. `npm test` green.
- **Deps:** none · **Size:** M · **Class:** coupled (server.js is 1178 lines) · **Parallel-safe:** no — **single writer**

### A3 — Per-topic flow rules visible in-app

- **Gap:** `DEFAULT_FLOW_RULES` exists; TODO P4 requires them *visible* in-app (Robert-confirmed 2026-11-24).
- **Scope:** render flow rules in the PWA Admin section, read-only first, sourced from `GET /api/tenant/flow-rules`.
- **Touches:** `frontend/app.js`, `backend/src/server.js`
- **Acceptance:** endpoint returns rules; PWA renders one row per rule; `npm test` green.
- **Deps:** A2 (same file — sequence, don't parallelise) · **Size:** M · **Class:** coupled

### A4 — HyperNexus agent-registry integration

- **Gap:** TODO line 12 — proposal sent on the bus, adoption pending. Depends on the *other* lane replying, so it is **blocked externally**.
- **Scope:** register AngelAgent as an agent (Ed25519 public key + bus `transportId`) in the registry per `docs/MESSAGING.md`; make it idempotent and safe to retry when the peer is absent.
- **Acceptance:** unit test with a stubbed registry proving registration + graceful degradation when the kernel is down (one-sentence degradation, local tools continue).
- **Deps:** **external (HyperNexus lane)** · **Size:** M · **Class:** coupled · **Status: BLOCKED**

### A5 — Per-VM Postgres placement

- **Gap:** ROADMAP B2 — Postgres currently central; target is per-user in-VM Postgres.
- **Scope:** extend the guest rootfs build (`deploy/guest/build-pg-rootfs.py`, already tracked) so a guest ships Postgres, and have `pgvector.js` target the per-VM endpoint when `ANGELAGENT_PG_HOST` points inside a VM.
- **Acceptance:** `build-pg-rootfs.py` produces an image containing `postgres`; `pgvector.js` unit test proves endpoint selection from env without a live VM.
- **Deps:** none (can proceed) · **Size:** L · **Class:** coupled · **Note:** full proof needs the WSL/Cloud-Hypervisor path

### A6 — Frontend parity checklist vs muse.ai

- **Gap:** TODO P3 — no checklist exists.
- **Scope:** produce `docs/ai/testing/PARITY.md` — a table of muse.ai capabilities vs AngelAgent status (chat, side-chat, scheduled tasks, heartbeat, widgets, approvals), each marked done/partial/missing with the endpoint that backs it.
- **Acceptance:** every row cites a real endpoint or is explicitly "missing"; no invented rows.
- **Deps:** none · **Size:** S · **Class:** mechanical · **Parallel-safe:** yes (read-only)

### A7 — Phone app shells (iOS/Android)

- **Gap:** TODO P5; `apps/` reserved.
- **Scope:** wrap the existing PWA as store-account-owned shells (Apple 4.3 constraint is already noted in ROADMAP).
- **Deps:** A3 (front-end surface) · **Size:** L · **Class:** coupled · **Status:** gated on Robert (store accounts)

### A8 — Pilot tenant + deploy

- **Gap:** TODO P6 / ROADMAP — hosting + first tenant are **Robert decisions**.
- **Status:** BLOCKED on owner

---

## Suggested sequencing

```
parallel (read-only / S):  A1, A6
single-writer chain:       A2 -> A3
parallel (isolated):       A5
blocked:                   A4 (external), A7, A8 (owner)
```

**Two writers max** on `backend/` at once, and never A2+A3 together.

---

## Status annotations (2026-12-01, pi lane)

- **A1 DONE** — parallel lane commit `69c35f2` (`LocalProvider`, kind `local`/`ollama`, 2 tests) merged into v0.28.0.
- **A5 DONE** — v0.28.0 exceeded the acceptance bar: pg-rootfs boots under CH (postgres 16 + guest agent live in-guest), `pgvector.js` guest transport (`ANGELAGENT_PG_AGENT_PORT`) proven E2E (fact written through the API, physically verified in the VM), plus the boot fix (/sbin/init + /init both installed — plain-disk boots never try `/init`, see MEMORY.md sharp edges).
- **A6 DONE** — `docs/ai/testing/PARITY.md` (34 rows, every row cites a real endpoint or is marked missing) + `docs/ai/testing/README.md` template with suite status.
- **A3** — largely satisfied already: `GET /api/flow-rules` exists since v0.9.0 and the consolidated dashboard (v0.27.0) renders one row per rule in the Admin area. Remaining delta is only if a `/api/tenant/flow-rules` alias is desired; recommend closing A3 after A2 lands.
- **A2 CLAIMED** — this lane is writing `server.js` + `server.test.js` now (single writer as of this annotation).
- A4/A7/A8 remain blocked as described.
- **A9 (NEW) MCP client runtime** — CLAIMED by this lane (gap #1 from PARITY.md: connectors can be registered but never actually spoken to). Touches: `backend/src/mcp-client.js` (new), `backend/test/mcp.test.js` (new — no shared test file), `backend/src/connectors.js`, `backend/src/server.js`, `backend/package.json` (test script line), `frontend/index.html` + `frontend/app.js` (Connectors panel). Scope: JSON-RPC 2.0 client over stdio (NDJSON) + streamable HTTP (plain JSON or SSE responses), MCP `initialize` handshake, `tools/list`, `tools/call`; connector kind `mcp-stdio` with `command`/`args`; live handshake probe + tools listing + owner-driven call through the API (audited).
- **A9 DONE (2026-12-01)** — `mcp-client.js` (stdio NDJSON + streamable-HTTP JSON-RPC, handshake, paginated tools/list, tools/call, timeouts, honest probe), `mcp-stdio` connector kind (command/args, shell-metachar rejection), `GET /api/connectors/{name}/tools` + `POST /api/connectors/{name}/call` (audited) + MCP handshake probes, dashboard Connectors panel (kind selector + command/args + Tools/Call with inline output). 6 new tests (`test/mcp.test.js`, standalone file — no shared test edits beyond the package.json test line). Live dogfood: AngelAgent's own `backend/mcp-server.js` registered as a stdio connector — probe `{ok, server:"angelagent", toolCount:5}`, tools/list 5/5, `angelagent_aggregates` call returned real aggregates through MCP, plus the full UI flow in a real browser. Suite 64/64.
- **A3 CLOSED (2026-12-01)** — satisfied in full by v0.27.0: `GET /api/flow-rules` returns the rules (employee-visible flag) and the consolidated dashboard's Admin area renders one row per rule (topic, visibility, description) with the JSON editor + shown-to-employees gate behind it. No further work needed unless a `/api/tenant/flow-rules` alias is explicitly desired.
- TODO.md stale P0-P4 claims corrected in-place (plan §0) with pointers to the real artifacts.
