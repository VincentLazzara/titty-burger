#!/usr/bin/env bash
# Supabase migration release (docs/ops/release-runbook.md, "Database migrations").
#
#   scripts/release-supabase.sh plan      list the migrations `supabase db push` would apply (no change)
#   scripts/release-supabase.sh backup    dump schema and data of the linked project to BACKUP_DIR
#   scripts/release-supabase.sh apply     backup, show the plan, ask, then `supabase db push`
#   scripts/release-supabase.sh lifecycle apply the R2 lifecycle rule on the deleted-files bucket
#
# Needs `supabase link --project-ref $SUPABASE_PROJECT_REF` done once, and for apply the database
# password (SUPABASE_DB_PASSWORD in the environment or the prompt of the CLI). Policy: forward-fix. A
# migration that went out is never edited or reverted by hand; the fix is a new migration. The backup
# is for disaster recovery (docs/ops/restore-drill.md), not for undoing a push.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib-env.sh"
load_env
cd "$ROOT"
BACKUP_DIR="${BACKUP_DIR:-$HOME/.saver-secrets/db-backups}"
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

need_link() { [ -f supabase/.temp/project-ref ] || die "no linked project: supabase link --project-ref \$SUPABASE_PROJECT_REF"; }

backup() {
  need_link
  umask 077
  mkdir -p "$BACKUP_DIR"
  local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  supabase db dump --linked -f "$BACKUP_DIR/$stamp-schema.sql"
  supabase db dump --linked --data-only -f "$BACKUP_DIR/$stamp-data.sql"
  echo "backup: $BACKUP_DIR/$stamp-schema.sql and $stamp-data.sql (the files hold user data: keep them private)"
}

case "${1:-}" in
  plan) need_link; supabase db push --linked --dry-run ;;
  backup) backup ;;
  apply)
    need_link
    backup
    supabase db push --linked --dry-run
    read -r -p "Apply these migrations to the linked project? Type yes: " answer
    [ "$answer" = yes ] || die "cancelled"
    supabase db push --linked
    echo "next: run the smoke checks in docs/ops/release-runbook.md (Database migrations, step 6)"
    ;;
  lifecycle)
    : "${CLOUDFLARE_API_TOKEN:?set in .env.local}" "${CLOUDFLARE_ACCOUNT_ID:?set in .env.local}"
    export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
    pnpm dlx wrangler@4.147.0 r2 bucket lifecycle add "${MIRROR_DELETED_BUCKET:-saver-mirror-deleted}" expire-30d "" --expire-days 30 -y
    ;;
  *) die "usage: release-supabase.sh plan|backup|apply|lifecycle" ;;
esac
