#!/usr/bin/env bash
# Install persistent systemd user services for Cloud Hypervisor + relay.
# Transient `systemd-run` units disappear when the user session cycles, so
# these are real unit files enabled for the lingering user manager.
set -euo pipefail

RELAY_PATH="${1:?usage: install-ch-services.sh /path/to/ch-relay.py}"
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/ironbeat-ch.service" <<'UNIT'
[Unit]
Description=Cloud Hypervisor for IronBeat
After=network.target

[Service]
ExecStartPre=/bin/rm -f %h/vmtest/ch-api.sock
ExecStart=%h/vmtest/cloud-hypervisor --api-socket %h/vmtest/ch-api.sock
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT

cat > "$UNIT_DIR/ironbeat-ch-relay.service" <<UNIT
[Unit]
Description=IronBeat Cloud Hypervisor TCP relay
After=ironbeat-ch.service
Requires=ironbeat-ch.service

[Service]
Environment=CH_API_SOCKET=%h/vmtest/ch-api.sock
ExecStart=/usr/bin/python3 $RELAY_PATH
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now ironbeat-ch.service ironbeat-ch-relay.service
sleep 1
curl -s http://127.0.0.1:8088/api/v1/vmm.ping
printf '\n'
