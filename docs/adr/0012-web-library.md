# ADR-0012 — Web library: a static site over the extension's TypeScript engine

Status: Confirmed 2026-10-26 (user direction, spec Rev 08, LIB-13)

Amended 2026-11-08 by ADR-0015 (spec Rev 11): the web is the primary client; it captures notes, links and files; personalization syncs (`user_settings.web_prefs`); the priority list is editable (already since WP-10.10) and web alerts exist. Listing values and research stay read-only.

## Context
The user wants the library in a Firefox tab, on any computer, without opening or installing the Mac app (LIB-13). Capture stays in the extension and the apps. The web library must browse, search and organize like the Mac library (Phase 9) and add personal options: themes and density, alternate views (including a film strip based on the opensourceui.in `FilmStripCard`) and a style per collection. It must not change how the other clients behave.

`00-overview.md` said "There is no web app". This ADR replaces that line.

## Decision
- **Hosting:** a static single-page app, built by Vite to `web/dist` and served by Cloudflare Pages. No server code. Routes live in the URL hash, so the host needs no rewrites. The deploy is human-run.
- **Stack:** React 19, Tailwind CSS v4, shadcn-style components over Radix (`radix-ui`), Motion, lucide-react and TanStack Virtual. This is what the user asked for ("whatever FilmStrip uses"). Next.js was rejected: a static export puts inline scripts on the page, which would block a strict `script-src 'self'` CSP, and prerendering runs module code at build time, where IndexedDB and `localStorage` do not exist.
- **Sync:** the web imports the extension's engine modules (`extension/src/sync`, `extension/src/blob`, `extension/src/status.ts`) through an `exports` map on `@saver/extension`, unchanged. It pushes the same changes, through the same RPCs, as the extension. It registers as a device with platform `web` and stamps new items `captured_by = 'web'` (migration `0021_web_platform.sql`).
- **One active tab:** each `Account` keeps its HLC in memory, so two tabs on one database could mint the same version. A Web Lock makes one tab active; other tabs offer "Use here".
- **Library rules:** the Swift rules the Mac uses (scopes, chips, sort keys, tag and collection operations) are ported to `web/src/core` and pinned by fixtures in `tools/fixtures/` that SaverCore and the web both read. Swift is the reference.
- **Read-only parts:** listing values (no listing site is read from the web, `05`), research reports (Edge Functions have no CORS; reports are shown, labeled as opinions), reminders and the priority list.
- **Images:** a display cache in Cache Storage, filled from Storage with the session token and checked against each asset's sha256. The engine's `download()` scans every asset and waits behind sync, so it is not used per card.
- **Personalization:** per account in a separate local database (`saver-web-prefs-<uid>`), never synced. JSON export and import move it between browsers.
- **Shared computers:** Sign Out deletes the account database and the display cache, after a warning about unsynced work.
- **Copied code:** `FilmStripCard` (MIT, © 2026 Bidyut Kundu) is copied and adapted. Phase 9's "copy none of their code" was about studying other products; here the user asked for this component. The notice is in `web/THIRD_PARTY_NOTICES.md`.

## Consequences
- Every engine fix reaches the web too, and the engine stays the one TypeScript implementation of `02`.
- The extension's engine files are now a shared library: a change there runs the web tests too (`make test-web`).
- Library rules exist twice (Swift and TypeScript). The fixtures catch drift; a rule added in Swift needs its fixture case and the TypeScript port.
- Session tokens live in `localStorage`. The strict CSP and the sandboxed reader frame are the defenses against script injection.
- Personalization does not follow the user between browsers unless they export it.

## Alternatives considered
- Next.js static export: CSP and build-time problems above.
- A new web sync engine: a third implementation of `02` to keep in step.
- Syncing personalization: needs a schema change and new merge rules; deferred until asked.
- Using the extension's options page as the library: it is not reachable from a computer without the extension.
