#!/usr/bin/env bash
# Path B, step 2: starts Firefox with the dedicated profile. Pass an .xpi path to install it.
# Quit with Cmd-Q and run this script again (without the argument) to test the restart.
set -eu
source "$(dirname "$0")/../../scripts/lib-env.sh"
load_env
PROFILE="${S1_PROFILE:-$HOME/.saver-spikes/s1-profile}"
mkdir -p "$PROFILE"
exec "${FIREFOX_BIN:-/Applications/Firefox.app/Contents/MacOS/firefox}" --profile "$PROFILE" --no-remote "$@"
