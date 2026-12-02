# S3 — iPhone share extension: persistence, memory and background upload

Status: not run on a device. Needs the user (iPhone, Apple team, App Group).
Date · who ran it · versions: fill in the table under "Result".

## Question

Can the share extension copy a 40 MP photo and a 200 MB video file into the App Group, commit rows, and start a background upload within its memory limit? Does the item survive when the extension is killed right after "Saved"? Does the upload complete, or resume from the app?

## Method

Code: `spikes/S3/`. The extension does what `docs/dev-plan/06-image-acquisition.md` says for the share sheet: `loadFileRepresentation`, a streaming copy into the App Group (SHA-256 computed while copying), an ImageIO thumbnail of at most 512 px, one GRDB transaction for item, asset and outbox rows, then a background `URLSession` upload from the copied file. The extension records its own memory (`phys_footprint`, sampled every 20 ms, and `os_proc_available_memory()`), so Instruments is a cross-check and not the only source.

Deviation from the plan: the upload target is a local PUT receiver (`put_receiver.py`) on the Mac, not a Supabase signed URL. The question is about the extension and the session. A signed upload URL is also a plain PUT.

Pass: peak memory recorded and under the limit; the item survives the kill; the upload completes or resumes from the app.

### Step 0 — no account (done by the agent on 2026-10-05)

`cd spikes/S3/Packages/S3Core && xcodebuild test -scheme S3Core -destination 'platform=macOS,arch=arm64,variant=macos' -derivedDataPath /tmp/saver-dd/WP-0.2-s3`

Result: the ingest of a 40 MP JPEG (45 MB, 7728 x 5152) passed: SHA-256 equal to the source, thumbnail at most 512 px, one item, one asset and one outbox row, and a rollback test passed. Peak footprint growth during the ingest was 5.4 MB on macOS (a full decode would add about 160 MB). The simulator build of both targets compiles. This does not replace the device run: the memory limit applies only to an extension on a device.

### Step 1 — prepare

Needs WP-0.11 steps 1 to 4, 12 and 13 (team, App Group, App IDs, iPhone connected).

1. `cd spikes/S3 && ./gen.sh && open S3.xcodeproj`. For targets `S3Host` and `S3Share`, check Signing & Capabilities: your team, automatic signing, App Groups with `group.<prefix>`. Run `S3Host` on the iPhone.
2. Test files: `uv run --script make_fixtures.py` makes `fixtures/photo_40mp.jpg` (39.8 MP, about 12 MB) and `fixtures/file_200mb.bin`. AirDrop the JPEG to Photos and the `.bin` to Files (On My iPhone). Also take: a photo with the camera at 48 MP (HEIC) if the iPhone has the mode; a video clip of more than 200 MB (about 1 minute of 4K at 30 fps; check the size in Photos > Info). Keep all media on the device (turn off "Optimize iPhone Storage" for the test, or open the items once so they download).
3. `S3Host` and the S4 test app (`S4iOS`) share the bundle id `<prefix>.ios`, so installing one replaces the other. Finish the device steps of one spike before you install the other.
4. Start the receiver on the Mac, on the same Wi-Fi: `python3 put_receiver.py` (add `--throttle-kbps 2000` for the kill tests). It prints the base URL.
5. In the app: set the receiver URL, tap "Ping receiver" and allow the Local Network prompt. Record whether the prompt appeared and what `ping` shows in the results.

### Step 2 — memory runs

For each file: open it in Photos or Files, tap Share, choose "S3 Spike". Wait for "Saved". Then open the app, tap Refresh and "Export results" (or read the last lines). Record the `ingest` line.

| Run | File |
| --- | --- |
| R1 | `photo_40mp.jpg` from Photos |
| R2 | 48 MP HEIC from the camera, from Photos |
| R3 | `file_200mb.bin` from Files |
| R4 | the 200 MB video from Photos |

Cross-check once with Xcode: start the share sheet, then Debug > Attach to Process > `S3Share` and watch the Memory gauge during the save. Or use Instruments (Activity Monitor or Allocations template, device target, process `S3Share`) started before the share. Record the Instruments peak next to the in-app number.

### Step 3 — kill right after "Saved"

1. In the app switch on "Kill the extension 0.5 s after Saved". Restart the receiver with `--throttle-kbps 2000`.
2. Share `file_200mb.bin` (R5). The extension shows "Saved" and kills itself.
3. Without touching the phone, watch the receiver. Record whether the upload keeps going after the extension died and whether it finishes with `sha256 MATCH`.
4. Open the app. Record the database counts (expect 1 / 1 / 1), the outbox state and the result lines (`extension-killed`, `host-launch` with `background_launch`, `upload-done`).

### Step 4 — background session behaviour

Use R5 as the base (a new share each time).

| Run | Action | What to record |
| --- | --- | --- |
| B1 | Lock the phone during the upload | Upload finishes? Time. |
| B2 | Stop the receiver (Ctrl-C) mid-upload, wait 30 s, start it again | Does the session retry by itself? Did it end as `upload-failed`? |
| B3 | Force-quit the app during the upload (app switcher, swipe up) | Does the upload continue? iOS may cancel the session. Then tap "Retry pending uploads": does it finish? |
| B4 | Do not open the app at all until the receiver reports the end | Did iOS relaunch the app in the background (`host-launch` with `background_launch: true`, `host-background-events`)? Is the outbox row `done`? |
| B5 | Put the app in the background while the extension still writes (share a 200 MB file and press Home at once) | Any crash report for `S3Host` with code `0xdead10cc` (Settings > Privacy & Security > Analytics & Improvements > Analytics Data)? The app posts GRDB's suspend notification on the way to the background. |

## Result

### Environment

| Item | Value |
| --- | --- |
| Date | |
| Who ran it | |
| iPhone model, iOS | |
| Xcode | |
| GRDB | 7.11.1 |
| Bundle ids, App Group | |
| Build number | |

### Memory

| Run | Bytes | Pixels | Type id | Saved | `peak_footprint_mb` | `min_available_mb` | `estimated_limit_mb` | Instruments peak (MB) | `copy_ms` | `thumb_ms` | `commit_ms` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | | | | | | | | | | | |
| R2 | | | | | | | | | | | |
| R3 | | | | | | | | | | | |
| R4 | | | | | | | | | | | |

Limit seen by the system (`estimated_limit_mb`, or the Xcode gauge): ______ MB. The plan quotes about 120 MB from community sources.

### Persistence and upload

| Check | Result |
| --- | --- |
| R5: the item exists after the extension was killed (counts) | |
| R5: upload continued after the extension died | |
| R5: receiver `sha256 MATCH` | |
| B1 locked | |
| B2 receiver restart | |
| B3 force-quit, then Retry | |
| B4 app relaunched in the background by the session | |
| B5 `0xdead10cc` or other crash report | |
| Local Network prompt: shown for which process, upload to the LAN works from the extension | |

### Findings

Anything else that surprised you (the Photos export of large videos, a long wait before `Saved`, the extension being terminated by the system).

## Decision

Fill in after the run.

- If every peak stays well under the limit: WP-2.25 uses this design as written (stream copy, ImageIO thumbnail, one transaction, background session with its own identifier).
- If a run goes over: record which stage (`marks` in the result line). Likely fixes are no video thumbnail in the extension (the app makes it later), and a smaller copy chunk.
- If the session does not finish without the app: the outbox in the database is the source of truth, and the app starts missing uploads at launch (as "Retry pending uploads" does).
- Update: the "Share extension" row and the memory figure in `docs/dev-plan/01-architecture.md`, the design notes of WP-2.25 and the share-sheet text in `06-image-acquisition.md` if the order of steps changes.

## Follow-ups

- The spike database is not the production schema. WP-2.25 uses SaverCore.
- Local Network permission applies to a LAN receiver only. A hosted signed URL does not need it.
