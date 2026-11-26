# IronBeat — Backend Spec (v0.3.0-draft, locked decisions 2026-11-25)

**Scope of this folder:** the backend agentic server stack only — inference, memory, agent/tool runtime, VM/sandbox, system-prompt + config-file layer, connectors. The web frontend (`frontend/`), phone clients (`apps/`: PWA first, native wrappers only under the client's own store account), and aicrm (owner console: approvals, aggregates, audit, vault) are **clients of this backend's API**, not backend scope. aicrm integrates by consuming the approvals/audit/metering endpoints below — it does not get employee chat content (employee-private default).

## Locked decisions (Robert, 2026-11-25)

| Decision | Lock | Consequence |
|---|---|---|
| Runtime base | **TormentNexus Go kernel + Node tenant API** | Kernel (via `HyperNexus/` submodule @83a5582, HyperNexus gateway in front) owns sessions, tool execution, MCP, workflows. Node `backend/` keeps tenant, prompt-stack, and gateway contracts and calls the kernel; it does not grow into a second runtime. **Hermes is not the base** — it is not among HyperNexus's 39 harnesses (verified 39/39 via harness_doctor) and is undefined in this repo; revisit only if Robert names a specific Hermes. |
| Sandbox | **Full VM per user** | One full VM per user: persistent disk, shell, browser, files, snapshots, quotas, pause/intervene. Higher cost/latency than containers/microVMs is accepted. `backend/src/sandbox.js` contract stays the interface; execution stays disabled until the VM manager lands. |
| Inference + memory | **LiteLLM/Bifrost routing + Postgres/pgvector** | LiteLLM for multi-provider routing/fallback/metering (Bifrost as the Go-embed candidate next to the kernel); any LLM (hosted APIs, local Ollama, OpenAI-compatible) behind it, per-tenant BYOK or platform keys. Dev store stays SQLite/JSON behind the `Store` interface; production is Postgres + pgvector for L2 facts/vectors. |

Still Robert's call: hosting, first tenant, pricing. Pending external input: Bobbi's stack-curation file on the muse.ai VM (`~/workspace/bobbybookmarks-curation/muse-like-custom-stack-curation.md`) — asked via CDP sidechat 2026-11-25 to verify `docs/STACK_CURATION.md`; no curation item is adopted until cited from that file.

## What "competent muse.ai clone" means for the backend

| muse.ai surface | Backend capability required | Current state in `backend/` |
|---|---|---|
| Threads + side chats | Session tree (`parentId`), streaming turns (SSE/WS), context compaction | Sessions exist; chat is single-turn, non-streaming, no compaction |
| Agent works autonomously | Tool-calling loop: model → tool → result → model, until done/paused | No loop; `requestTool` only gates/stubs, nothing executes |
| VM workspace | Full VM per user: shell, files, browser, snapshots, intervene/pause, quotas | `SandboxManager` contract only, disabled |
| Scheduled tasks + heartbeat | Cron/interval scheduler that wakes agents, durable task queue | `heartbeat()` marks due tasks; no scheduler, no agent run |
| Config files + system prompt | Layered prompt stack (platform → tenant → role → session) + per-workspace config files (instructions, MCP config, skills, hooks), versioned | Prompt layers exist (v1.0.0); no workspace config files |
| Connectors | MCP client (external tools) + MCP server (expose IronBeat), OAuth, per-tenant credential vault | Tool registry is a static list; no MCP, no vault |
| Memory | L1 session context, L2 shared facts/graph/vectors, per-tenant+role scoping, export | JSON-file facts only |
| Approvals/widgets | Approval gates on send/purchase/delete, pushed to clients as cards | Approvals exist (REST poll); no push |
| Multi-model | Per-tenant provider choice, routing, fallback, council (parallel + reconcile) | One OpenAI-compatible adapter + mock fallback; no council |

## Target backend architecture

1. **Front door (HyperNexus gateway):** tenancy, auth, API keys, rate limits, audit. All clients (web, PWA/apps, aicrm, muse–muse connector) authenticate here.
2. **Node tenant API (this repo, `backend/`):** tenant/whitelabel config, prompt-stack composition, client REST/SSE API, approval + information-flow-rule surfaces. Thin over the kernel — no agent execution logic of its own beyond orchestration calls.
3. **Agent runtime (TormentNexus kernel):** streaming tool-calling loop, subagents/side chats, task scheduler + heartbeat, context compaction, audit trail of every tool call.
4. **Inference gateway:** LiteLLM (routing, fallback, metering per tenant/seat) with Bifrost evaluated as the embedded Go alternative; provider adapters for hosted + local models; never surface a third-party model name as the product.
5. **Memory:** L1 in-kernel session context; L2 Postgres (facts, sessions, tasks, approvals, audit) + pgvector (embeddings) + relations; scoped per tenant and role; exportable. Employee-private by default: owner/aicrm surfaces get approvals + aggregates only, plus the visible per-topic information-flow rules (PLAN.md P4).
6. **VM manager:** full VM per user (create/exec/snapshot/rollback/pause/destroy per `sandbox.js`), browser inside the VM, persistent volume, CPU/memory quotas, full action audit. Hypervisor/host tech is a hosting sub-decision under the full-VM lock.
7. **Connectors:** MCP client registry per tenant (progressive disclosure: 3–5 tools per step), OAuth flows, credentials only in the deployment secret vault — never in this repo.
8. **Config/prompt layer:** workspace config files (tenant instructions file, MCP config, role overlays, skills) stored per tenant/workspace, versioned, composed into the system prompt in the documented layer order; every composed prompt auditable via `/api/prompt`.

## Client contracts (what frontend/apps/aicrm build against)

- REST + SSE: `/api/health`, `/api/tenant(s)`, `/api/prompt`, `/api/sessions` (+ `/{id}`, `/{id}/chat` → becomes streaming, `/{id}/tools`), `/api/tasks`, `/api/approvals` (+ `/{id}/decide`), `/api/memory`, `/api/heartbeat`, `/api/meter`, `/api/sandbox`, `/api/tools`.
- aicrm consumes approvals, meter, audit, and tenant aggregates only.
- Phone = same session model via the PWA; push (Web Push) for approvals/heartbeat check-ins.

## Build order (backend only)

1. **B1 Runtime wiring (in progress, 2026-11-25):** `HyperNexus/` submodule initialized @83a5582; kernel client (`backend/src/kernel.js`) speaks the kernel's Anthropic-style `/v1/messages` (JSON + SSE) on :7778; tenants with `provider.kind: 'kernel'` route through it with mock fallback; `POST /api/sessions/{id}/chat/stream` streams SSE deltas and persists the turn; `/api/kernel` reports kernel health. Verified live against hypernexus-go v1.0.84 (real streamed turn) + stub-kernel tests (13/13). B1 part 2 (done 2026-11-25, v0.5.0): real tool-calling loop — `POST /api/sessions/{id}/chat/tools` drives kernel `completeTurn` (Anthropic tool_use), safe/read-only MCP tools execute via kernel `/api/mcp/tools/call`, effectful/unknown tools fail closed into approval intents (`classifyKernelTool`), turns are checkpointed per step (`Store` checkpoints) and resume on approval decision (approved executes, denied feeds the refusal back to the model). Live-verified: model chose `bash`, paused `awaiting_approval`, approval resumed, kernel returned `ping`, model confirmed. B1 part 3 (done 2026-11-25, v0.6.0): streaming inside the tool loop (`streamTurn` + `/chat/tools/stream`), history compaction (50k-char threshold, summarized older turns), objective workers (scheduled goals in their own sessions, `/api/objectives`). B2 has started: SQLite store option behind the Store interface (`IRONBEAT_STORE=sqlite`) and a `litellm` provider kind; remaining B2 is per-VM Postgres/pgvector memory and the LiteLLM sidecar deployment.
2. **B2 Inference/memory:** LiteLLM in front of providers; Postgres+pgvector `Store` implementation behind the existing interface (JSON store stays the dev default). Deployment per the reference architecture below: primary memory Postgres runs per-user inside the VM on its persistent volume; central Postgres holds only tenant/audit/meter aggregates.
3. **B3 VM manager:** full-VM lifecycle behind `SandboxManager`; workspace files + browser; snapshots/quotas/intervene.
4. **B4 Config + connectors:** workspace config files, MCP client registry, credential vault hooks, per-topic flow-rules surface.
5. **B5 Scheduler/heartbeat:** durable scheduled-task runner that wakes agent sessions; push to clients.

Each phase keeps `npm --prefix backend test` green (currently 9/9) and adds tests for its contract before the next phase starts.

## External references (2026-11-25)

1. **Vellum, "Official Muse Breakdown"** ([vellum.ai/blog/official-muse-breakdown](https://www.vellum.ai/blog/official-muse-breakdown)) — competitor marketing (scores itself 100/100), not a Meta source. Treated as unverified on arrival.
2. **Rohan Adwankar, "What's in a Muse?"** ([rohanadwankar.github.io/posts/sandbox2.html](https://rohanadwankar.github.io/posts/sandbox2.html), via [HN 49658976](https://news.ycombinator.com/item?id=49658976)) — first-hand exploration from a shell inside a Muse VM (`hatch` daemon, codebase "Hatch" per Meta's own security post). This corroborates most of Vellum's architecture claims (Sentinel, authd surrogate credentials, eBPF gate, a11y-tree browser, Stripe Link single-use cards) and corrects/adds the specifics below. Still one user's observations of one alpha-channel VM — adopted as reference architecture, not as a Meta spec sheet.

### Reference architecture observed in Muse (maps to our B-phases)

- **VM (B3):** Cloud Hypervisor microVM (not Firecracker) + a `systemd-nspawn` runtime cell inside it; host services (`spawnd`, Sentinel, authd, safety, Postgres, browser-broker, ingress proxy) live VM-side and `nsenter` into the cell. Read-only btrfs root + dm-verity tools image; writable scratch overlay; **100 GB LUKS2 "Reliable Volume"** at `/home/hatch` is the only durable user data. VMs are pre-booted identityless, identity is grafted on (`rv-graft`, ~40 s to ready), and upgrades *replace* the VM and re-graft the volume — never reboot in place. Memory balloon with free-page reporting keeps idle VMs cheap. → Our full-VM lock stands; **Cloud Hypervisor is now the named hypervisor candidate** for the still-open hosting/hypervisor call.
- **Egress ("Sentinel") (B1/B4):** the cell's only route out is a MITM proxy (`:3128`) with a per-host managed allowlist; off-allowlist hosts trigger human-in-the-loop approval; an eBPF cgroup `connect4/6` gate sits *under* Sentinel so even a dead Sentinel means no ungoverned egress; DNS returns fake IPs so all traffic is attributable by name at the proxy; proxy password + CA rotate per VM replacement. → IronBeat: HyperNexus/tool gateway owns this role; add per-host allowlists per tenant and the tainted-content → approval trigger.
- **Credentials (`authd`) (B4):** dynamic/surrogate credentials gated by `SO_PEERCRED` uid + cgroup; the model/agent never sees real tokens; purchases settle via merchant+amount-bound single-use Stripe Link cards behind a spend socket. → Adopt the surrogate pattern for tenant connectors; virtual cards stay tenant-confirm.
- **Harness (B1):** one sealed Rust binary; agent loop = admission → pre-inference (skill loading, prompt assembly, context pressure, **eager background compaction** with its own small model) → model stream → tool dispatch batch (+ approval intent) → post-tool continuation; **objective workers** (long-running goals) and **subagents** are first-class, each subagent with its own JSONL transcript; every stage has a timeout and a Postgres restart checkpoint so sessions survive VM replacement. Multi-provider via a `genai`-style client behind an inference-proxy socket the cell cannot reach (server-side model choice). Local ONNX sidecars: safety/prompt-injection classifiers, MiniLM embeddings, reranker. → IronBeat equivalents: TormentNexus kernel loop must include eager compaction, objective workers, per-subagent transcripts, and checkpointed turns; keep local classifier/embedding sidecars on the roadmap.
- **Memory (B2):** **on-VM Postgres** (194 tables: activity, agent, goals, memory, scheduler, shell, spaces, …) + Markdown memory files; chunks indexed as pgvector (384-dim, local MiniLM) + `tsvector`, hybrid search with a local reranker. → Refines our Postgres lock: per-user VM Postgres on the persistent volume is the primary memory store (fits full-VM lock and tenant isolation); the Node tenant API keeps only tenant/audit/meter aggregates centrally.
- **Workspace/config files (B4):** home directory ships `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md`, `TOOLS.md`, `PROACTIVE_PREFERENCES.md`, `SUBAGENTS_MONITORING.md`, plus `config/`, `hooks/`, `channels/`, `prompts/`, `memory/`; goals live as `workspace/goals/<slug>/{GOAL.md,briefs,crons,…}`; schedules are `workspace/cron.d/{secondly,minutely,hourly,daily,weekly,monthly,yearly,runonce}`; skills/tools are gated per channel from a single manifest (`extensions_scoped.toml`), **fail-closed** for unknown channels. → These names are the config-file surface IronBeat tenants get (whitelabel-renamed where tenant-facing); channel scope maps to tenant/role scoping.
- **Tools (B4):** built-ins are CLIs run as **privsep workers** (one uid + Unix socket per tool), not in-process calls; the cell reaches only the sockets it is granted. External connectors still speak MCP at the IronBeat gateway; built-ins follow the privsep-CLI pattern.
- **Browser (B3):** logged-in browsing runs in a *separately leased browser VM* behind a broker only the daemon can reach; the driving subagent gets accessibility-tree snapshots (no script execution, no DevTools), watched by screenshot/action guard classifiers; a plain headless Chromium ships in-cell for unauthenticated work.
- **Spaces (client note):** the VM is a server (public FQDN, Noise-encrypted ingress) and agents build/serve small web apps ("spaces") from it — a client-surface feature for `frontend/`/`apps/` to consume later, not backend scope beyond an ingress + sandbox API.

Vellum's listed Muse weaknesses — no self-hosting, single-model lock-in, closed memory — remain IronBeat's differentiators (whitelabel, any-LLM, tenant-owned memory/export) per `README.md`.
