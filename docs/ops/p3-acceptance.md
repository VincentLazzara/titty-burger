# Phase 3 acceptance runbook (WP-3.9)

Human-run. You run the steps `P3-01` to `P3-07` on real devices and record each result with the date, the devices and a pass or fail. The agent cannot run it: it needs a Mac, an iPhone, Firefox, your accounts, the hosted project and APNs.

Run this after WP-3.3, WP-3.4, WP-3.5 and WP-3.6 are done and the setup in section 1 is complete.

Evidence: `checklist:P3-*`. Pass means all seven steps passed, or each failed step has a fix WP recorded in `progress.md` and was run again. Steps `P3-06` and `P3-07` include `checklist:REMINDERS-01` and `checklist:REMINDERS-03` (defined in `docs/dev-plan/04-reminders.md`).

## 1. Before you start

### 1.1 Devices and accounts

| Need | Detail |
| --- | --- |
| Mac A | Firefox 140 or later with the signed extension, and the Mac app (Developer ID build). |
| Mac B | Optional. A second Mac with the app. Used in `P3-07` to put "every Mac" to sleep. |
| iPhone | iOS 17 or later, TestFlight build. Notifications allowed. |
| Account | One Google account, signed in on every device. |
| Hosted project | Migrations applied, `send-apns` deployed, Vault and Edge Function secrets set (`docs/ops/supabase-setup.md` section 5). Without them, no push is sent and `P3-06` cannot pass. |
| Worker | Running on the home box (cut-out for `P3-04`). Check its heartbeat in the diagnostics screen (`docs/ops/diagnostics.md`). |

### 1.2 Builds

| Item | Build id (commit, version, build number) |
| --- | --- |
| Extension (signed XPI) | |
| Mac app on Mac A | |
| Mac app on Mac B | |
| iPhone app | |
| Worker image | |
| Hosted project: migration level | |

### 1.3 Test lots

Use a live HiBid timed lot that ends 30 to 90 minutes from now, so the steps run inside its time. Use a different lot for each step that needs an end time. If no lot ends in the window, use a fixture-host alias: debug builds accept fixture-host aliases for recorded pages (`docs/dev-plan/05-listing-refresh.md`), and the page's end time can be set to a time you choose. For each step, write in section 3 which was used: `live` or `fixture <alias>`.

### 1.3.1 Tools

- **Block a site** (`P3-05`): add `0.0.0.0 <host>` and `0.0.0.0 www.<host>` for the lot's host to `/etc/hosts` (`sudo nano /etc/hosts`), then run `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`. Remove the lines to undo. Do it on every Mac and on the iPhone's network (or use Network Link Conditioner "100% Loss" on the iPhone).
- **Network Link Conditioner**: see `docs/ops/m1-acceptance.md` section 1.3.
- **Server check** (Supabase SQL editor; replace `<email>`):

  ```sql
  select i.id, i.title, l.current_bid, l.ends_at, l.last_refreshed_at, l.last_checked_at, l.last_check_error
  from items i join listings l on l.item_id = i.id
  where i.user_id = (select id from auth.users where email = '<email>')
  order by i.created_at desc limit 5;
  ```

  Column names follow `docs/dev-plan/02-data-model-and-sync.md`; adjust them if the migrations differ.

### 1.4 Start state

1. All devices are signed in and synced. Note the item count on each: ______.
2. A remembered collection exists (name it here: ______). Firefox "Save item" is set to use it.
3. Mac A and iPhone: notifications allowed for the app.

## 2. Steps

For every step record in section 3: pass or fail, date, devices with OS versions, lot used, what you saw. On a failure, do not fix it in place: the agent adds a fix WP in `progress.md` and you run the step again.

### P3-01 — Save a live lot from Firefox

1. In Firefox on Mac A open a live HiBid timed lot (ends in 30 to 90 minutes).
2. Click the extension "Save item" action. The remembered collection is the target.
3. Expected: HUD shows "Saved". Open the item on Mac A, Mac B (if used) and the iPhone.
4. Pass: each shows the title, the images, the current bid, the end time, the auction house and the location. A value the page did not give shows "Unknown" with an edit control (check one by opening the item and, if all values are present, note that none were missing). The item is in the remembered collection.
5. Server check: the row has the same current bid and end time as the page.

### P3-02 — Refresh with Firefox open, then with Firefox closed

1. Leave Firefox open on any page for 10 minutes (the lot's bid should change in that time; on a quiet lot use a fixture alias and change the fixture bid).
2. Open the item on Mac A. Expected: the values change, and the card shows "Updated n min ago" with n small and rising. The source of the refresh is Firefox.
3. Quit Firefox (Cmd-Q). Leave the Mac app running. Wait the refresh cadence for the lot (the time from the item's cadence label; a lot that ends in under 1 hour refreshes more often than a later one).
4. Pass: with Firefox open, the values refresh with "Updated n min ago". With Firefox closed, the Mac app refreshes and the item shows the Mac app as the source. Record the cadence and the time between refreshes.

### P3-03 — End time changes

1. On the lot of `P3-01` set a reminder "30 min before the end" and an absolute reminder "at <time 20 min from now>" for the same item, both for all devices. Wait for both to sync to the iPhone.
2. Change the end time: let a soft close extend it on a closing live lot; or set an override in the item detail (Edit end time); or change the fixture alias time. Write down which.
3. Expected on Mac A and the iPhone: the item shows "End time changed" in the reminder section. Do not look for it on the card.
4. Pass: the relative reminder moves with the end time on the Mac and on the iPhone (its time in the reminder section is the new end time minus 30 min). The absolute reminder keeps its time. Check the iPhone's pending notifications by opening the item on it.

### P3-04 — Polished card

1. Save a lot whose first image is a product photo. Wait for the worker (usually under 5 minutes after the original upload; check the diagnostics screen).
2. Expected: the card on Mac A and the iPhone changes from the original to the cut-out image (isolated item, neutral backdrop, soft shadow).
3. Open the detail. Pass: the original photo and the source link are shown. "Use original" switches the card back to the original on both devices. Turn it off again.

### P3-05 — Site blocked

1. Block the lot's host as in section 1.3.1 on Mac A and the iPhone. Close Firefox so only the apps refresh.
2. Wait one refresh cadence. Open the item.
3. Pass: it shows "Updated <time> ago · check failed <time> ago". The "Updated" time is the last good refresh, not the check time. No value is shown as fresh (no "Updated just now"). Record the exact text.
4. Remove the block. Expected: the next check clears "check failed" and updates the time.

### P3-06 — Reminder fires (REMINDERS-01 and REMINDERS-03)

1. Create a reminder on Mac A for the lot: 10 minutes from now (absolute time or a preset), target all devices. Let the iPhone sync (open the app once). Do not touch anything else.
2. Wait. Pass for the first run (`REMINDERS-01`): the iPhone and the Mac each show exactly one alert, and neither shows a second one from push. Record the time each alert arrived.
3. Create a second reminder "15 minutes before the end" on a lot that ends in about 40 minutes. Change the end time (override) 20 minutes before the reminder, with the iPhone online.
4. Pass for the second run (`REMINDERS-03`): one alert per targeted device at the new time, none at the old time. The alert text names the item and the end time.
5. Record in the result: Mac build had an APNs token (Developer ID build) yes or no.

### P3-07 — Everything off, then the iPhone

1. Quit Firefox. Put every Mac to sleep (Apple menu > Sleep). Wait 30 minutes (longer than one refresh cadence).
2. Open the iPhone app. Open the item.
3. Pass: values show their last update time ("Updated <n> min ago" with n at least 30), not a fresh label. A reminder alert that came in this time says "as of <time>" with the time of the last known values.

## 3. After the run

1. Fill section 4.
2. Send the table to the orchestrator. It writes one line per step in `docs/dev-plan/progress.md` (WP-3.9 evidence) and updates the "Result" lines of TEST-06, TEST-07, TEST-09 and TEST-25 in `docs/dev-plan/20-acceptance-matrix.md`.
3. For each failed step write what you saw. The orchestrator adds a fix WP, and you run the step again.

Line format for `progress.md`: `checklist:P3-04 pass 2026-10-12 Mac A (MacBook Pro, macOS 26.1), iPhone (15 Pro, iOS 26.0)`.

## 4. Results

| ID | Date | Devices (model, OS) | Builds | Lot (`live` or `fixture <alias>`) | Result (pass / fail) | What you saw | Fix WP |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P3-01 | | | | | | | |
| P3-02 | | | | | | | |
| P3-03 | | | | | | | |
| P3-04 | | | | | | | |
| P3-05 | | | | | | | |
| P3-06 | | | | | | | |
| P3-07 | | | | | | | |
