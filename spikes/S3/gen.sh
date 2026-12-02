#!/usr/bin/env bash
# Generates S3.xcodeproj. Defaults let the project build for the simulator without an account.
set -eu
cd "$(dirname "$0")"
source ../../scripts/lib-env.sh
load_env
export BUNDLE_PREFIX="${BUNDLE_PREFIX:-com.saver}"
export APPLE_TEAM_ID="${APPLE_TEAM_ID:-}"
xcodegen generate --spec project.yml --quiet
echo "S3.xcodeproj generated: app=$BUNDLE_PREFIX.ios share=$BUNDLE_PREFIX.ios.share group=group.$BUNDLE_PREFIX team=${APPLE_TEAM_ID:-none}"
