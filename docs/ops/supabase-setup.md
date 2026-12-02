# Supabase setup

Owner: WP-0.3. This file records the hosted project, its auth settings, its extensions and where each secret lives. It contains no secret values.

Status (2026-10-26, checked through the Supabase MCP): the hosted project is live. Migrations 0001-0020 are applied, `fetch-url` and `send-apns` are deployed, and Google sign-in works; two Macs and Firefox sync through it. Not deployed: `assistant-tag` and `assistant-research` (they need the Edge secret `ANTHROPIC_API_KEY`). Not checked here: the Vault secrets, the APNs secrets, backups and the redirect URL list (they need the dashboard or a Management API token). The local stack is configured and tested.

Markers:

- `TODO(user)`: the user fills this in during the steps below.
- `PLACEHOLDER(S1)`: spike S1 supplies the value. The same marker is in `supabase/config.toml`.

## 1. Project record

| Field | Value |
| --- | --- |
| Organization | `dltcbhqymtmkjtavzvej` |
| Project name | `saver` |
| Project ref | `fmarrpothngcfiymkvxx` ("VincentLazzara's Project", created 2026-10-12) |
| API URL | `https://<ref>.supabase.co` |
| Region | `us-east-1`. Recommended: East US (North Virginia), `us-east-1`, because the development Mac is on `America/New_York`. Choose the region nearest to the home box that runs the worker. You cannot change the region after you create the project. |
| Plan | Pro (C-5, confirmed 2026-10-05) |
| Postgres major version | 17. It must agree with `[db] major_version` in `supabase/config.toml`. |
| Daily backups confirmed | `TODO(user)`: date |
| Google sign-in confirmed | 2026-10-16 (first Google identity in `auth.identities`), `owner@example.com` |
| Google Cloud project | `saver` (`saver-511802`), created 2026-10-15 |
| Google OAuth client ID | `843305677253-i39m74s2foaq3ht1lmcl7ejospvklvck.apps.googleusercontent.com` (Web client `Supabase saver`, created 2026-10-15). A client ID is not a secret. |

## 2. Auth settings

`supabase/config.toml` holds the local values. Set the hosted values by hand in the dashboard (step 4). Do not run `supabase config push`: it would copy local-only settings, such as email sign-in, to the hosted project.

| Setting | Hosted | Local stack |
| --- | --- | --- |
| Site URL | `saver://auth-callback` | same |
| Redirect URLs (exact match, no wildcards) | `saver://auth-callback`, the Firefox URL `PLACEHOLDER(S1)`, and the web library's address with a trailing slash (for example `https://saver-library.pages.dev/`, WP-10.8) | same; the Firefox entry is `https://REPLACE-WITH-S1-REDIRECT.extensions.allizom.org/` until S1; the web library is `http://localhost:5174/` and `http://127.0.0.1:5174/` |
| Google provider | on | on; client from `supabase/.env.local` |
| Email provider | on, for the one pre-created account (section 7); sign-ups are off, so no other account can be made with it | on, without email confirmation, for test users only |
| Allow new users to sign up | **off** (decision 2026-10-12: one account, created by `make hosted-bootstrap`; a Google sign-in with the same email links to it) | on |
| Anonymous sign-ins | off | off |
| Manual identity linking | off | off |
| Phone provider | off | off |
| Access token (JWT) expiry | 3600 s | 3600 s |
| Refresh token rotation | on, reuse interval 10 s | on, reuse interval 10 s |

Callers of these URLs:

- Mac and iPhone apps: `ASWebAuthenticationSession` with `saver://auth-callback`, PKCE.
- Firefox extension: `identity.launchWebAuthFlow` with the URL from `identity.getRedirectURL()`, PKCE. The URL has the form `https://<sha1 hex of gecko.id>.extensions.allizom.org/` and follows the fixed `gecko.id` (`docs/ops/signing-and-distribution.md`). S1 records the exact value.

## 3. Extensions

| Extension | Use | Created by | Local version |
| --- | --- | --- | --- |
| `pgmq` | job queues | migration (WP-0.4) | 1.5.1 |
| `pg_cron` | scheduled functions | migration (WP-0.4) | 1.6.4 |
| `pg_net` | `send-apns` calls from the database | migration (WP-0.4) | 0.20.4 |
| `uuid-ossp` | UUIDv5 | Supabase installs it in schema `extensions` | 1.1 |
| `pgtap` | tests | `supabase/seed.sql`, local stack only. Never on the hosted project. | 1.3.3 |

Local versions are from Supabase CLI 2.119.0 (Postgres image 17.11.0.002). Do not enable extensions in the dashboard. The migrations create them in the correct schemas. After the first migration push, check Database > Extensions.

## 4. Steps for the user

1. **Create the project.** In the Supabase dashboard, use an organization on the Pro plan. Select New project. Name: `saver`. Region: see section 1. Generate a database password and keep it in your password manager. Write the project ref and the region in section 1.
2. **Check the Postgres version.** In the SQL editor, run `show server_version;`. If the major version is not 17, tell the agent: `supabase/config.toml` must agree.
3. **Create the Google OAuth client.**
   1. In the Google Cloud console, create a project (for example `saver`) or select one. Write its name in section 1.
   2. Open Google Auth Platform (previously "OAuth consent screen"). Branding: app name `Saver`, your support email, your developer contact email. Audience: External. Data access: add only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. These scopes are not sensitive, so the app needs no Google verification.
   3. Audience: select Publish app, so that every Google account can sign in. If you keep the app in testing, add each account as a test user.
   4. Clients > Create client. Type: Web application. Name: `Supabase saver`. Authorized JavaScript origins: none. Authorized redirect URIs:
      - `https://<ref>.supabase.co/auth/v1/callback`
      - `http://127.0.0.1:54321/auth/v1/callback` (only for Google sign-in on the local stack)
   5. Copy the client ID and the client secret. Write the client ID in section 1. Keep the secret in your password manager.
4. **Configure Auth on the hosted project.** The dashboard can move these controls. The setting names in section 2 are the reference.
   1. Authentication > Sign In / Providers > Google: enable. Paste the client ID and the client secret. Keep "Skip nonce checks" and "Allow users without an email" off.
   2. Authentication > Sign In / Providers > Email: keep the provider on (`make hosted-bootstrap` sets it; the pre-created account signs in with a password).
   3. Same page: "Allow new users to sign up" is off (`make hosted-bootstrap` sets it). Keep anonymous sign-ins and manual linking off.
   4. Authentication > URL Configuration: Site URL `saver://auth-callback`. Redirect URLs: add `saver://auth-callback`. Add the Firefox URL when S1 has it (step 9).
   5. Access token expiry (Authentication > Sessions, or Project Settings > JWT): 3600 seconds. Refresh token rotation ("Detect and revoke potentially compromised refresh tokens"): on, reuse interval 10 seconds.
5. **Confirm Google sign-in.** In a browser, open `https://<ref>.supabase.co/auth/v1/authorize?provider=google&redirect_to=saver://auth-callback`. Select your Google account. The browser then cannot open `saver://auth-callback`, because no app is installed yet. This is expected. In Authentication > Users, find your account with provider Google. Write the date and the account in section 1.
6. **Confirm the provider settings.** Run `curl -s https://<ref>.supabase.co/auth/v1/settings -H "apikey: <publishable key>"`. Expected: `"google": true`, `"email": true`, `"disable_signup": true`.
7. **Confirm daily backups.** Organization billing shows Pro. Database > Backups shows daily backups (the first one can take 24 hours). Write the date in section 1.
8. **Optional: Google sign-in on the local stack.** Put the client values in `supabase/.env.local` (git-ignored; the CLI reads it):

   ```
   SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID=<client id>
   SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET=<client secret>
   ```

   Then restart the local stack (`supabase stop` and `supabase start`). Without these values the local stack starts, but Google rejects the sign-in.
9. **After spike S1.** Replace `PLACEHOLDER(S1)` in `supabase/config.toml` with the exact URL from S1, and add the same URL to Redirect URLs on the hosted project.
10. **Web library (WP-10.8).** Apply migration `0021_web_platform.sql` to the hosted project first, then add the site's address (with its trailing slash) to Redirect URLs, then publish the site (`web/README.md`). In that order: a site that is live before the migration cannot register its device, and nothing syncs.
11. **Secrets, when their WPs need them.** See section 5 for names and places. The APNs key comes from `docs/ops/signing-and-distribution.md` (step 36 there). The `send-apns` secrets are set when WP-0.10 deploys `send-apns`.

## 5. Where each secret lives

| Secret | Hosted | Local stack | Read by |
| --- | --- | --- | --- |
| Google OAuth client secret | Supabase Auth > Google provider; password manager | `supabase/.env.local`: `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` (optional) | Supabase Auth |
| `send-apns` shared secret | Vault secret `send_apns_secret` and Edge Function secret `SEND_APNS_SECRET`, with the same value | set by the WP that first runs `send-apns` locally | the reminder dispatcher (through `pg_net`) sends it; `send-apns` checks it |
| `send-apns` URL (not secret, kept with the secret) | Vault secret `send_apns_url` = `https://<ref>.supabase.co/functions/v1/send-apns` | same | the reminder dispatcher |
| APNs key ID | Edge Function secret `APNS_KEY_ID` | none | `send-apns` |
| APNs team ID | Edge Function secret `APNS_TEAM_ID` | none | `send-apns` |
| APNs private key (`.p8`) | Edge Function secret `APNS_PRIVATE_KEY` (the full PEM text); password manager | none | `send-apns` |
| Service-role key | Project Settings > API Keys. Copy it only into the worker's environment file on the home box as `SERVICE_ROLE_KEY` (mode 600, owned by the worker's user). Never in GitHub or the repository. | `supabase status` prints the local key | worker |
| Database password | password manager | `postgres` (local default) | `supabase link`, migration runbook (WP-5.2) |
| Anthropic API key (spec Rev 06, ADR-0011) | Edge Function secret `ANTHROPIC_API_KEY`; password manager. Never on a device or in the repository. | `supabase/functions/.env.local`: `ANTHROPIC_API_KEY` | `assistant-tag`, `assistant-research`, `assistant-chat` |
| fal.ai API key (WP-10.63, ADR-0021) | Edge Function secret `FAL_KEY`; password manager. Never on a device or in the repository. | `supabase/functions/.env.local`: `FAL_KEY` | `cutout` |
| Supabase CLI access token | `supabase login` on the user's Mac; GitHub Actions secret when WP-5.2 adds release jobs | none | Supabase CLI |

Supabase gives every Edge Function `SUPABASE_URL` and the service-role key. Do not set them as secrets.

Commands for the `send-apns` secrets (when WP-0.10 deploys the function):

```sh
secret="$(openssl rand -hex 32)"
f="$(mktemp)"; printf 'SEND_APNS_SECRET=%s\n' "$secret" > "$f"
supabase secrets set --project-ref <ref> --env-file "$f"; rm -f "$f"
```

Then, in the SQL editor, with the same secret value:

```sql
select vault.create_secret('<secret>', 'send_apns_secret', 'Header value that pg_net sends to send-apns');
select vault.create_secret('https://<ref>.supabase.co/functions/v1/send-apns', 'send_apns_url', 'send-apns endpoint');
```

The dispatcher sends the secret in the `x-send-apns-secret` header. Set the APNs secrets and deploy both functions. `supabase/config.toml` turns off the gateway JWT check for `send-apns` only:

```sh
supabase secrets set --project-ref <ref> APNS_KEY_ID=<key id> APNS_TEAM_ID=<team id> \
  APNS_PRIVATE_KEY="$(cat AuthKey_<key id>.p8)"
supabase functions deploy send-apns fetch-url --project-ref <ref>
```

Then check `fetch-url` on the hosted project. Expect HTTP 200 with `width` 272:

```sh
curl -s -X POST https://<ref>.supabase.co/functions/v1/fetch-url \
  -H "Authorization: Bearer <a user access token>" -H 'content-type: application/json' \
  -d '{"url":"https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png"}'
```

Assistant functions (WP-6.4 onward). Set the key, deploy, and check that a call without a token is refused:

```sh
supabase secrets set --project-ref <ref> ANTHROPIC_API_KEY=<key>
supabase functions deploy assistant-tag --project-ref <ref>
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<ref>.supabase.co/functions/v1/assistant-tag  # 401
```

The monthly cap (20 USD by default) is enforced by the functions through `assistant_log`; spend is in `assistant_calls`.

Hosted cut-outs (WP-10.63, ADR-0021). Apply migration `0045_image_versions.sql` first, then set the key without putting it on the command line, deploy, and check that a call without a token is refused:

```sh
f="$(mktemp)"; grep '^FAL_KEY=' supabase/functions/.env.local > "$f"
supabase secrets set --project-ref <ref> --env-file "$f"; rm -f "$f"
supabase functions deploy cutout --project-ref <ref>
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<ref>.supabase.co/functions/v1/cutout  # 401
```

Local run: put the same variable names in `supabase/functions/.env.local` (git-ignored; any P-256 PKCS#8 key works without Apple) and run `supabase functions serve --env-file supabase/functions/.env.local`.

## 6. Local stack

- Start: `make dev` (or `supabase start`). Stop: `supabase stop`. Changes to `supabase/config.toml` apply after a restart.
- URLs: API `http://127.0.0.1:54321`, database `postgresql://postgres:postgres@127.0.0.1:54322/postgres`, Studio `http://127.0.0.1:54323`, Mailpit `http://127.0.0.1:54324`.
- Test users: email and password sign-in, no confirmation. pgTAP tests create users with `tests.create_user` (`supabase/README.md`). Users that it creates with a password can also sign in through `POST /auth/v1/token?grant_type=password`.
- `supabase/seed.sql` runs only on the local stack. It keeps pgTAP installed.

## 7. Scripted bootstrap

`make hosted-bootstrap` runs `scripts/hosted-bootstrap.sh`. It reads `.env.local` and prints no secret. Run it again at any time: each step checks its state first.

| `.env.local` has | The script does |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` (from `supabase login`, or a personal access token) | `supabase link --project-ref $SUPABASE_PROJECT_REF`, `supabase db push --linked`, `supabase functions deploy fetch-url send-apns`, the Edge secret `SEND_APNS_SECRET` (generated, kept in `.env.local` as `SEND_APNS_SECRET` for the Vault step, set once), then through the Management API: sign-ups off, email sign-in on. `db push` also needs `SUPABASE_DB_PASSWORD` unless the CLI keyring holds it from an earlier `link`. |
| only `SUPABASE_DB_PASSWORD` | `supabase db push --db-url postgresql://postgres.$SUPABASE_PROJECT_REF:<password>@aws-0-us-east-1.pooler.supabase.com:5432/postgres` (set `SUPABASE_POOLER_HOST` for another region). Link, deploy, secrets and auth settings are skipped: run again with the token. |
| neither | stops with an error. |

In both cases it then creates the account `dev@example.com` (`SAVER_USER_EMAIL` overrides it) through the Auth admin API with `SUPABASE_SECRET_KEY`, email confirmed, with the password `SAVER_USER_PASSWORD` from `.env.local`. When that line is missing, the script generates a 32-character password and appends it (mode 600). When the account exists and the password was generated in this run, the script sets the account's password to it, so the stored credential always works. At the end it prints what remains for the user: the Vault secrets, the Google OAuth client, the APNs secrets and the redirect URLs.

Flags (`make hosted-bootstrap BOOTSTRAP_ARGS="--dry-run"`):

- `--dry-run`: prints each step that would change something; changes nothing. The user lookup still runs (read only).
- `--local`: targets the running local stack (URL and service key from `supabase status`) and runs only the account step. This is how the local stack gets the same account and password as the hosted project (done 2026-10-12).

Checked 2026-10-12 on the local stack: `--local --dry-run`, `--local` (account created), `--local` again (account found, no change); hosted `--dry-run` with a placeholder token and with a placeholder database password (steps printed, no secret shown; the hosted admin API answered the user lookup with the secret key). The hosted write path (`link`, `db push`, `functions deploy`, `secrets set`, the auth PATCH) has not run yet: no token and no database password on 2026-10-12.
