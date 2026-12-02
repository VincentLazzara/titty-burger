# S1 — Firefox Google sign-in through Supabase PKCE

Status: not run. Needs the user (Google account, Firefox, hosted Supabase project).
Date · who ran it · versions: fill in the table under "Result".

## Question

Does `identity.launchWebAuthFlow` complete Supabase's Google OAuth with PKCE? What exact redirect URL does `identity.getRedirectURL()` return for our fixed `gecko.id`? Does the session survive an event-page restart and a Firefox restart, and does it refresh?

## Method

Code: `spikes/S1/` (supabase-js 2.117.2, esbuild 0.28.2, one background script, one status page). Spike values come from `.env.local` (`scripts/ops.env.example`).

### Before you start

Needs WP-0.3 (hosted project with the Google provider on) and the `gecko.id` from WP-0.11 (step 22). Do not use a throwaway `gecko.id`: the redirect URL is derived from it.

1. In `.env.local` set `GECKO_ID`, `S1_SUPABASE_URL` (the project URL) and `S1_SUPABASE_ANON_KEY` (the anon or publishable key).
2. Compute the expected redirect URL:

   ```
   printf '%s' "$GECKO_ID" | shasum | cut -d' ' -f1
   ```

   Expected URL: `https://<that hash>.extensions.allizom.org/`.
3. Add the expected URL to the Supabase redirect allow-list (Dashboard > Authentication > URL Configuration > Redirect URLs). Supabase matches exact strings, so keep the trailing `/`.
4. In Google Cloud, the OAuth web client must list `https://<project ref>.supabase.co/auth/v1/callback` as an authorized redirect URI (WP-0.3).
5. In `spikes/S1`: `pnpm install`.

### Path A — temporary add-on (steps A1 to A6)

A temporary add-on is removed when Firefox quits. This path tests everything except the Firefox restart.

- **A1.** Run `./run-temp.sh`. A Firefox window opens with a dedicated profile (`~/.saver-spikes/s1-profile`). Click the toolbar button "S1 spike". A tab opens.
- **A2.** Click "Show redirect URL". Record `redirect_url`, the predicted value and `matches_prediction`. If it does not match, add the real URL to the allow-list and record the difference.
- **A3.** Click "Sign in with Google" and choose the account. Expected: the sign-in window closes, "Last result" shows `ok: true`. Record the outcome and any error with its stage. Record the time from `signin-start` to `signin-ok` in the log.
- **A4.** Click "Show session" and "Refresh now". Record `provider`, `seconds_left`, and whether the access token and the refresh token changed (rotation is on).
- **A5.** Event-page restart: close the S1 tab and wait 2 minutes. Reopen it from the toolbar button. The log must show a new `event-page-start` and a `startup-session` entry. Record whether the session was still there.
- **A6.** Slow sign-in: click "Sign out", then "Sign in with Google". Wait 45 seconds on the Google page before you choose the account. Record whether `signin-redirected` and `signin-ok` still arrive, and whether an `event-page-start` entry appears between `signin-start` and `signin-redirected`. If the event page restarted, the sign-in cannot finish: record this clearly (it changes WP-0.9).

### Path B — signed XPI (steps B1 to B4)

This is the path for the restart test. Needs the AMO key from WP-0.11 (step 23). If AMO is not ready, use Firefox Developer Edition, set `xpinstall.signatures.required` to `false` in `about:config`, and load the unsigned zip permanently (`web-ext build --source-dir dist` makes it); record that you did.

- **B1.** `./sign.sh`. It builds with version `0.0.1` and signs with the unlisted channel. This also claims the `gecko.id` and proves the AMO key. Record the output. Signing takes a few minutes. The signed file is in `artifacts/`.
- **B2.** `./firefox-profile.sh artifacts/<file>.xpi` and accept the install prompt. Repeat A2 to A4 in this install.
- **B3.** Quit Firefox with Cmd-Q. Run `./firefox-profile.sh` (no argument). Open "S1 spike" from the toolbar. The log must show `event-page-start` and `startup-session`. Record whether the session was restored, `seconds_left`, and whether "Refresh now" works.
- **B4.** Token expiry across a restart: leave Firefox closed until the access token has expired (the hosted token lifetime is 1 hour), then start it again. Record the `auth-event` entries (`TOKEN_REFRESHED` or `SIGNED_OUT`) and the session after startup.

### Negative cases (do on Path B)

- **N1.** Click "Sign in with Google" and close the Google window. Record the exact error text that `launchWebAuthFlow` raises.
- **N2.** Remove the redirect URL from the allow-list, sign in, then add it again. Record where the flow ends and the text of the error (this is the failure message WP-0.3 and WP-0.9 must handle).

## Result

Pass: a session is obtained and refreshed after a restart; the redirect URL is recorded and added to the allow-list.

### Environment

| Item | Value |
| --- | --- |
| Date | |
| Who ran it | |
| Firefox version | |
| macOS version | |
| supabase-js | 2.117.2 |
| Supabase project (ref, region) | |
| `gecko.id` | |
| Extension version signed | |

### Redirect URL

| Item | Value |
| --- | --- |
| `identity.getRedirectURL()` | |
| `https://<sha1 hex of gecko.id>.extensions.allizom.org/` | |
| Match | yes / no |
| Entry added to the allow-list (exact string) | |

### Sign-in and persistence

| Check | Path | Outcome | Notes (log lines, seconds) |
| --- | --- | --- | --- |
| Sign-in completes | A | | |
| Shape of the redirect (query `code` or fragment) | A | | |
| Refresh: access token changed, refresh token changed | A | | |
| Event-page restart keeps the session | A | | |
| Slow sign-in (45 s): flow completes | A | | |
| Event page restarted during the sign-in | A | yes / no | |
| Sign-in completes | B | | |
| Firefox restart keeps the session | B | | |
| Session refreshes after the access token expired across a restart | B | | |
| Signing: AMO accepted the manifest (`data_collection_permissions`) | B | | |

### Errors

| Case | Exact message or behaviour |
| --- | --- |
| Window closed by the user (N1) | |
| Redirect URL not in the allow-list (N2) | |
| Any other error | |

## Decision

Fill in after the run.

- If it passes: write the allow-list entry in `supabase/config.toml` (`additional_redirect_urls`) and in the hosted project (WP-0.3). WP-0.9 uses the same storage adapter (`storage.local`) and keeps the PKCE verifier there.
- If the event page restarts during a slow sign-in: WP-0.9 must finish the sign-in from a page that stays open (for example the options page), not from the event page. Record the choice.
- If the redirect URL differs from the predicted form: update the "Identifiers" table in `docs/ops/signing-and-distribution.md` and the open item in `docs/dev-plan/21-decisions-and-risks.md`.
- Update: the "Unverified" list in `docs/dev-plan/01-architecture.md`, the open item for the redirect URL in `21`, and the design notes of WP-0.3 and WP-0.9.

## Follow-ups

- The `data_collection_permissions` categories used here (`authenticationInfo`, `personallyIdentifyingInfo`) are for the spike. WP-0.9 chooses the real set.
- Version `0.0.1` is used. Real builds start above it.
