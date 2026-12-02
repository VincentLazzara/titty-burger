// The state of a drag on a collection page (WP-10.15), read by the containers, the new-row zone
// and the block list while dnd-kit moves things: what moves, where it waits, and the drop zone.
import type { DraggableSyntheticListeners } from '@dnd-kit/core';
import type { Row } from '@saver/extension/sync/merge';
import { createContext, useContext } from 'react';
import type { TileVariant } from '../items/Tile';
import type { DragPreview } from './order';

export type ActiveDrag =
  | {
      type: 'item';
      itemId: string;
      ids: string[];
      /**
       * What a collection outside the page takes, when it is more than `ids`: a stack's cell
       * carries every member in view there, as the library's stack tile does (round 2).
       */
      outIds?: string[];
      from: string;
      width: number;
      height: number;
      natural: boolean;
      /** The tile shape of the container it comes from. */
      variant: TileVariant;
      /** That container sizes a note's tile to its words (Tile `fitted`). */
      fitted: boolean;
      /** The grabbed point, as fractions of the card. */
      grab: { x: number; y: number };
    }
  | { type: 'block'; blockId: string }
  | { type: 'tab'; tabId: string }
  | { type: 'insert'; presetId: string; props?: Record<string, unknown> };

export interface DragState {
  active: ActiveDrag | null;
  /** Where the dragged items wait (live order), also while a drop is being written. */
  preview: DragPreview | null;
  /** Every item the page shows, by id: a moving item drawn in another container. */
  lookup: ReadonlyMap<string, Row>;
  /** The zone under dragged items that is not a container: `newrow` or `h:<row id>`. */
  zone: string | null;
  /** Where a dragged preset goes among the tab's blocks. */
  line: number | null;
  /** The item ids that move, while items are dragged. */
  moving: ReadonlySet<string>;
}

const NONE: DragState = {
  active: null,
  preview: null,
  lookup: new Map(),
  zone: null,
  line: null,
  moving: new Set(),
};

export const DragContext = createContext<DragState>(NONE);
/** True while a dropped card settles into its place. */
export const DroppingContext = createContext(false);
export const useDragState = () => useContext(DragContext);

/** Ids of the page's draggables and drop zones. */
export const dndId = {
  item: (id: string) => `item:${id}`,
  container: (id: string) => `c:${id}`,
  header: (row: string) => `h:${row}`,
  tab: (id: string) => `tab:${id}`,
  insert: (preset: string) => `insert:${preset}`,
  blocksEnd: 'blocks-end',
  bodyTab: 'tab-body',
  inspector: 'inspector',
  /** A subcollection's card (`subDropId` in ui/library/drag/subDrop.ts). */
  sub: (id: string) => `sub:${id}`,
} as const;

/**
 * A draggable's pointer and touch listeners without its keyboard one: Space and Return keep their
 * own meaning there (pick a tab, insert a preset, open a card).
 */
export function pointerOnly(listeners: DraggableSyntheticListeners): {
  onPointerDown?: React.PointerEventHandler;
  onTouchStart?: React.TouchEventHandler;
} {
  if (!listeners) return {};
  return {
    onPointerDown: listeners.onPointerDown as React.PointerEventHandler | undefined,
    onTouchStart: listeners.onTouchStart as React.TouchEventHandler | undefined,
  };
}
