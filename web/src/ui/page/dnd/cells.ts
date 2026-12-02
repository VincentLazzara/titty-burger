// Where a container's cells are while a card is dragged over it (WP-10.15): their places in the
// layout, on the screen. A cell's left and top are its place at once and its slide there is a
// translate (items/ItemField.tsx), so a cell is read from its layout box, which no transform moves
// (offsetLeft and offsetTop from its positioned parent): the drop target never follows a frame of
// a slide, and the slot under the pointer does not flicker while the cards make room.
import type { CellRect } from './order';

export function cellRects(root: HTMLElement): CellRect[] {
  const parents = new Map<Element, DOMRect>();
  return [...root.querySelectorAll<HTMLElement>('[data-cell]')].map((el) => {
    const parent = el.offsetParent as HTMLElement | null;
    let left: number;
    let top: number;
    let width: number;
    let height: number;
    if (parent) {
      let box = parents.get(parent);
      if (!box) {
        box = parent.getBoundingClientRect();
        parents.set(parent, box);
      }
      left = box.left + parent.clientLeft + el.offsetLeft;
      top = box.top + parent.clientTop + el.offsetTop;
      width = el.offsetWidth;
      height = el.offsetHeight;
    } else {
      const r = el.getBoundingClientRect();
      ({ left, top, width, height } = r);
    }
    return {
      id: el.dataset.cell!,
      index: Number(el.dataset.index),
      left,
      top,
      right: left + width,
      bottom: top + height,
    };
  });
}
