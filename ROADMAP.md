# AngelAgent — Roadmap

Long-term milestones live here; granular tasks in `TODO.md`, locked architecture in `docs/SPEC.md`, session log in `HANDOFF.md`. Version in `VERSION.md`.

## Now (v0.43.x) — Universal connector v0.2 hardening + soak in flight

- [x] Deployed to Hetzner (unitedbeats.net): pm2 + SSE Nginx, FreeLLM front door (ChatGPT + OpenRouter channels), provider-agnostic tool loop (v0.34-0.35)
- [x] Ship-gates CLOSED: interop acceptance (10/10), tenant-zero acceptance (7/7), tenant-isolation GAP list (85/85 suite) (v0.35-0.39)
- [x] muse-style web client (v0.39) + cross-check QA fixes: error banners, 11 empty states, gated-workspace messaging (v0.39.2)
- [x] Universal connector spec (docs/UNIVERSAL_CONNECTOR_SPEC.md) + sanitization audit (v0.40.0)
- [x] Connector v0.1 LIVE proof (v0.42.1): real-browser extension load, pairing, leg-1 signed turns through the real content-script path; 4 live-only bugs fixed (CryptoKeys-in-storage, Buffer-not-portable, MV3 alarms, liveness ping-select); council critique folded into §12 (v0.42.3)
- [x] Fault-injection backlog F1-F6 COMPLETE + tenant-zero 7-day soak infra (v0.42.2): the BOUNDARIES.md failure modes are executable evidence
- [x] Connector v0.2 safety class (v0.43.0): session-identity binding, cross-transport replay dedupe, mutual fingerprints, extension supply-chain pinning + denylist, clock-skew window; acceptance suite rebuilt + verified green (tests/ 60/60, backend/ 94/94)

## Legacy Now (v0.3.x) — Spec-locked backend

- [x] Scope locked: this repo = backend agentic stack; web/PWA/apps/aicrm are API clients (docs/SPEC.md)
- [x] Stack locked: TormentNexus kernel + Node tenant API; full VM per user; LiteLLM/Bifrost + Postgres/pgvector
- [x] Reference architecture recorded (Muse VM first-hand exploration, docs/SPEC.md)

## Next — B1 Runtime wiring

- [x] `HyperNexus/` submodule initialized @83a5582; kernel provider (`provider.kind: 'kernel'`, :7778 `/v1/messages`) + streaming chat (SSE) + `/api/kernel` health — live-verified 2026-11-25, 13/13 tests
- [x] Real tool-calling loop with approval intents + checkpointed turns (v0.5.0: `chat/tools`, `classifyKernelTool` fail-closed, resume on approval decision; live bash->approval->`echo ping` proof)
- [x] Streaming inside the tool loop, compaction, objective workers (v0.6.0)
- [x] Subagent transcripts; sandbox workspace execution driver; LiteLLM sidecar live (v0.7.0)
- [ ] Eager (background, pre-emptive) compaction timing; per-VM Postgres/pgvector on the VM host; Cloud Hypervisor driver
- Harnesses via HyperNexus (39 verified): muse-code, claude-code, codex, and **grok** (Grok Build is Apache-2.0 open source since 2026-07-16 — the harness, not Grok Bot; see below)

## Council (done v0.17.0)

- [x] Parallel multi-model answers + reconciliation synthesis (`POST /api/council`, PWA council control, live two-model proof)

## B2 Inference + memory

- LiteLLM routing/fallback/metering (Bifrost Go-embed evaluated alongside kernel); `local`/`ollama` provider adapter (parallel lane, v0.28.0 merged)
- [x] Per-user in-VM Postgres (pgvector + tsvector hybrid, local embeddings/reranker) — v0.28.0: pg-rootfs boots, L2 vector memory runs inside the user's VM (`postgres-in-vm` transport); central Postgres only for tenant/audit/meter aggregates. Remaining: per-tenant guestPort routing + pgvector `vector(384)` in the guest

## B3 Full-VM manager

- [x] Cloud Hypervisor driver + multi-VM supervisor + snapshots/rollback + in-guest exec (v0.21.0–v0.26.0)
- [x] Sandbox lifecycle surfaced end-to-end in the dashboard (v0.27.0)
- Cloud Hypervisor candidate; identityless pre-boot pool, LUKS2 persistent volume graft, replace-don't-reboot rollouts
- Runtime cell inside VM, Sentinel-style egress proxy (per-host allowlist, HITL, eBPF floor), leased browser VM (a11y-tree driving)

## B4 Config + connectors (done v0.8.0, see SPEC)

- Tenant workspace config files (AGENTS/SOUL/IDENTITY/USER/MEMORY/HEARTBEAT/TOOLS-style, whitelabel-renamed), fail-closed role-scoped skills/tools manifest
- MCP connectors at gateway, privsep-CLI built-ins, authd-style surrogate credentials (model never sees raw secrets)

## B5 Scheduler + proactive

- cron.d-style schedules, heartbeat/objective workers, milestone-only reporting, Web Push to clients

## Clients (consume backend API only)

- Web PWA (`frontend/`): consolidated single-page dashboard — Console (chat, agent tools, approvals), Automate (tasks, objectives, sandbox VMs, Spaces), Memory & Agents (facts, messaging), Admin (system, audit, tenants, config) (v0.27.0)
- Phone (`apps/`): same PWA; native wrappers only under client's own store account (Apple 4.3)
- aicrm: owner console — approvals, aggregates, audit, vault. Never employee chat content

## Reference notes

- Grok Bot (xAI hosted agent product, in Cursor cloud computers) is **not** open source. Grok Build (terminal coding harness) is Apache-2.0 at `xai-org/grok-build` (2026-07-16, one-way sync, no external contributions) — usable as a routed harness, not as this platform's base.
- Muse internals reference: `docs/SPEC.md` External references (Vellum post + first-hand VM exploration).
