#!/usr/bin/env bash
# Sourced by scripts/release-*.sh (WP-5.2). Shared helpers: version, build number, hosted values, project checks.
source "$(dirname "${BASH_SOURCE[0]}")/lib-env.sh"
load_env

APPLE_DIR="$ROOT/apple"
OUT_DIR="${RELEASE_OUT:-$ROOT/build/release}"
DD_DIR="${RELEASE_DERIVED_DATA:-/tmp/saver-dd/release}"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
step() { printf '\n== %s ==\n' "$*"; }

# MARKETING_VERSION of a target in apple/project.yml (first match after the target name).
project_version() {
  awk -v t="  $1:" '$0 == t {on=1} on && /MARKETING_VERSION:/ {gsub(/"/, "", $2); print $2; exit}' "$APPLE_DIR/project.yml"
}

# Build number: a UTC timestamp, so it always rises. RELEASE_BUILD overrides it.
build_number() { printf '%s' "${RELEASE_BUILD:-$(date -u +%Y%m%d%H%M)}"; }

require_vars() {
  local name missing=()
  for name in "$@"; do [ -n "${!name:-}" ] || missing+=("$name"); done
  [ ${#missing[@]} -eq 0 ] || die "missing in the environment or .env.local: ${missing[*]}"
}

# The apps are built with the prefix in apple/project.yml. A release with another prefix would
# sign with the wrong App IDs, so stop instead of guessing.
require_prefix_match() {
  local have
  have="$(awk '/bundleIdPrefix:/ {print $2; exit}' "$APPLE_DIR/project.yml")"
  [ "$have" = "$BUNDLE_PREFIX" ] ||
    die "BUNDLE_PREFIX=$BUNDLE_PREFIX but apple/project.yml has bundleIdPrefix $have. Update project.yml (bundle ids, SAVER_APP_GROUP, SAVER_KEYCHAIN_GROUP_SUFFIX) first."
}

# Hosted Supabase values (public). A release build with the local stack URL would ship a broken app.
require_hosted_backend() {
  require_vars SAVER_SUPABASE_URL SAVER_SUPABASE_ANON_KEY
  case "$SAVER_SUPABASE_URL" in
    *127.0.0.1* | *localhost*) die "SAVER_SUPABASE_URL points at the local stack" ;;
  esac
}

generate_project() { (cd "$ROOT" && make apple-gen >/dev/null); }
