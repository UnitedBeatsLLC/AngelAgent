# AngelAgent stack orchestrator — stop any/all local components started by
# start-all.ps1 (or the tray). Stops by port ownership / systemd unit, which is
# reliable regardless of which script launched the process.
#
# Usage:
#   .\deploy\stop-all.ps1                # backend only (default)
#   .\deploy\stop-all.ps1 -All           # everything including the WSL VM stack
#   .\deploy\stop-all.ps1 -LiteLLM -Postgres
param(
  [switch]$All,
  [switch]$Backend,
  [switch]$LiteLLM,
  [switch]$Postgres,
  [switch]$VmStack
)
$ErrorActionPreference = 'Continue'
if ($All) { $Backend = $LiteLLM = $Postgres = $VmStack = $true }
if (-not ($Backend -or $LiteLLM -or $Postgres -or $VmStack)) { $Backend = $true }

function Stop-PortOwner([int]$Port, [string]$Name) {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if (-not $conns) { Write-Host "[$Name] nothing listening on :$Port"; return }
  foreach ($c in $conns) {
    $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    if ($proc) {
      # Guardrail: only ever stop the process that actually owns the expected
      # port, and only when its image is node/python/postgres (never arbitrary).
      if ($proc.ProcessName -match 'node|python|postgres') {
        Stop-Process -Id $proc.Id -Force
        Write-Host "[$Name] stopped pid $($proc.Id) (was on :$Port)"
      } else {
        Write-Host "[$Name] port :$Port owned by unexpected process $($proc.ProcessName) (pid $($proc.Id)) - NOT stopping"
      }
    }
  }
}

if ($Backend)  { Stop-PortOwner 4173 'backend' }
if ($LiteLLM)  { Stop-PortOwner 4000 'litellm' }
if ($Postgres) {
  # Prefer a clean pg_ctl shutdown of the dev cluster; fall back to the port owner.
  $pgbin = 'C:\Program Files\PostgreSQL\18\bin'
  $data = "$env:TEMP\angelagent-pgdata"
  if (Test-Path "$pgbin\pg_ctl.exe") {
    & "$pgbin\pg_ctl.exe" stop -D $data -m fast 2>$null
    Write-Host '[postgres] pg_ctl fast shutdown issued'
  }
  Stop-PortOwner 55433 'postgres'
}
if ($VmStack) {
  # Stop the WSL systemd user services (leave the distro itself running).
  wsl -u hyper -e systemctl --user stop angelagent-vm-supervisor angelagent-ch-relay angelagent-vsock-relay angelagent-ch 2>$null
  Write-Host '[vm-stack] WSL user services stopped (distro left running)'
}

Write-Host 'stop-all: done'
