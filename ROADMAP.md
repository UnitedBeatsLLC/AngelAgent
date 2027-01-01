# AngelAgent — Roadmap

Long-term milestones live here; granular tasks in `TODO.md`, locked architecture in `docs/SPEC.md`, session log in `HANDOFF.md`. Version in `VERSION.md`. Built-vs-planned honesty map of the reference architecture: `docs/REFERENCE-REALITY-MATRIX.md` (update it when a row changes state).

## Current status (2026-12-31)

- Live production (`https://unitedbeats.net`): `v0.44.46` / SW `angelagent-v53` (softened `'available by scope'` landing copy + `fwber.com` + Artifacts/canvas panel live).
- On `main` (`0c153b0`, 492/492 tests green): chat memory wiring, local `memory.*` + `artifact.*` tool-loop dispatch, vision pass-through (+ 120s floor), Supermemory integrations (`memory.forget`), retired `litellm`/proxy gateway excision, and Dec 31 Cycle 56 doc/UI sync. Production deploy remains held pending Robert's A2A gate rulings (A) and (B).

## Now (v0.44.x) — UI parity system (2026-12-08)

- [x] **UI parity system landed (v0.44.0)** — Robert's directive: customer-facing
  surfaces are visually identical in layout and function to the competing
  products by default; everything beyond parity is kept, developed, and hidden
  behind one switch. Master spec `docs/UI_PARITY_SYSTEM.md` (competitor element
  inventory method + muse.ai matrix, `parity|enhanced` mode, hidden-superiority
  registry, variant/experiment engine). Wired: `frontend/ui_mode.js`
  (URL > localStorage > tenant > parity, safe-default CSS gate), Admin →
  Interface mode toggle, key-custody vault tagged as the first enhanced-only
  element. VERIFY 225/225 (backend 115 + root suite 110).
- [ ] Surface coverage: PWA/mobile, store wrapper, whitelabel tenant pinning,
  matrix completion (see TODO.md queue).

## Now (v0.43.x) — Soak v2 in flight + memory cutover staged

- [x] Six-defect campaign + v0.43.26-33 hardening wave: R-6 stakeholder import (close-all-six); P0 cross-tenant body-scope hole closed fail-closed (tenantFromBody); test-DB parallel-isolation flake fixed; double-submit idempotency guards; index-route reordering (404 before fall-through); DELETE surfaces for facts/tasks + PATCH tenant scope + QA residue cleaned live (7/7); connector v0.2 leg-2 injection (body-fetch filter + adapter hardening + 10 behavioral tests); idempotency probe CLEAN 4/4 on prod; health version + probe hardening. VERIFY 202/202.
- [x] Fleet ops: git-paranoia incident resolved (zombie rebase); storage-quota root cause of the "push stall" saga identified (preceive rejections hidden by `tail -1`); branch sweep complete (0 loss); docs-freshness + pin-hygiene governance.
- [ ] BLOCKED-ON-DESK (customer #1 gate): Kennedy $150 consult send (7-day date), $1 Mercury payment test, signup-gate ruling (open funnel vs invite-only). These gate EVERYTHING downstream.
- [ ] Muse cross-check leg (dual-agent E2E + consensus): blocked on Edge CDP :9222 (browser closed / default-profile wall fleet-wide) + thread identification among the three "Bobbi" tabs before posting.

- [x] R-5 work-account surface (section 12.3): service-account-address capture + `POST /api/session` mint with fail-closed + binding semantics (v0.43.23)

- [x] Deployed to Hetzner (unitedbeats.net): pm2 + SSE Nginx, FreeLLM front door (ChatGPT + OpenRouter channels), provider-agnostic tool loop (v0.34-0.35)
- [x] Ship-gates CLOSED: interop acceptance (10/10), tenant-zero acceptance (7/7), tenant-isolation GAP list (85/85 suite) (v0.35-0.39)
- [x] muse-style web client (v0.39) + cross-check QA fixes: error banners, 11 empty states, gated-workspace messaging (v0.39.2)
- [x] Universal connector spec (docs/UNIVERSAL_CONNECTOR_SPEC.md) + sanitization audit (v0.40.0)
- [x] Connector v0.1 LIVE proof (v0.42.1): real-browser extension load, pairing, leg-1 signed turns through the real content-script path; 4 live-only bugs fixed (CryptoKeys-in-storage, Buffer-not-portable, MV3 alarms, liveness ping-select); council critique folded into §12 (v0.42.3)
- [x] Fault-injection backlog F1-F6 COMPLETE + tenant-zero 7-day soak infra (v0.42.2): the BOUNDARIES.md failure modes are executable evidence
- [x] Connector v0.2 safety class (v0.43.0): session-identity binding, cross-transport replay dedupe, mutual fingerprints, extension supply-chain pinning + denylist, clock-skew window; acceptance suite rebuilt + verified green (tests/ 60/60, backend/ 94/94)
- [x] Soak v2 clock restart (Robert ruling 2026-12-06): day 1 = 2026-12-06 SOAK-OK 8/8; days 2-7 auto-run 09:00 daily; close ~2026-12-13. Disk-margin gate MET (host cleanup 10G -> 12G free) (v0.43.13)
- [x] Memory cutover staged DARK (verdict c-lite): embedder seam + no-mix model tags (v0.43.9-10); MiniLM model runner built + baselined (model 0.69 vs hash 0.20 on identical phrases), pre-warmed on the host (v0.43.14-15); mechanical runbook `docs/MEMORY_CUTOVER_RUNBOOK.md` (v0.43.16)
- [x] Idempotent envelope re-delivery (v0.43.18): identical resubmits = duplicate ack on the ORIGINAL id (no re-bridge); mutated-payload replay still 409; §12.3 one-delivery invariant HOLDS UNDER RETRIES; live-proven on unitedbeats.net by `deploy/idempotency-probe.mjs` CLEAN 4/4 (v0.43.19)
- [x] pgvector fail-soft fault harness F-PV1..5 (last named backlog gap) + the SSO tamper flake fix (base64url last-char 4-real-bit no-op, 30/30 clean) (v0.43.17)
- [x] Cross-lane merged + deployed: R-1 self-serve signup + invite-only admission gate (v0.43.20); docs-governance pass (v0.43.21)
- [x] Memory cutover EXECUTION (CLOSED Dec 15 2026 — cutover-probes 7/7 GO, MiniLM model embedder live in production per `TODO.md:85`; runbook `docs/MEMORY_CUTOVER_RUNBOOK.md`).

## Legacy Now (v0.3.x) — Spec-locked backend

- [x] Scope locked: this repo = backend agentic stack; web/PWA/apps/aicrm are API clients (docs/SPEC.md)
- [x] Stack locked: TormentNexus kernel + Node tenant API; full VM per user; ProxyGW/Bifrost + Postgres/pgvector
- [x] Reference architecture recorded (Muse VM first-hand exploration, docs/SPEC.md)

## Next — B1 Runtime wiring

- [x] `HyperNexus/` submodule initialized @83a5582; kernel provider (`provider.kind: 'kernel'`, :7778 `/v1/messages`) + streaming chat (SSE) + `/api/kernel` health — live-verified 2026-11-25, 13/13 tests
- [x] Real tool-calling loop with approval intents + checkpointed turns (v0.5.0: `chat/tools`, `classifyKernelTool` fail-closed, resume on approval decision; live bash->approval->`echo ping` proof)
- [x] Streaming inside the tool loop, compaction, objective workers (v0.6.0)
- [x] Subagent transcripts; sandbox workspace execution driver; ProxyGW sidecar live (v0.7.0)
- [ ] Eager (background, pre-emptive) compaction timing; per-VM Postgres/pgvector on the VM host; Cloud Hypervisor driver
- Harnesses via HyperNexus (39 verified): muse-code, claude-code, codex, and **grok** (Grok Build is Apache-2.0 open source since 2026-07-16 — the harness, not Grok Bot; see below)

## Council (done v0.17.0)

- [x] Parallel multi-model answers + reconciliation synthesis (`POST /api/council`, PWA council control, live two-model proof)

## B2 Inference + memory

- ProxyGW routing/fallback/metering (Bifrost Go-embed evaluated alongside kernel); `local`/`ollama` provider adapter (parallel lane, v0.28.0 merged)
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

## Future directions (named, not yet designed)

- [ ] **Message-processing toolkit (dual-target, Robert direction 2026-12-26)** — Productize the novel message-manipulation toolkit being prototyped in Robert's Muse userscript as an AngelAgent feature set: pop / combine / swipe / fade message manipulation, grab-and-merge bubbles, drag-reorder, and natural-language batch commands over message history (e.g. "process last 400 messages — rewrite and deduplicate"; proof of concept executed by hand 2026-12-26). STATUS: named direction only — NO BUILD. The design sketch comes first, out of the userscript work; Robert rules on the design before any construction (big-change rule).
