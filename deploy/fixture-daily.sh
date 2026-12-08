#!/usr/bin/env bash
# Nightly QA fixture run (scheduled: QA-Fixture-Nightly, 09:45). Sister of
# soak-daily.sh by design - SAME conventions, SEPARATE chain: the soak owns
# its 7-day evidence and must never be touched mid-run (the double-log
# warning in soak-daily.sh is exactly why the fixture gets its own task and
# its own ledger rather than a hook bolted onto the soak).
#
# Runs tools/qa-fixture.mjs LOCALLY against the live URL (api-sweep +
# prod-audit, the fixture entry point landed 2026-12-08). Deliberately NOT
# ssh'd to the host: the fixture is a CLIENT-side probe suite - prod-audit
# needs a browser/CDP and the server has none (proven 2026-12-08: the host
# run recorded FAIL 1/2, api-sweep PASS + prod-audit FAIL "no CDP endpoint" -
# honest, but the workstation with Edge is the fixture's natural home).
# Appends the fixture's JSON summary line to the off-host mirror so the
# laptop holds a record of every nightly verdict, and tees everything to
# logs/fixture-daily.log (the 12-04/12-05 silent-ssh lesson applies here
# too: "it ran" and "it worked" must both be checkable).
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
		OUT=$(cd "$ROOT" && node tools/qa-fixture.mjs https://unitedbeats.net --label nightly 2>&1) && [ -n "$OUT" ] && break
		echo "fixture attempt $i failed; backing off $((i * 20))s"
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
