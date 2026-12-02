# ADR-0010 — Export folder format

Status: Proposed (engineering default, WP-2.10)

## Context
SYS-05 and TEST-23: the user takes original files and saved context out of the library. Other tools and later imports read the export, so a change to its layout or to `item.json` breaks them. Plan `12` WP-2.10 gives the outline; this ADR fixes the details.

## Decision
- The export is one folder (default name `Saver Export <yyyy-MM-dd>`; ` 2`, ` 3` when it exists) with `index.md` and one folder per item, `<yyyy-MM-dd>-<slug>`. The date is the item's `created_at` in the device's time zone. The slug is the title (else source title, else domain, else the item type) in lower case, accents removed, letters and digits of any script joined by `-`, at most 60 characters.
- Names are unique in their folder without regard to case or Unicode normalization (APFS default volumes): the second one gets `-2`, then `-3`, before the extension. File names have no `/`, `\`, `:`, control characters, leading dots, or trailing dots and spaces, and have at most 100 characters.
- An item folder has:
  - `original.<ext>` (`-2`, `-3` for more originals) and `screenshot.<ext>` for snips and screenshot fallbacks. An imported file (`type = file` or `captured_by = import`) keeps its own name when the title ends with an extension that fits its type.
  - `article.html`: the asset named by `reading_content.html_asset_id`, as a full HTML page, after the client sanitizer pass (`ArticleSanitizer`, `03`: clients sanitize again before they render). Every `saver-asset://<id>` becomes `images/<nnn>.<ext>`. Only the `article_image` assets that this HTML names are exported, in document order. An image that is not exported gets an empty `src`.
  - `transcript.txt` (one segment for each line) and `transcript.vtt` (WebVTT, one cue for each segment, `&`, `<` and `>` escaped in the cue text) from `transcripts.segments_asset_id`.
  - `polished/polished.<ext>` only when the user chooses polished images. Never `thumbnail` or `snapshot` assets.
  - `note.md` when the item has a note: the head version, then each other conflict leaf (an empty one too) under "## Other version (from <device>)".
  - `item.json`, `schema_version: 1`, snake_case keys, absent values left out: item fields, `source {url, title, domain}`, `tags` (display names), `collections [{id, name, parent_id, parent_name}]`, `note {file, body_md, conflict, versions}`, `assets [{id, role, acquisition, mime, width, height, bytes, sha256, source_image_url, origin_device, created_at, file | files, unavailable}]`, `reading`, `transcript`, and `details` (the `product_details` or `auction_details` columns without sync bookkeeping, `raw_snapshot` and `polish_params`).
- A file that is not on the device downloads first (`SyncEngine.fetchNow`). A file that cannot be had keeps its `assets` entry with `unavailable` (`not_uploaded_yet`, `upload_failed`, `not_on_server`, `offline`, `signed_out`, `sync_stopped`, `download_failed`, `unreadable`) and is listed in the "Export report" section of `index.md`. The export does not stop for it.
- The export writes to a hidden folder in the destination and renames it when everything is written. Cancel removes the hidden folder.
- `index.md`, `note.md` headings and the report text are English. They are part of the data format, like the file names, and do not go through a string catalog. The app shows the report from `ExportReport` with its own localized strings.

## Consequences
- A change to the layout or to `item.json` fields raises `schema_version`.
- An export made in another locale has the same names and headings, so tools can parse it.
- Worker assets that an earlier archive run left (`21`, WP-4.1 open item) are not exported, because the export follows `html_asset_id` and the HTML.
- Exported tag names are the display names. The normalized form can be computed again (`tools/fixtures/tag-norm-cases.json`).

## Alternatives considered
- Title-based file names for every file (as in drag-out): the folder already has the title, and role names let a tool find the original without `item.json`.
- One flat folder of originals: loses notes, sources and the tie between a screenshot and its item.
- A zip archive: needs a second step to reuse the files and cannot be written while files still download.
- Localized `index.md`: an export from a French Mac would need a French parser.
