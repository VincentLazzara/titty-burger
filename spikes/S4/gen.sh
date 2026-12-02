#!/usr/bin/env bash
# Generates S4.xcodeproj. Defaults let the project build for the simulator without an account.
set -eu
cd "$(dirname "$0")"
source ../../scripts/lib-env.sh
load_env
export BUNDLE_PREFIX="${BUNDLE_PREFIX:-com.saver}"
export APPLE_TEAM_ID="${APPLE_TEAM_ID:-}"
xcodegen generate --spec project.yml --quiet
echo "S4.xcodeproj generated: ios=$BUNDLE_PREFIX.ios mac=$BUNDLE_PREFIX.mac team=${APPLE_TEAM_ID:-none}"
