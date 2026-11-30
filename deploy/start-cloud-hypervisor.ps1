# Start Cloud Hypervisor inside WSL2 for IronBeat's B3 sandbox driver.
# This Windows host has no KVM, but WSL2 exposes /dev/kvm. The hypervisor
# API listens on a unix socket inside WSL; IronBeat talks to it from the
# VM-host side (or through a TCP relay you expose from WSL).
# Usage: .\deploy\start-cloud-hypervisor.ps1
# ONE-TIME UNBLOCK (inside WSL, needs your password):
#   sudo usermod -aG kvm $USER   # then: wsl --shutdown from PowerShell
# Without the kvm group, cloud-hypervisor dies with
# "Failed to open hypervisor interface ... Permission denied (os error 13)"
# (verified 2026-11-30; kernel + busybox initramfs already build cleanly -
# see HANDOFF v0.21.0 for the python initramfs builder).
# Then in IronBeat: $env:IRONBEAT_SANDBOX_DRIVER='cloud-hypervisor'
#   $env:CH_KERNEL='/tmp/vmtest/kernel' $env:CH_INITRAMFS='/tmp/vmtest/initramfs.cpio.gz'
$ErrorActionPreference = 'Stop'
wsl -e sh -c "test -x /tmp/ch || (curl -sL -o /tmp/ch https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v50.0/cloud-hypervisor-static && chmod +x /tmp/ch); /tmp/ch --version"
Write-Host "Starting cloud-hypervisor API on /tmp/ch-api.sock (sudo inside WSL)..."
wsl -e sh -c "sudo pkill -f 'cloud-hypervisor.*ch-api' 2>/dev/null; sudo nohup /tmp/ch --api-socket /tmp/ch-api.sock > /tmp/ch.log 2>&1 & sleep 2; curl -s --unix-socket /tmp/ch-api.sock http://localhost/api/v1/vmm.version || cat /tmp/ch.log"
