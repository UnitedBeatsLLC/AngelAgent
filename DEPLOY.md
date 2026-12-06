# AngelAgent — Deploy / Run

Version source: `VERSION.md` (the backend reads it at boot; never hardcode versions).

## Local dev (this repo)

```powershell
npm --prefix backend test          # 53 tests (stub kernel/OpenAI/push; live-kernel checks are manual, below)
npm --prefix backend start         # http://localhost:4173  (PORT env to change)
```

Open <http://localhost:4173> — the PWA is the demo tenant (mock provider by default; no keys needed).

## Run the whole stack (recommended)

```powershell
.\deploy\start-all.ps1 -All     # backend + LiteLLM + Postgres + WSL VM stack (all BelowNormal)
.\deploy\stop-all.ps1 -All      # stop them again
.\deploy\tray\AngelAgentTray.ps1  # system-tray icon: status + per-service start/stop + quit-all
```

`start-all.ps1` also takes granular switches (`-Backend` is the default):
`-LiteLLM`, `-Postgres`, `-VmStack`. Per-service scripts remain in `deploy/`
(see `deploy/README.md` for the full map). Logs: `logs/` (backend, tray actions, tests).

## Providers (any LLM)

Per-tenant `provider.kind`:

| kind | Meaning | Config |
|---|---|---|
| `mock` | Offline demo replies | none |
| `openai-compatible` | Any OpenAI-style endpoint (hosted or local Ollama/LM Studio) | `provider.baseUrl/apiKey/model` or `ANGELAGENT_PROVIDER_*` env |
| `kernel` | TormentNexus kernel (HyperNexus Go sidecar on :7778) | kernel running; `ANGELAGENT_KERNEL_URL`, `ANGELAGENT_KERNEL_MODEL` |
| `litellm` | LiteLLM proxy front (routing/fallback/metering) | `deploy/litellm/start-litellm.ps1`, then `LITELLM_API_KEY` |

## Optional components

- HyperNexus kernel: the `HyperNexus/` submodule's Go sidecar serves :7778 (`/health`, `/v1/messages`). AngelAgent degrades to mock when it is down.
- LiteLLM sidecar: `.\deploy\litellm\start-litellm.ps1` (below-normal priority), models in `deploy/litellm/config.yaml`.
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

- **Inference**: provider.kind `litellm` -> FreeLLM proxy (`aimm-freellm.service`
  on 127.0.0.1:4000) which fronts BOTH channels: ChatGPT (OpenAI models,
  `gpt-5.x`) and OpenRouter (`openrouter/*`). Switch channels per tenant with
  `PUT /api/tenant/provider {"provider":{"kind":"litellm","model":"gpt-5.4"}}`.
  The tool loop works with any of these (gateway tool-calls + kernel MCP
  execution + approval gates).
- **Sandbox**: this host has no KVM, so `ANGELAGENT_SANDBOX_DRIVER=workspace`
  (dev cell, honestly labeled). Real per-user microVMs (Cloud Hypervisor, the
  locked tech) need a KVM-capable host - the driver contract is identical.
- **Tenant-zero soak (production health ritual)**: a Windows scheduled task
  `TenantZero-Soak` runs `deploy/soak-daily.sh` daily at 09:00 (owner: the
  automations lane; soak window 2026-12-03..2026-12-10). It runs the 8-criteria
  check (traceability, approval-backed tool executions, isolation spot-checks,
  durability + backup health, fault-injection status) and appends one JSON line
  per run to `soak-ledger.jsonl` on the host, mirrored off-host to
  `J:\backups\hetzner-\`. Verify with `tail -2 <ledger>` (verdict `SOAK-OK`,
  `passed:8/8`) or Task Scheduler status (`schtasks /query /tn TenantZero-Soak`).
  Manual runs double-log — prefer waiting for the 09:00 firing.
- **Host layout**: app /var/www/angelagent, data backend/data (SQLite),
  env /etc/angelagent.env (600), FreeLLM unit /etc/systemd/system/aimm-freellm.service.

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
