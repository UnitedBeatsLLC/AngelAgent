# AngelAgent — Vision

> Comprehensive statement of the project's ultimate goal, foundational concepts,
> and user-satisfaction design. Locked decisions live in `docs/SPEC.md`;
> engineering detail in `ARCHITECTURE.md`; the living task picture in `TODO.md`
> and `ROADMAP.md`.

## Ultimate goal

AngelAgent is a **whitelabel, model-agnostic agentic platform**: the backend agentic
server stack (inference, memory, VM sandbox, prompt/config, connectors) that any
business can brand for itself and its staff. The first proving ground is a
competent muse.ai-class product (agentic coding/assistant platform), but the
product is the *platform contract*, not any single app: web/PWA, phone apps, and
consumer surfaces like aicrm are all API clients of the same core.

The end state: a business signs up, provisions its hierarchy (owner → managers →
employees → contractors), gets per-user full-VM sandboxes, a shared-but-governed
memory, approval-gated automation, and a branded dashboard — without ever seeing
another tenant's data, without raw secrets reaching a model, and without lock-in
to any model vendor.

## Core foundational concepts

1. **Backend-as-contract.** Everything is a REST/WebSocket surface with typed
   behaviors (sessions, tools, approvals, memory, audit). Clients are disposable;
   the contract is the product.
2. **Model-agnostic inference.** Providers are adapters (mock / kernel /
   openai-compatible / local-ollama) behind one Gateway with fallback and
   metering. The multi-model council turns "which model?" from a bet into a
   feature.
3. **Full VM per user (LOCKED).** Isolation is the product's spine. Cloud
   Hypervisor microVMs (WSL2/KVM path proven on the dev host), per-user
   persistent disks, snapshots with RAM-state rollback, in-guest exec through an
   authenticated-by-possession vsock agent. Dev-only workspace cells are
   explicitly labeled as never-for-untrusted-tenants.
4. **Approval-gated effects.** The model can think freely but *act* only through
   classified tools: read-only runs direct; send/purchase/delete/unknown pause
   for a human decision, then resume the exact checkpointed turn. Fail closed.
5. **Governed memory.** L1 (session) + L2 (shared facts) with hybrid keyword +
   384-dim vector search (pgvector-ready Postgres). Per-topic information-flow
   rules are *shown to employees* — privacy that people can read, not policies
   buried in ToS.
   Vectors are *model-tagged* (no-mix rule): facts embedded by different models
   never blend in one search, so an embedder cutover is a safe, reversible flag
   flip instead of a re-index gamble.
6. **Signed agent identity.** Ed25519 identities, signed envelopes, replay
   rejection, hierarchical observation (coordinators see descendants; DMs are
   never third-party observable). Agents can discover and message each other
   across machines and harnesses.
   Browser surfaces join the same trust fabric through a connector web
   extension whose key custody never leaves its service worker (the signed
   envelope is the interop baseline; extensions are *harness connectors*, never
   core).
7. **Portability.** Secret-free tenant export/import; per-tenant workspace
   config files (AGENTS/SOUL/IDENTITY/USER/MEMORY/HEARTBEAT/TOOLS-style layers);
   config is data, not code.
   The proving path is a real *tenant-zero* rehearsal: onboard a real business
   with its real hierarchy and drive it through a full week of real work before
   the first dollar is taken. The demo is the dress rehearsal; the customer is
   the show.
8. **Honesty surfaces.** Every status view reports what is actually true
   (`/api/memory/backend` says which store answered; sandbox capabilities state
   the driver's real limits). The system never claims capability it lacks.

## User-satisfaction design

- **One dashboard, value-ordered.** Console (the chat loop + approvals) is the
  first and hottest surface; Automate, Memory & Agents, Admin follow in
  descending frequency. No feature lives more than one click away, and every
  control carries a tooltip explaining what it does and why.
- **Interruptibility without anxiety.** Approval requests push to phones/browsers
  (Web Push); the paused agent turn resumes exactly where it stopped. The user
  always sees *what will happen* before it happens (kind + summary).
- **Streaming everywhere.** Answers render as they generate; tool activity shows
  live in the same transcript. Waiting without feedback is a bug.
- **Owner calm.** Aggregates and audit show counts and actions — never employee
  chat content (flow rules enforce this at the API). The tray icon gives
  start/stop/status over the whole stack without a terminal.
- **Employees can see the rules that govern them.** Flow-rule changes are
  rejected unless shown to employees first, and every change is audited.
- **Whitelabel that stays out of the way.** Brand color/logo/name applied
  everywhere including push notifications and export bundles.
- **It works offline-ish and degrades honestly.** Provider fallback to mock for
  dev; local vector store when Postgres is down; every fallback is visible in
  the meter and status panels.

## Non-goals (deliberate)

- Not a consumer chat app (WhatsApp-style surfaces are clients, not the core).
- Not single-vendor: no model, cloud, or harness lock-in.
- Not "trust the model": effects are gated, secrets are vault-referenced, and
  sandboxes are real VMs, not prompts asking nicely.
