// Taking members out of a stack (round 2, 2026-11-29: "a stack sheet's members can't be dragged
// out of the stack"): "Remove from stack", or a member dragged past the sheet's edge. Dropped on a
// collection (a sidebar row, a rail tile, a Home card, a page's collection card), the member also
// joins it: it is added (R-28), or moved in from the page under the sheet when the collection is
// below that page, as a page card's drop does (PageDnd outsideDropMode). Either way it is one
// step of the library's undo (the toast's Undo and ⌘Z): Undo takes it out of the collection again
// and puts it back in the stack, in its place (Stacker.putBack).
import type { Organizer } from '@/core/organize';
import type { LibraryIndex } from '@/core/scope';
import type { Stacker } from '@/core/stacks';
import { t } from '@/messages/t';
import type { PointerDropMode } from '@/ui/library/drag/pointerTargets';
import { planMove } from '@/ui/page/move_into';
import { organizeMessage } from '../organize/errors';
import { offerUndo, rowsHold, type Notify, type UndoStep } from '../undo';

export interface TakeOutApp {
  organize: Pick<Organizer, 'setMembership'>;
  notify: Notify;
  library: { index: Pick<LibraryIndex, 'byId' | 'memberships' | 'collectionById'> };
}

/** Where the members go besides out of the stack: a collection, as its drop would take them. */
export interface TakeOutTo {
  collectionId: string;
  mode: PointerDropMode;
  /** The collection page under the sheet (a move takes the members out of it). */
  pageId: string | null;
}

export interface TakenOut {
  /** The step on the library's undo stack (the sheet's ⌘Z undoes it too). */
  step: UndoStep;
  /** The stack went: fewer than two members were left (R-26). */
  dissolved: boolean;
}

/**
 * Takes `ids` out of stack `stackId` (named `label` in the toast) and, with `to`, into that
 * collection. Null when nothing changed, or when it failed (the error is said, nothing is left
 * half done).
 */
export async function takeOutOf(
  app: TakeOutApp,
  stacker: Pick<Stacker, 'takeOut' | 'putBack'>,
  opts: { stackId: string; label: string; ids: string[]; to?: TakeOutTo },
): Promise<TakenOut | null> {
  const { index } = app.library;
  let taken;
  try {
    taken = await stacker.takeOut(opts.stackId, opts.ids);
  } catch (error) {
    app.notify(organizeMessage(error), 'error');
    return null;
  }
  if (!taken) return null;
  let current = taken;
  const ids = taken.taken.map((m) => m.id);
  const count = ids.length;
  const stack = opts.label;
  const to = opts.to;
  const name = to ? ((index.collectionById.get(to.collectionId)?.name as string) ?? '') : '';
  const plan =
    to?.mode === 'move' && to.pageId
      ? planMove(index, ids, to.pageId, to.collectionId)
      : {
          added: to ? ids.filter((id) => !index.memberships.get(id)?.has(to.collectionId)) : [],
          removed: [] as string[],
        };
  const { added, removed } = plan;
  const join = async () => {
    if (added.length) await app.organize.setMembership(true, added, to!.collectionId);
    if (removed.length) await app.organize.setMembership(false, removed, to!.pageId!);
  };
  const leave = async () => {
    if (removed.length) await app.organize.setMembership(true, removed, to!.pageId!);
    if (added.length) await app.organize.setMembership(false, added, to!.collectionId);
  };
  try {
    await join();
  } catch (error) {
    // Nothing half done: out of the collection again, back in the stack.
    await leave().catch(() => undefined);
    await stacker.putBack(taken).catch(() => undefined);
    app.notify(organizeMessage(error), 'error');
    return null;
  }
  const message = !to
    ? t('stack.removed', { count, name: stack })
    : !added.length && !removed.length
      ? t('stack.outAlready', { count, stack, name })
      : t(to.mode === 'move' ? 'stack.outMoved' : 'stack.outAdded', { count, stack, name });
  const step = offerUndo(app.notify, {
    message,
    key: `stack-out:${opts.stackId}`,
    label: t('stack.undo'),
    undone: t('stack.putBack', { count, name: stack }),
    undo: async () => {
      await leave();
      const back = await stacker.putBack(current);
      // A stack made again has a new id: a redo takes them out of that one.
      if (back) current = { ...current, stackId: back, dissolved: null };
    },
    redo: async () => {
      const again = await stacker.takeOut(current.stackId, ids);
      if (again) current = again;
      await join();
    },
    // Still out of every stack, as the take left them (one stacked since is that stack's now).
    stillDone: rowsHold('items', ids, (r) => r.stack_id == null),
  });
  return { step, dissolved: taken.dissolved !== null };
}
