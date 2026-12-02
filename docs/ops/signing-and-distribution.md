# Signing and distribution bootstrap (WP-0.11)

Human-run. Every account, identifier and credential the builds need. The agent wrote this document and the scripts. You do the steps in the Apple, Mozilla and Cloudflare consoles.

Rules:

- Do the steps in order. Each step has a **Check**.
- Write identifiers (not secrets) in the table in section 1 and in `.env.local`. Never write a secret value in this file or in the repository.
- `.env.local` is git-ignored. Start it with `cp scripts/ops.env.example .env.local`. Key files stay outside the repository in `~/.saver-secrets/` (`mkdir -p ~/.saver-secrets && chmod 700 ~/.saver-secrets`).
- After each part, run `scripts/check-signing.sh <part>` (`apple`, `mozilla`, `cloudflare`, `homebox`). It is read-only.
- Console screens change. When a label differs from this text, keep the intent.

Costs: Apple Developer Program $99 per year. Cloudflare R2 needs a payment method on the account; the free tier covers this use. AMO is free.

## 1. Identifiers

Fill the last column before step 1. Changing any row after the first build is expensive. Send the filled table to the orchestrator so that `apple/project.yml` (`bundleIdPrefix`) and the extension manifest use the same values.

| Name | Proposed value | Your value | Cost to change later |
| --- | --- | --- | --- |
| Bundle prefix | `com.saver` (placeholder in `apple/project.yml`) | | High: the App Store Connect record, App IDs, App Group and Keychain group all derive from it. A bundle id cannot be changed after the app record exists. |
| Team ID | read in step 1 | | None; it is given. |
| Mac app bundle id | `<prefix>.mac` | | As the prefix. |
| iPhone app bundle id | `<prefix>.ios` | | As the prefix. |
| Share extension bundle id | `<prefix>.ios.share` (must start with the iPhone app id) | | As the prefix. |
| App Group | `group.<prefix>` (iPhone app and share extension only) | | High: the on-disk database path depends on it. |
| Keychain access group | `<TeamID>.<prefix>.shared`; in entitlements `$(AppIdentifierPrefix)<prefix>.shared` | | High: stored sessions move with it. |
| Firefox `gecko.id` | `saver@<domain you own or control>` | `{879cb5d3-eeb6-4d69-a963-8e989dd6ac4e}` (a UUID; no domain is owned; chosen 2026-10-12; in `extension/manifest.json`) | Very high: it changes the Google redirect URL, breaks the update channel and the add-on identity on AMO. |
| Firefox redirect URL | `https://<sha1 hex of gecko.id>.extensions.allizom.org/` (Spike S1 confirms) | `https://9bd6ea29b335463d1e7448eaf909139b021ba750.extensions.allizom.org/` (SHA-1 of the braced id; confirm with `identity.getRedirectURL()`) | Follows `gecko.id`. |
| Cloudflare account ID | read in step 25 | | None. |
| Pages project and URL | `saver-ext`, `https://saver-ext.pages.dev` | | High: it is the extension `update_url`. |
| Extension `update_url` | `<Pages URL>/updates.json` | none yet (2026-10-12): the manifest has no `update_url`; the XPI is installed by file | As the Pages URL. |
| R2 buckets | `saver-mirror`, `saver-mirror-deleted` | | Low. |
| APNs key ID | read in step 6 | | None. |
| `notarytool` profile name | `saver-notary` | | Low. |
| App Store Connect app name | unique on the App Store; "Saver" is probably taken | | Low. The home-screen name can differ. |
| Hosted Supabase project ref | WP-0.3 creates it | | None. |

Bundle ids are unique across all Apple developers. If the portal says `<prefix>.ios` is taken, change the prefix now, in all rows.

## 2. Apple

The Account Holder role is needed for the Developer ID steps (9 and 14).

### Team

1. **Confirm the paid membership.** Open <https://developer.apple.com/account> and go to Membership details. Check that the program is "Apple Developer Program" and not a free Personal Team. If you are not enrolled, enroll at <https://developer.apple.com/programs/enroll/> ($99 per year; it can take up to 2 days). Free Personal Teams cannot use push, Developer ID or TestFlight. The "Apple Development" certificate already on this Mac does not prove a paid team.
   **Check:** Membership details show your Team ID and an expiry date. Write the Team ID in `.env.local` as `APPLE_TEAM_ID` and in the table.
2. **Sign Xcode in.** Xcode > Settings > Accounts > add your Apple ID. Select the team.
   **Check:** the team lists "Admin" or "Account Holder".

### Identifiers

3. **Register the App Group.** Certificates, Identifiers & Profiles > Identifiers > + > App Groups. Description "Saver", identifier `group.<prefix>`.
4. **Register three App IDs** (Identifiers > + > App IDs > App; Bundle ID type Explicit):
   - `<prefix>.mac`: capability Push Notifications.
   - `<prefix>.ios`: capabilities Push Notifications and App Groups. Press Configure next to App Groups and select `group.<prefix>`.
   - `<prefix>.ios.share`: capability App Groups, same group.
   **Check:** the three App IDs appear in the list. Mac and iPhone have different ids on purpose.
5. **Keychain access group.** There is no portal step. The group is an entitlement (`keychain-access-groups`) with the value `$(AppIdentifierPrefix)<prefix>.shared` in the iPhone app and the share extension. The share extension reads the session from it and never refreshes it. The Mac app is not sandboxed and needs no App Group and no shared Keychain group.

### Keys and certificates

6. **Create the APNs key.** Keys > + . Name "Saver APNs". Enable "Apple Push Notifications service (APNs)", then Configure. Environment: "Sandbox & Production". Key restriction: "Team Scoped (All Topics)". Register. **Download `AuthKey_<KEYID>.p8` now; Apple gives it once.** One key serves all three apps and both environments. A team can hold two APNs keys.
7. **Store the key.** Move the file to `~/.saver-secrets/` and run `chmod 600` on it. Put a copy in your password manager. Write the Key ID in `.env.local` as `APNS_KEY_ID` and the absolute path as `APNS_KEY_PATH`.
8. **Check the key against APNs** (no device needed):

   ```
   scripts/apns_jwt.py probe --env sandbox --topic <prefix>.ios
   scripts/apns_jwt.py probe --env production --topic <prefix>.ios
   ```

   **Check:** both print `HTTP 400 BadDeviceToken` and "OK". `403 InvalidProviderToken` means the key id, team id or file do not match.
9. **Create the Developer ID Application certificate.** Open Keychain Access > Certificate Assistant > Request a Certificate From a Certificate Authority. Enter your email and the name "Saver Developer ID". Select "Saved to disk". In the portal go to Certificates > + > Developer ID Application (G2 Sub-CA) and upload the request. Download the `.cer` and double-click it. Do this on the Mac that made the request, because the private key stays there.
   **Check:** `security find-identity -v -p codesigning | grep "Developer ID Application"` prints one line with your Team ID.
10. **Back up the certificate.** In Keychain Access, right-click the Developer ID identity (certificate with its key) > Export > `.p12` with a strong password. Put the file and the password in the password manager. A second build machine or CI needs them (WP-5.2).
11. **Apple Distribution certificate (TestFlight).** In Xcode > Settings > Accounts > Manage Certificates, add "Apple Distribution" if it is not listed. Xcode can also create it at the first upload. Cloud-managed certificates do not show in `security find-identity`; the script treats this as optional.
12. **Connect the iPhone.** Cable, unlock, tap Trust. On the iPhone: Settings > Privacy & Security > Developer Mode > On (it restarts the phone). In Xcode, Window > Devices and Simulators must show the phone as ready. Xcode registers the device with the team on the first build that uses automatic signing.

### Profiles

13. **iPhone development profiles.** Use Xcode automatic signing (Signing & Capabilities > Automatically manage signing, your team) for the iPhone app and the share extension. Xcode creates the profiles with Push and App Groups. The spike projects `spikes/S3` and `spikes/S4` do this on the first device build.
   **Check:** `scripts/check-signing.sh apple` lists profiles for `<prefix>.ios` and `<prefix>.ios.share`.
14. **Mac Developer ID profile with APNs.** Profiles > + > Distribution > Developer ID. App ID `<prefix>.mac`, certificate: the Developer ID Application certificate from step 9. Name "Saver Mac Developer ID". Generate and download the `.provisionprofile`. Keep it in `~/.saver-secrets/` and double-click it to install. Write its expiry date down. If "Developer ID" is not offered, the App ID has no capability that needs a profile: check that Push Notifications is on for `<prefix>.mac` (step 4). The build embeds this profile as `Contents/embedded.provisionprofile`, and the app needs `com.apple.developer.aps-environment = production` in its entitlements. A development build uses `development`. Spike S4 shows whether macOS accepts this combination.
   **Check:** the script prints the Mac profile as `aps=production, devices=0`.

### Notarization

15. **Create an app-specific password.** <https://account.apple.com> > Sign-In and Security > App-Specific Passwords > name "saver-notary". Copy it once.
16. **Store the notarization profile in the Keychain:**

    ```
    xcrun notarytool store-credentials saver-notary --apple-id <your Apple ID> --team-id <TEAMID>
    ```

    The command asks for the password; paste the app-specific password. **Check:** `xcrun notarytool history --keychain-profile saver-notary` prints a list (it can be empty).

### TestFlight

17. **Create the app record.** <https://appstoreconnect.apple.com> > Apps > + > New App. Platform iOS. Name: a name nobody else uses on the App Store. Language English (U.S.). Bundle ID `<prefix>.ios`. SKU `saver-ios`. User Access: Full Access. The share extension has no record. The Mac app has no record (Developer ID distribution).
18. **Add yourself as an internal tester.** TestFlight tab > Internal Testing > + > new group "Me" > add your Apple ID. Internal builds skip Beta App Review. Accept the invitation email if one arrives. Install the TestFlight app on the iPhone.
19. **Produce one TestFlight build by hand.** Use the Spike S4 iPhone app, which uses the real bundle id (`spikes/S4/README.md`). In Xcode: Product > Archive > Distribute App > App Store Connect > Upload. Use version `0.0.1`, build `1`. The real app starts at `0.1.0`, so build numbers stay ahead. Wait for processing (5 to 30 minutes), then install from TestFlight.
    **Check:** the build shows in TestFlight on the iPhone and opens.
    Builds expire after 90 days (WP-5.2 re-uploads every 80 days). A TestFlight build uses the production APNs environment. A development build uses sandbox.
20. **Produce one signed and notarized Mac build by hand.** Use the Spike S4 Mac app: run `spikes/S4/build-mac.sh` (it archives, signs with the Developer ID certificate and the profile, notarizes and staples).
    **Check:** `spctl -a -vv spikes/S4/build/S4Mac.app` prints `accepted` and `source=Notarized Developer ID`.

## 3. Mozilla

21. **Account.** Sign in at <https://addons.mozilla.org/developers/> with a Firefox account and accept the Developer Agreement when it asks.
22. **Choose the `gecko.id`** (section 1). It is permanent and lives in `extension/manifest.json` (`browser_specific_settings.gecko.id`); release builds take it from there (`GECKO_ID` in `.env.local` is not read). Dev builds use `saver-dev@saver.invalid`, so a dev build and the signed XPI can be installed side by side. Chosen 2026-10-12: `{879cb5d3-eeb6-4d69-a963-8e989dd6ac4e}`.
23. **Create API credentials.** Developer Hub > Tools > Manage API Keys > Generate new credentials. Write "JWT issuer" in `.env.local` as `WEB_EXT_API_KEY` and "JWT secret" as `WEB_EXT_API_SECRET` (web-ext reads these names).
    **Check:** `scripts/check-signing.sh mozilla` prints `AMO accepts the API key`.
24. **Produce one signed XPI by hand.** Spike S1 does it: `spikes/S1/sign.sh` signs the spike with the unlisted channel and version `0.0.1`. The first signing claims the `gecko.id` for your account. AMO signs each version once. The real extension must start above `0.0.1`.
    **Check:** `spikes/S1/artifacts/*.xpi` exists and Firefox installs it without a warning about an unsigned add-on.

## 4. Cloudflare

25. **Account ID.** Open <https://dash.cloudflare.com>. The Account ID is on the right side of the Workers & Pages overview, and in the dashboard URL. Write it in `.env.local` as `CLOUDFLARE_ACCOUNT_ID`.
26. **Create the Pages deploy token.** My Profile > API Tokens > Create Token > Create Custom Token. Permission: Account > Cloudflare Pages > Edit. Account resources: your account. Write the value in `.env.local` as `CLOUDFLARE_API_TOKEN`.
27. **Create the Pages project and deploy the placeholder:**

    ```
    scripts/pages-deploy.sh
    ```

    It creates the project named by `PAGES_PROJECT` (default `saver-ext`) and deploys `scripts/pages-site/` (an index page and an empty `updates.json`). If Cloudflare says the name is taken, set another name in `.env.local` and run it again; then update the table.
    **Check:** `curl -s $PAGES_URL/updates.json` prints `{"addons": {}}`.
28. **Enable R2 and create the buckets.** R2 Object Storage > Purchase R2 (a payment method is required) > Create bucket `saver-mirror` and `saver-mirror-deleted` (Standard class, nearest location).
29. **Add the 30-day rule.** Bucket `saver-mirror-deleted` > Settings > Object lifecycle rules > Add rule: name `expire-30d`, no prefix, delete objects 30 days after they were uploaded.
30. **Create the R2 S3 token.** R2 > Manage API Tokens > Create Account API token. Permission "Object Read & Write". Bucket scope: both buckets. Copy the Access Key ID and Secret Access Key once. Write them in `.env.local` as `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The S3 endpoint is `https://<account id>.r2.cloudflarestorage.com`.
    **Check:** `scripts/check-signing.sh cloudflare` prints `ok` for the token, the Pages project, `updates.json` and both buckets.

## 5. Home box

31. **Choose the machine.** It stays on, runs Docker with Compose v2, has about 5 GB free disk, and has outbound internet. It needs no inbound ports. A Mac that sleeps does not fit.
32. **Check it.** Copy this repository (or only `scripts/` and `.env.local`) to the machine and run `scripts/check-signing.sh homebox`.
    On the development Mac used by the agent, `docker compose` is missing: Docker 29.8.2 is installed, but there is no Compose plugin (Homebrew installs fail on that machine). If that Mac is the home box, download the latest `docker-compose-darwin-aarch64` file from the Docker Compose releases page on GitHub, save it as `~/.docker/cli-plugins/docker-compose` and run `chmod +x` on it.
33. **Prepare the worker environment file.** The worker (WP-0.7) reads `SUPABASE_URL`, `SERVICE_ROLE_KEY`, `QUEUES` and `CONCURRENCY` from it. The nightly mirror (WP-0.7 maintenance job) also needs the R2 values and the Supabase Storage S3 credentials. Create it now with the right mode and fill it after WP-0.3:

    ```
    mkdir -p ~/saver-worker && install -m 600 /dev/null ~/saver-worker/worker.env
    ```

## 6. Place the secrets

34. **Create the GitHub repository** (none exists yet; WP-0.1 CI evidence waits for it). Create a private repository, then:

    ```
    git remote add origin git@github.com:<you>/<repo>.git
    git push -u origin main
    ```

    **Check:** the CI workflow starts. This also unblocks the `ci:*` evidence of WP-0.1.
35. **Add GitHub Actions secrets** (Settings > Secrets and variables > Actions > New repository secret). Names in the table below. WP-5.2 uses most of them, so you can add them when WP-5.2 starts. Encode files with `base64 -i <file> | pbcopy`.
36. **Add Supabase secrets** after WP-0.3 creates the hosted project:

    ```
    supabase link --project-ref <ref>
    umask 077; f="$(mktemp)"
    printf 'APNS_KEY_ID=%s\nAPNS_TEAM_ID=%s\nAPNS_PRIVATE_KEY="%s"\n' "$APNS_KEY_ID" "$APPLE_TEAM_ID" "$(cat "$APNS_KEY_PATH")" > "$f"
    supabase secrets set --env-file "$f"; rm -f "$f"
    supabase secrets list
    ```

    Use an env file, not command-line arguments, so the key does not show in `ps`. WP-0.10 can rename the secrets; update the table when it does.
37. **Run the whole check:** `scripts/check-signing.sh`. Everything on the development Mac must print `ok` (the `homebox` part runs on the home box).

### Where each secret lives

Names only. No values.

| Secret | Created in | Lives in | Name |
| --- | --- | --- | --- |
| APNs key (`.p8`) | Apple portal, step 6 | Password manager; `~/.saver-secrets/` (mode 600); Supabase Edge Function secret. Not in GitHub. | `APNS_PRIVATE_KEY` (Supabase), `APNS_KEY_PATH` (local file path) |
| APNs key id, team id | Apple portal | Supabase Edge Function secrets; `.env.local` | `APNS_KEY_ID`, `APNS_TEAM_ID` / `APPLE_TEAM_ID` |
| `send-apns` shared secret | WP-0.3 | Supabase Vault and an Edge Function secret with the same value (`docs/ops/supabase-setup.md`, section 5) | `send_apns_secret` (Vault), `SEND_APNS_SECRET` |
| Developer ID certificate (`.p12`) and password | Step 10 | Password manager; GitHub Actions for WP-5.2 | `MAC_DEVID_P12_BASE64`, `MAC_DEVID_P12_PASSWORD` |
| Mac Developer ID profile | Step 14 | `~/.saver-secrets/`; GitHub Actions for WP-5.2 | `MAC_PROFILE_BASE64` |
| Notarization credentials | Step 15 | Keychain profile `saver-notary` (local); GitHub Actions for WP-5.2 | `NOTARY_APPLE_ID`, `NOTARY_TEAM_ID`, `NOTARY_PASSWORD` |
| App Store Connect API key (optional, for scripted TestFlight upload in WP-5.2) | App Store Connect > Users and Access > Integrations | Password manager; GitHub Actions | `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64` |
| AMO API key and secret | Step 23 | `.env.local`; GitHub Actions | `WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET` |
| Cloudflare Pages token, account id | Steps 25 and 26 | `.env.local`; GitHub Actions | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| R2 S3 token | Step 30 | `.env.local`; home-box environment file (mirror job) | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| Supabase service-role key | WP-0.3 | Home-box environment file only. Never in GitHub or the repository. | `SERVICE_ROLE_KEY` |
| Supabase Storage S3 access key | WP-0.3 (Storage > S3 connection) | Home-box environment file (mirror source) | defined in WP-0.7 |
| Supabase anon key, project URL | WP-0.3 | Not secret; `.env.local` for spikes | `S1_SUPABASE_URL`, `S1_SUPABASE_ANON_KEY` |
| Google OAuth client id and secret | WP-0.3 | Supabase Auth provider settings; password manager (`docs/ops/supabase-setup.md`) | set in WP-0.3 |

WP-5.2 says the AMO secret and the APNs key "live only in CI secrets". This document puts the APNs key in Supabase secrets, where `send-apns` needs it. No CI job sends push, so GitHub does not get it.

## 7. Sign-off

| Item | Result |
| --- | --- |
| Identifier table filled and sent to the orchestrator | |
| `scripts/check-signing.sh` prints no MISSING (date, machine) | |
| Signed and notarized Mac build opened (step 20): date, macOS version | |
| TestFlight build installed on the iPhone (step 19): date, iOS version | |
| Signed XPI installed in Firefox (step 24): date, Firefox version | |
| GitHub secrets added (step 35) and Supabase secrets set (step 36): date | |

WP-0.11 is done when this table is complete.
