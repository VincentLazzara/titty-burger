// Move items from a collection page into one of its subcollections (user feedback 2026-11-17:
// "Drag Item From Apartment to Wall Decor"; "Instead of new row … add to subcollection"): the
// items join the subcollection and leave the page's own collection, so they show once, under the
// child. Undo puts back exactly what changed. Used by a drop on a subcollection's card and by
// "Move to" in a card's menu.
import type { Organizer } from '@/core/organize';
import type { LibraryIndex } from '@/core/scope';
import { t } from '@/messages/t';
import type { NotifyOptions } from '@/ui/app/context';
import { organizeMessage } from '@/ui/library/organize/errors';
import { memberHolds, offerUndo } from '@/ui/library/undo';

export interface MoveIntoApp {
  organize: Organizer;
  notify(message: string, opts?: NotifyOptions | 'info' | 'error'): void;
  library: { index: LibraryIndex };
}

/** The ids that `move` would add to `to` and take out of `from`. */
export function planMove(
  index: Pick<LibraryIndex, 'byId' | 'memberships'>,
  ids: string[],
  from: string,
  to: string,
): { added: string[]; removed: string[] } {
  const live = [...new Set(ids)].filter((id) => index.byId.has(id));
  return {
    added: live.filter((id) => !index.memberships.get(id)?.has(to)),
    removed: live.filter((id) => index.memberships.get(id)?.has(from)),
  };
}

export async function moveIntoSubcollection(
  app: MoveIntoApp,
  ids: string[],
  from: string,
  to: string,
): Promise<boolean> {
  const { index } = app.library;
  const name = (index.collectionById.get(to)?.name as string | undefined) ?? '';
  const fromName = (index.collectionById.get(from)?.name as string | undefined) ?? '';
  const { added, removed } = planMove(index, ids, from, to);
  if (!added.length && !removed.length) {
    app.notify(t('drag.already', { name }));
    return false;
  }
  const count = new Set([...added, ...removed]).size;
  let joined = false;
  try {
    if (added.length) await app.organize.setMembership(true, added, to);
    joined = true;
    if (removed.length) await app.organize.setMembership(false, removed, from);
  } catch (error) {
    // Half done (in the child, still in the parent): take them out of the child again, so the
    // items are where they were and do not show twice.
    if (joined && added.length) {
      await app.organize.setMembership(false, added, to).catch(() => undefined);
    }
    app.notify(organizeMessage(error), 'error');
    return false;
  }
  // Undo in the toast and on ⌘Z, one step (it was the toast's alone, so ⌘Z took an older step);
  // undone either way, the toast says so in its place (round 2, 2026-11-29).
  offerUndo(app.notify, {
    message: t('page.sub.moved', { count, name }),
    undone: t('page.sub.undone', { count, name: fromName }),
    key: `move-into:${to}`,
    label: t('drag.undo'),
    undo: async () => {
      if (removed.length) await app.organize.setMembership(true, removed, from);
      if (added.length) await app.organize.setMembership(false, added, to);
    },
    redo: async () => {
      if (added.length) await app.organize.setMembership(true, added, to);
      if (removed.length) await app.organize.setMembership(false, removed, from);
    },
    // ⌘Z reaches it any time later: only while the items are still where the move put them (in
    // the child, out of the page), and redone only while they are where the undo put them. Moved
    // on since (another device), they stay (round 2 review).
    stillDone: both(memberHolds(added, to, true), memberHolds(removed, from, false)),
    stillUndone: both(memberHolds(removed, from, true), memberHolds(added, to, false)),
  });
  return true;
}

const both = (a: () => Promise<boolean>, b: () => Promise<boolean>) => async (): Promise<boolean> =>
  (await a()) && (await b());
