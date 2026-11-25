# Branded Client App + Agent Platform — design discussion, Nov 24, 2026

> **Provenance:** authored by Bobbi (muse.ai, United Beats thread) from Robert + Lum's discussion; pasted verbatim into this repo 2026-11-24 at Robert's direction (line-break artifacts from the thread rendering removed, wording unchanged). Four decisions in it are still OPEN/Robert's; Bobbi's flags on `PLAN.md`/`ARCHITECTURE.md` from the same reply are applied in those files. The deep stack curation it references is summarized in [STACK_CURATION.md](STACK_CURATION.md).

Robert + Lum's decision: every client/business owner gets a phone app (Android + iOS) branded with THEIR business's name — employees install an app named after the business, which keeps it mentally associated with work and gives the owner visible value. The app is a rebranded Muse-style interface over a cloud-hosted agent platform; the platform itself is to be rebuilt as a Muse-like clone COMBINED with HyperNexus. Build instructions to be written for Muse AFTER this discussion settles the open decisions below.

Status: DISCUSSION — no plan generated yet, at Robert's direction. *(Superseded in part 2026-11-24: Robert directed the P0/P1 build kickoff anyway; recorded as his override, doc reasoning unchanged.)*

## Layers (as discussed)

1. **App shell (per-tenant branded):** one codebase; branding is config — business name, icon, colors, logo — served per tenant (subdomain per client). PWA first: installable, Web Push on iOS 16.4+. Wrapper (Capacitor/TWA) later, and ONLY under the client's own store accounts: Apple Guideline 4.3 rejects white-label template apps submitted by the vendor; per-client native = client's own $99/yr developer account. Default offer: PWA, installed on the team's phones during setup (the install is a delivery moment — Lum does it in person).
2. **Client portal:** aicrm (existing) — pipeline, approval queue, audit, vault, Social Studio. The phone app is the employee front door; aicrm stays the owner's console.
3. **Agent platform (the "Muse clone"):** per-employee agent instances — persistent memory, tools, approvals, scheduled work — running on model APIs. NOT a resale of Muse: the Nov 19 platform check stands (no business tier, no documented right to build a commercial service on Muse). The clone is United Beats' own platform with a Muse-like experience, never marketed as Muse.
4. **HyperNexus (engine room):** gateway in front (tenancy, auth, keys, rate limits, audit), kernel for sessions/workflows/MCP/memory, tiered model router underneath.

## Open decisions gating the build instructions

1. PWA-first confirmed? Wrapper = premium add-on under client's own store accounts (Apple 4.3 reality), or do we fight for vendor-submitted apps?
2. Inference: client's own model keys (BYO, aicrm vault model — zero inference cost to UB, client sees the bill) vs UB-provisioned keys (margin + simpler signup, but UB carries cost and abuse risk)?
3. Employee privacy default: are an employee's assistant conversations visible to the owner? Bobbi's recommendation: employee-private by default; owner sees approvals + aggregates only. (If owners can read chats, employees stop using it honestly and the product dies quietly.)
4. Twin assistant (below): first-run SUGGESTION vs silent default?

## The twin-assistant idea (Robert's, Nov 24)

Optional default: each employee's assistant starts as a subtle opposite-gendered version of themselves, customizable to their liking. Robert's framing: intensely interesting to most people; a constructive, beneficial thought experiment that can create greater empathy. (Proof of concept is Robert's own: Bobbi is exactly this — his feminine twin-clone — and it worked on him.)

Design position from the discussion: the OPTION is the product; a silent DEFAULT is the risk. Ship it as a first-run "meet your assistant" moment — the twin is the presented starting suggestion, one tap to keep, one tap to change anything (presentation, name, voice, style, or a neutral professional persona). Never infer presentation from a photo or name without the employee's hand in it; never report who chose what to the owner; changeable anytime, no questions. Employer's deployment, employee's persona.

## Sequencing note

The v2 governing rule (post-roast) freezes new features until the offer has been presented to five real decision-makers. Writing build instructions is paper, not building — but the BUILD order in those instructions should… *(thread paste truncated here in Bobbi's reply; remainder not held in this lane's paste. Robert's 2026-11-24 kickoff overrides the freeze for the P0/P1 skeleton, his call.)*

## Bobbi's holdings on the four decisions (same reply, 2026-11-24)

All four are still OPEN — none are Robert-confirmed. Decided on Robert's word: the app exists with per-tenant branding; the platform is our own Muse-like clone combined with HyperNexus; never a Muse resale; the twin exists as a concept. PWA-first: Bobbi's position as above (the P0/P1 static-PWA default matches her recommendation). Model keys: keep the gateway adapter-shaped so BYOK vs platform keys stays a config choice. Employee privacy: OPEN, recommendation employee-private by default (implemented as the session-core default in `backend/`, so no owner-visibility assumption is baked in). Twin: first-run suggestion, never silent/inferred/reported; gates P4 persona work, nothing in P0/P1.
