#!/usr/bin/env python3
"""Build the Postgres-capable guest rootfs (run inside WSL as root).

Creates ~/vmtest/pg-rootfs.img: an ext4 disk rootfs with busybox, the
AngelAgent guest agent, and PostgreSQL 16 binaries + shared libraries copied
from the WSL host (apt postgresql-16). The guest boots from this disk
(root=/dev/vda), initializes a cluster on the same disk on first boot,
and serves SQL through the guest agent (vsock) - the per-VM Postgres
placement for the pre-networking topology.

Usage (WSL):  wsl -u root -e python3 build-pg-rootfs.py
"""

import os
import shutil
import subprocess
import sys

# POSIX-only APIs (this script runs as root inside WSL/Linux). getattr keeps
# Windows-side type checkers from flagging os.geteuid/os.chown as missing while
# preserving the exact Linux behavior.
_geteuid = getattr(os, "geteuid", lambda: -1)
_chown = getattr(os, "chown", lambda *a: None)

BASE = os.environ.get("ANGELAGENT_VMTEST") or (
    "/home/hyper/vmtest" if _geteuid() == 0 else os.path.expanduser("~/vmtest")
)
IMG = os.path.join(BASE, "pg-rootfs.img")
MNT = os.path.join(BASE, "pg-mnt")
PG_BIN = "/usr/lib/postgresql/16/bin"
PG_SHARE = "/usr/lib/postgresql/16/share"
PG_UID = 1001

INIT = """#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
# BOOT WARNING FIX (2026-12-06): modern kernels already mount devtmpfs on /dev,
# and an unconditional second mount prints "devtmpfs on /dev failed: Resource
# busy" on every boot. Mount only when it is not already there.
grep -q '^devtmpfs /dev ' /proc/mounts 2>/dev/null || mount -t devtmpfs devtmpfs /dev
export PATH=/usr/lib/postgresql/16/bin:/bin
export LD_LIBRARY_PATH=/usr/lib/postgresql/16/lib:/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu
mkdir -p /tmp /var/lib/pgdata
chown 1001 /var/lib/pgdata /tmp
if [ ! -f /var/lib/pgdata/PG_VERSION ]; then
  su pg -c '/usr/lib/postgresql/16/bin/initdb -D /var/lib/pgdata -U angelagent --auth=trust -E UTF8' > /tmp/initdb.log 2>&1
fi
# CLEAN SHUTDOWN FIX (2026-12-06): init is PID 1 and never stopped postgres, so
# every VM destroy/halt killed it mid-write and the next boot logged crash
# recovery noise ("invalid record length"). The kernel sends SIGTERM to init on
# halt/reboot - stop postgres fast-mode there, then sync and power off.
shutdown_pg() {
  su pg -c '/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/pgdata -m fast stop' > /tmp/pgstop.log 2>&1
  sync
  poweroff -f
}
trap shutdown_pg TERM INT
# Socket/port options go on the command line, never appended to
# postgresql.conf: repeated boots must not mutate the config file.
su pg -c '/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/pgdata -l /tmp/pg.log -o "-p 5433 -c unix_socket_directories=/tmp -c listen_addresses=" start' > /tmp/pgstart.log 2>&1
su pg -c '/usr/lib/postgresql/16/bin/createdb -h /tmp -p 5433 -U angelagent angelagent' 2>/dev/null
echo ANGELAGENT_PG_READY
/bin/guest-agent &
while true; do sleep 3600; done
"""


def run(*args, **kw):
    subprocess.run(args, check=True, **kw)


def copy_with_libs(binary, dest_root):
    """Copy a binary plus every shared library ldd reports for it."""
    out = subprocess.run(["ldd", binary], capture_output=True, text=True).stdout
    libs = []
    for line in out.splitlines():
        parts = line.split("=>")
        if len(parts) == 2:
            path = parts[1].strip().split(" ")[0]
            if path.startswith("/"):
                libs.append(path)
        elif line.strip().startswith("/"):
            libs.append(line.strip().split(" ")[0])
    for path in [binary, *libs]:
        dest = dest_root + path
        try:
            os.makedirs(os.path.dirname(dest), exist_ok=True)
        except OSError as e:
            sys.exit(f"cannot stage {dest}: {e}")
        if not os.path.exists(dest):
            shutil.copy2(path, dest)
    return libs


def main():
    if _geteuid() != 0:
        sys.exit("must run as root inside WSL (loop mount + library staging)")
    try:
        os.makedirs(BASE, exist_ok=True)
        os.makedirs(MNT, exist_ok=True)
    except OSError as e:
        sys.exit(f"cannot create work dirs under {BASE}: {e}")
    if not os.path.exists(IMG):
        run("dd", "if=/dev/zero", f"of={IMG}", "bs=1M", "count=1024")
        run("mkfs.ext4", "-F", IMG)
    run("mount", "-o", "loop", IMG, MNT)
    try:
        for d in [
            "bin",
            "sbin",
            "etc",
            "tmp",
            "dev",
            "proc",
            "sys",
            "var/lib/pgdata",
            "usr/lib/postgresql",
            "mnt",
        ]:
            os.makedirs(os.path.join(MNT, d), exist_ok=True)
        shutil.copy2(os.path.join(BASE, "busybox"), os.path.join(MNT, "bin/busybox"))
        # BUGFIX (2026-12-06): this used to copy a prebuilt ~/vmtest/guest-agent,
        # so the image silently shipped a STALE agent and edits to guest-agent.c
        # never landed (the clean-shutdown guard was missing from the image and
        # the failure was invisible). Compile from the repo source on every build.
        agent_src = os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "guest-agent.c"
        )
        agent_bin = os.path.join(BASE, "guest-agent")
        subprocess.run(
            ["gcc", "-O2", "-static", "-Wall", "-Wextra", "-o", agent_bin, agent_src],
            check=True,
        )
        shutil.copy2(agent_bin, os.path.join(MNT, "bin/guest-agent"))
        for name in os.listdir(PG_BIN):
            copy_with_libs(os.path.join(PG_BIN, name), MNT)
        if os.path.isdir(PG_SHARE):
            shutil.copytree(
                PG_SHARE,
                os.path.join(MNT, "usr/lib/postgresql/16/share"),
                dirs_exist_ok=True,
            )
        # Ubuntu layout also keeps timezonesets etc. under /usr/share/postgresql
        host_share = "/usr/share/postgresql"
        if os.path.isdir(host_share):
            shutil.copytree(
                host_share,
                os.path.join(MNT, "usr/share/postgresql"),
                dirs_exist_ok=True,
            )
        # postgres also needs its lib dir (pkglib) next to bin
        pg_lib = "/usr/lib/postgresql/16/lib"
        if os.path.isdir(pg_lib):
            shutil.copytree(
                pg_lib,
                os.path.join(MNT, "usr/lib/postgresql/16/lib"),
                dirs_exist_ok=True,
            )
        with open(os.path.join(MNT, "etc/passwd"), "w") as f:
            f.write("root:x:0:0:root:/root:/bin/sh\n")
            f.write(f"pg:x:{PG_UID}:{PG_UID}:pg:/var/lib/pgdata:/bin/sh\n")
        with open(os.path.join(MNT, "etc/group"), "w") as f:
            f.write("root:x:0:\n")
            f.write(f"pg:x:{PG_UID}:\n")
        with open(os.path.join(MNT, "init"), "w") as f:
            f.write(INIT)
        os.chmod(os.path.join(MNT, "init"), 0o755)
        # BOOT GOTCHA (proven live 2026-12-01): on a plain-disk boot (no
        # initramfs) this kernel's init search starts at /sbin/init and never
        # tries /init — and busybox --install creates /bin/init, so the kernel
        # falls into busybox init's default askfirst console instead of our
        # script. Installing the same script at /sbin/init makes both boot
        # styles (initrd /init and disk /sbin/init) run the real init.
        with open(os.path.join(MNT, "sbin", "init"), "w") as f:
            f.write(INIT)
        os.chmod(os.path.join(MNT, "sbin", "init"), 0o755)
        _chown(os.path.join(MNT, "var/lib/pgdata"), PG_UID, PG_UID)
        os.chmod(os.path.join(MNT, "tmp"), 0o1777)
        print("rootfs populated:", IMG)
    finally:
        run("umount", MNT)
        # The hypervisor runs as the WSL user, not root: hand the image over.
        uid = int(os.environ.get("SUDO_UID") or 1000)
        _chown(IMG, uid, uid)


if __name__ == "__main__":
    main()
