# Start the LiteLLM sidecar for AngelAgent (below-normal priority; heavy process).
# Usage: .\deploy\litellm\start-litellm.ps1 [-Port 4000]
param([int]$Port = 4000)
$ErrorActionPreference = 'Stop'
if (-not $env:ANGELAGENT_KERNEL_API_KEY) { $env:ANGELAGENT_KERNEL_API_KEY = 'angelagent-local-dev' }
if (-not $env:LITELLM_MASTER_KEY) { $env:LITELLM_MASTER_KEY = 'angelagent-local-dev' }
$p = Start-Process litellm -ArgumentList '--config', "$PSScriptRoot\config.yaml", '--port', $Port -PassThru -WindowStyle Hidden
$p.PriorityClass = 'BelowNormal'
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  try { $h = Invoke-RestMethod "http://127.0.0.1:$Port/health/liveliness" -TimeoutSec 3; Write-Host "litellm live on :$Port (pid $($p.Id))"; exit 0 } catch {}
}
Write-Host "litellm did not come up within 60s (pid $($p.Id))"; exit 1
