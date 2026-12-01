# AngelAgent system tray — notification-area icon for controlling the local stack.
# Zero dependencies: pure WinForms NotifyIcon (PowerShell ships it), no icon
# assets (SystemIcons), no modules to install.
#
# Menu:
#   Open Dashboard          - http://localhost:4173 in the default browser
#   Backend  (status)       - Start / Restart / Stop  (deploy/start-all.ps1 -Backend)
#   LiteLLM  (status)       - Start / Stop            (deploy/start-all.ps1 -LiteLLM)
#   Postgres (status)       - Start / Stop            (deploy/start-all.ps1 -Postgres)
#   WSL VM stack            - Start / Stop            (deploy/start-all.ps1 -VmStack)
#   Run test suite          - npm --prefix backend test (new hidden window)
#   Quit all servers & exit - deploy/stop-all.ps1 -All, then exit
#   Exit (leave running)    - close the tray only
#
# All spawned heavy processes start BelowNormal (enforced inside start-all.ps1 /
# the individual deploy scripts) so the machine never stutters.
# Every action is logged to logs\tray-actions.log.
#
# Run:  powershell -ExecutionPolicy Bypass -File deploy\tray\AngelAgentTray.ps1
# (The tray icon lives in the notification area of THIS desktop session.)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Continue'

$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$actionLog = Join-Path $logDir 'tray-actions.log'
function Log([string]$msg) { Add-Content -Path $actionLog -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) }

# --- icon -------------------------------------------------------------------
# Draw a simple brand-colored circle at runtime: shipping no .ico keeps the repo
# binary-free, and the shape is recognizable at tray sizes.
$bmp = New-Object System.Drawing.Bitmap(32, 32)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)
$brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 109, 40, 217))
$g.FillEllipse($brush, 2, 2, 28, 28)
$g.DrawString('A', (New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)), [System.Drawing.Brushes]::White, 7, 3)
$g.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = 'AngelAgent stack control'
$tray.Visible = $true

# --- helpers ----------------------------------------------------------------
function Invoke-Stack([string]$Script, [string]$Args) {
  # Run deploy scripts detached so the tray message loop never blocks on a
  # slow component (LiteLLM health-waits up to 60s inside its start script).
  $cmd = "& '$Script' $Args 2>&1 | Add-Content -Path '$actionLog'"
  Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', $cmd -WindowStyle Hidden
  Log "invoke: $Script $Args"
}
function Test-Port([int]$Port) { return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) }

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$open = $menu.Items.Add('Open Dashboard')
$open.Add_Click({ Start-Process 'http://localhost:4173'; Log 'open dashboard' })

$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$backendItem = $menu.Items.Add('Backend: checking...')
$backendStart = (New-Object System.Windows.Forms.ToolStripMenuItem('Start backend'))
$backendStart.Add_Click({ Invoke-Stack "$root\deploy\start-all.ps1" '-Backend' })
$backendRestart = (New-Object System.Windows.Forms.ToolStripMenuItem('Restart backend'))
$backendRestart.Add_Click({ Invoke-Stack "$root\deploy\stop-all.ps1" '-Backend'; Start-Sleep -Seconds 1; Invoke-Stack "$root\deploy\start-all.ps1" '-Backend' })
$backendStop = (New-Object System.Windows.Forms.ToolStripMenuItem('Stop backend'))
$backendStop.Add_Click({ Invoke-Stack "$root\deploy\stop-all.ps1" '-Backend' })
$backendItem.DropDownItems.AddRange(@($backendStart, $backendRestart, $backendStop))

$llItem = $menu.Items.Add('LiteLLM: checking...')
$llStart = (New-Object System.Windows.Forms.ToolStripMenuItem('Start LiteLLM (:4000)'))
$llStart.Add_Click({ Invoke-Stack "$root\deploy\start-all.ps1" '-LiteLLM' })
$llStop = (New-Object System.Windows.Forms.ToolStripMenuItem('Stop LiteLLM'))
$llStop.Add_Click({ Invoke-Stack "$root\deploy\stop-all.ps1" '-LiteLLM' })
$llItem.DropDownItems.AddRange(@($llStart, $llStop))

$pgItem = $menu.Items.Add('Postgres: checking...')
$pgStart = (New-Object System.Windows.Forms.ToolStripMenuItem('Start Postgres (:55433)'))
$pgStart.Add_Click({ Invoke-Stack "$root\deploy\start-all.ps1" '-Postgres' })
$pgStop = (New-Object System.Windows.Forms.ToolStripMenuItem('Stop Postgres'))
$pgStop.Add_Click({ Invoke-Stack "$root\deploy\stop-all.ps1" '-Postgres' })
$pgItem.DropDownItems.AddRange(@($pgStart, $pgStop))

$vmItem = $menu.Items.Add('WSL VM stack')
$vmStart = (New-Object System.Windows.Forms.ToolStripMenuItem('Start VM stack (Cloud Hypervisor)'))
$vmStart.Add_Click({ Invoke-Stack "$root\deploy\start-all.ps1" '-VmStack' })
$vmStop = (New-Object System.Windows.Forms.ToolStripMenuItem('Stop VM stack'))
$vmStop.Add_Click({ Invoke-Stack "$root\deploy\stop-all.ps1" '-VmStack' })
$vmItem.DropDownItems.AddRange(@($vmStart, $vmStop))

$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$tests = $menu.Items.Add('Run test suite')
$tests.Add_Click({
  Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "Set-Location '$root'; npm --prefix backend test 2>&1 | Tee-Object -FilePath '$logDir\tests.log'; Write-Host 'Done - press Enter to close'; Read-Host"
  Log 'run tests'
})

$quitAll = $menu.Items.Add('Quit ALL servers && exit')
$quitAll.Add_Click({
  Log 'quit all servers'
  Invoke-Stack "$root\deploy\stop-all.ps1" '-All'
  Start-Sleep -Seconds 3
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$exitOnly = $menu.Items.Add('Exit tray (leave servers running)')
$exitOnly.Add_Click({
  Log 'exit tray'
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Start-Process 'http://localhost:4173' })

# --- status refresher -------------------------------------------------------
# The timer keeps the top-level labels honest (green/gray per component) so the
# tray itself is a live status display, not just a launcher.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10000
$timer.Add_Tick({
  $up = @{ Backend = (Test-Port 4173); LiteLLM = (Test-Port 4000); Postgres = (Test-Port 55433) }
  $backendItem.Text = "Backend: $(if ($up.Backend) {'running (:4173)'} else {'stopped'})"
  $llItem.Text = "LiteLLM: $(if ($up.LiteLLM) {'running (:4000)'} else {'stopped'})"
  $pgItem.Text = "Postgres: $(if ($up.Postgres) {'running (:55433)'} else {'stopped'})"
  $tray.Text = "AngelAgent - backend $(if ($up.Backend) {'up'} else {'down'})"
})
$timer.Start()

Log 'tray started'
$tray.ShowBalloonTip(3000, 'AngelAgent', 'Stack control is in the notification area. Right-click for start/stop controls.', [System.Windows.Forms.ToolTipIcon]::Info)

[System.Windows.Forms.Application]::Run()
