# AngelAgent

**The agentic workspace behind United Core.** AngelAgent is a multi-tenant agent
platform for businesses: a chat console with human approval gates, scheduled
automations, sandbox machines, shared memory, signed agent-to-agent messaging,
and a multi-model council — sold as **ALPHA** software, live at
[unitedbeats.net](https://unitedbeats.net).

- **Repo:** `UnitedBeatsLLC/AngelAgent`
- **Company:** United Beats LLC — public display name **United Beats Technology Company**
- **License:** AGPL-3.0 (see `LICENSE`)
- **Status:** Live and in active development. External revenue is $0 to date; the
  first external sale is still owed. Claims in this README match the verified
  live state as of **2026-12-29**.

## Pricing (canon)

- **$1 trial per team** — 14 days, up to 5 seats, $1 charged at trial start.
- Then **$50 per seat / month** or **$500 per seat / year**. Cancel anytime.
- The plan picker defaults to 1 seat.

## What works today (verified live)

- **Console** — streaming chat with sessions and side chats, file and image
  attachments (stored per-tenant; text files are folded into the conversation),
  scroll-physics tuned reading, three skins (Obsidian Prism default).
- **Approvals** — agent actions that need a human (sends, spawns, automations)
  queue for explicit approval; nothing consequential fires silently.
- **Automate** — scheduled tasks and proactive check-ins per tenant.
- **Memory & agents** — shared long-term memory, subagent spawning, council
  mode (multiple models answer, one synthesis), signed agent-to-agent messages.
- **Identity** — email magic-link sign-in; sessions are pinned to their tenant
  (cross-tenant access is denied by design and covered by tests).
- **Billing** — Stripe checkout for the trial and both plans; webhook-driven
  provisioning.

## Inference

Per-tenant provider configuration. Current production routing (all tenants):
**MiMo `mimo-v2.6-pro` primary** (direct, OpenAI-compatible), **Cohere
`command-a` fallback** via the Bifrost gateway. ProxyGW was retired on
2026-12-29 and is not part of the stack. The Meta/dev.meta.ai route was also
retired on 2026-12-29 (it never left billing-setup state).

## Honest limits

- Image attachments are stored and shown, but are **not yet passed to the
  model** as vision input (text attachments are). Vision pass-through is on
  the roadmap.
- No published reproducible performance benchmark exists yet.
- There has been **no independent third-party security assessment**; tenant
  isolation is enforced in code and covered by the in-repo test suite.

## Development

```bash
node tools/verify.mjs backend   # full backend + frontend test suites
```

The frontend is dependency-free vanilla JS/HTML/CSS in `frontend/`; the
backend is Node in `backend/src/`. Production deploys from this repo to
`/var/www/angelagent` on the United Beats server.

## Relationship to the other projects

- **United Core** is the business name for the service this repo implements;
  AngelAgent is the technology/repo name. Same product, two layers.
- **HyperNexus** (github.com/HyperNexusLLC/HyperNexus) is the sibling MCP
  control plane — registry, hosted MCP servers, observation — that AngelAgent
  tenants can draw tools from.
