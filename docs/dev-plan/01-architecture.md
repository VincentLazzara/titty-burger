# 01 — Architecture

## Diagram

```
┌──────────────────┐  ┌────────────────────┐  ┌──────────────────────┐
│ Firefox extension│  │ Mac app (SwiftUI)  │  │ iPhone app           │
│ MV3, TypeScript  │  │ SaverCore          │  │ + share extension    │
│ TS sync engine   │  │ hidden WKWebView   │  │ SaverCore            │
│ adapters bundle  │  │ runs same adapters │  │ foreground WKWebView │
└────────┬─────────┘  └─────────┬──────────┘  └──────────┬───────────┘
         │ supabase-js / supabase-swift: Auth, RPC, Storage, Realtime
         └──────────────────────┼─────────────────────────┘
                     ┌──────────▼───────────┐
                     │ Supabase project     │
                     │ Auth (Google)        │
                     │ Postgres: tables,    │
                     │  RLS, apply_change,  │
                     │  RPCs, change_log,   │
                     │  jobs, FTS, pg_cron, │
                     │  pgmq, pg_net, Vault │
                     │ Storage: originals,  │
                     │  derived             │
                     │ Realtime: broadcast  │
                     │ Edge Functions:      │
                     │  send-apns, fetch-url│
                     └──────┬───────┬───────┘
          service-role RPCs │       │ APNs (alerts + wake)
                 ┌──────────▼─┐     ▼
                 │ Python     │   Apple devices
                 │ worker     │   (iOS + Mac tokens)
                 │ polish     │
                 │ archive    │          ┌──────────────┐
                 │ transcribe │  rclone  │ Cloudflare   │
                 │ maintenance├─────────►│ R2 mirror    │
                 └────────────┘          │ Pages: XPI,  │
                                         │ updates.json │
                                         └──────────────┘
```

## Components

- **Firefox extension.** Capture surfaces: context menus, toolbar popup, hover-save, multi-image picker, sidebar quick note, region snip, Save for reading, Save item. Image acquisition (`06`). TypeScript sync engine holding the whole library's metadata; blobs are upload-only plus thumbnails for the popup's "Recent saves". Listing adapters and the unattended refresh runner (`05`). Options page. No library browsing beyond "Recent saves".
- **Mac app.** Library (grid, inspector, search, organization, notes, import, export, shelf, reader), system-wide capture (menu bar, hotkeys, region snip, quick capture), refresh runner (hidden WKWebView), reminders (local notifications and APNs), settings.
- **iPhone app and share extension.** Library on touch, share-sheet capture, offline pins, Files/Photos import, reader, reminders, foreground "Refresh now".
- **SaverCore** (Swift package used by all Apple targets): models, GRDB store, sync engine, Supabase wrapper, BlobStore, status derivation, adapter host (WKWebView bridge), notification scheduler. The sync engine imports neither UIKit nor AppKit.
- **Supabase.** Auth (Google), Postgres (tables, RLS, `apply_change`, RPCs, cron, queues, full-text search), Storage, Realtime broadcast, Edge Functions.
- **Worker.** Python container on the user's home box (Docker Compose, outbound connections only) consuming `polish`, `archive`, `transcribe` and `maintenance` jobs. When the box is off, jobs wait in their queues.
- **Cloudflare.** Pages hosts the XPI, `updates.json` and a privacy page. R2 holds the Storage mirror.

## Trust boundaries

| Caller | Credential | Allowed |
| --- | --- | --- |
| Apple apps, extension | user JWT (`authenticated`) | SELECT own rows under RLS; client RPCs; Storage INSERT and SELECT under `{own user_id}/` |
| Share extension | user JWT from the shared Keychain group; never refreshes it | same as the app; if the access token is expired the save stays local and the app syncs it |
| Worker (home box) | service-role key in an env file readable only by the worker's user | worker RPCs; Storage API on all buckets; Auth admin for account purge |
| pg_cron | database owner | internal functions in `app_private` |
| `send-apns` | invoked by `pg_net` with a shared secret header; uses the service role inside | read deliveries and device tokens; write delivery results |
| `fetch-url` | user JWT | fetch one allowed URL; write into the caller's Storage prefix |
| `anon` | none | nothing: no table grants, every function revoked |

## Repo layout

Monorepo; `git init` happens in WP-0.1. The two spec files stay at the root.

```
saver/
  capture-extension-product-notes.md, capture-extension-software-notes.html
  README.md, AGENTS.md            # point to docs/agent-brief.md (WP-0.1)
  docs/{agent-brief.md, dev-plan/, adr/, spikes/, ops/}
  supabase/
    config.toml
    migrations/                   # schema, RLS, apply_change and RPCs, cron, queues
    functions/send-apns/          # Deno
    functions/fetch-url/
    tests/                        # pgTAP
    seed.sql                      # local only: test-only RPCs
  worker/                         # Python: saver_worker/{main, jobs, storage, fetch_policy, handlers/}, Dockerfile, tests/
  extension/
    manifest.json
    src/{background, content, panel, popup, options, picker, acquire, adapters, blob, sync, status.ts, _locales}
    e2e/                          # Puppeteer over BiDi (Firefox); fixture server and pages
  apple/
    Saver.xcworkspace
    Packages/SaverCore/
    SaverMac/                     # main window, menu bar, hidden refresh web view
    SaveriOS/
    SaverShare/                   # iOS share extension
  tools/
    syncsim/                      # Python reference client and scenario driver
    fixtures/                     # sync-scenarios/, status-cases.json, listing-schema.json, tag-rule-cases.json,
                                  # tag-norm-cases.json, url-normalization.json, fetch-policy-cases.json,
                                  # thumbnail-cases/, uuid-namespaces.json, exclusions-allowlist.txt
    coverage.py, exclusions_check.py
  spikes/                         # throwaway spike code (WP-0.2), not shipped
  .github/workflows/ci.yml
  Makefile
```

## Environments

- **Local:** `supabase start` (Docker). Email and password sign-in enabled for test users only. `supabase/seed.sql` adds test-only RPCs such as `test_run_cron`. Edge Functions via `supabase functions serve`. Worker via `make worker`.
- **Hosted:** one Supabase project. Google sign-in only. No seed. Migrations applied with the runbook from WP-5.2 (backup first). No staging project in v1. The worker runs on the home box against the hosted project.

## Version floors

| Component | Floor | Reason |
| --- | --- | --- |
| Firefox | 140 | AMO `data_collection_permissions`; also covers `optional_host_permissions` (128), `scripting` MAIN world (128), `captureVisibleTab` with `activeTab` (126), BiDi `installExtension` (129) |
| macOS | 14.0 | `SCScreenshotManager`, `WKWebsiteDataStore(forIdentifier:)`, `VNGenerateForegroundInstanceMaskRequest` |
| iOS | 17.0 | `WKWebsiteDataStore(forIdentifier:)`, Vision foreground masks, current share-extension APIs |
| supabase-swift | 2.x, exact version pinned in WP-0.8b | storage API names changed in recent releases |
| supabase-js | 2.x, pinned | |
| Node | 22 LTS | |
| Python | 3.12 | |
| Puppeteer | 23 or later | WebDriver BiDi `browser.installExtension` |
| Supabase CLI, web-ext, rembg, faster-whisper, yt-dlp | pinned at first use and recorded in `progress.md` | yt-dlp is updated monthly because sites change |

## Verified assumptions

From the verification pass of 2 October 2026:

| Topic | Result | Consequence |
| --- | --- | --- |
| Firefox background key | Firefox MV3 uses `background.scripts` (event page) and ignores `service_worker` | One Firefox manifest with an event page |
| Firefox API floors | `optional_host_permissions` 128; `captureVisibleTab` with `activeTab` 126; `storage.session` 115 | Floor 140, forced by the next row |
| AMO signing | Unlisted signing and self-hosted `updates.json` still work; since 3 Nov 2025 new submissions need `data_collection_permissions`, which needs `strict_min_version` 140 | Declare the real categories; floor 140 |
| Firefox e2e | Playwright cannot load Firefox extensions; Puppeteer over WebDriver BiDi `installExtension` (Firefox 129+) can | Puppeteer BiDi harness in WP-0.9 |
| Supabase Queues | pgmq on any plan; `pgmq_public` exposure is opt-in; direct DB connections from IPv4 hosts need the Supavisor session-mode string | pgmq wrapped by our own job RPCs; the worker uses PostgREST, no direct connection |
| PostgREST RPC | One transaction per call; `authenticated` `statement_timeout` is 8 s and can be set per function; `max-rows` applies to `setof` results | `SET statement_timeout` on sync functions; jsonb pages |
| Realtime | `postgres_changes` is single-threaded with per-subscriber RLS; Supabase recommends `realtime.send` on private channels | Broadcast from the write path |
| supabase-swift | 2.x supports macOS 13+/iOS 16+; OAuth via `ASWebAuthenticationSession`; signed upload = plain PUT; storage API names changed recently | Pin the version |
| Storage | Path-prefix RLS; signed upload URL valid 2 h and needs only the INSERT policy; transforms are Pro-only | Client-side thumbnails |
| Plans | Free: 500 MB DB, 1 GB storage, 50 MB uploads, no backups, pauses after 7 idle days. Pro: $25/month, 8 GB DB, 100 GB storage, 250 GB egress, daily backups | Pro, confirmed |
| ScreenCaptureKit | `captureImage(in:)` is 15.2+; a content filter plus `sourceRect` works on 14; macOS 15 adds periodic re-approval prompts | WP-2.22 |
| Hotkeys | `eventHotKeyExistsErr` fires only for exclusive registrations; non-exclusive holders are undetectable | "Test shortcut" UX |
| Share extension | Background `URLSession` with `sharedContainerIdentifier`, a dedicated identifier, completion handling in app and extension; GRDB `DatabasePool` with `NSFileCoordinator`; ≈120 MB memory ceiling (community figure) | WP-2.25; spike S3 measures |
| Mac APNs | Developer ID apps can use APNs with an `aps-environment` provisioning profile | WP-0.11, WP-2.28; spike S4 |
| Firefox image acquisition (S2, 2026-10-06, Firefox 157) | `permissions.request` works in `menus.onClicked` only as a synchronous call before any `await`, also when the click starts a stopped event page. An event-page `fetch` sends the default container's first-party cookies (Lax and Strict too), never partitioned or container-tab cookies. `fetch` with `referrer: <page URL>` passes Referer hotlink checks without `webRequest`. The default MV3 CSP upgrades `http://` fetches to `https://` | `06` routes; WP-1.1 design notes |
| Vision cut-out | `VNGenerateForegroundInstanceMaskRequest` on macOS 14 / iOS 17; quality versus BiRefNet unverified | Server rembg first |
| rembg 2.0.85 | Default model is `bria-rmbg` (non-commercial licence), confirmed in 2.0.85. Files: BiRefNet-general 928 MB (not measured), lite 214 MB, isnet 170 MB (both confirmed, in MiB). Peak RSS at a 1600 px input on an M4 Max (S6): `birefnet-general-lite` 13.7 GB, `isnet-general-use` 3.2 GB; 2.0 to 2.3 s and 0.4 s per image. A blank white image does not give an empty mask | Explicit `model_name`; worker container 16 GB (WP-3.5); spike S6 |
| faster-whisper, yt-dlp | `small` int8 transcribes ≈13 min of audio in 1 m 42 s on 8 threads with 1.5 GB RAM; subtitle flags confirmed; ffmpeg needed | Worker image includes ffmpeg |
| Auction sites | HiBid's SPA uses a GraphQL endpoint (`GetLotDetails`) behind Cloudflare; LiveAuctioneers embeds page state (`window.__data`) behind Imperva; Proxibid serves lot pages as server HTML behind Imperva; all three prohibit automated extraction in their terms. S5: all three lot pages load in a hidden WKWebView with a new data store and no challenge (2026-10-05), and the Firefox event page reads all three with and without site cookies (2026-10-06) | Device-side reads only; capability table |
| Amazon, Keepa | Core selectors stable; seller and variant hooks drift; Keepa API has no free tier (€49/month entry); a free chart image exists | Keepa optional |

Added from the external review, consistent with vendor documentation but not re-verified:

| Topic | Result | Consequence |
| --- | --- | --- |
| Content scripts and CORS | MV3 content-script requests follow the page's CORS rules; host permissions apply to extension pages such as the event page | Background fetch runs in the event page |
| `WKWebsiteDataStore` | A WKWebView has its own cookie and data store, not Firefox's session | Mac runner limited to pages viewable without sign-in; visible window for challenges |
| `UNUserNotificationCenter` | Adding a request with an existing identifier replaces the pending one; iOS keeps at most 64 pending local notifications | Replace-by-identifier; schedule the soonest 60 |
| APNs | `apns-collapse-id` merges undelivered pushes; `apns-expiration` bounds late delivery; provider tokens refreshed more often than every 20 min are rejected | `04-reminders.md`; JWT cached in the database |
| Supabase backups | Database backups exclude Storage objects | R2 mirror and a joint restore drill |
| `storage.objects` | Deleting its rows directly leaves the file in place | GC and purge go through the Storage API |
| SECURITY DEFINER | Needs a fixed `search_path` and revoked default EXECUTE | `02` §1 |
| TestFlight | Builds expire after 90 days | WP-5.2 |

## Unverified

Each item is flagged **verify at build time** in its WP or assigned to a spike.

- Exact Firefox redirect URL from `identity.getRedirectURL()` (S1).
- Event-page lifetime during long uploads (WP-0.6, WP-0.9).
- Supabase resumable (TUS) upload chunk-size requirement (WP-0.6).
- PostgREST request body cap; design for ≤1 MB per push (WP-0.5a).
- `data_collection_permissions` category names (WP-0.9).
- `Deno.resolveDns` availability in the Edge runtime (WP-0.10).
- `CopySymbolicHotKeys` behavior on current macOS (WP-2.21).
- Wake-push reliability on iOS and macOS (S4).
- Keepa chart image URL format (WP-4.7).
- rembg model time and peak memory on the real home box, and the peak under a Linux container limit (S6 measured an M4 Max Mac as a stand-in; re-run needed).
