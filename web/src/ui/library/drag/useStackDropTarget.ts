// A card as a stack target (R-26, 07 §4.6): while dragged cards hover it for 500 ms it scales 1.03
// and says "Create stack" (or "Add to stack" when it is in a stack); a drop then stacks them, in one
// engine transaction, with Undo. A drop before the hold lands nowhere: the browser shows the card
// as no target until then, so a drag that only passes over cards stacks nothing.
import type { Row } from '@saver/extension/sync/merge';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { StackError } from '@/core/stacks';
import { useStacker } from '@/data/stacks';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { organizeMessage } from '../organize/errors';
import { offerStackMade } from '../stacks/stack_undo';
import { offerUndo, rowsHold } from '../undo';
import { activeDrag, carriesItems, readPayload, setActiveDrag } from './payload';
import '@/styles/stacks.css';

/** How long dragged cards hover a card before a drop stacks them (R-26). */
export const STACK_HOLD_MS = 500;

export type StackDropState = 'idle' | 'hover' | 'armed';

export interface StackDropProps {
  onDragEnter(e: DragEvent<HTMLElement>): void;
  onDragOver(e: DragEvent<HTMLElement>): void;
  onDragLeave(e: DragEvent<HTMLElement>): void;
  onDrop(e: DragEvent<HTMLElement>): void;
  'data-stack-drop'?: 'hover' | 'armed';
  'data-stack-label'?: string;
}

export interface StackDropTarget {
  props: StackDropProps;
  state: StackDropState;
  /** "Create stack" or "Add to stack" once armed, else null. */
  label: string | null;
}

export function useStackDropTarget(item: Row): StackDropTarget {
  const { account, library, notify } = useApp();
  const stacker = useStacker(account);
  const [state, setState] = useState<StackDropState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const depth = useRef(0);
  const stack = library.stacks.stackOf(item);
  const label = state === 'armed' ? t(stack ? 'stack.addTo' : 'stack.create') : null;

  const reset = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    depth.current = 0;
    setState('idle');
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  /** The drag in progress may stack onto this card: not the card itself, not its own stack. */
  const accepts = useCallback(
    (ids: string[] | undefined) => {
      if (!ids?.length || ids.includes(item.id)) return false;
      if (!stack) return true;
      return ids.some((id) => library.index.byId.get(id)?.stack_id !== stack.id);
    },
    [item.id, library.index.byId, stack],
  );

  const drop = useCallback(
    async (ids: string[]) => {
      const fresh = ids.filter((id) => id !== item.id);
      try {
        if (stack) {
          // Only the cards not in it yet: Undo takes out just those, never one that was already
          // a member (round 2 review: it took them all out, and a stack of two went).
          const added = fresh.filter((id) => library.index.byId.get(id)?.stack_id !== stack.id);
          await stacker.add(stack.id, added);
          // Undo in the toast and on ⌘Z, one step; undone, the toast says so (round 2). Each runs
          // only while the cards are as it left them: in this stack, or (undone) in none, with the
          // stack still there. Moved to another stack since, they stay there (round 2 review).
          offerUndo(notify, {
            message: t('stack.added', { count: added.length }),
            key: `stack:${stack.id}`,
            label: t('stack.undo'),
            undo: () => stacker.takeOut(stack.id, added),
            redo: () => stacker.add(stack.id, added),
            stillDone: rowsHold('items', added, (r) => r.stack_id === stack.id),
            stillUndone: async () =>
              (await rowsHold('stacks', [stack.id], (r) => r.deleted_at == null)()) &&
              (await rowsHold('items', added, (r) => r.stack_id == null)()),
          });
        } else {
          const members = [item.id, ...fresh];
          offerStackMade(notify, stacker, await stacker.create(members), members);
        }
      } catch (error) {
        if (!(error instanceof StackError)) notify(organizeMessage(error), 'error');
      }
    },
    [item.id, library.index.byId, notify, stack, stacker],
  );

  const props = useMemo((): StackDropProps => {
    const attrs: Partial<StackDropProps> =
      state === 'idle'
        ? {}
        : { 'data-stack-drop': state, ...(label ? { 'data-stack-label': label } : {}) };
    return {
      ...attrs,
      onDragEnter(e) {
        if (!carriesItems(e.dataTransfer) || !accepts(activeDrag()?.ids)) return;
        depth.current += 1;
        if (depth.current > 1) return;
        setState('hover');
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState('armed'), STACK_HOLD_MS);
      },
      onDragOver(e) {
        if (state !== 'armed' || !carriesItems(e.dataTransfer)) return;
        // Armed: this card takes the drop (and no collection or capture target under it does).
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
      },
      onDragLeave(e) {
        if (!carriesItems(e.dataTransfer) || depth.current === 0) return;
        depth.current -= 1;
        if (depth.current === 0) reset();
      },
      onDrop(e) {
        const armed = state === 'armed';
        reset();
        if (!armed) return;
        const ids = readPayload(e.dataTransfer);
        if (!ids || !accepts(ids)) return;
        e.preventDefault();
        e.stopPropagation();
        setActiveDrag(null);
        void drop(ids);
      },
    };
  }, [accepts, drop, label, reset, state]);

  return { props, state, label };
}
