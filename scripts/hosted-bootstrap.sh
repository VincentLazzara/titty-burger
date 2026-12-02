#!/usr/bin/env bash
# Hosted Supabase bootstrap (docs/ops/supabase-setup.md, "Scripted bootstrap"). Idempotent.
#
#   scripts/hosted-bootstrap.sh [--dry-run] [--local]
#
# Reads .env.local (plain KEY=value lines; nothing is printed). Hosted target, in order:
#   with SUPABASE_ACCESS_TOKEN: supabase link, db push, functions deploy (fetch-url, send-apns),
#     the SEND_APNS_SECRET Edge secret, then sign-ups off and email sign-in on (Management API);
#   else with SUPABASE_DB_PASSWORD: db push over the pooler URL only.
# Then, in both cases and with --local: the account SAVER_USER_EMAIL (confirmed) through the Auth
# admin API. Its password is SAVER_USER_PASSWORD in .env.local; the script generates one when the
# line is missing. --local targets the running local stack (keys from `supabase status`) and skips
# the hosted steps. --dry-run prints each step that would change something and changes nothing.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib-env.sh"
cd "$ROOT"

DRY_RUN=0
LOCAL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --local) LOCAL=1 ;;
    -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
    *) printf 'error: unknown argument %s\n' "$arg" >&2; exit 2 ;;
  esac
done

POOLER_HOST="${SUPABASE_POOLER_HOST:-aws-0-us-east-1.pooler.supabase.com}"
FUNCTIONS=(fetch-url send-apns)
ENV_FILE="$ROOT/.env.local"
REMAINING=()
umask 077

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
# run: prints the command (secrets already replaced by the caller) and runs it unless --dry-run.
run() {
  local shown="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then say "dry-run: $shown"; return 0; fi
  say "run: $shown"
  "$@"
}

# env_put NAME VALUE: appends NAME=VALUE to .env.local when NAME is not in it. Mode 600.
env_put() {
  local name="$1" value="$2"
  if [ -f "$ENV_FILE" ] && grep -q -E "^$name=" "$ENV_FILE"; then return 0; fi
  if [ "$DRY_RUN" = 1 ]; then say "dry-run: write $name to .env.local"; return 0; fi
  [ -f "$ENV_FILE" ] && [ -s "$ENV_FILE" ] && [ "$(tail -c1 "$ENV_FILE" | wc -l)" -eq 0 ] && printf '\n' >>"$ENV_FILE"
  printf '%s=%s\n' "$name" "$value" >>"$ENV_FILE"
  say "wrote $name to .env.local"
}

random_token() { head -c 192 /dev/urandom | base64 | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c "1-${1:-32}"; }
url_encode() { jq -rn --arg v "$1" '$v | @uri'; }

if [ "$LOCAL" = 1 ]; then
  eval "$(supabase status -o env 2>/dev/null | grep -E '^(API_URL|SERVICE_ROLE_KEY)=')" ||
    die "the local stack is not running (make db-start)"
  export SUPABASE_URL="$API_URL" SUPABASE_SECRET_KEY="$SERVICE_ROLE_KEY"
fi
load_env
TARGET=hosted
[ "$LOCAL" = 1 ] && TARGET=local
say "target: $TARGET$([ "$DRY_RUN" = 1 ] && printf ' (dry-run)')"

# ---- hosted steps ----
if [ "$LOCAL" = 0 ]; then
  : "${SUPABASE_PROJECT_REF:?set in .env.local}"
  : "${SUPABASE_URL:?set in .env.local}"
  : "${SUPABASE_SECRET_KEY:?set in .env.local}"
  case "$SUPABASE_URL" in *127.0.0.1* | *localhost*) die "SUPABASE_URL is the local stack; use --local" ;; esac
  export SUPABASE_PROJECT_REF

  CLI_LOGGED_IN=0
  supabase projects list >/dev/null 2>&1 && CLI_LOGGED_IN=1
  if [ -n "${SUPABASE_ACCESS_TOKEN:-}" ] || [ "$CLI_LOGGED_IN" = 1 ]; then
    [ -n "${SUPABASE_ACCESS_TOKEN:-}" ] && export SUPABASE_ACCESS_TOKEN
    say "credential: $([ -n "${SUPABASE_ACCESS_TOKEN:-}" ] && echo SUPABASE_ACCESS_TOKEN || echo 'supabase login')"
    [ -n "${SUPABASE_DB_PASSWORD:-}" ] || die "SUPABASE_DB_PASSWORD is not in .env.local; supabase db push needs it (Project Settings > Database > Reset database password)"
    # The password is optional for link; push needs it unless the CLI keyring holds it.
    run "supabase link --project-ref $SUPABASE_PROJECT_REF" \
      supabase link --project-ref "$SUPABASE_PROJECT_REF" -p "${SUPABASE_DB_PASSWORD:-}" </dev/null
    run "supabase db push --linked" \
      supabase db push --linked -p "${SUPABASE_DB_PASSWORD:-}" </dev/null
    run "supabase functions deploy ${FUNCTIONS[*]} --project-ref $SUPABASE_PROJECT_REF" \
      supabase functions deploy "${FUNCTIONS[@]}" --project-ref "$SUPABASE_PROJECT_REF"

    # SEND_APNS_SECRET: the header value that the reminder dispatcher sends to send-apns. The same
    # value goes into Vault (send_apns_secret) by hand; it stays in .env.local for that step.
    if [ -z "${SEND_APNS_SECRET:-}" ]; then
      SEND_APNS_SECRET="$(random_token 64)"
      env_put SEND_APNS_SECRET "$SEND_APNS_SECRET"
    fi
    if [ "$DRY_RUN" = 0 ] && supabase secrets list --project-ref "$SUPABASE_PROJECT_REF" 2>/dev/null | grep -q -w SEND_APNS_SECRET; then
      say "skip: Edge secret SEND_APNS_SECRET is already set"
    else
      secrets_file="$(mktemp)"
      printf 'SEND_APNS_SECRET=%s\n' "$SEND_APNS_SECRET" >"$secrets_file"
      run "supabase secrets set --project-ref $SUPABASE_PROJECT_REF --env-file <tmp: SEND_APNS_SECRET>" \
        supabase secrets set --project-ref "$SUPABASE_PROJECT_REF" --env-file "$secrets_file"
      rm -f "$secrets_file"
    fi
    REMAINING+=("Vault: select vault.create_secret('<SEND_APNS_SECRET from .env.local>', 'send_apns_secret', ...) and send_apns_url = $SUPABASE_URL/functions/v1/send-apns (docs/ops/supabase-setup.md, section 5)")

    # Auth: no public sign-ups; email+password on for the pre-created account.
    auth_body='{"disable_signup":true,"external_email_enabled":true}'
    if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
      say "skip: auth settings need SUPABASE_ACCESS_TOKEN (the CLI login does not expose its token)"
      REMAINING+=("Dashboard > Authentication > Sign In / Providers: turn off 'Allow new users to sign up' (or set SUPABASE_ACCESS_TOKEN and run again)")
    elif [ "$DRY_RUN" = 1 ]; then
      say "dry-run: PATCH https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth $auth_body"
    else
      say "run: PATCH https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth $auth_body"
      code="$(curl -sS -o /tmp/hosted-bootstrap-auth.json -w '%{http_code}' -X PATCH \
        "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth" \
        -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H 'content-type: application/json' \
        -d "$auth_body")"
      [ "$code" = 200 ] || die "auth config update failed: HTTP $code (see /tmp/hosted-bootstrap-auth.json)"
      say "auth: disable_signup=$(jq -r .disable_signup /tmp/hosted-bootstrap-auth.json) external_email_enabled=$(jq -r .external_email_enabled /tmp/hosted-bootstrap-auth.json)"
      rm -f /tmp/hosted-bootstrap-auth.json
    fi
  elif [ -n "${SUPABASE_DB_PASSWORD:-}" ]; then
    say "credential: SUPABASE_DB_PASSWORD (no access token: link, deploy, secrets and auth settings are skipped)"
    db_url="postgresql://postgres.$SUPABASE_PROJECT_REF:$(url_encode "$SUPABASE_DB_PASSWORD")@$POOLER_HOST:5432/postgres"
    run "supabase db push --db-url postgresql://postgres.$SUPABASE_PROJECT_REF:<redacted>@$POOLER_HOST:5432/postgres" \
      supabase db push --db-url "$db_url"
    REMAINING+=("with SUPABASE_ACCESS_TOKEN: run this script again for functions deploy, SEND_APNS_SECRET and the auth settings (sign-ups off, email sign-in on)")
  else
    die "set SUPABASE_ACCESS_TOKEN (supabase login) or SUPABASE_DB_PASSWORD in .env.local"
  fi
fi

# ---- the user account (hosted and local) ----
: "${SUPABASE_URL:?}" "${SUPABASE_SECRET_KEY:?}"
SAVER_USER_EMAIL="${SAVER_USER_EMAIL:-dev@example.com}"
password_is_new=0
if [ -z "${SAVER_USER_PASSWORD:-}" ]; then
  SAVER_USER_PASSWORD="$(random_token 32)"
  password_is_new=1
  env_put SAVER_USER_PASSWORD "$SAVER_USER_PASSWORD"
fi

admin() { # admin OUTFILE METHOD PATH [curl args]: prints the HTTP code; the body goes to OUTFILE
  curl -sS -o "$1" -w '%{http_code}' -X "$2" "$SUPABASE_URL/auth/v1$3" \
    -H "apikey: $SUPABASE_SECRET_KEY" -H "Authorization: Bearer $SUPABASE_SECRET_KEY" \
    -H 'content-type: application/json' "${@:4}"
}

user_id() { # the id of SAVER_USER_EMAIL, or nothing. Pages through the admin list.
  local page=1 code found out
  out="$(mktemp)"
  while [ "$page" -le 50 ]; do
    code="$(admin "$out" GET "/admin/users?page=$page&per_page=1000")"
    [ "$code" = 200 ] || die "admin user list failed: HTTP $code"
    found="$(jq -r --arg e "$SAVER_USER_EMAIL" '.users[] | select((.email // "" | ascii_downcase) == ($e | ascii_downcase)) | .id' "$out" | head -n1)"
    if [ -n "$found" ]; then rm -f "$out"; printf '%s\n' "$found"; return 0; fi
    [ "$(jq '.users | length' "$out")" -lt 1000 ] && break
    page=$((page + 1))
  done
  rm -f "$out"
}

OUT="$(mktemp)"
BODY="$(mktemp)"
trap 'rm -f "$OUT" "$BODY"' EXIT
existing="$(user_id)"
if [ -n "$existing" ]; then
  say "user $SAVER_USER_EMAIL exists ($existing)"
  if [ "$password_is_new" = 1 ]; then
    # .env.local had no password, so the stored one must become the account's password.
    if [ "$DRY_RUN" = 1 ]; then
      say "dry-run: PUT /auth/v1/admin/users/$existing {password: <SAVER_USER_PASSWORD>}"
    else
      jq -cn --arg p "$SAVER_USER_PASSWORD" '{password: $p}' >"$BODY"
      code="$(admin "$OUT" PUT "/admin/users/$existing" -d @"$BODY")"
      [ "$code" = 200 ] || die "password update failed: HTTP $code"
      say "user $SAVER_USER_EMAIL: password set to SAVER_USER_PASSWORD"
    fi
  fi
elif [ "$DRY_RUN" = 1 ]; then
  say "dry-run: POST /auth/v1/admin/users {email: $SAVER_USER_EMAIL, password: <SAVER_USER_PASSWORD>, email_confirm: true}"
else
  jq -cn --arg e "$SAVER_USER_EMAIL" --arg p "$SAVER_USER_PASSWORD" \
    '{email: $e, password: $p, email_confirm: true}' >"$BODY"
  code="$(admin "$OUT" POST "/admin/users" -d @"$BODY")"
  if [ "$code" = 200 ] || [ "$code" = 201 ]; then
    say "user $SAVER_USER_EMAIL created ($(jq -r .id "$OUT")), email confirmed"
  elif grep -q email_exists "$OUT"; then
    say "user $SAVER_USER_EMAIL exists (created by another run)"
  else
    die "user create failed: HTTP $code"
  fi
fi

# ---- what remains for the user ----
if [ "$LOCAL" = 0 ]; then
  REMAINING+=("Google OAuth client: create it (docs/ops/supabase-setup.md, section 4, step 3) and enable the Google provider with its id and secret")
  REMAINING+=("APNs: supabase secrets set --project-ref $SUPABASE_PROJECT_REF APNS_KEY_ID=... APNS_TEAM_ID=... APNS_PRIVATE_KEY=\"\$(cat AuthKey_<id>.p8)\"")
  REMAINING+=("Redirect URLs: saver://auth-callback and the Firefox URL from S1 (dashboard, Authentication > URL Configuration)")
fi
say "sign-in: $SAVER_USER_EMAIL with SAVER_USER_PASSWORD from .env.local"
if [ "${#REMAINING[@]}" -gt 0 ]; then
  say "remaining:"
  for item in "${REMAINING[@]}"; do say "  - $item"; done
fi
