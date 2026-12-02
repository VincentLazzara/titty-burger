# Diagnostics

How to find out why a sync, a save or a job failed, without exposing what the user saved (WP-0.12, SYS-04).

## What a log may hold

Ids, states, counts, error codes and durations. Never titles, notes, URLs, tokens, image data or error messages (messages carry URLs). An error is logged as its class and code. `Authorization` headers are never logged.

Each layer enforces this where the entry is written, not at the call site. The rules are in `tools/fixtures/log-redaction-cases.json`. The extension (`background/log.ts`), SaverCore (`Diagnostics/LogRedaction.swift`) and the worker (`saver_worker/redact.py`) each test that their copy of the rules equals the fixture and pass every case:

- A key that contains `authorization`, `cookie`, `token`, `secret`, `password`, `key`, `url`, `uri`, `href`, `title`, `note`, `body`, `text`, `html`, `email` or `name` gets the value `[redacted]`.
- A string value loses `Authorization: ...`, `Bearer ...`, JWTs, `scheme://...` URLs and email addresses, and is cut to 120 characters.
- An entry keeps at most 12 fields.

## Extension

- The ring is `storage.local` key `saver.log`: the last 1000 entries, oldest dropped first. Entry: `{n, t, level, area, event, fields}`. `n` counts up for the life of the install, so a gap shows lost entries. Entries are written in a queue, one write at a time. An event-page restart continues the same ring.
- Only the event page writes. Use `background.log` (`RingLog`) or pass a `Logger` through `EngineEnv.log`. The event page logs: start, install, sign-in and sign-out, each sync (result, duration, error class), push (ops, acks), paused ops (status, entity, id), pull and full resync counts, upload results, HTTP errors, Realtime channel problems, failed messages and uncaught errors.
- Export: Options > Diagnostics > Export diagnostics. It saves `saver-diagnostics-<time>.json` (format 1): app version, network, the active account's sync state (session, cursor, device id, last sync, last error code, clock skew), an outbox summary (counts by entity, op, paused status and attempts), upload queue counts, asset counts by state, Needs attention notices by kind, failed jobs (`processing_failures`: entity, id, state) and the ring. It has no email address, titles, notes, URLs, op payloads or error messages.

## Apple (SaverCore)

- Unified log: subsystem is the bundle id (`com.saver` when there is none), categories `sync`, `store`, `auth`, `blobs`, `jobs`, `capture`, `reminders`, `diagnostics`. Every field is public because it passed redaction. In Console.app, filter by subsystem. Live: `log stream --predicate 'subsystem BEGINSWITH "com.saver"'`.
- Write with `SaverLog.log(.warn, .sync, "event", ["status": "invalid", "ops": 3])` and `SaverLog.failure(.sync, "event", error)`. `SyncEngine` logs its runs, pushes, pulls, full resyncs, paused ops, registration and stops.
- Ring: `SaverLog.ring` keeps the last 1000 entries of this process. `ring.persist(to: url)` also writes a JSON-lines file, so entries survive a relaunch. Use one file per process (the app and the share extension must not share one).
- Export: `SyncEngine.exportDiagnostics(appVersion:)` returns the JSON `Data` in the same shape as the extension's (snake_case keys, format 1). Settings (WP-2.11, WP-2.30) shows it with a save or share action, and the Needs attention entry for `forbidden_reference`, `forbidden_field` and `invalid` offers "Export diagnostics" (`02`).

## Worker

- Logs are JSON lines on stdout: `ts`, `level`, `event`, and the event's fields. On the home box: `docker compose logs -f worker` (`json-file`, 5 files of 10 MB). `LOG_LEVEL` sets the level.
- Metrics line (`event: metrics`) every `METRICS_SECONDS` (60) and at shutdown: `queues` (length and oldest message age per queue), `jobs` (counts per kind and state), `worker` (running, done, failed, retried, superseded, cancelled, released, errors, claim_errors since the last line). A growing `oldest_age_sec` with `running: 0` means the worker is stuck or off.
- Per job: `job_started`, `job_finished` (outcome, seconds, code), plus `handler_crashed` (error type and a traceback of code lines), `output_refused`, `heartbeat_failed`.

## Where a failure shows to the user

| Failure | Where it shows |
| --- | --- |
| Polish job failed | `product_details.polish_state = failed`; the card keeps the original |
| Archive or transcribe job failed or unsupported | `reading_content.state` or `transcripts.state` with `error` |
| Upload or asset failed | asset `state = failed`; Needs attention `asset_failed` (not for a website's preview or icon: the preview is looked up again, `tools/fixtures/attention-asset-cases.json`) |
| Sync op refused or target deleted | paused op; Needs attention with the ack status |
| Reminder push failed | `reminder_deliveries.state = failed` or `expired` with `error`; a `410` or `BadDeviceToken` clears `devices.apns_token` |

All of these rows sync to the clients. `SyncEngine.attention()` lists only paused ops, dropped restores and `asset_failed` (the scenario schema fixes these kinds; a failed `preview` or `icon` asset is not listed, since phase 8). The diagnostics export lists the rest under `processing_failures`. WP-2.9 shows them in the Needs attention list with Retry.
