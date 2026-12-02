# Spikes

Small experiments that answer one platform question each before production code depends on it (WP-0.2). Code goes in `spikes/<S#>/` and is not shipped. Each write-up is `docs/spikes/<S#>-<slug>.md` and uses the template below.

## Template

```
# S# — <question>
Date · who ran it · versions (Firefox, macOS, iOS, Xcode, libraries)

## Question
## Method
## Result
<what happened, with numbers, logs or screenshots>
## Decision
<what the plan does now; which docs and WPs changed>
## Follow-ups
```

## Definitions

### S1 — Firefox Google sign-in
- **Question:** Does `identity.launchWebAuthFlow` complete Supabase's Google OAuth with PKCE, and what exact redirect URL does `identity.getRedirectURL()` return for our fixed `gecko.id`?
- **Method:** minimal MV3 extension with supabase-js (`flowType: 'pkce'`, `skipBrowserRedirect: true`), storage adapter over `storage.local`; sign in; restart Firefox; confirm the session survives and refreshes.
- **Pass:** a session is obtained and refreshed after a restart; the redirect URL is recorded and added to the allow-list.
- **Decides:** WP-0.3 allow-list; WP-0.9 auth module.

### S2 — Firefox image acquisition
- **Question:** Which routes in `06` work for each fixture, and under which permissions?
- **Method:** the `06` fixtures on a local server plus three real sites with CDN-hosted images; test the event-page `fetch` with and without `<all_urls>`; `permissions.request` from `menus.onClicked`; cookie-gated images with Total Cookie Protection; a container tab; a hotlink-protected image with and without `Referer` set by blocking `webRequest`; `blob:` through the MAIN world.
- **Pass:** a table of fixture × route × outcome, with byte-equality checks.
- **Decides:** `06` route order and permission prompts; WP-1.1.

### S3 — iPhone share extension persistence
- **Question:** Can the share extension copy a 40 MP photo and a 200 MB video file into the App Group, commit rows, and start a background upload within its memory limit?
- **Method:** minimal share extension using `loadFileRepresentation`, GRDB `DatabasePool` in the App Group, ImageIO thumbnail, background `URLSession` upload to a signed URL; measure peak memory in Instruments; kill the extension right after "Saved".
- **Pass:** peak memory recorded and under the limit; the item survives the kill; the upload completes or resumes from the app.
- **Decides:** WP-2.25 design notes.

### S4 — Notifications
- **Question:** Do APNs alert and wake pushes reach a Developer ID Mac app and an iPhone, and how reliable is the wake push?
- **Method:** test app with `aps-environment`; send alerts and background pushes from a script using the `.p8` key; replace a pending local notification by identifier; sample 20 wake pushes in different device states.
- **Pass:** alerts arrive on both; replacement works; wake delivery rate recorded per state.
- **Decides:** `04` wording; WP-2.27, WP-2.28, WP-3.4.

### S5 — Auction access
- **Question:** For HiBid, LiveAuctioneers and Proxibid: can the event page refresh a saved lot unattended, and can a Mac WKWebView without Firefox cookies load and parse lot pages?
- **Method:** one live lot per site; HiBid GraphQL request from the event page; LiveAuctioneers lot HTML fetch; each lot in a WKWebView with a fresh `WKWebsiteDataStore(forIdentifier:)`; note challenges, WAF blocks and the fields present. Keep request volume to a handful per site.
- **Pass:** the capability table in `05` is filled with observed results.
- **Decides:** `05` capability table; WP-3.2, WP-3.3, WP-4.5, WP-4.6.

### S6 — Cut-out benchmark
- **Question:** Which rembg model gives acceptable cut-outs within the home box's time and memory?
- **Method:** 20 product photos (furniture, shoes, clothing, small objects, cluttered backgrounds); `birefnet-general-lite` and `isnet-general-use` with explicit `model_name`; time, peak RSS and a visual grade per image.
- **Pass:** a recommended default with numbers.
- **Decides:** WP-3.5 model choice and host size.
