# AngelAgent — Whitelabel Agentic Platform

**Repo:** `UnitedBeatsLLC/AngelAgent`
**Owner:** United Beats LLC (Robert Matthew Pelloni & Lumbros Kourlos, Managing Members)
**Status:** Project seeded 2026-11-23. Product definition below is Robert's brief; implementation decisions marked **Robert-confirm** are not final until he approves them.

## What AngelAgent is

AngelAgent is an agentic platform that strives to initially be a competent clone of muse.ai — backend, frontend, and phone apps — including the virtual-machine agentic stack, sandbox, and system-prompt layer, but:

1. **Model-agnostic:** works with any LLM model/service (Claude, ChatGPT, Gemini, Codex, local Ollama, or any routed provider). AngelAgent sells the platform, never a third-party model name.
2. **Whitelabel-first:** any business can brand the app/website as its own — name, logo, colors, domain, system prompt persona — personalized for the business and its staff.
3. **Governed by design:** role-scoped access for staff/contractors, audit logs, and human approval gates, building on the HyperNexus control-plane patterns (cross-device router, shared L2 memory, scoped MCP gateway on the open-core MDMAtk/TormentNexus engine).

## Target shape (v1)

| Layer | Scope |
|---|---|
| Backend | Agent runtime: session/task orchestration, tool routing, memory (L1/L2), multi-model council support |
| VM / sandbox | Per-user isolated Linux VM with browser, persistent storage, CPU/memory quotas; agent executes with user able to intervene at any point |
| System prompt layer | Layered, tenant-editable prompts: platform core → whitelabel brand persona → per-business/per-role overlays |
| Frontend | Web chat/task UI equivalent in function to muse.ai: chats + side chats, scheduled tasks, heartbeat/check-ins, widgets/cards for approvals |
| Phone apps | iOS/Android companion: chat + voice, push notifications for approvals/reminders, same sessions as web |
| Whitelabel system | Tenant config: brand assets, domain, persona prompt, staff roles/RBAC, model/provider selection per tenant |
| Model gateway | Pluggable providers; per-tenant keys or platform-routed tokens; usage metering per tenant/seat |

## Relationship to other United Beats lines

- **HyperNexus** is the governance/control-plane engine under AngelAgent (phone→PC→scoped-contractor command). AngelAgent is the whitelabel product surface businesses buy.
- **ShiftBeat** is the SMB entry offer ("live in 14 days" ops assistant); AngelAgent is the fuller platform tier it ramps into.
- **RealEstateCRM / Excel Legacy** are candidate first whitelabel tenants (Robert-confirm).

## Guardrails

- Never market a third-party model/harness name as the product.
- No prospect contact, spending, pricing, or launch decisions without Robert.
- Tenant isolation and credential handling are security-critical: no tenant data or keys in this repo; secrets live in deployment secret stores only.

## Start here (next session)

1. Read [PLAN.md](PLAN.md) and [ARCHITECTURE.md](ARCHITECTURE.md).
2. Work [TODO.md](TODO.md) top-down; log progress in [HANDOFF.md](HANDOFF.md).
3. Versioning in [VERSION.md](VERSION.md).

## Submodules

- `HyperNexus/` � HyperNexusLLC/HyperNexus, the governance/control-plane engine AngelAgent is built on. Clone with `git clone --recurse-submodules` or `git submodule update --init HyperNexus` (heavy repo; init only when needed). AngelAgent is itself a submodule of ShiftBeat (UnitedBeatsLLC/shiftbeat), which is a submodule of UnitedBeatsLLC/unitedbeats.


## Where the frontend lives

The app frontend is part of AngelAgent (this repo): web UI in `frontend/`, phone apps in `apps/` � both reserved, stack Robert-confirm. ShiftBeat, the parent service repo, carries the offer/delivery assets only and has no frontend of its own; HyperNexus (`HyperNexus/` submodule) is the engine the frontend's backend routes through.

