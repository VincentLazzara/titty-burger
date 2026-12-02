// A press on a card changes the library's selection (07 §4 "Selection"): a right press selects the
// card unless it is selected; Shift selects the range from the anchor in page order; ⌘ or Ctrl
// toggles the card; a plain press only moves the anchor (the click that follows opens the card).
// One gesture may press several cards (a stack tile's ⌘-click takes every member), so each call
// builds on the selection the earlier calls of the same event left, never on the render's copy.
import type { Row } from '@saver/extension/sync/merge';
import type React from 'react';
import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';

type Press = Pick<React.MouseEvent, 'button' | 'shiftKey' | 'metaKey' | 'ctrlKey'>;

/** The selection after pressing `id`; `again` is true for a later call of the same gesture. */
export function pressSelection(
  prev: Set<string>,
  id: string,
  e: Press,
  ctx: {
    anchor: string | null;
    position: ReadonlyMap<string, number>;
    items: readonly Row[];
    again: boolean;
  },
): Set<string> {
  if (e.button !== 0) {
    if (prev.has(id)) return prev;
    return ctx.again ? new Set([...prev, id]) : new Set([id]);
  }
  const { anchor, position, items } = ctx;
  if (e.shiftKey && anchor && position.has(anchor) && position.has(id)) {
    const [a, b] = [position.get(anchor)!, position.get(id)!].sort((x, y) => x - y);
    const range = items.slice(a, b + 1).map((i) => i.id);
    return new Set(ctx.again ? [...prev, ...range] : range);
  }
  if (e.metaKey || e.ctrlKey) {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }
  return prev;
}

/** The library's press handler: `onPointer(e, item)`, safe to call several times per event. */
export function usePointerPress({
  items,
  position,
  anchor,
  setAnchor,
  setSelection,
}: {
  items: readonly Row[];
  position: ReadonlyMap<string, number>;
  anchor: string | null;
  setAnchor: Dispatch<SetStateAction<string | null>>;
  setSelection: Dispatch<SetStateAction<Set<string>>>;
}): (e: React.MouseEvent, item: Row) => void {
  const last = useRef<unknown>(null);
  return useCallback(
    (e: React.MouseEvent, item: Row) => {
      const gesture = e.nativeEvent ?? e;
      const again = last.current === gesture;
      last.current = gesture;
      setSelection((prev) => pressSelection(prev, item.id, e, { anchor, position, items, again }));
      // Shift extends from the anchor and leaves it where it was.
      if (!(e.button === 0 && e.shiftKey && anchor && position.has(anchor))) setAnchor(item.id);
    },
    [anchor, items, position, setAnchor, setSelection],
  );
}
