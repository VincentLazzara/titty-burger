// How a card on a collection page talks to the library window (WP-10.15): the selection and the
// press, click and double-click of the grid (LibraryScreen), shared by every row and "Everything
// else" without passing them through each block.
import type { Row } from '@saver/extension/sync/merge';
import { createContext, useContext, type RefObject } from 'react';

export interface ItemHandlers {
  selection: ReadonlySet<string>;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
  /** The library's scroll area: long containers draw only the cards near its viewport. */
  scroller: RefObject<HTMLDivElement | null>;
}

const noop = () => {};

export const ItemHandlersContext = createContext<ItemHandlers>({
  selection: new Set(),
  onPointer: noop,
  onOpen: noop,
  scroller: { current: null },
});

export const useItemHandlers = () => useContext(ItemHandlersContext);
