# IronBeat — Deploy / Run

Version source: `VERSION.md` (the backend reads it at boot; never hardcode versions).

## Local dev (this repo)

```powershell
npm --prefix backend test          # 39 tests (stub kernel/OpenAI/push; live-kernel checks are manual, below)
npm --prefix backend start         # http://localhost:4173  (PORT env to change)
```

Open http://localhost:4173 — the PWA is the demo tenant (mock provider by default; no keys needed).

## Providers (any LLM)

Per-tenant `provider.kind`:

| kind | Meaning | Config |
|---|---|---|
| `mock` | Offline demo replies | none |
| `openai-compatible` | Any OpenAI-style endpoint (hosted or local Ollama/LM Studio) | `provider.baseUrl/apiKey/model` or `IRONBEAT_PROVIDER_*` env |
| `kernel` | TormentNexus kernel (HyperNexus Go sidecar on :7778) | kernel running; `IRONBEAT_KERNEL_URL`, `IRONBEAT_KERNEL_MODEL` |
| `litellm` | LiteLLM proxy front (routing/fallback/metering) | `deploy/litellm/start-litellm.ps1`, then `LITELLM_API_KEY` |

## Optional components

- HyperNexus kernel: the `HyperNexus/` submodule's Go sidecar serves :7778 (`/health`, `/v1/messages`). IronBeat degrades to mock when it is down.
- LiteLLM sidecar: `.\deploy\litellm\start-litellm.ps1` (below-normal priority), models in `deploy/litellm/config.yaml`.
- SQLite store: `$env:IRONBEAT_STORE='sqlite'` (default: JSON file store; `IRONBEAT_DB` overrides the path).
- Scheduler loop: `$env:IRONBEAT_SCHEDULER_MS='60000'` (off by default).
- Sandbox dev driver: `$env:IRONBEAT_SANDBOX_DRIVER='workspace'` — dev only, NOT the locked full-VM isolation. On a Linux/KVM host the full-VM driver replaces it (SPEC B3).
- Gateway auth: `$env:IRONBEAT_AUTH_TOKEN='<shared token>'` then every `/api` call needs `Authorization: Bearer <token>` (or `x-ironbeat-gateway-token`). Clients paste it in Config -> Gateway token.
- Web Push keys (VAPID) are generated on first use into store settings; move the private key to the deployment secret store in production.

## Production shape (locked, docs/SPEC.md)

HyperNexus gateway in front (tenancy/auth/keys/rate limits/audit) -> Node tenant API (`backend/`) -> TormentNexus kernel -> per-user full VM (Cloud Hypervisor candidate) with in-VM Postgres/pgvector memory. Secrets live only in the deployment secret store / connector `credentialsRef` vault names — never in this repo.
