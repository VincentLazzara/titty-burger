# Saver

**Start here:** [`docs/START-HERE.md`](docs/START-HERE.md) — what runs, how to install it on another Mac, and what needs you.

Saver ("Capture & collect") saves images, snips, bookmarks, links, notes, files, shopping items and articles into one library. The library syncs through a Google account. The clients are a Firefox extension, a Mac app, and a web library that shows and organizes the library in a browser tab (`web/`, no capture). The backend is Supabase (hosted project `fmarrpothngcfiymkvxx`).

- Product spec: `capture-extension-product-notes.md`
- Development plan: `docs/dev-plan/`
- Agents: read `docs/agent-brief.md` first.

## Install

### Prebuilt (no tools needed)

Both builds point at the hosted Supabase project. Sign in with Google.

1. **Mac app** (`build/hosted-mac/Saver.app`, ad hoc signed; how to build it: `docs/START-HERE.md`).
   Copy it to `/Applications`. The app is not notarized, so remove the quarantine flag once:
   `xattr -dr com.apple.quarantine /Applications/Saver.app`. Then open it and sign in.
   There is no Keychain dialog. A build with a new signature opens signed out and asks you to
   sign in once; your local library stays.
2. **Firefox extension** (`dist/firefox/saver-0.1.2.xpi`, signed by Mozilla, unlisted).
   Firefox → `about:addons` → gear → **Install Add-on From File…** → pick the XPI.
   Open Saver → **Preferences** and sign in with the same account.
3. **Web library** (optional, `web/`): the library in a Firefox tab, for a computer without the app. It is a static site you host yourself; the deploy steps and their order are in `web/README.md`. Locally: `pnpm --filter @saver/web dev`, then open http://localhost:5174.
4. **Track a lot:** Mac app → File ▸ Track Listing… (⇧⌘L) → paste a HiBid, LiveAuctioneers or Proxibid lot URL → Track.
   From Firefox: right-click an image → Saver → Save image.

### From source

1. Install the tools: `mise install` (versions in `mise.toml`), Xcode 26+, XcodeGen 2.46.0, Docker or Colima (local stack only).
2. Create `.env.local` in the repository root (git-ignored, never commit it):

   ```
   SUPABASE_PROJECT_REF=fmarrpothngcfiymkvxx
   SUPABASE_URL=https://fmarrpothngcfiymkvxx.supabase.co
   SUPABASE_PUBLISHABLE_KEY=        # Supabase dashboard > Project Settings > API Keys
   SUPABASE_SECRET_KEY=             # same page; server and scripts only
   SAVER_SUPABASE_URL=https://fmarrpothngcfiymkvxx.supabase.co
   SAVER_SUPABASE_ANON_KEY=         # the publishable key
   WEB_EXT_API_KEY=                 # addons.mozilla.org > Developer Hub > API keys
   WEB_EXT_API_SECRET=
   SAVER_USER_PASSWORD=
   ```

3. `make setup` installs the Node and Python dependencies (`node_modules`, `.venv`) and generates `apple/Saver.xcodeproj`.
4. Build the Mac app for the hosted project: the commands are in `docs/START-HERE.md` ("Build the Mac
   app for the hosted project"). The notarized build is `scripts/release-mac.sh`.

5. Build and sign the extension: raise `version` in `extension/manifest.json` and `extension/package.json` (Mozilla signs each version once), then
   `pnpm --filter @saver/extension run sign`. Output: `extension/web-ext-artifacts/*.xpi`.
6. Backend changes: `supabase login`, `supabase link --project-ref fmarrpothngcfiymkvxx`, `supabase db push --linked --dry-run`, then without `--dry-run`. Edge Functions: `supabase functions deploy <name> --use-api`.
7. Local development and tests: `make dev` starts the local stack, `make test` runs the suites. The polish worker: `make worker`.

## Prerequisites

Tool versions are pinned in `mise.toml`. You also need:

- Docker (for `supabase start`). With Colima, keep the repository in your home directory: by default Colima shares only that directory with containers, and `make test-db` reads `supabase/tests` through it.
- Xcode 26 or later, and XcodeGen 2.46.0
- Firefox 140 or later. Set `FIREFOX_BIN` if Firefox is not at the default location.

## Commands

| Command | Action |
| --- | --- |
| `make setup` | Install the Python and Node dependencies and generate the Xcode project. |
| `make dev` | Do `setup` and start the local Supabase stack. |
| `make test` | Run all test suites. Starts the local stack if it is not running. |
| `make lint` | Run the linters and format checks. |

The `Makefile` lists the other targets.

## Layout

| Path | Contents |
| --- | --- |
| `supabase/` | Database migrations, pgTAP tests, Edge Functions |
| `worker/` | Python worker for background jobs |
| `extension/` | Firefox extension (TypeScript) |
| `web/` | Web library: React single-page app on the extension's sync engine |
| `apple/` | Mac app and the `SaverCore` Swift package |
| `tools/` | Python tools, the sync reference client and shared test fixtures |
| `spikes/` | Throwaway experiment code |
| `docs/` | Plan, decisions (ADRs), spike reports, operations |
