# docs/ai/testing — testing documentation

Template for feature-specific testing docs. Copy this file's structure into
per-feature docs (`<FEATURE>_TESTING.md`) as they appear.

## Structure per feature testing doc

1. **Scope** — what surface the feature exposes (endpoints, UI, env switches).
2. **Test map** — which automated tests cover it (file + test name), and the
   acceptance bar they enforce.
3. **Live verification** — commands/checks run against a real stack, with the
   date and result.
4. **Known gaps** — what is NOT covered and why.

## Suite status (record of coverage results)

- **Suite:** `npm --prefix backend test` — **57/57 green** (2026-12-01,
  `node tools/verify.mjs backend` asserts full TAP counts: `VERIFY OK`).
- **Run matrix:** host Postgres transport (stub psql), guest/VM transport
  (stub agent), stub kernel, stub push, SSE, SSO HS256/RS256, CORS preflight.
- **Live-verified this era** (manual, in HANDOFF.md details): kernel tool loop
  with approvals, multi-model council, sandbox VM lifecycle incl. RAM-state
  rollback, per-VM Postgres memory (`postgres-in-vm`), consolidated dashboard
  driven through a real browser (agent-browser, zero console errors).
- **Known gaps:** no browser E2E automation in CI (manual agent-browser runs
  only); no load/soak tests; one transient suite flake observed during heavy
  VM/relay teardown on 2026-12-01 (did not recur in 4 subsequent runs — if a
  random failure appears under teardown churn, re-run before believing it).
- **2026-12-09 (CRUD verification engine):** `node tools/verify.mjs backend` —
  **117/117 backend + 122/122 total** green. New coverage:
  `pgvector-composition.test.js` C-PV5/C-PV6 (mirror-delete SQL receipt +
  read-repair of stale mirror rows + fail-soft under mirror outage) and
  `memory-role-visibility.test.js` R-V1..R-V4 (role wildcard semantics,
  explicit-role filtering, export completeness, delete id round-trip). CDP
  CRUD round trip: `tools/qa-audit/crud-probe.mjs` 9/9 (create → render →
  delete via the bound affordance → id round-trip → absent from
  list/server/search). Gap: the probe runs throwaway profiles + fresh temp
  stores only; the demo-seeded 'company' fact is deliberately left alive (the
  gone-check scopes to the probe's own fact, never the store's emptiness).

## Related

- `PARITY.md` — muse.ai capability parity table (A6 of the subagent plan).
- `../../HANDOFF.md` — per-session live-verification records.
- `../../VERSION.md` — per-release test counts.
