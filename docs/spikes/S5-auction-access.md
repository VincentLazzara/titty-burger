# S5 — Can the event page and a Mac WKWebView without Firefox cookies read HiBid, LiveAuctioneers and Proxibid lots?

2026-10-05 (WKWebView, curl) and 2026-10-06 (Firefox event page) · Claude (WP-0.2 agent) on the user's Mac · macOS 27.0 (26A428), Xcode 26.6 (17F113), Swift 6.3.3, WebKit 22625.1.29.11.27, curl 8.7.1, Firefox 157.0 (headless), puppeteer-core 25.12.0, @puppeteer/browsers 3.2.3, Node 24.5.0.

Status: done. Both parts ran.

## Question

For HiBid, LiveAuctioneers and Proxibid:

1. Can the event page refresh a saved lot unattended (HiBid GraphQL, lot HTML)?
2. Can a Mac WKWebView without Firefox cookies load and parse lot pages?

## Method

- **WKWebView.** `spikes/S5/wkprobe/main.swift`, a Swift command-line tool. For each URL it makes a new `WKWebsiteDataStore(forIdentifier: UUID())` (no cookies, no Firefox session), puts the web view in a window that is never shown (the production runner is hidden), loads the URL, waits 10 s after `didFinish`, then runs a probe in the page content world. The probe records the main-frame status and headers, cookie names, challenge markers (Cloudflare, Akamai, Imperva, PerimeterX, DataDome, captcha frames), globals added by the page, embedded JSON, text evidence for each `ListingResult` field, and the page's own fetch/XHR calls (a document-start user script). The default WKWebView user agent was used (no `applicationNameForUserAgent`).
- **Lot choice.** One load of each home page gave the current lot links. One open lot for each site was loaded.
- **Non-browser baseline.** One `curl` GET of each lot URL with no cookies and curl's default user agent. For HiBid, one POST of the captured `GetLotDetails` body to `/graphql`. Where the default user agent was refused, one more request with a Firefox 157 user agent separated user-agent filtering from TLS fingerprinting. This is diagnostic only: the production runners send requests as the browser or WKWebView sends them (WP-3.3).
- **Event page.** `spikes/S5/firefox-ext/` is a minimal MV3 extension. Its background script (the event page) sends one request for each site, as the production runner would: `fetch` with `credentials: 'include'` and no header changes. HiBid gets a `POST /graphql` with the captured `GetLotDetails` body (`countAsView: false`); LiveAuctioneers and Proxibid get a `GET` of the lot URL, parsed with `DOMParser`. A `webRequest` listener records the request headers (`Origin`, `Referer`, `Sec-Fetch-*`, `User-Agent`, and the names of the cookies sent, not the values) and the response status, WAF headers and `Set-Cookie` names. `cookies.getAll({ partitionKey: {} })` lists the cookie names and partitions for each site before and after each run. `spikes/S5/run-event-page.mjs` starts Firefox through the e2e launcher (`extension/e2e/firefox.ts`, LaunchServices on macOS), installs the extension as a temporary add-on and sends the run message from the extension page.
  - Profile: a new temporary profile. The Puppeteer profile defaults turn Total Cookie Protection off (`cookieBehavior0`), so the runner sets `network.cookie.cookieBehavior` 5 and `cookieBehavior5` in `browser.contentblocking.features.standard`. The extension read `privacy.websites.cookieConfig` = `reject_trackers_and_partition_foreign` (Total Cookie Protection on), as in a default Firefox.
  - Host permissions: Firefox granted the MV3 `host_permissions` at install (`extensions.originControls.grantByDefault` is true in Firefox 157). Production asks for them when the user turns on refresh (`05`).
  - Run A: new profile, no earlier visit to the sites. Then one home-page load of each site in a tab. Run B: the same three requests again, with the site cookies from the tab visits.
- **Volume.** 2026-10-05: 12 top-level requests (HiBid 5, LiveAuctioneers 4, Proxibid 3). 2026-10-06: 9 top-level requests (3 for each site), about 5 s apart, in about 70 s. One request at a time. Page loads also fetched their normal subresources.

Lots used (the same lots in both parts): HiBid lot 321754869 (timed, open, 49 bids), LiveAuctioneers item 241113952 (live auction on 2026-10-07, catalog online), Proxibid lot 103142036 (timed, not yet started).

## Result

### Requests

| # | Site | Client | Request | Result |
| --- | --- | --- | --- | --- |
| 1 | HiBid | WKWebView | `GET /` | 200, Cloudflare, no challenge |
| 2 | HiBid | WKWebView | `GET /lot/321754869/quilt` | 200, no challenge; page called GraphQL `GetLotDetails` and `CurrentSite` |
| 3 | HiBid | curl, default UA | `GET` lot | **403**, body `{}` (Cloudflare) |
| 4 | HiBid | curl, default UA | `POST /graphql` `GetLotDetails` | **403**, body `{}` |
| 5 | HiBid | curl, Firefox UA, no cookies | `POST /graphql` `GetLotDetails` | 200, 4,673 bytes, every refresh field present |
| 6 | LiveAuctioneers | WKWebView | `GET /` | 200, Imperva + CloudFront, no challenge |
| 7 | LiveAuctioneers | WKWebView | `GET /item/241113952_…` | 200 (redirect to the `-cincinnati-oh` slug), no challenge |
| 8 | LiveAuctioneers | curl, default UA | `GET` lot | **403**, Imperva "Request unsuccessful" page |
| 9 | LiveAuctioneers | curl, Firefox UA, no cookies | `GET` lot | 200, 459,749 bytes, `window.__data` and 3 JSON-LD blocks present |
| 10 | Proxibid | WKWebView | `GET /` | 200, Imperva, no challenge |
| 11 | Proxibid | WKWebView | `GET /aspr/…/LotDetail.asp?lid=103142036` | 200 (redirect to `/…/lotInformation/103142036`), no challenge, full lot data |
| 12 | Proxibid | curl, default UA | `GET` lot | 200, 163,757 bytes, full server-rendered lot HTML |
| 13 | HiBid | Firefox event page, run A | `POST /graphql` `GetLotDetails` | 200, 15,482 characters of JSON, every refresh field present, no challenge |
| 14 | LiveAuctioneers | Firefox event page, run A | `GET` lot | 200, 461,395 characters, `window.__data` parsed, 3 JSON-LD blocks, no challenge |
| 15 | Proxibid | Firefox event page, run A | `GET` lot | 200, 174,971 characters, lot HTML, no challenge |
| 16 | HiBid | Firefox tab | `GET /` | 200, no challenge |
| 17 | LiveAuctioneers | Firefox tab | `GET /` | 200, no challenge |
| 18 | Proxibid | Firefox tab | `GET /` | 200, no challenge |
| 19 | HiBid | Firefox event page, run B | `POST /graphql` `GetLotDetails` | 200, same fields as run A |
| 20 | LiveAuctioneers | Firefox event page, run B | `GET` lot | 200, 470,709 characters, same fields as run A |
| 21 | Proxibid | Firefox event page, run B | `GET` lot | 200, 174,836 characters, same fields as run A |

### WKWebView (hidden, new data store, default user agent)

| Site | Main-frame status | Time to `didFinish` | Challenge | `visibilityState` | Lot data rendered | WAF cookies set |
| --- | --- | --- | --- | --- | --- | --- |
| HiBid | 200 | 2 s | none | hidden | yes | `__cf_bm` |
| LiveAuctioneers | 200 | 4 s | none | hidden | yes | `visid_incap_*`, `incap_ses_*` |
| Proxibid | 200 | 4 s | none | hidden | yes | `visid_incap_*`, `incap_ses_*`, `nlbi_*` |

- User agent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)` (no `Version/… Safari/…` suffix). No site refused it.
- HiBid loads the Cloudflare Turnstile script (`window.turnstile`) for its own forms. No widget was shown on the home or lot page.
- A hidden view renders all three pages (Angular, React and server-rendered HTML). The main gallery image stayed blank on HiBid and LiveAuctioneers (lazy loading in a hidden view); thumbnails loaded. Refresh does not need images.
- `WKWebsiteDataStore(forIdentifier:)` works from an unbundled tool; data goes to `~/Library/WebKit/<process name>/WebsiteDataStore/<uuid>`. `WKWebsiteDataStore.remove(forIdentifier:)` fails with "Data store is in use" while the process still holds the web view.

### Where each field comes from

| `ListingResult` field | HiBid (`GetLotDetails`) | LiveAuctioneers (`window.__data`) | Proxibid (server HTML) |
| --- | --- | --- | --- |
| title | `lot.lead` | `itemSummary.byId[id].title` | `h1.lotHeaderDescription` |
| lot_number | `lot.lotNumber` | `itemSummary…lotNumber` | `#lotNumber` ("Lot #2000") |
| current_bid | `lotState.highBid` | `itemSummary…leadingBid` | bid widget (not seen: lot not started) |
| starting_bid | not seen (`lotState.minBid` is the next minimum bid) | `itemSummary…startPrice` | bid widget "Opening Bid: USD 25.00" |
| bid_count | `lotState.bidCount` | `itemSummary…bidCount` | not seen (lot not started) |
| ends_at | `lotState.timeLeftSeconds` (relative); `timeLeftTitle` "…9:16:20 PM EST"; `auction.bidCloseDateTime` has no offset | `itemSummary…lotEndTimeEstimatedTs` (Unix s, an estimate for live sales) | inline `MainDays`, `MainHours`, `MainMins`, `MainSecs` (relative) |
| starts_at | `auction.bidOpenDateTime` (no offset) | `itemSummary…saleStartTs` (Unix s) | same countdown, `HasStarted = false` |
| kind | `auction.bidType` (`INTERNET_ONLY`, `SIMULCAST`) | `isLiveAuction`, `isTimedAuction`, `isTimedPlusAuction` | `bTimedOnly`, `#IsTimedOnly` |
| soft close | `lotState.softCloseMinutes`, `biddingExtended` | `isExtended` | "10 Minute Extended Bidding", `HiddenExtended`, `IsExtendedLots` |
| house | `auction.auctioneer.name` | `itemSummary…sellerName` | auction house link |
| auction_title | `auction.eventName` | `itemSummary…catalogTitle` | breadcrumb auction link (`aid=`) |
| estimate | `lot.estimate` (empty here) | `lowBidEstimate`, `highBidEstimate` | not present |
| buyers_premium_pct | `auction.buyerPremium` ("15% Buyers Premium"), `buyerPremiumRate` (1.15) | `catalog.byId[catalogId].buyersPremium` | "Internet Premium : 3%" |
| pickup_location | `auction.eventCity`, `eventState`, `eventZip`, `shippingAndPickupInfo` | `sellerCity`, `sellerStateCode`, `lotLocation` | "Location: Lake Elsinore, CA" |
| status | `lotState.status` (`OPEN`), `isClosed`, `priceRealized` | `isSold`, `isPassed`, `salePrice`, `catalogStatus` | `iStatus`, `HasStarted` |
| currency | `auction.currencyAbbreviation` | `currency` | bid widget text |

- HiBid: the lot page also has a 15 KB `script#hibid-state` (`application/json`) block; its contents were not inspected. The page sends `GetLotDetails` with variables `{ lotId, countAsView: false }`; the query uses the `lotFull` fragment (3.7 KB). A cookieless response has every field above. The `timeLeftTitle` zone label said "EST" on a date when US Eastern time is EDT, so the label is not reliable.
- LiveAuctioneers: `window.__data=` is an inline script with a JavaScript object literal (it contains `undefined`, so it is not JSON). The page deletes the global after hydration, but the script text stays in the DOM. JSON-LD `Product` and `og:`/`product:` meta tags are also present.
- Proxibid: no page-state JSON and no XHR for lot data; everything is in the server HTML and inline scripts.

### Event page (Firefox)

2026-10-06, 13:58–14:00 UTC. Raw output: `spikes/S5/out/event-page-2026-10-06T13-58-29-487Z.json` (ignored by git). User agent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:157.0) Gecko/20100101 Firefox/157.0` (headless Firefox sends the same user agent).

| Site | Run A (no cookies) | Run B (site cookies) | Fields read in the event page |
| --- | --- | --- | --- |
| HiBid | 200, `application/json`, no challenge | 200 | `lotNumber` 486, `highBid` 67.5, `bidCount` 49, `status` OPEN, `isClosed` false, `timeLeftSeconds` 40,669, auctioneer name, `buyerPremium`, `eventName` |
| LiveAuctioneers | 200, `text/html`, no challenge | 200 | `window.__data` parsed from the script text: `lotNumber` 0128, `leadingBid` 0, `bidCount` 0, `startPrice` 1500, estimates 3000–5000, `saleStartTs` 1791381600 (2026-10-07 14:00 UTC), `isLiveAuction` true, `isSold` false, `sellerName`, `catalogTitle` |
| Proxibid | 200, `text/html`, no challenge | 200 | `h1.lotHeaderDescription`, `#lotNumber` ("Lot #2000"), countdown `MainDays` 3, `MainHours` 5, `MainMins` 37, `MainSecs` 17. No element with id `BidWidget` in the fetched HTML |

Request headers from the event page (same in runs A and B):

| Header | HiBid `POST` | LiveAuctioneers and Proxibid `GET` |
| --- | --- | --- |
| `Origin` | `moz-extension://<extension uuid>` | not sent |
| `Referer` | not sent | not sent |
| `Sec-Fetch-Site` / `-Mode` / `-Dest` | `same-origin` / `cors` / `empty` | `same-origin` / `cors` / `empty` |
| `User-Agent` | Firefox 157 (above) | Firefox 157 (above) |

- **WAF.** Cloudflare (HiBid, `cf-ray`) and Imperva (LiveAuctioneers and Proxibid, `x-iinfo`, `x-cdn: Imperva`) answered 200 to the event page with no cookies at all (run A). HiBid's GraphQL accepted the `moz-extension://` `Origin`.
- **Cookies.** Firefox keeps the cookies of an event-page request in the site's first-party (unpartitioned) cookie jar, the same jar that a tab on the site uses:
  - Run A sent no cookies. The responses set the WAF cookies (`__cf_bm`; `visid_incap_*`, `incap_ses_*`, `nlbi_*`) and, on Proxibid, the site's session cookies (`ASPSESSIONID*`, `asp.gid`). `cookies.getAll({ partitionKey: {} })` showed them with no partition key.
  - The tab visits sent those cookies back (the hibid.com tab sent the `__cf_bm` that the event page received).
  - Run B sent every first-party cookie of the site, including the cookies the pages set in the tabs: analytics cookies and session cookies (`_session_id` on LiveAuctioneers, `intercom-session-*` on HiBid, `ASPSESSIONID*` on Proxibid).
  - So when the user is signed in to a site in Firefox, an event-page refresh sends the user's site session. The site can link the refresh requests to the user's account.
- **Tab visits** ran under WebDriver BiDi (`navigator.webdriver` was true in the pages). No site showed a challenge. The event-page requests run no page script, so this flag does not apply to them.
- **Not tested:** a signed-in site account (no accounts were used), container tabs, private windows, the response to the refresh cadence.
- Proxibid: the lot had not started (as on 2026-10-05), so current bid and bid count were not seen in either runner. The fetched HTML has no `#BidWidget` element; the 2026-10-05 WKWebView probe read "Opening Bid: USD 25.00" from the rendered page, so the bid widget is probably built by page script from values in the HTML. WKWebView saw no fetch or XHR for lot data, so the values are in the server HTML or its inline scripts, which the event page also receives.

## Decision

- **Mac WKWebView: confirmed** for all three sites on public pages with no sign-in and no challenge. This includes Proxibid, which the plan had marked "no unless S5 shows it works".
- **Firefox event page: confirmed** for all three sites. HiBid GraphQL `GetLotDetails` and the LiveAuctioneers and Proxibid lot HTML return 200 with the refresh fields, with and without site cookies, with Total Cookie Protection on.
- **Proxibid** is `unattended` like HiBid and LiveAuctioneers: the extension, the Mac app and the iPhone foreground runner refresh it. `refresh_capability` (`02`) needs no "apps only" value. The Open item in `21` is closed.
- **iPhone column:** inferred from the Mac WKWebView result. It was not tested on an iPhone.
- **Docs changed:** the `05` capability table and the note above it; `01` research row and "Unverified" list; `21` stated limitations, Open items and the S5 notes; ADR-0004 consequences; design notes of WP-3.2, WP-3.3, WP-4.5 and WP-4.6 and the `vitest:refresh_engine` acceptance text of WP-3.3.

## Follow-ups

- The WAF response to the refresh cadence (every minute near the close) is not measured. Each site was loaded a few times, from one network, on two days. WP-3.3 keeps the `challenge` state and the 24 h pause.
- An event-page refresh sends the user's first-party site cookies, including a signed-in session. Production sends requests as Firefox sends them (no header or cookie changes, WP-3.3). HiBid refresh keeps `countAsView: false`.
- WP-4.6: record a fixture of a started Proxibid lot from the fetched HTML (not the rendered page) and find where the current bid, bid count and opening bid are. `#BidWidget` is not in the fetched HTML.
- WP-3.3: delete a store only after its web views are released, or at the next launch.
- WP-3.2, WP-4.5, WP-4.6: record fixtures from live pages first. The key names above are from 2026-10-05 and 2026-10-06.

## Catalogs (WP-6.2, 2026-10-20)

Status: **verify at build time, not verified.** The adapter lists a HiBid catalog with `LotSearchLotOnly`
(the query recorded in `extension/src/adapters/fixtures/hibid/closing_state`, 2026-10-12) and the variables
`{auctionId, pageNumber, pageLength: 100, status: "ALL", sortOrder: "LOT_NUMBER", countAsView: false}`. The
recorded request had `auctionId: null` and one `eventItemIds` entry, so the catalog page's own variables are
not known. Also not known: whether `lotOnly.pictures` holds every picture, and which operation loads
`Auction:<id>` on the catalog page (its cache holds `checkoutDateInfo`, `bidOpenDateTime`, `bidCloseDateTime`,
`lotCount` and the address; read from `fixtures/hibid/no_bids_from_catalog/page.html`).

To check, the user records one catalog page from their own Firefox session (a HAR with the GraphQL requests
of pages 1 and 2) and runs `tools/record-fixture.ts`; the result replaces
`extension/src/adapters/fixtures/hibid-catalog/synthetic_leffler/`. Record the answers here.
