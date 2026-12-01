# Changelog

All notable changes to AngelAgent. **`VERSION.md` is the single version source** —
it carries the authoritative, full-detail entry for every release (it feeds
`/api/health`). This file is the human-facing rolling summary; when in doubt,
`VERSION.md` wins.

Format: newest first. Dates are build dates; every entry here corresponds to a
git commit whose message carries the exact version number.

## [0.27.0] — 2026-11-30

### Added

- **Consolidated dashboard**: one page, four value-ordered areas (Console > Automate > Memory & Agents > Admin) replacing seven fragmented views; every control tooltipped.
- **Sandbox & VMs panel** (Automate): full lifecycle UI — create, in-guest exec, snapshot, rollback, pause, resume, destroy — for both the workspace dev cell and real Cloud Hypervisor microVMs.
- **Audit log viewer**, **session checkpoints + subagent list**, **agent heartbeat**, **channel create/join**, **connector delete**, **push unsubscribe**, **memory-backend status** panels (all previously API-only).
- **System tray** (`deploy/tray/AngelAgentTray.ps1`): stack status + start/restart/stop for backend, LiteLLM, Postgres, WSL VM stack; run tests; "Quit ALL servers & exit".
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
