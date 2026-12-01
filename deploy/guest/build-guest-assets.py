#!/usr/bin/env python3
"""Build AngelAgent's dev guest assets inside WSL and optionally boot-test them.

Creates in ~/vmtest:
  - cloud-hypervisor (Cloud Hypervisor v50 static binary)
  - vmlinux-ch (PVH kernel from kernel/linux ch-6.12.8 releases)
  - busybox (static)
  - initramfs-persistent.cpio.gz (busybox init that mounts the virtio disk)
  - persistent.img (32 MiB ext4 per-dev persistent disk)

The init mounts devtmpfs (required for /dev/vda to appear), mounts the
virtio disk, increments /angelagent-count on it, prints
ANGELAGENT_PERSISTENT_COUNT=<n>, and powers off. Booting twice therefore
proves persistence when the count reaches 2.

Usage (inside WSL):
  python3 build-guest-assets.py [--boot-twice]
"""
import gzip
import io
import os
import stat
import subprocess
import sys
import urllib.request

BASE = os.path.expanduser("~/vmtest")
BUSYBOX_URL = "https://busybox.net/downloads/binaries/1.35.0-x86_64-linux-musl/busybox"
KERNEL_URL = "https://github.com/kernel/linux/releases/download/ch-6.12.8-kernel-1.2-20251213/vmlinux-x86_64"
CH_URL = "https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v50.0/cloud-hypervisor-static"

INIT = b"""#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev
mkdir -p /mnt
mdev -s
echo ANGELAGENT_VM_BOOT_OK
mounted=""
for d in /dev/vda /dev/vdb /dev/sda; do
  if [ -b "$d" ]; then
    if mount "$d" /mnt; then mounted="$d"; echo MOUNTED=$d; break; fi
  fi
done
count=0
if [ -f /mnt/angelagent-count ]; then count=$(cat /mnt/angelagent-count); fi
count=$((count + 1))
echo "$count" > /mnt/angelagent-count
sync
echo ANGELAGENT_PERSISTENT_COUNT=$count
umount /mnt 2>/dev/null
poweroff -f
"""


def download(url, out, executable=False):
    if not os.path.exists(out):
        urllib.request.urlretrieve(url, out)
    if executable:
        os.chmod(out, 0o755)
    return out


def newc_entry(name, data, mode):
    # cpio "newc": magic plus exactly 13 fixed-width hex fields.
    fields = [0, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name) + 1, 0]
    header = "070701" + "".join(f"{value:08x}" for value in fields)
    out = header.encode() + name.encode() + b"\0"
    out += b"\0" * ((4 - len(out) % 4) % 4)
    out += data
    out += b"\0" * ((4 - len(out) % 4) % 4)
    return out


AGENT_INIT = b"""#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev
mkdir -p /mnt
mdev -s
for d in /dev/vda /dev/vdb /dev/sda; do
  if [ -b "$d" ]; then mount "$d" /mnt && break; fi
done
echo ANGELAGENT_AGENT_READY
uname -a
/bin/guest-agent &
while true; do sleep 3600; done
"""


def build_initramfs(busybox_path, agent=False):
    init = AGENT_INIT if agent else INIT
    files = [("init", init, 0o755), ("bin/busybox", open(busybox_path, "rb").read(), 0o755)]
    if agent:
        agent_path = os.path.join(BASE, "guest-agent")
        if not os.path.exists(agent_path):
            raise SystemExit("guest-agent binary missing: compile deploy/guest/guest-agent.c first (gcc -O2 -static)")
        files.append(("bin/guest-agent", open(agent_path, "rb").read(), 0o755))
    archive = io.BytesIO()
    for directory in ["proc", "sys", "dev", "bin", "mnt"]:
        archive.write(newc_entry(directory, b"", stat.S_IFDIR | 0o755))
    for name, data, mode in files:
        archive.write(newc_entry(name, data, stat.S_IFREG | mode))
    archive.write(newc_entry("TRAILER!!!", b"", 0))
    archive.write(b"\0" * ((512 - archive.tell() % 512) % 512))
    out = os.path.join(BASE, "initramfs-agent.cpio.gz" if agent else "initramfs-persistent.cpio.gz")
    with open(out, "wb") as handle:
        handle.write(gzip.compress(archive.getvalue()))
    return out


def build_disk():
    disk = os.path.join(BASE, "persistent.img")
    if not os.path.exists(disk):
        subprocess.run(["dd", "if=/dev/zero", f"of={disk}", "bs=1M", "count=32"], check=True, capture_output=True)
        subprocess.run(["mkfs.ext4", "-F", disk], check=True, capture_output=True)
    return disk


def boot_once(hypervisor, kernel, initramfs, disk, number):
    serial = os.path.join(BASE, f"serial-persistent-{number}.log")
    if os.path.exists(serial):
        os.remove(serial)
    command = [
        hypervisor, "--kernel", kernel, "--initramfs", initramfs,
        "--cmdline", "console=ttyS0 rdinit=/init root=/dev/ram0",
        "--cpus", "boot=1", "--memory", "size=512M", "--disk", f"path={disk}",
        "--serial", f"file={serial}", "--console", "off",
    ]
    result = subprocess.run(command, timeout=30, capture_output=True, text=True)
    text = open(serial).read() if os.path.exists(serial) else ""
    markers = [line for line in text.splitlines() if "ANGELAGENT_" in line or "MOUNTED=" in line]
    print(f"boot {number}: exit={result.returncode} markers={markers}")
    return "ANGELAGENT_VM_BOOT_OK" in text


def main():
    os.makedirs(BASE, exist_ok=True)
    busybox = download(BUSYBOX_URL, os.path.join(BASE, "busybox"), executable=True)
    kernel = download(KERNEL_URL, os.path.join(BASE, "vmlinux-ch"))
    hypervisor = download(CH_URL, os.path.join(BASE, "cloud-hypervisor"), executable=True)
    initramfs = build_initramfs(busybox)
    disk = build_disk()
    print(f"assets ready in {BASE}: kernel={kernel} initramfs={initramfs} disk={disk}")
    if "--agent" in sys.argv:
        print("agent initramfs:", build_initramfs(busybox, agent=True))
    if "--boot-twice" in sys.argv:
        ok = boot_once(hypervisor, kernel, initramfs, disk, 1)
        ok = boot_once(hypervisor, kernel, initramfs, disk, 2) and ok
        print("BOOT_OK:", ok)
        raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
