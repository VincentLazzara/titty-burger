#!/usr/bin/env bash
# Worker release on the home box (docs/ops/release-runbook.md, "Worker").
#
#   worker/deploy/deploy.sh up                 first start: build the image, start with restart: unless-stopped
#   worker/deploy/deploy.sh update [--pull REF]  new version: keep the running image as :previous, build (or pull REF), restart
#   worker/deploy/deploy.sh rollback           restart on :previous
#   worker/deploy/deploy.sh status             container state, image, last log lines
#   worker/deploy/deploy.sh check              validate compose and the env file, no changes
#
# Settings: SAVER_WORKER_ENV_FILE (default worker/.env, mode 600). REF is an image in GitHub Container
# Registry, for example ghcr.io/<owner>/saver-worker:<tag>; it is pulled and tagged saver-worker:local, so
# compose.yaml does not change. Needs Docker with Compose v2 on the box.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER="$(cd "$HERE/.." && pwd)"
IMAGE=saver-worker
cd "$WORKER"
ENV_FILE="${SAVER_WORKER_ENV_FILE:-$WORKER/.env}"
export SAVER_WORKER_ENV_FILE="$ENV_FILE"
compose() { docker compose -f "$WORKER/compose.yaml" "$@"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

check() {
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing (docs/ops/signing-and-distribution.md, step 32)"
  [ -f "$ENV_FILE" ] || die "env file not found: $ENV_FILE (copy worker/.env.example, then chmod 600)"
  local mode
  mode="$(stat -f %Lp "$ENV_FILE" 2>/dev/null || stat -c %a "$ENV_FILE")"
  [ "$mode" = 600 ] || die "$ENV_FILE has mode $mode; run chmod 600"
  grep -q '^SERVICE_ROLE_KEY=.' "$ENV_FILE" || die "SERVICE_ROLE_KEY is empty in $ENV_FILE"
  grep -q '^SUPABASE_URL=https://' "$ENV_FILE" || die "SUPABASE_URL must start with https:// in $ENV_FILE"
  compose config --quiet
  echo "ok: compose and env file"
}

version_tag() { git -C "$WORKER" rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d%H%M; }

case "${1:-}" in
  check) check ;;
  up)
    check
    docker build -t "$IMAGE:local" -t "$IMAGE:$(version_tag)" .
    compose up -d --no-build
    compose ps
    ;;
  update)
    check
    if docker image inspect "$IMAGE:local" >/dev/null 2>&1; then docker tag "$IMAGE:local" "$IMAGE:previous"; fi
    if [ "${2:-}" = --pull ]; then
      REF="${3:?--pull needs an image reference}"
      docker pull "$REF"
      docker tag "$REF" "$IMAGE:local"
    else
      docker build -t "$IMAGE:local" -t "$IMAGE:$(version_tag)" .
    fi
    # The container stops with a grace period (60 s) so a running job can finish; the job queue
    # reclaims anything that does not.
    compose up -d --no-build
    compose ps
    echo "rollback: worker/deploy/deploy.sh rollback"
    ;;
  rollback)
    check
    docker image inspect "$IMAGE:previous" >/dev/null 2>&1 || die "no $IMAGE:previous image on this box"
    docker tag "$IMAGE:previous" "$IMAGE:local"
    compose up -d --no-build
    compose ps
    ;;
  status)
    compose ps
    docker image ls "$IMAGE" --format '{{.Repository}}:{{.Tag}}  {{.ID}}  {{.CreatedSince}}'
    compose logs --tail 5 worker
    ;;
  *) die "usage: deploy.sh up|update [--pull REF]|rollback|status|check" ;;
esac
