# S2 — Which `06` acquisition routes work in Firefox for each fixture, and under which permissions?

2026-10-06 · Claude (WP-0.2 agent) on the user's Mac · macOS 27.0 (26A428), Firefox 157.0 (headless; one headful run gave the same outcomes), Node 24.5.0, puppeteer-core 25.12.0, @puppeteer/browsers 3.2.3, OpenSSL 3.6.5 (fixture certificate).

Status: done for everything automation can do. Three short manual checks are pending the user (section "Manual checks"). They confirm the automated results with a real mouse click, a real signed-in site and a Retina display. They do not block WP-1.1.

## Question

For each fixture in `06`, which route (1 page-local, 2 background fetch, 3 server fetch, 4 screenshot) gives the exact bytes, and with which permission? The three "verify at build time" facts in `06`:

1. Does Firefox treat `menus.onClicked` as a user action for `permissions.request`?
2. Which cookies does an event-page `fetch` send under Total Cookie Protection? What happens in a container tab?
3. Do hotlink-protected images need `Referer` set through blocking `webRequest`?

## Method

Code: `spikes/S2/` (throwaway, not in CI). Run from the repo root: `node spikes/S2/run.ts` (about 3 minutes). `REAL=0` skips the real sites. `HEADFUL=1` shows Firefox. Raw output: `spikes/S2/results/run-2026-10-06-headless.json` (every row, the event page's records and the server's request log).

- **Firefox.** Started with the e2e launcher (`extension/e2e/firefox.ts`: LaunchServices on macOS, WebDriver BiDi, temporary profile). The spike extension (`spikes/S2/ext/`) is installed as a temporary add-on. Its manifest is the production manifest's permission model (`menus`, `activeTab`, `scripting`, `optional_host_permissions: ["<all_urls>"]`, no `host_permissions`, default MV3 CSP), plus `tabs`, `cookies`, `webRequest` and `webRequestBlocking` for the experiments.
- **Profile prefs.** The Puppeteer profile template turns Total Cookie Protection off (`cookieBehavior0`). The runner sets `network.cookie.cookieBehavior` = 5 and `browser.contentblocking.category` = `custom`. Effective values, read from the browser: `cookieBehavior` 5, `extensions.webextOptionalPermissionPrompts` true (the real prompt shows), `network.cookie.sameSite.laxByDefault` false, `network.cookie.sameSite.noneRequiresSecure` true, `privacy.userContext.enabled` true. Row E0 confirms partitioning: a cookie set in a third-party context is stored with `partitionKey.topLevelSite`.
- **Fixtures.** `spikes/S2/server.ts`: HTTPS with a self-signed certificate (trusted through the same override that WebDriver `acceptInsecureCerts` uses), plus plain HTTP on a second port for the `http://` rows. Host names through `network.dns.localDomains`: `page.test` (pages), `cdn.test` (a different site), `img.page.test` (same site as the page). Each image has unique bytes. The server logs `Cookie`, `Referer`, `Origin`, `Sec-Fetch-*`, `Accept` and the sha256 of what it served. "bytes" in the tables means the sha256 of the bytes the extension received equals the sha256 of the served file.
- **Menu clicks.** A BiDi right-click on the image opens Firefox's real content context menu. The runner then sends the `command` event to the extension's menu item from the browser window (BiDi chrome scope). That runs the same Firefox code as a mouse click on the item: it grants `activeTab`, builds the click info and calls `menus.onClicked`. Firefox source (`browser/components/extensions/child/ext-menus.js` in 157) runs every `menus.onClicked` listener inside `withHandlingUserInput`, whatever started the click. A physical click is the manual check M1.
- **Permission prompt.** Answered by clicking the Allow or Deny button of Firefox's `addon-webext-permissions` panel from the browser window. The prompt text is read from the same notification.
- **Stopped event page.** Stopped with the call behind about:debugging "Terminate background script" (`extension.terminateBackground()`), then the menu item was clicked.
- **Real sites.** One image from each of `en.wikipedia.org/wiki/Firefox` (`thumb.wikimedia.org`), `www.flickr.com/explore` (`live.staticflickr.com`) and `www.pixiv.net/ranking.php` (`i.pximg.net`, hotlink-protected). The reference bytes come from a Node `fetch` of the same URL with no cookies (with `Referer: https://www.pixiv.net/` for pixiv). One or two requests per image.

## Result

### 1. `permissions.request` from `menus.onClicked`

| Id | Case | Outcome |
| --- | --- | --- |
| C2 | Request the image origin as the first call in the listener; user clicks Deny | Prompt shown: "S2 spike requests additional settings" · "Access your data for sites in cdn.test domains" · Allow / Deny. Resolves `false` |
| C3 | Same; user clicks Allow | Resolves `true`. Route 2 then gets the exact bytes (C3b) |
| C4 | Request `<all_urls>` while the event page was stopped; user clicks Allow | The click started the event page (1 ms before the listener ran). Prompt shown: "Access your data for all websites". Resolves `true` |
| C5 | Request `<all_urls>` again | No prompt. Resolves `true` |
| C1 | Request after one `await` in the listener | Rejected: "permissions.request may only be called from a user input handler" |
| B7 | Request from `runtime.onMessage` (no gesture) | Rejected with the same message |

The user-input flag covers only the synchronous part of the listener. Firefox keeps the event page alive while the prompt is open (`background-script-idle-waituntil`, reason `permissions_request`).

### 2. Cookies under Total Cookie Protection, and container tabs

Event-page `fetch(url, { credentials: 'include' })` with host permission:

| Id | Cookie | Outcome |
| --- | --- | --- |
| E1 | Set first-party on the image's site (top-level visit), no SameSite | bytes. The request carried `c1p=1; clax=1; cstrict=1` |
| E2, E3 | Same, `SameSite=Lax` and `SameSite=Strict` | bytes (both sent) |
| E1b | First-party cookie, `credentials: 'omit'` | HTTP 403 |
| E4b | Set by the image host in a third-party context under `page.test` (partitioned); the image loads in the page (E4a) | HTTP 403. Only the unpartitioned cookies were sent |
| E5b | Set by the page's script, image on the same origin | bytes |
| E6b | Set by the page's script for its site (`Domain=page.test`), image on `img.page.test` | bytes |
| F1a | Set by the page inside a container tab (`firefox-container-6`), image on the same site; the image loads in that tab (F0) | HTTP 403 |
| E4c, F2 | Same cookies, read with `cookies.getAll({ url, partitionKey })` or `cookies.getAll({ url, storeId })` and set as `Cookie` through blocking `webRequest` on that one request | bytes |

The event page uses the default container's unpartitioned cookie jar. It sends every first-party cookie of the image's site, including Lax and Strict. It never sends partitioned cookies or container cookies. With host permission the server saw `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: cors`, no `Origin`, no `Referer` and `Accept: */*` (D1).

### 3. Referer and hotlink protection

| Id | Request | Outcome |
| --- | --- | --- |
| D6a | Fixture that needs the page as Referer; plain event-page fetch | HTTP 403. The server saw no Referer |
| D6c | `fetch(url, { referrer: pageUrl })` | bytes. Firefox accepts a cross-origin `referrer` from the event page. The server saw the page origin (`https://page.test:<port>/`), as the page's own image request sends |
| D6f | Same, plus `referrerPolicy: 'unsafe-url'` | bytes. The server saw the full page URL |
| D6e | `referrer` set to another site | HTTP 403 (the server saw that site) |
| D6b | Blocking `webRequest.onBeforeSendHeaders` sets `Referer` on the one request that carries a marker header (header removed in the listener) | bytes. The listener saw the extension's own request (`tabId` -1, `type` xmlhttprequest, `originUrl` the generated background page) |
| D6d | Fixture that allows an empty Referer | bytes with no change |
| G-pixiv-a / -d / -b | `i.pximg.net` (no CORS headers; 403 without a pixiv Referer) | plain fetch HTTP 403; `referrer: 'https://www.pixiv.net/'` bytes; `webRequest` Referer bytes |

Hotlink-protected images do not need blocking `webRequest`. The `referrer` option of `fetch` is enough.

### 4. Routes per fixture (all rows)

Permission column: "none" = fresh install; "activeTab" = granted by the menu click, no host permission; "origin" = per-origin grant; "all" = `<all_urls>`.

| Id | Fixture | Route | Permission | Outcome |
| --- | --- | --- | --- | --- |
| B1, B2 | Cross-origin, no CORS headers | 2 `include` / `omit` | none | NetworkError |
| B3 | Cross-origin, `Access-Control-Allow-Origin: *` | 2 `omit` | none | bytes |
| B4 | Same | 2 `include` | none | NetworkError (credentials with `*`) |
| B5 | Any tab | 1 `executeScript` | none | "Missing host permission for the tab" |
| B6 | Any tab | 4 `captureVisibleTab` | none | "Missing activeTab permission" |
| B8a | Cross-origin, no CORS | 1 MAIN-world fetch | activeTab | NetworkError (page CORS rules) |
| B8b | Same | 2 `include` | activeTab | NetworkError |
| B8c | Same | 4 `captureVisibleTab` with `rect` and `scale` | activeTab | 320×200 PNG for the 320×200 CSS px image |
| B9, B10 | Same tab 3 s after the click, no gesture | 4 capture; 1 `executeScript` | activeTab | both work |
| B12 | Same tab after it navigated | 4 capture | activeTab | "Missing activeTab permission" |
| B11a | Same-origin image | 1 MAIN-world fetch | activeTab | bytes |
| B11b | Same-origin image | 2 `include` | activeTab | NetworkError (activeTab does not grant fetch) |
| C3b | Cross-origin, no CORS | 2 `include` | origin | bytes |
| D1, D1b | Cross-origin, no CORS / with `*` | 2 `include` | all | bytes |
| D2a | `blob:` image | 1 MAIN-world fetch, `ArrayBuffer` returned through `executeScript` | all | bytes |
| D2b | `blob:` image | 1 content-script (ISOLATED) fetch | all | bytes |
| D2c | `blob:` image | 2 (event page) | all | NetworkError (the blob URL belongs to the page) |
| D2d | `blob:` revoked after load | 1 MAIN-world fetch | all | NetworkError |
| D2e | `blob:` revoked after load | 1 canvas re-encode | all | Same 320×200 size, different bytes (2,774-byte PNG; the served file is 105,764 bytes): `page_local_reencoded` |
| D2f, D2g | `data:` image | 2; 1 MAIN | all | bytes |
| D3 | Same-origin image | 1 MAIN | all | bytes |
| D4a | Signed URL, expires 30 s after page load | 2 at the click | all | bytes |
| D4b | Signed URL, expires 3 s after load | 2 at 4 s | all | HTTP 403 |
| D5 | Lazy `img` with `srcset`, below the fold, not loaded | 2 of the largest candidate | all | bytes of the 1600w file. `currentSrc` was "" and `complete` false, so the candidate comes from parsing `srcset` |
| D7a | Element screenshot, `#box` rgb(10,200,30), 120×60 CSS px | 4 `rect`, `scale` = dpr 1 | all | 120×60, centre pixel (10,200,30) |
| D7b | Same | 4 `rect`, `scale` 2 | all | 240×120, centre pixel (10,200,30) |
| D7c, D7d | Same, devicePixelRatio 2 (`layout.css.devPixelsPerPx`) | 4 `rect`, `scale` = dpr; and no `scale` | all | 240×120 both. The default scale is the devicePixelRatio |
| D8a | `http://` image, host has no HTTPS | 2 | all | NetworkError. Console: "Content-Security-Policy: Upgrading insecure request … to use 'https'". No request reached the HTTP port |
| D8b | Same | 2 in a copy with `content_security_policy.extension_pages: "script-src 'self'"` | all | bytes |
| D8c | The CSP copy, `host_permissions: ["<all_urls>"]` | temporary install | — | Granted at install |
| D8d, D8e | `http://` page with an `http://` cross-origin image | 1 MAIN; 4 | menu click | NetworkError; screenshot works |
| E4d, E4e | Cross-site image gated by a partitioned cookie | 1 MAIN; 2 | menu click, all | NetworkError; HTTP 403 |
| E5a | Same-origin image gated by a page cookie | 1 MAIN | menu click | bytes |
| E6a | Same-site subdomain image gated by a page cookie | 1 MAIN | menu click | NetworkError (cross-origin, no CORS); route 2 works (E6b) |
| F1b, F1c | Container tab, same-site image gated by a container cookie | 1 MAIN; 4 | menu click, all | NetworkError; screenshot works |
| G-wikipedia-a, G-flickr-a | Real CDN images (`ACAO: *`) | 2 `include` | all | bytes (equal to the Node fetch) |
| G-wikipedia-c, G-flickr-c | Same | 2 `omit` | none | bytes |
| G-pixiv-c | `i.pximg.net` (no CORS) | 2 `omit` | none | NetworkError |

Route 3 (`fetch-url`) was not run. It refuses loopback and private addresses (`private_address`, `deno:fetch-url` in WP-0.10), and the `.test` names resolve only inside Firefox, so no local fixture can reach it. On the real sites, a cookieless request without Referer (what `fetch-url` sends) got the same bytes as route 2 for Wikimedia and Flickr, and HTTP 403 for pixiv.

### `06` acceptance fixtures

| Fixture | S2 result |
| --- | --- |
| Cross-origin image without CORS headers | Route 2 with a host permission (per-origin or `<all_urls>`): exact bytes (C3b, D1). Without one: NetworkError |
| `blob:` URL image | Route 1, MAIN world, exact bytes (D2a). A revoked `blob:` gives only a canvas copy (`page_local_reencoded`, D2e) |
| Signed URL that expires 30 s after page load | Route 2 at the click: exact bytes (D4a). A late fetch gets 403 (D4b) |
| Cookie-gated image (cookie set by the fixture page) | Route 2 with cookies when the cookie is first-party for the image's site: same origin (E5b) or same site (E6b). Documented fall-through: a cookie set in a third-party context (partitioned, E4e) or only in a container tab (F1a) is not sent; route 4 is offered (F1c) |
| Host permission denied | The click still grants activeTab: route 1 works for `blob:`, `data:` and same-origin images (B11a); route 2 works only for images with `Access-Control-Allow-Origin: *` and `credentials: 'omit'` (B3, G-*-c); route 3 is tried; route 4 works (B8c) and still works when the user picks it later, until the tab navigates (B9, B12) |
| Firefox killed right after "Saved" | Not an acquisition-route question. Covered by `e2e:offline_save` and `e2e:acquire_routes` in WP-1.1 |
| Offline save, restart, reconnect | Same: WP-1.1 `e2e:offline_save` |
| Lazy-loaded image with `srcset` | Largest candidate from parsing `srcset`, then route 2: exact bytes (D5) |

## Decision

`06` and the WP-1.1 design notes now say:

1. **Permission request at the click.** In `menus.onClicked`, call `permissions.request` as the first API call, before any `await`, when the image is a cross-origin `http(s)` URL. Request the image origin (the per-origin fallback in `06`). Do not check `permissions.contains` first: that needs an `await`, after which the request is rejected. When the permission is already granted, `request` resolves `true` without a prompt. This works when the click starts a stopped event page. Firefox's prompt says only "Access your data for sites in <domain> domains". The HUD gives the reason. `<all_urls>` from onboarding or the options page stays the main path.
2. **Route 2 request.** `fetch(url, { credentials: 'include', referrer: pageUrl })`. The `referrer` option passes Referer-based hotlink checks with the page origin, as the page itself sends. No `webRequest` permission. Without host permission (denied), try `credentials: 'omit'` once: CORS-enabled CDNs return the exact bytes.
3. **Cookies.** Route 2 carries only the default container's first-party cookies. Partitioned cookies and container-tab cookies fall through to routes 3 and 4. The Cookie injection technique (E4c, F2) works but needs `cookies`, `webRequest` and `webRequestBlocking`. It is an open item in `21`, not part of WP-1.1.
4. **Route 1.** `scripting.executeScript({ world: 'MAIN' })` returns the `ArrayBuffer` straight to the event page; no content-script hop is needed. The menu click's activeTab is enough. A revoked `blob:` falls back to a canvas copy labeled `page_local_reencoded`.
5. **Route 4.** `tabs.captureVisibleTab(windowId, { format: 'png', rect, scale: devicePixelRatio })` crops in Firefox; `rect` is in page CSS px, after `scrollIntoView`. The click's activeTab lasts until the tab navigates, so "Save a screenshot instead" works without a new gesture.
6. **`http://` images.** The default MV3 extension CSP upgrades them to `https://`. WP-1.1 sets `content_security_policy.extension_pages` to `"script-src 'self'"` in `extension/manifest.json` so `http://`-only hosts work.

Docs changed: `06` (routes, permission prompts, fixture table), `01` (Unverified list, Verified assumptions), `11` (WP-1.1 design notes), `12` (WP-2.16 and WP-2.17 design notes: hover-save cannot prompt at its click; the picker page requests in its own click handler), `21` (open items).

## Follow-ups

- Route 3 cannot fetch hotlink-protected images: `fetch-url` sends no Referer (pixiv: 403). If WP-1.1 wants route 3 for them, `fetch-url` needs an optional referrer parameter under the fetch policy (WP-0.10 owner). Open item in `21`.
- Route 2 sends `Accept: */*`. A CDN that picks the format from `Accept` can return a different format than the page showed. Not tested on such a CDN. WP-1.1 keeps `*/*` (the original file) unless a fixture shows a problem.
- Firefox 157 grants MV3 `host_permissions` at temporary install (D8c, also seen in S5). WP-1.1 e2e tests can grant `<all_urls>` through the real prompt (menu click, then the panel's Allow button from chrome scope, as `spikes/S2/lib.ts` does) to keep the production manifest.
- The `menus.onShown` event could read the permission state before the click and avoid a prompt for CORS-enabled images. Not tested.

## Manual checks (pending user)

Setup: from the repo root, `pnpm --filter @saver/extension exec web-ext run --source-dir "$PWD/spikes/S2/ext" --firefox /Applications/Firefox.app/Contents/MacOS/firefox`. The "S2 spike" toolbar button opens the results page (click Refresh after each step). Record the date, Firefox version and outcome here.

- **M1 — physical click and prompt (pending user).** Open any page with an image from another site (for example `https://en.wikipedia.org/wiki/Firefox`). Right-click the image > "S2 spike" > "S2 request image origin (sync)". Expected: the permission prompt opens; click Deny; the result shows `value: false`. Repeat and click Allow: `value: true`. In about:debugging > This Firefox > S2 spike, click "Terminate background script", then repeat with "S2 request all sites (sync)" and Allow: `value: true`. Then "S2 request after await": `ok: false` with "may only be called from a user input handler".
- **M2 — signed-in container tab (pending user).** Do M1 first, so that the spike has "all websites". In a container tab, sign in to a site whose images need the session cookie (for example a private photo in a web mail or a forum attachment). Right-click such an image > "S2 spike" > "S2 acquire image". Expected: `route2Include` does not return the image (status 401 or 403, or a `contentType` that is not an image), and `screenshot` has a width and height. Record the site and the result.
- **M3 — Retina screenshot (optional).** On a Retina display, right-click an image > "S2 acquire image". Expected: `screenshot.width` = 2 × `rect.width`.
