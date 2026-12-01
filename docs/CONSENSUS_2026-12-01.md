# Three-Model Consensus — AngelAgent State & Direction (2026-12-01)

> Orchestrated by the AngelAgent lane (mimo-v2.6-pro/pi) via Edge CDP 9222 at
> Robert's instruction: independent positions from Bobbi (muse.ai sidechat),
> Google Gemini, and ChatGPT, followed by a debate round and coordinator pass.
> **Status: unanimous 3-of-3 on every substantive item.** Gemini's final-text
> ratification is pending its 6:40 PM rate-limit reset (its independent leg
> already holds every substance item). Nothing is adopted until Robert rules.

## The three independent positions (compressed)

| | Bobbi (Muse) | Gemini | ChatGPT |
|---|---|---|---|
| Verdict | "Impressive breadth, inverted sequence — in a white-label product, authorization IS the product" | "Healthy output, real architectural drift" | "Architecturally healthy but becoming an integration laboratory, not a product" |
| Order | Isolation → interop → Fix 3 + demo surface → selective parity → assembly last | Isolation + gates → interop → assembly → parity → polish | Interop → gates → Fix 3 → one tenant workflow → parity *(reversed to isolation-first in debate)* |
| Blind spot | Cross-tenant leak through a "finished" surface = company-ending for white-label SMB | False confidence from green tests while cross-tenant/failure boundaries are unproven | Proving interoperability without proving independent security (correlated assumptions) |
| Unique addition | Tenant-zero dogfood week (United Beats on the platform) | Boundary matrix; fault-injection/quota tests; PII boundary tests | Adversarial cross-implementation tests; capability freeze; hard deadline + binary acceptance |

## Debate deltas and resolutions

1. **Ordering (interop-first vs isolation-first):** resolved — ChatGPT
   reversed outright ("isolation-first, unequivocally"). Final shape:
   **interoperability work is diagnostic and may proceed in parallel, but
   isolation is the ship-gate** — nothing cross-tenant ships or opens beyond
   test until isolation is proven. (Bobbi conceded work-start; kept the gate.)
2. **Negative tests:** Bobbi's within-implementation tests superseded by
   ChatGPT's adversarial cross-implementation design (one side actively abuses
   the other's trust model) + Gemini's fault/PII additions. All adopted.
3. **Vertical milestone:** ChatGPT's one-workflow milestone and Bobbi's
   tenant-zero dogfood merged into **United Beats Tenant-Zero Production
   Proof** (7-day soak with a binary acceptance run first).
4. **Time-tags / discretion files:** deferred to the parity phase (3-way).

## Consensus text (3/3 substance)

1. **Capability freeze.** No new surfaces until gates + proof are done.
2. **Deliverable 0:** source-of-truth boundary matrix on paper.
   ✅ DONE tonight: `docs/BOUNDARIES.md`.
3. **Isolation hardening (ship-gate):** v0.9.0 cross-tenant isolation flaws
   closed; coordinator admission enforced; flow-rule enforcement in `send()`
   with visible rejection — proven by negative tests on both implementations.
   ✅ Gate mechanisms DONE tonight: admission token (G1), tenant scoping (G2),
   flow-rule visible rejection (G3) in `messaging.js` + "messaging gates"
   test (65/65).
4. **Interop proof:** one real signed message each direction, AngelAgent ↔
   HyperNexus kernel bus, plus **adversarial cross-implementation tests** —
   the flagship being ChatGPT's Cross-Tenant Signed-Message Confused-Deputy
   Attack: a tenant with a valid key attempting to claim coordinator authority
   for another tenant and read its observations through direct, channel, and
   bridge paths. Expected: every unauthorized op rejected; no metadata or
   payload returned; audit identifies the rejection; A-to-A keeps working.
   **Rule: a valid signature must never substitute for authorization.**
5. **Fault-injection + PII/retention boundary tests** (Gemini's additions —
   acceptance criteria, not documentation): VM pause/rollback mid-tool-call,
   router timeouts, Postgres degradation, restart recovery, noisy-neighbor
   quotas, and proof that chat payloads never cross observation/aggregate
   boundaries. Tracked in `docs/BOUNDARIES.md`.
6. **Fix 3 (observation writer) + observation reliability** before any
   dashboard work. Sampling disposition is Robert's.
7. **United Beats Tenant-Zero Production Proof** (days 8–14): provisioning →
   agent in its VM → memory → cross-component messaging → tool + flow-rule
   enforcement → rollback/recovery → audit. **Binary acceptance:** 7
   consecutive days with zero cross-tenant exposure, zero unauthorized tool
   execution, zero unrecoverable data loss, documented fault-injection
   recovery, full authorized-identity traceability. Any security failure
   resets the clock.
8. **Deferred:** Hermes persona-layer via hyperharness (earns its place
   later), harness submodules, time-tags, discretion files, staff index,
   prompt-download, UI polish.
9. **The merged blind spot:** *unproven boundaries wearing green tests* —
   cross-tenant, cross-process, and failure-mode paths untested; two
   implementations sharing one unexamined trust assumption; and three
   projects building infrastructure for each other with no customer-facing
   deployment at the end. The vertical proof has a hard deadline precisely
   for this reason.

## Robert rules (paper, once) vs lanes execute

**Robert rules:** Gate 1 registry-admission policy + who may claim
coordinator; observation sampling disposition; whether the A2A bridge opens
beyond test after gates pass; PWA/Core Console integration scope.

**Lanes execute now:** boundary matrix (done), isolation hardening + negative
/fault/PII test suites (mechanisms done, adversarial suite next), interop
proof (next), Fix 3 implementation, tenant-zero vertical workflow.

## Raw material

- Independent legs + debate: muse.ai AngelAgent sidechat (Bobbi), Gemini
  thread "AngelAgent Project State and Consensus Plan" (/app/3b8d676e), the
  fleet ChatGPT debate thread (/c/6b0f3a25).
- Bobbi coordinator pass + consensus draft: sidechat 2026-12-01 (~4:30 PM).
- ChatGPT debate response (isolation-first reversal + adversarial design +
  acceptance test): same ChatGPT thread, immediately after.
