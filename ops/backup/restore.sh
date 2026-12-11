#!/bin/sh
# File: ops/backup/restore.sh
# Restores a dump made by backup.sh into TARGET_DATABASE_URL, all or nothing (one transaction).
#
#   TARGET_DATABASE_URL=postgres://.../iams_restore ops/backup/restore.sh /backups/iams-20261211T020000Z.dump
#
# The target must be an empty database (create it first). To overwrite a database that already holds
# the IAMS schema set RESTORE_FORCE=1 — the API must be stopped, and this cannot be undone.
set -eu

FILE="${1:?usage: restore.sh <dump-file>}"
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}"
[ -f "$FILE" ] || { echo "no such file: $FILE" >&2; exit 2; }

if [ -f "$FILE.sha256" ]; then
  (cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256" >&2) || { echo "checksum mismatch: $FILE" >&2; exit 3; }
else
  echo "warning: no $FILE.sha256, integrity of the file not checked" >&2
fi

TABLES=$(psql "$TARGET_DATABASE_URL" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
CLEAN=""
if [ "$TABLES" != "0" ]; then
  if [ "${RESTORE_FORCE:-0}" != "1" ]; then
    echo "target database is not empty ($TABLES tables in public); set RESTORE_FORCE=1 to replace it" >&2
    exit 4
  fi
  CLEAN="--clean --if-exists"
fi

# shellcheck disable=SC2086
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction $CLEAN --dbname="$TARGET_DATABASE_URL" "$FILE"
psql "$TARGET_DATABASE_URL" -qc "ANALYZE" > /dev/null
echo "restore ok: $FILE -> $(psql "$TARGET_DATABASE_URL" -Atc 'SELECT current_database()')" >&2
