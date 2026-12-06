#!/usr/bin/env bash
# Daily tenant-zero soak run (scheduled: TenantZero-Soak, 09:00). Runs the
# soak script on the host and mirrors the ledger line to J:\backups\hetzner-
# so the laptop holds an off-host record of every soak day.
#
# OBSERVABILITY (2026-12-06): the scheduled task's console is hidden, so a
# silent ssh failure left NO trace (12-04 and 12-05 produced zero ledger
# lines and the only signal was Last Result 2). Every run now tees to
# logs/soak-daily.log so "it ran" and "it worked" are both checkable.
#
# RETRIES (2026-12-06): the 12-04/12-05 gap was ssh flakiness (laptop waking
# at the 09:00 slot with no network yet) - a single failed connect used to
# cost a WHOLE soak day and silently break the 7-day chain. Three attempts
# with backoff absorb wake-time network races; only 3 strikes fail the day.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$ROOT/logs/soak-daily.log"
mkdir -p "$ROOT/logs"
{
	echo "==== soak-daily run $(date -u +%Y-%m-%dT%H:%M:%SZ)"
	OUT=""
	for i in 1 2 3; do
		OUT=$(ssh -n -o BatchMode=yes -o ConnectTimeout=20 hetzner 'cd /var/www/angelagent && node deploy/tenant-zero-soak.mjs 2>&1') && [ -n "$OUT" ] && break
		echo "ssh attempt $i failed; backing off $((i * 20))s (wake-time network race is the known cause)"
		sleep $((i * 20))
	done
	echo "$OUT" | grep -E "SOAK DAY|PASS|FAIL" | tail -10
	LINE=$(echo "$OUT" | grep -o '{"at".*}')
	if [ -n "$LINE" ]; then
		mkdir -p /j/backups/hetzner-
		echo "$LINE" >> /j/backups/hetzner-/soak-ledger.jsonl
		echo "mirrored to J:/backups/hetzner-/soak-ledger.jsonl"
	fi
	if echo "$OUT" | grep -q "SOAK-OK"; then
		echo "RESULT: OK"
	else
		echo "RESULT: FAILED - full output follows"
		echo "$OUT" | tail -20
		exit 2
	fi
} 2>&1 | tee -a "$LOG"
