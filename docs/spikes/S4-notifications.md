# S4 — APNs alert and wake pushes, local notification replacement

Status: not run. Needs the user (Apple team, APNs key, iPhone, Mac).
Date · who ran it · versions: fill in the table under "Result".

## Question

Do APNs alert and wake pushes reach a Developer ID Mac app and an iPhone? Does replacing a pending local notification by identifier work? How reliable is the wake push in different device states?

## Method

Code: `spikes/S4/`. The app uses the real bundle ids, so the WP-0.11 App IDs, the iPhone profiles and the Mac Developer ID profile are the ones under test. Every received push goes to `s4-log.jsonl` on the device with the time, the app state and the sequence number in the payload. The sender writes `sent.jsonl`. `analyze.py` joins both.

Pass: alerts arrive on both; replacement works; wake delivery rate is recorded per state.

### Step 0 — no account (do this first)

1. `cd spikes/S4 && ./gen.sh`.
2. Build and run `S4iOS` on a simulator: `xcodebuild build -project S4.xcodeproj -scheme S4iOS -destination 'platform=iOS Simulator,name=iPhone 16e,OS=18.5' -derivedDataPath /tmp/saver-dd/S4 CODE_SIGNING_ALLOWED=NO`, then install and launch it with `xcrun simctl install` and `xcrun simctl launch`.
3. `xcrun simctl push <device> <bundle id> payloads/alert.apns`. The app log must show `alert-presented` with `trigger: push`. The agent ran this on 2026-10-05: the alert arrived. The simulator did not deliver the `content-available` payload to `didReceiveRemoteNotification`, so wake pushes need a real device.

### Step 1 — prepare

Needs WP-0.11 steps 1 to 16 (team, App IDs, APNs key, Developer ID certificate and profile, notarization).

1. `.env.local` has `APPLE_TEAM_ID`, `BUNDLE_PREFIX`, `APNS_KEY_ID`, `APNS_KEY_PATH`.
2. `scripts/apns_jwt.py probe --env sandbox --topic <prefix>.ios` and `--env production`. Both must say `BadDeviceToken` and "OK". Do not continue if they do not.
3. `cd spikes/S4 && ./gen.sh && open S4.xcodeproj`. `S4iOS` and the S3 test app (`S3Host`) share the bundle id `<prefix>.ios`, so installing one replaces the other. Finish the device steps of one spike before you install the other.

### Step 2 — iPhone, development build (sandbox host)

1. In Xcode select target `S4iOS`, your team, "Automatically manage signing", and run on the iPhone. Xcode creates the profile with push.
2. In the app tap "1 Permission" and allow, then "2 Register". The token appears. Tap "Copy token" and send it to the Mac (Notes or AirDrop). On the Mac: `export S4_TOKEN=<token>`.
3. Alerts. Send one in each state and note whether it arrives and how long it takes:

   ```
   cd spikes/S4
   ./send_push.py alert --target ios --label ios-alert-foreground      # app open
   ./send_push.py alert --target ios --label ios-alert-background      # press Home first
   ./send_push.py alert --target ios --label ios-alert-locked          # screen locked
   ./send_push.py alert --target ios --label ios-alert-forcequit       # swipe the app away first
   ```

4. Wake pushes (`apns-push-type: background`, priority 5, `content-available: 1`). iOS throttles these and does not deliver them to a force-quit app. Run each sample with the stated device state and do not touch the phone while it runs. Settings > General > Background App Refresh must be on for the app.

   | Label | State | Command |
   | --- | --- | --- |
   | `ios-wake-foreground` | App open and on screen | `./send_push.py sample --target ios --count 10 --interval 60 --label ios-wake-foreground` |
   | `ios-wake-suspended` | Open the app once, press Home, lock the phone, leave it on a table | `./send_push.py sample --target ios --count 20 --interval 300 --label ios-wake-suspended` |
   | `ios-wake-charging` | As above, on a charger | `./send_push.py sample --target ios --count 20 --interval 300 --label ios-wake-charging` |
   | `ios-wake-forcequit` | App swiped away | `./send_push.py sample --target ios --count 5 --interval 120 --label ios-wake-forcequit` |
   | `ios-wake-lowpower` (optional) | Low Power Mode on | `./send_push.py sample --target ios --count 10 --interval 300 --label ios-wake-lowpower` |

   A sample of 20 at 5 minutes takes about 100 minutes. Run `ios-wake-fast` once with `--interval 60` to see throttling at a higher rate (optional).
5. After each sample: in the app tap "Export log" and send `s4-log.jsonl` to the Mac (or take it from Finder > the iPhone > Files > S4 Push Spike). Then `./analyze.py sent.jsonl ios-log.jsonl`.

### Step 3 — replacement by identifier

1. Local, pending. In the app tap "Local v1 (30 s)", then within 30 seconds tap "Replace v2 (30 s)". Wait. Expected: one banner "version v2". The log shows `local-scheduled` twice with `pending_same_id: 1` each time.
2. Local, already delivered. Tap "Local v1 (30 s)" and wait for the banner. Do not clear it. Tap "Replace v2 (30 s)" and wait. Record whether Notification Center ends with one entry (v2) or two. Tap "Pending" and record the `delivered` line.
3. Server side `apns-collapse-id`. Turn on airplane mode on the iPhone. Run `./send_push.py collapse --target ios --label ios-collapse`. Wait 30 seconds, turn airplane mode off. Expected: only "collapse SECOND" arrives. Record what arrives.
4. Repeat 1 on the Mac build (step 4).

### Step 4 — Mac, Developer ID build (production host)

1. `cd spikes/S4 && ./build-mac.sh`. It archives with the Developer ID certificate and the profile "Saver Mac Developer ID", exports, notarizes and staples. Record every failure message: this is the test of "Developer ID app with `aps-environment`". If `codesign` or macOS rejects the entitlement, record the exact text and stop this step.
2. `open build/S4Mac.app`. If macOS kills the app at launch, run `log show --last 2m --predicate 'process == "amfid" OR process == "taskgated"'` and record the lines. Otherwise: tap "1 Permission", allow. The token appears (the app registers at launch). Copy it: `export S4_TOKEN=<token>`.
3. Alerts: `./send_push.py alert --target mac --label mac-alert-active`; then hide the app (Cmd-H); then quit it (Cmd-Q); then lock the Mac screen. Record per state: arrives, banner shown, click launches the app.
4. Wake pushes: `./send_push.py sample --target mac --count 10 --interval 120 --label mac-wake-running`, then with the app hidden (`mac-wake-hidden`), then with the app quit (`mac-wake-notrunning`, expected 0), then with the display asleep and the app running (`mac-wake-asleep`). The Mac log is at `~/Library/Application Support/<prefix>.mac/s4-log.jsonl`.
5. `./analyze.py sent.jsonl ios-log.jsonl mac-log.jsonl`.

### Step 5 — iPhone, TestFlight build (production host)

1. Archive `S4iOS` (Release, version `0.0.1`, build `1`), Distribute App > App Store Connect > Upload. This is also WP-0.11 step 19.
2. Install from TestFlight. Register, copy the token. A TestFlight token works only on the production host.
3. `./send_push.py alert --target ios --env production --label ios-tf-alert` and `./send_push.py sample --target ios --env production --count 10 --interval 300 --label ios-tf-wake-suspended`.
4. Send one push to the sandbox host with the TestFlight token and one to the production host with the development token. Record the `reason` (expected `BadDeviceToken`).

## Result

### Environment

| Item | Value |
| --- | --- |
| Date | |
| Who ran it | |
| iPhone model, iOS | |
| Mac model, macOS | |
| Xcode | |
| Team ID, APNs key ID | |
| Bundle ids | |
| Build numbers | |

### Alerts

| Device | Host | State | Arrived | Latency (s) | Notes |
| --- | --- | --- | --- | --- | --- |
| iPhone dev | sandbox | foreground | | | |
| iPhone dev | sandbox | background | | | |
| iPhone dev | sandbox | locked | | | |
| iPhone dev | sandbox | force-quit | | | |
| iPhone TestFlight | production | background | | | |
| Mac Developer ID | production | active | | | |
| Mac Developer ID | production | hidden | | | |
| Mac Developer ID | production | quit | | | |
| Mac Developer ID | production | screen locked | | | |

### Mac Developer ID build

| Check | Result |
| --- | --- |
| Archive and export with the profile succeeded | |
| `aps-environment` in the signed entitlements (`codesign -d --entitlements -`) | |
| App launches (not killed by macOS) | |
| Device token received (`token` in the log) | |
| `register-failed` or other error text | |
| Notarization result | |

### Replacement

| Check | Expected | Observed |
| --- | --- | --- |
| Local pending, same identifier | one banner, v2; `pending_same_id` 1 | |
| Local delivered, then same identifier | record the Notification Center state | |
| Server `apns-collapse-id`, device offline | only the second alert arrives | |
| Mac local replacement | as iPhone | |

### Wake pushes

Paste the output of `analyze.py` here.

| Label | Sent | Accepted | Seen | Rate | Median s | p90 s | Notes (throttling, cold launches) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ios-wake-foreground | | | | | | | |
| ios-wake-suspended | | | | | | | |
| ios-wake-charging | | | | | | | |
| ios-wake-forcequit | | | | | | | |
| ios-tf-wake-suspended | | | | | | | |
| mac-wake-running | | | | | | | |
| mac-wake-hidden | | | | | | | |
| mac-wake-notrunning | | | | | | | |
| mac-wake-asleep | | | | | | | |

### APNs errors seen

| Reason | When | Meaning |
| --- | --- | --- |
| | | |

## Decision

Fill in after the run.

- `04-reminders.md`: replace "best effort" with the measured rate per state. If the suspended-iPhone rate is low, say that a wake push must not be the only way a changed end time reaches a device.
- If the Mac cannot receive pushes with the Developer ID profile: WP-2.28 drops Mac push registration, and the Mac relies on local scheduling plus a refresh at launch and wake. Record it in `04` and in `21`.
- Update: the "Wake-push reliability" item in `01` (Unverified), the S4 rows in `21` (open items), and the design notes of WP-2.27, WP-2.28 and WP-3.4.

## Follow-ups

- The APNs key works for sandbox and production (key setting "Sandbox & Production"). Record if the portal offered a different choice.
- Version `0.0.1`, build `1` is now used in TestFlight for the iPhone bundle id. The real app starts at `0.1.0`.
