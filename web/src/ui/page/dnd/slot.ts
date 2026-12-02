// The slot a dragged card would drop into (WP-10.15; the review of 2026-11-07: "shrink to the
// target tile size"): the placeholder the target container draws for it, read from its inline
// size, so the reading is the layout's own and not a frame of the cells' sliding transition.
import type { TileVariant } from '../items/Tile';

export interface Slot {
  width: number;
  /** The media height: a tile without its caption, a masonry card whole. */
  height: number;
  variant: TileVariant;
  /** A masonry card of the library (Card), else a row tile. */
  natural: boolean;
  /** A row that sizes a note's tile to its words (Tile `fitted`). */
  fitted: boolean;
}

const VARIANTS: ReadonlySet<string> = new Set(['tile', 'bento', 'film', 'list', 'stack']);

/** The slot of `itemId` in a container's root, when its placeholder is drawn there. */
export function slotOf(root: HTMLElement, itemId: string): Slot | null {
  const cell = [...root.querySelectorAll<HTMLElement>('[data-moving]')].find(
    (el) => el.dataset.cell === itemId,
  );
  const holder = cell?.querySelector<HTMLElement>('.page-placeholder');
  if (!cell || !holder) return null;
  const width = parseFloat(cell.style.width);
  const height = parseFloat(holder.style.height);
  if (!(width > 0) || !(height > 0)) return null;
  const variant = root.dataset.variant ?? 'tile';
  return {
    width,
    height,
    variant: (VARIANTS.has(variant) ? variant : 'tile') as TileVariant,
    natural: root.dataset.natural !== undefined,
    fitted: root.dataset.fitted !== undefined,
  };
}

export const sameSlot = (a: Slot | null, b: Slot | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.width === b.width &&
    a.height === b.height &&
    a.variant === b.variant &&
    a.natural === b.natural &&
    a.fitted === b.fitted);
