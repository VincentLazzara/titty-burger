# Acceptance sweep runbook (WP-5.1)

Human-run. You run one entry per spec behavior check, `SWEEP-01` to `SWEEP-26`, on the surfaces it names. Each entry maps to the same-numbered section of `docs/dev-plan/20-acceptance-matrix.md` (`SWEEP-nn` is `TEST-nn`). The check and pass text below come from that file. If they differ, the matrix wins.

Run this after every Phase 1 to 4 WP is done and `M1` and `P3` passed. The agent cannot run it: it needs your accounts, two Macs, an iPhone and the hosted services.

Evidence: `checklist:SWEEP-*`. Pass means every entry passed after fixes.

## 1. Before you start

### 1.1 Devices and accounts

| Need | Detail |
| --- | --- |
| Mac A | Firefox 140 or later with the signed extension, and the Mac app (Developer ID build). |
| Mac B | A second Mac, Mac app, a different Apple account from Mac A (TEST-12). |
| iPhone | iOS 17 or later, TestFlight build, a third Apple account. |
| Google account 1 | The library under test, signed in on all three devices. |
| Google account 2 | For `SWEEP-20` and `SWEEP-24`. Add it as a test user if the OAuth consent screen is in "Testing" mode. |
| Hosted project, worker | Running, with APNs set up (`docs/ops/supabase-setup.md`). |
| Browser | Firefox only. |

Record the Apple account used on each device (by role, not by address): Mac A ______, Mac B ______, iPhone ______.

### 1.2 Builds

| Item | Build id (commit, version, build number) |
| --- | --- |
| Extension (signed XPI) | |
| Mac app on Mac A | |
| Mac app on Mac B | |
| iPhone app | |
| Worker image | |
| Hosted project: migration level | |

### 1.3 Tools

- Fixture server and network tools: `docs/ops/m1-acceptance.md` section 1.3 (fixture server, Network Link Conditioner, cut the network, server check).
- Block a site, test lots, fixture aliases: `docs/ops/p3-acceptance.md` section 1.3.
- Start state: all devices signed in with account 1 and synced. Note the item count on each device: ______.

## 2. Entries

For every entry record in section 4: pass or fail, date, devices with OS versions, what you saw. On a failure, do not fix it in place: the agent adds a fix WP in `progress.md` and you run the entry again. Automated evidence for the same TEST is listed in the matrix; this sweep covers the real-device part.

### SWEEP-01 — Save a page to Apartment and attach a note (TEST-01)

**Check:** Save a page to Apartment and attach a note.

**Pass condition:** The chosen collection contains the saved page with its source and note intact.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Firefox: open any article page. Right-click > save page to the collection Apartment (or the popup bookmark action). Add a note.
2. Mac and iPhone: open Apartment.
3. Record the result in section 4.

### SWEEP-02 — Draw a snip, release, add a caption, and save (TEST-02)

**Check:** Draw a snip, release, add a caption, and save.

**Pass condition:** The saved image matches the chosen region and retains the caption; it is not replaced by the whole page.

**Surfaces:** Firefox, Mac

Steps:

1. Firefox: start the region snip. Drag a region that covers about a third of the page. Release, type a caption, Save.
2. Mac: use the Mac snip shortcut over another app, with the same steps.
3. Open both items. Compare the image with the region you drew.
4. Record the result in section 4.

### SWEEP-03 — Quick note beside a page; Save and Cancel (TEST-03)

**Check:** Open a quick note beside a page; try Save and Cancel.

**Pass condition:** The page stays visible. Save adds the note; Cancel does not create a saved note.

**Surfaces:** Firefox, Mac

Steps:

1. Firefox: open the quick note beside a page. Type text, press Save. Open it again, type other text, press Cancel.
2. Mac: do the same with the quick-capture panel (shortcut).
3. Check the page stays visible during the note. Check the library: the first note is there, the cancelled one is not. Also close the note without Save or Cancel and reopen: the draft returns.
4. Record the result in section 4.

### SWEEP-04 — Manual tag and an explicit rule (TEST-04)

**Check:** Add a manual tag and apply an explicit source/type rule.

**Pass condition:** Tags show whether the user or a rule added them, remain editable, and appear consistently on other devices.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Add the manual tag `sweep` to an item on the Mac. Create a rule (source host = the test site, type = image) and save an image from that site.
2. Open both items on Mac and iPhone.
3. Record the result in section 4.

### SWEEP-05 — Several images on the copy/paste shelf (TEST-05)

**Check:** Select several images for the copy/paste shelf.

**Pass condition:** The selected items and chosen order remain clear. The agreed reuse action uses those images, not just the last one.

**Surfaces:** Mac

Steps:

1. Mac: select three images in the library in a chosen order (3, 1, 2). Put them on the copy/paste shelf. Use the reuse action (copy, then paste into Notes or Mail).
2. Record the order shown and the pasted result.
3. Record the result in section 4.

### SWEEP-06 — Auction listing with details missing (TEST-06)

**Check:** Save an auction listing with some details missing.

**Pass condition:** Keep the item and available context. Unknown details are visibly missing, not invented; correction is possible.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Save a HiBid lot (or a fixture alias with missing fields: no location, no bid).
2. Open it on Mac and iPhone. Edit one Unknown value and save the edit.
3. Record the result in section 4.

### SWEEP-07 — A tracked listing changes its bid or ending time (TEST-07)

**Check:** A tracked listing changes its bid or ending time.

**Pass condition:** Show the latest known value and its freshness. The reminder follows the chosen changed-ending-time behavior.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Track a lot. Change its bid or end time (fixture alias, or a live lot that moves). Wait one refresh.
2. Check the freshness label and the reminder time on Mac and iPhone. Steps in detail: `docs/ops/p3-acceptance.md` `P3-03` and `P3-06`.
3. Record the result in section 4.

### SWEEP-08 — Amazon item without price history or comparables (TEST-08)

**Check:** Open a saved Amazon item without price history or comparables.

**Pass condition:** The item is still saved. Missing coverage is explained; the app's own observations are not presented as a complete history.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Save an Amazon item on a product with no Keepa history (no Keepa key set, or an obscure ASIN) and no comparables.
2. Open it on Mac and iPhone. Read the text about missing coverage. Check that your own visits are not shown as a full history.
3. Record the result in section 4.

### SWEEP-09 — Cleaned product in the gallery and item detail (TEST-09)

**Check:** Open a cleaned product in the gallery and item detail.

**Pass condition:** The card uses the isolated item, consistent framing, and soft shadow. The original photo and source remain accessible.

**Surfaces:** Mac, iPhone

Steps:

1. Open the gallery on Mac and iPhone with a polished item. Open its detail. Switch Use original on and off.
2. Record the result in section 4.

### SWEEP-10 — Article prepared for offline, then disconnect (TEST-10)

**Check:** Save an article, finish offline preparation, and disconnect.

**Pass condition:** The article text and saved images remain readable. Incomplete captures are not labeled ready.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Firefox: save an article with images. Wait for the item to say it is prepared. On the Mac and the iPhone turn Wi-Fi off. Open the article.
2. Also save an article and turn the network off before preparation ends. The item must not say ready.
3. Record the result in section 4.

### SWEEP-11 — Video and its text version (TEST-11)

**Check:** Save a video and request its text version.

**Pass condition:** Keep the source with the resulting text. If text is unavailable, explain that without deleting the saved video link.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Firefox: save a video page with a transcript. Request the text version. Wait for the worker.
2. Save a video with no transcript. Request the text version. Check the message and that the video link stays.
3. Record the result in section 4.

### SWEEP-12 — Two Macs and an iPhone, different Apple accounts (TEST-12)

**Check:** Use the same Google account on two Macs and an iPhone, with different Apple accounts.

**Pass condition:** The same items, original and polished images, notes, tags, and collections appear. Turn the first Mac off; the other devices still work.

**Surfaces:** two Macs, iPhone, Firefox

Steps:

1. Sign in to the same Google account on Mac A, Mac B and the iPhone. Use a different Apple account on each (System Settings > Apple Account; record them as A, B, C).
2. Save items on Mac A with images, notes, tags, a collection and a polished image. Check all appear on the other two.
3. Shut down Mac A. Open the items on Mac B and iPhone. Original and polished images must open.
4. Record the result in section 4.

### SWEEP-13 — Hover-save without leaving the page (TEST-13)

**Check:** Hover-save an image without leaving the page.

**Pass condition:** Save the selected image and available source. Show saved, waiting, or retry feedback without navigating away.

**Surfaces:** Firefox

Steps:

1. Firefox: on a page with images, hover an image and click the hover-save control.
2. Check the page URL does not change. Check the HUD: saved, waiting or retry. Use Network Link Conditioner 100% loss to see the waiting or retry state.
3. Record the result in section 4.

### SWEEP-14 — Three images from a page with many (TEST-14)

**Check:** Choose three images from a page with many images.

**Pass condition:** Only those three are saved. Show an individual outcome if any one cannot be captured.

**Surfaces:** Firefox

Steps:

1. Firefox: open a page with many images. Open the multi-image picker, choose three, Save.
2. Check the library has exactly three new items. Block one image host (hosts file) and repeat: one outcome must show a failure.
3. Record the result in section 4.

### SWEEP-15 — Capture with the browser closed and another app in front (TEST-15)

**Check:** Close the browser and invoke capture while another Mac app is open.

**Pass condition:** Selection, preview, note, and save work while our Mac app is running. Denied permission or shortcut conflicts get a useful message.

**Surfaces:** Mac

Steps:

1. Mac: quit Firefox. Bring another app (Notes) to the front. Press the capture shortcut. Select a region, add a preview note, Save.
2. Deny Screen Recording in System Settings > Privacy and run it again: read the message. Set the same shortcut in another app to cause a conflict: read the message.
3. Record the result in section 4.

### SWEEP-16 — Share sheet, close it, lose connectivity (TEST-16)

**Check:** Save from the iPhone share sheet, close it, and lose connectivity.

**Pass condition:** A confirmed save is still there when the app reopens; it reaches the other devices after syncing can finish.

**Surfaces:** iPhone

Steps:

1. iPhone: in Safari share a page to the app. Close the share sheet at once. Turn on airplane mode. Open the app.
2. Check the item. Turn airplane mode off. Check it reaches the Mac.
3. Record the result in section 4.

### SWEEP-17 — Save an image offline, reopen, reconnect (TEST-17)

**Check:** Save an image offline, reopen the app, and reconnect.

**Pass condition:** Keep one saved item and its image; do not require the user to save it again or create duplicates.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Firefox: turn Wi-Fi off. Save an image. Quit and reopen Firefox. Turn Wi-Fi on. See also `docs/ops/m1-acceptance.md` `M1-02` and `M1-03`.
2. Mac app and iPhone: save an image offline in the app, force-quit, reopen, reconnect.
3. Check one item and one image each time; check the server for duplicates (query in the M1 runbook).
4. Record the result in section 4.

### SWEEP-18 — Same note edited offline on two devices (TEST-18)

**Check:** Edit the same note offline on two devices, then reconnect.

**Pass condition:** Both versions survive with a clear way to choose or combine them.

**Surfaces:** Mac, iPhone

Steps:

1. Make a note on the Mac. Sync it to the iPhone. Turn both offline. Edit the note on each in different ways. Turn both online.
2. Check that both versions are kept and that the conflict screen lets you choose or combine.
3. Record the result in section 4.

### SWEEP-19 — Delete while another device is offline (TEST-19)

**Check:** Delete an item while another device is offline, then reconnect that device.

**Pass condition:** The deleted item does not reappear automatically. An explicit Restore action is needed to bring it back.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Turn the iPhone offline. Delete an item on the Mac (and one saved from Firefox). Turn the iPhone online.
2. The item must not come back. Find it in Recently Deleted and use Restore.
3. Record the result in section 4.

### SWEEP-20 — Switch Google accounts (TEST-20)

**Check:** Switch from one Google account to another.

**Pass condition:** Only the second account's library appears. Search, previews, exports, and pending work do not mix the two libraries.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Use two Google accounts. Make pending work on account 1 (throttled upload, see `m1-acceptance.md` `M1-05`). Switch to account 2 in the extension, the Mac and the iPhone.
2. Search for a word that only account 1 has. Open previews. Export a collection. Check that nothing of account 1 appears. Switch back: pending work resumes.
3. Record the result in section 4.

### SWEEP-21 — iPhone offline article or collection in airplane mode (TEST-21)

**Check:** Make an article or collection available offline on iPhone, then use airplane mode.

**Pass condition:** Prepared content opens normally. Anything not downloaded is clearly marked as needing a connection.

**Surfaces:** iPhone

Steps:

1. iPhone: make an article and a collection available offline. Wait for the prepared state. Turn on airplane mode.
2. Open the prepared content. Open an item that was not downloaded: it must say it needs a connection.
3. Record the result in section 4.

### SWEEP-22 — No excluded features anywhere (TEST-22)

**Check:** Review saving, search, reading, and settings screens.

**Pass condition:** No AI summaries, "ask your library," assistant chat, generated tags/titles, semantic AI search, or Pinterest import flow appears.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Open every saving, search, reading and settings screen in the extension, the Mac app and the iPhone app. Look for AI summaries, ask-your-library, chat, generated tags or titles, semantic search, Pinterest import.
2. Run `make exclusions` and record the result.
3. Record the result in section 4.

### SWEEP-23 — Export a collection (TEST-23)

**Check:** Export a collection and inspect what can be reused.

**Pass condition:** Original files, notes, source links, tags, and collection context are included; polished thumbnails do not replace originals.

**Surfaces:** Mac

Steps:

1. Mac: choose a collection with originals, a note, tags and a polished item. Export it. Open the folder.
2. Check the originals, notes, source links, tags and collection context are present, and that no polished thumbnail replaces an original.
3. Record the result in section 4.

### SWEEP-24 — Sign-in expires with pending work (TEST-24)

**Check:** A sign-in expires with pending work; sign into the same account again.

**Pass condition:** Keep the work and continue syncing. Choosing a different account does not move the pending work into it.

**Surfaces:** Firefox, Mac, iPhone

Steps:

1. Make pending work (see `m1-acceptance.md` `M1-04`). Revoke the session (SQL in that runbook). Wait for the banner on each device.
2. Sign in to the same account: the work syncs. Repeat and sign in to a different account: the work must stay with account 1.
3. Record the result in section 4.

### SWEEP-25 — Auction reminder due with several devices signed in (TEST-25)

**Check:** An auction reminder becomes due while several devices are signed in.

**Pass condition:** Notify the chosen devices according to the user's settings, without unintended repeated notifications.

**Surfaces:** Macs, iPhone

Steps:

1. Sign in on Mac A, Mac B and the iPhone. Create a reminder for chosen devices. Wait for it.
2. Count alerts per device. Steps in detail: `docs/ops/p3-acceptance.md` `P3-06`. Also run `REMINDERS-01` to `REMINDERS-10` from `docs/dev-plan/04-reminders.md`.
3. Record the result in section 4.

### SWEEP-26 — Interrupted sync; another device sees the title but not the image (TEST-26)

**Check:** Interrupt sync while another device can see the title but not the image yet.

**Pass condition:** Show that the image is still arriving. Retrying finishes the same item; no empty card is falsely presented as complete.

**Surfaces:** Mac, iPhone

Steps:

1. Save a large image from Firefox with the upload throttled. Wait until another device shows the item with 'Image still arriving'. Cut the network on the origin Mac.
2. Use Retry on the other device. Check the same item finishes and no empty card looks complete. See `m1-acceptance.md` `M1-03`.
3. Record the result in section 4.

## 3. After the run

1. Fill section 4.
2. Send the table to the orchestrator. It writes one line per entry in `docs/dev-plan/progress.md` (WP-5.1 evidence) and updates the "Result" lines in `docs/dev-plan/20-acceptance-matrix.md`.
3. For each failed entry write what you saw. The orchestrator adds a fix WP, and you run the entry again.

Line format: `checklist:SWEEP-12 pass 2026-10-12 Mac A, Mac B, iPhone (builds as in 1.2)`.

## 4. Results

| ID | Date | Devices (model, OS) | Builds | Result (pass / fail) | What you saw | Fix WP |
| --- | --- | --- | --- | --- | --- | --- |
| SWEEP-01 | | | | | | |
| SWEEP-02 | | | | | | |
| SWEEP-03 | | | | | | |
| SWEEP-04 | | | | | | |
| SWEEP-05 | | | | | | |
| SWEEP-06 | | | | | | |
| SWEEP-07 | | | | | | |
| SWEEP-08 | | | | | | |
| SWEEP-09 | | | | | | |
| SWEEP-10 | | | | | | |
| SWEEP-11 | | | | | | |
| SWEEP-12 | | | | | | |
| SWEEP-13 | | | | | | |
| SWEEP-14 | | | | | | |
| SWEEP-15 | | | | | | |
| SWEEP-16 | | | | | | |
| SWEEP-17 | | | | | | |
| SWEEP-18 | | | | | | |
| SWEEP-19 | | | | | | |
| SWEEP-20 | | | | | | |
| SWEEP-21 | | | | | | |
| SWEEP-22 | | | | | | |
| SWEEP-23 | | | | | | |
| SWEEP-24 | | | | | | |
| SWEEP-25 | | | | | | |
| SWEEP-26 | | | | | | |
