# 05 — Listing capture and device-side refresh

SHOP-01..06, SHOP-09, DEC-06, DEC-07, TEST-06, TEST-07. ADR-0004.

No server reads a listing from a HiBid, LiveAuctioneers, Proxibid or Amazon page. All three auction sites prohibit automated extraction, Proxibid detail pages sit behind a WAF, and Amazon blocks scrapers. Listing reads (price, bid, status, stock, end time) happen on the user's own devices, only for listings the user saved, at a bounded cadence. Even this is automated access and carries the risk recorded in `21-decisions-and-risks.md`.

Page metadata is not a listing read (user direction 2026-11-08, WP-10.39, ADR-0013 amendment): the Edge Function `link-preview` fetches a saved product or auction page once, for the head only, and keeps its page metadata only: the Open Graph and Twitter image, title, description and site name; the icons (apple-touch-icon, icon, the web manifest's, favicon.ico); the theme color; the canonical URL; and JSON-LD's name, brand and image. It never reads or returns a price, a bid, an offer, stock, a status or an end time, and it never refreshes: a page is asked at most once per item (`preview_checked_at`), never when the item already has a picture, an icon and a description, and once per page for several items. A site that refuses (a WAF or a 403) leaves the item to the extension. `fetch-url` and the functions that call Claude still refuse these hosts.

## Adapter contract

`extension/src/adapters/` builds to `adapters.bundle.js`, an IIFE that exposes `SaverAdapters`. It runs in content scripts, in the event page (`DOMParser`), and inside the Mac and iPhone WKWebView (injected as a `WKUserScript`).

- `match(url) → adapter id | null`
- `parse(document, url) → ListingResult` — capture from a live or fetched document.
- `refresh(url, fetcher) → ListingResult` — unattended check, where the capability table allows it; `fetcher` is supplied by the host (event page `fetch`, or the WKWebView).

`ListingResult` follows `tools/fixtures/listing-schema.json`:

```json
{
  "site": "hibid", "kind": "auction", "url": "…", "listing_id": "…",
  "title": "…", "images": ["…"], "price": { "amount": 45.0, "currency": "USD" },
  "shop": "…", "condition": null, "variant": null, "category": null,
  "auction": {
    "kind": "timed", "house": "…", "auction_title": "…", "lot_number": "…",
    "starts_at": null, "ends_at": "2026-10-04T23:05:00Z", "tz_assumed": false,
    "current_bid": { "amount": 100, "currency": "USD" }, "starting_bid": null, "bid_count": 7,
    "estimate_low": null, "estimate_high": null, "buyers_premium_pct": 18.0,
    "pickup_location": "…", "status": "open", "parent_url": "…"
  },
  "missing": ["condition", "variant", "category", "auction.starts_at", "auction.starting_bid",
              "auction.estimate_low", "auction.estimate_high"],
  "source": "adapter:hibid"
}
```

Rules: never invent a value; anything not found goes in `missing` and shows "Unknown" with inline edit. `missing` lists every null field of the schema's list (an amount with an unknown currency adds `<field>.currency`); a non-null value is never in it. When the page gives no time zone, use the browser's zone and set `tz_assumed` ("Time zone not stated"). When lot fields are missing and the page links a parent auction page, fetch it from the same runner and merge (SHOP-03), recording the parent URL. Debug builds accept fixture-host aliases so tests can serve recorded pages locally.

## Runners

- **Extension (event page, `alarms`).** Fetches lot pages or the site's own JSON endpoint with the user's cookies, under host permission for that site. The permission is requested when the user turns on refresh for the site. Runs only while Firefox runs.
- **Mac app (hidden WKWebView).** Loads the lot URL in a per-account persistent data store (`WKWebsiteDataStore(forIdentifier:)`, macOS 14). It has no Firefox cookies, so it works for pages viewable without signing in. On a bot challenge it sets `refresh_state = challenge` and offers a visible window where the user passes it once; cookies persist in that store. Runs while the app runs, including from the menu bar.
- **iPhone (foreground only).** "Refresh now" in the item detail and on app foreground for items due within the hour, through a WKWebView with the same bundle. No background refresh.

## Capability table

Spike S5 confirms or corrects every cell before WP-3.2. S5 results (`docs/spikes/S5-auction-access.md`): the Mac WKWebView cells are observed (2026-10-05). The extension cells are observed (2026-10-06, Firefox 157, Total Cookie Protection on): an event-page `fetch` with no site cookies, and again with the cookies of one tab visit, got 200 and the refresh fields from all three sites, with no challenge. An event-page request uses the site's first-party cookie jar, so it sends the user's site session when the user is signed in. The iPhone cells follow from the Mac WKWebView result and were not tested on an iPhone.

| Site | Capture from open page | Unattended (extension) | Unattended (Mac WKWebView) | iPhone foreground | Sign-in needed to view | When unavailable |
| --- | --- | --- | --- | --- | --- | --- |
| HiBid | yes (DOM and the page's GraphQL; S5 also saw a `script#hibid-state` JSON block, contents not inspected) | yes, GraphQL `GetLotDetails` from the event page (S5: 200, every refresh field; the `moz-extension://` `Origin` is accepted) | yes (public pages; S5: no challenge) | yes | no | `blocked` or `failed`; last values stay, labeled with their time |
| LiveAuctioneers | yes (the rendered lot area; the embedded page state `window.__data` is in the fetched HTML and removed after hydration, WP-4.5 2026-10-13) | yes, lot HTML (S5: 200, `window.__data` parsed in the event page) | yes (S5: no challenge) | yes | no; bot challenge possible → `challenge` | same |
| Proxibid | yes (server HTML) | yes, lot HTML (S5: 200 behind Imperva; title, lot number and countdown parsed; WP-4.6 read the bid of started lots and the end of started timed lots from the fetched HTML) | yes (public pages; S5: no challenge) | yes | no; bot challenge possible → `challenge` | same |
| BidWrangler (bidwrangler.com and houses' own domains, `/ui/auctions/<auction>/<lot>`; user 2026-11-07) | yes (server HTML: JSON-LD offer and end time, `window.bwCompany` house and brand color) | yes, the public JSON at `/api/items/<lot>` (status, high bid, bid count, end time, images); the host permission of the lot's own domain | yes (same bundle) | yes | no | `challenge` when the JSON comes back as HTML; else `failed` |
| Amazon | yes | no, by design | no | no | no | "Price recorded when you visit this page" |

`refresh_capability` on each auction item comes from this table at capture: `unattended` for HiBid, LiveAuctioneers, Proxibid, Bidsquare and BidWrangler.

## Cadence

| Listing | Check |
| --- | --- |
| Timed auction, more than 24 h before end | every 6 h |
| Timed auction, 1–24 h before end | hourly |
| Timed auction, last hour | every 5 min |
| Timed auction, last 10 min, and after the scheduled end until it reports closed (up to 30 min) | every minute |
| Live auction, before the start day | daily |
| Live auction, on the start day | hourly |
| Closed | stop |
| Amazon | only when the user visits the page |

`next_refresh_at` is computed by the server from this table after every report. Clients add up to 10% jitter. After `blocked` or `challenge`, unattended checks for that site pause 24 h on that device.

## Coordination

- `refresh_claim({device_id, item_ids?, ttl_seconds})` returns the due items this device may check now, each with a lease token, and records the lease in `refresh_leases` (server-only, not synced). Another device's unexpired lease skips the item.
- Results go through the outbox as `report` operations (`02`). The server accepts a report even if its lease expired: observations are append-only and `observed_*` takes the newest `observed_at`, so a duplicate check is harmless. The lease only avoids duplicate work.
- A `report` updates `last_checked_at`, `last_check_error`, `refresh_state`; on success also `observed_*`, `observed_at`, `last_refreshed_at`, `last_refreshed_by`, and appends a `price_observations` row (`own_refresh` or `visit`).

## Observed values versus user corrections

- Refresh writes only `observed_*`. User edits go to `user_overrides` and refresh never touches them.
- The UI shows the effective value (override, else observed). An overridden field shows "Edited by you" and offers "Use site value" when the site value differs.
- Effective end-time changes drive reminders (`04`) and show "End time changed".

## Freshness display

- "Updated 12 min ago" from `last_refreshed_at`.
- When the last check failed: "Updated 2 h ago · check failed 5 min ago" (`last_checked_at`, `last_check_error`).
- A failed check never updates `last_refreshed_at` and never makes old values look fresh.
- The compact badge (SHOP-09): `2d 1h · $100` with a freshness dot (fresh < 2× the current cadence interval; stale otherwise; none when never refreshed).
- Closed lots: "Closed · $140" or "Closed".

## Stated limitation

When Firefox is closed, every Mac is asleep or off, and the iPhone app is not in the foreground, nothing refreshes. Countdowns and reminders keep running from the last known end time and say "as of <time>". Server-side refresh (`user_settings.server_refresh`) is a documented opt-in that is not built in v1.

## Amazon and Keepa

- Visits: when the user opens a saved Amazon product page in Firefox and has turned on "Record prices when I visit saved Amazon items" (host permission for Amazon sites), the content script parses the price and sends a `visit` report.
- Keepa chart image: shown when online for a known ASIN, labeled "External: Keepa". The URL format is **verify at build time**.
- Keepa API: off by default (from €49/month). With a user-supplied key stored in the Keychain, the Mac app fetches history and sends `external` reports. No user key is stored on the server.
- No price history available: "No price history available. This app has recorded <n> prices since <date>."

## Auction catalogs (WP-6.2, WP-6.3, spec Rev 06 SHOP-10)

A tracked catalog is read only on a Mac (`CatalogPuller`, hidden WKWebView on the account's data store): the
catalog page loads, `SaverAdapters.host.listLots` reads page 1 from the page's own data and every page of 100
lots through the page's `fetch` (HiBid `LotSearchLotOnly`), at most 25 pages. Each page is written in one
local transaction with only the values that changed (end times within 5 s count as unchanged, because HiBid
gives seconds left). A complete read marks lots that left the catalog `removed`.

| Catalog site | Capture | Mac | iPhone | Extension |
| --- | --- | --- | --- | --- |
| HiBid (hibid.com and houses' own domains, recognized from the page) | `listLots` | yes | no (reads what Macs wrote) | "Track This Auction" writes the row (WP-8.4); a Mac reads it |

| Catalog | Read |
| --- | --- |
| More than 24 h before the end, or the end is unknown | every 6 h |
| 1–24 h before the end | hourly |
| Last hour, and up to 1 h after the end | every 10 min |
| Later, hidden or archived | stop |
| After a failed read | not again for 10 min (Retry always works) |

Cases: `tools/fixtures/catalog-cadence-cases.json`. Stated limitation: nothing reads catalogs while every Mac is off.
