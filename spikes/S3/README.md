# S3 harness

iPhone host app, share extension and a Swift package with the ingest logic. Throwaway code. Steps and the record sheet are in `docs/spikes/S3-share-extension-persistence.md`.

| Path | Use |
| --- | --- |
| `Packages/S3Core` | Streaming copy with SHA-256, ImageIO thumbnail, GRDB `DatabasePool`, memory probe, background upload session. Has unit tests that run on the Mac without an account. |
| `S3Share` | Share extension. Runs the ingest, starts the upload, shows "Saved", optionally kills itself. |
| `S3Host` | Host app. Settings (receiver URL, kill switch), database view, retry, result export. Completes upload bookkeeping. |
| `project.yml`, `gen.sh` | XcodeGen spec and generator. Uses the real bundle ids and App Group from `.env.local`. |
| `put_receiver.py` | LAN receiver for the uploads. Checks the SHA-256 of every body. |
| `make_fixtures.py` | Makes a 40 MP JPEG and a 200 MB file in `fixtures/`. |

Deviation from the plan: the upload target is a local PUT receiver, not a Supabase signed URL. The spike question is memory, persistence and the background session, not Supabase. A signed upload URL is also a plain PUT, so the result carries over.

Unit tests: `cd Packages/S3Core && xcodebuild test -scheme S3Core -destination 'platform=macOS,arch=arm64,variant=macos' -derivedDataPath /tmp/saver-dd/WP-0.2-s3`.
