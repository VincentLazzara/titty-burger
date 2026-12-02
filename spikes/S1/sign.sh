#!/usr/bin/env bash
# Path B, step 1: builds dist/ and signs it on AMO with the unlisted channel.
# Needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET (web-ext reads both from the environment).
# AMO signs each version once. For a second signing run: S1_VERSION=0.0.2 ./sign.sh
set -eu
cd "$(dirname "$0")"
source ../../scripts/lib-env.sh
load_env
: "${WEB_EXT_API_KEY:?set in .env.local}" "${WEB_EXT_API_SECRET:?set in .env.local}"
export WEB_EXT_API_KEY WEB_EXT_API_SECRET
pnpm run build
../../extension/node_modules/.bin/web-ext sign --source-dir dist --artifacts-dir artifacts --channel unlisted
ls -l artifacts/*.xpi
