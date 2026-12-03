# Tenant Boundary Matrix — AngelAgent

**Purpose:** the reproducible-evidence half of the consensus's "tenant-isolation proof pack"
(`docs/CONSENSUS_2026-12-02.md` build (b)): a resource-level statement of who can cross what,
which boundary is enforced where, and which gaps remain. Every enforced row points at a
negative test in `backend/test/tenant-isolation.test.js`. Every gap row is honest — a
green dashboard over a red boundary is exactly the drift this document exists to prevent.

**Actors:**

| Actor | Credential | Trust level |
|---|---|---|
| `anon` | none | none |
| `gateway` | `ANGELAGENT_AUTH_TOKEN` bearer / `x-angelagent-gateway-token` (or SSO JWT) | **platform-operator tier** — may address any tenant by id |
| `tenant caller` | **tenant `apiToken` or platform token + explicit `?tenant=`** (GAP-1 closed 2026-12-03) | pinned to the credential; `?tenant=` may be absent or equal, never different |

## Resource × actor matrix

| Resource | anon | gateway | tenant caller | Enforcement | Test |
|---|---|---|---|---|---|
| `GET /api/health` | allow | allow | allow | intentionally public | — |
| `GET /api/auth/status` | allow | allow | allow | metadata only, no secrets | — |
| All other `/api/*` | **deny 401** | allow | *(inherits gateway)* | `requireGatewayAuth()` (auth.js:91) | B1 |
| `GET /api/tenant` | deny | allow (any tenant by id) | asserted id | `tenantOf()` → rejected unknown id | B2 |
| `POST /api/tenants` (create) | deny | allow | asserted | `validateTenant()` → 400 malformed | B5 |
| `POST /api/tenants/provision` | deny | allow | asserted | `validateHierarchy()` → 400 | B5 |
| `GET/PUT /api/flow-rules` | deny | allow | asserted | **PUT requires `notifyEmployees=true`** (rules cannot change without being shown to employees) + per-tenant rule storage | B3, B4 |
| `GET/PUT /api/workspace/manifest` | deny | allow | asserted | per-tenant workspace store (unknown tenant 404s — GAP-5 closed) | B6 |
| `GET /api/messages/inbox`, `POST /api/messages/inbox/pull` | deny | allow | asserted | per-tenant/agent inbox scoping in messaging.js; unknown tenant → 400 (agent param validated first) | B7 |
| `GET /api/meter` | deny | allow | asserted | meter entries filtered by `tenantId` | B7 |
| `GET /api/export` | deny | allow | asserted | **tenant-scoped and secret-free** export bundle | B8 |
| `POST /api/export/import` | deny | allow | asserted | bundle kind + tenant id validated (400 otherwise) | B8 |
| Agent registry / channels / connectors | deny | allow | asserted | store-scoped per tenant | B4-style |

## Enforced boundaries (green = negative tests pass)

1. **B1 — authentication wall.** With `ANGELAGENT_AUTH_TOKEN` set, every protected route
   rejects missing/wrong credentials (401) and accepts the exact token (bearer or header).
   *Known design note:* with no token configured, the gateway is OPEN (`return true`) —
   acceptable for dev, a deployment must set one (deployment checklist item).
2. **B2 — unknown-tenant rejection.** A tenant id that does not exist is explicitly
   rejected (404 where the tenant check runs first; 400 on agent-scoped surfaces that
   validate required params first) and never served data.
3. **B3 — rule-change governance.** Flow-rule changes are refused unless `notifyEmployees=true`
   is sent — visibility rules cannot change in secret. Change is audited.
4. **B4 — per-tenant rule separation.** Tenant A's rule set never resolves into tenant B's
   response (cache keyed by `(topic, tenantId)`; rules stored per tenant).
5. **B5 — provisioning input validation.** Malformed tenants/hierarchies are 400, not partial writes.
6. **B6 — workspace separation.** Manifest writes under tenant A are invisible under tenant B.
7. **B7 — meter/inbox separation.** Usage meter and message inboxes return only the
   addressed tenant's rows.
8. **B8 — export isolation.** Export bundles contain only the addressed tenant's data and are
   secret-free; imports cannot spoof an arbitrary bundle shape.

## Gaps (red — fix list for the isolation work)

| # | Gap | Risk | Fix direction |
|---|---|---|---|
| **GAP-1** ✅ CLOSED 2026-12-03 | Tenant attribution was **caller-asserted** | ~~cross-tenant reads/writes possible for anyone holding the platform token~~ | **Shipped:** per-tenant `apiToken` credentials bind a token to ONE tenant (timing-safe compare, server-side pin); `x-tenant-for` declarations pin the same way and must agree with `?tenant=`; the platform token stays admin-scoped. Tests: "GAP-1: tenant-bound credentials reject addressing a different tenant" + "GAP-1 (fixed): a tenant token authenticates AND pins its tenant". Consensus follow-up: Postgres RLS + separate pgvector collections underneath |
| **GAP-2** ✅ CLOSED 2026-12-03 | Missing `?tenant=` **silently fell back to `demo`** | ~~default-tenant leak~~ | **Shipped:** `tenantOf()`/`tenantFromBody()` fail closed — 400 "tenant must be explicit" without an explicit tenant (query, body, or credential pin). Test: "GAP-2: requests without ?tenant= must NOT fall back to demo" (un-skipped) |
| **GAP-3** ✅ CLOSED 2026-12-03 | No per-tenant rate-limit bucket | ~~one tenant could exhaust the shared gateway budget~~ | **Shipped:** per-tenant fixed-window limiter (`ANGELAGENT_TENANT_RATE_LIMIT_RPM`, default 600/min) keyed by pinned/asserted tenant; 429 "per-tenant rate limit exceeded". Test: "GAP-3 (fixed): a noisy tenant gets 429 without starving other tenants" |
| **GAP-5** ✅ CLOSED 2026-12-02 | `/api/workspace/manifest` GET+PUT dereferenced `tenantOf()` without a null-guard → unknown tenant **500s** | ~~500s on untrusted input~~ | **Shipped:** sibling-style 404 guard in both handlers. Test: "GAP-5 (fixed): workspace manifest returns 404 (not 500) on unknown tenants" (kept as regression) |
| **GAP-4** ✅ CLOSED 2026-12-03 | VM/sandbox lifecycle was unscoped: a raw session id granted exec on any user's sandbox | ~~cross-user VM access is the catastrophic case~~ | **Shipped:** sandbox lifecycle routes require the owning user (`x-user-id` / `?user=` / `body.userId`); foreign or missing user → 403 `deny-because-scoped`. Test: "GAP-4 (fixed): sandbox lifecycle is scoped to its owner". Remaining for the parity phase: hypervisor.js (real microVM) boundary tests — same contract, KVM host |

All GAPs are closed and pinned by tests in `backend/test/tenant-isolation.test.js` (84/84 suite); the
fix turns them green one by one instead of being forgotten prose.

## Reproducing the proof

```bash
cd AngelAgent && node --test backend/test/tenant-isolation.test.js
```

The suite boots the real backend (`src/server.js`) on an ephemeral port and attacks it.
No mocks: a boundary claimed here must hold against the actual server.
