// A subcollection's card or folder on its parent's page takes the page's dragged cards (user
// feedback 2026-11-17: "Can't drag item from Apartment into Wall Decor"). Until 2026-11-29 the
// card was also a dnd-kit drop zone of its own here. Now every page drag finds its collection
// target through the pointer-drag registry (pointerTargets.ts), topmost element first, as the
// sidebar's rows and a collection card block do: the card lights through its
// `useCollectionDropTarget` ("Move to <name>"), and no dnd-kit rect can put a drop under what
// covers it. The hook stays for its callers and adds no zone.
import { createContext } from 'react';

/** True inside a collection page's Subcollections strip. */
export const SubDropContext = createContext(false);

/** The old page drop zone's id for subcollection `id` (no zone takes it any more). */
export const subDropId = (id: string) => `sub:${id}`;

const NONE: { ref: (el: HTMLElement | null) => void; over: boolean } = {
  ref: () => {},
  over: false,
};

/**
 * Retired: the card's `useCollectionDropTarget` takes the page's drags (pointerTargets.ts). It
 * keeps its signature (a subcollection's id) for its callers.
 */
export const useSubDrop: (collectionId: string) => typeof NONE = () => NONE;
