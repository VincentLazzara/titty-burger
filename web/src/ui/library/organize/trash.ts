// Move to Trash with Undo (WP-10.37, feedback B1: "right click menu for quick actions (delete)"):
// the items go to the Trash at once and the toast offers Undo, which restores them, as ⌘Z does.
// The context menu of the grid, a collection page and Auctions use it, and so does the Delete key.
import type { NotifyOptions } from '@/ui/app/context';
import { t } from '@/messages/t';
import { offerUndo, rowsHold } from '../undo';
import { organizeMessage } from './errors';

export interface Trasher {
  moveToTrash(ids: string[]): Promise<void>;
  restoreFromTrash(ids: string[]): Promise<void>;
}

type Notify = (message: string, opts?: NotifyOptions | 'info' | 'error') => void;

/**
 * Trashes the items and offers Undo, in the toast and on ⌘Z (the library's undo stack, audit
 * AU-4); false when the move failed (the error is shown).
 */
export async function trashWithUndo(organize: Trasher, notify: Notify, ids: string[]) {
  const count = ids.length;
  try {
    await organize.moveToTrash(ids);
  } catch (e) {
    notify(organizeMessage(e), 'error');
    return false;
  }
  offerUndo(notify, {
    message: t('organize.trashed', { count }),
    key: `trash:${ids.join(',')}`,
    label: t('organize.undoTrash'),
    undone: t('organize.restored', { count }),
    undo: () => organize.restoreFromTrash(ids),
    redo: () => organize.moveToTrash(ids),
    // Restored or purged since (another device, the Trash view): nothing to undo.
    stillDone: rowsHold('items', ids, (r) => r.deleted_at != null),
    stillUndone: rowsHold('items', ids, (r) => r.deleted_at == null),
  });
  return true;
}
