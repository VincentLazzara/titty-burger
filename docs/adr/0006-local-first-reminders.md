# ADR-0006 — Local-first reminders with server fill-in

Status: Proposed (engineering default)

## Context
Auction reminders must reach the chosen devices without unintended repeats (TEST-25), follow changed end times (TEST-07), and work when a device is offline. Local notifications work offline but cannot be withdrawn remotely; APNs pushes work remotely but need the device online and cannot be un-sent.

## Decision
Each Apple device schedules its own local notification per reminder from synced data and reports the revision it scheduled. The server computes `fire_at` and an occurrence revision, sends a wake push when the time changes, and at fire time pushes an alert only to target devices that have not reported the current revision. Delivery state is recorded per device and channel. Details and the expected-alerts table are in `04`.

## Consequences
- Duplicates are possible only in the bounded cases listed in `04` (for example, a device whose report did not reach the server in time).
- A device that was offline through a time change can fire once at the old time, labeled "as of <time>".
- iOS keeps at most 64 pending local notifications; clients schedule the soonest 60 and the server covers the rest.

## Alternatives considered
- Server push only: no reminders on offline devices.
- Local only: devices that never synced the reminder get nothing; changed times cannot reach inactive devices.
