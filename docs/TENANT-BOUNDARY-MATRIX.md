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
| `tenant caller` | *(not yet a distinct credential — see GAP-1)* | caller-asserted tenant id via `?tenant=` |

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
| `GET/PUT /api/workspace/manifest` | deny | allow | asserted | per-tenant workspace store (**unknown tenant currently 500s — GAP-5**) | B6 |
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
| **GAP-1** | Tenant attribution is **caller-asserted**: `?tenant=` + one shared gateway token means any gateway credential can address any tenant | cross-tenant reads/writes are possible for anyone holding the platform token | per-tenant credentials (token ↔ tenant binding enforced server-side); the consensus target: Postgres RLS + separate pgvector collections underneath |
| **GAP-2** | Missing `?tenant=` **silently falls back to `demo`** (`tenantOf()` `\|\| "demo"`) | default-tenant leak: an unparameterized call reads/writes demo data | require explicit tenant; 400/404 without it |
| **GAP-3** | No per-tenant rate-limit bucket | one tenant can exhaust the shared gateway budget | rate-limit keyed by tenant id |
| **GAP-5** | `/api/workspace/manifest` GET+PUT dereference `tenantOf()` without a null-guard → unknown tenant **500s** (every sibling handler 404s) | 500s on untrusted input; error-path info noise | mirror the siblings' `if (!t) return json(res, 404, …)` in both manifest handlers (server.js ~L350/~L365) — **fix withheld this session: those handlers share a file with another lane's uncommitted work; the fix must ride that lane's commit** |
| **GAP-4** | VM lifecycle + snapshot restore isolation not yet covered here (hypervisor.js surface) | cross-tenant VM escape is the catastrophic case | extend this matrix to hypervisor/sandbox boundaries with the VM lifecycle tests from the proof-pack list |

GAP-1/2/5 are encoded as `test.skip` markers in `backend/test/tenant-isolation.test.js` so the
fix turns them green one by one instead of being forgotten prose.

## Reproducing the proof

```bash
cd AngelAgent && node --test backend/test/tenant-isolation.test.js
```

The suite boots the real backend (`src/server.js`) on an ephemeral port and attacks it.
No mocks: a boundary claimed here must hold against the actual server.
