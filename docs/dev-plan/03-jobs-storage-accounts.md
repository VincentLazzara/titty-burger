# 03 — Jobs, storage, accounts, backups

## Jobs

### Table

```
jobs
  id               uuid pk
  user_id          uuid            null for storage_gc and mirror
  kind             text not null   polish | archive | transcribe | purge_account | storage_gc | mirror
  item_id          uuid            null for purge_account, storage_gc and mirror
  input_key        text not null   identifies the exact input, e.g. 'asset:<cover_asset_id>:params:<sha1 of canonical polish_params>'
  input_asset_id   uuid            the asset the job waits for (polish cover, archive snapshot)
  msg_id           bigint          the job's current pgmq message
  params           jsonb
  state            text not null   waiting_for_input | queued | running | done | failed | cancelled | superseded
  attempts         int not null default 0
  max_attempts     int not null default 5
  next_attempt_at  timestamptz
  claim_token      uuid            set by job_claim; job_complete and job_fail must present it
  claimed_at, heartbeat_at, waiting_since   timestamptz
  last_error       text
  unique (item_id, kind, input_key); unique (kind, input_key) when item_id is null
```

Jobs are server-only. Clients see outcomes through `product_details.polish_state`, `reading_content.state` and `transcripts.state`, which job functions write through `apply_change`. pgmq queues `polish`, `archive`, `transcribe`, `maintenance` carry only `{job_id}`. `purge_account`, `storage_gc` and `mirror` jobs use `maintenance`.

Item state that mirrors the job (actor `system`; a missing row is set when the client creates it):

| Job state | `polish_state` | `reading_content.state` | `transcripts.state` |
| --- | --- | --- | --- |
| waiting_for_input | waiting_for_input | preparing | queued |
| queued, running | pending | preparing | queued |
| done | ready | available | available |
| failed | failed | failed (+ `error`) | failed (+ `error`) |

`job_fail` with `outcome = unsupported` sets `unsupported` with the reason, and later syncs keep it.

### States

```
waiting_for_input ──input uploaded──► queued ──job_claim──► running ──job_complete──► done
        │                                ▲                     │
        │                                └──retryable failure──┤  (attempts < max; backoff)
        └──7 days──► failed                                    └──terminal failure or attempts = max──► failed

any non-terminal ──item deleted──► cancelled
any non-terminal ──new input_key for the same item and kind──► superseded
done | failed ──rerun op──► new job
```

- Waiting does not consume attempts. Waiting longer than 7 days → `failed` with "The source image never finished uploading."
- Backoff after retryable failures: 1 min, 5 min, 30 min, 2 h, 12 h.

### Creation rules (inside `apply_change`)

| Trigger | Job | Initial state |
| --- | --- | --- |
| product or auction item gets a cover (the update after its assets, 02 §1) | polish | `waiting_for_input` until the cover's `asset_mark_uploaded` |
| `cover_asset_id` or `polish_params` changes | polish with a new `input_key`; the old job is superseded | `queued` if the input is uploaded, else `waiting_for_input` |
| article with a `snapshot` asset (the newest one that has not failed; `input_key` `asset:<id>`) | archive | `waiting_for_input` until the snapshot uploads |
| article without a snapshot (share sheet, "Make available for reading"; `input_key` `url:<source_url>`) | archive (server fetch) | `queued` |
| video created (`input_key` `url:<source_url>`) | transcribe | `queued` |
| video with an `original` that has not failed or been deleted and is `video/*` or `audio/*` (the newest; `input_key` `asset:<id>`; 0044, ADR-0020; when it is deleted, the next change of the item goes back to the URL job, or to no job without a `source_url`) | transcribe from the stored file; the URL job is superseded | `waiting_for_input` until the original uploads |
| `rerun` op | the done or failed job for the current input starts again: same row, `attempts` 0, `params` replaced when given. A job that is still waiting, queued or running is left alone. | as above |
| item deleted or purged | — | its non-terminal jobs → `cancelled` |
| item restored | — | the cancelled job for the current input starts again |
| `delete_account` | purge_account (`max_attempts` 50) | `queued`; the account's item jobs → `cancelled` |

In the archive rows, "article" also means a bookmark made available for reading: it has a `reading_content` row (DEC-10). Polish runs only when `polish_params.use_original` is not true and `polish_state` is not `disabled`. When that stops the job, it is superseded and `polish_state` goes back to `none`. An input that changes back reopens its superseded job (the unique key allows one row per input). A snapshot that arrives after its article supersedes the server fetch, so clients push the snapshot asset in the same batch as the article. A video's original does the same to the URL transcribe job; a video dropped into the web library has no `source_url`, so its only transcribe input is the file. Job rules run after client and cron changes, never after `system` or `worker` writes.

### Claim and completion

Every worker RPC takes `p jsonb` and returns `jsonb` with `server_time`. `vt_seconds` defaults to 600 (10 to 43200).

- `job_claim({queue, vt_seconds, max})` → `{jobs: [{job_id, claim_token, kind, user_id, item_id, input_key, params, attempts, inputs}]}`. It reads up to `max` (default 1, at most 50) pgmq messages with a visibility timeout. A message is claimed when its job is `queued`, or `running` with this message (`msg_id`) because a worker died and the timeout passed. Any other message is deleted. A claim sets `running`, a fresh `claim_token` and `attempts + 1`. A reclaim at `max_attempts` fails the job ("The worker stopped before the job finished.") and archives the message. `inputs`: `{assets: [{asset_id, role, bucket, path, mime, bytes, sha256}], source_url, user_id}`, with only the keys the kind needs. `job_claim` never waits for a lock: a busy job's message comes back after 5 s.
- `job_heartbeat({job_id, claim_token, vt_seconds})` → `{status: ok | superseded | cancelled | invalid}`. It extends the message visibility and `heartbeat_at`. Long handlers call it every minute.
- If a worker dies, the message becomes visible again and the next `job_claim` reclaims the job with a new token. A late `job_complete` with the old token is rejected.
- `job_complete({job_id, claim_token, input_key, outputs})` → `{status: done | superseded | cancelled | invalid, seq, error}`. `cancelled` when the job was cancelled (item deleted); `superseded` when the token or `input_key` no longer matches. Otherwise `outputs` `[{entity, id, fields}]` apply in order through `apply_change` (actor `worker`), all or none: an output that fails gives `invalid` with `error: {status, field, detail, index}` and the job stays `running`. Allowed outputs: polish → `assets` (role `polished`), `product_details`; archive → `assets` (`article_html`, `article_image`), `reading_content` (including `content_text`); transcribe → `assets` (`transcript`), `transcripts` (including `text`); other kinds → none. Output assets: the worker uploads the object to `derived/{user_id}/{sha256}` first and sends `role`, `mime`, `bytes` (an integer), `sha256`, `width`, `height`, `source_image_url`; the server sets `item_id`, `acquisition = worker`, `state = uploaded`, `job_id`, `bucket`, `storage_path`, generates `id` when it is absent, and refuses an output whose object is missing or has another size. Detail rows get `id = item_id`. Then the job is `done`, the item state follows the table above, and the message is archived. A repeated call with the same token after `done` answers `done`.
- `job_fail({job_id, claim_token, error, retryable, outcome})` → `{status: queued | failed | superseded | cancelled | invalid, next_attempt_at}`. Retryable with `attempts < max_attempts` → `queued`; the message stays hidden for the backoff. Otherwise → `failed` and the message goes to the queue archive (`pgmq.a_<queue>`, the dead letter). `outcome = unsupported` (archive and transcribe only) fails at once and sets the item's reading or transcript state to `unsupported` with the reason.
- `queue_depths({})` → `{queues: [{queue, queue_length, oldest_msg_age_sec, total_messages}], jobs: {<kind>: {<state>: count}}}`. `queue_length` also counts messages of superseded and cancelled jobs until `job_claim` deletes them.
- Lock order, so writers never wait on each other in a cycle: client and cron paths lock the user, then job rows, and only add messages; `job_complete` and `job_fail` lock the user, the job, then its message; `job_claim` never waits.

### Handler contracts

| Kind | Inputs | Outputs | Failure outcomes |
| --- | --- | --- | --- |
| polish | cover original, `polish_params` | `polished` asset; `polish_state = ready` | "Couldn't isolate the item" (mask guard), processing error |
| archive | `snapshot` asset or `source_url` | `article_html` and `article_image` assets; `reading_content` `{state: available, word_count, byline, extracted_by}`; `content_text` | unsupported (not HTML, denied host), failed (fetch or parse) |
| transcribe | stored `original` asset, else `source_url` | `transcript` asset; `transcripts` `{state: available, source, language}`; `text` | unsupported (private, sign-in required, age-restricted, live, longer than 3 h), failed |
| purge_account | user id | — | resumable by step |

### Polish output (WP-3.5, 2026-10-05)

Input: the cover asset (`inputs.assets[0]`, any image format that Pillow reads: JPEG, PNG, WebP, GIF, AVIF; at most 40 MB and 64 million pixels) and `job.params`, which is `polish_params` without `use_original`.

`polish_params` values (the worker uses a default for a missing or invalid value):

| Key | Values | Default |
| --- | --- | --- |
| `padding_pct` | number 0 to 30: the margin on each side of the longer edge, as a percent of the canvas | 12 |
| `shadow` | `"none"`, `"soft"`, `"strong"` (`false` is `none`, `true` is `soft`) | `"soft"` |

Output: one `polished` asset (`image/png`, `width` = `height` = canvas side) uploaded to `derived/{user_id}/{sha256}`. The worker writes no `product_details` output: `polish_state = ready` comes from the job state. The cover original, its asset row and its object stay as they are. A Re-run or a new `polish_params` value adds a new `polished` asset; the older rows stay. A client shows the newest `polished` asset of the item (`21`).

Image rules (all in `worker/saver_worker/handlers/polish.py`):
- The canvas is square. Its side is the subject's longer edge divided by `1 - 2 * padding_pct / 100`, rounded up, so the subject is copied pixel for pixel. A canvas over 3072 px (a cover of about 2300 px or more with the default padding) is scaled down to 3072 px with Lanczos resampling. The subject is centered on both axes.
- The subject mask is the model mask above 127 of 255. Cleanup fills holes smaller than 0.3% of the subject and drops parts smaller than 2% of the largest part (a pair of shoes stays whole). The alpha of the edge is blurred over about 2 px; no other pixel changes. The ICC profile of an RGB source goes into the PNG.
- The backdrop is `#F4F4F4`. The shadow is two blurred ellipses under the lowest 6% of the subject: a tight one and a wide one.
- Failure `"Couldn't isolate the item"` (not retried, `polish_state = failed`, shown from `jobs.last_error` only; the card keeps the original): the subject covers less than 5% or more than 95% of the image, or the source image is flat (luminance standard deviation under 3 of 255). The flat check runs before the model, because the model returns a mask for a blank image (S6). Other failures: "The cover image could not be read." and "The cover image is too large." (not retried); "The cover image could not be downloaded." and "The cut-out model could not be loaded." (retried).
- One inference at a time in a worker process, whatever `CONCURRENCY` is. The model stays loaded after the first job, so the process keeps its peak memory (13.7 GB for `birefnet-general-lite`).

### Archive output (WP-4.1, 2026-10-05)

Input:
- **Snapshot** (`snapshot` asset, role `snapshot`): UTF-8 HTML, at most 5 MB, as a fragment or a document. Image and link URLs are absolute, or relative to `<base href>` or to the item's `source_url`. The byline is `<meta name="author">` or `<meta name="byline">`. A snapshot with no text fails ("The saved page has no article text. Open it in Firefox and save again."). WP-2.20 writes this format.
- **Server fetch** (`source_url`, no snapshot): `fetch_policy.fetch` with `ARCHIVE_HTML`, then trafilatura (`output_format="html"`, `include_images`, `include_formatting`, `include_links`, `include_tables`, `with_metadata`, no comments). `noscript` text is ignored. Fewer than 25 words fail as "no article text", so the empty shell of a single-page app does not become an article. The byline is the author that trafilatura finds.
- `extracted_by` is `extension_dom` for a snapshot and `server_fetch` for a fetch.

`article_html` (one asset, `text/html`, UTF-8, an HTML fragment) holds the article after the nh3 allow-list:
- Tags: `a abbr article aside b blockquote br caption cite code col colgroup dd del details div dl dt em figcaption figure h1-h6 hr i img ins kbd li mark ol p pre q s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr`. Attributes: `href` on `a` (http, https, mailto; `rel="noopener noreferrer"` is added), `src` and `alt` on `img`, `start` on `ol`, `colspan` and `rowspan` on cells, `scope` on `th`, `datetime` on `time`. No `class`, `id`, `style`, `srcset`, script, form, frame, object or SVG.
- Every image is `<img src="saver-asset://<asset_id>" alt="...">`. `<asset_id>` is the `id` of an `article_image` asset of the same item. No other `src` exists in the stored HTML, so the reader never loads from the network. `saver-asset` is allowed on `img src` only. An image that was not rehosted is removed; no other image takes its place. Clients sanitize again before they render.

`article_image` assets:
- At most 50 distinct URLs, in document order; the rest are removed. At most 10 MB each. Every fetch goes through the fetch policy and its deny-list, so images on listing hosts and private addresses are never requested.
- The type comes from the bytes, not from the response header: JPEG, PNG, GIF, WebP and AVIF. Other types (SVG can carry scripts), images that are smaller than 2 px on one side, images over 50 megapixels and `data:` URLs are removed. Two URLs with the same bytes share one asset.
- An image that fails does not fail the job. The article stays `available` without it. A storage error on an image fails the job as retryable.

`reading_content` output fields: `state = available`, `extracted_by`, `html_asset_id`, `word_count` (words that whitespace separates, in `content_text`), `byline` (at most 200 characters), `content_text` (plain text, one line per block; the first 400,000 characters, because Postgres refuses a `tsvector` over 1 MB; `article_html` keeps the whole text). Outputs go in this order: images, `article_html`, `reading_content`. The worker makes the asset ids (UUIDv7) so that the HTML and `html_asset_id` can name them.

Failures. The message is shown to the user in `reading_content.error` and ends with "Open it in Firefox and save again." where Firefox can help (DEC-10).

| Cause | Outcome |
| --- | --- |
| `denied_host`, `not_html` (for example a PDF), `scheme`, `port`, `invalid_url`, `private_address`; no URL; snapshot over 5 MB | `unsupported`, no retry |
| `too_large`, `too_many_redirects`, HTTP 401, 402, 403, 404, 410 and other 4xx (not 408, 425, 429), no article text | `failed`, no retry |
| `timeout`, `dns_failed`, network error, HTTP 408, 425, 429 and 5xx | retryable; `failed` when the attempts are used |

### Transcribe output (WP-4.3, 2026-10-05)

Input: the stored file when the job has one (`job.inputs.assets[0]`, role `original`, `video/*` or `audio/*`; WP-10.60, ADR-0020), else `job.inputs.source_url`.

**Stored file.** The worker streams the original to the job's directory with `Storage.download_to` (sha256 and size checked; a mismatch or a Storage error is retryable, "The server could not read the saved video."), reads its duration with ffprobe (`format=duration`; a file ffprobe cannot open fails like unreadable audio; a file longer than 3 h is `unsupported`; a container with no duration, such as a MediaRecorder WebM, goes on and the 3 h decode cap still holds), then runs the speech path below. No fetch-policy check, no yt-dlp and no captions: the page URL is not fetched.

**Page URL.** The fetch policy checks it first (deny-listed hosts, private addresses). yt-dlp then reads the video information without a download. These videos are `unsupported`: live or upcoming, private, members-only, sign-in needed, age-restricted, not a single video (a playlist).

Text comes from one of two sources:
- **Captions** (`source = captions`). The track comes from the yt-dlp track list, not from the `en.*` glob, because the glob also matches machine translations. Order: a manual English track (`en`, `en-*`); the original automatic track `en-orig`; the automatic track `en` when its URL has no `tlang=`. Then one yt-dlp call downloads that track (`--skip-download --write-subs --write-auto-subs --sub-langs <track> --sub-format "vtt/best"`). The text of a manual track is kept as it is. Automatic YouTube captions repeat the last line in each cue; the parser removes the repeats. Captions that give no segments fall back to speech.
- **Speech** (`source = asr`). Audio (`-f bestaudio/worst`, at most 3 h) goes through ffmpeg to 16 kHz mono 16-bit samples, then faster-whisper (`small`, int8, language detection, VAD filter). `language` is the detected language, so other languages are labeled. The audio is deleted at the end of the job. A video longer than 3 h is `unsupported` on this path only: its captions are still used.

`transcript` asset (`application/json`, UTF-8, uploaded to `derived/{user_id}/{sha256}`):

```json
{"version": 1, "source": "captions", "language": "en",
 "segments": [{"start": 1.2, "end": 3.36, "text": "All right, so here we are"}]}
```

`start` and `end` are seconds from the start of the video (numbers, 3 decimals). Segments are in time order, do not overlap, and `text` is never empty (HTML tags and entities are removed; one line, single spaces). A client groups segments into paragraphs (WP-4.4) and builds the source link from `start`. `version` is 1; a change to this format raises it (ADR-0008).

Output order: the `transcript` asset first, with an `id` the worker chooses, then `transcripts` `{state: available, source, language, segments_asset_id: <that id>, text, error: null}`. `text` is the segment texts joined with one space; it is server-only and feeds search.

Failures. The message is shown to the user in `transcripts.error`. The item and its link stay.

| Cause | Outcome |
| --- | --- |
| private, members-only, sign-in needed, age-restricted, live, longer than 3 h (speech path), removed or unavailable, blocked in the server's country, DRM, not a video, no sound, no speech found; `denied_host`, `scheme`, `port`, `invalid_url`, `private_address`; no `source_url` | `unsupported`, no retry |
| the video site limits requests (HTTP 429), asks for a bot check, answers 5xx, is too slow, or cannot be reached; `dns_failed`; yt-dlp fails in a way that the worker does not know; the stored file cannot be downloaded or its sha256 or size differs | retryable (backoff in "Claim and completion"); `failed` when the attempts are used |
| ffmpeg or ffprobe cannot read the audio; speech takes longer than 4 h | `failed`, no retry |

### pg_cron

| Schedule | Function |
| --- | --- |
| every minute | `dispatch_due_reminders(now())` (`04`) |
| every 10 min | `expire_waiting_jobs(now())` |
| nightly 03:00 UTC | `sweep_trash(now())`, `compact_change_log(now())`, `prune_receipts(now())`, `schedule_storage_gc(now())` (the `storage_gc` maintenance job), `schedule_mirror(now())` |

Every function takes `p_now` and commits per user. Each row is its own pg_cron job (`saver-<name>`) and a top-level `CALL`, because a procedure can `COMMIT` only outside a transaction block. `schedule_storage_gc` and `schedule_mirror` queue at most one job per UTC day (`input_key` `storage_gc:<date>`, `mirror:<date>`). `dispatch_due_reminders` is a stub until WP-3.4; the mirror handler arrives in WP-5.3.

## Storage

- Private buckets `originals` (original, screenshot, snapshot) and `derived` (thumbnail, polished, article_html, article_image, transcript).
- Size limit: Storage's global `file_size_limit` is 256 MiB (`supabase/config.toml` `[storage]`, WP-10.60; it takes effect when the local stack restarts, and on the hosted project the user raises it in the dashboard, Storage → Settings, to at least 256 MiB; until then a 50 to 200 MiB video fails its upload with 413 and is marked failed). Clients cap a stored video at 200 MiB and images far lower, so a file the client accepted always fits. An upload over the limit gets HTTP 413, which the extension records as `rejected/too_large` (the asset fails and shows in Needs attention).
- Object path `{user_id}/{sha256}`. Identical bytes in one account share one object. Accounts never share objects.
- Policies on `storage.objects`: INSERT and SELECT allowed when `(storage.foldername(name))[1] = auth.uid()::text`; no UPDATE or DELETE for clients. The worker uses the service role.
- Uploads: Apple clients use a signed upload URL and PUT, which works from background sessions. The extension uses resumable TUS uploads with the user's JWT, so a suspended event page resumes where it stopped. The extension sends 6 MiB chunks, as the Supabase documentation requires for the hosted project (the local stack accepts any chunk size; recheck on the hosted project, 21). A 409 "already exists" counts as success. Storage also refuses to sign an upload URL for an object that exists (409 `Duplicate`), and a PUT to a URL signed before the object existed gets the same answer; both count as success (local stack, WP-0.8b, 2026-10-05).
- TUS wire details (local stack, storage-api v1.79.28, WP-0.6, 2026-10-05): `POST /storage/v1/upload/resumable` with `upload-length`, `upload-metadata` (`bucketName`, `objectName`, `contentType`, base64) and `x-upsert: false` returns 201 and an absolute `Location`, or 409 "The resource already exists". `HEAD` returns `upload-offset`, also after the upload finished. A `PATCH` at the wrong offset gets 409 "Upload-Offset conflict". The last `PATCH` gets 409 "The resource already exists" when another upload of the same path finished first. An upload URL expires after `TUS_URL_EXPIRY_MS` (local default 1 h), then `HEAD` returns 404 and the client creates a new upload. Storage answers a bad or expired JWT with HTTP 400 and `code: AccessDenied` (not 401), and an expired signed download URL with HTTP 400 and `code: InvalidJWT`. The extension refreshes the JWT or signs the URL again once, then reports the failure.
- Downloads: signed URLs valid 1 h, cached until expiry. Thumbnails download eagerly; originals on demand or when pinned. The web library streams a stored video from a signed URL with Range requests (206) and signs again on a media error (ADR-0020 §5).
- Garbage collection (`maintenance` job, nightly): `storage_gc_candidates({limit})` → `{objects: [{bucket, path, bytes, created_at}]}` lists objects older than 24 h that no `assets` row references (any state, any item), at most `limit` (1000) per call. The worker deletes them through the Storage API (`remove`), then calls `storage_gc_done({objects: [{bucket, path}]})` → `{removed, still_present, rearmed, failed, requeued}`, and repeats until the list is empty. Deleting `storage.objects` rows directly would leave the files in place. Deleting one of two saves that share bytes never removes the other's object, because the remaining asset row still references it. If the same bytes were saved and marked uploaded between the listing and the removal, `storage_gc_done` sets that asset back to `pending_upload` (`rearmed`), so its origin device uploads it again. A worker asset (`acquisition = worker`) has no device to upload it: it becomes `failed` (`failed`), and the job in `assets.job_id` runs again when it is `done` or `failed` and still has the item's current input (`requeued`; the same as `rerun`, so it writes a new asset). For an item in Trash that job becomes `cancelled`, so a restore runs it; for an older input it becomes `superseded`, so it runs when that input comes back.
- `asset_mark_uploaded({protocol_version, asset_id})` → `{status, seq, asset}`: `applied`; `object_missing`; `size_mismatch` (with `expected_bytes`, `actual_bytes`, both integers); `forbidden_reference` (field `asset_id`); `target_deleted` (the item was purged, with `deleted_at`, `purged_at`; after compaction removes the purge entry, `forbidden_reference`). It compares `storage.objects.metadata->>'size'` with `bytes`, then queues the jobs that wait for the asset. Calling it again is `applied` with no change.

## Account deletion

1. `delete_account({protocol_version, confirm_email})` → `{status: requested | email_mismatch}` checks that the email matches the session (case and outer spaces ignored), records `account_deletions(state = requested)`, clears the user's APNs tokens, cancels the account's item jobs, queues the `purge_account` job, and returns. Every client RPC now returns `{status: account_deleted}` for this user (02 §3). Client RPCs that write check again after they take the user lock, so a call that started before the request committed applies nothing. The client signs out and deletes its local databases and caches for the account.
2. The worker's `purge_account` job runs resumable steps, recording each in `account_deletions.state` (the step in progress, then `done`):
   - `storage`: list and remove every object under `{uid}/` in both buckets, 1000 per call, until none remain.
   - `rows`: `purge_account_rows` deletes the user's rows from every table.
   - `auth`: `auth.admin.deleteUser(uid)`.
   - `done`.
3. Any step can be re-run. A failure records `error` and retries with backoff (`job_fail` with `retryable`).

The step RPCs take `{job_id, claim_token}` of the running `purge_account` job; a job that is not running with that token gets `superseded`.
- `account_deletion_next` → `{status, deletion: {user_id, state, step, requested_at, updated_at, error}}`; `step` is the step to run now (`storage` while `requested`), null when `done`.
- `account_deletion_update({…, state, error})` → `{status: ok | invalid, deletion, detail}`. `state` stays or moves one step on. `rows` needs no object left under `{uid}/`, `auth` needs no item row left, `done` needs the Auth user deleted. `error` is recorded; null clears it.
- `purge_account_rows` → `{status, deleted: {<table>: count}}` runs from step `rows` on (later calls delete nothing) and keeps the `purge_account` job and the `account_deletions` row. The worker then calls `job_complete` with no outputs.

Copy shown before deletion: what is removed (library, files, devices, reminders), that backups keep deleted data for up to 30 days, and that unsynced work on other devices is lost when they next connect.

## Backups and restore

- **Database:** Supabase daily backups (Pro; 7 days retention). They do not include Storage objects.
- **Media:** nightly `rclone sync` from the Storage S3 endpoint to Cloudflare R2 bucket `saver-mirror`, with `--backup-dir r2:saver-mirror-deleted/<date>` so deletions are recoverable; an R2 lifecycle rule removes `saver-mirror-deleted/` objects after 30 days. The mirror runs on the home box, so new media passes through the home connection once; the first run downloads the whole bucket and counts against Supabase egress.
- **Restore drill (WP-5.3):** restore a database backup into a clean project, copy R2 into its Storage, run `verify_assets` (every `uploaded` asset has an object; sampled sha256 match), open the library on one device.

## Assistant Edge Functions (WP-6.4, ADR-0011)

`assistant-tag` (WP-6.4), `assistant-research` (WP-7.2) and `assistant-chat` (WP-8.2) call the Claude API with
the function secret `ANTHROPIC_API_KEY` (`docs/ops/supabase-setup.md`). `verify_jwt = true`; each function checks
the caller with GoTrue and calls PostgREST with the caller's JWT, so reads and writes are scoped by
`auth.uid()`. They never read the service role key and never fetch listing sites: images arrive from the
device as base64, image URLs on listing hosts are refused (`fetch-url/policy.ts` deny list), and every web
search tool has `blocked_domains` for the listing sites. Before each Claude call a function peeks at the
month's spend with `assistant_log`; at the cap it answers 402 `budget_exhausted`. After each call it logs
one `assistant_calls` row. Shared code: `supabase/functions/_shared/assistant/` (the Claude client is raw
HTTP: an `npm:` import of the SDK makes Deno rewrite the pnpm workspace into `package.json`).

## Server fetch policy

Used by `fetch-url` and the archive worker. Shared cases: `tools/fixtures/fetch-policy-cases.json`.

- Deny-list of listing hosts, never fetched server-side: `hibid.com`, `liveauctioneers.com`, `proxibid.com`, every `amazon.*` site, `a.co`, `amzn.to`, and their subdomains. Image CDNs serving `image/*` are allowed.
- `http` and `https` only, ports 80 and 443.
- Refuse private, loopback, link-local, carrier-grade NAT, metadata and unique-local addresses, checked after DNS resolution and on every redirect. Follow at most 3 redirects.
- `fetch-url`: requires the user JWT, accepts `image/*` only, at most 25 MB and 10 s, writes to the caller's prefix.
- Archive worker: `text/html` at most 5 MB; article images at most 50 per article, 10 MB each.
- `Deno.resolveDns` availability in the Edge runtime is **verify at build time**. Without it, `fetch-url` moves into the worker as a `fetch` job, where resolution and connection can use the same pinned address.
