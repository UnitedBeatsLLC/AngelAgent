#!/usr/bin/env bash
# Nightly QA fixture run (scheduled: QA-Fixture-Nightly, 09:45). Sister of
# soak-daily.sh by design - SAME conventions, SEPARATE chain: the soak owns
# its 7-day evidence and must never be touched mid-run (the double-log
# warning in soak-daily.sh is exactly why the fixture gets its own task and
# its own ledger rather than a hook bolted onto the soak).
#
# Runs tools/qa-fixture.mjs on the host (api-sweep + prod-audit, the fixture
# entry point landed 2026-12-08), appends the fixture's JSON summary line to
# the off-host mirror so the laptop holds a record of every nightly verdict,
# and tees everything to logs/fixture-daily.log (the 12-04/12-05 silent-ssh
# lesson applies here too: "it ran" and "it worked" must both be checkable).
#
# Retries: 3 attempts with backoff - the wake-time network race that once
# cost a whole soak day would otherwise cost a whole fixture night.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$ROOT/logs/fixture-daily.log"
MIRROR="/j/backups/hetzner-/fixture-ledger.jsonl"
mkdir -p "$ROOT/logs"
{
	echo "==== fixture-daily run $(date -u +%Y-%m-%dT%H:%M:%SZ)"
	OUT=""
	for i in 1 2 3; do
		OUT=$(ssh -n -o BatchMode=yes -o ConnectTimeout=20 hetzner 'cd /var/www/angelagent && node tools/qa-fixture.mjs https://unitedbeats.net --label nightly 2>&1') && [ -n "$OUT" ] && break
		echo "ssh attempt $i failed; backing off $((i * 20))s (wake-time network race is the known cause)"
		sleep $((i * 20))
	done
	echo "$OUT" | grep -E "^\[fixture\]" | tail -6
	# The fixture's own summary line is the ledger record (it exists whether
	# the run passed or failed - a failed night must leave evidence too).
	LINE=$(echo "$OUT" | grep -o '{.*"summary".*}' | tail -1)
	if [ -n "$LINE" ]; then
		mkdir -p /j/backups/hetzner-
		echo "$LINE" >> "$MIRROR"
		echo "mirrored to J:/backups/hetzner-/fixture-ledger.jsonl"
	fi
	if echo "$OUT" | grep -q '\[fixture\] PASS'; then
		echo "RESULT: OK"
	else
		echo "RESULT: FAILED - full output follows"
		echo "$OUT" | tail -20
		exit 2
	fi
} 2>&1 | tee -a "$LOG"
