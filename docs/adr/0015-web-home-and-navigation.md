# ADR-0015 — The web library first: Home, navigation, capture, synced preferences, alerts and collection looks

Status: Confirmed 2026-11-08 (user direction, spec Rev 11; feedback `docs/feedback/2026-11-08-web-library.md` F1–F16). Amends ADR-0012 ("read-only parts", "personalization stays in the browser", "capture stays in the extension and the apps") and ADR-0013 §3 (page style keys).

## Context
After using the phase-10 build the user asked for (F1–F16):
- Less navigation: no Inbox / All / All collections / Serendipity / Favorites block; collections above types; one small search pinned at the top of the sidebar instead of the large search header on every page; the logo goes Home.
- A Home page: a side-scrolling strip of collection cards styled by each collection's theme, ending in "All collections", then the items in no collection, with a toggle to show everything.
- Auctions at the top with the Priority list folded in as a filter, urgency that intensifies as a lot closes, and notifications.
- Cards with breathing room, light date grouping, the saved date on a long hover, note snippets, and card styles from opensourceui.in.
- Rich backgrounds, shaders and textures for collections; the selected sidebar row and Home card follow the collection's theme.
- The rule (F14): a curated, unified Home feed; full customization inside collections.
- The web app is the primary client (F15): capture on the web, personalization that follows the user between browsers, an installable app with alerts that arrive when no tab is open. The Mac app keeps working and loses nothing, with no UI work.
- Desktop first (F16).

The design contract is `docs/dev-plan/07-web-library-design.md` (rulings R-01 to R-60).

## Decision

### 1. Navigation and Home
- Home (`#/`) replaces Inbox as the landing view. Its default set is the Inbox scope, labelled "Not in a collection"; "Everything" is the All scope (a synced preference). Favorites, the types and Random are Home filters and a sort, built in the UI over the existing scopes. The scope and chip grammar shared with SaverCore (`core/scope.ts`, `core/chips.ts`, fixture-pinned) does not change.
- Legacy hashes (`#/inbox`, `#/all`, `#/favorites`, `#/serendipity`, `#/plan`) keep working as Home or Auctions variants (R-01).
- The sidebar holds the logo (a link Home), one pinned search field (⌘K, `/`), Home, Auctions, Collections, Types, Tags, Saved searches and Trash. Search results show in the main area; a search started in a collection stays in it (LIB-14).
- Pins move to Home; the quick-note cell becomes the capture bar.

### 2. A curated feed and customizable collections
- Home and library views use one card face per item type (R-18) and no shaders; their only settings are the Display panel's: layout (Grid, Masonry, Justified, List, Film), size, gap, names, sort and date stamps, kept per view. Timeline is retired; date stamps replace it on every layout.
- A collection's page style gains `texture`, `card_faces` (a face per item kind), `caption_style`, `spacing` and `backdrop.live` (ADR-0013 §3 stores them; `block_props` merges per key). Older builds drop unknown keys on read and never rewrite keys they did not change; `live` is a flag on a `gradient` backdrop, so they draw the CSS gradient.
- One shader engine: `@paper-design/shaders` 0.0.82 (Apache-2.0) behind `ShaderCanvas`. At most two live canvases (the page backdrop and the hovered Home card); everything else is a cached still frame; every canvas pauses offscreen and when hidden, caps its pixels, draws one frame under reduced motion and falls back to the CSS gradient without WebGL2. The CSP does not change.
- `collectionLook` derives one identity (accent, wash, cover, live preset) from the page style for the sidebar, Home cards, All collections, the page title and film rolls.

### 3. Auctions and alerts
- Auctions is a top-level view with "All lots · Priority"; the Priority list stays editable (this already superseded ADR-0012's "read-only" for it in WP-10.10).
- Lots show an urgency ramp at 24 h, 1 h and 10 min.
- Web alerts fire at 24 h, 1 h and 10 min before the effective end time: as in-app toasts in the tab that holds the library lock, as system notifications in that browser when allowed, and as Web Push from the server when no tab is open. Each fires once per (lot, threshold, end time) on each side; one browser never shows two system notifications for one alert. Device reminders (DEC-07: 1 h, 30 min, 10 min, `reminders` rows, Apple devices) are unchanged and separate; the web never writes `reminders` and keeps `devices.notifications = 'unknown'`.
- Server side (local stack until the deploy step): `push_subscriptions` and `push_alerts_sent` (not synced), RPCs `push_subscribe` and `push_unsubscribe`, `app_private.auction_alerts_due(p_now)`, a pg_cron job each minute posting through pg_net to the Edge Function `auction-alerts`, which signs with VAPID keys kept in local env files only. The listing rules hold: the server reads only stored end times; it never reads an auction site.

### 4. Capture on the web
- The capture bar and window-wide paste and drop save notes, links, images and files into Home or the open collection, through the engine's write path and the BlobStore upload, with `captured_by = 'web'` (migration 0021 allows it). One-shot saves create the item at once; typed text is a draft until ⌘↵ (the two-tier save rule). A URL is a `bookmark` and gets its preview from the link-preview queue. The web never creates `product` or `auction` items: their values come from device-side reads only.

### 5. Synced preferences
- `user_settings.web_prefs` (migration 0027), a map field merged per key with the field's HLC, ≤ 16 KiB. Synced: theme, preset, accent, font, card style, Home's set, film grouping and each Display key. Device-bound settings stay in the browser's local database: keep-offline, cache size, cut-outs, sidebar state, alert settings, the legacy collection styles. Export and import keep working. SaverCore decodes `user_settings` and ignores the new column; it never writes it.

### 6. An installable app
- A web manifest and a service worker (`/sw.js`, same origin, `worker-src 'self'`) that handles push and notification clicks only. No fetch handler and no offline cache, so a deploy never serves stale code; the library's local-first storage (IndexedDB, the display cache) already works offline.

## Consequences
- The web is the place for new UI; the Mac shows web-only data as plainly as it can (stacks as separate items, notebook images as Markdown lines) and is protected by Swift scenario runs for every synced change.
- More code paths depend on page style keys; a key's validation lives in one place (`core/page/style.ts`, `core/page/faces.ts`).
- Alerts depend on the end times that devices read; a stale end time is labelled "as of", never presented as fresh.
- Web Push needs VAPID keys and the cron job on the hosted project; until the user's deploy step the hosted site shows in-app and tab notifications only.
- The Paper Shaders chunk (about 35 KB gzipped) loads only with a collection page or the first hovered Home card.

## Alternatives considered
- A new `shader` backdrop kind: older builds would reset it to none.
- New scopes or chip kinds for Home's filters: they would break the SaverCore fixtures for a web-only view.
- Writing `reminders` rows for web alerts: the server dispatches reminders to Apple devices only; it would mix two channels and break TEST-25's guarantees.
- A service worker with an offline cache: risk of stale code after a deploy, for little gain over the existing local-first storage.
- Several shader libraries (21st.dev Shader Builder, Glass Fold, Mesh Gradient): one engine is enough for a curated set; their palettes and grain recipe are reused as CSS.
