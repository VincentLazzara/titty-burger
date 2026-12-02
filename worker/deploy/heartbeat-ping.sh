#!/usr/bin/env bash
# Dead-man's switch for the worker (docs/ops/release-runbook.md, "Worker health alert").
#
#   worker/deploy/heartbeat-ping.sh            run every minute from cron or launchd
#
# Pings HEALTHCHECK_URL (a Healthchecks-style check) only when the worker container runs AND wrote a
# log line in the last STALE_SECONDS (default 180). The worker logs a metrics line every 60 s, so a
# hung process stops the pings the same way a stopped container does. The service sends an email when
# no ping arrives for the check's grace time (set 10 minutes). HEALTHCHECK_URL is read from the worker
# env file (SAVER_WORKER_ENV_FILE, default worker/.env) or the environment; the worker ignores it.
set -euo pipefail
WORKER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SAVER_WORKER_ENV_FILE:-$WORKER/.env}"
if [ -z "${HEALTHCHECK_URL:-}" ] && [ -f "$ENV_FILE" ]; then
  HEALTHCHECK_URL="$(grep -E '^HEALTHCHECK_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2-)"
fi
: "${HEALTHCHECK_URL:?set HEALTHCHECK_URL in $ENV_FILE}"
STALE="${STALE_SECONDS:-180}"
CONTAINER="${WORKER_CONTAINER:-saver-worker-1}"

state="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
if [ "$state" != true ]; then
  curl -fsS -m 10 --retry 2 "$HEALTHCHECK_URL/fail" >/dev/null || true
  echo "container $CONTAINER is not running" >&2
  exit 1
fi
if [ -z "$(docker logs --since "${STALE}s" "$CONTAINER" 2>&1 | tail -1)" ]; then
  echo "no log line from $CONTAINER in ${STALE}s; not pinging" >&2
  exit 1
fi
curl -fsS -m 10 --retry 2 "$HEALTHCHECK_URL" >/dev/null
