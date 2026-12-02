// Renaming a collection with Undo (audit AU-4): the page's title and the sidebar's Rename both
// write through here, so ⌘Z (or ⇧⌘Z) on the library's undo stack takes the name back (or again).
import { t } from '@/messages/t';
import { offerUndo, rowsHold, type Notify } from '../undo';
import { act } from './errors';

export interface Renamer {
  renameCollection(id: string, name: string): Promise<void>;
}

/** The same name as stored: renameCollection trims it and folds its spaces. */
const same = (stored: unknown, name: string) =>
  String(stored ?? '')
    .replace(/\s+/g, ' ')
    .trim() === name.replace(/\s+/g, ' ').trim();

/** Renames `id` from `was` to `next`; false when the write failed (it is shown). */
export async function renameCollection(
  organize: Renamer,
  notify: Notify,
  id: string,
  was: string,
  next: string,
): Promise<boolean> {
  if (next.trim() === was.trim()) return true;
  const ok = await act(notify, () => organize.renameCollection(id, next));
  if (ok)
    offerUndo(notify, {
      message: t('undo.renamed', { name: next.trim() }),
      quiet: true,
      undo: () => organize.renameCollection(id, was),
      redo: () => organize.renameCollection(id, next),
      stillDone: rowsHold('collections', [id], (r) => same(r.name, next)),
      stillUndone: rowsHold('collections', [id], (r) => same(r.name, was)),
    });
  return ok;
}
