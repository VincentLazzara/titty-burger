#!/usr/bin/env bash
# Reports which WP-0.11 items are done on this machine. Read-only. Prints ok, MISSING or skip per item.
#
#   scripts/check-signing.sh [apple|mozilla|cloudflare|homebox|all]
#
# Reads identifiers and credentials from .env.local in the repository root (see scripts/ops.env.example).
# Network calls: Apple notary service, APNs, addons.mozilla.org, api.cloudflare.com, R2 and Supabase.
# Exit status 1 when any item is MISSING.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SECTION="${1:-all}"
MISSING=0

ok() { printf '  ok       %s\n' "$1"; }
miss() { printf '  MISSING  %s\n' "$1"; [ -n "${2:-}" ] && printf '           %s\n' "$2"; MISSING=$((MISSING + 1)); }
skip() { printf '  skip     %s\n' "$1"; }
head_() { printf '\n== %s ==\n' "$1"; }
want() { [ "$SECTION" = all ] || [ "$SECTION" = "$1" ]; }

source "$ROOT/scripts/lib-env.sh"
load_env

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

http_status() { curl -sS -m 20 -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000; }

identifiers() {
  head_ "Identifiers (.env.local)"
  [ -f "$ROOT/.env.local" ] && ok ".env.local exists" || miss ".env.local" "cp scripts/ops.env.example .env.local, then fill it in"
  for name in BUNDLE_PREFIX APPLE_TEAM_ID GECKO_ID PAGES_PROJECT CLOUDFLARE_ACCOUNT_ID; do
    [ -n "${!name:-}" ] && ok "$name=${!name}" || miss "$name"
  done
  case "${GECKO_ID:-}" in
    *@*) ;;
    '') ;;
    *) miss "GECKO_ID has no @" "Use the form name@domain." ;;
  esac
}

profile_field() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null; }

check_profiles() {
  local dirs=("$HOME/Library/MobileDevice/Provisioning Profiles" "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles")
  local want_mac="${APPLE_TEAM_ID:-?}.${BUNDLE_PREFIX:-?}.mac" want_ios="${APPLE_TEAM_ID:-?}.${BUNDLE_PREFIX:-?}.ios"
  local want_share="${APPLE_TEAM_ID:-?}.${BUNDLE_PREFIX:-?}.ios.share" group="group.${BUNDLE_PREFIX:-?}"
  local tmp f appid aps devices groups exp found_mac=0 found_ios=0 found_share=0 d
  tmp="$(mktemp)"
  for d in "${dirs[@]}"; do
    [ -d "$d" ] || continue
    for f in "$d"/*.mobileprovision "$d"/*.provisionprofile; do
      [ -f "$f" ] || continue
      security cms -D -i "$f" >"$tmp" 2>/dev/null || continue
      appid="$(profile_field "$tmp" 'Entitlements:application-identifier')"
      [ -z "$appid" ] && appid="$(profile_field "$tmp" 'Entitlements:com.apple.application-identifier')"
      aps="$(profile_field "$tmp" 'Entitlements:aps-environment')"
      [ -z "$aps" ] && aps="$(profile_field "$tmp" 'Entitlements:com.apple.developer.aps-environment')"
      devices="$(profile_field "$tmp" 'ProvisionedDevices' | grep -c . || true)"
      groups="$(profile_field "$tmp" 'Entitlements:com.apple.security.application-groups' | tr -d '\n ' | tr -s '{}' ' ')"
      exp="$(profile_field "$tmp" 'ExpirationDate')"
      case "$appid" in
        "$want_mac")
          if [ "$aps" = production ] && [ "${devices:-0}" -eq 0 ]; then found_mac=1; fi
          ;;
        "$want_ios") [ -n "$aps" ] && case "$groups" in *"$group"*) found_ios=1 ;; esac ;;
        "$want_share") case "$groups" in *"$group"*) found_share=1 ;; esac ;;
      esac
      case "$appid" in "${APPLE_TEAM_ID:-?}.${BUNDLE_PREFIX:-?}"*) printf '           profile: %s | %s | aps=%s | devices=%s | expires %s\n' "$(profile_field "$tmp" Name)" "$appid" "${aps:--}" "${devices:-0}" "$exp" ;; esac
    done
  done
  rm -f "$tmp"
  [ $found_mac -eq 1 ] && ok "Mac profile: $want_mac with aps-environment=production, no device list (Developer ID)" ||
    miss "Mac Developer ID profile for $want_mac" "Portal: Profiles > + > Developer ID. Install it by double-clicking the file."
  [ $found_ios -eq 1 ] && ok "iOS profile: $want_ios with push and $group" ||
    miss "iOS profile for $want_ios with push and $group" "Connect the iPhone and build once with automatic signing in Xcode."
  [ $found_share -eq 1 ] && ok "iOS profile: $want_share with $group" ||
    miss "iOS profile for $want_share with $group" "Same: build the share extension target once with automatic signing."
}

apple() {
  head_ "Apple"
  command -v xcodebuild >/dev/null && ok "$(xcodebuild -version | head -1)" || miss "Xcode"
  command -v xcodegen >/dev/null && ok "xcodegen $(xcodegen --version 2>/dev/null | awk '{print $NF}')" || miss "xcodegen"
  local idents
  idents="$(security find-identity -v -p codesigning 2>/dev/null)"
  for kind in "Developer ID Application" "Apple Development" "Apple Distribution"; do
    if printf '%s\n' "$idents" | grep -q "$kind"; then
      if [ -n "${APPLE_TEAM_ID:-}" ] && ! printf '%s\n' "$idents" | grep "$kind" | grep -q "($APPLE_TEAM_ID)"; then
        miss "$kind certificate for team $APPLE_TEAM_ID" "Found one for another team."
      else
        ok "$kind certificate in the keychain"
      fi
    elif [ "$kind" = "Apple Distribution" ]; then
      skip "$kind certificate not in the keychain (Xcode cloud-managed certificates do not show here)"
    else
      miss "$kind certificate in the keychain" "Needs the certificate and its private key on this Mac."
    fi
  done
  check_profiles
  if [ -n "${NOTARY_PROFILE:-}" ]; then
    if xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
      ok "notarytool keychain profile '$NOTARY_PROFILE' works"
    else
      miss "notarytool keychain profile '$NOTARY_PROFILE'" "xcrun notarytool store-credentials $NOTARY_PROFILE --apple-id <id> --team-id ${APPLE_TEAM_ID:-<team>}"
    fi
  else
    skip "NOTARY_PROFILE not set"
  fi
  head_ "APNs key"
  if [ -n "${APNS_KEY_PATH:-}" ] && [ -f "$APNS_KEY_PATH" ]; then
    ok ".p8 file exists"
    local mode
    mode="$(stat -f '%Lp' "$APNS_KEY_PATH")"
    case "$mode" in 600 | 400) ok ".p8 file mode $mode" ;; *) miss ".p8 file mode is $mode" "chmod 600 \"$APNS_KEY_PATH\"" ;; esac
    if [ -n "${APNS_KEY_ID:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ] && [ -n "${BUNDLE_PREFIX:-}" ]; then
      for env in sandbox production; do
        if python3 "$ROOT/scripts/apns_jwt.py" probe --env "$env" --topic "$BUNDLE_PREFIX.ios" >/tmp/apns-probe.$$ 2>&1; then
          ok "APNs $env accepts the key ($(head -1 /tmp/apns-probe.$$))"
        else
          miss "APNs $env probe" "$(tr '\n' ' ' </tmp/apns-probe.$$)"
        fi
      done
      rm -f /tmp/apns-probe.$$
    else
      miss "APNS_KEY_ID, APPLE_TEAM_ID and BUNDLE_PREFIX are needed for the APNs probe"
    fi
  else
    miss "APNS_KEY_PATH points to no file" "Download AuthKey_<id>.p8 once; Apple offers it only one time."
  fi
}

mozilla() {
  head_ "Mozilla add-ons"
  if [ -z "${WEB_EXT_API_KEY:-}" ] || [ -z "${WEB_EXT_API_SECRET:-}" ]; then
    miss "WEB_EXT_API_KEY and WEB_EXT_API_SECRET" "addons.mozilla.org > Developer Hub > Tools > Manage API Keys"
    return
  fi
  local now header claims sig token code
  now="$(date +%s)"
  header="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
  claims="$(printf '{"iss":"%s","jti":"%s","iat":%s,"exp":%s}' "$WEB_EXT_API_KEY" "$(openssl rand -hex 16)" "$now" "$((now + 240))" | b64url)"
  sig="$(printf '%s.%s' "$header" "$claims" | openssl dgst -sha256 -hmac "$WEB_EXT_API_SECRET" -binary | b64url)"
  token="$header.$claims.$sig"
  code="$(http_status -H "Authorization: JWT $token" https://addons.mozilla.org/api/v5/accounts/profile/)"
  [ "$code" = 200 ] && ok "AMO accepts the API key (HTTP 200)" || miss "AMO API key check returned HTTP $code" "401 means a wrong key or secret."
  [ -x "$ROOT/extension/node_modules/.bin/web-ext" ] && ok "web-ext installed ($("$ROOT/extension/node_modules/.bin/web-ext" --version))" || miss "web-ext" "make setup"
}

cloudflare() {
  head_ "Cloudflare"
  if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] || [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    miss "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID"
  else
    local auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN" base="https://api.cloudflare.com/client/v4" code
    code="$(http_status -H "$auth" "$base/accounts/$CLOUDFLARE_ACCOUNT_ID/tokens/verify")"
    [ "$code" = 200 ] || code="$(http_status -H "$auth" "$base/user/tokens/verify")"
    [ "$code" = 200 ] && ok "API token is active" || miss "API token verify returned HTTP $code"
    code="$(http_status -H "$auth" "$base/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/${PAGES_PROJECT:-saver-ext}")"
    [ "$code" = 200 ] && ok "Pages project '${PAGES_PROJECT:-saver-ext}' exists" || miss "Pages project '${PAGES_PROJECT:-saver-ext}' (HTTP $code)" "The token needs Account > Cloudflare Pages > Edit."
  fi
  if [ -n "${PAGES_URL:-}" ]; then
    local code
    code="$(http_status "$PAGES_URL/updates.json")"
    [ "$code" = 200 ] && ok "$PAGES_URL/updates.json answers 200" || miss "$PAGES_URL/updates.json answers $code" "Deploy site/ with scripts/pages-deploy.sh."
  fi
  if [ -n "${R2_ACCESS_KEY_ID:-}" ] && [ -n "${R2_SECRET_ACCESS_KEY:-}" ] && [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    local bucket code
    for bucket in saver-mirror saver-mirror-deleted; do
      code="$(http_status --aws-sigv4 'aws:amz:auto:s3' --user "$R2_ACCESS_KEY_ID:$R2_SECRET_ACCESS_KEY" \
        "https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com/$bucket?list-type=2&max-keys=1")"
      [ "$code" = 200 ] && ok "R2 bucket $bucket is readable with the S3 token" || miss "R2 bucket $bucket (HTTP $code)" "404 = no bucket, 403 = token not scoped to it."
    done
  else
    miss "R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID"
  fi
}

homebox() {
  head_ "Home box (run this on the machine that will run the worker)"
  command -v docker >/dev/null && ok "$(docker --version)" || miss "docker"
  docker compose version >/dev/null 2>&1 && ok "$(docker compose version)" || miss "docker compose"
  docker info >/dev/null 2>&1 && ok "docker daemon answers" || miss "docker daemon" "Start Docker Desktop or Colima."
  local free_kb
  free_kb="$(df -k "$HOME" | awk 'NR==2 {print $4}')"
  [ "${free_kb:-0}" -ge 5242880 ] && ok "free disk $((free_kb / 1048576)) GB (need 5 GB)" || miss "free disk $((free_kb / 1048576)) GB (need 5 GB)"
  if [ -n "${SUPABASE_PROJECT_REF:-}" ]; then
    local code
    code="$(http_status "https://$SUPABASE_PROJECT_REF.supabase.co/auth/v1/health")"
    [ "$code" != 000 ] && ok "hosted Supabase reachable (HTTP $code)" || miss "hosted Supabase unreachable"
  else
    skip "SUPABASE_PROJECT_REF not set (WP-0.3 creates the project)"
  fi
  local code
  code="$(http_status https://pypi.org/simple/)"
  [ "$code" != 000 ] && ok "outbound HTTPS works" || miss "outbound HTTPS"
}

case "$SECTION" in
  all | apple | mozilla | cloudflare | homebox) ;;
  *) echo "usage: $0 [apple|mozilla|cloudflare|homebox|all]" >&2; exit 2 ;;
esac

identifiers
want apple && apple
want mozilla && mozilla
want cloudflare && cloudflare
want homebox && homebox

printf '\n%s item(s) missing.\n' "$MISSING"
[ "$MISSING" -eq 0 ]
