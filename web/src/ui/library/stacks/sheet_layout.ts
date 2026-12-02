// Where the members of an open stack sit in its sheet (07 §4.6): a masonry of columns about 200 px
// wide, each member in the shortest column, in stack order. Pure, so the sheet lays the members
// out again from the live order while one is dragged and the others slide into the open spot.

export interface SheetPlace {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SHEET_GRID = { target: 200, min: 150, gap: 16 } as const;

export function sheetColumns(width: number): { count: number; width: number } {
  const { target, min, gap } = SHEET_GRID;
  if (width <= 0) return { count: 1, width: target };
  let count = Math.max(1, Math.floor((width + gap) / (target + gap)));
  while (count > 1 && (width - gap * (count - 1)) / count < min) count -= 1;
  return { count, width: (width - gap * (count - 1)) / count };
}

/** The places of `order` in a sheet `width` wide; `heightOf` gives a member's card height. */
export function sheetLayout(
  order: readonly string[],
  width: number,
  heightOf: (id: string, columnWidth: number) => number,
): { places: SheetPlace[]; height: number } {
  const { count, width: w } = sheetColumns(width);
  const { gap } = SHEET_GRID;
  const tops = Array<number>(count).fill(0);
  const places: SheetPlace[] = [];
  for (const id of order) {
    let col = 0;
    for (let c = 1; c < count; c++) if (tops[c] < tops[col] - 0.5) col = c;
    const h = heightOf(id, w);
    places.push({ id, x: col * (w + gap), y: tops[col], w, h });
    tops[col] += h + gap;
  }
  return { places, height: Math.max(0, Math.max(...tops, gap) - gap) };
}

/** The order with `id` moved to `index` (of the order without it). */
export function moveTo(order: readonly string[], id: string, index: number): string[] {
  const rest = order.filter((x) => x !== id);
  const at = Math.min(Math.max(index, 0), rest.length);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** The member a point is over, among the places (not the dragged one), or null. */
export function placeAt(
  places: readonly SheetPlace[],
  x: number,
  y: number,
  skip: string,
): SheetPlace | null {
  for (const p of places) {
    if (p.id === skip) continue;
    if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return p;
  }
  return null;
}
