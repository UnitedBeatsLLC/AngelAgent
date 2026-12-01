# AngelAgent — Architecture Notes (Seed)

Goal: functional parity with muse.ai's shape, model-agnostic and whitelabel. This is a seed sketch for the dedicated build session, not a final design.

## Components

1. **Tenant service** — whitelabel config (brand, domain, persona, roles), tenant provisioning, per-tenant model/provider selection and metering.
2. **Agent runtime** — sessions, side chats, scheduled tasks, heartbeat; multi-model council (parallel model calls + reconciliation) as a runtime option per tenant.
3. **VM/sandbox manager** — per-user isolated Linux VM (browser included), persistent disk, quotas, snapshot/rollback, intervene/pause controls, full audit trail of agent actions.
4. **Tool gateway** — MCP-compatible tool routing with progressive disclosure (stage 3–5 tools per step, not full schema dumps), role-scoped permissions, human approval gates on irreversible actions (send/purchase/delete class).
5. **Memory layer** — L1 session context + L2 persistent shared memory (facts, scratchpads, relations), scoped per tenant and per role; exportable. **Privacy:** employee chats are employee-private by default — the owner sees approvals + aggregates, never another employee's chat content (`docs/BRANDED_APP_DISCUSSION.md` decision 3; implemented in the backend session core so no owner-visibility assumption is baked in).
6. **System prompt stack** — platform core prompt → tenant persona overlay → role overlay → session overlay; versioned, tenant-editable within platform guardrails.
7. **Clients** — web app (chat + side chats + task board), phone apps (PWA first; wrapper only under the client's own store account, Apple 4.3). One session model across clients. **Surface line:** AngelAgent clients are the *employee front door*; the *owner's console* is aicrm (pipeline, approval queue, audit, vault) — do not let the web app drift into owner-console territory (`docs/BRANDED_APP_DISCUSSION.md` layer 2).
8. **Model gateway** — provider adapters (hosted APIs + local models), routing/fallback, per-tenant keys or platform billing, token metering.
9. **HyperNexus position** — the HyperNexus gateway sits *in front* (tenancy, auth, keys, rate limits, audit) with the TormentNexus kernel underneath for sessions/workflows/MCP/memory; AngelAgent's tenant service and model gateway map onto it rather than replacing it (`docs/BRANDED_APP_DISCUSSION.md` layer 4). In-repo `backend/` is the P0/P1 scaffold implementing those contracts until the HyperNexus integration phase.

## Non-goals (v1)

- Training/fine-tuning models.
- Replacing tenants' existing CRMs (integrate instead).
- Any third-party model branding in tenant-facing copy.

## Open decisions (Robert-confirm)

- LOCKED 2026-11-25 (see `docs/SPEC.md`): runtime = TormentNexus Go kernel + Node tenant API; sandbox = full VM per user; inference/memory = LiteLLM/Bifrost + Postgres/pgvector. Hermes is not the base (undefined in-repo, not a HyperNexus harness).
- Still open: hosting (Hetzner first?), hypervisor under the full-VM lock, app-store strategy, pricing/packaging, first tenant.
