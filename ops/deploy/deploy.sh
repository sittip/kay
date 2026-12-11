#!/bin/sh
# File: ops/deploy/deploy.sh — deploy (or roll back to) an image version on a Docker host.
#   ops/deploy/deploy.sh 1.2.3          (run in the deploy directory: docker-compose.prod.yml, ops/, .env.production)
#
#   1. backup of the database (before migrations touch it)
#   2. pull the images for the version, run migrate + bootstrap, restart api + web
#   3. wait until api and web are healthy, run the stock/asset integrity check
#   4. on failure: put the previous version back (application only) and exit 1
#
# Migrations are forward-only and written so the previous release still runs on the new schema
# (expand / contract), so an application rollback is safe. Restoring data is a separate, manual
# decision: see docs/08-operations-runbook.md "Restore".
set -eu
VERSION="${1:?usage: deploy.sh <version>}"
cd "$(dirname "$0")/../.."
ENV_FILE="${ENV_FILE:-.env.production}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 2; }
# DEPLOY_COMPOSE_ARGS: extra compose files for this site, e.g. "-f docker-compose.site.yml" (TLS proxy, ...)
C="docker compose -f docker-compose.prod.yml ${DEPLOY_COMPOSE_ARGS:-} --env-file $ENV_FILE"
PREVIOUS=$(sed -n 's/^IAMS_VERSION=//p' "$ENV_FILE")
log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

set_version() {
  sed -i.bak "s/^IAMS_VERSION=.*/IAMS_VERSION=$1/" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
}

wait_healthy() {
  i=0
  while :; do
    api=$($C ps --format '{{.Service}} {{.Health}}' | awk '$1 == "api" { print $2 }')
    web=$($C ps --format '{{.Service}} {{.Health}}' | awk '$1 == "web" { print $2 }')
    [ "$api" = "healthy" ] && [ "$web" = "healthy" ] && return 0
    i=$((i + 5))
    [ "$i" -lt "${HEALTH_TIMEOUT:-180}" ] || return 1
    sleep 5
  done
}

rollback() {
  log "FAILED — rolling the application back to $PREVIOUS"
  $C logs --tail 100 migrate api web >&2 || true
  if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$VERSION" ]; then
    set_version "$PREVIOUS"
    if $C up -d --remove-orphans api web && wait_healthy; then
      log "rolled back to $PREVIOUS"
    else
      log "ROLLBACK ALSO FAILED — follow the runbook"
    fi
  fi
  exit 1
}

log "deploying $VERSION (current: ${PREVIOUS:-none})"
log "1/4 backup"
# First deployment: compose needs a version to read the file at all.
[ -n "$PREVIOUS" ] || set_version "$VERSION"
$C run --rm --no-deps --entrypoint /ops/backup.sh backup

log "2/4 pull + migrate + restart"
set_version "$VERSION"
# Version tags are immutable: pull only what is not on the host yet.
$C pull --quiet --policy missing migrate bootstrap api web || rollback
$C up -d --remove-orphans || rollback

log "3/4 health"
wait_healthy || rollback

log "4/4 integrity"
$C run --rm --no-deps api node dist/database/run-verify.js || rollback

log "deployed $VERSION"
