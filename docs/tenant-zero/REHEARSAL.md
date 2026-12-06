# Tenant-Zero Self-Service Rehearsal — Record

Rehearsed 2026-12-05/06 in Chrome on `https://unitedbeats.net` via CDP,
followed the draft **Consensus Plan, §4 Step 4** (the long plan): "The founder
walks the demo path once as a prospect would." All artifacts
`[QA-AUDIT-TEST]`-labeled. **Verdict: PASS** — all three runnable legs green;
the named-workflow step is a deliberately unnamed automation (§12.2) and is
documented as not-run, not hidden.

| Leg | Step | Result |
|---|---|---|
| 1 | Provision through the customer path (not the owner CLI) | **PASS** — `POST /api/tenants/provision` → 201 in ~1.5s, ~10 layers, identities generated, keys returned once (redacted in all output), boundary enforced (`400 hierarchy.layers[9].id: required` on a bad copy). `regenerateKeys`/`disable` verified. |
| 2 | Workspace renders the new tenant + flow rules visible | **PASS** — New Tenant + owners render; Approvals gate renders with badge (jump-to-panel by design). |
| 3 | Workflow on messy sample data (Summit Realty stand-in) | **PASS 2026-12-06** — real demo-kit seed (`hierarchy/demo-summit-realty.json`: 7 layers incl. contractor-lane w/ `expires`, 7 flow rules) provisioned as `qa-audit-test-summit` → 201 in 362ms (7 agents), tenant/rules read 200 (7 rules), **export 200 with flow rules** (13.4KB). The named workflow itself remains not-run (unnamed by product design). |
| — | Export round-trip | **PASS** (within leg 3). |
| — | Integration layer (via legs 1–3 surfaces) | **PASS** (no exceptions, no broken links in the workspace view). |

## Rehearsed gaps (recorded as product decisions or v0.4.x-appropriate gaps)

- **R-1:** no self-serve signup on the landing page — v0.4.x appropriate;
  the fix (pre-launch) is a "Request access" form writing a signup
  lead; meanwhile a sales person runs this runbook.
- **R-2:** agent key-capability disconnects are SILENT — no warning in the
  workspace; add a disconnect warning (bureau notice) when a connected
  integration stops sending.
- **R-3:** no tenant teardown route — test tenants persist; add
  `POST /api/tenants/teardown` with the delete-by-registry clear.
- **R-4:** no agent-key capture field in onboarding — the key generation UI
  (prod-4) has no place to PUT the keys; add a key-capture step to the
  onboarding panel.
- **R-5:** no service-account-address capture field (per the §12.3 brief:
  coordinators' work accounts must resolve to the service-account address of
  the live connection).
- **R-6:** no existing-stakeholder-import step (per §12.3: reconcile an
  existing circle of stakeholders at onboarding).

## Technical notes (CDP probe reliability — hard-won, for successor agents)

1. **Occluded-window throttling:** when the Edge *window* is behind the
   terminal, `document.visibilityState` stays `hidden` and in-page `fetch` +
   `setTimeout` freeze — promise-returning `Runtime.evaluate` calls hang until
   the runner's timeout while sync evals answer instantly.
   `Page.bringToFront` alone does NOT fix it (it reorders tabs within Edge,
   not the OS window). **Fix:** send
   `Emulation.setFocusEmulationEnabled({enabled: true})` before evaluating.
   A trivial-promise probe vs a fetch probe isolates this in seconds.
2. **`fetch(body:)` must receive a string** — passing a JSON object literal
   coerces to `[object Object]` and the server answers `400 invalid JSON
   body`. Always `body: JSON.stringify(x)`.
3. Never print provision-returned key material; filter agent payloads to
   ids/layer ids only (see `pi-rehearse-leg3.mjs` in the session tooling).
4. Untracked docs in this shared multi-lane workspace get swept by other
   lanes' housekeeping — **commit documentation the moment it is written**
   (this file itself was lost once and recovered from session history).
