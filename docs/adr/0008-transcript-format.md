# ADR-0008 — Transcript asset format and caption choice

Status: Proposed (engineering default)

## Context
A saved video gets a text version (READ-03). Clients on Mac and iPhone read it, group it into paragraphs with links to the source (WP-4.4), and search it. The file stays in Storage and in exports, so changing the format later means migrating stored objects and old clients.

## Decision
- The `transcript` asset is UTF-8 JSON: `{"version": 1, "source": "captions" | "asr", "language": "<ISO 639-1>", "segments": [{"start": s, "end": s, "text": "..."}]}`. Times are seconds from the start of the video. Segments are in time order, do not overlap and are never empty. The full contract is in `03` ("Transcribe output").
- The plain text goes to `transcripts.text` (server-only, for search). The language and source are also in the `transcripts` row.
- Captions are used only when they are the video's own English captions (manual first). A machine translation is never presented as captions. Everything else goes to speech recognition, and the detected language is the label.

## Consequences
- Paragraph grouping is the client's job, so the grouping rule can change without a migration (2 s pause or about 60 s, WP-4.4).
- Word timings are not stored. A later per-word link needs version 2.
- A video in another language gets speech recognition even when YouTube offers a translated track. This costs worker time and is lower quality than human captions, but the text is the speaker's own words.

## Alternatives considered
- WebVTT as stored format: keeps cue noise (rolling duplicates, tags) and has no language or source field.
- One text blob: loses timestamps, which the source links need.
- Using the translated YouTube track: faster, but the result is not the video's own words and its label would be wrong.
