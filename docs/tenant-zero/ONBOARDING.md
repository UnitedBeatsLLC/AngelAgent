# Tenant-Zero Self-Service Onboarding Runbook

Version 0.1 — 2026-12-05. Operator-facing: the path from "I saw the live demo"
to "my team is onboarded" without the founder's shell. **R-1 (self-serve
signup) is not built** — this runbook is the manual bridge until it is.

**Pre-provisioning checklist (3 checks, all from here):**

1. Stripe mode: the checkout env var mode and the webhook's *registered*
   endpoint must agree. A test-mode key on a live-mode webhook (or the
   reverse) is a silent revenue bug — the charge succeeds and events never
   arrive. *(Embedded per audit v3.)*
2. `.env` hygiene: grep for `changed|example|undefined|todo` in the env file —
   rejects the "old value" documented footgun and ships the missing
   `SYNC_AUTH_TOKEN` at the same time. *(Embedded per audit v3.)*
3. Heartbeat pre-warm: a fresh bridge gets no traffic until its first dispatch,
   so the publish heartbeat silently fails until then. **Automated at provision
   (v0.43.16)**: every provision runs a self-closing two-leg pre-warm — a
   signed `[QA]` warm dispatch (first real traffic) plus an expected
   reject-notice (Gate-3 visible rejection + `message.rejected` audit), with
   the throwaway channel deleted afterwards. The provision response reports
   the outcome. *(No longer a manual step.)*

**The path (3 runbook items):**

1. `POST /api/tenants/provision` with the tenant's hierarchy + identities
   (current-only, as rehearsed — gap R-5 below). **Private keys are returned
   once; store them in the envelope; lose-it-lose-it is the design.**
2. Provision the work accounts per the §12.3 brief (Yvonne/Frank span intake +
   billing + scheduling) and **hand over the account-invitation emails with the
   passkeys already registered** — every sanctioned automation needs its
   work-account session via `POST /api/session`.
3. Configure: import a starting flow-rule set **then tailor it with the
   tenant** (their vocab: their stages, statuses, roles).

## Customer-#2 readiness matrix (re-checked 2026-12-07, production)

| Runbook item | Status | Evidence |
| --- | --- | --- |
| Pre-flight 1 — Stripe mode agreement | OPERATOR-SIDE | Stripe dashboard owns it; cannot verify from the box |
| Pre-flight 2 — env hygiene | **PASS** | `/etc/angelagent.env` (real path) — zero `changed\|example\|undefined\|todo` hits |
| Pre-flight 3 — heartbeat pre-warm | **LIVE** | automated at provision (v0.43.16): two-leg self-closing pre-warm, outcome in the response |
| Path 1 — provision | **LIVE** (R-1) | open signup 201 + validation rails; QA tenant create/teardown loop proven |
| Path 2 — work accounts (§12.3) | DEFERRED (R-5) | `POST /api/session` never existed (runbook fixed); `POST /api/sessions` is the chat route |
| Path 3 — flow rules | **LIVE** | rehearsed export/import (7-rule bundle, 13.4KB) |
| Key custody | **LIVE** (R-4) | signup capture + Admin custody panel + export/import; no-server-call guard pinned |
| Teardown | **LIVE** (R-3) | rails 400/404/409 + audit survival; tenantOf heal = clean 404s everywhere |

**Verdict:** the customer-#2 path (signup → provision → custody → flow rules) is
live end-to-end. R-2 (silent disconnects), R-5 (§12.3 work accounts) and R-6
(stakeholder import) are post-customer-#1 and do not block onboarding.

## Rehearsal results (2026-12-05/06, full write-up in REHEARSAL.md)

- **Leg 1 — provision (PASS):** `POST /api/tenants/provision` on
  `https://unitedbeats.net` → **201 in ~1.5s**, ~10 layers, identities
  generated, keys returned once (redacted), boundary enforced (`400
  hierarchy.layers[9].id: required` on a bad copy). `regenerateKeys`/`disable`
  work.
- **Leg 2 — render (PASS):** the workspace renders the provisioned tenant
  (New Tenant + owners visible; Approvals gate — badge on the door, by design).
- **Leg 3 — complex-seed pipeline (PASS 2026-12-06):** the full Summit Realty
  demo-kit seed (7 layers incl. contractor-lane w/ `expires` + 7 flow rules)
  provisioned as `[QA-AUDIT-TEST] Summit Realty Rehearsal` → 201 in 362ms,
  read-path round-trips (tenant 200 / rules 200 / 7 rules), **export 200 with
  flow rules** (13.4KB bundle).
- **Gaps (not defects):** R-1 self-serve signup, R-2 disconnect-key warnings
  (disconnections are SILENT), R-3 no tenant teardown route, R-4 no agent-key
  capture UI, R-5 no service-account-address capture field (per the §12.3
  brief), R-6 no existing-stakeholder-import step. All are v0.4.x-appropriate;
  R-1/R-3/R-4 should be fixed before customer #2 (see TODO.md).

## Teardown note (until R-3 exists)

There is no `POST /api/tenants/teardown` route. Test/rehearsal tenants live
until one is built; keep every artifact `[QA-AUDIT-TEST]`-labeled so cleanup is
a single registry delete when the route lands.
