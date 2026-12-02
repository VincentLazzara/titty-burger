// Making a stack and taking cards out of their stacks, each as one step of the library's undo
// (the toast's Undo and ⌘Z, ../undo.ts). ⌘Z reaches a step any time later, so a step undoes only
// while the cards are as it left them: a card moved to another stack or taken out since (here or
// on another device) is left where it is, and the toast says so (round 2 review, 2026-12-01).
// The selection bar, the grid's menu and a drop on a card (drag/useStackDropTarget.ts) use them.
import type { Stacker, StackTakeUndo } from '@/core/stacks';
import { t } from '@/messages/t';
import { organizeMessage } from '../organize/errors';
import { offerUndo, rowsHold, type Notify, type UndoStep } from '../undo';

/**
 * Offers Undo for stack `id`, just made of `ids` (Stacker.create). Undo takes those cards out of
 * it, so the stack goes (one added since stays, and goes too when it is left alone, R-26). No
 * redo: the undo deletes the stack's row, and a deleted row is not made live again by a write
 * (only an item has a restore), so a redo could not bring back the same stack.
 */
export function offerStackMade(
  notify: Notify,
  stacker: Pick<Stacker, 'takeOut'>,
  id: string,
  ids: string[],
): UndoStep {
  return offerUndo(notify, {
    message: t('stack.created', { count: ids.length }),
    key: `stack:${id}`,
    label: t('stack.undo'),
    undo: () => stacker.takeOut(id, ids),
    stillDone: rowsHold('items', ids, (r) => r.stack_id === id),
  });
}

/**
 * Takes `ids` out of the stacks they are in (`stackOf` names each one's) as one step: undo puts
 * each card back in its stack, in its place (Stacker.putBack; a stack that went is made again),
 * and redo takes them out again. False when none was in a stack, or it failed (the error is said,
 * nothing is left half done).
 */
export async function takeOutOfStacks(
  notify: Notify,
  stacker: Pick<Stacker, 'takeOut' | 'putBack'>,
  ids: string[],
  stackOf: (id: string) => string | null | undefined,
  message: string,
): Promise<boolean> {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const stackId = stackOf(id);
    if (stackId) groups.set(stackId, [...(groups.get(stackId) ?? []), id]);
  }
  let taken: StackTakeUndo[] = [];
  try {
    for (const [stackId, members] of groups) {
      const one = await stacker.takeOut(stackId, members);
      if (one) taken.push(one);
    }
  } catch (error) {
    for (const one of [...taken].reverse()) await stacker.putBack(one).catch(() => undefined);
    notify(organizeMessage(error), 'error');
    return false;
  }
  if (!taken.length) return false;
  const out = taken.flatMap((one) => one.taken.map((m) => m.id));
  offerUndo(notify, {
    message,
    undo: async () => {
      const back: StackTakeUndo[] = [];
      for (const one of taken) {
        const stackId = await stacker.putBack(one);
        // A stack made again has a new id: a redo takes them out of that one.
        back.push(stackId ? { ...one, stackId, dissolved: null } : one);
      }
      taken = back;
    },
    redo: async () => {
      const again: StackTakeUndo[] = [];
      for (const one of taken) {
        const next = await stacker.takeOut(
          one.stackId,
          one.taken.map((m) => m.id),
        );
        again.push(next ?? one);
      }
      taken = again;
    },
    // Still out of every stack, as the take left them (one stacked since is that stack's now).
    stillDone: rowsHold('items', out, (r) => r.stack_id == null),
    // Each back in its stack, as the undo left it.
    stillUndone: async () => {
      for (const one of taken) {
        const ids = one.taken.map((m) => m.id);
        if (!(await rowsHold('items', ids, (r) => r.stack_id === one.stackId)())) return false;
      }
      return true;
    },
  });
  return true;
}
