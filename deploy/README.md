# deploy/ — AngelAgent operational scripts

Every heavy process starts at **BelowNormal** priority so the laptop stays responsive.
Runtime logs land in `../logs/` (gitignored). Orchestration entry points are
`start-all.ps1` / `stop-all.ps1`; the tray (`tray/AngelAgentTray.ps1`) calls the same.

## Windows entry points

| Script | What it does |
| --- | --- |
| `start-all.ps1` | Start any/all components: `-Backend` (default) `-LiteLLM` `-Postgres` `-VmStack` or `-All`. Waits for `/api/health` before reporting the backend live. |
| `stop-all.ps1` | Stop any/all components (mirror switches, `-All`). Stops by port ownership with a process-name guardrail; Postgres gets a clean `pg_ctl` shutdown first. |
| `tray/AngelAgentTray.ps1` | System-tray icon (WinForms NotifyIcon, zero deps). Open Dashboard, per-service start/restart/stop, run test suite, **Quit ALL servers & exit**, or exit leaving servers running. Live status in the menu; actions logged to `logs/tray-actions.log`. |
| `start-postgres.ps1` | Dev Postgres 18 cluster (`$env:TEMP\angelagent-pgdata`, trust auth, 127.0.0.1:55433). |
| `litellm/start-litellm.ps1` | LiteLLM sidecar (:4000 → kernel :7778) with `config.yaml` model routing. |
| `start-cloud-hypervisor.ps1` | Bring up the WSL VM stack (Cloud Hypervisor + ch-relay :8088 + vsock-relay :8089 + multi-VM supervisor :8090) via systemd user services, and verify `vmm.ping` from Windows. Keep a `wsl sleep infinity` keeper (or an open WSL terminal) during Windows-driven VM work — WSL tears the distro down when no client is attached. |

## WSL-side services (installed by `guest/install-ch-services.sh`)

| File | Role |
| --- | --- |
| `ch-relay.py` | Forwards the Cloud Hypervisor unix-socket API to TCP :8088 (systemd unit `angelagent-ch-relay`). |
| `vsock-relay.py` | Bridges the guest agent's AF_VSOCK socket to TCP :8089 per VM (`angelagent-vsock-relay`). |
| `vm-supervisor.py` | Multi-VM supervisor on :8090: one Cloud Hypervisor per user (own API socket, vsock relay port 19001+, serial log, 32 MiB persistent ext4 disk under `~/vmtest/users/`), proxying each VM's REST API (`angelagent-vm-supervisor`). |

## Guest images (`guest/`)

| File | Role |
| --- | --- |
| `guest-agent.c` | Static C agent (AF_VSOCK :1025): one shell command per connection, `__AGENT_DONE__:<exit>` marker. Unauthenticated by design — the trust boundary is the host vsock socket file; never expose the relay beyond localhost. |
| `build-guest-assets.py` | Builds kernels/initramfs variants (`--agent` adds the guest agent; `--boot-twice` proves disk persistence). |
| `build-pg-rootfs.py` | Builds the Postgres-capable guest rootfs (ext4 disk with busybox + guest agent + PostgreSQL 16) — the per-VM Postgres placement for the pre-networking topology. Run as root inside WSL. |
| `install-ch-services.sh` | Installs/enables the persistent systemd user units (survives WSL session cycles). |
| `reset-vms.sh` | Remove all per-user VM state (disks, snapshots, serial logs). |

## Backend driver configuration (VM mode)

```powershell
$env:ANGELAGENT_SANDBOX_DRIVER = 'cloud-hypervisor'
$env:CH_SUPERVISOR_URL  = 'http://127.0.0.1:8090'   # multi-VM supervisor (recommended)
# direct mode alternative: CH_API_URL='http://127.0.0.1:8088' + CH_KERNEL/CH_INITRAMFS/CH_DISK_TEMPLATE
```

With the supervisor set, `POST /api/sandbox/sessions` creates a per-user VM and
in-guest exec runs through the per-VM vsock relay automatically (guest port is
recorded on the session). Fresh-VM exec retries the boot window automatically
(`execGuestWithBootRetry`, v0.27.0).
