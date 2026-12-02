// The arrow keys in a placed layout (Masonry, Grid, Justified): from card to card, never onto a
// date stamp, which is not in `placed`. Up and down keep to the column in Masonry and go to the
// nearest card of the line above or below in Grid and Justified; left and right go to the
// neighbouring column, or along the order at the ends.
import type { MasonryLayout, Placed } from '@/ui/library/layout';

export type Direction = 'up' | 'down' | 'left' | 'right';

export function moveIn(layout: MasonryLayout, from: number, dir: Direction): number {
  const p = layout.placed[from];
  const last = layout.placed.length - 1;
  if (!p) return Math.min(Math.max(from, 0), Math.max(last, 0));
  const step = (d: -1 | 1) => Math.min(Math.max(from + d, 0), last);
  if (p.row !== undefined) return moveInLines(layout.placed, p, dir, step);
  if (dir === 'up' || dir === 'down') {
    const same = layout.placed.filter((q) => q.column === p.column);
    const i = same.indexOf(p);
    return same[i + (dir === 'up' ? -1 : 1)]?.index ?? from;
  }
  const column = p.column + (dir === 'left' ? -1 : 1);
  if (column < 0 || column >= layout.columns) return step(dir === 'left' ? -1 : 1);
  const center = p.y + p.h / 2;
  let best = from;
  let distance = Infinity;
  for (const q of layout.placed) {
    if (q.column !== column) continue;
    const d = Math.abs(q.y + q.h / 2 - center);
    if (d < distance) {
      distance = d;
      best = q.index;
    }
  }
  return best;
}

function moveInLines(placed: Placed[], p: Placed, dir: Direction, step: (d: -1 | 1) => number) {
  if (dir === 'left') return step(-1);
  if (dir === 'right') return step(1);
  const row = p.row! + (dir === 'up' ? -1 : 1);
  const center = p.x + p.w / 2;
  let best = p.index;
  let distance = Infinity;
  for (const q of placed) {
    if (q.row !== row) continue;
    const d = Math.abs(q.x + q.w / 2 - center);
    if (d < distance) {
      distance = d;
      best = q.index;
    }
  }
  return best;
}
