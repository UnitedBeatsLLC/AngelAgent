# Start Cloud Hypervisor inside WSL2 for AngelAgent's B3 sandbox driver.
# This Windows host has no native KVM, but WSL2 exposes /dev/kvm and the
# hyper user is in its kvm group. Systemd user services keep the hypervisor
# and TCP relay alive across individual `wsl` invocations (linger enabled).
#
# Usage: .\deploy\start-cloud-hypervisor.ps1
# Then configure AngelAgent (paths are inside WSL):
#   $env:ANGELAGENT_SANDBOX_DRIVER='cloud-hypervisor'
#   $env:CH_API_URL='http://127.0.0.1:8088'
#   $env:CH_KERNEL='/home/hyper/vmtest/vmlinux-ch'
#   $env:CH_INITRAMFS='/home/hyper/vmtest/initramfs-persistent.cpio.gz'
#   $env:CH_DISK_TEMPLATE='/home/hyper/vmtest/users/{userId}.img'
#   $env:CH_SERIAL_TEMPLATE='/home/hyper/vmtest/serial-{userId}.log'
# Build/rebuild guest assets with deploy/guest/build-guest-assets.py --boot-twice.
$ErrorActionPreference = 'Stop'
$relay = (Resolve-Path "$PSScriptRoot\ch-relay.py").Path -replace '\\', '/'
$relayWsl = wsl -e wslpath -a ($relay -replace '/', '\')
wsl -e bash -lc 'test -x ~/vmtest/cloud-hypervisor || { mkdir -p ~/vmtest && curl -sL -o ~/vmtest/cloud-hypervisor https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v50.0/cloud-hypervisor-static && chmod +x ~/vmtest/cloud-hypervisor; }; ~/vmtest/cloud-hypervisor --version'
$installer = (Resolve-Path "$PSScriptRoot\guest\install-ch-services.sh").Path -replace '\\', '/'
$installerWsl = wsl -e wslpath -a ($installer -replace '/', '\')
$vsockRelay = (Resolve-Path "$PSScriptRoot\vsock-relay.py").Path -replace '\\', '/'
$vsockRelayWsl = wsl -e wslpath -a ($vsockRelay -replace '/', '\')
$supervisor = (Resolve-Path "$PSScriptRoot\vm-supervisor.py").Path -replace '\\', '/'
$supervisorWsl = wsl -e wslpath -a ($supervisor -replace '/', '\')
wsl -e bash $installerWsl $relayWsl $vsockRelayWsl $supervisorWsl
$health = Invoke-RestMethod http://127.0.0.1:8088/api/v1/vmm.ping -TimeoutSec 8
Write-Host "Cloud Hypervisor $($health.version) reachable from Windows at http://127.0.0.1:8088"
