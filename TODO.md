# AngelAgent — TODO

## Current status (2026-12-31)

- [x] Dec 30–31 shipped on `main` (`0c153b0`, 492/492 tests green): `fwber.com` footer + test pin (`33195b3`, `907d4c6`, live); softened landing guarantee/white-label copy `'available by scope'` + hero `#landingSignin` `.linklike` (`26c297a`, live); Artifacts/canvas slide-over panel + `/api/artifacts` CRUD + `artifact.create`/`artifact.read` tools (`ea1eb88`, live on prod, SW `v53`); chat memory wiring (`245932e`), local `memory.*` tool-loop dispatch + 120s turn timeout floor (`132edcb`), vision pass-through + 120s vision timeout floor (`ee61295`, `4aac381`), Supermemory integrations + `memory.forget` (`6a72931`), retired `litellm`/proxy gateway excision + `deploy/litellm/*` removal (`0c153b0`) — the latter six verified on `main` and pending deploy; post-`0c153b0` doc sync + `.linklike` CSS specificity fix + Admin `#tenantProvider` `local`/ollama replacement + SW `v54` (Cycle 56, on `main`).
- [ ] Deploy `245932e..0c153b0` + Cycle 56 sync to `unitedbeats.net` once Robert clears the pending A2A gate rulings (A) gate semantics and (B) deploy scope (standing hold — do not mutate box autonomously).
- [ ] Clean remaining retired `proxygw` references in operational scripts (`deploy/start-all.ps1`, `deploy/stop-all.ps1`, `deploy/tray/AngelAgentTray.ps1`, `deploy/README.md`, `deploy/deploy-hetzner.sh`, `deploy/tenant-zero.mjs`).
- [ ] Production QA-tenant purge (`qa-audit-test*` — owner call, see L322) and Muse.ai / Edge CDP `:9222` dual-agent check (browser closed as of 2026-12-31 23:39 EST).

## Recently completed (moved here 2026-12-08 — this block used to sit above the H1)

- [x] Dashboard UI tooltip/label audit (2026-12-08) — **PASSED, zero gaps**.
  All 99 controls on frontend/index.html carry tooltips (mostly detailed
  wrapping-label titles), accessible names, or self-explanatory visible text.
  Verified manually after automated heuristics produced false positives on
  wrapped labels. The signup form, flow rules, spaces, import/export, and
  agent panels all have context-rich tooltips. No code changes needed —
  the consolidation block of the standing directive is satisfied at current
  scope. (Tools: tag-level scans over-promise; label-wrapper context wins.)

## Current queue (v0.44.x)

- [x] CRUD delete-surface gap (found 2026-12-09 by tools/qa-audit/form-mutate.mjs;
  FIXED v0.44.22): agents and channels had NO removal path — no DELETE route,
  no in-app remove affordance. Same "QA residue with no way out" gap memory had
  before v0.43.31. Fixed: DELETE /api/agents/:id and /api/channels/:id under the
  v0.43.31 contract (404 on missing OR cross-tenant, audit tombstone) +
  label-bound remove affordances in #agentList/#channelList rows. Channel
  delete also sweeps the channel's secure-message history (no orphans outlive
  channelHistory). Contract tests: agent-channel-delete.test.js (5). The same
  pass fixed a latent tenant-derivation bug: UI-created channels silently
  landed in tenant "default" regardless of ?tenant= (now pinned by R-CH3).
  form-mutate.mjs proves full round trips on all four forms.

- [x] PWA PNG icon set DONE (2026-12-09): `frontend/icons/` icon-192.png +
  icon-512.png + icon-512-maskable.png (maskable carries the ~20% safe-zone
  padding so the wing survives Android's circular mask), generated from
  favicon.svg by `tools/gen-icons.mjs` (idempotent; sharp borrowed from the
  embed-model-runner sidecar's node_modules for generation ONLY — runtime
  serves static bytes). Manifest keeps the SVG as vector fallback. Pinned by
  tests/pwa-parity.test.js (IHDR dimension check — a wrong-sized file cannot
  pass by filename).
- [x] Tenant-generated manifest DONE (2026-12-09): `GET /manifest.webmanifest`
  route stamps the brand at request time — Host header matching a tenant's
  whitelabel `domain` (pre-auth, the real multi-tenant key), `?tenant=` for
  explicit/shared links, generic static file as the platform default. Brand
  name + launcher-budget short_name + description; theme/background stay the
  real first paint (brand colors must not leak into browser chrome). Pinned
  live by tests/tenant-manifest.test.js (4 tests, real server boot) — which
  also taught the harness two fetch traps: undici drops set Host headers
  (spec-forbidden), and spreading a URL instance yields no own host/port.


- [x] UI parity system follow-ups (spec: `docs/UI_PARITY_SYSTEM.md`) — all
  four shipped: PWA/mobile parity budget (viewport meta + PWA icon set, PLAN
  P5, v0.44.13/20); store-wrapper parity rule (v0.44.27: spec §8 + the
  operational §Store wrapper rule in `docs/BRANDED_APP_DISCUSSION.md` —
  wrappers add/remove no elements, parity-by-default on review builds, the
  4.3 anti-spam shapes and minimum native surface recorded); tenant `ui.mode`
  admin API wiring (v0.44.12: PATCH whitelabel admin route, fail-closed
  under REJECT_ADMIN=1); competitor-matrix completion (v0.44.24: §3 rows
  11-20 from the QA form-probe inventory — 38 labeled controls, honest
  statuses including a BEHIND row).
- [x] Beyond-parity surface tagging (v0.44.1): council controls tagged
  `data-ui="enhanced"` + registry review caught three WRONG gates — flow rules
  (PLAN P4 visibility contract: rules must be displayed in-app), hybrid memory
  search (implementation superiority behind the parity Memory element), and
  the microVM driver (parity sandbox panel). Spec §4 corrected with the two
  exemption classes. Remaining: tag any FUTURE beyond-parity surface per the §4
  rule (tag + registry row in the same commit).

- [x] Probe-as-agent-fixture (IDEAS.md #6, 2026-12-08): tools/qa-fixture.mjs - ONE entry point any scheduler can invoke (api-sweep + prod-audit by default, --rig opts into the A2A rig). Per-instrument PASS/FAIL by exit code (no output parsing), timed, JSON ledger entry to tools/qa-audit/out/fixture-<ts>.json even on failure, exit 1 if any instrument failed. GREEN-RUN VERIFIED on the live site (both instruments PASS, first execution). WIRED 2026-12-08: deploy/fixture-daily.sh (sister of soak-daily.sh - separate chain, separate ledger fixture-ledger.jsonl, never hooks the mid-run soak) + Windows scheduled task QA-Fixture-Nightly (daily 09:45, after the soak's 09:00 slot). GREEN-RUN VERIFIED from the workstation (api-sweep + prod-audit PASS, RESULT: OK, mirrored to J:/backups). GOTCHA earned: the fixture is CLIENT-side - the host run recorded FAIL 1/2 because the server has no browser/CDP (api-sweep passed as pure HTTP); nightly runs from the workstation, not via ssh.

- [x] Cutover-prep verification (2026-12-08): embedTextAsync proven live on the DEPLOYED tree (/var/www/angelagent/backend/src/embedder.js) - dim=384 via hash fallback (fnv-hash-v1, deterministic, expected with flag OFF). Seam is end-to-end ready; the ~Dec 13 flag flip has zero unknowns left. Gotcha: the embedder module exports embedTextAsync (NOT embedText); earlier notes referencing "memory.js" were stale - the seam lives in embedder.js. Production runs PM2 at /var/www/angelagent (NOT docker at /opt/angelagent - that layout is gone).

- [x] v0.43.32 (2026-12-08): DELETE surfaces shipped - single-row fact/task removal (DELETE /api/memory/:id + /api/tasks/:id, fail-closed scoped, audited, UI Remove buttons with banner feedback) + PATCH /api/tasks/:id tenant-scoped (unscoped id-write hole closed). REGRESSION PACK tests/delete-surfaces.test.js 3/3. QA RESIDUE CLEANED LIVE (7/7 artifacts gone from production: 5 facts + 1 task across unitedbeats/demo, including the old lowercase-key `qa-audit-test` B2 artifact TODO used to track as uncleanable). GOTCHA: facts are keyed by ${tenantId}:${role}:${key} (putFact), NOT by id - id lookups must scan. Version renumbered 0.43.31->0.43.32 mid-rebase (the lane pushed its own 0.43.31 first - changelog-as-arbiter again). VERIFY 202/202 (99 + 103).

- [x] v0.43.29 (2026-12-08): COUNCIL RESURRECTED - live curl diagnosis proved /api/council was 100% dead (models:[None], every answer ok=false "kernel 404", EMPTY synthesis) while the UI rendered "1 models, 0 tokens" as resolved. Root causes: discovery probed only ${kernel.baseUrl}/v1/models (kernel 404s it) and fell back to [kernel.model] (undefined for the ambient client); answers used KernelClient /v1/messages (404) instead of the tenant's actual provider (chat always worked via gateway.complete). Fixed: tolerant discovery chain (explicit > tenant.provider.models > provider/kernel catalogs at /models + /v1/models > configured model), roster never falsy, slash filter dropped, answers via the tenant's provider with per-model override (kernel-kind keeps the pinned per-model KernelClient contract), usage summed, all-failed -> 502 with per-model errors, Gateway.complete strict mode (no mock fallback where text gets reconciled as real). tests/council-routing.test.js 3/3. LIVE-VERIFIED: 3 models (free-llm, free-llm-fallback, free-llm-plain), all ok, usage 2752/327 (was 0/0), real synthesis (was empty). VERIFY 189/189.
- [x] Patch-script traps (recorded so nobody re-derives): nested template literals inside a NEW_BODY template need \` and \${ escaping (the script self-destructed once); pattern matching must normalize CRLF (match LF, restore style on write); indexOf("{", methodStart) grabs the DESTRUCTURED PARAMETER's brace - slice after the known signature text instead; multi-site anchors like `model: this.model,\nmessages: [` need the distinguishing neighbor line (complete vs completeTurn twins).

- [x] v0.43.28 (2026-12-08): alert-to-inline conversion (13 sites - every alert() on core actions now speaks through inlineFail / panel-status / showBanner; CDP probes auto-accept dialogs, so an alert() response LOOKED like a dead no-op) + positive feedback on Add fact / Add task ("Fact added." / "Task added." banners - the list reload alone was the only signal) + verify gate extended to the repo-root tests/ suite (15 files, 87 tests, previously UNGATED) - VERIFY = 99 + 87 = 186. Six-behavior probe suite VERIFIED live (pi-six-probe-v4..v8, 5 runs): chat send OK (user echo + streamed reply), memory add OK (banner + persists + renders), automate add OK, transcript link OK (real href), council empty-input OK (inline validation, zero dialogs), council filled OK (resolved). dialogs-observed: 0.
- [x] v0.43.27 (2026-12-08): tenant-scope P0 - 8 write routes (POST /api/memory + POST /api/tasks + 6 body-first sites) trusted body.tenantId (default "demo") over the authenticated scope; every UI probe add silently landed in "demo" while the form cleared as success (the backend twin of the silent UI failures + a cross-tenant write hole). All 8 fail-closed via tenantFromBody now (403 pin mismatch / 404 unknown); live round-trip verified (tenantId: unitedbeats). + verify-gate flake killed: kernel.test.js + tenant-isolation.test.js booted the server without ANGELAGENT_DB and shared backend/data/angelagent.json across npm test's parallel processes (~1-in-3 "tenant not found"); both isolate on temp DBs now (VERIFY x3 99/99). Tracked the tests/tenant-write-scope.test.js regression pin.
- [x] RESOLVED (2026-12-08 live verification): the "1 models, 0 tokens" WARN is stale - the roster bug was already fixed same-day (tolerant catalog chain over /models + /v1/models, no falsy ids, namespaced ids no longer gutted, honest 502 on empty roster) and the 0-tokens was a symptom of the dead [undefined] roster. Live council on prod: 3 models resolved (free-llm, free-llm-fallback, free-llm-plain), 3 answers, usage accounting real (3042 in / 237 out), synthesis correct.
- [x] RESOLVED v0.43.32: DELETE surfaces added + all QA residue cleaned live (the item above this one carries the record). The old "purged" claims were corrected in the 2026-12-08 records.
- [ ] Muse cross-check leg of the 2026-12-08 six-behavior audit NOT dispatched: three "Chat - Bobbi" muse.ai tabs are open (two threads) but none identified with certainty as the UnitedBeats/AngelAgent thread; the dispatch rule is to confirm thread context first (pollution hazard). Identify the thread (or open a fresh one) next cycle.

- [x] v0.43.26 (2026-12-07, cross-lane capture + finish): the parallel lane DEPLOYED its R-6 ahead of committing (host ran code the repo lacked — deploy-ahead-of-commit hazard, now a HANDOFF rule: commit before deploy, always). Captured verbatim + finished what shipped incomplete: R-6 stakeholder import was LIVE-BUT-BROKEN (routes called never-written store methods -> 500 on prod; store surface implemented, dedupe email-else-name+phone) + verified live through the UI (added 2 -> removed 2, 0 console errors); teardown contract UNION (their 409 last-tenant rail + tornDown alias + my exact-match confirm rail, one canonical tenant.deleted audit row — both chains' test files 5/5); needTenant() class fix (20 handlers dereferenced tenantOf()'s nullable return -> torn-down tenant reads 500'd, now clean 404); R-4 key custody vault implemented per their pinned contract (browser-side localStorage vault, Save-to-custody capture + recovery import + export; ZERO server calls in the module — live-verified: import -> list -> remove, namespaced angelagent:keycustody:* key, 0 console errors). Suites at landing: tests/ 86/86, backend 99/99.
- [x] Dual-agent audit of v0.43.25->26 (Muse internal browser + CDP pass): NO REGRESSIONS — zero uncaught exceptions, zero console entries, expected 401s only; Dec-6 silent-no-op class verified fixed everywhere. Four audit findings closed in 0.43.25 (Load tenants failed: prefix, friendly non-JSON provision message, in-place Run heartbeat button in the R-2 notice, angelagent-version bundle meta + Frontend-bundle health row).
- [x] v0.43.0: §12.3 v0.2 safety controls (session binding + muse.js targetSession bug, replay dedupe, mutual fingerprints, ext version pinning + denylist, clock skew) + full suite repair (60/60 + 94/94 green, clean self-exit)
- [x] v0.2 remainder: multi-account collision binding (§12.3 #5 — one browser profile, many work accounts must not cross-bind) + host-permission scoping rollout per adapter (§12.3 #6) — COMPLETE in v0.43.1
- [x] Invite-only signup gate — RESOLVED Dec 15 2026 (option b). ~~ROBERT DECISION (surfaced 2026-12-07): production signup is currently OPEN~~ — STALE FRAMING STRUCK. The gate is ARMED on the box (ecosystem + `/etc/angelagent.env` set; bare signup 403, wrong token 403 verified Dec 15). Same-day defect closed: `provisionHierarchy` called `registerAgent` WITHOUT the admission token → Gate 1 403 AFTER `putTenant` (half-provisioned tenant); `admissionToken` now wired through `registerAgent` and `putTenant` moved after registrations (atomicity). Regression pin "armed signup" in `tests/signup-selfserve.test.js` — 7/7 green + backend 138/138 (2026-12-15). **[REPO RECORDS Dec 15: gate is now ARMED on the box (ecosystem + env set; bare signup 403, wrong token 403 verified). Defect found Dec 15 ~01:50 EST: `provisionHierarchy` called `registerAgent` WITHOUT the admission token → Gate 1 403 AFTER `putTenant` (half-provisioned tenant). Fix written (this commit): `admissionToken` wired through `registerAgent`; `putTenant` moved after registrations (atomicity). Regression test "armed signup" in `tests/signup-selfserve.test.js` — 7/7 green + backend 138/138.]**
- [x] Tenant-zero 7-day soak SOAK v2 — WINDOW EXPIRED, gated action already fired. Day 1 = 2026-12-06 ACCEPTED (SOAK-OK 8/8, 21:27Z); close target was ~2026-12-13. The soak's only gate was the embed cutover, which is **CLOSED Dec 15 2026** (cutover-probes 7/7 GO, model embedder live — see project MEMORY). Day-by-day soak ledger for days 2–7 is NOT re-verified in this pass (reported, not verified); if a clean soak record is required for audit, pull `TenantZero-Soak` task history. Disk margin was MET before the window (host 10G -> 12G free).
- [x] Onboarding gaps (see ONBOARDING.md, rehearsal 2026-12-05): R-1 self-serve signup SHIPPED (v0.43.23), R-3 tenant teardown route + R-4 agent-key capture UI SHIPPED (v0.43.24 — `DELETE /api/tenants/:id` fail-closed cascade + Admin inventory/teardown UI + credentials-once panel with vault download). Remaining customer-#2 polish: none blocking; R-0 pay path still first checklist item
- [x] VM guest polish: `IRONBEAT_PG_READY` marker → `ANGELAGENT_PG_READY` — already renamed in `deploy/guest/build-pg-rootfs.py` (verified 2026-12-06; DEPLOY.md/MEMORY.md keep their `IRONBEAT_*` mentions as the intentional rename-mapping + legacy-history notes)
- [x] VM guest polish (2026-12-06, v0.43.4): (1) `devtmpfs on /dev failed: Resource busy` boot warning - the INIT mounted devtmpfs unconditionally over the kernel's own mount; now guarded via /proc/mounts. (2) Postgres crash-recovery noise ("invalid record length") after VM destroy/reboot - the guest never stopped postgres before shutdown. Two fixes: an INIT shutdown trap (SIGTERM/SIGINT -> pg_ctl -m fast stop -> sync -> poweroff) AND a clean-shutdown GUARD in guest-agent.c (any reboot/halt/poweroff command stops postgres fast-mode first - the real reboot path, since busybox `reboot` is a no-op in this guest and `reboot -f` is the working path). ROOT CAUSE BONUS: build-pg-rootfs.py copied a STALE prebuilt ~/vmtest/guest-agent instead of compiling guest-agent.c - image builds silently shipped an old agent and C-source edits never landed; the build now compiles from source every time. `deploy/guest-boot-verify.sh` (now real, all three checks in one loop) passes end-to-end: clean boot (no warning) + postgres up + guarded reboot with recoveries count unchanged and clean-stops grown.
- [x] Tenant-zero rehearsal open findings (customer path): R-1 signup (v0.43.10), R-3 teardown (v0.43.11), R-4 key-custody UI (v0.43.14) — all shipped
- [x] Frontend verification debt (from the v0.42.x UI rebuild): CLOSED 2026-12-06 via live Edge-CDP audit (tools/cdp-audit.cjs — dedicated tab, Runtime/Log/Network telemetry) + Muse.ai cross-check. Local authenticated sweep: 0 console errors / 0 exceptions / 0 4xx-5xx, all 4 areas render, 145 tooltips. Cross-verified Muse's B1–B8 (its 12-05 run was pre-v0.42.4 and unauthenticated): B1/B7/B8 fixed (alert-block proved B1 live), B5 fixed (Transcript link now has a real /api/sessions/…/transcript href), B4 not reproduced (stuck “Loading…” nodes were placeholders in never-opened views; authenticated e2e sweep = 0 stuck), B2/B3 addressed by the v0.43.0 per-action feedback work.
- [x] B2 formal close (2026-12-06, v0.43.3): authenticated feedback sweep proved the mechanism — success actions show results (facts list grows, backend status renders), a FORCED in-page 500 shows the banner (“Request failed (500): … on /api/memory”), empty submit is blocked by native validation. Caveat recorded: success feedback is inline (list/status updates), failure feedback is banner. One labeled `qa-audit-test` fact remains on the demo tenant (no fact-delete API exists — /api/memory is GET/POST only).
- [x] Dual-agent E2E audit + gated-state silent-failure class (2026-12-06, v0.43.5): local Edge-CDP leg clean (0 findings, 4 views, 145 tooltips); Muse.ai external cross-check found gated-state silent failures (chat send silent, council stuck forever, memory/automate/admin silent no-ops, dead Transcript link). Fixed structurally with inlineFail() + per-action inline errors + council unstuck + composer draft preservation/restore + inert transcript link + named demo/register/claim failures. Verified live on production via in-page 401 mock (8/8).
- [x] URGENT (before the memory-backend ruling can be executed): the consensus artifact is captured - `docs/MEMORY-BACKEND-CONSENSUS.md` (2026-12-06, commit b25eeb1: three plans (a)/(b)/(c), the verdict-(c)-lite embedder-swap consensus, the adopted dissent conditions, the binding gates, and the vote table). The muse thread remains the full debate transcript.
- [x] RULING RECORDED 2026-12-06 (Robert: "go") — MEMORY-BACKEND = verdict (c)-lite APPROVED: swap the EMBEDDER not the database — real MiniLM-class ONNX model behind the existing embedText seam (backend/src/embedder.js, shipped v0.43.7 FLAG-OFF), hash embedder as fallback, keep the store as-is. BINDING CONDITIONS still in force (adopted unanimously): production cutover ONLY after the tenant-zero soak closes AND the disk-margin gate (12GB+ free) holds; cutover = set ANGELAGENT_EMBEDDER=model + ship the model binary, with flag-off rollback. NEXT WORK (unblocked by the ruling): build + baseline the model binary (step 2 of the consensus plan), re-embed + recalibrate the 50/50 blend on a real corpus (step 4) after cutover. [Original consensus note 2026-12-06: production memory is local-store (persistent SQLite, keyword/FNV-hash only). Verdict (c) 2-1 (Muse + ChatGPT for, Gemini dissent (b)). Unanimous rejects: (a) pgvector now, kernel-side vectors, sqlite-vec. SLEEPER ISSUE (3/3 legs): the single-blob JSON store's write amplification — schema normalization is the NEXT decision, triggered by first paying tenant / ~2-5MB blob / measured write stalls. Ground facts: SqliteStore = one JSON document row; the old "vector" half was 384-dim FNV hashing (token overlap, no semantics).]
- [x] P2 (deferred from audit): DONE v0.43.10 + v0.43.11 - (1) tenant switch now warns inline before discarding an unsent draft (Stay keeps it; verified live); (2) the first-paint "Loading..." placeholders in never-opened views are gone - chips start empty and loaders claim "Loading..." only during real fetches (verified live both states).
- [x] P2 UI polish (from the audit): FIXED 2026-12-06 (v0.43.3) — every status node now resolves to truth on the gated path via the shared `statusFail()` helper (“X: gated — paste the gateway token in Config → Gateway token”, with tooltips); loadMemory had NO catch (facts 401 killed it before both status nodes), admin's catch forgot #aggregates, loadSandbox's forgot #sandboxList. Verified live with an in-page 401 mock: 6/6 nodes honest, stuck-loading = 0. Remaining cosmetic: a hidden view's initial “Loading…” placeholder before first open (clears on open within ~1s).
- [ ] Reconstructed-test rule enforced from v0.43.0: a test file counts only after a GREEN RUN (v0.42.x claimed "written" files that had never executed — four invented-API drift classes surfaced on first run: harness-vs-TestContext `t.after`, mint 200-vs-201 + missing `?tenant=`, unregistered recipient 404, vacuous empty-log pass)

- [x] Robert: stack locked 2026-11-25 (TormentNexus kernel + Node API, full VM, ProxyGW/Bifrost + Postgres/pgvector — docs/SPEC.md); hosting/first tenant still open
- [x] B1 (part 1): HyperNexus submodule initialized; kernel provider + SSE chat/stream + /api/kernel, live-verified vs kernel :7778 (13/13 tests)
- [x] B1 (part 2): kernel MCP tool-calling loop through approval intents with checkpointed turns + resume on decision (live-verified: bash -> approval -> echo ping)
- [x] B1 (part 3): streaming tool loop, compaction, objective workers (v0.6.0, live-verified)
- [x] B2 (step): SQLite store option + ProxyGW provider kind (v0.6.0)
- [x] Subagent transcripts, vector memory search, sandbox workspace dev driver, ProxyGW sidecar live (v0.7.0)
- [x] B4 config-file workspace surface + fail-closed manifest + connector registry hardening; B5 scheduler hardening (v0.8.0)
- [x] Eager background compaction, per-topic flow-rules surface, gateway auth token gate (v0.9.0)
- [x] Secure agent messaging: registry/discovery, signed envelopes, coordinator + group channels, hierarchy observation, kernel-bus bridge (v0.10.0, docs/MESSAGING.md)
- [x] HyperNexus lanes: register in the AngelAgent agent registry (public key + bus transportId) — convergence position accepted 2026-11-30 (docs/MESSAGING.md = shared-spec baseline); in-repo state verified 2026-12-01 and the cross-implementation wire format + four gates specified in `docs/A2A_INTEROP.md`. DONE: interop proof CLEAN 2026-12-03 (10/10 gates, L113) + Gate negative tests (65/65, L111).
- [ ] CONSENSUS PLAN 2026-12-01 (docs/CONSENSUS_2026-12-01.md - unanimous 3/3 on substance; capability freeze in effect until gates + proof are done):
  - [x] Deliverable 0: source-of-truth boundary matrix (docs/BOUNDARIES.md)
  - [x] Gate mechanisms G1-G3: admission token, tenant scoping, flow-rule visible rejection in messaging.js + negative tests (65/65)
  - [x] Isolation ship-gate CLOSED 2026-12-03: entire GAP list (GAP-1 token<->tenant binding + x-tenant-for pins -> 403 deny-because-scoped; GAP-2 fail-closed explicit tenants -> 400; GAP-3 per-tenant rate limit -> 429; GAP-4 sandbox lifecycle owner scoping -> 403; GAP-5 manifest 404s) + adversarial pack (tenant-isolation.test.js, flagship confused-deputy + valid-signature-never-substitutes-for-authorization) - suite 85/85
  - [x] Interop proof CLEAN 2026-12-03 (10/10 gates): two real signed messages each direction AngelAgent <-> live HyperNexus kernel bus (dual-surface: sessions/bus + a2a-broker) + confused-deputy/unsigned-hint/replay negatives - deploy/interop-proof.mjs
  - [x] Tenant-zero production proof ACCEPTED 2026-12-03 (7/7): United Beats provisioned (roles, flow rules, white-label, real provider) + real work item end-to-end (tool call -> approval -> human decision -> real execution -> memory) with the chain reconstructable from the audit trail alone - deploy/tenant-zero.mjs
  - [x] Fault-injection + PII/retention boundary tests (docs/BOUNDARIES.md backlog - acceptance criteria, not docs) — DONE: F1-F7 in `backend/test/fault-injection.test.js` cover VM pause/rollback, stream death, restart recovery, PII/chat-content boundary, noisy-neighbor quotas, pgvector degradation, and router timeouts (F7 added cycle 7: `AbortSignal.timeout` on every `OpenAICompatibleProvider` fetch).
  - [x] Fix 3 observation writer + observation reliability BEFORE any dashboard work (sampling disposition = Robert) **[DONE Dec 18, 2026 (lane build): backend/src/observations.js - full capture default, tenant-scoped log, per-tenant retention cap (ANGELAGENT_OBSERVATION_CAP, default 10000), deterministic sampling knob (ANGELAGENT_OBSERVATION_SAMPLE, default 1.0); writer hooks the verified send path + the duplicate-ack path so retries converge; GET /api/observations (tenant-pinned). Pins: tests/observation-writer.test.js O-1..O-7.]** **[REPO RECORDS Dec 15: RULED — FULL capture. Tenant-scoped (tenant's own store), retention-capped; sampling = config knob DEFAULTING TO FULL (sampling is a later knob-turn, not a build variant). Owner queue item 2.]**
  - [x] United Beats Tenant-Zero: binary acceptance PASS (7/7) 2026-12-03
  - [ ] Tenant-zero DEPTH (the 7-day soak): a recurring real work item over multiple days (scheduled Music Fest coordination), plus the remaining soak criteria (zero unrecoverable data loss, fault-injection recovery) - see docs/BOUNDARIES.md failure-mode backlog
  - [ ] Universal session connector (docs/A2A_EXTENSION_SPEC.md, spec done 2026-12-03): extension SW + site adapters + native host — v0.1 shipped (live demo 2026-12-03; worker + muse adapter + envelope core). §12.3 #1–#6 done. §12.2 kind integrity done. §12.2 deliveredVia-as-policy-input done (cycle 11). §3 channel-aware send+receive DONE (fleet cycle 12). Acceptance gate 3 DOM-fallback demotion DONE (fleet cycle 13). Native-host skeleton DONE (cycle 14). Generic adapter DONE (cycle 15). WS transport DONE (cycles 16–17). ChatGPT adapter DONE (cycle 18): `chatgpt.js` (ProseMirror composer, data-message-author-role, data-testid send-button, §12.3 #1/#5 fail-closed) + registry + manifest content_scripts. Pins: `chatgpt-adapter.test.js` C-G1..C-G6. Grok adapter DONE (cycle 19): `grok.js` (textarea composer, data-testid message/send markers, hosts grok.com + x.com/i/grok, §12.3 #1/#5 fail-closed) + registry + manifest content_scripts. Pins: `grok-adapter.test.js` G-K1..G-K6. Hierarchical observation ALREADY DONE (pre-existing in `messaging.js`): `canObserve()` walks coordinatorId chains (cycle-safe, tenant-scoped), `inbox({observe:true})` exposes descendant channels, `channelHistory()` enforces it, `server.js` routes `?observe=true`. Pins: `channel-discretion.test.js` (coordinator walk). Spec §8 capability enforcement DONE (cycle 23): `roles` field on every registry adapter (`history-read`, `prompt-inject`), worker checks before signing observations (`history-read`) and before injecting (`prompt-inject`), fail-closed on unknown adapters. Pins: `capability-enforcement.test.js` C-E1..C-E6. §4.3 origin allowlist DONE (cycle 24): registry `id` field (surface origin) on every adapter, worker stamps `adapter.id` on signed observations (no more hardcoded `"muse.ai"`), refuses output carrying a foreign origin (`isDeclaredOrigin`, fail-closed). Pins: `origin-enforcement.test.js` O-L1..O-L6. Remaining: dot/duet adapters BLOCKED on surface availability (HyperNexus rollout says "as they appear" — no known web DOM yet).
  - [ ] Deferred to parity phase: time-tags, discretion files, staff index, prompt-download; Hermes persona-layer via hyperharness later; submodules/polish last
- [ ] Robert rulings ("rule once, on paper" - the design report carries these): (a) observation-writer Fix 3 + sampling disposition — DONE (`3137c0e` full capture, sampling config knob defaulting to full; observation-log panel shipped alongside); (b) registry admission policy + who may claim coordinator (Gate 1 - mechanism shipped, token distribution is the policy); (c) tenant-scoped observation authorization proof (Gate 2 - mechanism shipped, cross-implementation proof DONE Dec 19: `tests/gate2-cross-impl.test.js` G2-A..G2-C — canObserve negatives + internal/HTTP inbox agreement + tenant-scoped observation-log reads); (d) flow-rule enforcement on sends with visible rejection (Gate 3 - shipped in messaging send()); (e) Hermes-fork role (recommendation on record: persona/runtime layer via hyperharness, not the platform base - otherwise it conflicts with the locked Go-kernel decision); (f) PWA/Core Console integration scope; (g) harness submodules beyond HyperNexus (HyperNexus already a submodule at 83a5582); (h) whether the A2A bridge opens beyond test after gates pass — DONE Dec 19: named-tenant allowlist `ANGELAGENT_A2A_TENANTS` (United Beats first; unset = prior any-transportId compat) — pins `tests/a2a-named-tenants.test.js` A2T-1..A2T-4. **[REPO RECORDS Dec 15 — Robert adopted ALL decision-stack recommendations: (a) closes with L116 (ruled full capture); (b) RULED tenant-admin admission + operator-approved coordinator claims — policy doc filed at `docs/REGISTRY-ADMISSION-POLICY.md`; (c) RULED commission cross-implementation proof as a normal cycle item; (d) CLOSED shipped; (e) RULED Hermes = persona layer via hyperharness, not base; (f) CONFIRMED standing shape, closed; (g) RULED per-need submodules; (h) RULED open to named tenants (United Beats first) after b + item 1 live. Owner queue items 4–6.]**
- [x] Client push notifications: Web Push (VAPID + RFC 8291), approvals interrupt subscribers (v0.11.0)
- [x] Multi-model council with reconciliation UI (v0.17.0)
- [x] RS256/JWKS SSO verification (generic OIDC JWKS URL, v0.19.0)
- [x] pgvector fail-soft fault harness (F-PV1..5) DONE 2026-12-06 (v0.43.17) — last named backlog gap closed; also fixed the SSO tamper flake (base64url last-char 4-real-bit gotcha) with 30/30 proof runs.
- [x] Postgres vector memory deployed locally (REAL[] embeddings, pgvector-extension migration noted) (v0.20.0)
- [x] Cloud Hypervisor driver (lifecycle API) + WSL2 KVM path proven up to the boot gate (v0.21.0)
- [x] Actual guest boot verified (WSL kvm group via root, PVH kernel + initramfs, API lifecycle) (v0.22.0)
- [x] Windows backend drives WSL Cloud Hypervisor (TCP relay + systemd services); persistent guest disk proven across reboots (v0.23.0)
- [x] Guest-agent in-guest exec over vsock from the Windows backend (v0.24.0)
- [x] Multi-VM concurrency: per-user VMM supervisor + disks + snapshots through the AngelAgent API (v0.25.0)
- [x] VM snapshot restore/rollback through the API (live RAM-state proof) (v0.26.0)
- [x] Consolidated single-page dashboard + full UI coverage incl. Sandbox & VMs panel, audit, checkpoints (v0.27.0)
- [x] Ops layer: system tray, start-all/stop-all orchestrators, deploy/README.md (v0.27.0)
- [x] Per-VM Postgres placement: pg-rootfs boots, SQL + L2 vector memory run inside the user's VM via the vsock agent (`postgres-in-vm`) (v0.28.0)
- [x] Per-tenant routing of in-VM Postgres — routing primitive: `guestPortFor(tenantId)` callback in `PgVectorStore` + `run(sql, tenantId)` threaded through `indexFact`/`deleteFact`/`search`/`ensureSchema`/`health` (fleet cycle 8). When `guestPortFor` is set, guest-transport calls route to the per-tenant port; when null, legacy shared `guestPort` (regression-pinned). Pins: `backend/test/pgvector-tenant-routing.test.js` 6/6 (G-R1..G-R6). VERIFY 191/191 + 124/124.
- [x] Per-tenant wiring of in-VM Postgres: resolve a tenant to its sandbox session's `guestPort` (fleet cycle 9): `sandbox.create(userId, tenantId)` threads `tenantId` onto the session record + `SandboxManager.portForTenant(tenantId)` lookup; `server.js` constructs `PgVectorStore` with `guestPortFor: (tenantId) => sandbox.portForTenant(tenantId)`. Unmapped tenant / missing guestPort falls back to the shared port (never `-p null`). Pins: `backend/test/pgvector-tenant-routing.test.js` G-R7..G-R11 (11/11). VERIFY 191/191 + 129/129.
- [x] pgvector `vector(384)` in the guest: migrate the in-guest schema from `REAL[]` to native pgvector `vector(384)` + `<=>` distance when the extension is available (fleet cycle 10): `PgVectorStore` probes `to_regtype('vector')` at `ensureSchema` time (type lookup, never a silent `CREATE EXTENSION`); native dialect uses `vector(384)` + `'...'::vector` inserts + `1 - (embedding <=> q)` in SQL, stock dialect keeps `REAL[]` + `ARRAY[...]::real[]` + JS cosine. A lingering `REAL[]` column migrates in place via `ALTER ... TYPE vector(384)` (skipped when already migrated). Probe errors fail soft to `REAL[]`. `vector: "auto"|"pgvector"|"real"` constructor seam; `pg.vectorEnabled` now set truthfully (was always undefined). Pins: `backend/test/pgvector-dialect.test.js` 9/9 (V-D1..V-D9). VERIFY 191/191 + 138/138.
- [x] From the Muse-prompt analysis (docs/MUSE_INTERNALS.md §2) — prompt-adoption follow-through:
  - [x] Context envelope: prepend `[Day YYYY-MM-DD HH:MM:SS TZ]` time tags on inbound turns (trust chain for "now") — DONE 2026-12-12 (fleet cycle 1): `timeTagFor`/`withTimeTag`/`modelMessages` in `backend/src/agent.js`, tags synthesized from stored message `ts` (arrival time, never replay clock) on all four model-boundary history builds (chat, chatStream, chatWithTools, chatWithToolsStream); synthetic compaction summaries untagged; no double-tag. Prompt contract in `PLATFORM_CORE_PROMPT` + `docs/SYSTEM_PROMPT.md` §Context discipline. PROMPT_VERSION 2.0.1. Pins: `tests/time-tag-envelope.test.js` 6/6. VERIFY 158/158 + 117/117.
  - [x] Memory provenance: source/supersede chain on facts + a `memory_explain`-style endpoint — DONE 2026-12-12 (fleet cycle 2): `putFact` now stamps `source` ({kind, ref} — which turn/job/writer) + `createdAt`, and overwriting a live (tenantId, role, key) archives the prior version onto the new fact's `history` (newest first) with a `supersedes` link instead of dropping it; `store.explainFact(id)` walks the chain oldest→newest with `supersededBy` pointers. Endpoint `GET /api/memory/<id>/explain` (tenant-scoped, 404 across tenants, embeddings never leak) + `memory.explain` in the tool registry. `POST /api/memory` accepts an optional `source` (defaults to `{kind:'api'}`) and audits `memory.write` with source+supersedes. Export/import carries the lineage end to end. Pins: `tests/memory-provenance.test.js` 8/8. VERIFY 166/166 + 117/117.
  - [x] Background result delivery into later turns (subagent/scheduled results arrive as context, never polled) + restart-recovery contract — DONE 2026-12-12 (fleet cycle 3): durable result bus in `store.js` (`db.deliveries`: `addDelivery`/`pendingDeliveries`/`markDeliveries`, tenant-teardown swept). `flushDeliveries(sessionId)` runs at the start of all four turn paths (chat, chatStream, chatWithTools, chatWithToolsStream) and writes pending results into the transcript as `[runtime delivery: <kind> <refId>]` rows, then marks them delivered (sent once). Producers: `spawnSubagent` → parent session (through the bus + immediate flush), `runObjectives` → `task.notifySessionId` (new field; settable at `/api/tasks` and `/api/objectives` create). Delivery rows skip the time-tag pass (not user arrivals). Prompt contract in `PLATFORM_CORE_PROMPT` + `docs/SYSTEM_PROMPT.md` §Context discipline Deliveries: never poll or chase; pending deliveries + scheduled work survive a restart and land on the next turn. Pins: `tests/background-delivery.test.js` 7/7.
  - [x] Per-channel discretion policy for the messaging layer (DISCRETION.md analog per channel) — DONE 2026-12-13 (fleet cycle 4): every channel carries a two-section `discretion` policy (`defaults` seeded from `DISCRETION_DEFAULTS` + `rules` recorded VERBATIM). A repeated approval of the same `kind` promotes that kind to `standing: true` scoped to that channel only. Read/record gated by the same `canObserve` gate as channel history (members + observing coordinators; outsiders 403). API: `GET /api/channels/{id}/discretion` + `POST /api/channels/{id}/discretion/rules`. Legacy channels without the field normalize on read. Prompt contract in `PLATFORM_CORE_PROMPT` + `docs/SYSTEM_PROMPT.md` §Talking to other people's agents; protocol in `docs/MESSAGING.md` §Per-channel discretion policy. Pins: `tests/channel-discretion.test.js` 7/7. VERIFY 180/180 + 117/117.
  - [x] Staff/people profile files with a cut-down injected index (two-tier relationship memory) — DONE 2026-12-13 (fleet cycle 5): `memory/people/INDEX.md` seeded + injected as a workspace layer (the cut-down index); full profiles at `memory/people/<slug>.md` read on demand via the workspace file API, never injected. Contract "read the person's file before answering about them" + the no-surprises bar lives in the INDEX.md seed, `PLATFORM_CORE_PROMPT`, and `docs/SYSTEM_PROMPT.md` §People and relationships. `WORKSPACE_LAYER_ORDER` + `promptFiles()` carry `memory/people/INDEX.md`; `PROMPT_VERSION` → 2.0.2. Pins: `tests/people-index.test.js` 5/5 (cut-down boundary: index in, profiles out). VERIFY 185/185 + 117/117.
  - [x] "Download composed prompt" affordance in the System panel (transparency contract) — DONE v0.44.46: `#promptDownloadBtn` + `#promptDownloadOut` in the Backend stack panel, handler fetches `/api/prompt?role=owner`, downloads `composed-prompt-<version>.txt`, reports layer count/names (zero-ambiguity: empty/err/success all hit the status span). Source-contract pin `tests/prompt-download.test.js` 2/2. Deployed 2026-12-10.
- [x] P0: tenant config model + model-gateway interface (built since v0.2.0: `tenant.js`, `gateway.js` — see docs/ai/planning/SUBAGENT_PLAN.md §0)
- [x] P0: provider adapters (2: one hosted API, one local) — openai-compatible + local/ollama (A1, merged v0.28.0) plus kernel (proxygw retired Dec 29, excised in `0c153b0`)
- [x] P1: session/side-chat core, scheduled tasks, heartbeat (v0.2.0 / v0.8.0)
- [x] P1: tool gateway with approval gates + audit log (v0.5.0; audit across the API)
- [x] P2: sandbox VM spike — done in full: real Cloud Hypervisor microVMs (v0.21.0–v0.26.0)
- [x] P3: web frontend parity checklist vs muse.ai (docs/ai/testing/PARITY.md, v0.29.0: 23 done / 6 partial / 5 missing)
- [x] P4: whitelabel admin (brand, persona, roles CRUD — v0.29.0; domain editing + full RBAC enforcement remain on the partial list)
- [x] P4: visible per-topic information-flow rules in-app (Robert-confirmed 2026-11-24) — rendered in the dashboard Admin area since v0.27.0
- [x] Agent-initiated connector calls through approval intents (A9 follow-up: owner-driven calls exist; wire the tool loop to `mcp-client` with fail-closed classification) — DONE cycle 6: `connector.list`/`connector.tools`/`connector.call` model-visible defs, local `dispatchToolCall` via `mcp-client`, fail-closed `classifyKernelTool(name, input)` with kind from inner tool name, approval pause/resume through `resumeAfterApproval`. Pinned by `tests/connector-agent-call.test.js` (C-A1..C-A5 + C-A4 integration).
- [ ] HyperNexus harness integration: route AngelAgent tool gateway through HyperNexus harnesses/MCP gateway (A4 — blocked on the HyperNexus lane's registry adoption)
- [x] P2 (route-vs-UI audit 2026-12-06) DONE v0.43.8: `/api/auth/status` wired into the boot sequence - gated deployments show a calm info banner ("Workspace is gated (mode). Calls need header."), public tenants stay silent. New `.banner.info` style.
- [x] P3 (route-vs-UI audit 2026-12-06) DONE v0.43.8: `/api/push/subscriptions` returns a masked read model (push-service origin + device metadata + opaque 12-char ref - never the raw endpoint/keys; a push endpoint embeds a secret token). The Admin Web Push panel renders the list with per-row Unsubscribe by ref (`store.removePushSubByRef`). Gate: the response must contain neither the token nor the keys.
- [ ] P5: phone app shells (iOS/Android) — gated on Robert's store accounts
- [ ] P6: pilot tenant decision + deploy — Robert decision (hosting/first tenant)

## 2026-12-07 — customer-#2 readiness re-check follow-ups

- [x] Branch sweep (2026-12-07): clean — zero mergeable work stranded across
  unitedcore/AngelAgent/coreconsole/HyperNexus/HyperNexus2old (details in
  HANDOFF.md; the HyperNexus2old remote branches are pre-rewrite snapshots
  held per the Protocol Sync Guardrail). E2E audit of v0.43.25: pristine
  (zero console/network findings; R-5 + R-2 surfaces verified live).
  OPEN: the Muse.ai cross-audit + multi-model consensus round — the task
  posted to a fresh Muse thread (a4ee4138) but the AngelAgent side-chat
  pointer never landed (tab reassigned); re-dispatch when the tab returns.
  2026-12-09 update: Muse.ai is SIGNED IN (verified via CDP — account chrome,
  live thread f4d3a268; Step 2 of Robert's list DONE). DISPATCH IS LIVE
  (solved the mount-on-interaction trap: fresh /json/new tab mounts the full
  app composer immediately — the idle tabs collapse to a hidden one).
  The unitedbeats.net internal-browser audit prompt (Phase 4, [QA-AUDIT-TEST]
  safety-labeled) was sent from fresh tab 27AF1ABC4588FC128389A578F226626D,
  verified in-conversation (promptVisible + composer cleared). Muse is
  actively sweeping ("Browser | Opening Automate view", "Retesting Agent
  tools checkbox toggle alone") and plans to diff its two passes into one
  consolidated report. NEXT CYCLE: collect the report from that tab (poll
  for its tail to stabilize), then Phase 5 consolidation into the coverage
  matrix; follow up if it skipped views. No user tabs were touched. The 7 Muse tabs were mapped: f4d3a268 = live unrelated thread
  (mid-generation — do NOT touch), 8f3e8782 = HyperNexus audit thread,
  22216ffa/1dd29ff2/1d9321db = composer-only threads (1d9321db is the
  memory-consensus thread).
- [x] **Automate the heartbeat pre-warm at provision time** (runbook pre-flight
  #3): dispatch one expected reject-notice per new agent inside
  `provisionHierarchy` — it is `[QA]-ticket`-safe and closes itself. Removes
  the last manual pre-flight step. (Where does the "expected reject-notice"
  dispatch live mechanically? The publish heartbeat in the messaging bridge.)
  SHIPPED 2026-12-07: two-leg self-closing pre-warm in `provision.js`
  (`prewarmNotice`), outcome in the provision response, pinned by
  `tests/heartbeat-prewarm.test.js`. (This checklist line stayed open after
  the 2026-12-07 follow-ups section recorded the same work as done.)
- [x] **P2 prod-audit view-segment sampling nit** (2026-12-09): `activeView`
  was sampled off a bare `[data-view].active` first-match (ambiguous —
  `index.html` has TWO `data-view="console"` nav buttons: Console + the
  Approvals jump) and before the nav highlight settled, so the signup
  segment reported `activeView:"console"` while the signup panel was loaded.
  Probe-side fix in `tools/qa-audit/prod-audit.mjs`: prefer
  `.nav[data-view].active`, poll until nav highlight AND `#view-*` panel
  agree (bounded 4s), stamp `settled`/`settleWaitMs`/`panelView` on the
  snapshot so a miss is honest instead of silent.
- [ ] **Search keyword-leg quirk found by the cutover-gate shakedown
  (2026-12-08)**: `store.js searchFacts()` keyword overlap uses
  `text.includes(term)` with no stopword/length filter, so short terms match
  INSIDE words ("the" matches "wea**the**r") and inflate keyword scores — it
  briefly let a paraphrase probe pass against the hash embedder. Do not
  retune during the freeze; fold into the post-cutover blend recalibration
  (§3 of docs/MEMORY_CUTOVER_RUNBOOK.md) as a scoring-review item: either
  word-boundary matching or a stopword list.
- [x] **Embed-model cutover (CLOSED Dec 15 2026 — cutover-probes 7/7 GO, model embedder live per L85; kept here as runbook reference).** Readiness COMPLETE (2026-12-07):
  runner installed + pre-warmed LOCALLY and STAGED + WARM ON THE SERVER
  (/var/www/angelagent/deploy/embed-model-runner — the warm cache removes
  the first-use HuggingFace download risk; contract verified 384 dims /
  finite / unit norm). The flip is env-only:
  `ANGELAGENT_EMBEDDER=model`, `ANGELAGENT_EMBEDDER_BIN=node`,
  `ANGELAGENT_EMBEDDER_ARGS=/var/www/angelagent/deploy/embed-model-runner/runner.mjs`,
  `ANGELAGENT_EMBEDDER_TIMEOUT_MS=8000` in /etc/angelagent.env -> pm2
  restart angelagent -> verify the UI shows the model name (not
  'vector search OFF') + a semantic-probe sanity check. NOTE: the deploy
  tar EXCLUDES the runner/models (v0.43.24) — re-stage manually if the
  server is rebuilt. ACCEPTANCE GATE READY (v0.43.36): `deploy/cutover-probes.mjs`
  is the executable GO/NO-GO — CP-1 model-path liveness via the new
  `/api/memory/backend` `embedder` block (`flagModel` intent vs `factsByModel`
  runtime truth), CP-2 latency, CP-3 fallback-log absence, CP-4/5/6 the
  runbook's three ranking probe classes (paraphrase top-3 / exact-token top-1
  / unrelated under 0.4 cosine-equivalent), CP-7 the no-leak contract; it
  provisions + tears down a clean `cp-<ts>` tenant per run. The §3 blend is
  now env-configurable (`ANGELAGENT_MEMORY_BLEND="0.7/0.3"`, default 0.5/0.5
  byte-identical) so the recalibration is a config flip, not a code edit.
- [x] CLOSED as stale (2026-12-08): SYNC_AUTH_TOKEN and the sync_protocol_* scripts it guarded exist nowhere in the active tree (AngelAgent, unitedbeats, super-repo root all searched) - that tooling was cleaned up in the repo sanitization. No live code references the token; nothing to verify.
  hygiene check text promised to ship it; the live `/etc/angelagent.env` has no
  such key. Either it moved or the promise rotted — settle it, then keep the
  env inventory in DEPLOY.md accurate.
- [x] R-5 §12.3 work-account surface (service-account-address capture + its
  session endpoint) — SHIPPED v0.43.23: work-account registry + `POST
  /api/session` mint with §12.3 #5 binding semantics (pin-on-first-use,
  binding-mismatch 403, unknown addresses fail closed 404), Admin capture
  form + list + session minting, cross-tenant isolation pinned. NOTE: the
  §12.3 brief text itself is not in the recoverable record; requirements
  were reconstructed from the gap-list/runbook wording (see CHANGELOG
  0.43.23 honesty note). Passkey/invitation-email flow remains operator
  work (runbook: by hand).
- [ ] R-2 disconnect-key warnings (disconnections are SILENT) — post-customer.
- [x] R-6 existing-stakeholder-import — SHIPPED v0.43.26 (CSV import + reconcile semantics; all six rehearsal gaps now closed).

## 2026-12-07 — isolation-fix follow-ups (the P1 found by the pre-warm)

- [x] **Heartbeat pre-warm automated** (was pre-flight #3 manual): two-leg
  self-closing pre-warm at provision (signed warm dispatch + Gate-3
  reject-notice), outcome surfaced in the provision response. Pinned by
  tests/heartbeat-prewarm.test.js.
- [x] **P1 tenant-isolation fix**: provision.js + the connector-claim path
  registered agents WITHOUT tenantId (registerAgent's "default" fallback), so
  cross-tenant gating compared "default" !== "default" and R-3's teardown sweep
  missed every provisioned agent. Both call sites now pin the real tenant;
  tests/tenant-isolation.test.js 3/3 pins the contract.
- [x] **Live cleanup (2026-12-11 tick): PARTIAL** — `deploy/repair-agent-tenants.mjs`
  dry-run then `--apply` on the host: 7 `ext-*` agents restamped
  `default` → `unitedbeats` via connector-token-pin (authoritative, the
  GAP-1 pin). 28 already correctly stamped. 4 rows remain in `default`
  with no tenant-prefix and no connector token: `interop-alpha`,
  `interop-beta`, `interop-kernel-peer`, `coordinator` — A2A interop test
  residue. Deleting production rows is a separate call; the repair script
  deliberately never deletes. QA-tenant purge (qa-audit-test*) is still
  the owner's separate decision.
- [x] **Harden /api/agents/register** (v0.43.17): caller sweep done — exactly
  ONE production caller (the frontend device form, which already sends
  ?tenant= via api()); a2a-extension uses the connector-claim path (fixed);
  coreconsole/dashboard/onboarding/mobile have no callers. The route now
  fails CLOSED: body tenantId wins, else the explicit request context
  (?tenant=/connector pin), else 400 — never a silent "default". Pinned by
  tests/agent-register-hardening.test.js 3/3.
- [x] R-5 §12.3 work-account surface — shipped v0.43.23 (see above).
- [ ] R-2 disconnect-key warnings — post-customer.
- [x] R-6 existing-stakeholder-import — SHIPPED v0.43.26 (CSV import + reconcile semantics; all six rehearsal gaps now closed).

## QA audit findings 2026-12-09 (tools/qa-audit sweep + form-probe)

- **P1 (found & fixed same cycle) — native slug validation was silently DEAD**:
  `pattern="[a-z0-9-]+"` has a literal trailing `-` in the character class,
  which is a SyntaxError under the RegExp `v` flag Chromium uses for HTML
  `pattern` since ~112 — and per spec an uncompilable pattern silently drops
  the constraint (`validity.valid: true` for "BAD SLUG!!", proven live).
  `SLUG_RE` in app.js was the only working guard. Fixed with an escaped dash
  (`[a-z0-9\-]+`); probe-verified. **Portfolio implication: audit every
  `pattern=` attribute with a bare literal dash or v-flag-reserved punctuator.**
- **P2 — signup custom error path lacked a11y signals** (now wired:
  `setCustomValidity` + `aria-invalid` mirror on the SLUG_RE path, cleared on
  input). Probe-precision note: form-probe pre-labels before clicking, so its
  "no mutations" finding covers labeled invalid-input submits (caught by the
  slug regex), not literally empty ones — native `required`/`pattern` is the
  empty-submit guard and is now actually working.

- [x] RESOLVED (v0.44.28) — signup validation a11y gap: superseded by the P1
  v-flag pattern fix (v0.44.6) plus the wired custom-error a11y signals
  (see the v0.44.6-era note at this file's "P2 — signup custom error path").
  Native `required`/`pattern` carry the constraint; the custom path mirrors
  failure with `aria-invalid` + `setCustomValidity`. Nothing left to wire.
- [x] RESOLVED (v0.44.28) — no robots.txt / sitemap.xml on unitedbeats.net
  (was 404): server now serves both (/robots.txt allows + names the sitemap;
  /sitemap.xml lists root + the five view areas as absolute, request-host-
  scoped locs — whitelabel domains get self-referential sitemaps, zero
  canonical leak). The five URLs are real because frontend/app.js now wires
  ?view= deep links (address bar syncs on area switch; hash routes are not
  crawler-fetchable). Contract: static-crawl-routes.test.js 3/3 (R-RB1,
  R-SM1, R-SM2 incl. the whitelabel host case).
- [x] CLOSED (v0.44.32, tooling-sweep evidence) — mangled generated link
  observed in the RealEstateCRM surface:
  `https://excellegacyrealtygroup.sitec/Program%20Files/Git/dashboard/settings`
  (Git-Bash path mangling baked into a URL builder). Root cause was TOOLING,
  not product: tools/cdp.mjs's `open` command took a relative path through
  git-bash argv and got MSYS-mangled; the refuse-non-absolute-URL guard has
  been in place since 2026-12-08. This cycle's sweep found NO product-side
  generator (grep-clean across backend/frontend/deploy) — guest-exec.mjs takes
  freeform commands and documents the MSYS class in HANDOFF gotchas.
- **Verified good**: 28 form submit clicks across 5 views, **zero mutations
  fired** — empty/invalid validation gate holds on production. Mode gate:
  parity hides the 3 enhanced-only elements, enhanced reveals them.
- [ ] PRODUCTION QA-tenant purge (found 2026-12-09 by the Muse-side crawl,
  cross-referenced in docs/AUDIT_COVERAGE_MATRIX_2026-12-09.md): the Dec 7
  audits left orphan QA tenants in production — `qa-audit-test`,
  `qa-audit-test-org`, `qa-audit-test-org2` — still needing a gateway-token
  purge. NOT autonomous: production teardown is destructive + credential-
  bearing; owner call. Route when ready: R-3 DELETE /api/tenants/:id with the
  confirm-exact-match guard + audit tombstone.
- [x] DONE (v0.44.44, 2026-12-11) — P2 prod-audit view-segment sampling nit:
  `activeView` was sampled off a bare `[data-view].active` first-match
  (ambiguous: `index.html` has TWO `data-view="console"` nav buttons) and
  before the highlight settled, so the signup segment reported
  `activeView:"console"` while `#view-signup` was loaded. Probe-side fix in
  `tools/qa-audit/prod-audit.mjs`: prefer `.nav[data-view].active`, poll a
  bounded 4s until nav highlight AND `#view-*` panel agree
  (`awaitViewSettle`), stamp `settled`/`settleWaitMs`/`panelView` on every
  snapshot. Live re-sweep 5/5 matching. Pinned by
  `tests/prod-audit-settle.test.js` 4/4.
- [x] DONE (v0.44.34) — labeled `[QA-AUDIT-TEST]` success-path CRUD with
  deliberate cleanup: tools/qa-audit/crud-success.mjs, 24/24 across all five
  surfaces (tasks/spaces/memory/agents/channels) — full create→list→update→
  delete→gone round trips, double-delete 404 honesty, needle-bound two-row
  isolation (A dies, B survives), zero-residue cleanup ledger. Runtime-
  confirmed: fact delete route is /api/memory/:id (the memMatch route), not
  /api/memory/facts/:id. Next: the muse.ai collaborative leg (blocked: Muse
  tab login + connector allow-site-access).
- **Footnote on the v-flag pattern class**: the portfolio audit found one
  schema-driven constraint (`pattern="${schema.pattern}"`) — any schema that
  ever supplies a bare literal `-` (or other `v`-reserved punctuator) inside a
  character class silently loses its constraint in Chromium 112+. The
  schema-driven validator is gone from this tree; the portfolio guard is now
  `tests/html-pattern-vflag.test.js` (every frontend `pattern=` must compile
  under RegExp `v`, plus the escaped-dash slug pin). If a schema pattern
  validator returns, it needs the same compile check at its boundary.

## 2026-12-09 dual-agent audit findings (docs/AUDIT_COVERAGE_MATRIX_2026-12-09.md)

- [x] **P1 F4 — signed-out silent no-ops** (Muse crawl) — FIXED v0.44.42
  (2026-12-10): truth-table run of tools/qa-audit/feedback-probe.mjs
  against production found 12 visible / 3 genuine SILENT / 1 not-found.
  The 3 silent rows got visible feedback: admin/Add role (draft notice via
  #wlStatus + banner), admin/Enable push (say() speaks before/after every
  Notification.requestPermission outcome), console/Checkpoints (opens
  #sessionTools details first so results are not written into a closed
  panel; banners on empty/error). console/Copy is a per-message button,
  not a global control (inventory mismatch, not a handler defect) —
  probe now reports not-found (NO-BTN) for it. Re-run the probe
  post-deploy and expect 0 silent rows.
  Original report:
  ~17 controls (Console: + New chat, Checkpoints, composer +, Copy; Automate:
  Create sandbox, Refresh, Add task, Add objective, Publish space; Memory:
  Add fact; Admin: Create tenant, Save brand/persona, Add role, Save roles,
  Enable push, Send test push) return early WITHOUT the gate banner while
  other forms validate visibly. Root cause: per-handler pre-gate early-returns
  (unauthedGate banners fine on non-quiet api() calls). Fix shape: route the
  early-returns through the same visible-feedback path (inlineFail/showBanner).
- [x] **P2 F5 — Role Remove persists local draft instantly**: FIXED
  v0.44.42 (2026-12-10) — confirm() before draft removal, status + banner
  that the removal is draft-only until "Save roles", tooltip updated.
  Keeps the fill-then-Save roles model.
- [x] **P2 F6 — enhanced-features toggle desyncs across tabs**: FIXED
  v0.44.42 (2026-12-10) — installUiMode now listens for `storage` events
  on STORAGE_KEY (`angelagent-ui-mode`) and republishes the mode + refreshes
  the toggle checkbox. Pinned by tests/ui-mode.test.js.
- [x] **P2 F7 — org-id auto-fill silently strips invalid characters**:
  FIXED v0.44.42 (2026-12-10) — flagSlugClean() announces every clean in
  #signupSlugHint ("Organization id cleaned to …") on both the auto-fill
  path and manual slug edits. Pinned by tests/signup-selfserve.test.js.
- [x] CLOSED as not-ours (2026-12-11) — **P2 F8 first-visit-only buttons**
  ("View health status", "Open admin" on the Get Started card). `git log -S`
  for both labels hits ONLY the audit docs that filed F8 — these strings
  never existed in tracked product code (4-pattern grep, also clean in
  frontend/sw.js + tools/). SW is network-first (angelagent-v4). Class:
  audit capture artifact (same as the phantom `console/Copy` global) or a
  foreign surface misread as ours. A first-visit repro of THIS app cannot
  resurrect a string the app never shipped. Reopen ONLY with a
  screenshot/evidence dump showing them in the AngelAgent DOM.
- [x] **P2 F9 — key-custody intro lines overlap/collide at 1920x1000**:
  FIXED v0.44.42 (2026-12-10) — `.sub`'s -8px heading margin pulled the
  custody intro up into its `<summary>`. `details > .sub { margin: 6px 0 0 }`
  resets it. Pinned by tests/key-custody.test.js.
- [x] FIXED v0.44.40 (audit F1-F3): ?view= sync preserved ?tenant= (was
  wiping the whole query string — my v0.44.28 regression, Muse caught it);
  Approvals jump now syncs URL; gateway-token copy unified to "Admin ->
  Config -> Gateway token" (5 sites). Live-proven on production.
