#!/bin/sh
# File: ops/ci/smoke.sh — release gate for built images (CI `release-gate` job; also runs locally).
#   IAMS_IMAGE_PREFIX=ghcr.io/owner/repo IAMS_VERSION=1.2.3 ops/ci/smoke.sh
# Starts docker-compose.prod.yml + a throwaway database, then checks:
#   1. migrate + bootstrap succeed, API and web become healthy
#   2. web security headers, SPA routing, /api proxy, Swagger hidden, 401 without a token
#   3. k6 load test (ops/loadtest/iams.js) passes every threshold
#   4. stock/asset invariants hold after the load test
#   5. backup -> restore drill passes
#   6. the API shuts down gracefully on SIGTERM
# Env: HOLD (k6 steady-state duration, default 30s), KEEP=1 leaves the stack running.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
: "${IAMS_IMAGE_PREFIX:?}" "${IAMS_VERSION:?}"
export IAMS_IMAGE_PREFIX IAMS_VERSION
PROJECT=${PROJECT:-iamsci}
C="docker compose -p $PROJECT -f docker-compose.prod.yml -f ops/ci/docker-compose.ci.yml --env-file ops/ci/ci.env"
WEB=http://localhost:8380
# shellcheck disable=SC1091
. ops/ci/ci.env

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::compose logs" ; $C logs --no-color --tail 200 || true ; echo "::endgroup::"
    echo "SMOKE FAILED" >&2
  fi
  [ "${KEEP:-0}" = "1" ] || $C down -v --remove-orphans > /dev/null 2>&1 || true
  exit "$status"
}
trap finish EXIT
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
header() { curl -fsSI "$1" | tr -d '\r' | grep -i "^$2:" > /dev/null || fail "$1 lacks header $2"; }

step "1. start stack ($IAMS_IMAGE_PREFIX:$IAMS_VERSION)"
$C up -d
i=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/api/v1/health")" = "200" ]; do
  i=$((i + 1)); [ "$i" -lt 90 ] || fail "stack not healthy after 90s"; sleep 1
done
[ "$($C ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' | grep -E '^(migrate|bootstrap) ' | grep -vc 'exited 0')" = "0" ] || fail "migrate/bootstrap did not exit 0"
$C run --rm -e ALLOW_PRODUCTION_SEED=true api node dist/database/seeds/run-seed.js > /dev/null

step "2. HTTP checks"
for h in content-security-policy strict-transport-security x-content-type-options x-frame-options referrer-policy permissions-policy; do
  header "$WEB/" "$h"
done
[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/reports?r=assets")" = "200" ] || fail "SPA route"
# /assets/<id> is a page (QR labels link to it), not the folder of built files
[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/assets/00000000-0000-4000-8000-000000000000")" = "200" ] || fail "asset page deep link"
curl -fs "$WEB/config.js" | grep -q "\"supabaseUrl\":\"$SUPABASE_URL\"" || fail "runtime /config.js"
curl -fs "$WEB/" | grep -q '<script src="/config.js">' || fail "index.html does not load /config.js"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/api/docs-json")" = "404" ] || fail "Swagger must be hidden in production"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/api/v1/auth/me")" = "401" ] || fail "anonymous request must get 401"
curl -fsSI "$WEB/api/v1/health" | grep -qi '^x-powered-by' && fail "x-powered-by leaked"
echo "ok"

step "3. load test"
NETWORK=${PROJECT}_default BASE_URL=http://web:8080 JWT_SECRET=$SUPABASE_JWT_SECRET JWT_ISSUER="$SUPABASE_URL/auth/v1" HOLD=${HOLD:-30s} \
  ops/loadtest/run.sh

step "4. integrity after load"
$C run --rm api node dist/database/run-verify.js

step "5. backup / restore drill"
docker run --rm --network "${PROJECT}_default" -v "$ROOT/ops/backup:/ops:ro" -e DATABASE_URL="$DATABASE_URL" postgres:16-alpine /ops/drill.sh

step "6. graceful shutdown"
$C stop api > /dev/null
$C logs api | grep -q "Graceful shutdown complete (SIGTERM)" || fail "API did not shut down gracefully"
echo "ok"

printf '\nSMOKE PASSED\n'
