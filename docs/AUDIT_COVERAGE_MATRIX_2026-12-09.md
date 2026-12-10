# Dual-Agent E2E Audit — Consolidated Report (2026-12-09)

Target: `https://unitedbeats.net` · Local: Edge 158 CDP `:9222` (primary — the
default-profile debug-port wall-note is STALE for this build) · Remote: Muse.ai
internal browser via the project thread (`Chat — Bobbi`, 8f3e8782 — thread
context confirmed before dispatch; the thread is shared with the aicrm lane).

Local evidence: `tools/qa-audit/out/audit-1796859497185.json` (52 wire
responses, 18 page events) · Muse evidence limit: its browser exposes no raw
console/network log — error sections quote UI-visible text only (its own
stated contract; no invented log lines accepted).

## 1. Coverage Matrix

| Route / view | Local Edge CDP | Muse internal browser |
| --- | --- | --- |
| `/` (SPA shell) | PASS | PASS (renders signed-out) |
| `/?view=signup` | PASS | PASS |
| `/?view=console` | PASS | PASS (server-backed actions = gate gap) |
| `/?view=automate` | PASS | PASS (server-backed actions = gate gap) |
| `/?view=memory` | PASS | PASS (server-backed actions = gate gap) |
| `/?view=admin` | PASS | PASS (server-backed actions = gate gap) |
| `/spaces/:id` | PASS (404-after-delete pinned) | WARN — see F7 correction |
| `/robots.txt` + `/sitemap.xml` | PASS (3/3) | n/a (machine) |
| Forms (4 surfaces) + tool gate | PASS (24/24 + 23/23) | gate gap signed-out |

## 2. Console & Runtime Errors (deduplicated)

Local raw telemetry: 0 console errors/warnings, 0 uncaught, 0 browser-log
entries. Muse: not capturable in its environment (stated honestly); visible
gate text quoted exactly ("You're signed out...").

## 3. Network / API / Cloud Failures

Local: 0 failed requests, 0 4xx/5xx across 52 responses. Server-side suites:
137/137 green. Muse: not observable in its environment (stated).

## 4. Functional / UX Defects (findings register)

- **F1 [FIXED v0.44.40] — tenant param dropped on view switch**: the ?view=
  URL sync (v0.44.28) replaced the whole query string (Muse: "navigating from
  ?tenant=demo to Admin lands on ?view=admin with the param gone"). Fixed to
  mutate only the view key; LIVE-PROVEN on production (`?tenant=demo` survives
  switches).
- **F2 [FIXED v0.44.40] — Approvals URL/view disagreement**: the Approvals
  jump lands console but left the URL on the previous view. Now syncs (the
  highlight exception remains by design).
- **F3 [FIXED v0.44.40] — gateway-token copy drift**: three path wordings for
  one setting ("Config → Gateway token" vs the real "Admin → Config →…").
  Unified across 5 sites.
- **F4 [FILED, root cause found] — signed-out silent no-ops**: ~17 controls
  (New chat, Checkpoints, Create sandbox, Add task/objective, Publish space,
  Add fact, Create tenant, Save brand/persona/roles, push actions…) return
  early WITHOUT the gate banner, while other forms validate visibly. Root
  cause: per-handler pre-gate early-returns (unauthedGate itself banners fine
  on non-quiet calls). Fix shape: route those early-returns through the same
  visible-feedback path.
- **F5 [FILED] — Role Remove persists local draft instantly**: no Save, no
  confirmation; row gone across reloads/tabs. Breaks the fill-then-Save model.
- **F6 [FILED] — enhanced-features toggle desyncs across tabs** (no
  storage-event sync observed).
- **F7 [FILED + CORRECTED] — org-id auto-fill silently strips invalid
  characters** instead of flagging them. Separately, Muse saw "no links to any
  spaces" — CORRECTED: spaces ARE linked (`frontend/app.js:loadSpaces` renders
  `/spaces/:id` anchors); that observation was a signed-out load gap, not a
  defect.
- **F8 [FILED, unresolved cause] — first-visit-only buttons**: "View health
  status" + "Open admin" appeared on first visit then never again. Their
  labels exist NOWHERE in the current source (4-pattern grep) — possible
  stale-SW first paint or dynamic render; needs a first-visit reproduction.
- **F9 [FILED] — key-custody intro lines overlap/collide at 1920×1000**.
- Consistency: six-area nav + gate behavior match Dec 7–8 sweeps; gate wording
  now "signed out". Dec 7 QA-tenant debt unchanged (3 tenants, owner purge).

## 5. Prioritized Fix Plan

- **P1 F1/F2/F3 — FIXED + deployed (v0.44.40)**, live-proven.
- **P1 F4 — filed**: wire visible feedback into the pre-gate early-returns.
- **P2 F5–F9 — filed** with root-cause notes in TODO.md.
- **P2 probe-side**: prod-audit view-segment snapshot timing (signup segment
  sampled pre-settle; focused re-check proved correct end state).
