# IronBeat — Handoff Log

## 2026-11-23 — Project seeded (leader lane: muse-wonder-1.0 in muse on BOBPC)

- Created by Robert's direct brief: IronBeat = whitelabel, model-agnostic agentic platform; initial goal is a competent muse.ai clone (backend, frontend, phone apps, VM agentic stack, sandbox, system-prompt layer) that any business can brand for itself and its staff.
- Seeded: README.md (product definition), PLAN.md (phases), ARCHITECTURE.md (components + Robert-confirm decisions), TODO.md, VERSION.md, .gitignore.
- GitHub repo + workspace submodule wiring done by leader lane in the same session (see workspace root commit).
- Next: Robert confirms stack/hosting/first-tenant; then P0 in a dedicated session.

## 2026-11-24 - P0/P1 build (Muse / muse-wonder-1.0)

Built the muse.ai-stack clone skeleton at Robert's kickoff: `backend/` (Node 22 zero-dep: tenant service, sessions/side chats, prompt stack, model gateway mock+OpenAI-compatible with fallback+metering, tool gateway with approval gates, L1/L2 memory, audit, heartbeat, sandbox contract disabled pending isolation-tech decision) and `frontend/` PWA (chat, side chats, tasks, approvals, tenant branding). 9 backend tests pass; smoke-boot verified. Bobbi's branded-app discussion doc is verbatim at `docs/BRANDED_APP_DISCUSSION.md` - her 4 flags applied (P5 PWA/Apple-4.3 wording, aicrm owner-console line, HyperNexus-in-front position, employee-private default now in session core + test). Four app decisions remain OPEN/Robert's. Next: P2 sandbox tech decision, then HyperNexus gateway integration (docs/STACK_CURATION.md).

## 2026-11-25 - Coordination check (Muse / muse-wonder-1.0, via Edge CDP 9222)

Re-verified from this checkout: v0.2.0 is the current build (9/9 backend tests pass again today), `HyperNexus/` is already a submodule @83a5582 (gitlink, not initialized — heavy repo, init on demand) under United Beats (`unitedbeats > shiftbeat > ironbeat > HyperNexus`). Read the muse.ai Bobbi sidechat (thread f4d3a268) via CDP: all four app decisions are now Robert-confirmed there, including the per-topic visible information-flow rules — recorded that as a P4 requirement in PLAN.md/TODO.md (it was not yet in this repo). Posted the same status back into that sidechat for coordination; no duplicate backend work started. Still Robert's call only: sandbox isolation tech, P2+ stack/hosting.

## 2026-11-25 - Scope clarified + stack locked (Robert via Muse)

Robert clarified: this folder is the backend agentic server stack (inference, memory, VM, prompt/config, connectors); web/PWA/apps/aicrm are API clients. Wrote `docs/SPEC.md` (backend scope, muse.ai-clone capability gap table vs current `backend/`, target architecture, B1-B5 build order) and locked his three calls in it + ARCHITECTURE.md/TODO.md: (1) runtime = TormentNexus Go kernel + Node tenant API (Hermes rejected as base — not a HyperNexus harness, 39/39 verified, undefined in-repo); (2) sandbox = full VM per user (`sandbox.js` now reports `tech: 'full-vm'`, still disabled pending B3; its test updated to the locked wording); (3) inference/memory = LiteLLM/Bifrost + Postgres/pgvector behind existing Gateway/Store interfaces. Asked Bobbi via CDP for the muse.ai feature inventory, any Hermes definition, and verification of the stack-curation file — reply pending at handoff. Tests 9/9.

## 2026-11-25 - Vellum "Official Muse Breakdown" folded in as unverified reference

Robert supplied https://www.vellum.ai/blog/official-muse-breakdown . It is a Vellum (competitor) marketing post, not a Meta source, and describes a consumer personal-agent surface (WhatsApp/shopping/Stripe Link) that may differ from the muse.ai coding platform cloned here — flagged as such in `docs/SPEC.md`, where its reusable patterns are mapped to B-phases: inner unprivileged isolation inside the full VM, one egress gatekeeper (HyperNexus/tool gateway = "Sentinel" role), surrogate credentials ("authd" pattern, model never sees raw secrets), tainted-egress approval trigger, accessibility-tree browser subagent, single-use virtual cards (tenant-confirm), milestone-only reporting. Its Muse weakness list (no self-host, single-model, closed memory) matches IronBeat's existing differentiators. Sent Bobbi a fact-check ask via CDP (confirm/deny Sentinel/authd/eBPF claims from inside muse.ai); no claim adopted as fact.

## 2026-11-25 - Primary source: "What's in a Muse?" (Rohan Adwankar, via HN 49658976)

Robert supplied the HN thread and the first-hand post (shell inside a Muse VM). It corroborates most Vellum claims and adds the real specifics, now the reference architecture in `docs/SPEC.md`: Cloud Hypervisor microVM + systemd-nspawn cell (hypervisor candidate for our full-VM lock), identityless pre-boot + LUKS2 "Reliable Volume" graft/replace rollouts, Sentinel MITM egress proxy with per-host allowlist + HITL + eBPF floor + fake-IP DNS, authd surrogate credentials, single Rust `hatch` harness (eager compaction, objective workers, subagent JSONL transcripts, Postgres checkpoints, `genai` multi-provider behind an inference socket), on-VM Postgres memory (pgvector MiniLM + tsvector hybrid, local reranker) — B2 refined to per-user in-VM Postgres, AGENTS/SOUL/IDENTITY/USER/MEMORY/HEARTBEAT/TOOLS-style config files, fail-closed channel-scoped skills manifest, privsep-CLI tools, leased browser VM with a11y-tree driving, and agent-served "spaces". Caveat kept in-doc: one alpha VM observed, reference not a Meta spec. Bobbi's replies to the lock messages were still pending ("Auditing document") at last CDP check.

