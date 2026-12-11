#!/bin/sh
# File: ops/backup/backup.sh
# Logical backup of the IAMS database (pg_dump custom format), checked readable, with a SHA-256 file
# and retention. Runs anywhere the PostgreSQL client tools match the server's major version
# (e.g. the postgres:16-alpine image — see the `backup` service in docker-compose.prod.yml).
#
#   DATABASE_URL=postgres://... BACKUP_DIR=/backups [BACKUP_RETENTION_DAYS=14] ops/backup/backup.sh
#
# Prints the path of the new dump on the last line of stdout.
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
DIR="${BACKUP_DIR:-/backups}"
KEEP_DAYS="${BACKUP_RETENTION_DAYS:-14}"

mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
NAME="iams-$STAMP.dump"
TMP="$DIR/$NAME.partial"
trap 'rm -f "$TMP"' EXIT

# --no-owner / --no-privileges: restorable into any database with any login role.
pg_dump --format=custom --compress=6 --no-owner --no-privileges --dbname="$DATABASE_URL" --file="$TMP"
# A dump that pg_restore cannot list is not a backup.
pg_restore --list "$TMP" > /dev/null
mv "$TMP" "$DIR/$NAME"
(cd "$DIR" && sha256sum "$NAME" > "$NAME.sha256")

# Retention: dumps (and their checksum files) older than KEEP_DAYS days.
find "$DIR" -maxdepth 1 -name 'iams-*.dump*' -mtime +"$KEEP_DAYS" -print -delete >&2

echo "backup ok: $NAME ($(du -h "$DIR/$NAME" | cut -f1))" >&2
echo "$DIR/$NAME"
