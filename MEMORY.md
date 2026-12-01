# AngelAgent — Memory (architectural observations & design preferences)

> Internal working notes for AI agents and humans: codebase traits, recurring
> patterns, and the design preferences that keep decisions consistent. Session
> history lives in `HANDOFF.md`; versioned detail in `VERSION.md`.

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
