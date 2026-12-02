# Release runbook (WP-5.2)

Every release pipeline, where its secrets live, and how to migrate and roll back. The scripts do the work; this page says what you need and what to run. Identifier and account setup is in `docs/ops/signing-and-distribution.md` (WP-0.11). Do that first.

## What you need

| Pipeline | Needs | Already done? |
| --- | --- | --- |
| Mac | Developer ID Application certificate, Mac Developer ID profile, notarytool profile `saver-notary` (steps 9, 14, 16) | Apple Developer Program is set up. Certificate, profile and notary password: not yet |
| iPhone | App Store Connect app record, internal tester, Apple Distribution (Xcode) (steps 11, 17, 18); optional API key for CI | Not yet |
| Extension | AMO API key and secret (step 23), Cloudflare Pages project (step 27) | Not yet |
| Worker | Docker with Compose v2 on the home box, `worker/.env` | Not yet |
| Database | Hosted Supabase project (WP-0.3), `supabase link` | Not yet |
| All | `BUNDLE_PREFIX` in `.env.local` equal to `bundleIdPrefix` in `apple/project.yml` (the scripts stop if not); hosted `SAVER_SUPABASE_URL` and `SAVER_SUPABASE_ANON_KEY` | Not yet |

**What AMO is.** AMO is addons.mozilla.org, the Mozilla add-on site. Firefox installs only signed add-ons. Mozilla signs the extension for you through the AMO API. You use the `unlisted` channel: AMO signs the file and returns an XPI, you host the XPI yourself (Cloudflare Pages), and nothing is published in the AMO store or reviewed by a person. It is free. You need a Firefox account, and an API key and secret from AMO (Developer Hub > Tools > Manage API Keys). The first signing claims the `gecko.id` for your account. Each version number can be signed once.

## Dry run (no credentials)

```
make release-dry-run
```

Runs the extension, Mac and iPhone pipelines up to the point before upload. The Mac build is ad hoc signed and the iPhone archive is unsigned. Output goes to `build/release/` and `extension/web-ext-artifacts/`. CI runs the same target in `.github/workflows/release.yml` (job `ci:release-dry-run`).

## Secrets

Names only. Where each one is created is in the table in `docs/ops/signing-and-distribution.md`, section 6. GitHub Actions secrets go in the repository environment `release`; non-secret identifiers go in repository variables.

| Name | Used by | GitHub place |
| --- | --- | --- |
| `MAC_DEVID_P12_BASE64`, `MAC_DEVID_P12_PASSWORD`, `MAC_PROFILE_BASE64` | Mac | secret |
| `NOTARY_APPLE_ID`, `NOTARY_TEAM_ID`, `NOTARY_PASSWORD` | Mac | secret |
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64` | iPhone | secret |
| `WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET` | Extension | secret |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Extension | secret |
| `BUNDLE_PREFIX`, `APPLE_TEAM_ID`, `GECKO_ID`, `PAGES_URL`, `PAGES_PROJECT`, `SAVER_SUPABASE_URL`, `SAVER_SUPABASE_ANON_KEY` | all | variable (not secret) |
| `SERVICE_ROLE_KEY`, `HEALTHCHECK_URL`, R2 and Storage S3 keys | Worker | `worker/.env` on the home box only |
| APNs key (`.p8`) | `send-apns` | Supabase secrets only; not in GitHub (see 0.11) |

Local runs read the same names from `.env.local`.

## Mac: signed, notarized DMG

```
scripts/release-mac.sh --version 0.1.0
```

Steps: `make apple-gen`; `xcodebuild archive` (Manual signing, Developer ID, hardened runtime, timestamp, the push entitlement `aps-environment=production`, the profile); export with `method developer-id`; checks (signature, entitlement, profile, hardened runtime); DMG with an Applications link; sign the DMG; `notarytool submit --wait`; `stapler staple` and `validate`; `spctl` check; SHA-256 file. Output: `build/release/mac/Saver-<version>.dmg`.

Check: `spctl -a -t open --context context:primary-signature -vv <dmg>` prints `accepted` and `Notarized Developer ID`. Open the app from the mounted DMG on another Mac if you can. Publish the DMG where you host downloads (a GitHub Release works). Then run the checklist in `apple/SaverMac/Push/README.md` once (push with the Developer ID profile).

If notarization is rejected: `xcrun notarytool log <submission id> --keychain-profile saver-notary`.

## iPhone: TestFlight internal testing

```
scripts/release-ios.sh --version 0.1.0
```

The script archives with automatic signing, then runs `xcodebuild -exportArchive` with `destination upload`, which signs and uploads in one step. The build number is a UTC timestamp, so it always rises. Without an Xcode account on the machine, set `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH` (App Store Connect > Users and Access > Integrations; role App Manager).

Internal testers get the build after processing (5 to 30 minutes) with no Beta App Review. **A build expires 90 days after upload.** The workflow `.github/workflows/release.yml` uploads a new build on the 1st of every second month (gap at most 62 days; cron cannot express 80 days). It uses the version in `apple/project.yml`. Check the upload date in TestFlight after you set the secrets. If you do not use GitHub Actions, run the script yourself at least every 80 days.

## Extension: signed XPI on Cloudflare Pages

```
pnpm --filter @saver/extension run release --version 0.1.1
```

Runs `scripts/sign.ts` (release build with the `gecko.id` of `extension/manifest.json` and `SAVER_SUPABASE_URL` and `SAVER_SUPABASE_ANON_KEY`, else the local stack; `web-ext lint`; `web-ext sign --channel unlisted`) and `scripts/publish-updates.ts` (writes `updates.json` with the SHA-256 of the XPI, deploys `xpi/saver-<version>.xpi` and `updates.json` to Pages). Firefox checks `update_url` (`<PAGES_URL>/updates.json`) and updates itself. AMO signs each version once: raise the version for every release. Check: `curl -s <PAGES_URL>/updates.json` shows the new version, and the `update_link` downloads.

Status 2026-10-12: the manifest has no `update_url` (the XPI is installed by file: about:addons > Install Add-on From File), so Firefox does not update itself until the update channel exists. `pnpm --filter @saver/extension build` makes the release build in `extension/dist/`; `pnpm --filter @saver/extension run sign` signs it (needs `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` in `.env.local`) into `extension/web-ext-artifacts/`.

AMO listed distribution and review are out of scope.

## Worker (home box)

Files: `worker/deploy/deploy.sh`, `worker/deploy/heartbeat-ping.sh`, `worker/compose.yaml`.

First start:

```
cd worker && cp .env.example .env && chmod 600 .env     # fill in SUPABASE_URL, SERVICE_ROLE_KEY, queues
worker/deploy/deploy.sh check
worker/deploy/deploy.sh up
```

Compose uses `restart: unless-stopped`, so the worker returns after a reboot or crash. Docker must start at boot (Docker Desktop: "Start at login"; Linux: `systemctl enable docker`).

Update: `worker/deploy/deploy.sh update` builds from the checkout (`git pull` first). To use an image from GitHub Container Registry (run the `worker-image` job of the Release workflow first): `worker/deploy/deploy.sh update --pull ghcr.io/<owner>/saver-worker:<tag>`. The script keeps the running image as `saver-worker:previous`, then restarts. Running jobs get 60 seconds to finish; the queue reclaims the rest.

Rollback: `worker/deploy/deploy.sh rollback`. It restarts on `saver-worker:previous`. A second rollback in a row returns to the same image; to go further back, `docker tag saver-worker:<older sha> saver-worker:local` and `docker compose up -d --no-build` in `worker/`. Image tags: `saver-worker:<git sha>` for every build on the box.

Status: `worker/deploy/deploy.sh status`.

### Worker health alert

Healthchecks-style dead-man's switch (proposed: healthchecks.io, free tier, email to you).

1. Create a check: period 1 minute, grace time 10 minutes, email notification.
2. Add `HEALTHCHECK_URL=<ping url>` to `worker/.env`.
3. Run `worker/deploy/heartbeat-ping.sh` every minute from cron: `* * * * * /path/to/saver/worker/deploy/heartbeat-ping.sh >>/tmp/saver-ping.log 2>&1` (on macOS use a launchd agent with `StartInterval` 60).

The script pings only when the container runs and wrote a log line in the last 3 minutes (the worker logs metrics every 60 s). A stopped, hung or deleted container stops the pings, and after 10 minutes you get the email. A stopped container also sends an immediate `/fail` ping.

## Database migrations

Policy: **forward-fix.** A migration that reached the hosted project is never edited and never undone by hand. A mistake is fixed by a new migration. Migrations are additive where possible (add a column, backfill, then switch clients, then drop in a later release).

1. Migrations are tested: `make test-db` and `make test-sync` pass on the commit.
2. `scripts/release-supabase.sh plan` lists what `supabase db push` would apply.
3. `scripts/release-supabase.sh backup` dumps schema and data to `~/.saver-secrets/db-backups/` (mode 700). Supabase daily backups (Pro, 7 days) exist too, but take your own before a migration. The files hold user data: keep them private.
4. `scripts/release-supabase.sh apply` repeats the backup, shows the plan, asks for `yes`, then runs `supabase db push --linked`.
5. If it fails part way, do not edit the applied migration. Write a new migration that fixes forward and push it. The CLI applies each migration file as one transaction; check `supabase migration list --linked` to see which files were recorded.
6. Smoke check: sign in on a client, save an item, see it sync; `select count(*) from pgmq.q_polish` and the worker log show no new errors. Then deploy the clients that need the new schema.
7. Disaster recovery (not rollback): restore a backup into a new project with `docs/ops/restore-drill.md`.

Order for a change that touches the wire format: migration, then worker, then clients. Older clients must keep working through the change (the sync contract in `docs/dev-plan/02-data-model-and-sync.md`).

## Storage lifecycle

- Supabase Storage has no lifecycle rules. Unreferenced objects are removed by the nightly `maintenance` job (`storage_gc_candidates`, objects older than 24 hours that no `assets` row uses).
- The R2 mirror keeps deleted files in `saver-mirror-deleted/<date>/`. A 30-day expire rule removes them. Apply or re-apply it: `scripts/release-supabase.sh lifecycle` (needs `CLOUDFLARE_API_TOKEN` with R2 edit rights, `CLOUDFLARE_ACCOUNT_ID`). Check it in the Cloudflare dashboard: bucket > Settings > Object lifecycle rules shows `expire-30d`.

## Release records

Fill in after the first real release of each client ("Done when" of WP-5.2).

| Pipeline | Date | Version | Result |
| --- | --- | --- | --- |
| Mac DMG | | | |
| TestFlight | | | |
| Extension XPI and `updates.json` | | | |
| Worker update and rollback | | | |
| Migration with backup | | | |
