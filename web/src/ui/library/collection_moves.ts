// Nest, un-nest and move a collection with an Undo toast (ADR-0018 §2): every move says where the
// collection went, and Undo (or ⌘Z) writes its old parent and sort key back.
import { storedParent } from '@/core/hierarchy';
import { OrganizeError, type Organizer } from '@/core/organize';
import type { LibraryIndex } from '@/core/scope';
import type { NotifyOptions } from '@/ui/app/context';
import { t } from '@/messages/t';
import { organizeMessage } from './organize/errors';
import { offerUndo, rowsHold } from './undo';

export interface MoveApp {
  organize: Organizer;
  notify(message: string, opts?: NotifyOptions | 'info' | 'error'): void;
  library: { index: LibraryIndex };
}

/**
 * Moves `id` under `parentId` (null: the top level); with `index`, to that position among its new
 * siblings (without it). False when refused (a cycle, or past the server's depth bound): nothing is
 * written and the reason is shown.
 */
export async function moveCollectionTo(
  app: MoveApp,
  id: string,
  parentId: string | null,
  index?: number,
): Promise<boolean> {
  const { index: lib } = app.library;
  const row = lib.collectionById.get(id);
  if (!row) return false;
  const why = lib.hierarchy.nestError(id, parentId);
  if (why) {
    // What the server would refuse, said before anything is written.
    const code =
      why === 'cycle'
        ? 'nesting_cycle'
        : why === 'too_deep'
          ? 'nesting_too_deep'
          : 'no_such_collection';
    app.notify(organizeMessage(new OrganizeError(code)), 'error');
    return false;
  }
  const was = { parent: lib.hierarchy.parentOf(id), key: String(row.sort_key ?? '') };
  // The siblings' keys a move among tied keys re-keyed: Undo puts them back too.
  let rekeyed: Record<string, string> = {};
  try {
    if (was.parent !== parentId) await app.organize.setCollectionParent(id, parentId);
    if (index !== undefined) rekeyed = await app.organize.moveCollection(id, index);
  } catch (e) {
    app.notify(organizeMessage(e), 'error');
    return false;
  }
  const name = row.name as string;
  const parent = parentId ? (lib.collectionById.get(parentId)?.name as string) : null;
  const message =
    was.parent === parentId
      ? t('collections.movedHere', { name })
      : parent
        ? t('collections.movedInto', { name, parent })
        : t('collections.movedTop', { name });
  // Undo, in the toast and on ⌘Z (the library's undo stack, audit AU-4); ⇧⌘Z makes the move again.
  offerUndo(app.notify, {
    message,
    key: `collection-move-${id}`,
    label: t('collections.undo'),
    undo: () => app.organize.placeCollection(id, was.parent, was.key, rekeyed),
    stillDone: rowsHold('collections', [id], (r) => storedParent(r) === parentId),
    stillUndone: rowsHold('collections', [id], (r) => storedParent(r) === was.parent),
    redo: async () => {
      if (was.parent !== parentId) await app.organize.setCollectionParent(id, parentId);
      if (index !== undefined) await app.organize.moveCollection(id, index);
    },
  });
  return true;
}
