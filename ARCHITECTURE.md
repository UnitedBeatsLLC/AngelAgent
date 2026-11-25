# IronBeat — Architecture Notes (Seed)

Goal: functional parity with muse.ai's shape, model-agnostic and whitelabel. This is a seed sketch for the dedicated build session, not a final design.

## Components

1. **Tenant service** — whitelabel config (brand, domain, persona, roles), tenant provisioning, per-tenant model/provider selection and metering.
2. **Agent runtime** — sessions, side chats, scheduled tasks, heartbeat; multi-model council (parallel model calls + reconciliation) as a runtime option per tenant.
3. **VM/sandbox manager** — per-user isolated Linux VM (browser included), persistent disk, quotas, snapshot/rollback, intervene/pause controls, full audit trail of agent actions.
4. **Tool gateway** — MCP-compatible tool routing with progressive disclosure (stage 3–5 tools per step, not full schema dumps), role-scoped permissions, human approval gates on irreversible actions (send/purchase/delete class).
5. **Memory layer** — L1 session context + L2 persistent shared memory (facts, scratchpads, relations), scoped per tenant and per role; exportable.
6. **System prompt stack** — platform core prompt → tenant persona overlay → role overlay → session overlay; versioned, tenant-editable within platform guardrails.
7. **Clients** — web app (chat + side chats + task board), iOS/Android apps (chat/voice/push approvals). One session model across clients.
8. **Model gateway** — provider adapters (hosted APIs + local models), routing/fallback, per-tenant keys or platform billing, token metering.

## Non-goals (v1)

- Training/fine-tuning models.
- Replacing tenants' existing CRMs (integrate instead).
- Any third-party model branding in tenant-facing copy.

## Open decisions (Robert-confirm)

- Stack choices (language/runtime, VM tech: microVM vs container vs full VM), hosting (Hetzner first?), app-store strategy, pricing/packaging, first tenant.
