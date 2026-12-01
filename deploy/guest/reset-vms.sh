#!/usr/bin/env bash
# Reset AngelAgent per-user VM state in WSL: stop per-user VMMs and relays,
# clear their sockets/disks/logs, restart the supervisor clean.
# (A script file, not an inline pkill -f, so the pattern cannot match itself.)
set -u
for pid in $(pgrep -f 'vmtest/users/.*\.sock' || true); do
  kill "$pid" 2>/dev/null || true
done
sleep 1
rm -rf "$HOME/vmtest/users"
systemctl --user restart angelagent-vm-supervisor || true
sleep 2
curl -s http://127.0.0.1:8090/vms || true
echo
systemctl --user is-active angelagent-vm-supervisor || true
