#!/bin/sh
# File: ops/loadtest/run.sh — runs ops/loadtest/iams.js with the grafana/k6 image.
#   BASE_URL=https://staging.example.com JWT_SECRET=... ops/loadtest/run.sh
#   NETWORK=iams_default BASE_URL=http://web:8080 JWT_SECRET=... ops/loadtest/run.sh   (inside a compose network)
# Extra env passed through: JWT_ISSUER SUPABASE_URL STOCK ISSUE_ATTEMPTS BROWSE_VUS HOLD SCENARIO OFFICE_USERS OFFICE_DURATION
#   SCENARIO=office OFFICE_USERS=50 ...  -> 50 people with their own accounts at human pace (production rate limits)
# Writes a JSON summary next to the script (summary-<timestamp>.json).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
: "${BASE_URL:?BASE_URL is required}"
: "${JWT_SECRET:?JWT_SECRET is required}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
NET=""
[ -n "${NETWORK:-}" ] && NET="--network=$NETWORK"
# shellcheck disable=SC2086
docker run --rm -i $NET -u "$(id -u)" -v "$HERE:/scripts" \
  -e BASE_URL -e JWT_SECRET -e JWT_ISSUER -e SUPABASE_URL -e STOCK -e ISSUE_ATTEMPTS -e BROWSE_VUS -e HOLD -e SCENARIO -e OFFICE_USERS -e OFFICE_DURATION \
  grafana/k6:latest run --summary-export "/scripts/summary-$STAMP.json" /scripts/iams.js
