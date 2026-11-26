# IronBeat — TODO

- [x] Robert: stack locked 2026-11-25 (TormentNexus kernel + Node API, full VM, LiteLLM/Bifrost + Postgres/pgvector — docs/SPEC.md); hosting/first tenant still open
- [x] B1 (part 1): HyperNexus submodule initialized; kernel provider + SSE chat/stream + /api/kernel, live-verified vs kernel :7778 (13/13 tests)
- [x] B1 (part 2): kernel MCP tool-calling loop through approval intents with checkpointed turns + resume on decision (live-verified: bash -> approval -> echo ping)
- [x] B1 (part 3): streaming tool loop, compaction, objective workers (v0.6.0, live-verified)
- [x] B2 (step): SQLite store option + LiteLLM provider kind (v0.6.0)
- [x] Subagent transcripts, vector memory search, sandbox workspace dev driver, LiteLLM sidecar live (v0.7.0)
- [ ] B2-B5 rest: per-VM Postgres/pgvector deployment (blocked: no Postgres on host, Docker daemon down), full-VM hypervisor driver (needs Linux/KVM host), config-file workspace surface, MCP connector registry hardening, scheduler (docs/SPEC.md)
- [ ] P0: tenant config model + model-gateway interface
- [ ] P0: provider adapters (2: one hosted API, one local)
- [ ] P1: session/side-chat core, scheduled tasks, heartbeat
- [ ] P1: tool gateway with approval gates + audit log
- [ ] P2: sandbox VM spike (isolation tech comparison)
- [ ] P3: web frontend parity checklist vs muse.ai
- [ ] P4: whitelabel admin (brand, domain, persona, RBAC)
- [ ] P4: visible per-topic information-flow rules in-app (Robert-confirmed 2026-11-24; see PLAN.md P4)
- [ ] HyperNexus harness integration: route IronBeat tool gateway through HyperNexus harnesses/MCP gateway (submodule `HyperNexus/` @83a5582 already added; heavy — init on demand)
- [ ] P5: phone app shells (iOS/Android)
- [ ] P6: pilot tenant decision + deploy
