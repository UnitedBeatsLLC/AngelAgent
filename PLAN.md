# AngelAgent — Build Plan (Seed)

**Brief (Robert, 2026-11-23):** AngelAgent is the name for the agentic platform which strives to initially be a competent clone of muse.ai — backend, frontend, and phone apps — including the virtual machine agentic stack, sandbox, and system prompt, but usable with any LLM model/service, and whitelabel-brandable for any business to personalize for them and their staff.

## Phases (proposed — Robert confirms order)

1. **P0 Skeleton:** repo, tenant config model, model-gateway interface with 2 provider adapters, chat session core.
2. **P1 Agent runtime:** tasks + scheduled tasks + heartbeat, tool gateway with approval gates, L1/L2 memory.
3. **P2 Sandbox VM:** per-user isolated VM with browser, quotas, intervention controls, audit log.
4. **P3 Web frontend:** chats/side chats, task board, approval cards — functional parity pass vs muse.ai.
5. **P4 Whitelabel:** brand/domain/persona per tenant, staff RBAC, tenant admin console. Privacy model (employee-private by default — `docs/BRANDED_APP_DISCUSSION.md`) and the first-run twin-persona suggestion (never a silent default, never owner-reported) must be written down before this phase hardens; both gate here, not in P0/P1. Includes Robert's confirmed addition (2026-11-24, via Bobbi sidechat): the Muse–Muse connector must show **visible, agreed information-flow rules by topic** — private chats employee-only/protected, approvals and shared work outputs visible, usage totals visible with no chat content — displayed in-app, and a topic's rule changes only after the change is shown to the employee.
6. **P5 Phone apps:** PWA first (installable, Web Push; the install is an in-person delivery moment) + optional Capacitor/TWA wrapper **only under the client's own store account** — Apple Guideline 4.3 rejects vendor-submitted white-label templates (`docs/BRANDED_APP_DISCUSSION.md` layer 1). Shared sessions with web.
7. **P6 Pilot:** first AngelAgent whitelabel tenant live (candidate: a United Beats internal brand — Robert-confirm). Not "tenant zero": that term belongs to aicrm's Excel Legacy pilot, a different pilot.

## Success test for "competent clone"

A tenant's staff member can, from their phone: give the agent a goal, watch it work in its VM, approve/deny sensitive actions, and get scheduled check-ins — with the tenant's own branding and their choice of LLM provider throughout.
