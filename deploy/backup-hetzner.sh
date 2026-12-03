#!/usr/bin/env bash
# Weekly off-host backup: pull NEW archive artifacts from the Hetzner host to
# pink (J:\backups\hetzner-). Registered in Windows Task Scheduler to run
# weekly; also safe to run by hand any time.
#
# Design (2026-12-02, Robert's "weekly pull of new /tmp + /root archives"):
#  - READ-ONLY on the host (find + sha256sum + cat). Never deletes, never
#    writes host-side.
#  - Dedupe by MANIFEST.tsv (sha256 + size): only files not already stored
#    are pulled. Size is the cheap pre-filter, hash is the source of truth.
#  - Pull via *.part then rename on success, so a dropped connection never
#    leaves a truncated file under its real name (and nothing needs rm).
#  - Hash-verify every pull (host-side sha256 vs local sha256) before the
#    rename; failures stay *.part and are logged for the next run.
#  - Everything appended to BACKUP-LOG.txt (one line per run + per file).
#
# Env: BACKUP_DEST (default /j/backups), BACKUP_HOST (default hetzner).
set -u

DEST="${BACKUP_DEST:-/j/backups}"
HOST="${BACKUP_HOST:-hetzner}"
DIR="$DEST/hetzner-"
LOG="$DIR/BACKUP-LOG.txt"
MANIFEST="$DIR/MANIFEST.tsv"
mkdir -p "$DIR"
[ -f "$MANIFEST" ] || printf 'sha256\tsize\thost_path\tadded\n' > "$MANIFEST"

ts() { date '+%Y-%m-%d %H:%M:%S'; }
log() { echo "[$(ts)] $*" >> "$LOG"; }

log "run start (host=$HOST dest=$DIR)"

# Candidate archives on the host: deploy backups, lane backups, DB dumps.
# maxdepth 2 keeps this to the known staging spots (/tmp, /root, /srv/www,
# /var/www/*/backups...) without crawling whole site trees.
CANDIDATES=$(ssh -o BatchMode=yes "$HOST" \
	'find /tmp /root /srv/www /var/backups -maxdepth 2 -type f \
		\( -name "*.tar.gz" -o -name "*.tgz" -o -name "*.sql" -o -name "*.sql.gz" \) \
		-printf "%s\t%p\n" 2>/dev/null' | sort -u)
if [ -z "$CANDIDATES" ]; then
	log "run end: no candidates found (ssh or find failed?)"
	exit 1
fi

NEW=0; PULLED=0; FAILED=0; SKIPPED=0
while IFS=$'\t' read -r size path; do
	[ -n "$path" ] || continue
	base=$(basename "$path")
	# cheap dedupe: already stored with this size + basename?
	if awk -F'\t' -v s="$size" -v n="$base" 'NR>1 && $2==s {found=1} END {exit !found}' "$MANIFEST"; then
		SKIPPED=$((SKIPPED + 1))
		continue
	fi
	NEW=$((NEW + 1))
	# ssh -n: without it ssh inherits the loop's stdin and eats the
	# remaining candidate lines (learned the hard way on the first run).
	host_hash=$(ssh -n -o BatchMode=yes "$HOST" "sha256sum '$path' 2>/dev/null | cut -d' ' -f1")
	[ -n "$host_hash" ] || { log "FAIL $path (host sha256 unavailable)"; FAILED=$((FAILED + 1)); continue; }
	# dedupe by content too (same file moved between dirs on the host)
	if grep -q "^$host_hash	" "$MANIFEST"; then
		log "skip $path (content already stored under another name)"
		SKIPPED=$((SKIPPED + 1))
		continue
	fi
	log "pull $path ($size bytes)"
	# collision guard: if a different file already occupies this basename,
	# store under the flattened host path instead of overwriting.
	out="$DIR/$base"
	if [ -e "$out" ] && ! grep -q "^$host_hash	" "$MANIFEST"; then
		flat=$(echo "$path" | sed 's|/|_|g; s|^_||')
		out="$DIR/$flat"
		log "name collision for $base - storing as $flat"
	fi
	if ssh -n -o BatchMode=yes "$HOST" "cat '$path'" > "$out.part" 2>/dev/null; then
		local_hash=$(sha256sum "$out.part" | cut -d' ' -f1)
		if [ "$local_hash" = "$host_hash" ]; then
			mv "$out.part" "$out"
			printf '%s\t%s\t%s\t%s\n' "$host_hash" "$size" "$path" "$(date +%F)" >> "$MANIFEST"
			log "OK $base (verified $local_hash)"
			PULLED=$((PULLED + 1))
		else
			log "FAIL $base (hash mismatch: host=$host_hash local=$local_hash) - left as .part"
			FAILED=$((FAILED + 1))
		fi
	else
		log "FAIL $base (transfer error) - left as .part"
		FAILED=$((FAILED + 1))
	fi
done <<< "$CANDIDATES"

free=$(df -h "$DEST" | awk 'NR==2 {print $4}')
log "run end: new=$NEW pulled=$PULLED skipped=$SKIPPED failed=$FAILED free_on_dest=$free"
echo "backup-hetzner: pulled=$PULLED new=$NEW skipped=$SKIPPED failed=$FAILED (free on dest: $free)"
[ "$FAILED" -eq 0 ] || exit 2
