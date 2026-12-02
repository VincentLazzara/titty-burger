# S4 harness

Test app for iPhone and Mac (SwiftUI, shared sources) plus a sender and an analysis script. Throwaway code. Steps and the record sheet are in `docs/spikes/S4-notifications.md`.

| File | Use |
| --- | --- |
| `project.yml`, `gen.sh` | XcodeGen spec and generator. Uses the real bundle ids `<BUNDLE_PREFIX>.ios` and `<BUNDLE_PREFIX>.mac` from `.env.local`. |
| `Shared/`, `iOS/`, `macOS/` | The app. Logs every token, alert, wake push and local notification to `s4-log.jsonl` with the app state. |
| `send_push.py` | Sends alert and background pushes with the `.p8` key. Writes `sent.jsonl`. |
| `analyze.py` | Joins `sent.jsonl` with the device logs into a delivery table. |
| `build-mac.sh` | Developer ID archive, export, notarization and stapling. Also the WP-0.11 "signed Mac build by hand". |
| `payloads/` | Payloads for `xcrun simctl push` (no account needed). |

The iPhone app also serves as the WP-0.11 TestFlight build: archive the `S4iOS` scheme, version `0.0.1`, build `1`.
