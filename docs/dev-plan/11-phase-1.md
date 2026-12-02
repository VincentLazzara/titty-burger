# Phase 1 — M1: one real save, end to end

Goal: prove the central requirement on real devices before building breadth. A Firefox image save with its source and a note survives interruption and appears with its actual content on a Mac and an iPhone; the originating Mac is then turned off and the others keep the content.

Exit: every `checklist:M1-*` step passed and recorded.

---

### WP-1.1 — Image acquisition and minimal save

**Goal:** Saving an image from Firefox stores its real bytes, with honest feedback.

**Spec refs:** CAP-01, CAP-02, CAP-04, TEST-13, TEST-17

**Depends on:** WP-0.9, WP-0.10, WP-0.2

**In scope:**
- `extension/src/acquire/` implementing routes 1–3 and the offered screenshot alternative from `06`.
- Image context menu "Add to image board" saving to Inbox or the remembered collection (the full menu set is WP-2.14).
- Minimal HUD in a content script: "Saving…", "Saved", "Couldn't save the image file · Retry · Save a screenshot instead", and an optional "Add note" field.
- Bytes and rows committed in one Dexie transaction before "Saved"; thumbnail and dominant color; upload through the BlobStore; provenance fields.

**Out of scope:** hover-save, the picker, collections UI.

**Design notes:** Acquire at the click, before the HUD opens. S2 results (`docs/spikes/S2-image-acquisition.md`, routes in `06`):
- In `menus.onClicked`, call `permissions.request({origins: [<image origin>]})` as the first API call, before any `await`, when the image is a cross-origin `http(s)` URL. After an `await` Firefox rejects it ("may only be called from a user input handler"). Do not call `permissions.contains` first. An existing grant resolves `true` with no prompt; a click on a stopped event page works.
- Route 1: `scripting.executeScript({world: "MAIN"})` returns the `ArrayBuffer` to the event page; the click's activeTab is enough. A revoked `blob:` gives only a canvas copy (`page_local_reencoded`).
- Route 2: `fetch(url, {credentials: "include", referrer: <page URL>})`. The `referrer` option passes Referer hotlink checks; no `webRequest` permission. When host permission is denied, try once with `credentials: "omit"` (CORS-enabled CDNs).
- Partitioned cookies and container-tab cookies are not sent; those images fall through to routes 3 and 4.
- Route 4: `captureVisibleTab(windowId, {format: "png", rect, scale: devicePixelRatio})`; no manual crop. The click's activeTab lasts until the tab navigates, so "Save a screenshot instead" needs no new gesture.
- Set `content_security_policy.extension_pages` to `"script-src 'self'"` in `extension/manifest.json`: the default MV3 CSP upgrades `http://` image fetches to `https://`.
- e2e: `clickContextMenuItem` (`e2e/context_menu.ts`) gives a real menu click. To grant a permission through the real prompt, click Allow in the `addon-webext-permissions` notification from chrome scope (`spikes/S2/lib.ts`, `answerPrompt`).

**Files:** `extension/src/acquire/`, `extension/src/content/hud/`, `extension/src/background/menus.ts`, `extension/e2e/acquire_routes.spec.ts`, `extension/e2e/offline_save.spec.ts`.

**Acceptance:**
- `e2e:acquire_routes` — every fixture in `06`; stored sha256 equals the served bytes; no "Saved" when the file was not saved.
- `e2e:offline_save` — save offline, restart Firefox, reconnect: one item, upload completes.
- `vitest:acquire` — route selection and fallback logic.

**Done when:** all three are green.

---

### WP-1.2 — Mac minimal app

**Goal:** A signed-in Mac app that shows synced items with their real content and honest status.

**Spec refs:** LIB-01, LIB-05, SYS-02, SYS-04, TEST-26

**Depends on:** WP-0.8d

**In scope:**
- `SaverMac` target: Google sign-in, account switcher, a simple thumbnail grid (full grid in WP-2.1).
- Detail view: original image (downloaded with progress), source link, note (view and simple edit), sync and content state ("Image still arriving from <device>, last seen <time>").
- Session-expired banner; Needs attention count.

**Out of scope:** organization, search, capture.

**Design notes:** Developer ID, hardened runtime, not sandboxed (proposed default). Local builds can run unsigned until WP-0.11 is done.

**Files:** `apple/SaverMac/`, `apple/SaverMacTests/`, `apple/SaverMacUITests/`.

**Acceptance:**
- `xctest:MacM1UITests` — sign in a local test user; an item pushed by another driver appears; the arriving placeholder becomes the image; the expiry banner shows and clears.
- `xctest:ImageArrivingTests` — the view model shows arriving, not downloaded and complete states for the status fixture cases.

**Done when:** both are green locally.

---

### WP-1.3 — iPhone minimal app

**Goal:** The same as WP-1.2 on touch.

**Spec refs:** LIB-01, SYS-02, SYS-04, TEST-26

**Depends on:** WP-0.8d, WP-0.11

**In scope:** sign-in, account switcher, two-column grid, full-screen detail with source and note, status and arriving states, pull on foreground and Realtime while active.

**Out of scope:** share extension (WP-2.25), organization.

**Design notes:** Development builds use the sandbox APNs environment and TestFlight builds use production; this matters from WP-2.27. Set up the App Group container here so WP-2.25 can share it.

**Files:** `apple/SaveriOS/`, `apple/SaveriOSUITests/`.

**Acceptance:**
- `xctest:IOSM1UITests` — as `xctest:MacM1UITests`, on the iOS simulator.

**Done when:** green, and the app runs on the user's iPhone from TestFlight or a development profile.

---

### WP-1.4 — M1 acceptance (human-run)

**Goal:** The user confirms the vertical slice on real hardware.

**Spec refs:** SYS-02, SYS-03, SYS-04, TEST-12, TEST-17, TEST-20, TEST-24, TEST-26

**Depends on:** WP-1.1, WP-1.2, WP-1.3, WP-0.11

**In scope:** the agent prepares builds, a fixture page reachable from all devices, and the checklist below; the user runs it; results go in `progress.md` and `20-acceptance-matrix.md`.

| ID | Step | Expected |
| --- | --- | --- |
| M1-01 | Save a cross-origin image with a note from Firefox | "Saved"; the Mac app and the iPhone show the actual image, the source link and the note |
| M1-02 | Quit Firefox right after "Saved", with the network throttled so the upload is still running; reopen | the upload completes; one item everywhere (TEST-17) |
| M1-03 | Cut the network mid-upload | other devices show "Image still arriving"; after reconnecting the same item completes, no duplicate (TEST-26) |
| M1-04 | Revoke the session with work pending (sign out all sessions from the dashboard) | banner, nothing lost; signing in again with the same account syncs the work (TEST-24) |
| M1-05 | With an upload pending, switch to a second Google account | the second library shows none of the first account's items, including in search; switching back resumes the upload under the first account (TEST-20) |
| M1-06 | After everything syncs, shut down the Mac that ran Firefox | a second Mac and the iPhone open the item with its original image, note and source (TEST-12) |
| M1-07 | Force-quit the Mac app and the iPhone app during a download; reopen | the download resumes or restarts; content completes |
| M1-08 | Save while the extension is signed out, then sign in | "Saved on this device · Sign in to sync"; after sign-in the user is asked to add it to the account; it syncs |

**Out of scope:** anything beyond the slice.

**Design notes:** use a second Mac for M1-06 if available; otherwise record that M1-06 used the iPhone only, and repeat it in WP-5.1.

**Files:** `docs/dev-plan/progress.md`, `docs/dev-plan/20-acceptance-matrix.md`.

**Acceptance:**
- `checklist:M1-*` — every step above recorded with date, devices and result.

**Done when:** every step passed, or each failure has a fix WP recorded in `progress.md` and has been re-run.
