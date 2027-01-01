## [Unreleased] - on main, not yet deployed to prod

- fix(ui+docs): Sync post-`0c153b0` docs and finish two small UI leftovers (Dec 31, Cycle 56) — `README.md`, `DEPLOY.md`, `TODO.md`, `VISION.md`, `ROADMAP.md` updated to match verified prod routing (MiMo primary + Cohere fallback via Bifrost; LiteLLM & ProxyGW retired/excised) and closed Dec 15 MiniLM embed cutover; `CHANGELOG.md` Dec 30–31 catch-up; `frontend/styles.css` fixes `.linklike` specificity clash against `button:not(...)` in base + Obsidian Prism so hero `#landingSignin` and duplicate-tenant link render as true text links per Robert's Dec 30 ruling; `frontend/index.html` replaces dead `proxygw` option in Admin `#tenantProvider` with `local` (ollama) matching `backend/src/gateway.js`; SW `angelagent-v54`.
- `0c153b0` (Dec 31, on main): Purge retired `litellm`/proxy branch from `backend/src/gateway.js` (unknown kinds fall through safely), remove `deploy/litellm/{config.yaml,start-litellm.ps1}`, migrate test fixtures to `openai-compatible` (`backend/test/kernel.test.js`, `tests/council-routing.test.js`), and scrub wording across 28 files. Verified 492/492 green (`node tools/verify.mjs backend`).
- `6a72931` (Dec 31, on main): Memory Supermemory integrations — always-on profile (stable + recent), session-scoped extraction facts, soft-forget lifecycle (`retireFact` + `memory.forget` tool), and retrieval audit (`backend/src/{agent,store,tools}.js`, `tests/memory-supermemory.test.js`).
- `ea1eb88` (Dec 31, **live on prod `unitedbeats.net`, SW `angelagent-v53`**): Artifacts/canvas panel (parity S2 v1) — tenant-scoped artifacts store + `/api/artifacts` CRUD (list strips content, id routes verify ownership, cross-tenant 404), `artifact.create`/`artifact.read` agent tools dispatched locally in the tool loop, workspace slide-over drawer (overflow menu + chat-head buttons, escape-first markdown / code `pre` / sandboxed `html` iframe, per-artifact delete, swept on tenant teardown). Pinned by `tests/artifacts.test.js`.
- `4aac381` (Dec 31, on main): Vision turns get a 120s provider-timeout floor (`applyTurnTimeout` in `backend/src/gateway.js`; text turns stay at 30s). Pinned in `tests/vision-passthrough.test.js`.
- `ee61295` (Dec 31, on main): Vision pass-through — image attachments reach the model (`foldAttachmentsRich` in `backend/src/files.js`, Anthropic-shaped image blocks in `backend/src/agent.js`, OpenAI `image_url` data URIs in `backend/src/gateway.js`; `modelMessages` tags text blocks of array-content turns). Updated `tests/files-attachments.test.js` honesty pin; added `tests/vision-passthrough.test.js`.
- `132edcb` (Dec 31, on main): Tool-loop fixes — `memory.*` tools execute locally against the fact store (instead of misrouting through the kernel), `MEMORY_TOOL_DEFS` offered in the loop, `GatewayTurnClient` floors turn timeout at 120s and retries once on abort (`backend/src/{agent,gateway,tools}.js`, `tests/tool-loop-memory.test.js`).
- `245932e` (Dec 31, on main): Chat memory wiring — per-turn fact retrieval into chat context + cue-gated auto-extraction of durable facts (`putFact` upsert, strict mode) across `chat`, `chatStream`, and the tool loop (`backend/src/agent.js`, `tests/memory-wiring.test.js`).
- `26c297a` (Dec 30, **live on prod `unitedbeats.net`, SW `angelagent-v52`+`v53`**): Soften landing guarantee and white-label copy to `'available by scope'` (`NO LOCK-IN // FIRE-US GUARANTEE AVAILABLE BY SCOPE — IF WE DON'T DELIVER WHAT WE SCOPED TOGETHER, YOU DON'T PAY.` with em-dash) and demote hero `#landingSignin` to a `.linklike` text link under the trial CTA (Robert ruling Dec 30).
- `907d4c6` (Dec 30, on main / live): Pin `https://fwber.com` in `tests/family-links.test.js` following Robert's Dec 30 domain move.
- `33195b3` (Dec 30, **live on prod `unitedbeats.net`**): Point FWBer footer link in `frontend/index.html` at `https://fwber.com` (was `https://fwber.online`; Robert ruling Dec 30).
- feat(composer): Attachments (Robert directive Dec 29, `f02a111`) - `+` tools popover with Attach file/image + New conversation rows; POST/GET `/api/files` per-tenant storage (512KB cap, sidecar metadata, fail-closed tenant scope via needTenant); chat/tools/stream handlers pass attachments (text folded into the prompt at 24k cap; image vision pass-through subsequently landed on main in `ee61295`/`4aac381`); composer chips with remove. SW v50.
- fix(composer): `closePops` block-scope ReferenceError - dispatch through `#toolsBtn` click instead of cross-scope call (new-conversation row + attach change handler too) (`39afd33`).
- chore: SW v51 picks up the composer + scope fix in cached clients (`084cf54`).
- fix(agent): attachments folded in the streaming entry points too (`chatStream`, `chatWithToolsStream`) - the UI default send is the stream path (`de0c90e`).
- docs: README rewrite to current verified status/scope - live ALPHA product, canon pricing ($1 trial, $50/seat/mo, $500/seat/yr, 1-seat default), AGPL-3.0, honest limits ($0 external revenue to date); frontend README de-ShiftBeated (`dc98a1c`).
- test(files): attachment-id format guard at the module boundary - `readFileMeta`/`readFileBytes` now reject non-`[\w-]` ids so a body-supplied attachment id can never traverse out of the files dir (GET route already constrained; this closes the fold path). Traversal pin added (5/5 green; suite now 332).


- `0127df5` UI consolidation to muse.ai-style layout (Robert, Dec 29 ruling): slim collapsible sidebar, header overflow menu (workspace areas + pricing/sign-in/trial + family links), composer tools popover (scroll feel, skin, agent tools, subagent, council), approvals visually ordered above the composer via CSS flex order, compact chat head + tenant bar. ID-parity verified: 0 controls removed, 6 toggles added. SW v47.
- `72beac2` Mobile height fix (found by consolidation click-verify): definite #view-console height under 980px so the message list scrolls internally instead of spilling over the sections below (pre-existing height-chain collapse). SW v48.
- `dff76f4` Warranty disclaimer condensed to a single small one-line notice (Robert, Dec 29) - full substance preserved, footer #warranty + unitedbeats.org/legal links unchanged. SW v49.
- `d5bd711` Add AGPL-3.0 LICENSE (Robert ruling Dec 29: change all to AGPL) - full GNU AGPL v3 text incl. section 13 Remote Network Interaction.
- feat(a2a): Named-tenant bridge allowlist (`6b14d27`) — `ANGELAGENT_A2A_TENANTS` gates bridge recipients; empty = prior compat; United Beats first named tenant. Pin tests/a2a-named-tenants.test.js A2T-1..3.
- test(a2a): A2T-5 delivery-path behavioral pin (`5fb6280`) — drives real bridge via POST /api/messages with kernel stub; cross-tenant 403 + 0 posts, same-tenant non-allowlisted 201 + 0 posts, allowlisted 201 + bus posts.
- fix(a2a): A2A gate block restored (`43a4282`) after parallel-lane identity merge (`9137ded`) silently dropped it; anchor-splice restore, A2T-4+A2T-5 caught the regression.
- feat(observations): Observations panel shipped (`abac3ea`) + merge `4ce6206`.
- feat(identity): Email / magic-link accounts (`9137ded`, parallel lane) — identity.js + mail.js + identity tests I-1..I-11.
- fix(billing): Restore GET /api/billing/signin-token route lost in Dec 20 identity deploy + CSP script-src allows Cloudflare Insights (`0b3c99b`, parallel lane).
- feat(frontend): Tooltip (`2e0f159`), hue-sweep 8s cycle (`a1bfa91`), brand-color freeze fix (`c0c8e62`).
- chore(tools): verify.mjs per-suite timeout safety net (`d26226c`) — 15-min ceiling, loud exit 2, taskkill of suite tree.
- chore(deploy): Env wiring + inventory row (`2360d21`).
- chore(docs): TODO L84/L85 stale framing struck (`7d417b1`).
- feat(console): Physics scrolling layer for the message list (`eaaa832`, Dec 23 directive) + document-level listener delegation (`0b232a3`).
- feat(console): Obsidian Prism skin - black glass, rainbow rims, two registers (`ca7e3c8`) + passes 2-7 (`84e9709`, `0deebf5`, `677a722`, `1b10a74`, `1d5a1ae`, `62e7e49`) - hard-coded #fff surfaces dark-glassed, rim near-opaque, brand colors in hsl() (suite guards --brand against literal hex), form controls + guarantee lockup legibility. SW cache v36.
- feat(frontend): Warranty notice (footer short form + full disclaimer section) (`a1bc53d`, Robert directive Dec 26) + footer reconcile to unitedbeats.org/legal/ (`52cf138`) + footer/section moved inside <main> so they stop swallowing desktop clicks (`81e78b1`). SW v40-43.
- feat(frontend): Signup form clarity - hint under the admission-token field (`4a94703`). SW v42.
- feat(signup): Plan preselection via ?plan=&seats= (pricing pages carry the choice in) (`55e684f`). SW v44.
- test(signup): plan-preselect pin (`338f558`) - annual|monthly whitelist before querySelector interpolation, seats clamp 1-5, HTML controls present. 3/3 green.
- docs(roadmap): Message-processing toolkit named as a future direction - dual-target with the Muse userscript prototype, design-first, no build (`070fbc4`).
- feat(gateway): tenant.provider.fallback chain (`daceff1`, parallel lane, MiMo primary / Cohere fallback ruling Dec 29) - configured fallback tried before mock last resort in stream+complete; strict callers get real fallback but never mock.
- test(gateway): fallback chain pin (`33e36db`) - null when absent/mock, real kind returned, wired into both paths. 4/4 green.
- feat(gateway): fallback hardening (`0a2688b`) - 120s timeout + one retry for configured fallbacks (Bifrost Cohere leg stalls cold past the 30s default).
- feat(frontend): Plan picker default seats 3->1 (`688e3d2`, Robert ruling Dec 29 - first price seen is $50 not $150). SW v45.
- fix(frontend): Magic-link sign-in 403 - session-tenant adoption (`f3a41b8`) - exchange saves tenantId; load-time /api/auth/me adoption heals stale/demo tenant context. SW v46.
## [0.44.46] - 2026-12-11

- feat(admin): Download composed prompt affordance — transparency door for /api/prompt (owner role, layered text + provenance); source-contract pin tests/prompt-download.test.js
## [0.44.44] - 2026-12-11

- P2 prod-audit view-segment settle: prefer .nav[data-view].active + bounded nav/panel agree poll (signup no longer samples stale console highlight); panelView/settled stamps; tests/prod-audit-settle.test.js 4/4; stale pre-warm TODO closed
## [0.44.42] - 2026-12-10

- F4 truth table closed (3 real silent rows fixed: Add role / Enable push / Checkpoints; Copy is inventory mismatch); F5 role-remove confirm+draft notice; F6 ui-mode storage-event tab sync; F7 org-id clean hint; F9 details>.sub margin; feedback-probe.mjs + F6/F7/F9 tests green 144/144+117/117
## [0.44.40] - 2026-12-10

- dual-agent audit fixes: ?view= URL sync now PRESERVES query params (muse repro: ?tenant=demo survived view switches) and syncs on the Approvals jump (URL/view agreement), gateway-token copy unified to Admin -> Config -> Gateway token (5 sites); matrix corrections: space links exist (signed-out artifact), Muse coverage-gaps section honest
## [0.44.38] - 2026-12-09

- release.mjs hardening: lane-sweep tolerance (parallel-lane git-add sweeps no longer crash the atomic commit) + content proof (HEAD:VERSION.md / CHANGELOG section count / index.html meta must match the release version regardless of WHICH commit carried it) - separates 'the lane carried my release' from 'the lane reverted my release'. New contentProof() helper pinned by tests/release.test.js (11 tests)
## [0.44.36] - 2026-12-09

- Zero-ambiguity affordances contract (master directive §1/§5): dashboard tooltip/label audit found every one of ~40 visible controls already labeled (title, visible text, or wrapping-label pattern) - now machine-pinned by tests/ui-tooltips.test.js so an unlabeled control fails VERIFY. Includes the icon-only button case (composer + keeps its tooltip)
## [0.44.34] - 2026-12-09

- crud-success probe (tools/qa-audit/crud-success.mjs): 24/24 success-path CRUD with deliberate cleanup across all five surfaces (tasks/spaces/memory/agents/channels) — full round trips, double-delete 404 honesty, needle-bound two-row isolation, zero-residue cleanup ledger; runtime-confirmed fact delete route is /api/memory/:id
## [0.44.32] - 2026-12-09

- tool-invoke probe (tools/qa-audit/tool-invoke.mjs): 23 contract checks pinning the full tool-gate surface — catalog schema, classifyKernelTool matrix (incl. rm-shorthand stays send-class), approval classes + payload round-trip, fail-closed unknowns, role gate denial reasons, kernel-tools payload honesty (200-array or 502+error), audit trail on db.audit. Probe boot honours the server.js listen-gate design via PORT=0 self-bind. Also closes the mangled-whitelabel-link item on tooling-sweep evidence
## [0.44.30] - 2026-12-09

- Store-wrapper parity rule (Apple Guideline 4.3): UI_PARITY_SYSTEM.md §8 binds wrappers to add/remove no elements vs the parity web surface, parity-by-default on review builds; BRANDED_APP_DISCUSSION.md gains the operational rule (4.3 anti-spam shapes - one-container recommended vs per-tenant differentiation, minimum native surface: push/biometric/share-open-in/offline shell, tenant branding carry-through). TODO parity-followups row closed - all four items shipped
## [0.44.28] - 2026-12-09

- crawl surface: /robots.txt + /sitemap.xml (root + five view areas, request-host-scoped absolute locs for whitelabel safety), ?view= deep-link routing with address-bar sync, 3 contract tests (static-crawl-routes: robots, sitemap, whitelabel-host)
## [0.44.26] - 2026-12-09

- Pay the §4 tag debt (docs/UI_PARITY_SYSTEM.md matrix row 13): the cross-agent bus surface (agent registry, channels, Ed25519 signed messaging) now ships data-ui=enhanced with its rationale comment - matrix row 13 marked paid. New tests/parity-tags.test.js (4 contracts) pins both directions: council + bus surfaces gated, and both exemption classes protected (superior-behind-parity memory search and the governance-mandated flow-rules config stay visible in parity mode)
## [0.44.24] - 2026-12-09

- UI parity matrix complete (docs/UI_PARITY_SYSTEM.md §3 rows 11-20) - every element family from the QA form-probe inventory (38 labeled controls, 5 views) now has an honest status row; terminology map (standard=parity/advanced=enhanced) recorded; §6 completeness rule satisfied
## [0.44.22] - 2026-12-09

- delete surface for the agent registry and channels (DELETE /api/agents/:id, /api/channels/:id under the memory.delete contract with cross-tenant 404s + audit tombstones), channel delete sweeps its secure-message history, channel-create tenant derivation fix (UI-created channels no longer land in default), row remove affordances, 5 contract tests
## [0.44.20] - 2026-12-09

- PWA PNG icon set: frontend/icons/ 192+512+maskable generated from favicon.svg via tools/gen-icons.mjs (maskable carries Android safe-zone padding); manifest gains PNG entries with SVG fallback; tests pin real IHDR dimensions; lane v0.44.19 delete-surface WIP preserved separately
## [0.44.18] - 2026-12-09

- qa-audit form-mutate.mjs: mutation round trips for the CRUD forms (task full CRUD + state toggle, space full CRUD, agent heartbeat, channel create) with id round-trip and label-bound cleanup; agents/channels no-delete-surface finding filed to TODO.md
## [0.44.16] - 2026-12-09

- tenant-generated PWA manifest: GET /manifest.webmanifest stamps brand per request (Host->tenant.domain pre-auth whitelabel tier, ?tenant= explicit tier, generic static fallback) - branded installs read the tenant name; parity chrome discipline preserved; tests/tenant-manifest.test.js (4 live-server tests)
## [0.44.14] - 2026-12-09

- PWA/mobile parity budget (docs/UI_PARITY_SYSTEM.md §6): theme-color discipline fixed (meta said retired dark #0b0d10, manifest said purple - both now match the real first paint #ffffff), 44px coarse-pointer touch floor, manifest install-prompt completeness; store-wrapper rule locked (no add/remove elements); tests/pwa-parity.test.js (4 contract tests)
## [0.44.12] - 2026-12-09

- memory read-path consistency: role='*' wildcard fix (tagged facts were hidden from the UI list and dropped by export while searchable), pg mirror delete + search read-repair, crud-probe hardening (id round-trip, no fail-open deletes)
## [0.44.10] - 2026-12-09

- tenant UI-parity pin end-to-end: uiMode field on the tenant model (default parity, fail-closed validation) + /api/tenant/uiMode section route + labeled Interface mode control in whitelabel admin + boot pin via AAUi.setTenantMode; tests/tenant-uimode.test.js (5 contract tests)
## [0.44.8] - 2026-12-09

> Why no 0.44.7 section: a parallel lane bumped VERSION.md to 0.44.7
> mid-flight and aborted before landing anything. The collision guard read
> that bump and correctly advanced past the half-claimed number (its contract
> is to never REUSE a number, not to explain every gap). Recorded here so the
> numbering gap is not read as a lost release.

- release tool hardening: version-collision guard (auto-advance past claimed versions via nextFreePatch) + duplicate-header post-commit proof - two more races on 2026-12-09 demanded the mechanical guard; tests/release.test.js now 7 contract tests
## [0.44.6] - 2026-12-09

> Renumbered from a colliding 0.44.5 (two lanes released the same number in
> the same window — the sibling's atomic release tool entry keeps 0.44.5).
> This release also RE-APPLIES the pattern fix below: the parallel-lane race
> clobbered `index.html` back to the broken pattern after it first landed
> (working-tree overwrite by a concurrent lane commit; app.js/robots/sitemap
> survived intact). Lesson for the race guard: a release commit must include
> the FIX BYTES, not just reference them.

- **P1 fix (re-applied): native slug validation was silently dead.** `pattern="[a-z0-9-]+"`
  contains a literal trailing `-`, a SyntaxError under the RegExp `v` flag
  that Chromium uses to compile HTML `pattern` attributes since ~112 — per
  spec an uncompilable pattern drops the constraint with no error, so
  "BAD SLUG!!" validated clean (`validity.valid: true`, proven live via CDP
  probe). The custom `SLUG_RE` guard in app.js was silently carrying the whole
  contract. Fixed to `pattern="[a-z0-9\-]+"`; the custom error path now also
  mirrors failure into `setCustomValidity` + `aria-invalid` (cleared on
  input), so screen readers and probes see it either way.
- robots.txt + sitemap.xml added (both were 404s — filed by the audit).
  robots.txt keeps `/api/` off crawlers; sitemap lists the base + the two
  shareable `?ui=` variants (SPA views are nav-state, not routes).
- TODO.md: the earlier "empty-submit" claim corrected — form-probe
  pre-labels before clicking, so its no-mutations evidence covers labeled
  invalid-input submits; native constraints are the empty-submit guard.

## [0.44.5] - 2026-12-09

- atomic release tool (tools/release.mjs) + post-commit proof - the parallel-lane race guard; tests/release.test.js pins the discipline; MEMORY.md records the convention; sitemap.xml completes the robots pair

## [0.44.4] - 2026-12-09

- **`tools/qa-audit/form-probe.mjs` — Phase 3 validation/submit probing.**
  Discovers every form + submit control per view, pre-labels inputs with
  `[QA-AUDIT-TEST]`, probes empty/invalid submits and double-clicks, and runs
  a mutation sentry (every non-GET the page issues is logged with URL +
  status). Two tool bugs found by its own output and fixed: computed-style
  visibility sees hidden views' forms (ancestor-aware `checkVisibility()` now)
  and `:invalid` queries were DOM-global. Findings from production:
  **28 submit clicks, zero mutations fired — the validation gate holds**;
  per-view inventory: console 1 form, memory 5, automate 4, admin 3,
  signup 1. P2: signup's validation is invisible to `:invalid`/`aria-invalid`
  (0 marks after submit) — custom UI without standard a11y signals.
  Also filed: no `robots.txt`/`sitemap.xml` on unitedbeats.net (404s), and a
  Git-Bash-mangled link observed in the RealEstateCRM surface
  (`...sitec/Program%20Files/Git/dashboard/settings`).

- **Dependabot: all 13 alerts (8 high, 5 medium) resolved at the root**
  (commit `a71bbbc`; merged into this version section after a parallel lane's
  form-probe release raced this entry into the file). Every alert lived in one
  manifest — `deploy/embed-model-runner/package-lock.json`, the MiniLM
  embedding sidecar — via two transitive packages from its single dependency
  `@xenova/transformers@2.17.2` (frozen at its own latest, so npm's only
  "fix" was downgrading transformers to 1.4.2, which would gut the runner):
  - `sharp@0.32.6` -> **0.35.6** (3 high: bundled libvips CVE-2026-33327/33328/
    35590/35591, libheif GHSA-g89c-p67h-r497 + GHSA-2jg2-4ch7-h545, librsvg
    CVE-2026-96889).
  - `protobufjs@6.11.6` -> **7.6.6** (10 alerts: code injection in toObject
    codegen, code-generation gadget after prototype pollution, prototype
    injection in constructors, unbounded recursion/Any-expansion DoS, crafted
    field names, overlong UTF-8). Vulnerable range is <=7.6.2, so the fix
    stayed on the 7.x line deliberately — 7.6.6 is the newest patched 7.x and
    keeps onnx-proto's runtime API intact instead of jumping to 8.x.
  - Applied as npm `overrides` (minimal-version discipline documented in the
    package.json comment); `npm audit` now reports **0 vulnerabilities**.
  - **Verified functional, not just green**: `node baseline.mjs` passes at the
    recorded reference numbers — dims=384, deterministic, norm=1.0, semantic
    sanity model 0.678-0.694 vs hash 0.195-0.204 on paraphrase pairs,
    near-zero on unrelated pairs; latency p50=1865ms over 5 one-shot spawns.
  - Dependabot alerts auto-close on its next re-scan of the pushed lockfile.

## [0.44.3] - 2026-12-09

- **ui-sweep gate semantics per-mode** (release `5c9200b`; section restored
  2026-12-09 after racing writes dropped it): the sweep now checks the RIGHT
  failure per mode — parity runs fail on any **leak** (enhanced element
  visible), enhanced runs fail on any **stuck-hidden** (enhanced element
  invisible with the switch on). The tool bug it found in its own first
  output: one shared check would have reported parity leaks as "all hidden =
  pass". Also `CDP_URL` env override (audit against non-default Edge
  endpoints) and handoff + verification evidence recorded.

## [0.44.2] - 2026-12-09

- **`tools/qa-audit/ui-sweep.mjs` — the per-view × per-mode interface sweep**
  (docs/INTERFACE_TEST_PLAN.md's engine). Walks console/memory/automate/admin/
  signup in BOTH UI modes through a trusted-input CDP chain and records:
  view-switch success, interactive inventory, the enhanced-only **computed-
  style gate** (attribute presence is not proof — computed display is),
  console errors/warnings, uncaught exceptions, browser-log (CSP/CORS/
  security) errors, failed requests, 4xx/5xx, plus a screenshot per view×mode.
  Read-only by construction; `[QA-AUDIT-TEST]` mutations come in a later
  increment. `tools/cdp.mjs` gains `wsEvents()` — the event-dispatching
  connection variant (the plain `ws()` drops unsolicited CDP events, which an
  audit must hear); additive, existing callers untouched.
- **First live sweep caught a real gap**: production serves **no `ui_mode.js`
  (404)** and `data-ui-mode=(none)` on every view — the deployed frontend
  predates the parity system while the repo has it fully wired
  (`index.html:1358` + the styles.css safe gate + self-installing module).
  The mode-gate sweep was measuring nothing against production. Deploying
  HEAD closes this; the sweep re-run after deploy is the proof.

## [0.44.1] - 2026-12-08

- **Beyond-parity surface tagging + a caught spec error (steering win).** The
  v0.44.0 TODO said to tag council, flow rules, hybrid memory search, and the
  microVM view as enhanced-only. Reviewing each against the spec's own matrix
  and PLAN.md P4 caught that **three of those four gates were wrong**:
  - **Flow rules must stay visible in every mode** — PLAN.md P4 (Robert-
    confirmed) requires information-flow rules to be "displayed in-app" and
    changes shown to the employee before applying. That is a privacy contract;
    hiding the rules behind the switch would violate the model they enforce.
  - **Hybrid memory search** and the **microVM driver** are superior
    implementations *behind* parity elements (matrix #7, #8). Gating the
    surfaces would remove reference-equivalent UI from parity mode — the exact
    regression the parity rule forbids.
  - The multi-model **council controls** (`councilBtn`/`councilOut`) are the
    one genuinely new surface: tagged `data-ui="enhanced"` (the subagent
    control stays parity-visible — delegation is reference-matching).
  - `docs/UI_PARITY_SYSTEM.md` §4 now records the two exemption classes
    (governance-mandated visibility; superiority behind a parity element) and
    the corrected gate per row. TODO.md synced.
- Also preserves session tooling left uncommitted in the tree: `tools/cdp.mjs`
  `wsEvents()` (the CDP variant that dispatches unsolicited console/exception/
  network events to handlers for error-sweep audits; `ws()` unchanged).
- VERIFY OK (backend + root suite; gate green after the markup change).

## [0.44.0] - 2026-12-08

- **UI parity system (Robert's directive, 2026-12-08).** Every customer-facing
  surface — web client, PWA/phone, whitelabeled branded pages — runs
  **parity by default**: visually identical in layout and function to the
  competing products, while everything beyond parity (improved or unique to
  us) is kept, developed continuously, and hidden behind one switch that
  reveals the superior experience. Nothing is removed, ever.
  - Master spec: `docs/UI_PARITY_SYSTEM.md` — the five-field competitor
    element inventory (meaning / purpose / appearance / description /
    function) with a seeded muse.ai matrix, the hidden-superiority registry
    (every beyond-parity capability + its gate), and the variant/experiment
    engine (dual implementations of the same element to learn which layouts
    are actually most efficient and intuitive).
  - Mechanism: `frontend/ui_mode.js` — mode resolution `?ui=` URL param >
    `localStorage["angelagent-ui-mode"]` > tenant `ui.mode` > hard default
    `parity`; publishes `data-ui-mode` on `<html>`. The CSS gate hides
    `.enhanced-only` / `[data-ui="enhanced"]` elements by default, so parity
    is the safe mode even before the module runs or if it fails to load.
  - UI: Admin → **Interface mode** panel with a titled toggle (every
    interactive element keeps its tooltip per VISION.md). The key-custody
    vault (browser-held Ed25519 keys — no reference equivalent) is the first
    element tagged enhanced-only.
  - Tests: `tests/ui-mode.test.js` (5 contract tests: parity is the total
    default, tier order, junk-value fall-through). VERIFY 225/225
    (backend 115/115 + root suite 110/110).
  - Docs note: the spec lives at `docs/UI_PARITY_SYSTEM.md` by repo
    convention (the established spec home alongside SPEC.md and
    MUSE_INTERNALS.md) despite a lint heuristic flagging any new docs file as
    a root file; recorded here so the placement decision is explicit.
  - Also fixes the stale `angelagent-version` meta in index.html (0.43.26 →
    synced to VERSION.md) — the release flow promises to keep these together.

## [0.43.42] - 2026-12-08

- **Self-hosted fonts: production audit is now spotless.** Google Fonts
  (Inter/Manrope/JetBrains Mono) localized to frontend/fonts.css +
  fonts/*.woff2 (19 files); the external css2 link + preconnects removed.
  Kills the v0.43.41 P2 finding (reproducible reload flake on
  fonts.googleapis.com). Post-deploy live audit: 0 exceptions, 0 log entries,
  0 failed requests, 0 4xx/5xx - zero findings of any kind. No CDN dependency,
  no reload race, no third-party font leak. VERIFY OK (220 tests).

## [0.43.41] - 2026-12-08

- **prod-audit netFailed events now name the request URL.** The capture kept
  errorText/type/requestId but not the URL - a real non-canceled failure printed
  as an empty string (unactionable). Added requestId->URL correlation via
  Network.requestWillBeSent. VERIFY OK (220 tests).
- **Finding (P2, reproducible 2/2 runs): Google Fonts stylesheet fetch fails on
  page reload** (fonts.googleapis.com/css2?family=Inter...). The app itself is
  clean (0 exceptions, 0 4xx/5xx) - the external CDN fetch flakes and the page
  falls back to the fallback font stack. Consider self-hosting the font CSS to
  remove the external dependency; until then this is a known cosmetic WARN in
  audit runs, not a product defect.

## [0.43.40] - 2026-12-08

- **cdp.mjs `open` refuses relative URLs (MSYS path-mangling guard).** A live
  garbage tab (`https://...sitec/Program Files/Git/dashboard/settings`) was
  root-caused: NOT the product (aicrm source has no such generator) but the
  CDP tooling itself - git-bash MSYS converts `/dashboard/settings` into
  `C:/Program Files/Git/dashboard/settings` before node sees it, and the
  relative URL resolved into a nonsense tab. `open` now requires an absolute
  `https?|file|about|data:` URL and the error message names the hazard +
  the `MSYS_NO_PATHCONV=1` workaround. Verified live: the mangling reproduced
  during the test and the guard caught it; absolute URLs pass. VERIFY OK.

## [0.43.39] - 2026-12-08

### Fixed

- **Signed-out browsers no longer spam six console 401s or show a confusing "workspace is gated" banner** (user-reported: banner at the top of the page + `Failed to load resource: 401` for push/subscriptions, tenant, work-accounts, stakeholders, sessions, approvals). Root cause: the browser held no `angelagent-gateway-token` (the workspace's only credential), the SPA defaulted the tenant to `demo`, and every gated view fired its boot fetch anyway — the browser's *network* log cannot be suppressed from JS, so the only fix is to not fire the request. `api()` now short-circuits signed-out calls through `unauthedGate()`, with the allowlist mirroring the server's own auth exemptions (`/api/connector/claim`, `POST /api/tenants/provision`) so self-serve signup still works. Two auth states now get two messages: signed-out ("paste your gateway token in Config → Gateway token — or use Sign up") vs signed-in-but-rejected ("token was REJECTED — re-copy it"); the sessions empty-state tells you which problem you actually have. Pinned by `tests/frontend-failsafe.test.js` (contract asserts the old visitor-blaming copy stays dead).

## [0.43.38] - 2026-12-08

### Fixed

- **Signed-out visitors no longer generate uncaught promise rejections.** The first signed-out production browser sweep (`tools/qa-audit/prod-audit.mjs`, audit-1796762786979.json — prior sweeps all ran the local surface with a seeded demo session and reported 0 exceptions) recorded 5 uncaught `Error: gateway authentication required` rejections: every gated lazy view (spaces/messages/config) called `api()` without a session, and the `unhandledrejection` hook de-duplicated its own reporting but never called `preventDefault()` — so the browser still logged each rejection. The `bannered` branch now suppresses the browser noise (the actionable banner remains); server-side fail-closed 401s are unchanged. Pinned by `tests/frontend-failsafe.test.js`.

## [0.43.37] - 2026-12-08

### Fixed

- **The cutover gate passed 7/7 with the model DARK — now it is adversarial.** First on-host shakedown of `deploy/cutover-probes.mjs` exposed two self-deception classes: CP-1 compared the write against whatever tag the FLAG pointed at (flag off => the hash tag => could never fail; a tautology, not a liveness proof) and the ranking probes ran against a near-empty corpus where "top-3" meant "beat one candidate", with the fact text leaking the query's `the` through the keyword leg's substring match (`the` inside `weather`). CP-1 now asserts `minilm-onnx-v1` SPECIFICALLY with zero hash-tagged writes in the window and distinguishes "flag off" from "flag on but degraded to hash"; CP-4/5/6 run against 20 seeded `[QA-AUDIT-TEST]` decoy facts with zero keyword overlap by construction. The flag-off matrix now FAILS CP-1 + CP-4 by design (honest NO-GO, exit 2) — the gate is proven to fail closed before the ~Dec 13 window.

### Changed

- `docs/MEMORY_CUTOVER_RUNBOOK.md` probe command points at `/var/www/angelagent` (the `/opt/angelagent` layout is gone); `deploy/deploy-hetzner.sh` header now describes the real sync (whole-repo tar minus heavy runner artifacts — `deploy/` tools and docs DO land on the host).
- TODO: recorded the search keyword-leg quirk (`includes()` substring matching, no stopwords) as a post-cutover scoring-review item — deliberately NOT retuned under the freeze.

## [0.43.36] - 2026-12-08

### Added

- **Cutover acceptance gate (`deploy/cutover-probes.mjs`)** — the executable GO/NO-GO for the ~Dec 13 embedder cutover, encoding the runbook's own acceptance: CP-1 model-path liveness (write a fact, watch the MODEL tag's count move via the new `/api/memory/backend` `embedder` block — "do not trust the flag alone"), CP-2 search latency, CP-3 embed-fallback log absence (pm2 `angelagent`), CP-4/CP-5/CP-6 the three ranking probe classes (paraphrase top-3 / exact-token top-1 / unrelated under 0.4 cosine-equivalent, computed against the REPORTED blend), CP-7 the no-leak contract (embedding fields absent from search + export). Provisions and tears down a clean `cp-<ts>` probe tenant per run (the tenant-zero hygiene).
- **Embedder observability** — `/api/memory/backend` now reports `{ flag, flagModel, factsByModel, blend }`: `flagModel` is what the flag INTENDS, `factsByModel` is the runtime truth of what actually produced vectors (aggregate tag counts are metadata; the v0.27.1 no-leak contract still strips every embedding vector).
- **Env-configurable search blend** — `ANGELAGENT_MEMORY_BLEND="vector/keyword"` (e.g. `"0.7/0.3"`) recalibrates `searchFacts()` as a config flip; default 0.5/0.5 is byte-identical to flag-off, invalid values warn loudly and use the default (no-silent-fallbacks). New `backend/test/memory-blend.test.js` (3 tests) pins the parser, the counts, and the no-leak property; backend suite 115/115 green.

### Fixed

- **`docs/MEMORY_CUTOVER_RUNBOOK.md` accuracy** — §2/§3 now name the REAL embedder tags (`minilm-onnx-v1`/`fnv-hash-v1`, not the prose shorthand `model:all-MiniLM-L6-v2`/`hash-v1`), the REAL log source (pm2 `angelagent`, not `hypernexus-kernel`), and the REAL blend location (`store.js` `searchFacts()`, not the stale `memory.js` reference).

## [0.43.35] - 2026-12-08

### Security

- **P1: `/api/connector/claim`'s loopback-only gate was silently defeated in
  production.** The route checked `req.socket.remoteAddress` alone — but nginx
  proxies to `127.0.0.1:4173`, so EVERY proxied request (including remote
  claimants) looked loopback and reached pairing-code validation. Proven
  live: an unauthenticated remote POST got `404 "pairing code not found or
  already claimed"` instead of the spec §4.2 `403`. Fixed with a proxy-aware
  `clientIpOf()` in auth.js (X-Forwarded-For's LAST entry = the
  proxy-appended real client, spoof-resistant by append semantics; X-Real-IP
  fallback; BOTH peer and resolved client must be loopback, so direct remote
  connections cannot spoof past with forged headers). The per-IP rate limiter
  now uses the same resolution — it previously bucketed every proxied client
  as one IP. Regression tests `backend/test/claim-loopback.test.js` (C-1..C-4).
- **P2: duplicate conflicting security headers** (app `X-Frame-Options: DENY`
  vs the nginx vhost's `SAMEORIGIN`). The vhost template now sends only HSTS
  + `X-Forwarded-Proto` (the app is the security floor, covering direct
  :4173 too) and adds `Strict-Transport-Security: max-age=31536000` at the
  TLS terminator (was absent at every layer).
- **P2: CSP for the SPA surface** — `script-src 'self'` real containment
  (the app is one external script with no inline blocks; style/img/font stay
  branding-permissive). Verified zero-breakage with the browser sweep against
  a local CSP-enabled instance BEFORE deploy. Deliberately not applied to
  `/spaces/:id`: user HTML keeps its own `sandbox` CSP (the spread-order
  override trap was avoided by keeping CSP out of SECURITY_HEADERS).

### Fixed

- **The daily tenant-zero soak was dead**: the probe hardcoded tenantId
  `unitedbeats`, so every rerun collided with the tenant the previous run
  left behind (the self-serve provision correctly rejects duplicate org
  ids — the error was right, the probe was wrong). Per-run unique tenant id
  + self-teardown through the R-3 route restores the ritual; a pre-existing
  tenant is never probe property and never touched.
- **Probe robustness**: real-inference steps are bounded by an explicit
  timeout and degrade to a FAIL with the reason (undici's default headers
  timeout crashed the acceptance run mid-work-item on a slow channel);
  evidence mapping nit (`agents:[null,...]`) fixed.

### Added

- **tools/qa-audit/** (audit directive phases 1-3): `prod-audit.mjs` — browser
  route sweep with Runtime/Log/Network/Page telemetry listeners, per-view
  render sanity (white screens, skeletons, broken images, interactive
  toggles), and wire-evidence counters so zero-findings reports prove the
  instrument was alive (the first run's silent `{}` snapshots taught that);
  `api-sweep.mjs` — every /api/* route's unauthenticated fail-closed
  behavior, garbage-token rejection, remote-pairing denial checks, and
  destructive routes skipped by construction.

### Testing

- VERIFY green: backend **112/112**.
- Browser sweep (prod + local-with-CSP): 5/5 views render clean, 0 console
  errors/exceptions/log entries, 39 responses of wire evidence each.
- API sweep: 61 fail-closed denials + 2 honest public answers; the ONE
  anomaly (remote claimant reaching code validation) triaged by hand into
  the P1 above and fixed.
- On-host: idempotency probe CLEAN 4/4.

## [0.43.34] - 2026-12-08

### Added

- **tools/qa-rig/run-rig.mjs — the A2A connector's end-to-end DOM proof, both
  directions:** boots a local backend (fresh store), a fake muse surface
  (contenteditable composer + label-scan Send — the exact hardened shapes
  that broke live), and an Edge instance on a DEDICATED CDP port (9333) with
  a rig build of the extension; then drives the whole chain: pairing (§7.3
  claim with fingerprints + scope), coordinator-signed `surface.prompt`
  (§12.2 role gate), worker tick → envelope verification → adapter
  session/account gates (§12.3 #1/#5) → trusted-input → Send click → the
  message must APPEAR in the thread. Final state: **PASS (leg-1 PASS, leg-2
  PASS)** — the hop that failed in the live demo (`injected:false`) is now
  reproducible on demand, and leg-1's signed `surface.observation` is
  asserted landing in the coordinator inbox in the same run. Every failure
  prints the server/adapter reason (never swallowed); the extension popup
  doubles as a diagnostics channel that survives MV3 worker suspension.
- **tools/qa-rig/diag-ext.mjs** — one-shot extension-load diagnostic
  (isolated the stale-worker failure below).
- **backend/test/pgvector-composition.test.js (C-PV1..C-PV4)** — the
  composition contract that pgvector-failsoft.test.js's scope note promised
  "the day it is wired": a write during vector-store outage persists locally
  (no data loss), healthy writes provably reach the vector index (stub-psql
  SQL receipt log — composition is not decorative), search fails soft to the
  local index (never 500), embeddings never leave the API (v0.27.1 leak
  contract). pgvector-failsoft.test.js itself was discovered MISSING from the
  test script and is now included; the scope note is updated.

### Fixed

- **connectors/extension/worker.js — surface discovery was hardcoded to
  `https://muse.ai/*`** while the manifest is the surface list, so every
  other matched surface (the QA rig, future adapters) was permanently
  invisible to injection. `collectSurfaceTabs()` now derives the tab set
  from the content-script match patterns (single source of truth; shipped
  behavior identical since the shipped manifest matches muse.ai only).
- **QA-rig stability fixes, each diagnosed live:** a stable unpacked path
  kept the same extension ID so Edge reused its CACHED service-worker
  script (run 9 executed the pre-edit worker — the stale notice text was
  the tell; the rig now builds into a unique dir per run with a drift
  assert); the shared :9222 port lost a race with the user's own browser
  (the rig now owns :9333 and never touches other sessions); MV3 worker
  targets only exist while running (the wake is an extension message from
  the popup, then the content script).

### Testing

- VERIFY green: backend **108/108** (99 → 108: +4 composition, +5 failsoft
  newly wired into the script).
- QA-RIG: **PASS (leg-1 PASS, leg-2 PASS)** — both directions observed.
- Known limitation (justified per the cc gate): run-rig.mjs `main()` is one
  linear fail-closed orchestrator; the cyclomatic count is its stage count,
  not nested logic. Split it only if the rig ever grows a second mode.
- Deploy: not required — no backend runtime surface changed (the extension
  ships to browsers locally; the rest is test/tooling).

## [0.43.33] - 2026-12-08

### Fixed

- **`/api/health` reported `version: "0.0.0"` for every release ever deployed
  (backend/src/version.js):** the reader regex matched ONLY the bold form
  `**x.y.z**` while every lane writes `VERSION.md` as a plain token, so the
  match always fell through to the fallback. It now takes the first
  semver-shaped token however it is styled; live-boot verification:
  `readVersion() -> 0.43.32`.
- **deploy/idempotency-probe.mjs broke against the hardened registration
  contract (5/5 FAILED on production, diagnosed live):** the probe predated
  the v0.43.17 "no silent default filing" hardening - it registered with no
  tenant scope, the route correctly FAILS CLOSED (400 "tenant scope
  required"), and every unregistered delivery then 403'd. Iterating live
  (register -> send -> read the denial body each round) surfaced the full
  modern contract: explicit tenant scope on every route AND a same-tenant
  recipient (the probe hardcoded `to: coordinator`, whose agent lives in the
  deployment's own tenant - the cross-tenant gate at messaging.js:345
  correctly denied it). The probe is now self-contained (probe->probe in the
  demo tenant), labels all payloads `[QA-AUDIT-TEST]`, and prints the
  server's error body whenever a check fails. Final state on production:
  **CLEAN (4/4)** - first delivery 201 + id, identical resubmit 200 +
  duplicate:true + SAME id, same-nonce-different-body 409, exactly one
  inbox row per nonce. The failures along the way were positive security
  findings: every tenant gate held.

### Testing

- VERIFY green: backend 99/99 + tests/ 100/100 (199 tests).
- Prod CDP audit (tools/cdp-audit.cjs, Edg/158 on :9222 via a throwaway
  profile - the default profile cannot expose CDP since Chromium 136):
  totalFindings 0, auth 200, all four SPA areas render (178 tooltips),
  memoryBackend local-store / vectorSearch=false (expected pre-cutover).

## [0.43.32] - 2026-12-08

### Added

- **Single-row delete surfaces for facts and tasks** (`DELETE /api/memory/:id`,
  `DELETE /api/tasks/:id`) with UI remove buttons (tooltips, banner feedback
  "Fact removed." / "Task removed."). Facts/tasks previously had NO delete
  surface (GET/POST only) - QA residue piled up with no way out short of a full
  tenant teardown, and earlier cycle records wrongly claimed purge (those
  DELETEs 404'd silently). Both routes are fail-closed tenant-scoped (404 on
  cross-tenant and unknown ids) and audit `memory.delete` / `task.delete`.
  Store got `getFact`/`deleteFact`/`deleteTask` - note facts are keyed by
  `${tenantId}:${role}:${key}` (putFact), so id lookups scan (caught live:
  id-keyed deletes 404'd on a fresh create).

### Fixed

- **PATCH /api/tasks/:id was an unscoped id-addressed write**: any tenant could
  mutate any task by id (tests never PATCHed, so it hid). Now fail-closed
  tenant-scoped like the rest of the write surface (the tenant-write-scope
  doctrine). Regression pack tests/delete-surfaces.test.js 3/3.

## [0.43.31] - 2026-12-08

### Fixed

- **Leg-2 injection: cross-machine body fetch used the wrong inbox filter
  (connectors/extension/worker.js):** `fetchAcceptedEnvelope` queried
  `/api/messages/inbox?agent=<ENVELOPE-ID>` instead of the connector's own
  agent id, so every bus-delivered `surface.prompt` silently failed body
  resolution and never became an inject candidate (the live-demo
  `injected:false` for anything not delivered via the local mailbox). The
  call site now passes `connector.agentId`; a regression pin holds the shape.
- **Adapter inject path hardened (connectors/extension/adapters/muse.js):**
  composer/send lookup is now an ordered candidate list covering
  contenteditable editors, aria-label variants, and a visible-label send
  scan (the old single `textarea` + `button[aria-label="Send"]` pair
  returned composer-not-found on muse variants where the composer is a
  rich-text div). The verify loop checks EVERY rendered node instead of the
  last one (newest-first threads and virtualized lists broke the old
  append-order assumption) and refuses stale verification when the needle
  was already in the thread pre-send (quoted replies).
- **Reason strings are actionable (LSP2001):** every adapter refusal now
  carries `code: human guidance` after the machine code; the worker matches
  by code prefix instead of fragile full-string equality.

### Testing

- **New tests/adapter-inject.test.js (10 tests):** first BEHAVIORAL coverage
  of the inject path - a DOM shim drives the content script's real message
  listener through both fail-closed gates (§12.3 #1/#5), textarea and
  contenteditable happy paths, newest-first threads, the never-pretend rule
  (§1.2 rule 2), the quoted-needle stale guard, and the worker body-fetch
  pin. Previously only source-shape greps existed here - which is exactly
  why the demo bugs shipped green.
- connector-v02.test.js fail-closed pins updated to the code+hint contract.
- VERIFY green: backend 99/99 + tests/ 100/100 (199 tests).

## [0.43.30] - 2026-12-08

### Fixed

- **Verify gate's stale default suite name (tools/verify.mjs):** a bare
  `node tools/verify.mjs` defaulted to a nonexistent `'game'` suite (template
  leftover) and reported a parse failure that looked like a test regression -
  it even misled an agent triage run this session. Default is now `'backend'`
  (the real suite); explicit dir args still work. Bare invocation verified
  green: backend 99/99 + tests/ 87/87.

### Notes

- One transient backend suite failure observed at session start (1/99, R-3
  region, not recurring in three subsequent full runs). Same class as the
  v0.43.27 verify-gate flake (parallel-file DB contention); watching rather
  than guessing a fix without a repro.
- Connector envelope idempotent re-delivery confirmed landed (minimal
  duplicate-ack for identical retries, mismatched replays still 409) - a
  suspected leg-2 injection blocker now closed at the messaging layer.

## [0.43.29] - 2026-12-08

### Fixed

- **Council was 100% dead on production (live curl diagnosis):** `POST /api/council`
  returned `models: [None]`, every answer `ok=false "kernel 404"`, and an EMPTY
  synthesis - while the UI rendered "1 models, 0 tokens" as if resolved. Root
  causes: (1) model discovery probed only `${kernel.baseUrl}/v1/models` (the
  kernel 404s it) and fell back to `[kernel.model]`, which is undefined for the
  ambient client; the `!id.includes("/")` filter also gutted legitimate
  namespaced ids; (2) answers went through `KernelClient` `/v1/messages` (also
  404) instead of the tenant's actual provider - chat always worked because it
  routes via `gateway.complete(tenant, ...)`. Now: discovery is a tolerant chain
  (explicit models > tenant.provider.models > provider/kernel catalogs at
  `/models` and `/v1/models` > configured model), the roster never holds falsy
  ids, answers route through the tenant's provider with a per-model override
  (kernel-kind tenants keep the per-model KernelClient contract pinned by
  kernel.test.js), usage is summed per answer, an all-failed council THROWS 502
  with per-model errors, and `Gateway.complete` gained `strict` (no mock
  fallback for deliberation surfaces). Regression pack:
  tests/council-routing.test.js 3/3 (catalog discovery with slash ids, usage
  summed 15/21, 502 on all-failed, 502 on no-working-model).

## [0.43.28] - 2026-12-08

### Fixed

- **Alert-to-inline conversion (13 sites, frontend/app.js):** every `alert()`
  on core actions is now `inlineFail`/panel-status or `showBanner` (non-blocking,
  automation-visible). The six-behavior CDP probe suite proved alert() is a
  silent failure in this SPA: probes auto-accept dialogs, so a click that
  "responded" only with an alert() looked like a dead no-op. Converted: council
  + subagent empty-input validation (now the panels' own status text), both
  approval_required notices, the manual tool-run result, sandbox
  rollback-without-snapshot, objectives-run success, five per-action catch
  failures (`alert(err.message)`), the device-register gate, Ed25519 signing
  failures, and the tenant-switch prompt.
- **Positive feedback on the add forms:** Add fact / Add task now announce
  "Fact added." / "Task added." via banner - the list reload alone was the only
  success signal. (This was the UI half of the silent probe finding; the backend
  half was the v0.43.27 tenant-scope P0.)

### Changed

- **Verify gate extended to the repo-root `tests/` suite** (15 files, 87 tests,
  previously run ad hoc and ungated): `tools/verify.mjs` now runs both suites
  sequentially and asserts both. VERIFY = 99 + 87 = 186 tests.
- Tracked `tests/tenant-write-scope.test.js` (P0 regression pin for the
  v0.43.27 tenant-scope fix; was sitting untracked).

## [0.43.27] - 2026-12-08

### Fixed

- **Tenant-scope P0 (cross-tenant write hole):** eight POST/PUT handlers resolved
  the tenant from the request body's `tenantId` first (`store.getTenant(b.tenantId ||
  "demo")` at the tasks/memory writes; six more `(b.tenantId && ...) || tenantOf(req)`
  body-first sites at flow-rules/manifest/connectors/spaces/objectives). The UI never
  sends `tenantId`, so every probe add silently landed in tenant `"demo"` while the
  UI cleared the form as if it had succeeded - the backend twin of the silent UI
  failures, and a real tenant-isolation breach for any caller that supplied a foreign
  id. All eight now use the fail-closed `tenantFromBody(req, b)` contract (body >
  query > pin, 403 on pin mismatch, 404 on unknown tenant). Live round-trip verified
  (fact persists in the pinned tenant, `"demo"` gains nothing). Probe key purged from
  production.
- **Verify-gate flake (intermittent "tenant not found" behind `tools/stream`):**
  `backend/test/kernel.test.js` and `backend/test/tenant-isolation.test.js` booted
  the real server without `ANGELAGENT_DB`, so they shared the default
  `backend/data/angelagent.json` with each other while `npm test` ran the files in
  parallel processes - interleaved saves evicted each other's in-memory tenants
  mid-run (~1-in-3 VERIFY failures). Both now isolate their store on a temp DB before
  the server import. VERIFY OK x3 (99/99).

# Changelog
## 0.43.26 — 2026-12-07

- **Cross-lane capture + finish: R-6 landed live-but-broken, three contracts shipped test-only.** The parallel lane deployed its R-6 stakeholder-import work to production AHEAD of committing it (host ran code the repo didn't have — any redeploy would have silently regressed it). Captured verbatim from production (pure additions: +62 app.js, +62 server.js, +40 index.html, +3 test files) and FINISHED what it shipped incomplete:
  - **R-6 stakeholder import** (section 12.3 existing-circle step): the deployed routes called `store.findStakeholder` etc. — the store surface had never been written, so `POST /api/stakeholders/import` 500'd **on production**. Implemented the full surface (`put/get/list/find/deleteStakeholder`; dedupe key = email, else name+phone, per their contract) in `store.js` — `SqliteStore` inherits it (schema source of truth stays `emptyDb()`, now with `stakeholders`). Teardown cascade purges them (tenant-owned). `tests/stakeholder-import.test.js` green.
  - **Teardown contract union** (both chains pinned different rails): THEIR rails now real — `400 tenantId required`, `404 unknown`, **`409 last tenant`** (the registry never empties — a stray cascade can't reduce a deployment to zero tenants), `tornDown: true` response alias, audit action reconciled to the shipped `tenant.deleted` (one audit row per event; their `tenant.teardown` name folded in). MY rail kept — the exact-match `confirm` stays on the irreversible path (their tests carry the one-field adaptation). Both chains' test files green (5/5).
  - **`needTenant()` class fix** (found by their audit-survival test): `tenantOf()` returns null for a present-but-unknown tenant and 20 handlers dereferenced `t.id` straight away — a torn-down tenant's scoped read was a **500** instead of a clean 404 (`GET /api/audit?tenant=<gone>` was the pinned symptom). All 20 retrofitted through the 404-fulfilling resolver.
  - **R-4 key custody vault** (their pinned contract, implemented): the "place to PUT the keys" — a browser-side localStorage vault (`angelagent:keycustody:<tenant>:<agent>`) with per-row "Save to custody" on the one-time capture panel, recovery import (paste PEM), export file, remove. Security posture pinned by test: the module makes **zero server calls** — private keys never leave the browser (the server keeps public halves by design). `tests/key-custody.test.js` green (3/3).
- **Dual-agent audit of the merged build** (Muse.ai internal-browser + CDP pass): **no regressions** — zero uncaught exceptions, zero console entries, expected 401s only (15/23 requests = the gate working); the Dec-6 silent-no-op class verified fixed across the board. Four findings closed in 0.43.25 (`Load tenants failed:` prefix, friendly JSON-parse message on provision, the R-2 notice's own in-place "Run heartbeat now" button, and the `angelagent-version` bundle meta + Frontend-bundle health row).
- Suites at the landing: `tests/` 86/86, `backend/` 99/99 (VERIFY OK). Version trio synced (VERSION.md, package.json, bundle meta).




## 0.43.26 — 2026-12-07

- **R-6 - the section 12.3 existing-stakeholder import (the last remaining
  rehearsal gap).** The onboarding import step reconciles a business's
  EXISTING circle of clients/partners/contacts (from their prior CRM) into
  the tenant: `POST /api/stakeholders/import` accepts a CSV text blob
  (name,email,phone,role per line; header row skipped) or structured
  items[], and reports added / reconciled / rejected counts. Re-imports
  RECONCILE by dedupe key (email, else name+phone) instead of duplicating
  (idempotent by design: `reconcileCount` tracks the passes; reconcile
  fills in newly-provided fields). Rails: name required (nameless rows are
  rejected and counted, never silently dropped), 500-row cap per request.
  `GET /api/stakeholders` lists the circle; `DELETE /api/stakeholders?id=`
  removes one (cross-tenant removal refuses). All routes carry the
  unknown-tenant 404 guard (the v0.43.25 lesson) and the full audit trail
  (`stakeholder.imported/removed` with counts + source). Admin panel: CSV
  textarea + source field + import button + result summary + reconciled
  list with per-row remove (the UI-representation rule).
  tests/stakeholder-import.test.js: import -> reconcile -> isolate ->
  remove, the rails, the fail-closed path, and the UI surface by name.
- **Docs freshness:** the rehearsal-gap lines naming R-2/R-5 as open are
  closed (both shipped); R-6's lines now point here. All six rehearsal
  gaps (R-1 signup, R-2 disconnect bureau, R-3 teardown, R-4 key custody,
  R-5 work accounts, R-6 stakeholder import) are SHIPPED.

## 0.43.25 — 2026-12-07

- **SECURITY: messaging-plane tenant attribution fixed (found independently by BOTH chains; merged union).** All three `registerAgent` call sites dropped `tenantId`, so every provisioned agent landed in `"default"` — the messaging plane's cross-tenant send denial compares `agent.tenantId`, which made the 403 unreachable between two DIFFERENT tenants' agents, and per-tenant flow rules resolved against `"default"`. Fixed at the source in the merge: `provision.js` stamps the hierarchy's tenant (both chains landed the same fix — pre-warm chain's `tenant.id` + probe chain's `h.tenantId`, one survives), connector-claim stamps the pairing tenant, and `/api/agents/register` carries the UNION of both hardenings: the GAP-1 pin check (probe chain — a pinned credential can no longer spoof `tenantId` into another tenant's plane, `deny-because-scoped` 403) AND the no-silent-`default` scope resolution (pre-warm chain — body wins only for unscoped operators, else `tenantOf`, else fail closed 400). Live symptom that exposed it (probe chain): the Admin inventory counted 0 agents while teardown purged 2. Adversarial pack +2 tests (cross-tenant envelope 403 / same-tenant 201 / register-spoof 403). Connector-test fixture now attributes its coordinator to the pairing tenant (it was depending on the bug). `deploy/repair-agent-tenants.mjs` re-stamps existing registry rows on the host (dry-run default, `--apply`).
- **v0.43.24 live probe** (`tools/cdp-probe-teardown.cjs`, dedicated CDP tab): R-4 keys panel verified live (copy/show/download, keys as text nodes, 0 innerHTML), R-3 inventory + typed-confirm teardown verified live end-to-end through the UI (`deleted — purged 2 agents, 1 audit`, re-delete 404 tombstone-clean), test tenant self-cleaned.
- **Cross-lane divergence landing.** A parallel lane chain (v0.43.20-24)
  reimplemented R-3/R-4 and shipped operational fixes while a second chain
  held four unique items. This landing cherry-picks those four onto the
  v0.43.24 tip (rescue tags preserve both chains). Landed:
  - **R-5 work-account surface** (`POST /api/work-accounts` capture +
    `POST /api/session` mint; section 12.3 #5 binding semantics - pin on
    first use, binding-mismatch 403, unknown addresses fail closed 404;
    Admin capture form + list + mint/remove; cross-tenant isolation
    pinned; tests/work-accounts.test.js)
  - **R-2 disconnect bureau notice** (a connection that recently went
    quiet says so in the admin queue instead of silently degrading;
    tests/disconnect-notice.test.js)
  - **Heartbeat pre-warm automation** (provision runs a self-closing
    two-leg pre-warm and reports it; the last manual pre-flight step is
    gone) + its P1 tenant-isolation fix (tests/tenant-isolation.test.js)
  - **`/api/agents/register` hardening** (body-spread tenantId fails
    closed; tests/agent-register-hardening.test.js) - merged with the
    probe chain's pin check above into one union contract
- **Version-collision note (governance):** the two chains independently
  used v0.43.22/0.43.23 AND v0.43.24/0.43.25 numbers for different work.
  The changelog is the arbiter: per-pick version bumps were dropped and
  this landing is v0.43.25 as a whole (both chains' entries live under it).
  Rescue tags: `rescue/local-chain-v04323`, `rescue/pre-rebase-5d5dcc8`.

## 0.43.24 — 2026-12-07

- **R-3 tenant teardown** (ONBOARDING.md rehearsal finding): `DELETE /api/tenants/:id` with fail-closed guards — typed exact-match `confirm=<tenantId>`, GAP-1 pin semantics (cross-tenant token → 403 `deny-because-scoped`), connector tokens refused outright (a paired extension is never tenant admin), operator-only cross-tenant deletes, 404 on unknown ids. One `Store.deleteTenantCascade` purges every tenant-owned surface (sessions+messages, tasks, approvals, facts, checkpoints, connectors, agents, channels, secure messages, replay nonces, pairing codes, connector tokens, spaces, workspace tree) and leaves exactly one `tenant.deleted` audit tombstone with the counts. Sibling-prefix safety proven ("acme" teardown leaves "acme2" intact), idempotent, re-provision after teardown works (no stale 409). Admin UI: tenant inventory (`GET /api/tenants`, safe fields, pinned callers see only their own row) + Teardown action with typed confirmation and inline purged counts.
- **R-4 agent-key capture UI**: the Admin provision path no longer says "check the network response" — provisioning now renders the credentials-once panel (copy per layer, show-on-demand, and a vault-ready Download-all-keys .json) with keys as text nodes only (h()/fill(), no innerHTML).
- `Store.save()` atomic replace gains a bounded retry on Windows transient-lock errors (EPERM/EACCES/EBUSY on tmp→db rename — hit in tests and on the dev host; after 5 attempts the error surfaces honestly).
- Suite 97/97 (was 95) — `backend/test/tenant-teardown.test.js` (2 tests: cascade unit + live route guards) wired into the suite runner and the verify gate. VERSION.md was drifting (0.43.12 while commits said 0.43.23; runtime reads it via version.js) — resynced, backend/package.json follows.
- Flake killed: `kernel.test.js`'s MCP stdio test slept a fixed 1200ms before asserting on responses — a contended box boots mcp-server.js slower and failed with `serverInfo.name undefined`. Now waits for the last response (id 3) with a 15s deadline. VERIFY OK x2.

## 0.43.20 — 2026-12-06

- (Cross-lane, merged + re-verified this lane) **R-1 self-serve signup**: landing-page signup over the proven provision contract; R-1 runs pre-credential (connector/claim precedent) + an invite-only admission gate. Shipping lane claimed 67/67; re-verified green on merge (signup-selfserve suite 4/4).

## 0.43.19 — 2026-12-06

- **Idempotency probe** (`deploy/idempotency-probe.mjs`) — permanent live proof of the v0.43.18 retry contract against production, with an INDEPENDENT Ed25519 implementation (proves the wire, not the library): first delivery 201, identical resubmit 200 + `duplicate:true` + same id, forged same-nonce 409, one-delivery invariant holds. **LIVE RESULT: CLEAN 4/4 on unitedbeats.net.**

## 0.43.18 — 2026-12-06

- **Idempotent envelope re-delivery** (fixes the connector retry path — the "nonce missing or replayed" live-demo lead): identical (sender, nonce, signature) resubmissions now converge on a minimal `duplicate: true` ack with the ORIGINAL id (200, nothing stored, no kernel-bus re-bridge); a seen nonce under a DIFFERENT payload stays a hard 409 (real replay/tamper). Ed25519 determinism makes "identical signature = identical envelope" provable; legacy pre-upgrade nonce records fail closed. §12.3 #2's "one envelope, one delivery, ever" invariant now HOLDS UNDER RETRIES (stronger than the old mechanism); spec text updated. kernel 51/51, connector 20/20, sweep 29/29 (100/100).


## 0.43.17 — 2026-12-06

- pgvector fail-soft fault harness (`backend/test/pgvector-failsoft.test.js`, F-PV1..5: psql missing / DB outage / garbage rows / hang-kill / recovery) — the last named backlog gap closed, 5/5. `PgVectorStore` gains an injectable exec `timeoutMs` (test seam, default 15000 unchanged).
- Fixed the SSO tamper flake in `kernel.test.js`: `good.replace(/.$/, "x")` was a no-op 1-in-16 (base64url last char carries 4 real bits; "x" = nibble 0xC + pad bits) — tamper now flips the signature's FIRST char. 30/30 clean; kernel 51/51.


## 0.43.16 — 2026-12-06

- `docs/MEMORY_CUTOVER_RUNBOOK.md`: mechanical post-soak cutover procedure (pre-flight, flag flip, model-path verification, blend recalibration 0.7/0.3 with 3-probe acceptance, eager/lazy backfill, 24h soak, one-command rollback).


## 0.43.15 — 2026-12-06

- install.sh approves sharp/protobufjs transitive scripts (npm v11 gate) + host pre-warmed; model runner live+dark on hetzner.


## 0.43.14 — 2026-12-06

- Embed model runner built + baselined (consensus step 2): `deploy/embed-model-runner/` (MiniLM 384-dim, zero-dep backend preserved via CLI spawn), semantic sanity 4/4, model 0.69 vs hash 0.20 on identical phrases, p50 666ms.


## 0.43.13 — 2026-12-06

- Soak v2 clock restart (Robert ruling: day 1 = 2026-12-06, SOAK-OK 8/8) + host disk cleanup 10G -> 12G free (cutover margin gate MET; live DBs untouched).


## 0.43.12 — 2026-12-06

### Added (carried from the parallel Muse lane)

- **Frontend silent-dead-end sweep (Bobbi CDP probe, commit 5aede59).** The dead `#newChat`/`#sideChat` buttons now route through a guarded `startChat`; checkpoint/subscriber lists show no-session inline messages with catches; `subagentBtn` is label-first with inline failures; `refreshApprovals` self-guards (no more unhandled 401s overwriting caller banners); `spaceForm`/`exportBtn`/`manifestBtn`/`pushTestBtn`/`wsSave` all have catches; `chanForm`/`msgForm`/`connForm` moved from `alert()` to banner/inline; `coordBtn` shows inline failure; `gwSave` alerts became banners; provision/flow-save reject empty JSON pre-flight; sandbox create reports full-sentence failures; the boot tail resolves `#chatStatus` instead of sticking on loading. Suite 101/101 green with the sweep included before carrying it to origin.

### Fixed (hygiene)

- **Repo-root stray artifacts archived nondestructively** into `logs/` (the established run-artifact home, shared by both lanes): the tracked stray file `0` (a captured command-substitution accident from 12-03) is now `logs/stray-artifact-0-20261203.txt` via `git mv` (history preserved); the untracked crash-stderr captures `boot-probe.txt`/`tests-last-run.txt` are now `logs/boot-probe-20261205.txt`/`logs/tests-last-run-20261205.txt`. Zero code references existed to any of them (verified before moving).

### Security (tooling)

- **agent-browser's bundled Chromium updated 141 -> 158** (it was 1,162 CVEs behind stable). The install ran at below-normal priority per the throttle rule and completed despite the harness wait timing out at 10 minutes — verified by the version warning disappearing on launch. Lesson: a timed-out wait is not a failed install; check the artifact's state before repeating.


## 0.43.11 — 2026-12-06

### Fixed (audit P2: first-paint "Loading..." lies)

- **Honest loading states.** Four status chips (`#sandboxCaps`, `#memBackend`, `#systemStatus`, `#aggregates`) shipped with static "Loading..." text that claimed fetch activity in views you had never opened — nothing was loading, and if you never opened the view the lie stayed on screen indefinitely. The static text is gone (first paint shows an empty chip); the loaders (`loadSandbox`, `loadMemory`, `loadSystem`) now set "Loading..." only during their real fetch window, where `fill()`/`statusFail()` resolve it within the load. Same honesty rule as the v0.43.3 status-node work: every loading claim is true while it is displayed.

### Verified

- Suite 101/101; live check of the first-paint/open states follows this deploy.


## 0.43.10 — 2026-12-06

### Fixed (audit P2: tenant switch ate unsent drafts)

- **Unsent-draft guard on tenant switch.** "Switch tenant" reloads the dashboard to re-resolve branding/sessions/memory/prompts — and silently discarded any composed-but-unsent message (real data loss, just from wanting to look at another tenant). The switch now checks the composer first and asks INLINE (\"⚠ Switching tenants discards your unsent draft (N chars)\" + Switch anyway / Stay here) — no modal `confirm()`, which blocks CDP/automated browsers (the same reason approvals use the confirmButton pattern). The guard arms on first click and disarms on Stay or on a confirmed switch; an empty composer switches immediately as before. Switch mechanics unchanged and still open-redirect-free (URL rewrite + reload, no navigation target).

### Verified

- Suite 101/101; live CDP check of the guard follows this deploy.


## 0.43.9 — 2026-12-06

### Fixed (found by live CDP QA of the v0.43.8 panels)

- **Boot preemption killed the new advisory surfaces on gated deployments.** The v0.43.8 wiring put `renderPushSubs()`/`authStatusBanner()` at the END of the boot IIFE — but on a gated deployment `loadTenant()`/`/api/sessions` throw 401, so the IIFE died before the calls ever ran: the push-subscription list rendered **empty exactly where operators need it** (gated prod) and the auth-status banner never appeared (the older 401 banner was all that showed). Both calls are now first in the IIFE, before any 401-throwing await. The live browser check caught this in minutes; the 101-test suite could not, because the suite exercises ungated boots.

### Verified

- Suite 101/101. Live CDP re-verification of both panels on gated production follows this deploy.


## 0.43.8 — 2026-12-06

### Added (route-vs-UI audit gap closure — the 47-route cross-check P2/P3)

- **Auth status at boot (P2):** `/api/auth/status` was an orphan route — nothing surfaced whether the workspace is gated or how. The boot sequence now fetches it and shows a calm `.banner.info` notice on gated deployments ("Workspace is gated (mode). Calls need header.") so a 401 is never a mystery; public tenants stay silent. Advisory-only: a failure there never blocks boot.
- **Admin push-subscription list (P3):** operators could only see a COUNT before pruning. `/api/push/subscriptions` now returns a masked read model — push-service origin + device metadata + an opaque 12-char ref, never the raw endpoint (it embeds a secret push-service token) or keys. The Web Push panel renders the list with per-row Unsubscribe; pruning goes by ref (`store.removePushSubByRef`). New gate asserts the response contains neither the endpoint token nor the keys.

### Fixed

- **`deploy/soak-daily.sh` retry hardening:** a single failed ssh connect (the known wake-time network race) used to cost a whole soak day and silently break the 7-day chain — this is exactly what ate 12-04 and 12-05. Three attempts with backoff now absorb the race.

### Docs / governance

- **SOAK LEDGER GAP:** the mirror ledger has day 1 (12-03, accepted after iteration) and day 4 (12-06, accepted ×4) but zero entries for days 2–3 (12-04, 12-05 — the ssh failures). The 7-day tenant-zero soak is NOT a consecutive run and the consensus gate "soak closes 2026-12-10" is invalid as stated. Pending Robert: restart the count from 12-06 (honest close ~12-13) or accept a documented 5-of-7 with the gap named.
- Recorded two environment gotchas to L2 memory: Git-Bash `MSYS_NO_PATHCONV=1` is required for Windows CLI flags (`schtasks /query` silently became an invalid-argument error that faked a "task missing" diagnosis), and this changelog's header format drifted to `## <ver> — <date>` while release automation still targeted `## [Unreleased]` — making version-bump writes silent no-ops. Both fixed.


## 0.43.7 — 2026-12-06

### Added (multi-model consensus step 1 — embedder seam, FLAG-OFF)

- **`backend/src/embedder.js`:** a real-embedding-model path behind the existing `embedText` seam with the deterministic hash embedder as the degradation fallback. Model inference runs in an external binary via CLI transport (`ANGELAGENT_EMBEDDER=model` + `ANGELAGENT_EMBEDDER_BIN`/`_ARGS`, stdin text in, 384-float JSON out, 2s timeout) so the backend stays zero-dependency. Any transport/timeout/shape failure degrades to hash: model down is never data loss and never a dropped write.
- **The no-mix rule (adopted from the dissent):** facts stamp `embeddingModel`; search only cosine-scores within one embedder's vectors. `putFact`/`searchFacts` are async (5 call sites updated); both stores inherit the seam. Export projections strip `embeddingModel` alongside `embedding`.
- Six new gates in `backend/test/embedder.test.js`: flag-off parity (byte-identical hash vectors), real CLI transport, missing-binary and garbage-output degradation, the no-mix rule, vector-free search results. Suite 100/100.

### Notes

- Production cutover stays flag-gated on the tenant-zero soak close AND the 12GB disk-margin gate (the consensus dissent conditions, adopted). This release deploys flag-off code only.


## 0.43.6 — 2026-12-06

### Fixed (stale-client class at the source)

- **SPA cache headers**: the frontend was served with NO cache headers (bare `app.js` tag, node static handler sent none, nginx proxied without any), so browsers and proxies cached builds heuristically and kept serving old code after deploys — Muse.ai's external browser still ran the pre-fix frontend after the audit fixes were live and concluded the deploy failed. Now `cache-control: no-cache` at every layer: the backend static handler (cheap 304 revalidation), the managed nginx vhost (belt), and the network-first service worker (third layer). Same class as the v0.30.1 PWA staleness freeze.

### Verified

- `cache-control: no-cache` confirmed live on `app.js` and `/` (both layers emit it); backend suite 94/94 green (an initial 2-failure run was a deploy-restart race, clean re-run 0 fail).


## 0.43.5 — 2026-12-06

### Fixed (dual-agent audit — gated-state silent failures)

- **Per-action inline failures**: a shared `inlineFail()` helper renders every action failure in its own region with the actionable gated hint — Add fact, Search, Add task, Add objective, and Council. Muse's external sweep flagged these as silent no-ops in the unauthenticated state while three other actions surfaced errors inline (“the inconsistency is the tell”); the pattern is now applied everywhere.
- **Ask-council stuck state**: `#councilOut` stayed at “council deliberating...” forever on failure; now resolves to `Council failed: …`.
- **Composer draft preservation + inline failure rows**: the draft used to clear before any send attempt, so failures ate the user's text; now session-start failures show “⚠ Couldn't start the chat…” and send failures show “⚠ Send failed…” as thread rows, and the draft is restored.
- **Dead Transcript link**: the default `href="#"` jumped to a fresh app instance (wiping state) when no session was selected; the link is now inert (`aria-disabled`) until a session gives it a real URL.
- **Named failures** for demo tool hooks, device register, and coordinator claim (previously bare rejections).
- **Memory panel copy honesty**: “search by meaning / combines keyword and vector ranking” overpromised — production runs the local-store backend (`vectorSearch: false`). The copy and tooltip now state vector ranking activates with the Postgres (pgvector) backend.

### Verified

- Live on production via an in-page 401 mock (zero side effects): inline errors in all named regions, council unstuck, drafts kept, transcript inert without a session, named demo banner — 8/8. Local Edge-CDP sweep: 0 findings across all 4 views (authenticated), 145 tooltips.

### Housekeeping

- Repo sanitization: HyperNexus submodule corrupt-pack recovery (interrupted-fetch damage; corrupt 550MB storage archived per nondestructive policy, fresh fetch landed at the pinned `c5b11175`), nested `lumbros.me` synced to `a6dae87`.


## 0.43.4 — 2026-12-06

### Fixed (VM guest polish + a real build bug)

- **Stale guest-agent in images**: `build-pg-rootfs.py` copied a prebuilt `~/vmtest/guest-agent` instead of compiling `guest-agent.c` — image builds silently shipped an old agent and C-source edits never landed in the image (found by strings-grepping the artifact for the new guard string: zero hits). The build now compiles from source on every run (`gcc -O2 -static -Wall -Wextra`).
- **Guest boot warning**: the INIT mounted devtmpfs unconditionally over the kernel's own mount (`Resource busy` on every boot); now guarded via `/proc/mounts`.
- **Postgres crash-recovery noise after destroy/reboot**: two layers — an INIT shutdown trap (SIGTERM/SIGINT → `pg_ctl -m fast stop` → sync → poweroff) and a clean-shutdown guard in guest-agent.c so any `reboot`/`halt`/`poweroff` command stops postgres first (`pg_ctl` refuses root, so it runs via `su pg -c` like the INIT). Note: plain `reboot` is a busybox no-op in this guest; `reboot -f` is the working restart path.

### Verified

- `deploy/guest-boot-verify.sh` (new — all three checks in one loop) passes end-to-end in the WSL Cloud Hypervisor stack: clean boot (marker + no warning), postgres accepting, and a guarded `reboot -f` cycle with the recovery count unchanged and the clean-stop count grown. Assertions are counts-based because CH serial files truncate per boot.


## 0.43.3 — 2026-12-06

### Fixed (estate keep-green — audit P2, silent-failure class)

- **Honest status placeholders**: `loadMemory` had no catch — a gated (401) facts call killed the function before either status node updated, leaving `Loading…` forever; the admin catch forgot `#aggregates`; `loadSandbox`'s forgot `#sandboxList`. All six status nodes now resolve to truth via a shared `statusFail()` helper (“X: gated — paste the gateway token in Config → Gateway token”, with tooltips). Verified live with an in-page 401 mock (zero side effects): 6/6 honest, 0 stuck.
- **Soak schedule observability**: `TenantZero-Soak` (Windows task, 09:00) existed but its execution was unproven — 12-04/12-05 produced zero ledger lines (silent ssh failure in the hidden task console). `soak-daily.sh` now tees every run to `logs/soak-daily.log` with a 20s ConnectTimeout; fired the task live and proved the full path (SOAK DAY 4: SOAK-OK 8/8, mirrored to J:, RESULT: OK).

### Verified

- **B2 formal close**: per-action feedback proven — success renders results inline (facts list grows, backend status renders), a forced in-page 500 shows the banner (`Request failed (500): … on /api/memory`), empty submit is blocked by native HTML5 validation. One labeled `qa-audit-test` fact remains on the demo tenant (no fact-delete API exists).
- Submodule: HyperNexus → `c5b11175` (memory_search routes query to kernel FTS — list+filter silently missed older memories).


## 0.43.2 — 2026-12-06

### Added (audit tooling — process hardening, within the capability freeze)

- **`tools/cdp-audit.cjs`**: reusable dedicated-tab Edge-CDP sweeper (Runtime/Log/Network/Page telemetry, per-area render checks, non-destructive payloads, gateway token injected from a file — never through stdout/reports). Closes the class of "UI rebuild never exercised in a live browser" gaps.

### Fixed (audit findings)

- **favicon 404 on every page load**: the PWA webmanifest had no `icons` array and the frontend had no icon files at all. Added `favicon.svg` (vector, zero-dep) + `<link rel=icon>` + manifest `icons` (any/maskable). Post-deploy re-sweep: 0 findings.

### Verified (dual-agent E2E, consolidated)

- Local Edge-CDP sweep of v0.43.1 in production: 0 console errors, 0 uncaught exceptions, 0 4xx/5xx, all four areas render with content, 145 tooltips, honest search-mode label live (`keyword/fts`, vector OFF).
- Muse.ai cross-check (12-05 unauthenticated run, B1–B8) cross-verified against current build: B1/B5 fixed (B1 proven live by its alert() blocking automation), B4 not reproducible (placeholder-in-hidden-view artifact; authenticated per-view sweep = 0 stuck), B2/B3 addressed by v0.43.0 per-action feedback. B7/B8 absent in current build.
- Soak day 4/7: SOAK-OK (8/8) — and the off-host ledger mirror (dead since day 1: 9 host lines, 0 mirrored) repaired and seeded with full history.


## 0.43.1 — 2026-12-06

### Added (A2A_EXTENSION_SPEC §12.3 #5 + #6 — the v0.2 remainder)

- **Multi-account binding (#5)**: a connector install binds ONE site account — claim carries `accountKey` (or the registry pins it on first use, audited as `connector.account_bound`). The account rides inside the signed body so it cannot be forged without voiding the signature. Fail closed on change at both gates: the worker refuses to sign (`account binding mismatch: the surface account changed`) before any key use, and the registry 403s on mismatch — including envelopes that carry no account (unprovable = not the bound account). The adapter stamps observations with `getAccountKey()` and refuses injection under a changed account (`account-mismatch`).
- **Per-adapter host scoping (#6)**: `connectors/extension/adapters/registry.json` declares each adapter's host scope in one auditable place. Tests enforce it bidirectionally against the manifest: every registry host ∈ manifest `host_permissions`, no scheme-wide wildcards (`<all_urls>`, `*://*/*`), and no manifest host left undeclared. Clock-skew tolerance already shipped in v0.43.0.

### Fixed (soak pipeline)

- **Off-host ledger mirror was silently dead**: `soak-daily.sh` extracts the JSON ledger line from the soak script's stdout, but the script only appended it to the host file — the grep matched nothing and `J:\backups\hetzner-\soak-ledger.jsonl` never materialized (host had 9 lines, mirror had 0). The line is now echoed; the mirror is seeded with full history and verified end-to-end.

### Verified

- Soak day 4/7: SOAK-OK (8/8). The host's day-1 ledger confirms (a) traceability + (b) authorization were the real soak failures — both closed by v0.43.0's audit-row work.
- Acceptance suite: 64/64 (incl. 3 new §12.3 #5/#6 wire tests + source proofs). Backend: 94/94.


## 0.43.0 — 2026-12-06

### Added (A2A_EXTENSION_SPEC §12.3 v0.2 safety class)

- **Session-identity binding**: observations carry `session: location.pathname`; replies fail closed on `session-mismatch`. Fixed the real bug this exposed: `muse.js` called `injectReply(msg.text)` dropping `msg.targetSession`, splicing the active window's path into a thread reply.
- **Cross-transport replay dedupe**: the same envelope resubmitted over any transport is refused (409) with exactly one delivery row.
- **Pairing mutual-fingerprint confirmation**: claim returns `registryFingerprint` + `extensionFingerprint` (16-hex) for out-of-band operator comparison (§12.3 #3 phishing counter).
- **Extension supply-chain pinning**: claim carries `extensionVersion`; `ANGELAGENT_EXT_DENYLIST` refuses known-bad builds (§12.3 #4).
- **Clock-skew window**: `ANGELAGENT_TS_SKEW_MS` tunes the acceptance window (floor = replay-safe 5 min).

### Fixed (suite reconstruction repair — the boot-based 35 had never run)

- **`t.after(t.end)` TypeError**: tests invoked node:test TestContext API on the harness object, killing all 16 connector cases on load; test blocks now bind the real context `(tt)`.
- **Invented mint contract**: `POST /api/connector/pair` requires explicit tenant and returns 201 (tests asserted 200 with no tenant).
- **Unregistered recipient**: `messaging.send` 404s unless the recipient agent exists; boots now register the coordinator the flow addresses.
- **tenantOf fail-closed drift**: tenant-zero calls to objectives/audit/memory/scheduler now carry `?tenant=` explicitly.
- **REAL backend gap**: objective work-item writes left no audit rows (tenant-zero soak criterion (a) read an empty log). `objective.created` / `objective.updated` audit rows now written at the API boundary.
- **Hang-proof teardown**: test `end()` races process exit against a 2s timeout with SIGKILL fallback — the unbounded `await once(proc, "exit")` on an already-dead child wedged the whole suite.

### Honesty correction

- The v0.42.x claim that reconstructed tests were "written with a hang-proof helper" was NOT verification — those files had never executed. Four bug classes of invented-API drift surfaced on first real run. Rule adopted: a reconstructed test file counts only after a green run.

### Verified

- Acceptance suite `tests/`: 60/60 (connector-v02 14, repo-surface 11, connector 17, tenant-zero 8, interop-probe 10) in ~4s with clean self-exit. Backend suite: 94/94.


## 0.42.6 — 2026-12-05

### Fixed (consensus: no silent fallbacks)
- **ONNX honest-disable**: the Memory view claimed "search backend: local-store (ok)" while semantic recall was silently degraded. `/api/memory/backend` now reports `vectorSearch`/`search` capability (ON only when the store provides it) and the UI names the mode: "keyword/FTS only - vector search OFF" + explanatory tooltip. Deliberately NOT "repairing" the embedder per the three-lane consensus; keyword/FTS stays the honest active mode.

### Added (docs)
- **ONBOARDING.md** — the tenant-zero runbook: pay -> credentials -> provision (key custody procedure) -> workflow -> export, with the R-0/R-1/R-3/R-4 gaps tracked explicitly. Every step grounded in the 2026-12-05 rehearsal measurements (37ms login, keys-once provision, working export).


## 0.42.5 — 2026-12-05

### Fixed (tenant-zero rehearsal, customer path only)
- **R-2**: "Gateway token saved for this browser." fired even for invalid tokens, leaving the customer gated with a success message. Save now probes the auth gate and reports `accepted` / `REJECTED (stays gated)` / `could not verify - server unreachable` honestly.

### Rehearsal trail
- Scorecard: `qa-audit-2026-12-05/REHEARSAL.md` (login 37ms, provision + export green via UI, findings R-1/R-3/R-4 recorded).


## 0.42.4 — 2026-12-05

### Fixed (E2E audit P2 batch — dual-agent audit 2026-12-05)
- **B1**: empty "Switch tenant" silently navigated to `?tenant=demo`. Now fails loud (alert + no state change); typed input (including "demo") switches as before.
- **F-2**: clicking the Approvals jump-link cleared every nav highlight (`x.id !== "apprNav"` excluded it from all entries). Now the jump keeps the current area highlighted — preserving the documented jump-to-panel semantics.
- **B7**: JSON textareas (flow rules, provisioning hierarchy) rendered at the default ~200px next to full-width inputs. `textarea:not(#input)` now spans the panel (composer excluded — flex-sized).
- **B8 (audit) closed as stale-build phantom**: push enable/test/unsubscribe feedback and the gateway-token save alert were already at HEAD during the audit; production then ran an older build. Verified present post-deploy.

### Audit trail
- Full report: workspace `qa-audit-2026-12-05/AUDIT-REPORT.md` (dual-agent: Edge CDP telemetry + Muse.ai internal browser, authenticated 18/18 API matrix, failure-injection sign-off).

All notable changes to AngelAgent. **`VERSION.md` is the single version source** —
it carries the authoritative, full-detail entry for every release (it feeds
`/api/health`). This file is the human-facing rolling summary; when in doubt,
`VERSION.md` wins.

Format: newest first. Dates are build dates; every entry here corresponds to a
git commit whose message carries the exact version number.

## [0.28.0] — 2026-12-01

### Added

- **Per-VM Postgres placement** (the SPEC B2 target): `PgVectorStore` guest transport (`ANGELAGENT_PG_AGENT_PORT`) runs SQL inside the user's VM via the vsock agent (base64-piped, quoting-proof); `/api/memory/backend` reports `postgres-in-vm`. Live proof: fact written through the API, found by search, and physically verified in the VM's database.
- `tools/guest-exec.mjs`: guest shell through the vsock relay with explicit agent-down reporting.
- Parallel lane's `local`/`ollama` provider adapter (gateway.js) with liveness probe — merged intact.

### Fixed

- Guest boot: plain-disk boots never execute `/init` (kernel search starts at `/sbin/init`, and busybox `--install`'s `/bin/init` hijacked PID 1). The pg-rootfs builder now installs init at both paths; first symptom was a silent busybox `Please press Enter to activate this console`.

## [0.27.2] — 2026-11-30

### Changed

- `deploy/start-all.ps1` auto-wires `ANGELAGENT_PG=on` when the Postgres dev cluster (:55433) is up — vector memory live by default (explicit `ANGELAGENT_PG=off` wins).

### Fixed

- `POST /api/memory` leaked the raw 384-dim embedding in its response (contract: embeddings never leave the API) — stripped + regression test.

## [0.27.1] — 2026-11-30

### Added

- `tools/cdp.mjs`: minimal CDP client for the Edge automation browser (targets/open/eval/post) with trusted-input composer posting for muse.ai/ChatGPT/Gemini coordination.

### Changed

- `deploy/start-all.ps1` auto-wires the sandbox driver (`cloud-hypervisor` + supervisor :8090) when the VM stack is up — Sandbox panel works out of the box.
- Service worker cache bumped to `angelagent-v3` so stale installs force-refresh to the consolidated dashboard.

### Fixed

- Edge CDP :9222 zombie listener (bound but refusing connections, no DevToolsActivePort) — automation browser restarted with identical flags; all three coordination lanes re-verified.

## [0.27.0] — 2026-11-30

### Added

- **Consolidated dashboard**: one page, four value-ordered areas (Console > Automate > Memory & Agents > Admin) replacing seven fragmented views; every control tooltipped.
- **Sandbox & VMs panel** (Automate): full lifecycle UI — create, in-guest exec, snapshot, rollback, pause, resume, destroy — for both the workspace dev cell and real Cloud Hypervisor microVMs.
- **Audit log viewer**, **session checkpoints + subagent list**, **agent heartbeat**, **channel create/join**, **connector delete**, **push unsubscribe**, **memory-backend status** panels (all previously API-only).
- **System tray** (`deploy/tray/AngelAgentTray.ps1`): stack status + start/restart/stop for backend, ProxyGW, Postgres, WSL VM stack; run tests; "Quit ALL servers & exit".
- **Orchestrators** `deploy/start-all.ps1` / `deploy/stop-all.ps1` (BelowNormal priority everywhere); `deploy/README.md` script map.

### Changed

- Frontend rendering is now innerHTML-free (DOM builder + textContent) — XSS is structurally impossible; localStorage identity parsing is defensive.
- Destructive actions use a two-step inline confirm (arm → fire) instead of modal `confirm()` dialogs.

### Fixed

- Sandbox `pause` was one-way — added `resume` lifecycle action + API route.
- Fresh-VM exec raced the guest-agent boot window (`execGuestWithBootRetry` now retries only the not-ready signal).
- Stale pre-rename ("ironbeat v0.11.0") backend process was still serving on :4173 — restarted with current code.

## [0.26.0] and earlier

See `VERSION.md` — it holds the complete entry for every release back to 0.1.0
(2026-11-23), including test counts and live-verification notes for each.

## [0.29.0] — 2026-12-01

### Added

- **Whitelabel admin API** (plan A2): `GET/PUT /api/tenant/brand|persona|roles`, fail-closed via `validateTenant` (400 returns the exact error list) with role shape gating and audit on every change.
- **Whitelabel identity panel** in the dashboard Admin area: brand form (live re-theme), tenant persona, role editors with tool allowlists.
- `docs/ai/testing/PARITY.md` (A6): muse.ai parity table — 22 done / 6 partial / 6 missing, every row citing a real endpoint.
- `docs/ai/testing/README.md` testing-doc template + suite status record.

## [0.30.0] — 2026-12-01

### Added

- **MCP client runtime** (plan A9): `backend/src/mcp-client.js` — JSON-RPC 2.0 over stdio (NDJSON) and streamable HTTP (JSON/SSE), MCP handshake, paginated `tools/list`, `tools/call`, hard timeouts, non-throwing probe.
- `mcp-stdio` connector kind (`command`/`args`, metachar-safe), `GET /api/connectors/{name}/tools`, `POST /api/connectors/{name}/call` (owner-driven, audited), real MCP handshake probes for `mcp-*` kinds.
- Connectors panel UI: transport selector, command/args inputs, per-connector Tools inventory + Call form.
- `backend/test/mcp.test.js` (6 tests: stdio round-trip, HTTP JSON, SSE id-matching, probe degradation, timeout rejection, registry shape rules).

### Fixed

- **PWA staleness bug**: the service worker served the shell cache-first, freezing clients on old `app.js` with no update path — now network-first with cache fallback and old-cache purge (found live when a UI change never appeared).

## [0.31.0] — 2026-12-01

### Added

- **`docs/MUSE_INTERNALS.md`**: deep analysis of Muse's published system prompt — 16 inferred internal mechanisms (push-based result bus, disclosed compaction, deferred tool namespaces, memory provenance, per-chat discretion files, worker etiquette, approval scope semantics, time-tag envelope, background self-improvement, delivery-verified promises, injection fencing + non-delegation security, in-place deliverables) mapped to AngelAgent with adoption actions.
- **`docs/SYSTEM_PROMPT.md`**: our own system-prompt baseline v1 — original wording covering identity, principles, principal/governance model, injection fence, approvals contract, memory/context discipline, delegation + agent-to-agent etiquette, scheduled-work discipline, writing style, security, safety hard stops, runtime-file conventions.

### Changed

- `PLATFORM_CORE_PROMPT` rewritten as the invariant governance layer distilled from the baseline (principals, approval scope, fencing, discipline, delegation, security, safety).
- Workspace seed files enriched into compact operating contracts (AGENTS/SOUL/USER/MEMORY/TOOLS/HEARTBEAT/PROACTIVE/SUBAGENTS conventions).
- **All 9 workspace files now compose into the system prompt** (was 5 — the baseline promised injection of every runtime file); `PROMPT_VERSION` 2.0.0.

## [0.32.0] — 2026-12-01

### Added

- **`docs/A2A_INTEROP.md`**: cross-implementation wire spec for agent-to-agent messaging — exact canonical-string bytes, Ed25519 details, validation order + error semantics (400/403/404/409), nonce policy, observation rules (non-principal coordinator), and the four acceptance gates (registry admission, tenant-scoped observation, flow-rule enforcement, non-principal coordinator) with required negative tests. Unblocks the format-level gap the HyperNexus kernel side flagged.
- HyperNexus submodule registered (`HyperNexus/` @ 83a5582).

### Changed

- `docs/MESSAGING.md`: status upgraded from lane-reported to **verified in-repo** (implementation + test coverage named), interop pointer added, decision gates listed.
- TODO.md: interop-proof items + the "rule once, on paper" Robert rulings sheet (sampling disposition, admission policy, Gate 2/3 approaches, Hermes-fork role, PWA/Core Console scope, harness submodules).

## [0.33.0] — 2026-12-01

### Added

- **`docs/CONSENSUS_2026-12-01.md`**: three-model consensus (Bobbi/Muse + Gemini + ChatGPT via Edge CDP orchestration) — unanimous 3/3 on substance: capability freeze, isolation ship-gate, interop proof with adversarial cross-implementation tests (Cross-Tenant Confused-Deputy Attack), fault/PII test criteria, tenant-zero production proof with binary acceptance, deferred parity list.
- **`docs/BOUNDARIES.md`**: source-of-truth & boundary matrix (Deliverable 0 — Gemini's addition) + hard boundaries + fault-injection backlog.
- **Gate mechanisms in `messaging.js`** (consensus item 3, shipped early): Gate 1 admission token (fail-closed when `ANGELAGENT_ADMISSION_TOKEN` set), Gate 2 tenant scoping (cross-tenant registration/send/join/observation denied + audited), Gate 3 flow-rule enforcement with visible rejection (`flow-rule violation` 403 + `message.rejected` audit entry). Employee-only topics never fan out to channels; employee-only channels are member-only (coordinators excluded).
- "messaging gates" negative test (suite now 65).

### Changed

- `docs/A2A_INTEROP.md`: validation table extended with policy checks 9–10 (cross-tenant, flow-rule) and gate-status section.
- `server.js`: messaging service wired with admission token + per-tenant flow-rule resolver.

## [0.42.3] — 2026-12-03

### Fixed (muse council critique — accepted findings)
- **Nothing fails silently, by construction**: global `error`/`unhandledrejection` hooks surface every unhandled failure in the banner (the re-check found per-action silence: pre-flight throws and raw-fetch paths bypassed the v0.39.2 banner) + the tool-stream fallback now shows its failure before recovering.
- **Signing policy in the extension worker** (the critique's "missing piece" — a non-exportable key is a signing ORACLE, not a vault): envelope-kind allowlist (surface never authors prompts), per-peer rate limit, user-inspectable sign log, and **wake-race fail-closed** (a key-rehydration failure refuses to sign; never falls back to an unsigned send).
- Lint blockers in extension code: `chrome` globals declared (webextensions env) + a duplicate object key removed.

### Docs
- **A2A_EXTENSION_SPEC.md §12** — the council critique response (binding for v0.2+): corrected key-custody property ("non-exportable via API; signing requires the live profile — an authentication factor, not a vault"), DOM tier demoted to observation + drafts with extension-chrome confirmations (`deliveredVia` promoted to policy input), six missed failure modes (session-identity binding, cross-transport replay, pairing-code phishing, supply chain, multi-account collision, least-privilege + clock skew), and the runtime foundation ruling (hermes via hyperharness, 3 conditions + a second-runtime conformance proof). Honesty correction recorded: the v0.39.2 QA claims are cited as partially-verified only.

## [0.42.2] — 2026-12-03

### Added
- **F6: pgvector degradation fail-soft** (the last docs/BOUNDARIES.md failure-mode item): with the vector backend dead (psql transport pointed at a binary that cannot work — a connection-refused shape), memory writes and searches stay 200 and the local keyword index answers. The full backlog is now executable evidence: F1 pause-mid-tool-call, F2 stream-death, F3 restart durability, F4 PII boundary, F5 noisy-neighbor, F6 vector-backend outage. Suite **94/94**.

## [0.42.1] — 2026-12-03

### Fixed (found by the v0.1 live browser demo — all green in tests, red in the browser)
- **CryptoKey survival**: `chrome.storage` JSON-serializes and kills CryptoKeys ("parameter 2 is not of type 'CryptoKey'") — the identity now lives in IndexedDB (real structured clone, non-extractable, survives MV3 worker suspension). This resolves spec §1.1 DECIDE: IndexedDB + non-extractable CryptoKey.
- **Shared core portability**: `Buffer` is Node-only — `envelope.js` now uses universal base64 (btoa-first) + a regression guard that shadows `Buffer` and round-trips anyway (93/93 suite).
- **MV3 worker suspension**: `setInterval` polling died with the worker → `chrome.alarms` wake loop (30s floor) + startup tick.
- **Injection targeting**: the worker pings tabs for a LIVE content script (orphans from before extension reloads never answer), hops past composer-less muse pages (`composer-not-found` = wrong tab), and keeps failed injections UNSEEN so the next tick retries.

### Demo record
- docs/A2A_EXTENSION_SPEC.md §11: the full live-demo evidence chain (loads in real browsers via `Extensions.loadUnpacked`, pairing live, leg 1 signed envelope observed with real signatures, leg 2 signature-verification proven via loud failure paths) + the site-access finding (new council DECIDE).

## [0.42.0] — 2026-12-03

### Added — Universal connector v0.1 (A2A_EXTENSION_SPEC §6 phase 1)
- **`connectors/extension/`**: the browser extension — MV3 manifest, background service worker (Ed25519 identity with **no private-key export path**, canonical §2.1 signing, bounded outbox, dual-source receive: local mailbox + kernel-bus pull, seen-id dedupe, loud failures via badge/notice), `envelope.js` shared pure core (identical canonical bytes in browser and Node), muse.ai adapter (harvest → signed `surface.observation`; `surface.prompt` → `focus-type-send` injection **verified against the DOM** — a failed verify reports `inject.failed`, never fakes), and the pairing popup.
- **Backend pairing surface** (`POST /api/connector/pair|claim|unpair`): one-time codes minted by the operator (10-min expiry, never logged), **loopback-only claim** (spec §4.2: no pairing over the network), per-install connector tokens that **pin to the pairing tenant** through the GAP-1 machinery (`deny-because-scoped` on any cross-tenant address), revocation kills the token dead.
- **`backend/test/connector-v01.test.js`** (acceptance gates 1+2): one REAL signed round-trip (surface → coordinator verified with the registry key; coordinator → surface verified locally before injection would happen) + negatives (one-time code, unsigned inbound rejected, tenant-pinned token, revocation). Suite **92/92**.

### Fixed (found by the live smoke)
- **SqliteStore hydration dropped new schema tables** (it hand-copied the table list instead of using `emptyDb()`) — the pairing API 500'd on the host while tests (JSON store) passed. Now hydrated through `emptyDb()` (single source of truth) + a regression test pinning the whole-key hydration.
- **`/api/connector/claim` is auth-exempt by design** (its one-time code + loopback check IS the auth — a claimant has no other credential yet); everything else still requires a credential.
- The extension pull must present `x-agent-id` (the confused-deputy scope check) — added to the worker's calls.

## [0.41.2] — 2026-12-03

### Added
- **Fault-injection suite shipped** (`backend/test/fault-injection.test.js`, F1–F5): the docs/BOUNDARIES.md failure-mode backlog is now executable evidence — F1 paused-mid-tool-call fails loudly + resume/rollback recover, F2 stream-death-mid-SSE closes cleanly (no hang), F3 restart durability (no lost/no duplicate runs), F4 PII/chat-content boundary (aggregates + audit never leak message content), F5 noisy-neighbor 429 isolation. Suite 90/90.
- Tenant-zero soak criterion (e) now RUNS the suite on the host every day (tested evidence, not a promise) — day 1: 8/8 SOAK-OK with 5/5 fault-injection green.

### Fixed
- node --test summary markers differ across versions (`# pass` vs `ℹ pass`) — the soak's parser accepts both (it saw 0/0 and false-failed on the host).
- Cross-lane doc consolidation: the two parallel connector specs merged into `A2A_EXTENSION_SPEC.md` (§8–§10 carry the adapter manifest, acceptance gates, repo layout, GAP-1 tie-in); `UNIVERSAL_CONNECTOR_SPEC.md` is a resolving stub.

## [0.41.0] — 2026-12-03

### Added
- **Tenant-zero 7-day SOAK is live (day 1: 8/8 SOAK-OK)**: `deploy/tenant-zero-soak.mjs` — the recurring real work item (a daily Music Fest coordination OBJECTIVE that the platform's own scheduler executes in its own session) + the consensus's daily acceptance criteria: (a) traceability, (b) every effectful tool execution approval-backed, (c) isolation spot-checks (the closed GAPs stay closed), (d) durability + backup health, (e) honest fault-injection status. Ledger: `soak-ledger.jsonl` (host) + mirrored to `J:\backups\hetzner-`. Scheduled: Windows task `TenantZero-Soak` daily 09:00 (`deploy/soak-daily.sh`).
- Objective creation is **upsert-by-title** (idempotent recurring work items — a re-post repairs a dead objective in place) and recurring schedules are **due on creation**, then reschedule +everyMinutes after each run (a daily item that waits 24h before its first run is a dead letter — found on soak day 1).

### Fixed (soak day-1 findings)
- Schedule-shape typo class: `createTask` now accepts a `nextRunAt` override so first-run semantics are explicit.
- Soak verdicts window to soak-era audit rows (pre-fix decision rows bled to demo's audit before v0.36.0 — known stragglers must not poison daily verdicts; documented in HANDOFF).

## [0.40.0] — 2026-12-03

### Added (Master Multi-Agent Architecture directive)
- **docs/UNIVERSAL_CONNECTOR_SPEC.md**: the formal spec for the universal browser extension/connector that lets Muse.ai, Grok, Dot, Duet and any web chat coordinate with local CLI/TUI/desktop sessions WITHOUT raw CDP. Builds on A2A_INTEROP.md (envelope unchanged): background SW holds the Ed25519 identity (private keys never leave the device), thin stateless per-site adapters translate DOM ⇄ signed envelopes, transport hierarchy native-API → MCP bridge → DOM fallback, pairing + key-custody + injection-safety model, observable failure modes, and 4 acceptance gates mirroring the interop proof's discipline.
- **SANITIZATION_LOG.md**: content-filter risk audit (directive §4). Repo is clean; two HIGH-risk items logged UNTOUCHED and escalated to Robert (the `hyperporn/` project dir rename and a `…shito…` filename in the HyperNexus submodule) per the safety rule (renames that risk breaking builds/submodules are ask-first).
- System tray located + running: `HyperNexus/go/tormentnexus-tray.exe` (PID verified).

## [0.39.2] — 2026-12-03

### Fixed (muse cross-check QA findings — its sweep ran without a gateway token and exposed the gated experience)
- **Failures are no longer silent**: every failed API call raises a visible global banner naming the failure; 401 shows an actionable "workspace is gated — paste the gateway token in Config" message; 429 gets its own hint. (Root cause of "Register device silently does nothing" and friends: uncaught api() rejections.)
- **Empty states on 11 lists** (tasks, objectives, sandboxes, memories, approvals, channels, agents, audit, spaces, flow rules, inbox) so an empty tenant and a failed load are distinguishable.
- Sidebar footer no longer truncates mid-sentence (shortened + wrap).
- Security cross-check PASSED: the Gateway token view never exposes secrets in cleartext (confirmed by the independent sweep).

## [0.39.1] — 2026-12-03

### Fixed
- Re-provisioning a tenant no longer resets its provider to mock (operator-set inference config survives `provisionHierarchy`) — found during the site QA sweep when the tenant-zero status line kept flipping to "mock provider". Regression test added (85/85 suite).

## [0.39.0] — 2026-12-03

### Changed
- **Web client redesigned to the muse look**: left sidebar (brand card, descriptive area navigation with subtitles, conversation list rows with avatars/timestamps, session internals), centered chat column with message cards (avatar + name + relative time + Copy/Reply actions), rounded composer with circular +/send buttons, mode row, and a tip banner. All wording rewritten descriptively: every panel has a plain-language subtitle, empty states explain what to do next, and every control carries an explanatory tooltip. Live-verified on https://unitedbeats.net/?tenant=unitedbeats.

### Fixed — the full tenant-isolation GAP list is now CLOSED (84/84 suite, 0 skipped)
- **GAP-1** (tenant attribution caller-asserted): per-tenant `apiToken` credentials bind a token to one tenant (timing-safe, server-side pin); `x-tenant-for` declarations pin and must agree with `?tenant=`; platform token stays admin-scoped. Cross-tenant addressing with a valid credential → 403 `deny-because-scoped`.
- **GAP-2** (silent demo fallback): `tenantOf`/`tenantFromBody` fail closed — 400 "tenant must be explicit" (verified live: 400 without `?tenant=`, 200 with).
- **GAP-3** (no per-tenant rate limit): per-tenant fixed-window limiter (`ANGELAGENT_TENANT_RATE_LIMIT_RPM`, default 600/min) → 429 without starving other tenants.
- **GAP-4** (sandbox lifecycle unscoped): exec/snapshot/rollback/pause/resume/destroy require the owning user; foreign/missing user → 403 `deny-because-scoped` (the matrix's catastrophic case).
- **GAP-5** (manifest 500s): closed earlier (404 guard), now pinned as regression.
- `tenant-isolation.test.js` joined the npm test script (was missing — the suite silently skipped the whole adversarial pack; now 84 tests).

### Docs
- docs/TENANT-BOUNDARY-MATRIX.md: all GAPs marked closed with the shipped mechanism + test names; tenant-caller row updated to the pinned-credential model.

## [0.38.0] — 2026-12-03

### Added
- **Branded PWA tenant view**: the dashboard now drives ANY tenant's white-label surface. Tenant resolution (`?tenant=` URL param -> saved choice -> demo) flows through the api() helper into every call; new sessions are created under the resolved tenant; a **Tenant switcher** in Config (with tooltips) persists the choice and updates the shareable URL. Live-verified on https://unitedbeats.net/?tenant=unitedbeats: brand + theme + workspace + scoped sessions/memory all correct.

### Notes
- Tenant workspace seeded for unitedbeats (IDENTITY.md, SOUL.md) — the prompt stack shows platform-core -> tenant-persona -> workspace layers live.
- Switch handler uses history.replaceState + reload (no navigation target; open-redirect surface none by construction).

## [0.37.0] — 2026-12-03

### Added
- **Weekly off-host backup** (`deploy/backup-hetzner.sh`): read-only pull of new host archives (tar.gz/tgz/sql at depth 2 under /tmp /root /srv/www /var/backups) to pink (`J:ackups\hetzner-`), deduped by MANIFEST.tsv (size pre-filter + content hash), hash-verified pulls (`.part` -> rename on success), basename-collision guard, full BACKUP-LOG.txt. Registered as Windows scheduled task `Hetzner-WeeklyBackup` (Sundays 04:00). First run captured 37 files; idempotence verified (skipped=74, pulled=0).

## [0.36.0] — 2026-12-02

### Added
- **TENANT-ZERO PRODUCTION PROOF — ACCEPTED (7/7)**: `deploy/tenant-zero.mjs` provisions United Beats as tenant zero (owner + Music Fest coordinator + Student outreach, flow rules, white-label brand, real provider) and runs a real work item end-to-end: real model → tool call → approval gate → human approval → real bash execution → memory persistence — with the binary acceptance criteria reconstructable FROM THE AUDIT TRAIL ALONE (tenant identity, requested→approved→executed chain joined by session id, tenant memory).

### Fixed (found by the live proof)
- **Audit attribution bug**: approval decisions were audited under the request-scoped tenant (`?tenant=` defaults to demo) instead of the approval's own tenant — decision evidence silently bled into the wrong tenant's audit trail. Now audited under `a.tenantId`.
- Audit join keys: `sessionId` added to `tool.approval_requested`, `approval.*`, `tool.executed` rows so the acceptance chain joins without store lookups.

### Tests
- Regression: approval decisions audit under the approval's own tenant (70/70 suite).

## [0.35.0] — 2026-12-02

### Added
- **Interop acceptance proof — CLEAN (10/10)**: `deploy/interop-proof.mjs` runs "two messages and one boundary test" (Gemini amendment to the three-model consensus) against the REAL HyperNexus kernel on the host: (1) signed AngelAgent→kernel envelope bridged + verified kernel-side, (2) kernel→AngelAgent signed envelope accepted after full §2.2 verification, (3) confused-deputy raw-pointer denial with `deny-because-scoped` reason + unsigned traffic dropped as hint + replay 409.
- `POST /api/messages/inbox/pull`: kernel-bus inbound leg — pulls, verifies every envelope (§2.2), scoped to the caller's own transport (deny-because-scoped on foreign pointers).
- `MessagingService.receiveFromBus()`: verified-envelope receipt from unauthenticated transports (hint-drop for unparseable text, per-rejection audit).
- Dual-surface kernel bridge (session bus of newer kernels + a2a-broker history of the deployed build).

### Fixed
- Bridge marked `hypernexus-bus` delivery even on 404 (now requires `r.ok`).
- String bus payloads were JSON-wrapped, so junk reported `sender is not registered` instead of `hint dropped`.
- Spec/messaging contract tests: Gate 4 non-principal (coordinator cannot send as descendant) + bus-inbound verification + confused-deputy HTTP tests. Suite 69/69.

### Docs
- docs/A2A_INTEROP.md §7 proof results; HANDOFF claim corrected (the A2A surface is `/api/messages/*` + the bus bridge, not `/api/a2a/*`).

## [0.34.0] — 2026-12-02

### Added

- **Hetzner production deploy** (`deploy/deploy-hetzner.sh`): tar-over-ssh sync → pm2 `angelagent` → Nginx SSE-friendly vhost for unitedbeats.net (existing SAN cert), secrets minted/read on-host only. Documented in DEPLOY.md.
- **Provider-agnostic tool loop**: `OpenAICompatibleProvider.completeTurn/streamTurn` (OpenAI function-calling) + Anthropic↔OpenAI history/tool conversion + `GatewayTurnClient` (generation via tenant provider, tools via kernel MCP). The tool loop now works on proxygw/openai-compatible/local providers, not just the kernel — proven live on both ChatGPT (gpt-5.4) and OpenRouter (openrouter/fusion) channels with approval-gated real tool execution.
- `PUT /api/tenant/provider` section route (provider was creation-only before) + test.

### Fixed

- Listen gate broke under process managers (pm2's fork wrapper is argv[1]); now test-entry based — server binds under any launcher.
- Tool-loop metering double-recorded (kernel+proxygw labels) and message meta hardcoded `provider:"kernel"`; now single record keyed by the actual client kind.

### Tested (live, <https://unitedbeats.net>)

- Website: PWA shell/manifest/sw.js/API health/gateway auth enforcement.
- Inference: chat + SSE stream + tool loops on both channels (real tool.executed audit chain: approval_requested → approved → executed → done).
- VM: sandbox lifecycle create/exec/snapshot/rollback/pause/resume/destroy (workspace driver; host lacks KVM - full microVMs need a KVM host).
- App: PWA installable (manifest + SW + HTTPS), UI chat end-to-end.
