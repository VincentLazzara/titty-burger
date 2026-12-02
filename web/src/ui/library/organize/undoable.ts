// Organize actions with their step on the library's undo (audit AU-4; round 2 review, 2026-12-01:
// the open item's Favorite, Archive and Pin, and the grid menu's and selection bar's actions, had
// none, so ⌘Z right after them undid an older, unrelated step). Each does what F, E and P do
// (shortcuts.ts): undo and redo touch only the items it changed, and each first checks that the
// rows are still as the action (or its undo) left them. The stack is in ../undo.ts.
import type { Row } from '@saver/extension/sync/merge';
import { tagNorm } from '@saver/extension/sync/tags';
import type { Organizer } from '@/core/organize';
import type { LibraryIndex } from '@/core/scope';
import { t } from '@/messages/t';
import { memberHolds, offerUndo, rowsHold, tagHolds, type Notify } from '../undo';
import { act } from './errors';

export type Flag = 'favorite' | 'archived' | 'pinned';

type FlagOrganizer = Pick<Organizer, 'setFavorite' | 'setArchived' | 'pin' | 'unpin'>;

const isOn: Record<Flag, (row: Row) => boolean> = {
  favorite: (r) => Boolean(r.favorite),
  archived: (r) => Boolean(r.archived),
  pinned: (r) => r.pin_key != null,
};

function setFlag(organize: FlagOrganizer, flag: Flag, on: boolean, ids: string[]) {
  if (flag === 'favorite') return organize.setFavorite(on, ids);
  if (flag === 'archived') return organize.setArchived(on, ids);
  return on ? organize.pin(ids) : organize.unpin(ids);
}

function flagMessage(flag: Flag, on: boolean, count: number): string {
  if (flag === 'favorite') return t(on ? 'organize.favorite' : 'organize.unfavorite');
  if (flag === 'pinned') return t(on ? 'organize.pin' : 'organize.unpin');
  return t(on ? 'organize.archivedCount' : 'organize.unarchivedCount', { count });
}

/**
 * Turns `flag` on (or off) for `ids`. `rowOf` gives each item's row as shown, to know which ones
 * it changes (one not there counts as changed). Favorite and Pin are quiet, as F and P (the card
 * shows them); Archive says `message` in a toast with Undo. False when it failed (it is said).
 */
export async function flagWithUndo(
  organize: FlagOrganizer,
  notify: Notify,
  flag: Flag,
  on: boolean,
  ids: string[],
  rowOf: (id: string) => Row | undefined,
  message = flagMessage(flag, on, ids.length),
): Promise<boolean> {
  const changed = ids.filter((id) => {
    const row = rowOf(id);
    return !row || isOn[flag](row) !== on;
  });
  if (!(await act(notify, () => setFlag(organize, flag, on, ids)))) return false;
  const quiet = flag !== 'archived';
  if (!changed.length) {
    // Nothing to undo: the toast says what was asked, without Undo.
    if (!quiet) notify(message);
    return true;
  }
  offerUndo(notify, {
    message,
    quiet,
    undo: () => setFlag(organize, flag, !on, changed),
    redo: () => setFlag(organize, flag, on, changed),
    stillDone: rowsHold('items', changed, (r) => isOn[flag](r) === on),
    stillUndone: rowsHold('items', changed, (r) => isOn[flag](r) !== on),
  });
  return true;
}

/**
 * Adds `ids` to collection `collectionId` and says `message` with Undo, which takes out only the
 * items it added. False when it failed (it is said).
 */
export async function collectWithUndo(
  organize: Pick<Organizer, 'setMembership'>,
  notify: Notify,
  index: Pick<LibraryIndex, 'memberships'>,
  ids: string[],
  collectionId: string,
  message: string,
): Promise<boolean> {
  const added = [...new Set(ids)].filter((id) => !index.memberships.get(id)?.has(collectionId));
  if (!(await act(notify, () => organize.setMembership(true, ids, collectionId)))) return false;
  if (!added.length) {
    notify(message);
    return true;
  }
  offerUndo(notify, {
    message,
    key: `collect:${collectionId}`,
    undo: () => organize.setMembership(false, added, collectionId),
    redo: () => organize.setMembership(true, added, collectionId),
    stillDone: memberHolds(added, collectionId, true),
    stillUndone: memberHolds(added, collectionId, false),
  });
  return true;
}

/**
 * Adds `tag` to `ids` and says `message` with Undo, which takes it off only the items that did not
 * have it. False when it failed (it is said).
 */
export async function tagWithUndo(
  organize: Pick<Organizer, 'updateTags'>,
  notify: Notify,
  index: Pick<LibraryIndex, 'labels'>,
  ids: string[],
  tag: string,
  message: string,
): Promise<boolean> {
  const norm = tagNorm(tag);
  const fresh = ids.filter((id) => !index.labels(id).some((l) => l.norm === norm));
  if (!(await act(notify, () => organize.updateTags(ids, [tag], [])))) return false;
  if (!fresh.length || !norm) {
    notify(message);
    return true;
  }
  const every = (present: boolean) => async () => {
    for (const id of fresh) if (!(await tagHolds(id, norm, present, tagNorm)())) return false;
    return true;
  };
  offerUndo(notify, {
    message,
    undo: () => organize.updateTags(fresh, [], [norm]),
    redo: () => organize.updateTags(fresh, [tag], []),
    stillDone: every(true),
    stillUndone: every(false),
  });
  return true;
}
