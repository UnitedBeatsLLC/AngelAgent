# Interface Test Plan — CDP × muse.ai full-coverage verification

> **Directive (Robert, 2026-12-09):** use CDP and work closely with muse.ai to
> test **all functionality and all features of all interfaces**. This is the
> verification engine for the parity doctrine (docs/UI_PARITY_SYSTEM.md):
> every customer-facing surface must be provably identical to the reference
> product by default, with our beyond-parity functionality kept, developed
> continuously, and hidden behind the mode switch until flipped.

## 1. Surfaces in scope (the inventory "all interfaces" means)

| Surface | Where | Notes |
|---|---|---|
| Web app — `view-console` | frontend/index.html | main agent/chat console |
| Web app — `view-memory` | frontend/index.html | memory search / facts |
| Web app — `view-automate` | frontend/index.html | flow rules / automation |
| Web app — `view-admin` | frontend/index.html | admin console (tenants, stakeholders) |
| Web app — `view-signup` | frontend/index.html | self-serve signup + auth flows |
| PWA / web client | manifest.webmanifest, sw.js | installable client shell |
| Mobile (wrapper or native) | BRANDED_APP_DISCUSSION.md | parity layer must carry over |
| Whitelabel branded pages | docs/tenant-zero/, tenant `ui.mode` | parity-only is the safe tenant default |
| Connector extension UI | connectors/extension/ | popup/pairing surfaces |
| **muse.ai (reference + partner)** | live product, via tools/cdp.mjs | the parity benchmark AND the collaborating tester |

Every surface is tested in **both UI modes** (`?ui=parity` default and
`?ui=enhanced`) and in both auth states where applicable. Parity mode must
never leak `enhanced-only` elements; enhanced mode must show everything.

## 2. Test classes (what "all functionality and all features" means)

1. **Functional sweep** — every control does what it claims: navigation,
   forms, CRUD, search, upload, toggles, keyboard paths. Fail = control dead,
   wrong result, or console error.
2. **Error-path sweep** — invalid input, auth failures, empty states,
   network failure simulation (CDP offline), reload-mid-flow.
3. **Visual parity sweep** — element-by-element comparison against the
   reference product (muse.ai first; other competitors per the matrix):
   meaning, purpose, appearance, description, function.
4. **Mode-gate sweep** — `enhanced-only` elements hidden in parity (computed
   style check, not just attribute presence); mode survives reload; URL >
   localStorage > tenant precedence honored.
5. **Cross-surface consistency** — the same element behaves the same wherever
   it appears (web, PWA, branded page).

## 3. Engines (what runs this)

| Tool | Role |
|---|---|
| `tools/cdp.mjs` | attach to the Edge automation browser (127.0.0.1:9222); `eval`/`post`/`clickEl` |
| `tools/qa-rig/run-rig.mjs` | throwaway-profile end-to-end chains (extension, pairing, injection) |
| `tools/muse-peek.mjs` | read-only muse.ai thread context before any dispatch |
| `tools/qa-audit/prod-audit.mjs`, `api-sweep.mjs` | production/API baselines |
| **`tools/qa-audit/ui-sweep.mjs` (to build)** | the per-view × per-mode functional + mode-gate sweep, producing a coverage matrix |

## 4. Working closely with muse.ai (two roles)

1. **Reference product** — muse.ai is the named parity benchmark
   (UI_PARITY_SYSTEM.md §1). Systematically inventory its interface elements:
   for each: meaning, purpose, appearance, description, function. Rows feed
   `docs/UI_PARITY_MATRIX.md` (to create; element level — distinct from
   REFERENCE-REALITY-MATRIX.md which tracks backend architecture).
2. **Collaborating tester** — drive the Muse tab through the connector /
   `cdp.mjs post()` (trusted input chain: real click → Input.insertText →
   Send click) for comparative reviews: side-by-side screenshots, element
   queries, UX judgments on layout variants. `muse-peek.mjs` confirms thread
   context BEFORE every dispatch (never pollute an unrelated thread).

**Blockers for the muse.ai leg** (user action): the Muse tab must be logged
in, and the connector needs the "allow site access" click. Until then the
sweep of OUR surfaces runs full-speed; muse.ai-side inventory pauses.

## 5. The element matrix workflow (docs/UI_PARITY_MATRIX.md)

One row per reference-product element:

`element | meaning | purpose | appearance | description | function |
our equivalent | parity state (identical/partial/gap) | our enhanced variant
(behind switch) | evidence`

Rules: parity rows assert IDENTICAL layout + function by default. Everything
we do better stays in the enhanced column — never deleted, continuously
developed. Gaps become work items in the same order users encounter them
(most-used surfaces first).

## 6. Cadence & artifacts

- Sweep artifacts land in `tools/qa-audit/out/` (timestamped JSON + screenshots).
- Every release runs: functional sweep + mode-gate sweep (both modes) before
  the version bump; parity matrix updated when a gap closes or a new element
  appears. Behavioral before demo — a passing sweep is the demo's precondition.
