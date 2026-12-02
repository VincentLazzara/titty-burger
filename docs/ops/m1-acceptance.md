# M1 acceptance runbook (WP-1.4)

Human-run. You run the steps `M1-01` to `M1-08` on real devices and record each result with the date, the devices and a pass or fail. The central requirement (spec section 08): a Firefox image save with its source and a note survives interruption and appears with its real content on another Mac and on an iPhone, and the other devices keep the content when the originating Mac is off.

Run this only after WP-1.1, WP-1.2, WP-1.3 and WP-0.11 are done. The agent has no way to run it: it needs your Google accounts, two Macs, an iPhone and the hosted project.

Evidence: `checklist:M1-*`. Pass means all eight steps passed, or each failed step has a fix WP recorded in `progress.md` and was run again.

## 1. Before you start

### 1.1 Devices and accounts

| Need | Detail |
| --- | --- |
| Mac A | Runs Firefox 140 or later with the extension, and the Mac app. |
| Mac B | A second Mac with the Mac app, same Google account, a different Apple account (TEST-12). If you have none, run `M1-06` with the iPhone only, write "iPhone only" in the result, and run it again in WP-5.1. |
| iPhone | iOS 17 or later, the app from TestFlight (not a development build, so the production push and storage paths are the real ones). |
| Google account 1 | The library under test. |
| Google account 2 | For `M1-05`. If the Google OAuth consent screen is in "Testing" mode, add this account first: Google Cloud Console > APIs & Services > OAuth consent screen > Test users. |
| Supabase dashboard | SQL editor access to the hosted project. |

### 1.2 Builds

Fill in before the run. Use `git rev-parse --short HEAD` for the commit.

| Item | Build id (commit, version, build number) |
| --- | --- |
| Extension (signed XPI) | |
| Mac app on Mac A (Developer ID, notarized) | |
| Mac app on Mac B | |
| iPhone app (TestFlight build) | |
| Hosted project: migration level | |

### 1.3 Tools

- **Fixture server** (on Mac A). It serves a page with two images from another origin, with no CORS headers:

  ```
  uv run --script scripts/m1_fixture_server.py
  ```

  It prints, for each image, the size, the dimensions and the SHA-256. Copy those lines into section 4. Open `http://localhost:8100/` in Firefox on Mac A. Other devices use the LAN address it prints. The server runs on the Mac, not on Cloudflare Pages, because the large image must not change between runs and the page needs no HTTPS.

  | Image | Use |
  | --- | --- |
  | `small-1.jpg` (1600 x 1000, about 48 KB) | `M1-01` |
  | `small-2.jpg` | `M1-08` |
  | `large-1.png` to `large-4.png` (3000 x 3000, about 21 MB each) | `M1-02` (`large-1`), `M1-03` (`large-2`), `M1-04` (`large-3`), `M1-05` (`large-4`). The upload lasts long enough to interrupt. `M1-07` downloads the items of `M1-03` and `M1-04`. |

  Every image has different bytes on purpose. Identical bytes saved twice in one account share one Storage object, so the second upload would end at once and the step would test nothing. Save each image once per run. To run a step again, start the server with `--salt 1` (then `--salt 2`, and so on): it makes new bytes and prints new SHA-256 values.

- **Network throttle** (Mac A): Network Link Conditioner. Get "Additional Tools for Xcode" from <https://developer.apple.com/download/all/>, open `Hardware/Network Link Conditioner.prefPane`, add a profile with uplink and downlink 1000 Kbps and 100 ms delay, and switch it on or off in System Settings. It slows the whole Mac, so the Mac app slows too. A 21 MB image then takes about 3 minutes to upload. On the iPhone: Settings > Developer > Network Link Conditioner (Developer Mode must be on).
- **Cut the network** (Mac A): turn Wi-Fi off in the menu bar. For a wired Mac, unplug the cable. Turn it back on to reconnect.
- **Server check** (Supabase dashboard > SQL Editor; it runs with full rights and shows what the server holds). Replace `<email>`. Column names follow `docs/dev-plan/02-data-model-and-sync.md`; adjust them if the migrations differ.

  ```sql
  -- one row per saved image: items, asset state, hash
  select i.id, i.title, i.source_url, a.role, a.state, a.bytes, a.sha256
  from items i join assets a on a.item_id = i.id
  where i.user_id = (select id from auth.users where email = '<email>')
    and a.role = 'original'
  order by i.created_at desc limit 10;

  -- duplicates: more than one item with the same source image
  select a.sha256, count(distinct i.id) as items
  from items i join assets a on a.item_id = i.id
  where i.user_id = (select id from auth.users where email = '<email>') and a.role = 'original'
  group by a.sha256 having count(distinct i.id) > 1;
  ```

  The second query must return no rows after each save. After a step that saves the same image twice on purpose, count the rows by title or time.

### 1.4 Start state

1. Sign in with Google account 1 on Mac A (app and extension), Mac B and the iPhone.
2. In the extension options, allow saving images from any site (the optional `<all_urls>` permission), as the onboarding asks.
3. Note the number of items in each library: ______. The steps below say "one new item".
4. Start the fixture server and open the page on Mac A.

## 2. Steps

For every step record in section 4: pass or fail, the date, the devices with OS versions, what you saw, and a screenshot name when it helps. When a step fails, write what happened and do not fix it in place; the agent adds a fix WP in `progress.md` and you run the step again.

### M1-01 — Save a cross-origin image with a note from Firefox

1. On Mac A open the fixture page. Right-click `small-1.jpg` > "Add to image board".
2. Expected: the HUD shows "Saving" and then "Saved". Type `M1-01 note` in "Add note" and confirm.
3. On Mac A (app), Mac B and the iPhone: open the new item.
4. Pass: all three show the actual image (the blue gradient with the text "M1 SMALL"), the source link to the fixture page, and the note `M1-01 note`.
5. Server check: one row, role `original`, state `uploaded`, `sha256` equal to the value the fixture server printed for `small-1.jpg`.

### M1-02 — Quit Firefox right after "Saved" with the upload still running

1. Switch Network Link Conditioner on (1000 Kbps).
2. On the fixture page save `large-1.png` the same way. When the HUD says "Saved", quit Firefox at once (Cmd-Q).
3. Wait 30 seconds. Record whether the item already appears on Mac B or the iPhone, and with which state. If Firefox was quit before the row left the machine, nothing appears until the restart; that is not a failure of this step.
4. Start Firefox again. Keep the throttle on for 1 minute, then switch it off.
5. Pass: the upload completes without a second save. Every device ends with one item and the real image. The server check shows one row for `large-1.png`, state `uploaded`, `sha256` equal to the printed value. Record how long the upload took after restart.

### M1-03 — Cut the network mid-upload

1. Switch the throttle on. Save `large-2.png` from the fixture page.
2. Wait until Mac B or the iPhone shows the new item as "Image still arriving". This proves the rows were pushed before the bytes.
3. Turn Wi-Fi off on Mac A. Wait 1 minute. Look at Mac B and the iPhone.
4. Expected while the network is off: the item shows its title and source and "Image still arriving from <Mac A>, last seen <time>". No empty card looks complete.
5. Turn Wi-Fi on. Switch the throttle off.
6. Pass: the upload finishes, the other devices show the real image, and there is no duplicate (server duplicate check returns no rows, and exactly one new item for this save).

### M1-04 — Revoke the session with work pending

1. Make the extension hold pending work: switch the throttle on, save `large-3.png`, wait until "Saved".
2. Revoke all sessions of account 1. The plan says "sign out all sessions from the dashboard". The dashboard has no sign-out button for a user that this document can confirm, so run this in the SQL editor (it removes the user's sessions and refresh tokens):

   ```sql
   delete from auth.sessions where user_id = (select id from auth.users where email = '<email>');
   ```

3. The clients notice when the access token is next refreshed (the token lives 1 hour). To skip the wait, shorten the JWT expiry before this step (Dashboard: search the settings for "JWT expiry"; set 300 seconds; set 3600 again after the step) and write down what you changed.
4. Expected: the extension, the Mac app and the iPhone each show a session-expired banner. Nothing is lost: pending items are still listed, unsent work is kept.
5. Sign in again with the same account on each device.
6. Pass: the banner clears and the pending work syncs: one item with the real image on every device.

### M1-05 — Switch to a second Google account with an upload pending

1. Make pending work as in `M1-04` step 1, with `large-4.png`.
2. In the extension, use the account switcher to sign in with Google account 2. Do the same in the Mac app on Mac A and in the iPhone app.
3. Expected: the second library is empty, in the extension, the Mac app and the iPhone. None of account 1's items appear, and the upload of account 1 does not run under account 2. The M1 apps have no search: record "search not available in M1"; the search part of TEST-20 is run in WP-5.1.
4. Server check: account 2 has no rows from account 1 (use account 2's email in the first query).
5. Switch back to account 1 in the extension (and in the apps).
6. Pass: the upload resumes under account 1 and completes: one item, real image.

### M1-06 — Shut down the Mac that ran Firefox

1. Make sure everything from the earlier steps is synced: no pending items on Mac A, and the server check shows state `uploaded` for every original.
2. Shut Mac A down (Apple menu > Shut Down; sleep does not count).
3. On Mac B and on the iPhone open the library and open only the items from `M1-01` and `M1-02`. Leave the items from `M1-03` and `M1-04` unopened for `M1-07`.
4. Pass: each opens with the original image (the dimensions and file size match the fixture list), the note and the source link. Without Mac B, record the iPhone result and write "Mac B not available, repeat in WP-5.1".
5. Start Mac A again.

### M1-07 — Force-quit during a download

1. On Mac B use the `large-2.png` item (`M1-03`), which Mac B has not opened. Switch Network Link Conditioner on at Mac B.
2. Open the item. While the download progress shows, force-quit the Mac app (Cmd-Opt-Esc > Force Quit).
3. Start the app again and open the item.
4. Do the same on the iPhone with the `large-3.png` item (`M1-04`): open it, force-quit from the app switcher during the download, reopen. Use the iPhone's Network Link Conditioner to slow the download.
5. Pass: on both, the download resumes or starts again, the content completes, and the image matches the fixture (size and dimensions).

### M1-08 — Save while the extension is signed out, then sign in

1. Sign the extension out (options page).
2. On the fixture page save `small-2.jpg`.
3. Expected: the HUD says "Saved on this device · Sign in to sync".
4. Sign in with Google account 1.
5. Expected: the extension asks whether to add the saved item to the account.
6. Confirm. Pass: the item syncs, and Mac A, Mac B and the iPhone show it with the real image. Write down the exact prompt text.

## 3. After the run

1. Fill section 4.
2. Send the table to the orchestrator. It writes one line per step in `docs/dev-plan/progress.md` (WP-1.4 evidence) and updates the "Result" lines in `docs/dev-plan/20-acceptance-matrix.md`.
3. For each failed step, write what you saw. The orchestrator adds a fix WP, and you run that step again.

Matrix map:

| Step | Matrix section |
| --- | --- |
| `M1-02` | TEST-17 |
| `M1-03` | TEST-17 and TEST-26 |
| `M1-04` | TEST-24 |
| `M1-05` | TEST-20 |
| `M1-06` | TEST-12 |
| `M1-01`, `M1-07`, `M1-08` | WP-1.4 only (SYS-02, SYS-03, SYS-04) |

Line format for `progress.md`: `checklist:M1-02 pass 2026-10-12 Mac A (MacBook Pro, macOS 26.1), iPhone (15 Pro, iOS 26.0)`.

## 4. Results

Fixture values from the server output:

| Image | Dimensions | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `small-1.jpg` | | | |
| `small-2.jpg` | | | |
| `large-1.png` | | | |
| `large-2.png` | | | |
| `large-3.png` | | | |
| `large-4.png` | | | |

| ID | Date | Devices (model, OS) | Builds | Result (pass / fail) | What you saw | Fix WP |
| --- | --- | --- | --- | --- | --- | --- |
| M1-01 | | | | | | |
| M1-02 | | | | | | |
| M1-03 | | | | | | |
| M1-04 | | | | | | |
| M1-05 | | | | | | |
| M1-06 | | | | | | |
| M1-07 | | | | | | |
| M1-08 | | | | | | |
