#!/usr/bin/env bash
# Path A: loads dist/ as a temporary add-on in a dedicated, persistent Firefox profile.
# Temporary add-ons are removed when Firefox quits, so this path cannot prove "survives a restart".
set -eu
cd "$(dirname "$0")"
source ../../scripts/lib-env.sh
load_env
pnpm run build
PROFILE="${S1_PROFILE:-$HOME/.saver-spikes/s1-profile}"
mkdir -p "$PROFILE"
exec ../../extension/node_modules/.bin/web-ext run \
  --source-dir dist \
  --firefox "${FIREFOX_BIN:-/Applications/Firefox.app/Contents/MacOS/firefox}" \
  --firefox-profile "$PROFILE" --keep-profile-changes --no-reload \
  --start-url "about:debugging#/runtime/this-firefox"
