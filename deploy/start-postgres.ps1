# Start the local AngelAgent dev Postgres (PostgreSQL 18, trust auth, port 55433).
# Data lives in $env:TEMP\angelagent-pgdata (dev only). Production uses the
# per-VM Postgres on the VM host with the same schema (pgvector-ready).
# Usage: .\deploy\start-postgres.ps1
$ErrorActionPreference = 'Stop'
$pgbin = 'C:\Program Files\PostgreSQL\18\bin'
$data = "$env:TEMP\angelagent-pgdata"
if (-not (Test-Path "$data\PG_VERSION")) {
  & "$pgbin\initdb.exe" -D $data -U angelagent --auth=trust -E UTF8 | Out-Null
}
$existing = Get-NetTCPConnection -LocalPort 55433 -State Listen -ErrorAction SilentlyContinue
if (-not $existing) {
  $p = Start-Process "$pgbin\postgres.exe" -ArgumentList "-D", $data, "-p", "55433", "-h", "127.0.0.1" -PassThru -WindowStyle Hidden
  $p.PriorityClass = 'BelowNormal'
  Start-Sleep -Seconds 3
}
& "$pgbin\createdb.exe" -h 127.0.0.1 -p 55433 -U angelagent angelagent 2>$null
Write-Host "postgres on 127.0.0.1:55433 (db angelagent). Enable in AngelAgent with:"
Write-Host "  `$env:ANGELAGENT_PG='on'; `$env:ANGELAGENT_PSQL='$pgbin\psql.exe'"
