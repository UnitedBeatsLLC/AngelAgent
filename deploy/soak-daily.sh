#!/usr/bin/env bash
# Daily tenant-zero soak run (scheduled: TenantZero-Soak, 09:00). Runs the
# soak script on the host and mirrors the ledger line to J:\backups\hetzner-
# so the laptop holds an off-host record of every soak day.
set -u
OUT=$(ssh -n -o BatchMode=yes hetzner 'cd /var/www/angelagent && node deploy/tenant-zero-soak.mjs 2>&1')
echo "$OUT" | grep -E "SOAK DAY|PASS|FAIL" | tail -10
LINE=$(echo "$OUT" | grep -o '{"at".*}')
if [ -n "$LINE" ]; then
	mkdir -p /j/backups/hetzner-
	echo "$LINE" >> /j/backups/hetzner-/soak-ledger.jsonl
	echo "mirrored to J:/backups/hetzner-/soak-ledger.jsonl"
fi
echo "$OUT" | grep -q "SOAK-OK" || { echo "SOAK FAILED - see host ledger"; exit 2; }
