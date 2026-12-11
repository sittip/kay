#!/bin/sh
# File: ops/backup/drill.sh
# Backup / restore drill: back up DATABASE_URL, restore it into a new scratch database on the same
# server, prove the copy is exact (row count + checksum of every table) and consistent (stock/asset
# invariants), check that migrations are complete, then drop the scratch database.
#
#   DATABASE_URL=postgres://user:pass@host:5432/iams ops/backup/drill.sh
#   (the login needs CREATEDB; DRILL_KEEP=1 keeps the restored database for inspection)
#
# Exit 0 = drill passed. Run it monthly against production (read-only for the source) or after
# changing anything about backups.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
: "${DATABASE_URL:?DATABASE_URL is required}"
WORK=$(mktemp -d)
SCRATCH="iams_restore_drill_$(date -u +%Y%m%d%H%M%S)"
# Same server, other database: replace the path of the URL (keeps user, password, host and query).
TARGET=$(printf '%s' "$DATABASE_URL" | sed -E "s#^(postgres(ql)?://[^/]+/)[^?]*#\1$SCRATCH#")
STARTED=$(date +%s)

cleanup() {
  if [ "${DRILL_KEEP:-0}" != "1" ]; then
    psql "$DATABASE_URL" -qc "DROP DATABASE IF EXISTS $SCRATCH" > /dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

fingerprint() { psql "$1" -X -At -v ON_ERROR_STOP=1 -f "$HERE/fingerprint.sql"; }

echo "1/5 fingerprint source"
fingerprint "$DATABASE_URL" > "$WORK/before.txt"

echo "2/5 backup"
DUMP=$(BACKUP_DIR="$WORK/dumps" BACKUP_RETENTION_DAYS=36500 "$HERE/backup.sh" | tail -1)
fingerprint "$DATABASE_URL" > "$WORK/after.txt"
if ! cmp -s "$WORK/before.txt" "$WORK/after.txt"; then
  echo "source changed while the backup ran; the dump is still a consistent snapshot, but this drill" >&2
  echo "cannot compare it row by row. Re-run in a quiet period (or against a staging copy)." >&2
  exit 5
fi

echo "3/5 restore into $SCRATCH"
psql "$DATABASE_URL" -qc "CREATE DATABASE $SCRATCH" > /dev/null
TARGET_DATABASE_URL="$TARGET" "$HERE/restore.sh" "$DUMP"

echo "4/5 compare $(wc -l < "$WORK/before.txt") tables"
fingerprint "$TARGET" > "$WORK/restored.txt"
if ! diff "$WORK/before.txt" "$WORK/restored.txt" >&2; then
  echo "DRILL FAILED: restored data differs from the source" >&2
  exit 6
fi

echo "5/5 invariants and migrations"
VIOLATIONS=$(psql "$TARGET" -X -At -v ON_ERROR_STOP=1 -f "$HERE/integrity.sql")
[ "$VIOLATIONS" = "0" ] || { echo "DRILL FAILED: $VIOLATIONS stock/asset invariant violations in the restored copy" >&2; exit 7; }
SRC_MIG=$(psql "$DATABASE_URL" -X -Atc "SELECT string_agg(name, ',' ORDER BY id) FROM pgmigrations")
DST_MIG=$(psql "$TARGET" -X -Atc "SELECT string_agg(name, ',' ORDER BY id) FROM pgmigrations")
[ "$SRC_MIG" = "$DST_MIG" ] || { echo "DRILL FAILED: migration history differs" >&2; exit 8; }

ROWS=$(awk -F'|' '{ s += $2 } END { print s }' "$WORK/restored.txt")
SIZE=$(du -h "$DUMP" | cut -f1)
echo "DRILL PASSED: $(wc -l < "$WORK/restored.txt") tables, $ROWS rows, dump $SIZE, $(( $(date +%s) - STARTED ))s, last migration ${DST_MIG##*,}"
