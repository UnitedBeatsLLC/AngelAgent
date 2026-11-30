# Start Cloud Hypervisor inside WSL2 for IronBeat's B3 sandbox driver.
# This Windows host has no KVM, but WSL2 exposes /dev/kvm. The hypervisor
# API listens on a unix socket inside WSL; IronBeat talks to it from the
# VM-host side (or through a TCP relay you expose from WSL).
# Usage: .\deploy\start-cloud-hypervisor.ps1
# KVM access is already granted on this host (hyper is in the WSL kvm group;
# root granted it 2026-11-30). Guest assets live in ~/vmtest inside WSL
# (persistent, not /tmp): cloud-hypervisor v50 binary, PVH kernel
# (kernel/linux ch-6.12.8 release), busybox initramfs - a real guest boot
# with the IRONBEAT_VM_BOOT_OK serial marker is verified (v0.22.0).
# Then in IronBeat: $env:IRONBEAT_SANDBOX_DRIVER='cloud-hypervisor'
#   $env:CH_KERNEL="$HOME/vmtest/vmlinux-ch" $env:CH_INITRAMFS="$HOME/vmtest/initramfs.cpio.gz"
$ErrorActionPreference = 'Stop'
wsl -e sh -c "test -x ~/vmtest/cloud-hypervisor || (mkdir -p ~/vmtest && curl -sL -o ~/vmtest/cloud-hypervisor https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v50.0/cloud-hypervisor-static && chmod +x ~/vmtest/cloud-hypervisor); ~/vmtest/cloud-hypervisor --version"
Write-Host "Starting cloud-hypervisor API on ~/vmtest/ch-api.sock..."
wsl -e sh -c "pkill -f 'cloud-hypervisor.*ch-api' 2>/dev/null; nohup ~/vmtest/cloud-hypervisor --api-socket ~/vmtest/ch-api.sock > ~/vmtest/ch-server.log 2>&1 & sleep 2; curl -s --unix-socket ~/vmtest/ch-api.sock http://localhost/api/v1/vmm.ping || cat ~/vmtest/ch-server.log"
