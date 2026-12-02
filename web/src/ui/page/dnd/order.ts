// Where dragged items go on a collection page (WP-10.15, ADR-0013 §3; the user, 2026-11-07, of
// Bleep: "the grabbed card lifts and follows the cursor while the other cards slide into the open
// spot"). Pure: the order a container shows during a drag, and the drop place the pointer picks
// among the cells on screen. The page lays its rows out again from the live order on every
// change, so cards slide to their new places in every layout, strips, grids and masonry alike.

/** A drag in progress: the moving items wait at `index` of `container` (without them). */
export interface DragPreview {
  ids: readonly string[];
  /** A row id, `rest`, or '' while the pointer is over a zone that is not a container. */
  container: string;
  index: number;
}

/**
 * What a container shows: its items without the moving ones, and the moving ones at the
 * preview's index when it is the target. `lookup` finds a moving item that came from elsewhere.
 * Over a zone that is not a container the items wait where they were (dnd-kit needs the dragged
 * card's node to stay mounted).
 */
export function liveOrder<T extends { id: string }>(
  items: readonly T[],
  containerId: string,
  preview: DragPreview | null,
  lookup: ReadonlyMap<string, T>,
): T[] {
  if (!preview || !preview.container) return [...items];
  const moving = new Set(preview.ids);
  const base = items.filter((i) => !moving.has(i.id));
  if (preview.container !== containerId) return base;
  const index = Math.max(0, Math.min(preview.index, base.length));
  const placed = preview.ids.map((id) => lookup.get(id)).filter((x): x is T => Boolean(x));
  return [...base.slice(0, index), ...placed, ...base.slice(index)];
}

/** A cell on screen, by its position in the container's live order. */
export interface CellRect {
  id: string;
  index: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DropTarget {
  /** The item the drop goes next to (null: an empty container). */
  anchor: string | null;
  after: boolean;
  /** The cell under the pointer: it stays locked until the pointer leaves it. */
  hit: string | null;
}

const SLOP = 6;

const inside = (c: CellRect, p: { x: number; y: number }, slop = SLOP) =>
  p.x >= c.left - slop && p.x <= c.right + slop && p.y >= c.top - slop && p.y <= c.bottom + slop;

/**
 * The cell just crossed (`lock`) while the pointer is still on it, by the same slop as the hit
 * test; null once it has left. Released on the cell's own edge instead, a cell that the
 * placeholder's move put under the pointer's slop was hit again at once from the other side, and
 * the placeholder went back: cards of two widths (2026-11-29, e2e:web_collection_page), the
 * pointer 3 px past a 311 px card, the 300 px placeholder in front of it brought its edge there.
 * The lock then held the placeholder behind the card while the pointer crossed all of it.
 */
export function keptLock(
  cells: readonly CellRect[],
  pointer: { x: number; y: number },
  lock: string | null,
): string | null {
  const c = lock === null ? undefined : cells.find((x) => x.id === lock);
  return c && inside(c, pointer) ? lock : null;
}

/** A wide row (a list line) reads top to bottom; any other cell left to right. */
function afterCenter(c: CellRect, p: { x: number; y: number }): boolean {
  const w = c.right - c.left;
  const h = c.bottom - c.top;
  return w > 3 * h ? p.y > (c.top + c.bottom) / 2 : p.x > (c.left + c.right) / 2;
}

/**
 * The drop place for a pointer over a container's rendered cells (display order, moving items
 * included where they wait). `placeholder` is the display index of the first moving item in this
 * container, -1 when they are not here yet. Null keeps the current place: over a moving item,
 * over the cell just crossed (`lock`, so a wide neighbor does not flip back), or in a gap.
 */
export function dropTarget(
  cells: readonly CellRect[],
  pointer: { x: number; y: number },
  moving: ReadonlySet<string>,
  placeholder: number,
  lock: string | null,
): DropTarget | null {
  const others = cells.filter((c) => !moving.has(c.id));
  if (!others.length) {
    return placeholder >= 0 ? null : { anchor: null, after: false, hit: null };
  }
  const hit = cells.find((c) => inside(c, pointer));
  if (hit) {
    if (moving.has(hit.id) || hit.id === lock) return null;
    const after = placeholder >= 0 ? hit.index > placeholder : afterCenter(hit, pointer);
    return { anchor: hit.id, after, hit: hit.id };
  }
  const first = others[0];
  const last = others[others.length - 1];
  const bottom = Math.max(...others.map((c) => c.bottom));
  const top = Math.min(...others.map((c) => c.top));
  if (pointer.y > bottom + SLOP || (pointer.y >= last.top && pointer.x > last.right + SLOP)) {
    return { anchor: last.id, after: true, hit: null };
  }
  if (pointer.y < top - SLOP || (pointer.y <= first.bottom && pointer.x < first.left - SLOP)) {
    return { anchor: first.id, after: false, hit: null };
  }
  if (placeholder >= 0) return null;
  // Entering through a gap: next to the nearest cell.
  let near = others[0];
  let best = Infinity;
  for (const c of others) {
    const d = Math.hypot((c.left + c.right) / 2 - pointer.x, (c.top + c.bottom) / 2 - pointer.y);
    if (d < best) {
      best = d;
      near = c;
    }
  }
  return { anchor: near.id, after: afterCenter(near, pointer), hit: null };
}

/** The index in `base` (the container without the moving items) a drop target means. */
export function targetIndex(base: readonly string[], target: DropTarget): number {
  if (target.anchor === null) return 0;
  const at = base.indexOf(target.anchor);
  if (at < 0) return base.length;
  return at + (target.after ? 1 : 0);
}
