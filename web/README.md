# Saver web library

The library in a browser tab (ADR-0012, Phase 10). It shows and organizes what the extension and the Mac and iPhone apps saved. It does not save new things.

It is a static single-page app (Vite, React, Tailwind). It reuses the extension's sync engine (`@saver/extension`), so the browser registers as a `web` device and pushes the same changes the other clients push.

## Run it

```sh
supabase start                       # the local stack
pnpm --filter @saver/web dev         # http://localhost:5174, against the local stack
pnpm --filter @saver/web seed        # a test account with one of everything; sign-in in seeded-account.txt
```

On the local stack the sign-in screen also takes an email and password, for test accounts. The hosted site offers Google only.

The Supabase URL and anon key come from `SAVER_SUPABASE_URL` and `SAVER_SUPABASE_ANON_KEY`, then `.env.local` in the repository root, then the running local stack. Both are public values.

## Using it

- A click opens an item. Ctrl/⌘-click, Shift-click or the check on a card selects; Return or a double click also opens. On a phone or tablet the check is always shown.
- `/` goes to the search (not while an item is open). A word and Return makes it a chip; chips narrow together.
- All collections shows every collection as a pile of its prints. Serendipity shows a hand of 60 from the library, a new hand each day or on Shuffle; trashing or archiving one card leaves the rest in place.
- The sidebar folds to a rail of icons (the button beside the name); the moon or sun beside the account switches light and dark.

## Tests

| Suite                         | Command             |
| ----------------------------- | ------------------- |
| Unit (`src/**/*.test.ts`)     | `make test-web`     |
| Firefox e2e (`e2e/*.spec.ts`) | `make test-web-e2e` |

The e2e suite builds the site against the local stack (`SKIP_BUILD=1` reuses `dist/`), serves it with `vite preview` under the headers of `dist/_headers`, and drives Firefox over WebDriver BiDi. `HEADFUL=1` shows the window.

## Build

```sh
SAVER_SUPABASE_URL=https://<ref>.supabase.co SAVER_SUPABASE_ANON_KEY=<anon key> pnpm --filter @saver/web build
```

The build writes `dist/`, including `dist/_headers` (Cloudflare Pages format). That file holds the Content Security Policy for that Supabase origin: scripts only from the site, connections only to the site and Supabase, no framing. Build once per Supabase project. A build for one project does not connect to another.

Product cut-outs run hosted (ADR-0021 §2): the library sends each product photo's working image to the Edge Function `cutout`, which asks fal.ai's BiRefNet v2 for the mask, so the site serves no model and the build needs none. Deploy `cutout` (and set its `FAL_KEY` secret) with the migration that adds `polish_cutout_begin_mine`. The CSP also allows WebAssembly (`'wasm-unsafe-eval'`, for Excalidraw's font subsetting) and workers from the site. `SAVER_FUNCTIONS_URL` points the build's cut-out calls at another Edge Functions address (only the e2e harness sets it; the CSP then allows that origin too).

## Deploy (human-run)

Do these steps in this order. If the site goes live before step 1, its first sync fails the device check and nothing syncs.

1. Apply the hosted migrations, including `supabase/migrations/0021_web_platform.sql` and `0023` to `0026` (`make hosted-bootstrap`, or `supabase db push` on the linked project). Then deploy the Edge Function `link-preview`.
2. Create a Cloudflare Pages project with no Git connection (Direct Upload). Note its address. The live project is `saver-library` at `https://saver-library.pages.dev`, also served at `https://tittyburger.com` (a Pages custom domain, behind the Cloudflare Access app on that hostname; its redirect URL is in the Supabase list).
3. Add that address with a trailing slash (`https://saver-library.pages.dev/`) to Authentication > URL Configuration > Redirect URLs on the hosted Supabase project (`docs/ops/supabase-setup.md`, section 4, step 10).
4. Build with the hosted URL and anon key (above), then upload `web/dist` to the Pages project (`npx wrangler pages deploy web/dist --project-name saver-library`, or drag the folder into the dashboard).
5. Open the site in Firefox, sign in with Google, and run the checklist `WEB-01` to `WEB-08` in `docs/dev-plan/22-phase-10.md` next to the Mac app.

## What stays in the browser

Preferences (theme, palette, views, collection styles), saved searches and the quick-note draft are kept in this browser only (`saver-web-prefs-<user>`). Settings > Preferences file exports and imports them. The image cache is Cache Storage in this browser. Sign Out removes the library, the image cache and these preferences from the browser.

Only one tab runs the library at a time. Another tab waits and takes over when the first one closes or reloads, or at once with "Use here".

## Third-party code

`src/ui/views/film-strip-card.tsx` is adapted from the MIT-licensed FilmStripCard; see `THIRD_PARTY_NOTICES.md`.
