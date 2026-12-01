# Version

**0.26.0** — 2026-11-30. Snapshot rollback/restore through the API: `vm.restore` client + supervisor `POST /vms/<user>/restore` (shutdown -> delete -> restore -> resume inside the same VMM) + SandboxManager rollback for supervisor and direct modes. Live proof with guest RAM state: wrote BEFORE, snapshot, wrote AFTER, rolled back, read BEFORE again. Tests: 51.

**0.25.0** — 2026-11-30. MULTI-VM: `deploy/vm-supervisor.py` runs one Cloud Hypervisor process per user in WSL (own API/vsock sockets, serial log, persistent ext4 disk), proxies each VM's API, and allocates per-VM guest-agent ports; the Windows SandboxManager (`CH_SUPERVISOR_URL`) creates concurrent per-user VMs, execs in each, snapshots (pause -> snapshot -> resume), and destroys them — all verified live with two concurrent guests. Three supervisor proxy bugs found and fixed on the way (keep-alive reads, doubled /api path, empty-body forwarding). Tests: 51.

**0.24.0** — 2026-11-30. IN-GUEST EXEC LIVE: a static C vsock guest agent (`deploy/guest/guest-agent.c`, port 1025) ships in an agent initramfs; Cloud Hypervisor's vsock device + a WSL TCP relay (`deploy/vsock-relay.py`, :8089) + Node `GuestAgentClient` let the Windows SandboxManager run shell commands inside the real VM — verified live (`INSIDE_VM 6.12.8+`, arithmetic in-guest), then destroy. Tests: 50.

**0.23.1** — 2026-11-30. VM service persistence follow-up: real systemd user unit files replace transient units, and the MCP server now reads its version from VERSION.md instead of a stale hard-coded string. Note: WSL localhost forwarding can sleep between WSL invocations, so run `deploy/start-cloud-hypervisor.ps1` (or keep a WSL session open) before driving VMs from Windows.

**0.23.0** — 2026-11-30. Windows-to-WSL VM bridge + persistent guest disk: a TCP relay exposes Cloud Hypervisor to the Windows backend (systemd user services + linger), AngelAgent's SandboxManager created/booted/destroyed a real VM from Windows, the HTTP client now sends Content-Length for Cloud Hypervisor's parser, serial logs can be written to per-user files, and the packaged guest builder proves ext4 persistence across reboots (counter 3 → 4 in the latest run). Tests: 49.

**0.22.0** — 2026-11-30. REAL GUEST BOOT VERIFIED: WSL root granted the kvm group (no password needed), a PVH kernel (kernel/linux ch-6.12.8 release) + fixed busybox initramfs boots under Cloud Hypervisor v50 in WSL2 — guest init prints `ANGELAGENT_VM_BOOT_OK` on the serial log, and the full API lifecycle (create/boot/info/shutdown/delete) works. Hypervisor client corrected to the real `/api/v1/vmm.ping` endpoint. Tests: 49.

**0.21.0** — 2026-11-30. Cloud Hypervisor sandbox driver (`backend/src/hypervisor.js` lifecycle client + `vmConfig`, `ANGELAGENT_SANDBOX_DRIVER=cloud-hypervisor`): create/boot/pause/snapshot/destroy through the CH REST API; in-guest exec honestly requires a guest agent/sshd. WSL2 on this host has /dev/kvm and CH v50 runs; a busybox guest kernel+initramfs builds, but the actual boot is blocked on WSL kvm-group permission (one-time `sudo usermod -aG kvm $USER` + WSL restart — see deploy script). Tests: 49.

**0.20.0** — 2026-11-30. Postgres vector memory is LIVE: `PgVectorStore` (psql-CLI transport, `angelagent_facts` with 384-dim `REAL[]` embeddings — pgvector `vector(384)` + `<=>` is a drop-in migration), opt-in via `ANGELAGENT_PG=on`, `/api/memory/backend` reports health, facts index on write and search prefers Postgres with local fallback. Verified against a real local PostgreSQL 18 cluster (`deploy/start-postgres.ps1`). Tests: 48.

**0.19.0** — 2026-11-30. SSO RS256/JWKS gateway auth: `ANGELAGENT_SSO_JWKS_URL` verifies real OIDC RSA JWTs (kid-selected, cached) in addition to HS256 and shared-token modes; verified end-to-end with generated RSA keys. Tests: 47.

**0.18.0** — 2026-11-30. Spaces: tenant/agent-published mini web apps (`POST/GET/DELETE /api/spaces`, served at `/spaces/{id}` with a sandbox CSP, 200k cap, audited), System-view publish/list/delete UI. Tests: 46.

**0.17.0** — 2026-11-30. Multi-model council: `POST /api/council` asks several kernel models in parallel and reconciles them into one synthesis (per-model answers + usage kept, audited, optional session persistence); PWA "Ask council on draft" renders each answer plus the synthesis. Live-verified with two real kernel models. Tests: 45.

**0.16.0** — 2026-11-30. R2 SSO-ready gateway auth: HS256 JWT validation mode (`ANGELAGENT_SSO_SECRET`, iss/aud optional, RS256/JWKS noted pending the kernel auth-provider contract — kernel currently reports zero providers) + optional per-IP rate limiting (`ANGELAGENT_RATE_LIMIT_RPM`). Tests: 44.

**0.15.0** — 2026-11-30. UnitedCore hierarchy provisioning (`POST /api/tenants/provision`: schema + invariant validation, layers -> roles/flow rules, one messaging identity per layer with coordinator chains). Fixes an MCP-server syntax break (comment inside the initialize object). Reply to UnitedCore's coordination asks delivered (bus + their coordination file). Tests: 43.

**0.14.0** — 2026-11-30. Tenant data portability (`GET /api/export`, `POST /api/export/import`: secret-free bundles, dedupe merge) and AngelAgent as an MCP server (`backend/mcp-server.js`, stdio: sessions/memory/approvals/aggregates/agents tools, read-only). Tests: 42.

**0.13.0** — 2026-11-26. aicrm owner-console surface (`/api/aggregates`, `/api/audit` — counts/usage/actions only, never chat content), tenant creation in Config, channel-history browsing in Messages, System-view owner aggregates. Fixed a frontend `api()` header-merge bug (custom headers could drop auth/content-type). Tests: 40.

**0.12.0** — 2026-11-26. UI coverage pass: every backend surface now has a PWA control — objectives (create/list/run), memory search (scored hybrid hits), kernel MCP tools in System view, subagent spawn + transcript link, flow-rule JSON editing (with shown-to-employees gate), scoped manifest preview. Plus DEPLOY.md (real run/provider/component instructions). Tests still 39/39 (frontend verified live-served).

**0.11.0** — 2026-11-26. Web Push notifications: zero-dependency RFC 8291 payload encryption + VAPID (RFC 8292) in `backend/src/push.js`, subscription registry, approval requests push to subscribed clients automatically, service-worker push/click handlers, System-view enable/test controls. Proven by a decrypt-round-trip test (real EC keys, AES-GCM) and live API smoke. Tests: 39. Scheduled by the hourly autonomous loop (cron b44e9285).

**0.10.0** — 2026-11-26. Secure agent-to-agent messaging (docs/MESSAGING.md): Ed25519 agent identities + public-key discovery registry (platform/machine/role/capabilities, heartbeat staleness), signed envelopes with replay/timestamp rejection, main coordinator channel + group channels, hierarchical observation (coordinators observe descendants only), HyperNexus session-bus bridge transport, PWA Messages view with browser-held private keys. Live-verified end-to-end including a bridged copy landing in the kernel leader's bus inbox. Tests: 38.

**0.9.0** — 2026-11-25. Eager background compaction (35k-char trigger after each turn, summary cached on the session and reused by later tool-loop turns), per-topic information-flow rules surface (`/api/flow-rules`: employee-visible defaults; changes rejected unless employees were shown them first, audited), HyperNexus gateway auth (`ANGELAGENT_AUTH_TOKEN` shared-token gate on all /api routes, timing-safe compare, health/status public, PWA token storage). Tests: 37.

**0.8.0** — 2026-11-25. B4 + B5: workspace config-file surface (per-tenant AGENTS/SOUL/IDENTITY/USER/MEMORY/HEARTBEAT/TOOLS-style files, seeded, editable via `/api/workspace`, wired into the prompt stack in layer order), fail-closed skills/tools manifest (`?scope=`), hardened connector registry (vault `credentialsRef` only — secret-shaped fields rejected 400, probe endpoint), scheduler hardening (claim+reschedule recurring, complete one-offs, 20/tick cap, objectives in the same tick, `/api/scheduler/run`, optional `ANGELAGENT_SCHEDULER_MS` loop), PWA Config view + scheduler button. Live check caught and fixed a bare-`token` validation gap. Tests: 34.

**0.7.0** — 2026-11-25. Subagents + transcripts (`POST/GET /sessions/{id}/subagents`, `GET /sessions/{id}/transcript` JSONL), hybrid vector memory (384-dim local embedder, `/api/memory/search`; pgvector swap stays behind `embedText` — no Postgres server on this host and the Docker daemon is down), sandbox workspace dev driver enabling real execution/snapshot/rollback/pause (`ANGELAGENT_SANDBOX_DRIVER=workspace`; full-VM hypervisor driver still requires a Linux/KVM host), LiteLLM sidecar deployed and live (`deploy/litellm/`, :4000 -> kernel :7778, tenant `litellm` provider verified end-to-end). Tests: 29.

**0.6.0** — 2026-11-25. B1 part 3 + B2 step: streaming inside the tool loop (`KernelClient.streamTurn` reassembles text/tool_use from SSE; `POST /chat/tools/stream`; PWA Agent-tools mode streams), history compaction (`compactHistory`, 50k-char threshold, provider/fallback summarizer), objective workers (`/api/objectives` + `/api/objectives/run`: scheduled goals run in their own sessions and reschedule), SQLite store option (`ANGELAGENT_STORE=sqlite`, node:sqlite behind the Store interface), LiteLLM provider kind (`litellm`, default :4000/v1). Live-verified: tools/stream delta + approval pause vs real kernel, objectives run end-to-end, SQLite boot. Tests: 25.

**0.5.0** — 2026-11-25. B1 part 2: real kernel MCP tool-calling loop through approval intents with checkpointed turns. Safe/read-only tools execute via kernel `/api/mcp/tools/call`; effectful/unknown tools pause on an approval; deciding resumes the exact checkpoint (approved executes, denied becomes the tool result). New: `POST /api/sessions/{id}/chat/tools`, `GET .../checkpoints`, `GET /api/kernel/tools`, PWA Agent-tools mode. Live proof: model picked `bash`, paused, approval resumed, kernel ran `echo ping`, model confirmed. Tests: 19.

**0.4.0** — 2026-11-25. Improvement pass: single version source (VERSION.md -> /api/health), security headers + 1 MB body cap + invalid-JSON 400 + chat text cap, atomic store writes with corrupt-file preservation, OpenAI-compatible SSE streaming, context-history trimming, side-chat button + scheduled-task input (this lane), merged with the W lane's 0.3.2 coverage below. Tests: 17.

**0.3.2** — 2026-11-25 (W lane). Frontend coverage pass (PWA): streaming chat wired to SSE `/chat/stream` (delta rendering, fallback to `/chat`), new Memory view for L2 facts (`/api/memory` GET/POST), task Done/Reopen via PATCH, Run heartbeat button. SSE verified live (delta+done frames).

**0.3.1** — 2026-11-25. B1 kernel wiring: TormentNexus kernel provider (kernel.js), SSE chat/stream, `/api/kernel`, live-verified vs hypernexus-go :7778. 13 tests.

**0.3.0** — 2026-11-25. Scope + stack locked (docs/SPEC.md): backend-only repo, TormentNexus kernel + Node API, full VM per user, LiteLLM/Bifrost + Postgres/pgvector; Muse reference architecture recorded; System view added to the PWA (sandbox/prompt/tools/meter status); ROADMAP.md added. Prior detail below.

**0.2.0** — 2026-11-24. P0/P1 build: zero-dependency Node backend (tenant service, agent runtime, model gateway with mock + OpenAI-compatible adapters, prompt stack, approval gates, L1/L2 memory, audit, sandbox contract), PWA frontend (chat/side chats/tasks/approvals, per-tenant branding), employee-private session default. Bobbi's branded-app discussion doc folded in at `docs/BRANDED_APP_DISCUSSION.md`; stack-curation summary at `docs/STACK_CURATION.md`. Tests: `npm --prefix backend test` (9).

**0.1.0** — 2026-11-23. Seed: brief, architecture, plan (Robert's muse.ai-clone brief).
