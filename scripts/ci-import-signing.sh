#!/usr/bin/env bash
# CI only (macOS runner): turns release secrets into a keychain, a profile, notary credentials and a key file.
# Reads from the environment (GitHub Actions secrets, docs/ops/release-runbook.md): MAC_DEVID_P12_BASE64,
# MAC_DEVID_P12_PASSWORD, MAC_PROFILE_BASE64, NOTARY_APPLE_ID, NOTARY_TEAM_ID, NOTARY_PASSWORD,
# ASC_KEY_P8_BASE64 and ASC_KEY_ID (the last two for the iPhone upload). Skips a group whose secrets are unset.
# Writes ASC_KEY_PATH to $GITHUB_ENV when it is set up. Never prints a secret.
set -euo pipefail
RUNNER_TMP="${RUNNER_TEMP:-$(mktemp -d)}"
KEYCHAIN="$RUNNER_TMP/release.keychain-db"
KEYCHAIN_PASSWORD="$(openssl rand -hex 16)"

if [ -n "${MAC_DEVID_P12_BASE64:-}" ]; then
  echo "$MAC_DEVID_P12_BASE64" | base64 --decode >"$RUNNER_TMP/devid.p12"
  security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
  security set-keychain-settings -lut 21600 "$KEYCHAIN"
  security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
  security import "$RUNNER_TMP/devid.p12" -k "$KEYCHAIN" -P "$MAC_DEVID_P12_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
  security set-key-partition-list -S apple-tool:,apple: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
  security list-keychains -d user -s "$KEYCHAIN" $(security list-keychains -d user | tr -d '"')
  rm -f "$RUNNER_TMP/devid.p12"
fi
if [ -n "${MAC_PROFILE_BASE64:-}" ]; then
  dir="$HOME/Library/MobileDevice/Provisioning Profiles"
  mkdir -p "$dir"
  echo "$MAC_PROFILE_BASE64" | base64 --decode >"$dir/saver-mac.provisionprofile"
fi
if [ -n "${NOTARY_APPLE_ID:-}" ]; then
  xcrun notarytool store-credentials "${NOTARY_PROFILE:-saver-notary}" --apple-id "$NOTARY_APPLE_ID" \
    --team-id "$NOTARY_TEAM_ID" --password "$NOTARY_PASSWORD" --keychain "$KEYCHAIN"
fi
if [ -n "${ASC_KEY_P8_BASE64:-}" ]; then
  echo "$ASC_KEY_P8_BASE64" | base64 --decode >"$RUNNER_TMP/AuthKey_${ASC_KEY_ID}.p8"
  chmod 600 "$RUNNER_TMP/AuthKey_${ASC_KEY_ID}.p8"
  [ -z "${GITHUB_ENV:-}" ] || echo "ASC_KEY_PATH=$RUNNER_TMP/AuthKey_${ASC_KEY_ID}.p8" >>"$GITHUB_ENV"
fi
echo "signing assets ready"
