# Running Saver end to end

You're getting a snapshot of a working repo that was developed on macOS. This file lists every piece, how the pieces connect, and how to bring them all up on **your own machine** against **your own backend**. It isn't polished. Where something is Mac-only or needs an account, it says so. Fix the rest as you go.

> **You do not get the owner's hosted Supabase or Cloudflare keys.** Everything here runs against a **local Supabase stack** (Docker). Optionally, you can later point it at a hosted Supabase project of your own. Any hard-coded `fmarrpothngcfiymkvxx` (owner's project ref), `saver-library` (owner's Cloudflare Pages project) or `tittyburger.com` refers to the owner's deployment. Swap in your own when you deploy.

## 1. The stack

| Piece | Path | Tech | Runs on |
| --- | --- | --- | --- |
| Backend | `supabase/` | Supabase: Postgres 17 + ~45 SQL migrations, RLS, pg_cron, pg_net, Vault, Storage, Auth, Realtime. pgTAP tests. | Docker via `supabase start` |
| Edge Functions | `supabase/functions/` | Deno (Supabase edge runtime) | Inside the local stack |
| Worker | `worker/` | Python 3.12 + uv. Background jobs (archive/reader, polish, etc.) that pull from Postgres queues. | Host or Docker (`worker/Dockerfile`) |
| Web library | `web/` | React + Vite SPA (TypeScript). The main UI for browsing/organizing the library. Deploys as a static site (Cloudflare Pages). | Browser, any OS |
| Firefox extension | `extension/` | TypeScript, Vite, `web-ext`. Captures images/links/notes/lots into the library. Includes site adapters (HiBid, LiveAuctioneers, Proxibid, Bidsquare…). | Firefox 140+, any OS |
| Mac / iOS app | `apple/` | Swift, SwiftUI, `SaverCore` Swift package, XcodeGen | **macOS + Xcode 26 only**. Skip it on Linux/Windows. |
| Tools | `tools/` | Python (uv) + a few Node scripts: sync reference client (`syncsim`), plan coverage, exclusions check, fixtures | Any OS |
| Spikes | `spikes/` | Throwaway experiments | Ignore |

How they talk: every client (web, extension, Mac app) talks **directly to Supabase** (PostgREST + Auth + Storage + Realtime) with the anon key and a user JWT. There is no app server. Sync logic lives in the extension's sync engine (`extension/src/…`), and the web library reuses it. Background work is queued in Postgres (`job_claim` etc.). pg_cron + pg_net call Edge Functions, or the Python worker polls.

## 2. Prerequisites

Pinned in `mise.toml` (`mise install` gets them all, or install them by hand):

| Tool | Version |
| --- | --- |
| Node | 22.23.3 |
| pnpm | 11.22.0 |
| Python | 3.12.14 |
| uv | 0.12.19 |
| Supabase CLI | 2.119.0 |
| Deno | 2.9.7 |

Also needed:
- **Docker** (Docker Desktop, Colima, or plain Docker on Linux). Required for `supabase start`.
- **Firefox 140+** for the extension and the e2e tests (`FIREFOX_BIN` if it's not in the default place). Chrome is optional, for some web e2e (`CHROME_PATH`).
- `make` + `bash`. The Makefile sets `SHELL := /bin/bash`.
- macOS only: Xcode 26+, XcodeGen 2.46.0.

**Windows:** use **WSL2** (Ubuntu) with Docker Desktop's WSL integration. Native Windows won't run the Makefile. Clone inside the WSL filesystem, not `/mnt/c`, to avoid line-ending and permission pain.

## 3. Install

```bash
pnpm install --frozen-lockfile          # Node workspace: extension/ and web/ (pnpm-workspace.yaml)
uv --directory tools sync --locked      # Python tools venv
uv --directory worker sync --locked     # Python worker venv
```

⚠️ **`make setup` won't work off macOS.** It depends on `apple-gen` (XcodeGen). Run the three commands above instead. On a Mac, `make setup` does all of it plus generates `apple/Saver.xcodeproj`.

## 4. Backend: local Supabase

```bash
supabase start        # or: make db-start. First run pulls Docker images, takes a while.
supabase status       # prints API URL, anon key, service_role key, DB URL, Studio URL
```

- On first start the CLI applies every migration in `supabase/migrations/` and then `supabase/seed.sql`. The seed holds test-only RPCs for the scenario drivers and has no user data.
- Reset to a clean DB: `supabase db reset`.
- Ports (`supabase/config.toml`): API `54321`, DB `54322`, Studio `54323` (web UI for the DB), mail catcher `54324`.
- Colima on macOS: keep the repo under your home directory, because Colima only shares `$HOME` with containers.

### Auth, locally

- Locally, sign-in is **email + password**. There's no Google OAuth client in the local stack, though the hosted setup uses Google. Sign-ups are on and email confirmation is off, so create a user either:
  - in Studio (http://127.0.0.1:54323 → Authentication → Add user), or
  - `curl -X POST 'http://127.0.0.1:54321/auth/v1/signup' -H "apikey: <ANON_KEY>" -H 'Content-Type: application/json' -d '{"email":"you@example.com","password":"secret123"}'`
- Hosted, there's a sign-up allowlist hook (`supabase/migrations/0034_signup_gate.sql`, table `app_private.signup_allowlist`). It's **disabled locally** (`[auth.hook.before_user_created] enabled = false`). If you go hosted, add your email to that table or nobody can sign up.
- Redirect URLs allowed locally: `http://localhost:5174/`, `http://127.0.0.1:5174/`, `saver://auth-callback` (config.toml → `additional_redirect_urls`).

### Edge Functions

`supabase start` serves the functions in `supabase/functions/`. To run them with secrets:

```bash
supabase functions serve --env-file supabase/functions/.env.local   # git-ignored, create it yourself
```

| Function | What it does | Secrets it needs (all optional for basic sync) |
| --- | --- | --- |
| `fetch-url` | Server-side fetch of an image/page under an SSRF policy | none |
| `link-preview` | Title/description/icon/preview image for a saved link | none |
| `reader` | Article extraction (Readability), the hosted stand-in for the worker's archive job | `READER_SECRET` + Vault `reader_url`, `reader_secret` |
| `assistant-title` | AI titles/tags for saved items (cron-driven) | `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`, `AI_TITLES_SECRET` + Vault `ai_titles_url`, `ai_titles_secret` |
| `assistant-rule` | Turns a sentence into a "smart collection" rule | `OPENROUTER_API_KEY` |
| `assistant-tag`, `assistant-research` | Suggested attributes, research reports | `ANTHROPIC_API_KEY` |
| `cutout` | Background removal for product photos (fal.ai BiRefNet) | `FAL_KEY` (optional `FAL_BASE_URL`) |
| `auction-alerts` | Web Push alerts for auction lots ending (cron) | `AUCTION_ALERTS_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` + Vault `auction_alerts_url`, `auction_alerts_secret`. `scripts/vapid-keys.sh` generates VAPID keys. |
| `send-apns` | iPhone push reminders | `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `SEND_APNS_SECRET` + Vault `send_apns_url`, `send_apns_secret` |

Cron jobs (pg_cron → pg_net) only post to a function when its Vault URL + secret exist. Locally they don't by default, so those jobs quietly do nothing. That's fine. To turn one on: `select vault.create_secret('<value>', '<name>');` in Studio's SQL editor. Use `http://host.docker.internal:54321/functions/v1/<fn>` style URLs, because the DB runs in Docker. Details: `supabase/functions/README.md`, `docs/ops/supabase-setup.md` §5.

### Worker

```bash
make worker
# = SUPABASE_URL=<API_URL> SERVICE_ROLE_KEY=<from supabase status> uv --directory worker run --locked python -m saver_worker
```

Docker alternative: `make worker-image` (builds `saver-worker:local`). Code: `worker/saver_worker/`.

## 5. Web library

```bash
pnpm --filter @saver/web dev        # http://localhost:5174
```

- Supabase URL + anon key are picked up in this order: env vars `SAVER_SUPABASE_URL` / `SAVER_SUPABASE_ANON_KEY` → `.env.local` in the repo root → **`supabase status` of the local stack** (automatic). With the local stack running you need no config at all.
- Production build: `make web-build` (→ `web/dist`, includes `_headers` with the CSP for Cloudflare Pages).
- `make web-local`: builds against the local stack and serves on http://localhost:5185.
- Sign in with the local user you created above.
- Optional build vars: `VITE_VAPID_PUBLIC_KEY` (web push), `VITE_BENCH_URL` ("Make Bench project" target, defaults to the owner's Bench worker, so ignore it).
- Deploying: it's a static site. Owner uses Cloudflare Pages (`web/README.md`). Any static host works if you replicate the `_headers` CSP and add the site URL (with trailing slash) to Supabase Auth redirect URLs.

## 6. Firefox extension

```bash
pnpm --filter @saver/extension run build:dev   # dev build → extension/dist, wired to the local stack
pnpm --filter @saver/extension run dev         # build + watch + launches Firefox with it loaded (web-ext run)
```

- Same URL/key resolution as the web library (`extension/vite.config.ts`): env → `.env.local` → `supabase status`.
- Load by hand: Firefox → `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → `extension/dist/manifest.json`.
- In the extension: Preferences → sign in with the local user.
- Release build: `build` (`--mode release`). Signing (`run sign`) needs **your own** AMO keys `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` and a unique extension id. The manifest's id belongs to the owner's listing.
- Site adapters bundle (also used by the Mac app): `pnpm --filter @saver/extension run build:adapters`.
- Firefox only (MV3 Firefox APIs). Chrome isn't a supported target.

## 7. Mac app (macOS only)

```bash
make apple-gen                       # xcodegen → apple/Saver.xcodeproj
open apple/Saver.xcworkspace         # run the SaverMac scheme (Debug → local stack)
```

The Debug config already points at the local stack (supabase-demo anon key in `apple/project.yml`). Sign in with email + password. Hosted/Release build commands: `docs/START-HERE.md`. The iOS target runs in the Simulator only (no signing).

## 8. Tests

`AGENTS.md` has the full table. Quick version:

```bash
make test-db        # pgTAP (needs the local stack)
make test-deno      # Edge Function unit tests
make test-tools     # pytest tools/
make test-worker    # pytest worker/
make test-ext       # vitest, extension
make test-web       # vitest, web
make test-sync      # scenario drivers against the local stack
make test-e2e       # extension e2e in Firefox (local stack)
make test-web-e2e   # web e2e in Firefox/Chrome (local stack)
make exclusions coverage   # repo policy checks
```

`make test` runs everything **including the Apple suites**, so it fails off macOS. Run the individual targets above instead. `.github/workflows/ci.yml` shows a working Linux CI recipe, so copy from it when stuck.

## 9. Env vars cheat sheet

Repo-root `.env.local` is git-ignored and optional for local work. Only needed for hosted/your-own-project builds:

```
SUPABASE_PROJECT_REF=          # your hosted project ref
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=           # server/scripts only, never ship to a client
SAVER_SUPABASE_URL=            # what web/extension/Mac builds compile in
SAVER_SUPABASE_ANON_KEY=       # = publishable key
WEB_EXT_API_KEY=               # AMO signing (your own)
WEB_EXT_API_SECRET=
SAVER_USER_PASSWORD=           # used by scripts/hosted-bootstrap.sh
```

## 10. Things that are the owner's, so don't run them as-is

- `tools/prod_copy.mjs` / `make prod-copy`: copies the owner's hosted library into the local stack. Needs credentials you won't have.
- `scripts/release-*.sh`, `scripts/hosted-bootstrap.sh`, extension `sign`, Cloudflare deploys: they target the owner's Apple team, AMO listing, Supabase project and Pages project. Re-point them at your own accounts if you want hosted.
- `tools/release-helper/`: hard-coded paths from the owner's old Mac.
- `docs/dev-plan/progress.md` and the ADRs record decisions and history, so read them when wondering "why is it like this".

## 11. Going hosted with your own Supabase (optional)

1. Create a Supabase project. `supabase login && supabase link --project-ref <ref>`.
2. `supabase db push --linked` (migrations). `supabase functions deploy <name> --use-api` for the functions you want, and `supabase secrets set …` for their secrets.
3. Auth: enable email (and/or Google), add your site URLs to redirect URLs, add your email to `app_private.signup_allowlist` (and enable the before-user-created hook if you want the gate).
4. Vault entries for the cron-driven functions (see table above), with `https://<ref>.supabase.co/functions/v1/<fn>` URLs.
5. Build web/extension with `SAVER_SUPABASE_URL` / `SAVER_SUPABASE_ANON_KEY` set to your project.

The owner's own version of these steps is `docs/ops/supabase-setup.md` and `scripts/hosted-bootstrap.sh`.
