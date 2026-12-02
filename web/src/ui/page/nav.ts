// The arrows of a collection page (WP-10.15, review of the page shell): the focus moves to the
// nearest card that way, as the page lays the cards out. The boxes come from the layout of each
// container (the geometry ItemField draws, items/geometry.ts), not
// from the cards drawn, since only the cards near the screen are: a card scrolled far away (a long
// "Everything else", the far end of a strip) still has its place. A container's own element is
// always drawn and gives where its boxes sit on the screen.
import type { Row } from '@saver/extension/sync/merge';
import { SCROLLING_LAYOUTS } from '@/core/page/layouts';
import type { PageStyle } from '@/core/page/style';
import type { StackIndex } from '@/core/stacks';
import { rowLook } from './blocks/RowBlock';
import { REST, type Container } from './controller';
import { fieldGeometry, restLook, type FieldLook } from './items/geometry';
import { cardFace } from './items/Tile';
import { collapseRest } from './RestSection';

export type Dir = 'up' | 'down' | 'left' | 'right';

/** The look a container has: its row's, or the page's for "Everything else". */
export function containerLook(c: Container, style: PageStyle): FieldLook {
  return c.id === REST || !c.block
    ? restLook(style.restLayout, style.restSize)
    : rowLook(c.block.props);
}

/** A card's box on the screen. */
export interface NavBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The nearest box that way from `fromId`'s, or null (none there, or `fromId` has no box). */
export function nearestBox(boxes: readonly NavBox[], fromId: string, dir: Dir): string | null {
  const from = boxes.find((b) => b.id === fromId);
  if (!from) return null;
  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  const across = dir === 'left' || dir === 'right';
  let best: string | null = null;
  let score = Infinity;
  for (const b of boxes) {
    if (b === from) continue;
    const dx = b.x + b.w / 2 - cx;
    const dy = b.y + b.h / 2 - cy;
    const ahead =
      dir === 'right' ? dx > 4 : dir === 'left' ? dx < -4 : dir === 'down' ? dy > 4 : dy < -4;
    if (!ahead) continue;
    const s = across ? Math.abs(dx) + 2.5 * Math.abs(dy) : Math.abs(dy) + 2.5 * Math.abs(dx);
    if (s < score) {
      score = s;
      best = b.id;
    }
  }
  return best;
}

/** Where a container's boxes start on the screen, and the element that scrolls it sideways. */
function placeOf(el: HTMLElement): { left: number; top: number; strip: HTMLElement | null } {
  if (el.hasAttribute('data-scrolls')) {
    // A strip: its cards sit in an inner box inset by the page's padding, which scrolls with it.
    const inner = el.firstElementChild?.firstElementChild as HTMLElement | null | undefined;
    const r = (inner ?? el).getBoundingClientRect();
    return { left: r.left, top: r.top, strip: el };
  }
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, strip: null };
}

/** The width ItemField lays a container out at: its measuring box's, 900 until it has one. */
function widthOf(el: HTMLElement): number {
  const measure = (el.closest('.page-strip-wrap')?.parentElement ??
    el.parentElement) as HTMLElement | null;
  return measure?.clientWidth || 900;
}

export interface PageBoxes {
  boxes: NavBox[];
  /** The strip (if any) each item's box scrolls with. */
  strips: Map<string, HTMLElement>;
}

/** Every card's box on the screen, from the layouts of the containers on the page. */
export function pageBoxes(
  root: HTMLElement,
  containers: readonly Container[],
  style: PageStyle,
  assets: ReadonlyMap<string, Row[]>,
  /** Stacks collapse in "Everything else" as RestSection draws them (R-25). */
  stacks?: StackIndex,
): PageBoxes {
  const boxes: NavBox[] = [];
  const strips = new Map<string, HTMLElement>();
  const faces = (item: Row) => cardFace(item, style);
  for (const shown of containers) {
    const c = shown.id === REST ? collapseRest(shown, stacks).container : shown;
    if (!c.items.length) continue;
    const el = root.querySelector<HTMLElement>(`[data-container="${CSS.escape(c.id)}"]`);
    if (!el) continue;
    const look = containerLook(c, style);
    // An opened stack shows every card; ItemField marks it.
    const geometry = fieldGeometry(
      c.items,
      look,
      widthOf(el),
      assets,
      el.hasAttribute('data-open'),
      faces,
    );
    const at = placeOf(el);
    for (const b of geometry.boxes) {
      // A stack's cards under the fanned ones cannot be reached.
      if (b.hidden) continue;
      boxes.push({ id: b.id, x: at.left + b.x, y: at.top + b.y, w: b.w, h: b.h });
      if (at.strip && SCROLLING_LAYOUTS.has(look.layout)) strips.set(b.id, at.strip);
    }
  }
  return { boxes, strips };
}

/**
 * Scrolls a card that is not drawn into view, so it is drawn and can take the focus: its strip
 * sideways, the page up or down.
 */
export function revealBox(
  box: NavBox,
  strip: HTMLElement | null | undefined,
  scroller: HTMLElement | null,
) {
  if (strip) {
    const r = strip.getBoundingClientRect();
    if (box.x < r.left || box.x + box.w > r.right) {
      strip.scrollLeft += box.x - r.left - (r.width - box.w) / 2;
    }
  }
  if (scroller) {
    const r = scroller.getBoundingClientRect();
    if (box.y < r.top || box.y + box.h > r.bottom) {
      scroller.scrollTop += box.y - r.top - (r.height - box.h) / 2;
    }
  }
}
