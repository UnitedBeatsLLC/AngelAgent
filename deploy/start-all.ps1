# AngelAgent stack orchestrator — start any/all local components.
# Consolidates the individual deploy scripts behind one entry point without
# replacing them (they remain the primitives this script delegates to).
# EVERY heavy process is started BelowNormal so the laptop stays responsive.
#
# Usage:
#   .\deploy\start-all.ps1                 # backend only (default hot path)
#   .\deploy\start-all.ps1 -All            # backend + LiteLLM + Postgres + WSL VM stack
#   .\deploy\start-all.ps1 -Backend -Postgres
param(
  [switch]$All,
  [switch]$Backend,
  [switch]$LiteLLM,
  [switch]$Postgres,
  [switch]$VmStack
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
if ($All) { $Backend = $LiteLLM = $Postgres = $VmStack = $true }
if (-not ($Backend -or $LiteLLM -or $Postgres -or $VmStack)) { $Backend = $true }

function Test-Port([int]$Port) {
  return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

if ($Backend) {
  if (Test-Port 4173) {
    Write-Host '[backend] already listening on :4173'
  } else {
    # Auto-wire the real VM driver when the multi-VM supervisor is up and no
    # explicit driver was chosen: the dashboard Sandbox panel should drive real
    # microVMs out of the box on this host instead of shipping disabled.
    if (-not $env:ANGELAGENT_SANDBOX_DRIVER -and (Test-Port 8090)) {
      $env:ANGELAGENT_SANDBOX_DRIVER = 'cloud-hypervisor'
      if (-not $env:CH_SUPERVISOR_URL) { $env:CH_SUPERVISOR_URL = 'http://127.0.0.1:8090' }
      Write-Host '[backend] VM supervisor detected on :8090 - sandbox driver=cloud-hypervisor'
    }
    # Same idea for Postgres vector memory: the dev cluster on :55433 is the
    # documented deployment shape (v0.20.0), so enable it whenever the cluster
    # is up and the operator hasn't chosen explicitly (ANGELAGENT_PG=off wins).
    if (-not $env:ANGELAGENT_PG -and (Test-Port 55433)) {
      $env:ANGELAGENT_PG = 'on'
      if (-not $env:ANGELAGENT_PSQL) { $env:ANGELAGENT_PSQL = 'C:\Program Files\PostgreSQL\18\bin\psql.exe' }
      Write-Host '[backend] Postgres detected on :55433 - ANGELAGENT_PG=on (vector memory)'
    }
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { $node = 'C:\Users\hyper\AppData\Local\node22\node.exe' }
    $p = Start-Process $node -ArgumentList 'backend\src\server.js' -WorkingDirectory $root -WindowStyle Hidden `
      -RedirectStandardOutput "$logDir\backend.log" -RedirectStandardError "$logDir\backend.err.log" -PassThru
    $p.PriorityClass = 'BelowNormal'
    # Wait for /api/health before reporting success so callers can chain safely.
    $ok = $false
    for ($i = 0; $i -lt 15; $i++) {
      Start-Sleep -Seconds 1
      try { $h = Invoke-RestMethod 'http://127.0.0.1:4173/api/health' -TimeoutSec 2; $ok = $true; break } catch {}
    }
    if ($ok) { Write-Host "[backend] $($h.service) v$($h.version) live on :4173 (pid $($p.Id), below-normal)" }
    else { Write-Host '[backend] WARNING: no /api/health response after 15s - check logs\backend.err.log'; exit 1 }
  }
}

if ($LiteLLM) {
  if (Test-Port 4000) { Write-Host '[litellm] already listening on :4000' }
  else { & "$PSScriptRoot\litellm\start-litellm.ps1" }
}

if ($Postgres) {
  if (Test-Port 55433) { Write-Host '[postgres] already listening on :55433' }
  else { & "$PSScriptRoot\start-postgres.ps1" }
}

if ($VmStack) {
  # WSL VM stack: Cloud Hypervisor + relays + multi-VM supervisor (systemd user
  # services inside WSL; the start script verifies each hop from Windows).
  & "$PSScriptRoot\start-cloud-hypervisor.ps1"
}

Write-Host 'start-all: done'
