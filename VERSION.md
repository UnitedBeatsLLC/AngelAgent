# Version

**0.3.2** — 2026-11-25. Frontend coverage pass (PWA): streaming chat wired to SSE `/chat/stream` (delta rendering, fallback to `/chat`), new Memory view for L2 facts (`/api/memory` GET/POST), task Done/Reopen via PATCH, Run heartbeat button. Backend unchanged; SSE verified live (delta+done frames), backend suite still green.

**0.3.1** — 2026-11-25. B1 kernel wiring: kernel provider, SSE chat/stream, `/api/kernel`, live-verified vs :7778 (13 tests).

**0.3.0** — 2026-11-25. Scope + stack locked (docs/SPEC.md): backend-only repo, TormentNexus kernel + Node API, full VM per user, LiteLLM/Bifrost + Postgres/pgvector; Muse reference architecture recorded; System view added to the PWA (sandbox/prompt/tools/meter status); ROADMAP.md added. Prior detail below.

**0.2.0** — 2026-11-24. P0/P1 build: zero-dependency Node backend (tenant service, agent runtime, model gateway with mock + OpenAI-compatible adapters, prompt stack, approval gates, L1/L2 memory, audit, sandbox contract), PWA frontend (chat/side chats/tasks/approvals, per-tenant branding), employee-private session default. Bobbi's branded-app discussion doc folded in at `docs/BRANDED_APP_DISCUSSION.md`; stack-curation summary at `docs/STACK_CURATION.md`. Tests: `npm --prefix backend test` (9).

**0.1.0** — 2026-11-23. Seed: brief, architecture, plan (Robert's muse.ai-clone brief).
