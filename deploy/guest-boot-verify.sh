#!/usr/bin/env bash
# Boot-verify the pg-rootfs disk image end to end (run INSIDE WSL).
#
# Checks, in one loop:
#   1. clean boot   - ANGELAGENT_PG_READY marker appears, and NO
#                     "devtmpfs on /dev failed: Resource busy" warning
#   2. postgres up  - pg_isready accepts connections on 5433
#   3. agent reboot lifecycle - the guest-agent clean-shutdown guard stops
#                     postgres fast-mode before reboot, so the second boot
#                     logs NO crash-recovery noise ("invalid record length")
#
# Requires the VM stack up: Cloud Hypervisor API on :8088 (ch-relay) and the
# vsock relay on :8089 -> ~/vmtest/vsock.sock (deploy/start-cloud-hypervisor.ps1).
#
# Usage: wsl -u root -e bash /mnt/c/.../deploy/guest-boot-verify.sh [image]
set -u
API=http://127.0.0.1:8088
RELAY=127.0.0.1:8089
IMG=${1:-/home/hyper/vmtest/pg-rootfs.img}
SERIAL=/home/hyper/vmtest/pgtest.log
SOCK=/home/hyper/vmtest/vsock.sock
KERNEL=/home/hyper/vmtest/vmlinux-ch
MARKER=ANGELAGENT_PG_READY

fail() { echo "FAIL: $*"; exit 1; }

# One guest-agent round trip: command line in, output out (capped at 15s).
agent() {
  local cmd="$1"
  timeout 15 bash -c "exec 3<>/dev/tcp/127.0.0.1/8089; printf '%s\n' \"\$1\" >&3; cat <&3" _ "$cmd" 2>/dev/null
}

# Preflight
curl -s -o /dev/null --max-time 3 "$API/api/v1/vm.info" || fail "CH API not reachable on $API"
[ -f "$KERNEL" ] || fail "kernel missing: $KERNEL"
[ -f "$IMG" ] || fail "image missing: $IMG"

# Teardown leftovers from any previous run
curl -s -X PUT --max-time 5 "$API/api/v1/vm.shutdown" >/dev/null 2>&1 || true
curl -s -X PUT --max-time 5 "$API/api/v1/vm.delete" >/dev/null 2>&1 || true
rm -f "$SERIAL" "$SOCK"

# 1. create + boot (disk rootfs: root=/dev/vda)
status=$(curl -s -o /dev/null -w '%{http_code}' -X PUT --max-time 10 "$API/api/v1/vm.create" -d "{
  \"cpus\": {\"boot_vcpus\": 1, \"max_vcpus\": 1},
  \"memory\": {\"size\": 536870912, \"shared\": false},
  \"payload\": {\"kernel\": \"$KERNEL\", \"cmdline\": \"console=ttyS0 root=/dev/vda rw\"},
  \"disks\": [{\"path\": \"$IMG\", \"readonly\": false}],
  \"serial\": {\"mode\": \"File\", \"file\": \"$SERIAL\"},
  \"console\": {\"mode\": \"Off\"},
  \"vsock\": {\"cid\": 3, \"socket\": \"$SOCK\"},
  \"net\": []}")
case "$status" in 200|204) ;; *) fail "vm.create HTTP $status" ;; esac
curl -s -X PUT --max-time 10 "$API/api/v1/vm.boot" >/dev/null || fail "vm.boot failed"

for _ in $(seq 1 45); do
  grep -q "$MARKER" "$SERIAL" 2>/dev/null && break
  sleep 1
done
grep -q "$MARKER" "$SERIAL" 2>/dev/null || fail "boot marker $MARKER never appeared"
if grep -q "Resource busy" "$SERIAL"; then fail "devtmpfs warning present - Fix 1 regression"; fi
echo "OK 1: clean boot (marker present, no devtmpfs warning)"

# 2. postgres up + agent alive
out=$(agent "su pg -c '/usr/lib/postgresql/16/bin/pg_isready -h /tmp -p 5433'")
echo "$out" | grep -q "accepting connections" || fail "postgres not ready: $out"
echo "OK 2: postgres accepting connections"

# 3. agent reboot lifecycle (guard stops postgres fast-mode first).
#    NOTE: plain `reboot` is a busybox no-op in this guest (exit 0, no
#    effect); `reboot -f` is the direct reboot(2) path and actually restarts
#    the machine. The serial file TRUNCATES per boot, so liveness is judged
#    by the agent answering again, not by marker counts. The proof is
#    counts-based: the guard's clean stop must grow the clean-stops count and
#    the restart must NOT add a recovery line.
send() { timeout 12 bash -c "exec 3<>/dev/tcp/127.0.0.1/8089; printf '%s\n' \"\$1\" >&3; cat <&3" _ "$1" 2>/dev/null; }
counts() {
  send "grep -c 'starting PostgreSQL' /tmp/pg.log; grep -c 'not properly shut down' /tmp/pg.log; grep -c 'database system is shut down' /tmp/pg.log" \
    | grep -v AGENT_DONE | tr '\n' ' '
}
base=$(counts)
set -- $base
base_starts=${1:-0}; base_recov=${2:-0}; base_clean=${3:-0}
echo "    baseline: starts=$base_starts recoveries=$base_recov clean-stops=$base_clean"
send "reboot -f" >/dev/null
for _ in $(seq 1 40); do
  sleep 2
  [ "$(send 'echo ALIVE' | head -1)" = "ALIVE" ] && break
done
[ "$(send 'echo ALIVE' | head -1)" = "ALIVE" ] || fail "guest did not come back from reboot -f"
sleep 2
after=$(counts)
set -- $after
a_starts=${1:-0}; a_recov=${2:-0}; a_clean=${3:-0}
echo "    after:    starts=$a_starts recoveries=$a_recov clean-stops=$a_clean"
[ "$a_starts" -gt "$base_starts" ] || fail "no second postgres start (reboot did not happen)"
[ "$a_clean" -gt "$base_clean" ] || fail "guard did not stop postgres (Fix 2 regression: clean-stops did not grow)"
[ "$a_recov" -eq "$base_recov" ] || fail "new crash-recovery noise after guarded reboot (Fix 2 regression)"
echo "OK 3: agent reboot lifecycle (guard stopped postgres, no new recovery)"

out=$(agent "su pg -c '/usr/lib/postgresql/16/bin/pg_isready -h /tmp -p 5433'")
echo "$out" | grep -q "accepting connections" || fail "postgres down after reboot: $out"
echo "OK 3c: postgres accepting connections after reboot"

# Teardown
curl -s -X PUT --max-time 5 "$API/api/v1/vm.shutdown" >/dev/null 2>&1 || true
curl -s -X PUT --max-time 5 "$API/api/v1/vm.delete" >/dev/null 2>&1 || true
echo "ALL CHECKS PASSED"
