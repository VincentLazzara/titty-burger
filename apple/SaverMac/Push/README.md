# Mac push registration (WP-2.28)

The Mac app registers for APNs and sends the token through `register_device`. Reminder alerts come from local notifications (WP-3.4). macOS delivers pushes only while the app runs, so the app also syncs at launch and after the Mac wakes from sleep.

## Files

- `PushRegistration.swift`: `PushConfiguration` (build values), `PushRegistration` (the `register_device` payload), `NotificationAuthorizing` (the permission, real or fake).
- `PushRegistrar.swift`: the state and the events. Events run one at a time, in order.
- `PushAppDelegate.swift`: the `NSApplicationDelegate` adaptor in `SaverMacApp`. It receives the APNs callbacks and `NSWorkspace.didWakeNotification`.
- `SaverMac.entitlements`: `com.apple.developer.aps-environment = $(SAVER_APNS_ENV)`. Only the Developer ID build uses it (see below).

## Behavior

| Event | What the app does |
| --- | --- |
| Launch | `NSApp.registerForRemoteNotifications()`. Tokens can change, so this occurs at every launch. |
| Account opens (launch, sign-in, switch) | Reads the permission and sends `register_device`. The server moves the token from the previous account to this one. |
| Token received | Sends `register_device` with `apns_token` (hex), `apns_env`, `apns_topic` (the bundle id). |
| Token registration failed | Logs `apns_register_failed`. The permission is sent without APNs keys, so the server keeps the token it has. |
| App becomes active | Reads the permission again (the user can change it in System Settings) and sends it if it changed. |
| Session valid again | Sends what failed while the session was expired. |
| Remote notification while the app runs | `SyncEngine.trigger(.wakePush)`: a pull. The WP-3.4 scheduler reschedules and reports after the pull. |
| Mac wakes from sleep | `SyncEngine.trigger(.foreground)`, then the same check as "app becomes active". |

Every call has `device_id`, `platform: mac`, `name`, `notifications` and `app_version`, because the call can create the device row. A payload is sent once per launch, and again only when the account, the token or the permission changes. A failed or rejected call is sent again at the next event.

Permission: `PushRegistrar.requestPermission()` shows the system prompt if the user has not decided yet, then registers the answer. WP-3.4 calls it when the user creates the first reminder, after the app shows why. A denied permission registers `notifications = denied`. The token is still sent: the dispatcher skips a denied device for alerts.

`apns_env`: `SAVER_APNS_ENV` in `apple/project.yml` (Debug `development`, Release `production`) goes to Info.plist (`SaverAPNsEnvironment`) and to the entitlement. A Developer ID build is always `production`.

## Signing and the entitlement

macOS kills an ad hoc signed app that has `com.apple.developer.aps-environment` (checked 2026-10-05: a test binary signed with `codesign -s - --entitlements` ends with SIGKILL, exit 137). The entitlement needs a provisioning profile. Thus `CODE_SIGN_ENTITLEMENTS` is not set in `apple/project.yml`. Local builds (ad hoc) have no entitlement and get no token. They register only the permission.

The Developer ID build adds the entitlement and the profile (from WP-0.11 steps 9 and 14):

```
make apple-gen
cd apple && xcodebuild archive -project Saver.xcodeproj -scheme SaverMac -configuration Release \
  -archivePath build/SaverMac.xcarchive -derivedDataPath /tmp/saver-dd/mac-devid \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="Developer ID Application" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  PROVISIONING_PROFILE_SPECIFIER="Saver Mac Developer ID" CODE_SIGN_ENTITLEMENTS=SaverMac/Push/SaverMac.entitlements \
  ENABLE_HARDENED_RUNTIME=YES OTHER_CODE_SIGN_FLAGS=--timestamp
```

Then export with `method = developer-id` (the `ExportOptions.plist` in `spikes/S4/build-mac.sh`, with the bundle id `<prefix>.mac`), notarize and staple as that script does. The release pipeline (WP-5.2) uses the same settings. If the bundle prefix is not `com.saver`, also set `PRODUCT_BUNDLE_IDENTIFIER=<prefix>.mac`.

## Checklist: spike S4's Mac result with the real app

Needs WP-0.11 steps 1 to 16, the hosted project (or a local stack the Mac can reach) and the Release `SAVER_SUPABASE_*` values. Record date, Mac model, macOS version and result in `docs/spikes/S4-notifications.md` (section "Mac Developer ID build"; add a row "real app").

1. Build, export, notarize and staple as above.
2. `codesign -d --entitlements - Saver.app` shows `com.apple.developer.aps-environment` = `production`. `Contents/embedded.provisionprofile` exists.
3. Open the app. It must not be killed. If it is, run `log show --last 2m --predicate 'process == "amfid" OR process == "taskgated"'` and record the lines.
4. Sign in. In the Supabase table editor (`devices`), the row of this Mac has `apns_token`, `apns_env = production`, `apns_topic = <prefix>.mac`. `notifications` is `unknown` until WP-3.4 asks for the permission. To test alerts before WP-3.4, allow notifications for Saver in System Settings > Notifications, then click the app: the row changes to `allowed`.
5. Copy the token: `export S4_TOKEN=<apns_token>`. From `spikes/S4`, run `./send_push.py alert --target mac --label real-mac-alert` (topic `$BUNDLE_PREFIX.mac`, production host). Expected: the alert shows with the app active, hidden and quit.
6. Wake push while the app runs: `./send_push.py sample --target mac --count 3 --interval 60 --label real-mac-wake`. Expected: `log show --last 5m --predicate 'subsystem == "<prefix>.mac"' | grep 'run op='` shows a sync run after each push.
7. Sleep the Mac for one minute, wake it. Expected: a sync run in the log right after wake.
8. Quit the app, start it again: the `devices` row keeps the token (or gets a new one), and `last_seen_at` moves.

If step 2 or 3 fails, the Mac cannot receive pushes with the Developer ID profile. Then follow the "Decision" section in `docs/spikes/S4-notifications.md`: the Mac relies on local scheduling and the pulls at launch and wake, which work without push.
