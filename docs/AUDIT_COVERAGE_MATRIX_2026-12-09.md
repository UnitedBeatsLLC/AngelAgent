# Dual-Agent E2E Audit — Coverage Matrix (2026-12-09)

Target: `https://unitedbeats.net` · Local: Edge 158 CDP `:9222` (primary — the
default-profile debug-port wall-note is STALE for this build; prod-audit
confirmed `:9222 primary used: yes`, no rig fallback) · Remote: Muse.ai
internal browser via the project thread (`Chat — Bobbi`, thread 8f3e8782 —
confirmed by thread-context read before dispatch, per the directive).

Local evidence: `tools/qa-audit/out/audit-1796859497185.json` (52 wire
responses, 18 page events) + focused CDP re-checks below.

## 1. Coverage Matrix

| Route / view | Local Edge CDP | Muse internal browser |
| --- | --- | --- |
| `/` (SPA shell) | PASS — renders, no skeletons, no broken images | in crawl |
| `/?view=signup` | PASS — view switches (focused re-check; see note A) | in crawl |
| `/?view=console` | PASS | in crawl |
| `/?view=automate` | PASS | in crawl |
| `/?view=memory` | PASS | in crawl |
| `/?view=admin` | PASS | in crawl |
| `/spaces/:id` (public page) | PASS — 404-after-delete contract pinned (crud-success S2e) | in crawl |
| `/robots.txt` + `/sitemap.xml` | PASS — 200, 6 locs (static-crawl-routes 3/3) | n/a (machine) |
| Interactive forms (4 surfaces) | PASS — full CRUD round trips (form-mutate 24/24, crud-success 24/24) | in crawl |
| Tool gate + catalog | PASS — tool-invoke 23/23 | n/a (server-side) |

Note A: prod-audit's per-segment snapshot labelled the signup segment
`activeView:"console"` — sampled before the click settled. Focused CDP
re-check proves the switch works end state (`view-signup` visible +
`?view=signup` URL sync). Probe-side sampling nit, not a product defect.

## 2. Console & Runtime Errors (deduplicated)

- Local (raw CDP telemetry): **0** console errors/warnings/asserts, **0**
  uncaught exceptions, **0** browser-log (CSP/CORS/security/worker) entries.
- Muse (evidence limit stated by the agent): its internal browser exposes no
  raw console/network log — it reports only UI-visible error text. Any
  Muse-side section-2 items will therefore be a SUBSET of local telemetry;
  no invented log lines accepted in cross-verification.

## 3. Network / API / Cloud Failures

- Local: **0** failed requests, **0** HTTP 4xx/5xx across 52 responses.
- Server-side contracts pinned by probe suites this cycle: tool-gate
  (23/23), five-surface CRUD + cleanup ledger (24/24), crawl routes (3/3),
  agent/channel delete contracts (5/5) — 137/137 suite green.

## 4. Functional / UX Defects Found

- None new from the local sweep.
- **Filed (from Muse's crawl, verifiable):** three orphan QA tenants from the
  Dec 7 audits still exist in production — `qa-audit-test`,
  `qa-audit-test-org`, `qa-audit-test-org2` — needing a gateway-token purge.
  Cleanup is deliberately NOT autonomous here: production tenant teardown is
  destructive and credential-bearing; surfaced to the owner instead (the
  R-3 teardown route exists with its confirm-exact-match guard when the call
  is made).

## 5. Prioritized Fix Plan

- **P2** — prod-audit view-segment `activeView` snapshot timing (probe-side):
  sample after the click settles (one `await`), so segment labels match the
  focused re-check truth. Files: `tools/qa-audit/prod-audit.mjs`.
- **P2** — production QA-tenant purge (needs owner call): three named tenants
  above; use the R-3 teardown with the gateway token from the host.
- **P0/P1** — none. The site's routes, forms, tool gate and cloud CRUD all
  pass with zero runtime errors locally.

Muse column completes when its crawl finishes; cross-verification runs
against section 2's telemetry ceiling (subset rule above).