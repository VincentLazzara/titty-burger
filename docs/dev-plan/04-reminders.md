# 04 — Reminder delivery policy

SHOP-05, DEC-07, TEST-07, TEST-25.

Each Apple device owns one local notification per reminder. The server fills in only for devices that have not scheduled the current occurrence. Duplicates happen only in the bounded cases listed below. A miss is never silent: the reminder sheet shows which devices did not get it.

## Data

`reminders`, `reminder_schedule_state`, `reminder_deliveries` and `devices` (`02`).

## Server side

- **fire_at.** `apply_change` computes `fire_at` whenever reminder fields or the item's effective start or end time change: `anchor − lead_seconds` for relative reminders (`starts_at` for live auctions, `ends_at` otherwise), `fire_at_requested` for absolute ones. The effective time is the user override if present, else the observed value. `occurrence_rev` starts at 1 and increments when `fire_at` moves by more than 60 s. A change to the effective end time also sets `auction_details.ends_at_changed_at`.
- **Wake.** When `occurrence_rev` increments, the next dispatcher run sends an `apns_wake` push (`apns-push-type: background`, `apns-priority: 5`, `content-available: 1`) to target devices whose `scheduled_rev` differs. Best effort: iOS throttles background pushes and macOS receives them only while the app runs.
- **Dispatch** (`dispatch_due_reminders`, every minute, 1-minute granularity). For reminders with `fire_at ≤ now`, `fire_at > now − 10 min` and `dispatched_rev` below `occurrence_rev`, for each target device (`devices` null = every Apple device of the user):
  - `notifications = denied` → delivery `skipped_denied`.
  - no APNs token → `skipped_no_token`.
  - `scheduled_rev = occurrence_rev` → `local_expected`, no push.
  - otherwise → `apns_alert` queued.
  Then it sets `dispatched_rev`, and calls `send-apns` through `pg_net` with the queued delivery ids and the shared-secret header from Vault. `pg_net` is asynchronous, so results are read from `reminder_deliveries`, not from the call.
- **Alert push.** `apns-push-type: alert`, `apns-priority: 10`, `apns-collapse-id: reminder:<id>`, `apns-expiration: fire_at + 10 min`, `apns-topic` = the device's bundle id, payload `{reminder_id, occurrence_rev, user_id}` plus the visible text. Host `api.push.apple.com` or `api.sandbox.push.apple.com` per `devices.apns_env`.
- **Results.** `send-apns` writes `accepted` or `failed` with the APNs reason. `410 Unregistered` and `BadDeviceToken` clear the token. Retryable failures (`429`, `5xx`, timeouts) are re-queued while the 10-minute window lasts, then marked `expired`.
- **Provider token.** APNs rejects provider JWTs refreshed more often than every 20 minutes. `send-apns` reuses the JWT stored in `app_private.apns_jwt_cache` and regenerates it only when it is older than 50 minutes. Edge Function instances are short-lived, so the cache lives in the database.
- **Accepted is not seen.** `accepted` means APNs took the push. "Seen" is reported by the device (`presented_rev`, `opened_rev`).

## Device side

- After every pull and at launch, for each live reminder that targets this device and fires in the future: add a `UNNotificationRequest` with identifier `acct:<uid>:reminder:<id>` and a calendar trigger at `fire_at`. Adding a request with the same identifier replaces the pending one. Remove the request when the reminder is deleted, has passed, or no longer targets the device. Then queue a `reminder_schedule_state` update with `scheduled_rev`.
- iOS keeps at most 64 pending local notifications. Schedule the soonest 60 on both platforms. Unscheduled reminders never report `scheduled_rev`, so the server pushes them.
- A reminder created offline is scheduled locally with `occurrence_rev = 0` and rescheduled when the server's revision arrives.
- Notification text: "<item title> ends in 30 min", "Current bid $100 · updated 4:05 PM". When the last successful pull is more than 1 h old, it adds "End time as of <time>".
- A wake push triggers a pull, rescheduling and a `scheduled_rev` report.
- Presenting in the foreground records `presented_rev`. A tap records `opened_rev` and opens the item.
- Permission is requested when the user creates the first reminder, with a one-line reason. If it is denied, the device registers `notifications = denied` and the reminder sheet shows "Notifications are off on <device>" with a link to Settings.
- Account switch: remove the old account's pending requests, then register the APNs token under the new account, which removes it from the old account.

## Expected alerts per device

Each row is a manual check for WP-3.4, run again in WP-3.9 and WP-5.1. Record the observed alert count and text.

| ID | Case | Alerts | How to run |
| --- | --- | --- | --- |
| REMINDERS-01 | Device synced the current revision | 1 local, 0 push | Create a reminder on the Mac; let the iPhone sync; wait |
| REMINDERS-02 | Device never pulled the reminder | 1 push if it is online before `fire_at` + 10 min; otherwise 0, and the sheet shows "Did not reach <device>" | Create on the Mac while the iPhone is in airplane mode; turn airplane mode off just before the time without opening the app; repeat leaving it off |
| REMINDERS-03 | End time changed; the device got the wake push and reported before `fire_at` | 1 local at the new time | Change the end time (override) on the Mac 20 min before; keep the iPhone online |
| REMINDERS-04 | End time changed; the device is online but its report did not reach the server in time | 1 local + 1 push at the new time, same text | As 03, blocking the iPhone's outbound traffic with Network Link Conditioner right after the wake |
| REMINDERS-05 | End time changed; the device was offline past the old time | 1 stale local at the old time saying "as of <time>"; 1 at the new time after it syncs | As 03 with the iPhone in airplane mode until after the old time |
| REMINDERS-06 | Reminder deleted while the device was offline | the stale local fires once; nothing after sync | Delete on the Mac while the iPhone is offline |
| REMINDERS-07 | Notifications denied on the device | 0; sheet shows "Notifications are off on <device>" | Deny permission on the iPhone |
| REMINDERS-08 | App terminated | local fires | Force-quit the app before the time |
| REMINDERS-09 | Reminder edited after it fired | future time: one more alert at the new time; past time: "Reminder passed" | Edit a fired reminder both ways |
| REMINDERS-10 | Account switched on the device | 0 alerts for the old account once the switch has synced; at most 1 if the device was offline during the switch | Switch accounts on the iPhone with a reminder pending |
