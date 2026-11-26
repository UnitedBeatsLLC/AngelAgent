# Version

**0.7.0** — 2026-11-25. Subagents + transcripts (`POST/GET /sessions/{id}/subagents`, `GET /sessions/{id}/transcript` JSONL), hybrid vector memory (384-dim local embedder, `/api/memory/search`; pgvector swap stays behind `embedText` — no Postgres server on this host and the Docker daemon is down), sandbox workspace dev driver enabling real execution/snapshot/rollback/pause (`IRONBEAT_SANDBOX_DRIVER=workspace`; full-VM hypervisor driver still requires a Linux/KVM host), LiteLLM sidecar deployed and live (`deploy/litellm/`, :4000 -> kernel :7778, tenant `litellm` provider verified end-to-end). Tests: 29.

**0.6.0** — 2026-11-25. B1 part 3 + B2 step: streaming inside the tool loop (`KernelClient.streamTurn` reassembles text/tool_use from SSE; `POST /chat/tools/stream`; PWA Agent-tools mode streams), history compaction (`compactHistory`, 50k-char threshold, provider/fallback summarizer), objective workers (`/api/objectives` + `/api/objectives/run`: scheduled goals run in their own sessions and reschedule), SQLite store option (`IRONBEAT_STORE=sqlite`, node:sqlite behind the Store interface), LiteLLM provider kind (`litellm`, default :4000/v1). Live-verified: tools/stream delta + approval pause vs real kernel, objectives run end-to-end, SQLite boot. Tests: 25.

**0.5.0** — 2026-11-25. B1 part 2: real kernel MCP tool-calling loop through approval intents with checkpointed turns. Safe/read-only tools execute via kernel `/api/mcp/tools/call`; effectful/unknown tools pause on an approval; deciding resumes the exact checkpoint (approved executes, denied becomes the tool result). New: `POST /api/sessions/{id}/chat/tools`, `GET .../checkpoints`, `GET /api/kernel/tools`, PWA Agent-tools mode. Live proof: model picked `bash`, paused, approval resumed, kernel ran `echo ping`, model confirmed. Tests: 19.

**0.4.0** — 2026-11-25. Improvement pass: single version source (VERSION.md -> /api/health), security headers + 1 MB body cap + invalid-JSON 400 + chat text cap, atomic store writes with corrupt-file preservation, OpenAI-compatible SSE streaming, context-history trimming, side-chat button + scheduled-task input (this lane), merged with the W lane's 0.3.2 coverage below. Tests: 17.

**0.3.2** — 2026-11-25 (W lane). Frontend coverage pass (PWA): streaming chat wired to SSE `/chat/stream` (delta rendering, fallback to `/chat`), new Memory view for L2 facts (`/api/memory` GET/POST), task Done/Reopen via PATCH, Run heartbeat button. SSE verified live (delta+done frames).

**0.3.1** — 2026-11-25. B1 kernel wiring: TormentNexus kernel provider (kernel.js), SSE chat/stream, `/api/kernel`, live-verified vs hypernexus-go :7778. 13 tests.

**0.3.0** — 2026-11-25. Scope + stack locked (docs/SPEC.md): backend-only repo, TormentNexus kernel + Node API, full VM per user, LiteLLM/Bifrost + Postgres/pgvector; Muse reference architecture recorded; System view added to the PWA (sandbox/prompt/tools/meter status); ROADMAP.md added. Prior detail below.

**0.2.0** — 2026-11-24. P0/P1 build: zero-dependency Node backend (tenant service, agent runtime, model gateway with mock + OpenAI-compatible adapters, prompt stack, approval gates, L1/L2 memory, audit, sandbox contract), PWA frontend (chat/side chats/tasks/approvals, per-tenant branding), employee-private session default. Bobbi's branded-app discussion doc folded in at `docs/BRANDED_APP_DISCUSSION.md`; stack-curation summary at `docs/STACK_CURATION.md`. Tests: `npm --prefix backend test` (9).

**0.1.0** — 2026-11-23. Seed: brief, architecture, plan (Robert's muse.ai-clone brief).
