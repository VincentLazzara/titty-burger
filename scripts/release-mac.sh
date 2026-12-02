#!/usr/bin/env bash
# Mac release: archive, Developer ID signature (hardened runtime, timestamp), DMG, notarization, stapling.
#
#   scripts/release-mac.sh [--dry-run] [--version X.Y.Z]
#
# Output: build/release/Saver-<version>.dmg (and the exported Saver.app).
# --dry-run: archives with an ad hoc signature and builds the DMG, then stops before signing with the
#   certificate, notarization and any upload. It needs no credentials and no hosted values.
# Needs in .env.local (non-dry run): BUNDLE_PREFIX APPLE_TEAM_ID SAVER_SUPABASE_URL SAVER_SUPABASE_ANON_KEY,
#   the Developer ID Application certificate and the profile named MAC_PROFILE_NAME (default
#   "Saver Mac Developer ID") on this Mac, and the notarytool keychain profile NOTARY_PROFILE
#   (default saver-notary). On CI, scripts/ci-import-signing.sh creates them from secrets.
# Steps are in docs/ops/release-runbook.md.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/release-lib.sh"

DRY=0 VERSION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --version) VERSION="${2:?--version needs a value}"; shift ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
VERSION="${VERSION:-$(project_version SaverMac)}"
BUILD="$(build_number)"
PROFILE_NAME="${MAC_PROFILE_NAME:-Saver Mac Developer ID}"
NOTARY="${NOTARY_PROFILE:-saver-notary}"

if [ "$DRY" = 0 ]; then
  require_vars BUNDLE_PREFIX APPLE_TEAM_ID
  require_hosted_backend
  require_prefix_match
  security find-identity -v -p codesigning | grep -q "Developer ID Application" ||
    die "no Developer ID Application certificate in the keychain (docs/ops/signing-and-distribution.md, step 9)"
fi

step "Saver $VERSION ($BUILD)$([ "$DRY" = 1 ] && echo " [dry run: ad hoc signature]")"
rm -rf "$OUT_DIR/mac" && mkdir -p "$OUT_DIR/mac"
generate_project

ARCHIVE="$OUT_DIR/mac/Saver.xcarchive"
COMMON=(MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD")
if [ "$DRY" = 1 ]; then
  SIGN=(CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- ENABLE_HARDENED_RUNTIME=YES)
else
  SIGN=(CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="Developer ID Application" DEVELOPMENT_TEAM="$APPLE_TEAM_ID"
    PROVISIONING_PROFILE_SPECIFIER="$PROFILE_NAME" CODE_SIGN_ENTITLEMENTS=SaverMac/Push/SaverMac.entitlements
    ENABLE_HARDENED_RUNTIME=YES OTHER_CODE_SIGN_FLAGS=--timestamp
    SAVER_SUPABASE_URL="$SAVER_SUPABASE_URL" SAVER_SUPABASE_ANON_KEY="$SAVER_SUPABASE_ANON_KEY"
    SAVER_APNS_ENV=production)
fi

step "Archive"
(cd "$APPLE_DIR" && xcodebuild archive -quiet -project Saver.xcodeproj -scheme SaverMac -configuration Release \
  -archivePath "$ARCHIVE" -derivedDataPath "$DD_DIR/mac" "${COMMON[@]}" "${SIGN[@]}")

APP="$OUT_DIR/mac/Saver.app"
if [ "$DRY" = 1 ]; then
  ditto "$ARCHIVE/Products/Applications/Saver.app" "$APP"
else
  step "Export (Developer ID)"
  cat >"$OUT_DIR/mac/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>developer-id</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Developer ID Application</string>
  <key>provisioningProfiles</key><dict><key>$BUNDLE_PREFIX.mac</key><string>$PROFILE_NAME</string></dict>
</dict></plist>
PLIST
  xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$OUT_DIR/mac" \
    -exportOptionsPlist "$OUT_DIR/mac/ExportOptions.plist"
fi

step "Verify the app"
codesign --verify --deep --strict --verbose=2 "$APP"
if [ "$DRY" = 0 ]; then
  codesign -d --entitlements - "$APP" 2>&1 | grep -A1 aps-environment | grep -q production ||
    die "the app has no aps-environment=production entitlement"
  [ -f "$APP/Contents/embedded.provisionprofile" ] || die "the app has no embedded provisioning profile"
  codesign -dvv "$APP" 2>&1 | grep -q 'flags=.*runtime' || die "hardened runtime is off"
fi

step "DMG"
DMG="$OUT_DIR/mac/Saver-$VERSION.dmg"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
ditto "$APP" "$STAGE/Saver.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "Saver $VERSION" -srcfolder "$STAGE" -format UDZO -ov "$DMG"

if [ "$DRY" = 1 ]; then
  hdiutil verify -quiet "$DMG"
  echo "dry run: $DMG built (ad hoc). Stopped before signing the DMG, notarization and upload."
  exit 0
fi

step "Sign the DMG"
codesign --force --sign "Developer ID Application" --timestamp "$DMG"
step "Notarize (waits for Apple)"
xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY" --wait
step "Staple"
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"
spctl -a -t open --context context:primary-signature -vv "$DMG"
shasum -a 256 "$DMG" | tee "$DMG.sha256"
echo "release ready: $DMG"
echo "publish: gh release create v$VERSION '$DMG' '$DMG.sha256' --title 'Saver $VERSION' (or copy it where you host downloads)"
