# ADR-0005 — Single write path, hybrid logical clocks, explicit merge rules

Status: Proposed (engineering default)

## Context
The spec requires: saves that survive offline use and retries without duplicates; edits to different fields both kept; concurrent note edits both kept; tags and collections consistent; deletes that do not come back; separate accounts that never mix; images that may arrive after their metadata.

## Decision
- One internal function, `app_private.apply_change`, performs every change to synced rows, including worker and cron changes.
- Per-user `seq` serialized by a row lock, `change_log`, receipts for idempotency, permanent item tombstones, 30-day log compaction with a full-resync floor.
- Per-field last-writer-wins on hybrid logical clocks with a server clamp; observed-remove sets for collection membership and tags; a revision graph for notes with explicit resolution.
- Consistent snapshot resync whose pages return current state.
- Every rule expressed as scenario fixtures run by Python, Swift and TypeScript drivers.

## Consequences
- We own a sync protocol; it is specified in `02` and tested by fixtures, pgTAP and three drivers.
- A device with a badly wrong clock can lose last-writer-wins until its clock is fixed; the app warns.

## Alternatives considered
- A CRDT library (Automerge, Yjs): binary documents, harder server-side queries and authorization.
- A managed sync layer for Supabase (for example PowerSync): not evaluated in depth; our merge rules would still need writing, and support inside a Firefox MV3 event page is unknown. Worth a spike if the custom protocol proves expensive.
