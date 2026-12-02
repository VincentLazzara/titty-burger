// Dragging cards (WP-10.24, contract C13): a card is a drag source and a stack target; collections
// are drop targets. `useCardDragProps` gives a card both, for CardHost, list rows and film frames.
import type { Row } from '@saver/extension/sync/merge';
import { useMemo, type DragEvent } from 'react';
import { useItemDragSource, type ItemDragProps } from './useItemDragSource';
import { useStackDropTarget, type StackDropProps } from './useStackDropTarget';

export { ITEMS_MIME, activeDrag, carriesItems, draggedIds, readPayload } from './payload';
export { useItemDragSource, type ItemDragProps } from './useItemDragSource';
export {
  useCollectionDropTarget,
  type CollectionDropTarget,
  type DropTargetProps,
} from './useCollectionDropTarget';
export {
  STACK_HOLD_MS,
  useStackDropTarget,
  type StackDropProps,
  type StackDropState,
  type StackDropTarget,
} from './useStackDropTarget';

export type CardDragProps = ItemDragProps & StackDropProps;

/** A library card's drag props: it drags (with the selection) and takes cards to stack. */
export function useCardDragProps(
  item: Row,
  selection: ReadonlySet<string> | readonly string[],
): CardDragProps {
  const source = useItemDragSource(item, selection);
  const target = useStackDropTarget(item).props;
  return useMemo(
    () => ({
      ...source,
      ...target,
      onDragStart: source.onDragStart,
      onDragEnd(e: DragEvent<HTMLElement>) {
        source.onDragEnd(e);
      },
    }),
    [source, target],
  );
}
