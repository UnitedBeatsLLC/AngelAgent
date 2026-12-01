#!/usr/bin/env bash
# Install persistent systemd user services for Cloud Hypervisor + relay.
# Transient `systemd-run` units disappear when the user session cycles, so
# these are real unit files enabled for the lingering user manager.
set -euo pipefail

RELAY_PATH="${1:?usage: install-ch-services.sh /path/to/ch-relay.py [/path/to/vsock-relay.py [/path/to/vm-supervisor.py]]}"
VSOCK_RELAY_PATH="${2:-}"
SUPERVISOR_PATH="${3:-}"
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/angelagent-ch.service" <<'UNIT'
[Unit]
Description=Cloud Hypervisor for AngelAgent
After=network.target

[Service]
ExecStartPre=/bin/rm -f %h/vmtest/ch-api.sock
ExecStart=%h/vmtest/cloud-hypervisor --api-socket %h/vmtest/ch-api.sock
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT

cat > "$UNIT_DIR/angelagent-ch-relay.service" <<UNIT
[Unit]
Description=AngelAgent Cloud Hypervisor TCP relay
After=angelagent-ch.service
Requires=angelagent-ch.service

[Service]
Environment=CH_API_SOCKET=%h/vmtest/ch-api.sock
ExecStart=/usr/bin/python3 $RELAY_PATH
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT

if [[ -n "$VSOCK_RELAY_PATH" ]]; then
cat > "$UNIT_DIR/angelagent-vsock-relay.service" <<UNIT
[Unit]
Description=AngelAgent guest-agent vsock relay
After=angelagent-ch.service

[Service]
Environment=CH_VSOCK_SOCKET=%h/vmtest/vsock.sock
ExecStart=/usr/bin/python3 $VSOCK_RELAY_PATH
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT
fi

if [[ -n "$SUPERVISOR_PATH" ]]; then
cat > "$UNIT_DIR/angelagent-vm-supervisor.service" <<UNIT
[Unit]
Description=AngelAgent per-user VM supervisor
After=angelagent-ch.service

[Service]
ExecStart=/usr/bin/python3 $SUPERVISOR_PATH
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT
fi

systemctl --user daemon-reload
systemctl --user enable --now angelagent-ch.service angelagent-ch-relay.service ${VSOCK_RELAY_PATH:+angelagent-vsock-relay.service} ${SUPERVISOR_PATH:+angelagent-vm-supervisor.service}
sleep 1
curl -s http://127.0.0.1:8088/api/v1/vmm.ping
printf '\n'
