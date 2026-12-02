#!/usr/bin/env bash
# Web Push keys for ending-soon alerts (WP-10.26, R-54). Makes a VAPID key pair (P-256) once and
# writes it, without printing it, to the git-ignored local env files:
#   .env.local                      VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
#   supabase/functions/.env.local   the same, plus AUCTION_ALERTS_SECRET (the auction-alerts
#                                   Edge Function's shared secret; `supabase functions serve
#                                   --env-file supabase/functions/.env.local`)
#   web/.env.local                  VITE_VAPID_PUBLIC_KEY (the web build's applicationServerKey)
# Keys already in .env.local are kept and copied to the other files; --force makes new ones (every
# browser then has to turn alerts off and on again). VAPID_SUBJECT comes from the environment, else
# the library's https origin. Hosted secrets and the Vault entries are the deploy step (WP-10.30).
# VAPID_ROOT points the script at another directory (tests).
set -euo pipefail

ROOT="${VAPID_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
FORCE=0
case "${1:-}" in
  --force) FORCE=1 ;;
  '') ;;
  *)
    echo "usage: scripts/vapid-keys.sh [--force]" >&2
    exit 2
    ;;
esac

ROOT_ENV="$ROOT/.env.local"
FN_ENV="$ROOT/supabase/functions/.env.local"
WEB_ENV="$ROOT/web/.env.local"
umask 077

# The value of KEY in FILE, or nothing. Plain KEY=value lines, as scripts/lib-env.sh reads them.
read_key() {
  local file="$1" key="$2" line
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$key="*) printf '%s' "${line#*=}" ;; esac
  done <"$file"
}

# Sets KEY=value in FILE: replaces the line if there is one, else appends it. Never echoes it.
write_key() {
  local file="$1" key="$2" value="$3" tmp line found=0
  mkdir -p "$(dirname "$file")"
  tmp="$(mktemp "${file}.XXXXXX")"
  if [ -f "$file" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        "$key="*)
          printf '%s=%s\n' "$key" "$value" >>"$tmp"
          found=1
          ;;
        *) printf '%s\n' "$line" >>"$tmp" ;;
      esac
    done <"$file"
  fi
  [ "$found" = 1 ] || printf '%s=%s\n' "$key" "$value" >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

PUBLIC="$(read_key "$ROOT_ENV" VAPID_PUBLIC_KEY)"
PRIVATE="$(read_key "$ROOT_ENV" VAPID_PRIVATE_KEY)"
if [ "$FORCE" = 1 ] || [ -z "$PUBLIC" ] || [ -z "$PRIVATE" ]; then
  # base64url of the uncompressed point (65 bytes) and of the 32-byte private scalar, as browsers
  # (applicationServerKey) and the Edge Function (webpush.ts) use them.
  PAIR="$(node -e '
    const { generateKeyPairSync } = require("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = privateKey.export({ format: "jwk" });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")]);
    process.stdout.write(pub.toString("base64url") + " " + j.d);
  ')"
  PUBLIC="${PAIR%% *}"
  PRIVATE="${PAIR#* }"
  made=new
else
  made=kept
fi
SUBJECT="${VAPID_SUBJECT:-$(read_key "$ROOT_ENV" VAPID_SUBJECT)}"
SUBJECT="${SUBJECT:-https://saver-library.pages.dev}"
case "$SUBJECT" in
  mailto:* | https://*) ;;
  *)
    echo "VAPID_SUBJECT must be a mailto: or https: URL" >&2
    exit 2
    ;;
esac
SECRET="$(read_key "$FN_ENV" AUCTION_ALERTS_SECRET)"
[ -n "$SECRET" ] || SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"

for file in "$ROOT_ENV" "$FN_ENV"; do
  write_key "$file" VAPID_PUBLIC_KEY "$PUBLIC"
  write_key "$file" VAPID_PRIVATE_KEY "$PRIVATE"
  write_key "$file" VAPID_SUBJECT "$SUBJECT"
done
write_key "$FN_ENV" AUCTION_ALERTS_SECRET "$SECRET"
write_key "$WEB_ENV" VITE_VAPID_PUBLIC_KEY "$PUBLIC"

echo "VAPID keys $made: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT in .env.local and supabase/functions/.env.local; AUCTION_ALERTS_SECRET in supabase/functions/.env.local; VITE_VAPID_PUBLIC_KEY in web/.env.local."
echo "Restart the web dev server or rebuild to use the new public key."
