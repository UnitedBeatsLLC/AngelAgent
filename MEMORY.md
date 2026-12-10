# AngelAgent — Memory (architectural observations & design preferences)

> Internal working notes for AI agents and humans: codebase traits, recurring
> patterns, and the design preferences that keep decisions consistent. Session
> history lives in `HANDOFF.md`; versioned detail in `VERSION.md`.

## Release discipline (learned 2026-12-09, the hard way)

- **Cut releases through `tools/release.mjs`, never by hand.** A parallel
  agent lane raced a hand-rolled release mid-write: its CHANGELOG write
  clobbered another lane's entry, dropped a whole version section, and
  regressed the index.html version meta. The tool shrinks the whole sequence
  (VERSION.md bump -> meta sync -> CHANGELOG entry -> VERIFY -> atomic commit
  with the version in the message -> push) into ONE process, and its
  **post-commit proof** asserts `git show --name-only --format= HEAD` actually
  contains VERSION.md + CHANGELOG.md + frontend/index.html before it claims
  success. If the proof fails, reconcile by hand and re-run with
  `--skip-verify`.
- **Never trust the push output as release evidence.** "Pushed" does not mean
  "the commit contains what its message says" — verify with `git show --stat`
  whenever a message claims release files.
- Contract tests: `tests/release.test.js` (bump semantics, changelog shape,
  the exactly-one-meta rule, the proof parser).

## Deploy discipline (learned 2026-12-10)

- **`deploy/deploy-hetzner.sh` full-repo tar can stall past 5 minutes** when
  fat trees (HyperNexus ~1.6GB, deploy/embed-model-runner ~250MB) sit in the
  working copy: Windows Git-Bash tar still walks a lot of I/O even with
  excludes. If the sync times out, do NOT assume nothing landed — check
  `VERSION.md` + a canary file size on the host first.
- **Fallback when the full tar stalls**: pack just the changed runtime files
  (`frontend/*`, `VERSION.md`, `tools/qa-audit/*`) to a small tar, scp to
  `/tmp`, extract under `/var/www/angelagent`, then
  `pm2 restart angelagent --update-env`. Post-deploy: on-host
  `node deploy/idempotency-probe.mjs` (reads
  `/root/.angelagent-gateway-token` — it 401s from a workstation) and
  `node tools/qa-audit/feedback-probe.mjs https://unitedbeats.net`.
- **`/api/health` reads `VERSION.md` at runtime** (the single version source);
  pm2's displayed package.json version can lag. Trust the health JSON.
- Exclude list now skips `./deploy/embed-model-runner` wholesale and
  `./HyperNexus.partial-clone-archived*` (the remote leftover that the
  `./HyperNexus` pattern missed).

## Codebase traits

- **Zero runtime dependencies** in `backend/` (Node 22, `node:sqlite` optional).
  Adding an npm dependency is a decision to argue for, not a default.
- **Single version source**: `VERSION.md` -> `backend/src/version.js` ->
  `/api/health` + MCP server. Never hardcode a version anywhere else.
- **Store interface** (`backend/src/store.js`) has exactly one document shape;
  `SqliteStore` and `PgVectorStore` slot behind it. New persistence = new
  adapter, same interface.
- **Tests are the gate**: `npm --prefix backend test` (53 tests). `tools/verify.mjs`
  asserts full TAP counts so truncated output can never fake a green.
- **Frontend is innerHTML-free** (pi-lens enforces it): DOM-builder `h()` +
  `fill()` (replaceChildren), textContent semantics everywhere. Do not
  reintroduce `innerHTML`, even escaped — the builder is the pattern.
- **Fail-closed security**: unknown tools → approvals, unknown manifest scopes →
  empty, secret-shaped connector fields → 400, gateway auth when configured,
  timing-safe comparisons, security headers on every response.
- **Lint gates are hard** (pi-lens/biome): unused variables, unguarded
  `JSON.parse`, and `innerHTML` block edits before they land. Design for them:
  safe wrappers (`loadMe()`), DOM builders, `_`-prefixed intentional unused.

## Operational preferences

- **Everything heavy runs BelowNormal priority** (backend, LiteLLM, Postgres,
  WSL VM processes via Windows start scripts). The dev laptop must stay responsive.
- **Runtime artifacts to `logs/`** (gitignored). Data stores under
  `backend/data/` (gitignored). Docs and memory files are committed.
- **WSL specifics**: the distro tears down when no WSL client is attached — keep
  a `wsl sleep infinity` keeper during Windows-driven VM work. Services are real
  systemd user units (linger enabled), not transient `systemd-run` jobs.
- **Supervisor over direct CH**: `CH_SUPERVISOR_URL` (multi-VM, :8090) is the
  recommended path; direct `CH_API_URL` (:8088) is single-VM/debug.
- **Scripts delegate, never duplicate**: `start-all.ps1`/`stop-all.ps1` call the
  per-service scripts; the tray calls the orchestrators. One behavior change,
  one file.
- **Destructive UI actions use two-step inline confirms** (arm → fire), not
  modal dialogs (modals wedge automation and interrupt flow).

## Design preferences (decisions to keep making)

- **Honest capability reporting** over optimistic status: a panel that says
  "disabled, here's why" beats a dead button.
- **Show governance to the governed**: flow rules and manifest previews are
  employee-visible by design.
- **Bounded retries on known-transient signals only** (see
  `execGuestWithBootRetry`): retry "not ready" windows, never real failures.
- **Contract-first API naming**: `create/exec/snapshot/rollback/pause/resume/
  destroy` for sandboxes; REST nouns for the rest. The sandbox contract string
  in `/api/sandbox` is documentation and test surface at once.
- **Comment the *why*, the tradeoffs, and the rejected alternatives** — the
  what is in the code.

## Known sharp edges (don't rediscover these)
- Release-tool lane race (2026-12-09, v0.44.36): a parallel lane's `git add .`
  sweep committed this lane's in-flight release state (VERSION.md bump +
  CHANGELOG + a new test) into the LANE'S commit (d7754a6) mid-release, so
  `tools/release.mjs` crashed at its atomic-commit step with only a Node
  stack tail. Inspection showed the work fully landed and pushed — the
  failure was in the tool's reporting path, not the content. Rule: after a
  release-tool crash, inspect `git log`/`git status`/`HEAD:VERSION.md` before
  re-running; the content may already be in HEAD via a lane sweep.
  Hardening candidate: treat an empty-tree commit as "absorbed by lane" and
  verify content-in-HEAD instead of crashing.

- Cloud Hypervisor's HTTP parser needs explicit `Content-Length` (no chunked).
- CH version endpoint is `/api/v1/vmm.ping` (not `vmm.version`); `vm.delete` is
  **PUT**, not DELETE (DELETE -> 405).
- Snapshot destinations must pre-exist (the supervisor mkdirs; direct mode must too).
- WSL localhost forwarding can sleep between invocations — re-run
  `start-cloud-hypervisor.ps1` before driving VMs after idle.
- The guest rootfs has no `/tmp` in the initramfs variant (v0.26 rollback test
  tripped on it); the agent/pg rootfs variants fix it.
- **Plain-disk guest boots never execute `/init`**: the kernel init search starts
  at `/sbin/init`, and `busybox --install` creates a `/bin/init` that hijacks
  PID 1 with its default askfirst console. Put init at BOTH `/sbin/init` and
  `/init` (build-pg-rootfs.py does; symptom was a silent
  "Please press Enter to activate this console.").
- The pg-rootfs baked init predates the IronBeat->AngelAgent rename (marker
  `IRONBEAT_PG_READY`, initdb superuser `ironbeat` in old images); rebuild from
  the fixed builder for ANGELAGENT naming.
- Guest-agent commands run through a shell: pipe SQL through base64
  (`echo <b64> | base64 -d | psql ... -f -`) instead of quoting it twice.
- `pkill -f <pattern>` self-matches the invoking shell wrapper — kill by PID.
- The vsock-relay base service is systemd-owned (`angelagent-vsock-relay`);
  don't blanket-pkill `vsock-relay` processes.
- muse.ai's composer rejects synthetic insertText/key events from the DOM; at
  the CDP level `Input.insertText` (trusted IME input) works — `tools/cdp.mjs
  post` uses it plus real mouse clicks.
- **Stale-build phantom P1s (audit 2026-12-05):** when the live `app.js` sha
  differs from repo HEAD, dead-looking features are usually just old bundles —
  unsurfaced 401s masquerade as broken links, stuck loaders, and empty lists.
  Always redeploy to HEAD + run the authenticated pass before triaging anything.
- **CDP occluded-window throttling:** if the Edge window is behind the terminal,
  `document.visibilityState` stays hidden and in-page `fetch`/timers freeze;
  promise-returning `Runtime.evaluate` hangs while sync evals answer instantly.
  `Page.bringToFront` is NOT enough (reorders tabs within Edge only) —
  `Emulation.setFocusEmulationEnabled({enabled:true})` is the fix (now baked
  into `tools/cdp.mjs` and `tools/cdp-audit.cjs`).
- **`fetch(body: <object>)` coerces to `[object Object]`** and the server answers
  `400 invalid JSON body`; always `body: JSON.stringify(x)`.
- **Windows Node 24 `node --test <dir>`** treats the directory as a module path
  and reports a phantom `Cannot find module` test failure; use a glob
  (`node --test "dir/*.test.mjs"`).
- **Frontend route wiring uses template literals** (`/api/connectors/${name}/call`)
  — literal-string greps report false "no-UI" gaps; check backtick forms too
  (route-vs-UI audit 2026-12-06 found 7 phantoms, 2 real gaps).
- **Tenant ids fan out to five stores** (tenant-agents, billing, sessions,
  memory, notification/connected-accounts) with uncoordinated delete paths;
  there is no teardown route, so labeled test tenants persist (see IDEAS.md #1
  for the unified-registry fix).
- **L2 kernel capability asymmetry (2026-12-06):** fact writes + keyword/FTS
  search healthy; vector search depends on the flaky embed pipeline
  (`modelLoaded:false` symptom) — a vector timeout is NOT data loss; verify with
  keyword search before assuming a write failed.
- **Untracked docs get swept by parallel-lane housekeeping in this shared tree**
  — commit documentation the moment it is written (docs/tenant-zero was lost
  once and rebuilt from session history).
- **Build scripts that COPY a binary instead of compiling it** (2026-12-06):
  build-pg-rootfs.py shipped a stale prebuilt guest-agent and C-source edits
  silently never landed in images. Verify the ARTIFACT (strings-grep the built
  image for the new string) before trusting any source-level test — the old
  "stale-build phantom" edge is about deploys; this one is about build inputs.
- **No cache headers = stale external clients forever**: the SPA was served
  with zero cache-control (node static + proxied nginx), so other people's
  browsers kept old app.js across deploys and reported phantom "deploy
  failed" bugs. Redeploying to HEAD (the stale-build edge) is necessary but
  not sufficient for THIRD-PARTY clients — the server must send `no-cache`
  (now three layers: backend static, nginx vhost, network-first SW).
- **Interrupted `git fetch` corrupts packs** ("invalid index-pack output" +
  tmp_pack residue in .git/modules/<sub>): don't retry in a loop — verify no
  unpushed work (`origin/main..main` + porcelain), archive the corrupt module
  storage (rename to *.corrupt-bak-<date>; recursive delete is policy-blocked
  here, so leave the archive for manual cleanup), then one fresh fetch;
  objects already transferred make the completion fetch fast.
- **Cloud Hypervisor serial files TRUNCATE per boot** — counting boot markers
  silently breaks multi-boot assertions; use count-DIFFERENCES of durable
  logs instead (pg.log starts/recoveries/clean-stops) plus liveness polls.
- **Test-harness false negatives (2026-12-06)**: `textContent` on `<input>` is
  always "" (read `.value`), `min=1` number inputs silently block form
  submission (fill valid values), clicking the first `button` in a form may
  hit a non-submit button (use `requestSubmit()`), and `node --test` racing a
  deploy reports phantom failures (re-run before believing it).

## Hard-won gotchas (2026-12-06 cycle)

- **npm TLS on pink**: `NODE_OPTIONS=--tls-min-v1.3` (hardening) + a
  TLS-1.2-only middlebox = `ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION` on every
  registry fetch. Install with `NODE_OPTIONS= npm ...`. The hetzner host is
  unaffected.
- **npm v11 install-scripts gate** silently skips transitive postinstalls -
  `@xenova/transformers` REQUIRES `sharp` at import time (its image utility)
  even for text-only pipelines, so an unapproved sharp breaks the embed
  runner at module load. `deploy/embed-model-runner/install.sh` approves
  sharp + protobufjs and rebuilds; keep that in any fresh install path.
- **base64url tamper tests**: a signature's LAST character carries only 4 real
  bits (2 pad), so `sig.replace(/.$/, "x")` is a no-op ~1-in-16 ("x" = nibble
  0xC + pad bits). Tamper the FIRST signature char instead (full 6-bit
  position) - the verifier was never wrong, the test's forgery was.
- **Idempotent delivery is not replay** (v0.43.18): identical (sender, nonce,
  signature) resubmits are transport retries -> minimal duplicate ack on the
  ORIGINAL id, and the HTTP handler must SHORT-CIRCUIT before re-bridging to
  the kernel bus (a duplicate re-bridge is itself a second delivery, which
  §12.3 #2 forbids). Same nonce + different payload = the real attack, still
  409. Ed25519 determinism is what makes "identical signature = identical
  envelope" provable.
- **Parallel tool-call race**: an `edit` + `git commit` issued in the SAME
  tool block race - the commit can run before the edit hits disk ("no changes
  added"). Sequence them across turns.
- **pi-lens markdownlint phantoms**: HANDOFF.md's historical prose contains
  protocol markers (`__AGENT_DONE__`) and placeholder tokens (`<ver>`,
  `<hash>`) that lint as strong-style/inline-HTML. "Fixing" them corrupts
  technical docs - leave the content, strip only real trailing whitespace.

## 2026-12-08 — tenant-scope doctrine + probe automation traps

- **Tenant resolution doctrine:** every tenant-scoped write resolves through
  `tenantFromBody(req, b)` (body > ?tenant= > pin; 403 on pin mismatch; 404 on
  unknown). NEVER trust `b.tenantId` directly and never default to "demo" -
  that was a P0 cross-tenant write hole in 8 routes. The helper exists at
  backend/src/server.js near tenantOf().
- **Test DB isolation:** any test file that boots src/server.js MUST set
  ANGELAGENT_DB to a temp file BEFORE the import. The default store path
  (backend/data/angelagent.json) is shared across npm test's parallel file
  processes and interleaved saves evict each other's state (~1-in-3 flake).
- **Probe automation:** see HANDOFF 2026-12-08 for the full trap list (innerText
  vs display:none, view-router lazy loads, button scope matching, banner-text
  regex false positives, global-vs-non-global replace in patch scripts).
