// Mark as read / unread with Undo (WP-10.55; the user, 2026-11-13: "read later and mark as read",
// "we want it to work right and smooth ... rather than ... cause more work undoing it"). The items'
// read_at goes to now (or null) in one transaction, and the toast offers Undo, which puts back what
// each item had. The open item's dock, the card's "•••" menu and the grid's context menu use it.
import type { Row } from '@saver/extension/sync/merge';
import { readWrites } from '@/core/reading';
import type { NotifyOptions } from '@/ui/app/context';
import { t } from '@/messages/t';
import { offerUndo, rowsHold } from '../undo';
import { organizeMessage } from './errors';

export interface ReadMarker {
  setReadAt(values: Record<string, string | null>): Promise<void>;
}

type Notify = (message: string, opts?: NotifyOptions | 'info' | 'error') => void;

/**
 * Whether a row's read_at is the time `at` (both unset counts). By the instant, not the text: the
 * sync brings the row back as the server writes it (+00:00, not toISOString's Z), and Undo pressed
 * after that sync did nothing (integration check 2026-11-29).
 */
function sameReadAt(value: unknown, at: string | null): boolean {
  if (value == null || at === null) return (value ?? null) === at;
  return Date.parse(String(value)) === Date.parse(at);
}

/** Marks the items read (or unread) and offers Undo; false when the write failed (it is shown). */
export async function markRead(
  organize: ReadMarker,
  notify: Notify,
  items: Row[],
  read: boolean,
  now = new Date(),
): Promise<boolean> {
  if (!items.length) return false;
  const before = Object.fromEntries(
    items.map((i) => [i.id, typeof i.read_at === 'string' ? i.read_at : null]),
  ) as Record<string, string | null>;
  const ids = items.map((i) => i.id);
  try {
    await organize.setReadAt(readWrites(ids, read, now));
  } catch (e) {
    notify(organizeMessage(e), 'error');
    return false;
  }
  const count = ids.length;
  // Undo, in the toast and on ⌘Z (the library's undo stack, audit AU-4), puts back what was there.
  const writes = readWrites(ids, read, now);
  offerUndo(notify, {
    message: t(read ? 'reading.markedRead' : 'reading.markedUnread', { count }),
    key: `read:${ids.join(',')}`,
    label: t('reading.undo'),
    undo: () => organize.setReadAt(before),
    redo: () => organize.setReadAt(writes),
    stillDone: rowsHold('items', ids, (r) => sameReadAt(r.read_at, writes[r.id])),
    stillUndone: rowsHold('items', ids, (r) => sameReadAt(r.read_at, before[r.id])),
  });
  return true;
}
