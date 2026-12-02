#!/usr/bin/env bash
# Builds S4Mac signed with the Developer ID Application certificate and the Developer ID profile,
# notarizes it and staples the ticket. Output: build/S4Mac.app. This is the WP-0.11 "signed Mac build by hand".
# Needs APPLE_TEAM_ID, BUNDLE_PREFIX and NOTARY_PROFILE in .env.local, and the profile named
# MAC_PROFILE_NAME (default "Saver Mac Developer ID") installed.
# SKIP_NOTARIZE=1 stops after signing.
set -eu
cd "$(dirname "$0")"
source ../../scripts/lib-env.sh
load_env
: "${APPLE_TEAM_ID:?set in .env.local}" "${BUNDLE_PREFIX:?set in .env.local}"
PROFILE_NAME="${MAC_PROFILE_NAME:-Saver Mac Developer ID}"
NOTARY="${NOTARY_PROFILE:-saver-notary}"
./gen.sh

rm -rf build && mkdir -p build
xcodebuild archive -quiet -project S4.xcodeproj -scheme S4Mac -configuration Release \
  -archivePath build/S4Mac.xcarchive -derivedDataPath build/dd \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="Developer ID Application" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  PROVISIONING_PROFILE_SPECIFIER="$PROFILE_NAME" S4_APS_ENVIRONMENT=production \
  ENABLE_HARDENED_RUNTIME=YES OTHER_CODE_SIGN_FLAGS=--timestamp

cat > build/ExportOptions.plist <<PLIST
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
xcodebuild -exportArchive -archivePath build/S4Mac.xcarchive -exportPath build -exportOptionsPlist build/ExportOptions.plist

echo "--- signature"
codesign --verify --deep --strict --verbose=2 build/S4Mac.app
codesign -d --entitlements - build/S4Mac.app 2>&1 | grep -A1 "aps-environment" || echo "NO aps-environment entitlement"
ls build/S4Mac.app/Contents/embedded.provisionprofile

[ "${SKIP_NOTARIZE:-0}" = 1 ] && exit 0
ditto -c -k --keepParent build/S4Mac.app build/S4Mac.zip
xcrun notarytool submit build/S4Mac.zip --keychain-profile "$NOTARY" --wait
xcrun stapler staple build/S4Mac.app
spctl -a -vv build/S4Mac.app
