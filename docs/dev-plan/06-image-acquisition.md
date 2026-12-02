# 06 — Image acquisition

CAP-04, CAP-07, CAP-08, CAP-10, CAP-11, TEST-13, TEST-14, TEST-16, TEST-17.

## Rules

- Acquire bytes at the gesture, before any follow-up UI, because image URLs can expire.
- "Saved" appears only after the bytes and the item's rows are committed locally in one transaction.
- Record provenance on the asset: `acquisition`, `source_image_url`, the page URL and title on the item, the chosen `srcset` candidate, `sha256`, dimensions.
- Keep the highest accessible quality: the largest `srcset` candidate, the natural size rather than the displayed size, the original file rather than a re-encode when one is reachable.
- Never substitute a different image. A screenshot is an alternative the user picks, labeled as a screenshot.

## Firefox routes, in order

Spike S2 (2026-10-06, Firefox 157) checked these routes. Ids in brackets are rows in `docs/spikes/S2-image-acquisition.md`.

1. **Page-local.** `blob:` and `data:` URLs and same-origin images. Fetch the bytes in the page's main world (`scripting.executeScript` with `world: "MAIN"`, Firefox 128+). The function returns the `ArrayBuffer`, and `executeScript` gives it straight to the event page; no content-script hop is needed (D2a). The activeTab grant from the menu click is enough (B11a). The event page cannot fetch the page's `blob:` URL itself (D2c). A `blob:` URL that the page revoked cannot be fetched; then only a canvas copy is possible, stored with `acquisition = page_local_reencoded` (D2d, D2e).
2. **Background fetch.** The event page runs `fetch(url, {credentials: "include", referrer: <page URL>})` under host permission for the image's origin. With host permission Firefox treats the request as same-origin (no CORS check, `Sec-Fetch-Site: same-origin`), so it returns the exact bytes for cross-origin images without CORS headers (C3b, D1). activeTab does not grant this fetch (B11b).
   - **Permission.** Optional host permission `<all_urls>`, requested once from onboarding or the options page ("Allow saving images from any site"). Fallback: a per-origin request from the menu click. Firefox accepts `permissions.request` in `menus.onClicked` only as a synchronous call, before any `await` (C1); it works when the click starts a stopped event page (C4). So the listener calls `permissions.request({origins: [<image origin>]})` first when the image is a cross-origin `http(s)` URL, without a `permissions.contains` check. When the permission is already granted, the call resolves `true` with no prompt (C5). Firefox's prompt says "<extension> requests additional settings · Access your data for sites in <domain> domains" (or "for all websites") with Allow and Deny; the HUD gives the reason. Deny resolves `false` (C2).
   - **Without host permission** (denied): one `fetch(url, {credentials: "omit"})`. Images with `Access-Control-Allow-Origin: *` return the exact bytes (B3; Wikimedia and Flickr, G-*-c). Others fail.
   - **Cookies.** The event page sends the default container's first-party (unpartitioned) cookies of the image's site, including `SameSite=Lax` and `Strict` (E1–E3). It does not send cookies that Total Cookie Protection partitioned (set while the image host was embedded in another site, E4b) or cookies of a container tab (F1a). Those images fall through to routes 3 and 4.
   - **Referer.** The event page sends no Referer by default (D6a). The `referrer` init option is accepted cross-origin and sends the page origin, as the page's own image request does. That passes Referer-based hotlink protection (D6c; pixiv, G-pixiv-d). No `webRequest` permission is needed.
   - **`http://` images.** The default MV3 extension CSP has `upgrade-insecure-requests`, so the fetch goes to `https://` and fails when the host has no HTTPS (D8a). The manifest sets `content_security_policy.extension_pages` to `"script-src 'self'"` (D8b).
3. **Server fetch** (`fetch-url`). Public URLs only, under the server fetch policy (`03`); never for listing hosts. Used when routes 1–2 fail and the URL looks public. It sends no cookies and no Referer, so it does not help with cookie-gated or hotlink-protected images (pixiv: 403).
4. **Screenshot alternative, offered.** When routes 1–3 fail, the HUD shows "Couldn't save the image file" with **Retry** and **Save a screenshot instead**. The item already exists with its source page and image URL and shows Needs attention until the user acts. A screenshot scrolls the element into view and calls `tabs.captureVisibleTab(windowId, {format: "png", rect, scale: devicePixelRatio})` (`activeTab`); Firefox crops to `rect` (page CSS px) at that scale (D7a–D7d). It stores role `screenshot`, `acquisition = screenshot`. The activeTab grant from the menu click stays until the tab navigates, so the button works later without a new gesture (B9, B12).

## Other surfaces

- **Region snip (extension, Mac):** always role `screenshot`; the preview is a draft until Save.
- **Mac import (paste, drag, open panel):** file bytes as-is, role `original`, `acquisition = import`. Pasted bitmap data with no file is stored as PNG.
- **iPhone share sheet:** `loadFileRepresentation` copies the provider's file into the App Group (`accounts/<uid>/blobs/`), then one GRDB transaction commits the item, asset and outbox rows. "Saved" appears only after both. The thumbnail is made from the file with ImageIO downsampling (≤512 px), so the full image is never decoded in the extension. If the source only offers data, it is written to a file first.
- **iPhone Files and Photos import:** `PHPickerViewController` with `loadFileRepresentation` for full-quality originals (HEIC kept as HEIC); document picker for files.

## Multi-image picker

Candidates: `img` (largest `srcset` candidate), `picture` sources, CSS background images, `og:image`. Drop images below the user's minimum size and 1×1 tracking pixels. Dedupe by normalized URL, then by sha256 after fetching. Each selected image runs the routes above and reports its own outcome.

## Acceptance fixtures

Served by the e2e fixture server (`extension/e2e/fixtures/`):

| Fixture | Expected |
| --- | --- |
| Cross-origin image without CORS headers | route 2; stored sha256 equals the served bytes |
| `blob:` URL image | route 1; exact bytes |
| Signed URL that expires 30 s after page load | bytes acquired at the gesture |
| Cookie-gated image (cookie set by the fixture page) | route 2 with cookies when the cookie is first-party for the image's site (same origin or same site). S2 fall-through: a partitioned cookie or a container-tab cookie is not sent; the screenshot alternative is offered |
| Host permission denied | routes 1 then 3 tried (route 2 only with `credentials: "omit"` for CORS-enabled images); then the screenshot alternative is offered; no "Saved" for the image file |
| Firefox killed right after "Saved" | item and bytes present after restart; upload completes |
| Offline save, restart, reconnect | one item; upload completes; no duplicate |
| Lazy-loaded image with `srcset` | largest candidate stored |
