# Start here

State on 2026-10-26: the clients sync through the hosted Supabase project. The full record of each work package is `docs/dev-plan/progress.md`; earlier release records are `docs/ops/release-2026-10-12.md`.

## What runs

| Item | Where | State |
| --- | --- | --- |
| Backend | Hosted Supabase project `fmarrpothngcfiymkvxx` (us-east-1, Postgres 17) | Migrations 0001-0020, Edge Functions `fetch-url` and `send-apns`. Google sign-in works. |
| Mac app 0.2.2, Release, ad hoc signed, hosted | `/Applications/Saver.app` on this Mac; the build is `build/hosted-mac/Saver.app` | Syncs with the hosted project. Not notarized. |
| Firefox extension 0.1.2, signed by Mozilla (unlisted), hosted | `dist/firefox/saver-0.1.2.xpi` | Syncs with the hosted project. |
| iPhone app | Simulator only | A real iPhone needs Apple signing (TestFlight), below. |
| Web library (Phase 10) | `web/`, local only (`pnpm --filter @saver/web dev`, http://localhost:5174) | Built and tested against the local stack (2026-10-29). Not hosted yet: needs migration 0021 on the hosted project, a Cloudflare Pages project and its redirect URL ("What needs you", step 5). |

Checked on the server 2026-10-26: two Macs ("Vinny's Macbook Pro", "App Maker 9000") and Firefox sync with the account `owner@example.com` (Google).

## Install on another Mac

1. Copy `Saver.app` (from `build/hosted-mac/` after a build, or from this Mac's `/Applications`) to `/Applications` on the other Mac.
2. The app is not notarized. Remove the quarantine flag once: `xattr -dr com.apple.quarantine /Applications/Saver.app`. A managed (work) Mac can refuse an app that is not notarized; the notarized build ("What needs you", step 1) removes this step.
3. Open Saver and sign in with Google. The library arrives from the server.

## Sign-in and the Keychain

- The Mac app keeps its session in the login Keychain and never shows a Keychain dialog.
- Each Keychain item is tagged with the app's code signature. A build reads only its own items.
- An app with a new signature opens with the banner "Your session expired. Your work stays on this Mac. Sign in again to sync it." This happens after each ad hoc rebuild and after a reinstall of a different build. Sign in once; work saved on the Mac in the meantime stays and syncs after the sign-in.
- A Developer ID build has the same signature in every version, so it keeps its sign-in across updates and reinstalls.
- Uninstall and reinstall: the local library (`~/Library/Application Support/Saver`) stays unless you delete it. Without it, the library downloads again after the sign-in.

## What needs you

1. **Go-ahead for Developer ID signing and notarization.** The Apple Developer team `5RZ27XQLB5` is in Xcode. Signing creates a Developer ID Application certificate and registers the app id `com.saver.mac` on that team. The result: a notarized app that opens on any Mac, and a sign-in that survives updates. With it, remove `SAVER_EMAIL_SIGN_IN` from the Release configurations in `apple/project.yml` (Google sign-in works on the hosted project). Steps: `docs/ops/signing-and-distribution.md`, `scripts/release-mac.sh`.
2. **Anthropic API key.** The Edge Functions `assistant-tag` and `assistant-research` (suggested attributes, research reports) are not deployed. They need the Edge secret `ANTHROPIC_API_KEY`. Sync does not need them.
3. **APNs key.** Pushes and reminders on the iPhone need the Edge secrets `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` (`docs/ops/supabase-setup.md`, section 5).
4. **Automation Mode, once,** for the Mac XCUITests: `sudo automationmodetool enable-automationmode-without-authentication`, then `make test-apple-mac-ui`.
5. **Host the web library (WP-10.8).** In this order: apply migration `0021_web_platform.sql` to the hosted project, create a Cloudflare Pages project, add its address with a trailing slash to the hosted Redirect URLs, then build and upload `web/dist`. Steps: `web/README.md`. Then run the checklist `WEB-01` to `WEB-08` (`docs/dev-plan/22-phase-10.md`) next to the Mac app.

## Build the Mac app for the hosted project

`.env.local` holds `SAVER_SUPABASE_URL` and `SAVER_SUPABASE_ANON_KEY` (the hosted values). An ad hoc Release build:

```
set -a; source .env.local; set +a
make apple-gen
cd apple && xcodebuild archive -project Saver.xcodeproj -scheme SaverMac -configuration Release \
  -archivePath ../build/hosted-mac/Saver.xcarchive -derivedDataPath /tmp/saver-dd/hosted-mac \
  MARKETING_VERSION=0.2.2 CURRENT_PROJECT_VERSION="$(date -u +%Y%m%d%H%M)" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- ENABLE_HARDENED_RUNTIME=YES \
  SAVER_SUPABASE_URL="$SAVER_SUPABASE_URL" SAVER_SUPABASE_ANON_KEY="$SAVER_SUPABASE_ANON_KEY"
cd .. && ditto --norsrc --noextattr build/hosted-mac/Saver.xcarchive/Products/Applications/Saver.app build/hosted-mac/Saver.app
codesign --verify --deep --strict build/hosted-mac/Saver.app
```

Copy with `ditto --norsrc --noextattr`: the repository is under `~/Desktop`, and a plain copy carries extended attributes that make `codesign --verify` fail. The notarized build is `scripts/release-mac.sh` (needs step 1).

## Local development

The Debug app, the tests and the drivers use the local stack, not the hosted project.

1. `make dev` sets up the tools and starts the stack (Docker or Colima). If `colima` is stopped, `colima start` first. `supabase status` prints `http://127.0.0.1:54321`.
2. `make test` runs every suite; `make test-apple` and `make test-apple-mac` run the Apple ones. The table of suites is in `AGENTS.md`.
3. Open `apple/Saver.xcworkspace` and run the `SaverMac` scheme (Debug, local stack). Sign in with `dev@example.com` and `SAVER_USER_PASSWORD` from `.env.local` (the local stack has no Google client).
