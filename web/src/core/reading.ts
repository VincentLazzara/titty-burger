// Reading (WP-10.55; the user, 2026-11-13: "read later and mark as read", "reader view (no ads,
// recipes from JSON-LD)"). A reading item is an article (an article item or a page whose kind is
// article), or a bookmark made available for reading (it has a live reading_content row, DEC-10). items.read_at (0039) says when the user marked it
// read; null is unread, and Read later lists the unread ones. A bookmark becomes readable when the
// client creates its reading_content row in state `link_saved` (0005 allows no other first state):
// the server opens an archive job for it (0010 job_input, after_change) and the row moves to
// `preparing`, then `available` (or `failed` / `unsupported`, with the server's message in `error`).
import type { Row } from '@saver/extension/sync/merge';

/** What reading_content.state says, or null when the item has no live row. */
export type ReaderPhase = 'link_saved' | 'preparing' | 'available' | 'failed' | 'unsupported';

const PHASES = new Set<string>(['link_saved', 'preparing', 'available', 'failed', 'unsupported']);

/** The lookups reading needs from the library index (a subset of LibraryIndex). */
export interface ReadingLookup {
  readable?: ReadonlySet<string>;
  reading?: ReadonlyMap<string, Row>;
}

/**
 * An article: an article item, a saved page that says it is an article (items.source_kind, 0039:
 * the reading card's pages, saved as bookmarks by web and extension capture), or an item with a live
 * reading_content row (a bookmark made readable). The kind switch only changes the card's face, so
 * a page that says it is an article is one whether or not it wears the reading card.
 */
export function isReadingItem(item: Row, index: ReadingLookup | null | undefined): boolean {
  return (
    item.type === 'article' ||
    item.source_kind === 'article' ||
    Boolean(index?.readable?.has(item.id))
  );
}

/** The user marked it read (items.read_at is set). */
export const isRead = (item: Row): boolean =>
  typeof item.read_at === 'string' && item.read_at.length > 0;

/** The item's live reading_content row's state, or null. */
export function readerPhase(reading: Row | null | undefined): ReaderPhase | null {
  if (!reading || reading.deleted_at != null) return null;
  const state = String(reading.state ?? '');
  return PHASES.has(state) ? (state as ReaderPhase) : null;
}

/** The item's web address, when a server could fetch it. */
const webAddress = (item: Row): boolean =>
  typeof item.source_url === 'string' && /^https?:\/\//i.test(item.source_url);

/**
 * "Make readable" is offered: a live bookmark (or an article without its row) with a web address,
 * no live reading_content row yet, and the reader switch on.
 */
export function canMakeReadable(
  item: Row,
  index: ReadingLookup | null | undefined,
  readerOn: boolean,
): boolean {
  if (!readerOn || item.deleted_at != null || item.purged_at != null) return false;
  if (item.type !== 'bookmark' && item.type !== 'article') return false;
  if (!webAddress(item)) return false;
  return readerPhase(index?.reading?.get(item.id)) === null;
}

/** Reading speed for an estimate, words a minute (the reading card's, kind_layout.ts). */
export const WORDS_PER_MINUTE = 230;

/** Minutes to read `words` words, at least 1; null without a count. */
export function minutesFor(words: unknown): number | null {
  if (typeof words !== 'number' || !Number.isFinite(words) || words <= 0) return null;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/** The writes that mark items read (now) or unread, by id. */
export function readWrites(itemIds: string[], read: boolean, now = new Date()) {
  const at = read ? now.toISOString() : null;
  return Object.fromEntries(itemIds.map((id) => [id, at])) as Record<string, string | null>;
}
