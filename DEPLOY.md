# AngelAgent — Deploy / Run

Version source: `VERSION.md` (the backend reads it at boot; never hardcode versions).

## Local dev (this repo)

```powershell
npm --prefix backend test          # unit suites; full gate = node tools/verify.mjs backend (492/492 green at 0c153b0)
npm --prefix backend start         # http://localhost:4173  (PORT env to change)
```

Open <http://localhost:4173> — the PWA is the demo tenant (mock provider by default; no keys needed).

## Run the whole stack (recommended)

```powershell
.\deploy\start-all.ps1 -All     # backend + Postgres + WSL VM stack (all BelowNormal; legacy -ProxyGW switch is retired)
.\deploy\stop-all.ps1 -All      # stop them again
.\deploy\tray\AngelAgentTray.ps1  # system-tray icon: status + per-service start/stop + quit-all
```

`start-all.ps1` also takes granular switches (`-Backend` is the default):
`-Postgres`, `-VmStack`. Per-service scripts remain in `deploy/`
(see `deploy/README.md` for the full map; `-ProxyGW` is retired and
`deploy/proxygw/` does not exist). Logs: `logs/` (backend, tray actions, tests).

## Providers (any LLM)

Per-tenant `provider.kind` (verified in `backend/src/gateway.js` at `0c153b0`):

| kind | Meaning | Config |
|---|---|---|
| `mock` | Offline demo replies | none |
| `openai-compatible` | Any OpenAI-style endpoint (hosted or local Ollama/LM Studio) | `provider.baseUrl/apiKey/model` or `ANGELAGENT_PROVIDER_*` env |
| `local` / `ollama` | Local OpenAI-compatible endpoint (defaults to `http://127.0.0.1:11434/v1`) | `provider.baseUrl/apiKey/model` or `ANGELAGENT_LOCAL_*` env |
| `kernel` | TormentNexus kernel (HyperNexus Go sidecar on :7778) | kernel running; `ANGELAGENT_KERNEL_URL`, `ANGELAGENT_KERNEL_MODEL` |

Optional `provider.fallback` (same shape as `provider`) is attempted before the mock last resort on primary failure (120s timeout + one retry; wired in `gateway.js`). Both LiteLLM and ProxyGW sidecars are retired (`proxygw` retired 2026-12-29; backend gateway excision and `deploy/litellm/*` removal landed in `0c153b0`).

## Optional components

- HyperNexus kernel: the `HyperNexus/` submodule's Go sidecar serves :7778 (`/health`, `/v1/messages`). AngelAgent degrades to mock when it is down.
- SQLite store: `$env:ANGELAGENT_STORE='sqlite'` (default: JSON file store; `ANGELAGENT_DB` overrides the path).
- Scheduler loop: `$env:ANGELAGENT_SCHEDULER_MS='60000'` (off by default).
- Sandbox drivers (`$env:ANGELAGENT_SANDBOX_DRIVER`): `workspace` (dev-only directory cell — NOT the locked full-VM isolation), `cloud-hypervisor` (real microVMs; this host runs them via WSL2/KVM — see below), or unset (contract only).
- Real VMs on this host: `.\deploy\start-cloud-hypervisor.ps1` brings up Cloud Hypervisor + relays + the multi-VM supervisor inside WSL, then set `$env:CH_SUPERVISOR_URL='http://127.0.0.1:8090'` before starting the backend. Full config: `deploy/README.md`.
- Gateway auth: `$env:ANGELAGENT_AUTH_TOKEN='<shared token>'` then every `/api` call needs `Authorization: Bearer <token>` (or `x-angelagent-gateway-token`). Clients paste it in Config -> Gateway token.
- Web Push keys (VAPID) are generated on first use into store settings; move the private key to the deployment secret store in production.

## Production shape (locked, docs/SPEC.md)

HyperNexus gateway in front (tenancy/auth/keys/rate limits/audit) -> Node tenant API (`backend/`) -> TormentNexus kernel -> per-user full VM (Cloud Hypervisor candidate) with in-VM Postgres/pgvector memory. Secrets live only in the deployment secret store / connector `credentialsRef` vault names — never in this repo.

## Production: Hetzner (unitedbeats.net)

```bash
./deploy/deploy-hetzner.sh unitedbeats.net     # HOST=hetzner DEST=/var/www/angelagent PORT=4173
```

What it does: tar-over-ssh source sync -> pm2 app `angelagent` (prod env,
gateway auth token minted on first deploy at `/root/.angelagent-gateway-token`)
-> Nginx vhost (SSE/stream-friendly proxy, existing SAN cert) -> smoke check.

- **Inference**: verified production routing (`README.md:39-43`): **MiMo
  `mimo-v2.6-pro` primary** (direct `openai-compatible`) + **Cohere `command-a`
  fallback** via the Bifrost gateway (`tenant.provider.fallback` wired in
  `gateway.js` with 120s timeout + retry; live prod `/api/health` reports
  `v0.44.46`). Both ProxyGW and LiteLLM / `aimm-freellm.service` are retired and
  not part of the active stack. The tool loop runs across `openai-compatible`,
  `local`/`ollama`, and `kernel` providers (gateway tool-calls + local `memory.*` /
  `artifact.*` dispatch + kernel MCP execution + approval gates).
- **Sandbox**: this host has no KVM, so `ANGELAGENT_SANDBOX_DRIVER=workspace`
  (dev cell, honestly labeled). Real per-user microVMs (Cloud Hypervisor, the
  locked tech) need a KVM-capable host - the driver contract is identical.
- **Tenant-zero soak (production health ritual)**: a Windows scheduled task
  `TenantZero-Soak` runs `deploy/soak-daily.sh` daily at 09:00 (owner: the
  automations lane; soak window v2 = 2026-12-06..~2026-12-13 (Robert's restart ruling 2026-12-06;
  the v1 12-03..12-10 window is superseded). It runs the 8-criteria
  check (traceability, approval-backed tool executions, isolation spot-checks,
  durability + backup health, fault-injection status) and appends one JSON line
  per run to `deploy/soak-ledger.jsonl` on the host (mirrored off-host to
  `J:\backups\hetzner-\soak-ledger.jsonl`). Verify with
  `tail -2 /var/www/angelagent/deploy/soak-ledger.jsonl` (verdict `SOAK-OK`,
  `passed:8/8`) or Task Scheduler status (`schtasks /query /tn TenantZero-Soak`).
  Manual runs double-log — prefer waiting for the 09:00 firing.
- **Host layout**: app `/var/www/angelagent`, data `backend/data` (SQLite),
  env `/etc/angelagent.env` (600), pm2 app `angelagent`.
  NOTE the deploy tar EXCLUDES `deploy/embed-model-runner/{node_modules,models}`
  (they are heavy and host-staged) - after a host rebuild, re-stage the runner
  manually so the live MiniLM model embedder keeps working (v0.43.24 lesson).
- **Env inventory** (`/etc/angelagent.env` + process env; keep this list honest
  when adding keys):

  | Key | Purpose | Set where |
  |---|---|---|
  | `ANGELAGENT_AUTH_TOKEN` | gateway bearer for every `/api` call | host env file |
  | `ANGELAGENT_A2A_TENANTS` | comma-separated tenant ids allowed to cross the A2A bridge (`unitedbeats`; unset = any transportId) | host env file |
  | `ANGELAGENT_SANDBOX_DRIVER` | `workspace` on this KVM-less host | host env file |
  | `ANGELAGENT_PG*` | Postgres placement/fail-soft config | host env file |
  | `ANGELAGENT_EMBEDDER` | `model` (live on prod since Dec 15 cutover; unset falls back to FNV hash) | host env file (live) |
  | `ANGELAGENT_EMBEDDER_BIN/_ARGS/_TIMEOUT_MS` | MiniLM runner spawn contract (`node …/runner.mjs`, 8000ms) | host env file (live) |
  | `ANGELAGENT_MEMORY_BLEND` | search weights `"vector/keyword"` (e.g. `"0.7/0.3"`; default `0.5/0.5`) | host env file (live) |
  | provider API keys (`ANGELAGENT_PROVIDER_*` / Bifrost) | live inference channels (never in repo) | host env / secret store (Bitwarden) |
  | gateway token | deployment auth | `/root/.angelagent-gateway-token` (600, minted on first deploy) |
- **Post-deploy verification**: on the host, `node deploy/idempotency-probe.mjs`
  proves the v0.43.18 envelope-retry contract live (expect `CLEAN (4/4)`:
  first delivery 201, identical resubmit 200 + `duplicate:true` same-id,
  forged same-nonce 409, one-delivery invariant). Run it after every backend
  deploy; it is signed with an independent Ed25519 implementation so it proves
  the wire contract, not the library agreeing with itself.
- **Memory model cutover (CLOSED Dec 15 2026)**: the MiniLM embedder runner at
  `deploy/embed-model-runner/` was cut over to live production on Dec 15 2026
  (`cutover-probes 7/7 GO, model embedder live` — `TODO.md:85`). Keep the runner
  staged on the host across rebuilds, and use `node deploy/cutover-probes.mjs`
  on the host anytime to re-verify CP-1..CP-7 (CP-1 model-path liveness via
  `/api/memory/backend`'s `embedder` block, CP-2 latency, CP-3 fallback-log
  absence, CP-4/5/6 ranking classes against a seeded 20-decoy corpus, CP-7
  no-leak). See `docs/MEMORY_CUTOVER_RUNBOOK.md` for rollback/recalibration.

## Migration note: IronBeat -> AngelAgent rename (2026-11-30)

The project was renamed `IronBeat` -> `AngelAgent` and moved to
`UnitedBeatsLLC/AngelAgent`. The rename touched **functional** identifiers, so
deployed environments need a one-time migration:

| Surface | Old | New |
|---|---|---|
| Env vars | `IRONBEAT_*` | `ANGELAGENT_*` |
| Systemd units | `ironbeat-*.service` | `angelagent-*.service` |
| SQLite table | `ironbeat_db` | `angelagent_db` |
| Postgres table | `ironbeat_facts` | `angelagent_facts` |
| JSON store file | `backend/data/ironbeat.json` | `backend/data/angelagent.json` |
| Snapshots dir | `/var/lib/ironbeat/snapshots` | `/var/lib/angelagent/snapshots` |
| Guest hostnames/tokens | `ironbeat-*` | `angelagent-*` |

Because SQLite/Postgres table names changed, existing data is **not** picked up
automatically — rename in place before restarting:

```sql
-- Postgres
ALTER TABLE ironbeat_facts RENAME TO angelagent_facts;
```

```sql
-- SQLite
ALTER TABLE ironbeat_db RENAME TO angelagent_db;
```

Redeploy the guest services (`deploy/guest/install-ch-services.sh`) so the
`angelagent-*.service` units replace the old `ironbeat-*.service` ones, and
export the new `ANGELAGENT_*` env vars wherever `IRONBEAT_*` was set.
