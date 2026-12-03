# SANITIZATION LOG — content-filter risk audit

> Per the Master Multi-Agent Architecture directive (2026-12-03): identify
> filenames, strings, fixtures, or media that trigger LLM/platform safety
> filters. Renames happen ONLY when low-risk (no import/path/submodule
> breakage). Everything risky-but-entangled is logged here **untouched** and
> escalated to Robert instead.

## Rules applied

1. Rename only when nothing references the file (no imports, no build paths,
   no runtime path constants, no submodule state).
2. Every rename gets an entry here (original → new, timestamp, reason) and,
   where the file is content-bearing, an adjacent sidecar.
3. If in doubt: **leave it, report it, ask.**

## Findings (2026-12-03, scan of AngelAgent + parent workspace)

| Path | Trigger | Risk class | Decision |
|---|---|---|---|
| `workspace/hyperporn/` (whole project dir + media under it: `intermediates/*.mp4`, `v8_bedmix.mp4`, `mask_p26_fixed.mp4`, …) | directory name contains an adult-content token that trips LLM + app-store + email filters | **HIGH** — renaming the project dir breaks git remotes, build scripts, sibling lanes' configs, and its own history | **UNTOUCHED — asking Robert.** Suggested rename if he approves: `hyperporn/` → `hpgn/` (with a `SANITIZATION_LOG` sidecar note in the parent workspace). The media FILE names themselves are benign (`poolA_gop26_v2.mp4` etc.) — only the directory token is the trigger. |
| `HyperNexus/` (submodule) `go/internal/mcpimpl/takashito_linode_mcp_server.go` (+4 copies: `go/internal/tools/_disabled/`, `archive/go_enterprise_sales_bot/borg/go/internal/mcpimpl/`, `..go_backup_old/`) | filename contains a profanity substring (`…shito…`) that crude substring filters flag | **HIGH** — Go package/file references + 4 duplicated copies across submodule and archive trees; renaming inside a submodule also detaches its commit pin | **UNTOUCHED — asking Robert.** If approved, rename to `linode_mcp_server.go` in the submodule's own repo (a HyperNexus commit, not a local rename). |

## Clean

- AngelAgent repo (backend/, frontend/, deploy/, docs/, tests): **no
  triggered filenames or strings** — grep for the flagged token families
  (`porn|xxx|nude|nsfw|fuck|shit`) over docs/, frontend/, backend/test/
  returned zero hits.
- Workspace media outside the two paths above: no triggered filenames
  (bounded depth-3 scan of mp4/jpg/png/gif/webp).

## Open questions for Robert

1. Approve `hyperporn/` → short codename rename? (I will do it atomically with
   git-remote + scripts updates, or leave it.)
2. Approve the submodule-side rename of `takashito_linode_mcp_server.go`?
   (That one is a HyperNexus commit — coordinate with the HyperNexus lane.)
