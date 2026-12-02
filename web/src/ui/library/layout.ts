// Where the library's cards sit (LIB-05, WP-10.23): Masonry keeps each picture's proportion and
// puts each card in the shortest column; Grid lays square cells; Justified fills rows of one
// height. Positions are known from the rows alone, so only cards near the viewport render. Date
// stamps (R-14) are placed here too, as a kind of their own: never items, so selection, the
// overlay and the arrow keys pass over them.
export interface Placed {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  column: number;
  /** The line of a Grid or Justified layout; masonry has none. */
  row?: number;
}

/** A date stamp's place: the label of the group that starts at entry `before`. */
export interface PlacedStamp {
  kind: 'stamp';
  before: number;
  x: number;
  y: number;
  w: number;
  h: number;
  column: number;
}

export interface MasonryLayout {
  placed: Placed[];
  columns: number;
  cardWidth: number;
  height: number;
  stamps: PlacedStamp[];
}

export interface GridLayout extends MasonryLayout {
  /** The square plate of a Grid cell (its name line is under it); a Justified row's target. */
  cell: number;
}

/**
 * Date stamp sizes (R-14): a masonry stamp is a line of its own across the columns, with `group`
 * of room above it after the last group; Grid and Justified give the line that holds a group's
 * first item a top margin with the label in it; List uses a header row.
 */
export const STAMP = { cell: 34, group: 36, margin: 26, list: 28 } as const;

export interface MasonryOptions {
  /** Entries that start a date group: a stamp goes above each. */
  stamps?: readonly number[];
  /** Ends each group's columns level (audit #16): its last cards go tallest first to the shortest. */
  balance?: boolean;
}

/** The column count that brings cards nearest the target width, and the width they get. */
export function columnsFor(containerWidth: number, targetWidth: number, gap: number) {
  const columns = Math.max(1, Math.round((containerWidth + gap) / (targetWidth + gap)));
  const cardWidth = Math.max(1, Math.floor((containerWidth - gap * (columns - 1)) / columns));
  return { columns, cardWidth };
}

export function masonry(
  count: number,
  heightOf: (index: number, width: number) => number,
  containerWidth: number,
  targetWidth: number,
  gap: number,
  leading: number[] = [],
  options: MasonryOptions = {},
): MasonryLayout {
  const { columns, cardWidth } = columnsFor(containerWidth, targetWidth, gap);
  const tops = Array.from({ length: columns }, (_, c) => leading[c] ?? 0);
  const starts = new Set((options.stamps ?? []).filter((s) => s >= 0 && s < count));
  const placed: Placed[] = [];
  const stamps: PlacedStamp[] = [];
  const heights = Array.from({ length: count }, (_, i) => heightOf(i, cardWidth));
  const full = columns * cardWidth + (columns - 1) * gap;
  const put = (i: number, column: number) => {
    const x = column * (cardWidth + gap);
    placed.push({ index: i, x, y: tops[column], w: cardWidth, h: heights[i], column });
    tops[column] += heights[i] + gap;
  };
  const shortestOf = (t: number[]) => {
    let column = 0;
    for (let c = 1; c < columns; c++) if (t[c] < t[column]) column = c;
    return column;
  };
  // Each date group starts on a line of its own (the user, 2026-11-13: "today and yesterday should
  // have a bit better separation"): the columns are levelled under the last group, a group's room
  // is left above it, and its stamp runs across all the columns.
  const bounds = [0, ...[...starts].filter((s) => s > 0).sort((x, y) => x - y), count];
  for (let g = 0; g + 1 < bounds.length; g++) {
    const from = bounds[g];
    const to = bounds[g + 1];
    if (from >= to) continue;
    if (starts.has(from)) {
      const floor = Math.max(...tops);
      const y = placed.length ? floor - gap + STAMP.group : floor;
      stamps.push({ kind: 'stamp', before: from, x: 0, y, w: full, h: STAMP.cell, column: 0 });
      tops.fill(y + STAMP.cell);
    }
    // The group's last line goes tallest first to the shortest column, so its columns end nearly
    // level; a card there may change places with its neighbours, never with another group's.
    const tail =
      options.balance && columns > 1 && to - from > 1 ? Math.max(from, to - columns) : to;
    for (let i = from; i < tail; i++) put(i, shortestOf(tops));
    if (tail < to) {
      const rest = Array.from({ length: to - tail }, (_, k) => tail + k);
      const trial = [...tops];
      const at = new Map<number, number>();
      for (const i of [...rest].sort((x, y) => heights[y] - heights[x] || x - y)) {
        const column = shortestOf(trial);
        at.set(i, column);
        trial[column] += heights[i] + gap;
      }
      for (const i of rest) put(i, at.get(i)!);
    }
  }
  placed.sort((x, y) => x.index - y.index);
  return { placed, columns, cardWidth, height: Math.max(0, ...tops), stamps };
}

interface Line {
  items: { index: number; x: number; w: number }[];
  h: number;
}

/** Lines stacked down the page; a line where a date group starts gets the stamp margin. */
function stackLines(lines: Line[], starts: ReadonlySet<number>, gap: number) {
  const placed: Placed[] = [];
  const stamps: PlacedStamp[] = [];
  let y = 0;
  lines.forEach((line, row) => {
    const opens = line.items.filter((it) => starts.has(it.index));
    if (opens.length) y += STAMP.margin;
    line.items.forEach((it, column) => {
      if (starts.has(it.index))
        stamps.push({
          kind: 'stamp',
          before: it.index,
          x: it.x,
          y: y - STAMP.margin,
          w: it.w,
          h: STAMP.margin,
          column,
        });
      placed.push({ index: it.index, x: it.x, y, w: it.w, h: line.h, column, row });
    });
    y += line.h + gap;
  });
  return { placed, stamps, height: Math.max(0, y - gap) };
}

export interface GridOptions {
  width: number;
  /** The card target width, in px (R-16). */
  size: number;
  gap: number;
  /** The name line under each plate (Show names), 0 without. */
  nameLine: number;
  /** Whether an item has a name for that line (default: all do); a line with none drops it. */
  named?: (index: number) => boolean;
  stamps?: readonly number[];
}

/** Grid (07 §4.4): square plates at about `size`, a name line under each when names show. */
export function gridLayout(count: number, o: GridOptions): GridLayout {
  const { columns, cardWidth } = columnsFor(o.width, o.size, o.gap);
  const lines: Line[] = [];
  for (let i = 0; i < count; i += columns) {
    const items = [];
    let named = false;
    for (let c = 0; c < columns && i + c < count; c++) {
      items.push({ index: i + c, x: c * (cardWidth + o.gap), w: cardWidth });
      named ||= o.named ? o.named(i + c) : true;
    }
    lines.push({ items, h: cardWidth + (named ? o.nameLine : 0) });
  }
  const { placed, stamps, height } = stackLines(lines, new Set(o.stamps ?? []), o.gap);
  return { placed, stamps, height, columns, cardWidth, cell: cardWidth };
}

export interface JustifiedOptions {
  width: number;
  /** The card target width (R-16); rows aim at `size × 0.75` high. */
  size: number;
  gap: number;
  stamps?: readonly number[];
  /** How far a row may grow its items to fill the width. */
  maxScale?: number;
}

/** A justified row's proportion for an item: its picture's, else square, within sane limits. */
export function justifiedAspect(aspect: number | null | undefined): number {
  return aspect != null && Number.isFinite(aspect) && aspect > 0
    ? Math.min(3, Math.max(0.4, aspect))
    : 1;
}

/**
 * Justified (07 §4.4): rows of one height that fill the width, each item at its picture's
 * proportion (cropped to fill). A row ends where its height comes nearest the target; it never
 * grows its items past `maxScale`; the last row keeps the target height and sits at the left.
 */
export function justifiedLayout(aspects: readonly number[], o: JustifiedOptions): GridLayout {
  const width = Math.max(1, Math.floor(o.width));
  const target = Math.max(1, Math.round(o.size * 0.75));
  const maxScale = o.maxScale ?? 1.25;
  const a = aspects.map(justifiedAspect);
  const fillHeight = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += a[i];
    return (width - o.gap * (to - from - 1)) / sum;
  };
  const lines: Line[] = [];
  let start = 0;
  while (start < a.length) {
    let end = start + 1;
    let natural = a[start] * target;
    while (end < a.length && natural + o.gap + a[end] * target <= width) {
      natural += o.gap + a[end] * target;
      end++;
    }
    let h: number;
    let fills: boolean;
    if (end >= a.length) {
      // The last row keeps the target height, unless even that is too wide for it.
      h = Math.min(target, fillHeight(start, end));
      fills = h < target;
    } else {
      // End before the item that overflows, or take it and shrink: whichever height is nearer.
      const without = fillHeight(start, end);
      const withIt = fillHeight(start, end + 1);
      const miss = (v: number) => Math.abs(Math.log(v / target));
      if (without > target * maxScale || miss(withIt) < miss(without)) {
        end++;
        h = withIt;
      } else h = without;
      fills = true;
    }
    if (h > target * maxScale) {
      h = target * maxScale;
      fills = false;
    }
    const items: Line['items'] = [];
    let acc = 0;
    for (let i = start; i < end; i++) {
      const x = Math.round(acc);
      acc += a[i] * h;
      items.push({ index: i, x, w: Math.max(1, Math.round(acc) - x) });
      acc += o.gap;
    }
    // A full row ends at the width exactly: the rounding goes to its last item.
    const last = items[items.length - 1];
    if (fills) last.w = Math.max(1, width - last.x);
    lines.push({ items, h: Math.round(h) });
    start = end;
  }
  const { placed, stamps, height } = stackLines(lines, new Set(o.stamps ?? []), o.gap);
  return { placed, stamps, height, columns: 0, cardWidth: target, cell: target };
}
