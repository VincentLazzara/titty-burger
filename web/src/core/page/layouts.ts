// The geometry of a collection page's row layouts (WP-10.14, ADR-0013 §3; the user, 2026-11-07:
// "one row, two rows, gallery, bento, film strip, ..."). Pure: the page passes its width, the
// row's size step (0-4) and the items' media proportions, and gets a box per item. One-line and
// two-line rows and film strips scroll sideways and report their content width. WP-10.23 fits
// rows to their width (audit #26, #33, #34): Bento below 520 px is two columns under one hero,
// the stack layout is a tidy Pile of three cards, Gallery and Two rows fill the row, and the
// compact film strip (F10) is a new layout. Older builds read an unknown layout as One row.
// A short row fills its width (2026-11-29, the user: "other stuff should resize too to optimal
// layout"): tiles on one line that do not reach the width grow, then widen a little; a lone card
// is a feature card, its picture beside its words.
import { t } from '@/messages/t';
import { masonry } from '@/ui/library/layout';

export const ROW_LAYOUTS = [
  'row',
  'rows2',
  'grid',
  'bento',
  'film',
  'masonry',
  'list',
  'stack',
  'filmstrip',
  'links',
] as const;
export type RowLayout = (typeof ROW_LAYOUTS)[number];
export const SCROLLING_LAYOUTS: ReadonlySet<RowLayout> = new Set([
  'row',
  'rows2',
  'film',
  'filmstrip',
]);

/**
 * Whether the size control means anything for a layout. A link list is one line of text per item
 * whatever the size, so it shows no size slider (design review 2026-11-13).
 */
export const layoutHasSize = (layout: RowLayout) => layout !== 'links';

export const ROW_ASPECTS = ['natural', 'square', 'portrait', 'landscape'] as const;
export type RowAspect = (typeof ROW_ASPECTS)[number];

export const ROW_SIZES = 5;
/** Cards a pile shows (R-60, audit #33); the others wait under the last one. */
export const STACK_VISIBLE = 3;
/** The pile's cards: upright on top, then tilted either way, a few px apart. */
const PILE_TILT = [0, -4, 4];
const PILE_STEP = 6;
/** Bento below this row width is two columns under one hero tile (audit #26). */
export const BENTO_NARROW = 520;
/** A row that does not fill its width grows to it, up to this much. */
const MAX_GROW = 1.25;
/**
 * A short row's tile widens toward the width, but no wider than this over its height, or its
 * picture's own proportion when that is wider (review 2026-11-29: a banner crops a portrait).
 */
export const WIDEN_MAX = 2;
/** A lone card whose picture takes less than this share of the row is a feature card. */
export const FEATURE_SHARE = 0.6;
/** The compact film strip (F10): small frames numbered in mono on a dark strip. */
export const FILMSTRIP = { frame: 84, frameWidth: 112, gap: 6 } as const;

/** A frame's number on the strip: "01", "02", … */
export const frameNumber = (index: number) => String(index + 1).padStart(2, '0');

/** The label over a compact film strip: "Roll 3 · Lisbon trip" (set in tracked capitals). */
export const filmstripLabel = (n: number, name: string) => t('page.strip.roll', { n, name });

// Per size step, in px: the media height of lines, the target width of wrapping tiles.
const ROW_HEIGHTS = [120, 160, 200, 260, 340];
const ROWS2_HEIGHTS = [96, 124, 156, 196, 248];
const FILM_HEIGHTS = [100, 132, 168, 216, 280];
const GRID_WIDTHS = [132, 168, 212, 264, 340];
const BENTO_CELLS = [84, 112, 144, 184, 232];
const MASONRY_WIDTHS = [150, 190, 236, 300, 380];
const LIST_HEIGHTS = [48, 60, 72, 88, 108];
const STACK_WIDTHS = [112, 140, 172, 212, 260];
/** A link list's line per size step (2026-11-13): icon, name / description, site. */
const LINKS_HEIGHTS = [30, 34, 38, 44, 52];

const FIXED_ASPECT: Record<Exclude<RowAspect, 'natural'>, number> = {
  square: 1,
  portrait: 4 / 5,
  landscape: 4 / 3,
};

export interface LayoutItem {
  id: string;
  /** Media width over height; null when unknown. */
  aspect: number | null;
  /**
   * A catalog tile's plate: its picture is contained on it, never cropped. A short row widens it
   * last, once the other tiles of its line are as wide as they may be (round 2, 2026-11-29).
   */
  fixed?: boolean;
  /**
   * The media height its words need at a width (a note in a natural masonry row, geometry.ts):
   * a short masonry line that widens it lays its words out again, never crops them.
   */
  heightAt?: (width: number) => number;
}

export interface LayoutOptions {
  /** The width the row may use, in px. */
  width: number;
  /** 0-4. */
  size: number;
  aspect?: RowAspect;
  /** Height of the caption under the media, 0 without captions (bento puts it on the image). */
  caption?: number;
  gap?: number;
  /** A stack opened by the user: every card upright, in lines that wrap. */
  open?: boolean;
}

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  /** Media plus caption. */
  h: number;
  /** Media height. */
  mh: number;
  /** Rotation in degrees (stack). */
  r?: number;
  /** Paint order, higher on top (stack). */
  z?: number;
  /** Under the fanned cards of a stack. */
  hidden?: boolean;
  /**
   * A lone card drawn as a feature (a short row of one): its picture's width, at the picture's
   * own proportion; its words take the rest of the box, beside it (ItemField).
   */
  mw?: number;
}

export interface RowGeometry {
  boxes: Box[];
  /** Content width: wider than the page when a scrolling row overflows. */
  width: number;
  height: number;
  scrolls: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The proportion a box gets: the row's fixed aspect, else the item's within limits. */
function aspectOf(item: LayoutItem, fixed: RowAspect, natural: number, lo = 0.5, hi = 2.4) {
  if (fixed !== 'natural') return FIXED_ASPECT[fixed];
  const a = item.aspect;
  return a !== null && Number.isFinite(a) && a > 0 ? clamp(a, lo, hi) : natural;
}

export function layoutRow(
  layout: RowLayout,
  items: readonly LayoutItem[],
  options: LayoutOptions,
): RowGeometry {
  const size = clamp(Math.round(Number.isFinite(options.size) ? options.size : 2), 0, 4);
  const width = Math.max(1, Math.floor(options.width) || 1);
  const o = {
    width,
    size,
    aspect: options.aspect ?? 'natural',
    caption: Math.max(0, Math.round(options.caption ?? 0)),
    gap: Math.max(0, Math.round(options.gap ?? 12)),
    open: options.open === true,
  };
  const scrolls = SCROLLING_LAYOUTS.has(layout);
  if (!items.length) return { boxes: [], width: scrolls ? 0 : width, height: 0, scrolls };
  switch (layout) {
    case 'row':
      return fillLine(
        line(items, o, ROW_HEIGHTS[size], (it) => aspectOf(it, o.aspect, 1)),
        o,
        ROW_HEIGHTS[size],
        shortRow(items, o),
      );
    case 'film':
      // Uniform frames: 3:2 unless the row asks for another shape. They keep it when they grow.
      return fillLine(
        line(items, o, FILM_HEIGHTS[size], () =>
          o.aspect === 'natural' ? 1.5 : FIXED_ASPECT[o.aspect],
        ),
        o,
        FILM_HEIGHTS[size],
        { ...shortRow(items, o), keep: true },
      );
    case 'rows2':
      return twoLines(items, o);
    case 'grid':
      return grid(items, o);
    case 'bento':
      return bento(items, o);
    case 'masonry':
      return masonryRow(items, o);
    case 'list':
      return list(items, o);
    case 'stack':
      return stack(items, o);
    case 'filmstrip':
      return filmstrip(items, o);
    case 'links':
      return links(items, o);
  }
}

/** Frames of one size on a strip: the row's shape when it has one, else 4:3. */
function filmstrip(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const mh = FILMSTRIP.frame;
  const w = o.aspect === 'natural' ? FILMSTRIP.frameWidth : Math.round(mh * FIXED_ASPECT[o.aspect]);
  const boxes = items.map((it, i) => ({
    id: it.id,
    x: i * (w + FILMSTRIP.gap),
    y: 0,
    w,
    h: mh,
    mh,
  }));
  return {
    boxes,
    width: items.length * (w + FILMSTRIP.gap) - FILMSTRIP.gap,
    height: mh,
    scrolls: true,
  };
}

/**
 * Grows a row that does not reach the row's width to it, keeping proportions (audit #34): every
 * box scales by the same factor, at most MAX_GROW; a row that cannot fill stays at the left.
 */
function grow(g: RowGeometry, o: Opts, gaps: number): RowGeometry {
  if (!g.boxes.length || g.width >= o.width) return g;
  const scale = Math.min(MAX_GROW, (o.width - gaps) / (g.width - gaps));
  if (scale <= 1.001) return g;
  const fills = scale < MAX_GROW;
  const columns = [...new Set(g.boxes.map((b) => b.x))].sort((a, b) => a - b);
  const xs = new Map<number, number>();
  let acc = 0;
  columns.forEach((x, i) => {
    xs.set(x, Math.round(acc));
    const w = g.boxes.find((b) => b.x === x)!.w;
    acc += w * scale + (i < columns.length - 1 ? o.gap : 0);
  });
  const lastX = columns[columns.length - 1];
  const boxes = g.boxes.map((b) => {
    const x = xs.get(b.x)!;
    const mh = Math.round(b.mh * scale);
    const caption = b.h - b.mh;
    const right = b.x === lastX && fills ? o.width : Math.round(xs.get(b.x)! + b.w * scale);
    const y = b.y === 0 ? 0 : Math.round(b.y * ((mh + caption + o.gap) / (b.h + o.gap)));
    return { ...b, x, y, w: Math.max(1, right - x), h: mh + caption, mh };
  });
  return {
    boxes,
    width: Math.max(...boxes.map((b) => b.x + b.w)),
    height: Math.max(...boxes.map((b) => b.y + b.h)),
    scrolls: g.scrolls,
  };
}

/** How a short line may fill (fillLine). */
interface Fill {
  /** Catalog plates: they widen last, after the other tiles of the line (round 2). */
  fixed?: readonly boolean[];
  /** Every tile keeps its proportion: the row chose a shape, or film frames are uniform. */
  keep?: boolean;
  /** Each item's own picture proportion, which a tile may widen to (default: the tile's). */
  own?: readonly number[];
  /** A lone card may be a feature card (picture beside its words). */
  feature?: boolean;
}

/** A row's short-line options: a chosen shape is kept; a natural row's lone card may be a feature. */
function shortRow(items: readonly LayoutItem[], o: Opts): Fill {
  return {
    fixed: items.map((it) => it.fixed === true),
    keep: o.aspect !== 'natural',
    own: items.map((it) => aspectOf(it, 'natural', 1)),
    feature: o.aspect === 'natural',
  };
}

/**
 * Fills a short line (2026-11-29; the "Projects" row of one card left most of the page empty):
 * tiles on one line that do not reach the row's width keep their proportions and grow together
 * toward it, at most MAX_GROW of `mh` (the size's media height). A line that still falls short
 * widens its free tiles, their height kept, so the picture is cropped a little as covers are,
 * but no tile gets wider than WIDEN_MAX over its height, or its own picture's proportion when
 * that is wider; what is left stays at the right (review 2026-11-29: a portrait photo stretched
 * to a 4:1 banner lost most of itself). Tiles of a chosen shape and film frames only grow.
 * Catalog plates widen last, once the other tiles are at their caps, up to WIDEN_MAX: their
 * picture is contained on the plate, so a wider plate crops nothing (round 2: a row of only
 * products stayed at 1.25× at the left). A lone card that would take less than FEATURE_SHARE of
 * the row is a feature card instead: its picture (or plate) at its own proportion, its words
 * beside it, filling the row uncropped.
 */
function fillLine(g: RowGeometry, o: Opts, mh: number, fill: Fill = {}): RowGeometry {
  const n = g.boxes.length;
  if (!n || g.width >= o.width || g.boxes.some((b) => b.y !== 0)) return g;
  const room = o.width - o.gap * (n - 1);
  if (room < n) return g;
  const keep = fill.keep === true;
  const plate = (i: number) => fill.fixed?.[i] === true;
  const aspects = g.boxes.map((b) => b.w / b.mh);
  const sum = aspects.reduce((s, a) => s + a, 0);
  // Grown together, proportions kept: to the width, or MAX_GROW, whichever comes first.
  const h = Math.max(1, Math.round(Math.min(room / sum, mh * MAX_GROW)));
  const caption = (b: Box) => b.h - b.mh;
  // The feature card shows the picture whole, at its own proportion (a gallery's square too).
  const own = fill.own?.[0] ?? aspects[0];
  if (n === 1 && fill.feature && !keep && own * h < FEATURE_SHARE * o.width) {
    const b = g.boxes[0];
    const mw = Math.max(1, Math.round(own * h));
    // The words sit beside the picture, so the box is as tall as the picture.
    return {
      boxes: [{ ...b, x: 0, y: 0, w: o.width, h, mh: h, mw }],
      width: o.width,
      height: h,
      scrolls: g.scrolls,
    };
  }
  const widths = aspects.map((a) => a * h);
  // Widened: the room left goes to the free tiles by their proportions, each up to its cap, then
  // to the plates the same way (spread).
  const cap = aspects.map((a, i) => (keep ? a : Math.max(WIDEN_MAX, fill.own?.[i] ?? a)) * h);
  let rest = room - widths.reduce((s, w) => s + w, 0);
  rest = spread(widths, cap, aspects, rest, (i) => !plate(i));
  rest = spread(widths, cap, aspects, rest, plate);
  const filled = rest <= 0.5;
  let x = 0;
  let acc = 0;
  const boxes = g.boxes.map((b, i) => {
    acc += widths[i];
    // Whole pixels that add up: the last tile of a filled line ends at the row's edge.
    const right = filled && i === n - 1 ? o.width : Math.round(acc + i * o.gap);
    const box = { ...b, x, y: 0, w: Math.max(1, right - x), h: h + caption(b), mh: h };
    x = right + o.gap;
    return box;
  });
  return {
    boxes,
    width: Math.max(...boxes.map((b) => b.x + b.w)),
    height: Math.max(...boxes.map((b) => b.h)),
    scrolls: g.scrolls,
  };
}

/**
 * Gives `rest` px to the tiles `among` picks, by their `weights`, each up to its `cap`, again
 * among those still under theirs, until none is left or each is at its cap; returns what is left.
 */
function spread(
  widths: number[],
  cap: readonly number[],
  weights: readonly number[],
  rest: number,
  among: (i: number) => boolean,
): number {
  for (let pass = 0; pass < widths.length && rest > 0.5; pass++) {
    const open = widths.map((_, i) => i).filter((i) => among(i) && widths[i] < cap[i] - 0.01);
    const share = open.reduce((s, i) => s + weights[i], 0);
    if (!share) break;
    let given = 0;
    for (const i of open) {
      const add = Math.min(cap[i] - widths[i], (rest * weights[i]) / share);
      widths[i] += add;
      given += add;
    }
    rest -= given;
  }
  return rest;
}

/** A card of a short masonry line (shortColumns). */
export interface ColumnTile {
  id: string;
  /** Its media height at a width (a picture: the width over its proportion; words: as they wrap). */
  media(width: number): number;
  /**
   * How it fills: a picture grows at most MAX_GROW in height, then keeps it and is cropped as
   * covers are; words lay out again at the new width, never cropped; a plate (a catalog tile's,
   * its picture contained) widens as a picture does, but last.
   */
  kind: 'picture' | 'words' | 'plate';
  /** Alone, it may be a feature card: its picture whole, its words beside it. */
  feature?: boolean;
  /**
   * Its picture's own proportion, when its media height is not only its picture (a library card
   * with words under it): a feature card draws the picture alone, at this shape.
   */
  own?: number | null;
}

/** The masonry a short line comes from: its columns and their width. */
export interface ColumnBase {
  columns: number;
  cardWidth: number;
  width: number;
  gap: number;
  /** Under every card's media, whatever its width (0 for the library's own cards). */
  caption: number;
  /** The row chose a shape: the cards only grow. */
  keep: boolean;
}

/**
 * A short masonry line (round 2, 2026-11-29, the user: "other stuff should resize too to optimal
 * layout"; "3D Printing Ideas" showed three notes and a fourth column of nothing): fewer cards
 * than columns share the row in fewer, wider columns, as fillLine fills a short row. They grow
 * together to the width, at most MAX_GROW. A line still short widens them by equal shares: words
 * lay out again, up to WIDEN_MAX columns wide; a picture keeps its grown height and is cropped,
 * no wider than WIDEN_MAX over it (or its own proportion); plates widen last. What is left stays
 * at the right. A lone card that may be a feature card and would take less than FEATURE_SHARE of
 * the row is one: its picture whole at its grown size, its words beside it. Null when the line is
 * not short (a card for every column): the masonry stays as it is.
 *
 * A line of pictures alone shares one height instead (the review of round 2: in equal columns a
 * 3:4 photo was cropped to half of itself, and the 3:2 one beside it left 406 × 200 px empty
 * under it; masonry is where pictures show whole): they are as tall as fills the line, as a
 * justified row is, but no taller than WIDEN_MAX times the tallest of them in its column, and
 * none much narrower than its column (oneHeight). A line still short then widens them at that
 * height, cropped as covers are (no wider than WIDEN_MAX over it, or its own proportion); the
 * rest stays at the right.
 */
export function shortColumns(tiles: readonly ColumnTile[], o: ColumnBase): RowGeometry | null {
  const n = tiles.length;
  if (!n || n >= o.columns) return null;
  const room = o.width - o.gap * (n - 1);
  if (room < n) return null;
  const media = (i: number, w: number) => Math.max(1, Math.round(tiles[i].media(w)));
  // Grown together, proportions kept: to the width, or MAX_GROW, whichever comes first.
  const grown = Math.min(room / n, o.cardWidth * MAX_GROW);
  const tall = tiles.map((_, i) => media(i, grown));
  const [first] = tiles;
  if (n === 1 && first.feature && !o.keep && first.kind !== 'words') {
    const mw = Math.round(grown);
    if (mw < FEATURE_SHARE * o.width) {
      // The words sit beside the picture, so the box is as tall as the picture: its own shape
      // when the card's height counts words under it (they are beside it now).
      const mh = first.own ? Math.max(1, Math.round(mw / first.own)) : tall[0];
      const box = { id: first.id, x: 0, y: 0, w: o.width, h: mh, mh, mw };
      return { boxes: [box], width: o.width, height: mh, scrolls: false };
    }
  }
  const together = !o.keep && tiles.every((t) => t.kind === 'picture') && oneHeight(tiles, o);
  if (together) {
    const { h, widths } = together;
    let rest = room - widths.reduce((s, w) => s + w, 0);
    const cap = widths.map((w) => Math.max(w, WIDEN_MAX * h));
    rest = spread(
      widths,
      cap,
      tiles.map(() => 1),
      rest,
      () => true,
    );
    // Each at the line's height, cropped only past its own proportion (a share of the rest).
    return lineOf(tiles, widths, rest, o, () => Math.round(h));
  }
  const widths = tiles.map(() => grown);
  const cap = tiles.map((t, i) =>
    o.keep
      ? grown
      : t.kind === 'words'
        ? Math.max(grown, WIDEN_MAX * o.cardWidth)
        : Math.max(grown, WIDEN_MAX * tall[i]),
  );
  const even = tiles.map(() => 1);
  let rest = room - n * grown;
  rest = spread(widths, cap, even, rest, (i) => tiles[i].kind !== 'plate');
  rest = spread(widths, cap, even, rest, (i) => tiles[i].kind === 'plate');
  // Words as tall as they wrap at their width; a picture or plate at its own proportion while it
  // has only grown, at its grown height once it is wider (cropped).
  return lineOf(tiles, widths, rest, o, (i, w) =>
    tiles[i].kind === 'words' || w <= Math.round(grown) ? media(i, w) : tall[i],
  );
}

/** The narrowest a picture may be on a short line of one height, as a share of its column. */
const MIN_SHARE = 0.75;

/**
 * The one height a short line of pictures shares (shortColumns): as tall as fills the line, no
 * taller than WIDEN_MAX times the tallest of them in its column; null when a picture would be
 * narrower than MIN_SHARE of its column there (a portrait beside a panorama), so the columns
 * share the row.
 */
function oneHeight(
  tiles: readonly ColumnTile[],
  o: ColumnBase,
): { h: number; widths: number[] } | null {
  const room = o.width - o.gap * (tiles.length - 1);
  const natural = tiles.map((t) => Math.max(1, t.media(o.cardWidth)));
  const shapes = natural.map((m) => o.cardWidth / m);
  const fill = room / shapes.reduce((s, a) => s + a, 0);
  const h = Math.min(fill, WIDEN_MAX * Math.max(...natural));
  const widths = shapes.map((a) => a * h);
  return widths.every((w) => w >= MIN_SHARE * o.cardWidth) ? { h, widths } : null;
}

/** A short line's boxes from its widths, in whole pixels: a filled line ends at the row's edge. */
function lineOf(
  tiles: readonly ColumnTile[],
  widths: readonly number[],
  rest: number,
  o: ColumnBase,
  mediaAt: (i: number, w: number) => number,
): RowGeometry {
  const n = tiles.length;
  const filled = rest <= 0.5;
  let x = 0;
  let acc = 0;
  const boxes: Box[] = tiles.map((t, i) => {
    acc += widths[i];
    const right = filled && i === n - 1 ? o.width : Math.round(acc + i * o.gap);
    const w = Math.max(1, right - x);
    const mh = mediaAt(i, w);
    const box = { id: t.id, x, y: 0, w, h: mh + o.caption, mh };
    x = right + o.gap;
    return box;
  });
  return {
    boxes,
    width: o.width,
    height: Math.max(...boxes.map((b) => b.h)),
    scrolls: false,
  };
}

interface Opts {
  width: number;
  size: number;
  aspect: RowAspect;
  caption: number;
  gap: number;
  open: boolean;
}

/** One line at one media height: `row` keeps proportions, `film` shows uniform frames. */
function line(
  items: readonly LayoutItem[],
  o: Opts,
  mh: number,
  aspect: (item: LayoutItem) => number,
): RowGeometry {
  const boxes: Box[] = [];
  let x = 0;
  for (const item of items) {
    const w = Math.max(1, Math.round(mh * aspect(item)));
    boxes.push({ id: item.id, x, y: 0, w, h: mh + o.caption, mh });
    x += w + o.gap;
  }
  return { boxes, width: x - o.gap, height: mh + o.caption, scrolls: true };
}

/**
 * Two lines filled column by column; both items of a column share its width. Items that fit the
 * width side by side stay on one line, so a few of them fill across instead of a narrow column.
 */
function twoLines(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const mh = ROWS2_HEIGHTS[o.size];
  const across = line(items, o, mh, (it) => aspectOf(it, o.aspect, 1));
  if (across.width <= o.width) return fillLine(across, o, mh, shortRow(items, o));
  const h = mh + o.caption;
  const boxes: Box[] = [];
  let x = 0;
  for (let i = 0; i < items.length; i += 2) {
    const column = items.slice(i, i + 2);
    const mean = column.reduce((s, it) => s + aspectOf(it, o.aspect, 1), 0) / column.length;
    const w = Math.max(1, Math.round(mh * mean));
    column.forEach((it, j) => boxes.push({ id: it.id, x, y: j * (h + o.gap), w, h, mh }));
    x += w + o.gap;
  }
  const height = items.length > 1 ? 2 * h + o.gap : h;
  const g = { boxes, width: x - o.gap, height, scrolls: true };
  const columns = Math.ceil(items.length / 2);
  return grow(g, o, o.gap * (columns - 1));
}

/** Columns that bring a tile nearest `target` px wide. */
function columnsFor(width: number, target: number, gap: number) {
  const columns = Math.max(1, Math.round((width + gap) / (target + gap)));
  const w = Math.max(1, Math.floor((width - gap * (columns - 1)) / columns));
  return { columns, w };
}

/**
 * The gallery: uniform tiles that wrap; a natural aspect gives square tiles. Fewer items than
 * columns share the width as one short line (fillLine) instead of leaving the columns empty.
 */
function grid(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const { columns, w } = columnsFor(o.width, GRID_WIDTHS[o.size], o.gap);
  const mh = Math.max(1, Math.round(w / (o.aspect === 'natural' ? 1 : FIXED_ASPECT[o.aspect])));
  const h = mh + o.caption;
  if (items.length < columns) {
    const boxes = items.map((it, i) => ({ id: it.id, x: i * (w + o.gap), y: 0, w, h, mh }));
    const width = items.length * (w + o.gap) - o.gap;
    return fillLine({ boxes, width, height: h, scrolls: false }, o, mh, shortRow(items, o));
  }
  // The columns share the width to the pixel, so the last one ends at the row's edge.
  const exact = (o.width - o.gap * (columns - 1)) / columns;
  const left = (c: number) => Math.round(c * (exact + o.gap));
  const boxes = items.map((it, i) => {
    const c = i % columns;
    const x = left(c);
    return {
      id: it.id,
      x,
      y: Math.floor(i / columns) * (h + o.gap),
      w: c === columns - 1 ? o.width - x : Math.round(left(c) + exact) - x,
      h,
      mh,
    };
  });
  const lines = Math.ceil(items.length / columns);
  return { boxes, width: o.width, height: lines * h + (lines - 1) * o.gap, scrolls: false };
}

function masonryRow(items: readonly LayoutItem[], o: Opts): RowGeometry {
  // A note sized to its words (geometry.ts, phase-9 Q3) is as tall as they wrap at a width, kept
  // within the proportions a picture may have; a picture is the width over its proportion.
  const words = (it: LayoutItem) => o.aspect === 'natural' && it.heightAt !== undefined;
  const media = (i: number, w: number) => {
    const it = items[i];
    if (words(it)) return Math.min(4 * w, Math.max(w / 4, it.heightAt!(w)));
    return w / aspectOf(it, o.aspect, 1, 0.25, 4);
  };
  const heightOf = (i: number, w: number) => Math.max(1, Math.round(media(i, w))) + o.caption;
  const m = masonry(items.length, heightOf, o.width, MASONRY_WIDTHS[o.size], o.gap);
  // Fewer cards than columns share the row in wider columns (round 2, shortColumns).
  const short = shortColumns(
    items.map((it, i) => ({
      id: it.id,
      media: (w: number) => media(i, w),
      kind: words(it) ? 'words' : it.fixed ? 'plate' : 'picture',
      feature: o.aspect === 'natural',
    })),
    { ...m, width: o.width, gap: o.gap, caption: o.caption, keep: o.aspect !== 'natural' },
  );
  if (short) return short;
  const boxes = m.placed.map((p) => ({
    id: items[p.index].id,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    mh: p.h - o.caption,
  }));
  return { boxes, width: o.width, height: Math.max(0, m.height - o.gap), scrolls: false };
}

/** Full-width lines with a square thumbnail; tighter gaps than tiles. */
function list(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const h = LIST_HEIGHTS[o.size];
  const gap = Math.round(o.gap / 3);
  const boxes = items.map((it, i) => ({ id: it.id, x: 0, y: i * (h + gap), w: o.width, h, mh: h }));
  return { boxes, width: o.width, height: items.length * (h + gap) - gap, scrolls: false };
}

/** A link list (the user's "Resources" list): one tight line per item, the row's width. */
function links(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const h = LINKS_HEIGHTS[o.size];
  const gap = 2;
  const boxes = items.map((it, i) => ({ id: it.id, x: 0, y: i * (h + gap), w: o.width, h, mh: h }));
  return {
    boxes,
    width: o.width,
    height: Math.max(0, items.length * (h + gap) - gap),
    scrolls: false,
  };
}

/**
 * The Pile (R-60, audit #33): the first three cards on one another, the top one upright and the
 * two under it tilted 4° either way, a few px apart; the others wait hidden under the last one.
 * Open, every card stands upright in lines that wrap at the width. The page fans a closed pile
 * out on hover (ItemField).
 */
function stack(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const shown = Math.min(items.length, STACK_VISIBLE);
  const w = Math.max(1, Math.min(STACK_WIDTHS[o.size], o.width - PILE_STEP * (shown - 1)));
  if (o.open) return openStack(items, o, w);
  const boxes: Box[] = [];
  let height = 0;
  items.forEach((it, i) => {
    const mh = Math.max(1, Math.round(w / aspectOf(it, o.aspect, 1, 0.66, 1.5)));
    const h = mh + o.caption;
    if (i < shown) {
      // The cards under the top one take its shape, so the pile stays tidy.
      const step = i * PILE_STEP;
      const top = boxes[0] ?? { h, mh };
      boxes.push({
        id: it.id,
        x: step,
        y: step,
        w,
        h: top.h,
        mh: top.mh,
        r: PILE_TILT[i],
        z: shown - i,
      });
      height = Math.max(height, step + top.h);
    } else {
      const last = boxes[shown - 1];
      boxes.push({ ...last, id: it.id, z: 0, hidden: true });
    }
  });
  return { boxes, width: w + PILE_STEP * (shown - 1), height, scrolls: false };
}

/**
 * Where a pile's count sits (audit #33): on the pile, at the top card's bottom-right corner;
 * when the pile fans out, after its last card if there is room (`beside`), else on that card.
 */
export function pileBadge(
  boxes: readonly Box[],
  width: number,
  fanned: boolean,
): { x: number; y: number; beside: boolean } {
  const shown = boxes.filter((b) => !b.hidden);
  const top = shown[0];
  if (!top) return { x: 0, y: 0, beside: false };
  const inset = 10;
  if (!fanned) return { x: top.x + top.w - inset, y: top.y + top.h - inset, beside: false };
  const last = shown.reduce((a, b) => (b.x + b.w > a.x + a.w ? b : a));
  const end = last.x + last.w;
  if (end + 14 + PILE_BADGE_ROOM <= width)
    return { x: end + 14, y: last.y + last.h / 2, beside: true };
  return { x: last.x + last.w - inset, y: last.y + last.h - inset, beside: false };
}
/** The room the count takes beside a fanned pile. */
const PILE_BADGE_ROOM = 64;

function openStack(items: readonly LayoutItem[], o: Opts, w: number): RowGeometry {
  const columns = Math.max(1, Math.floor((o.width + o.gap) / (w + o.gap)));
  const boxes: Box[] = [];
  let top = 0;
  for (let i = 0; i < items.length; i += columns) {
    const line = items.slice(i, i + columns).map((it) => {
      const mh = Math.max(1, Math.round(w / aspectOf(it, o.aspect, 1, 0.66, 1.5)));
      return { it, mh, h: mh + o.caption };
    });
    const tallest = Math.max(...line.map((c) => c.h));
    line.forEach(({ it, mh, h }, j) =>
      boxes.push({ id: it.id, x: j * (w + o.gap), y: top, w, h, mh }),
    );
    top += tallest + o.gap;
  }
  const used = Math.min(items.length, columns);
  return { boxes, width: used * w + (used - 1) * o.gap, height: top - o.gap, scrolls: false };
}

// -- bento --------------------------------------------------------------------------------------

/** A slot of a two-row band: column, row, columns spanned, rows spanned. */
type Slot = readonly [number, number, number, number];

// Bands that tile 4 or 6 columns by 2 rows exactly, drawn as their two rows: one letter per
// slot, slots in reading order. Each band is chosen for how well its cells fit the next items'
// proportions, so wide images land in wide cells and tall ones in tall cells.
const DRAWN: Record<4 | 6, string[]> = {
  4: [
    'AABC/AADD',
    'ABCC/ADEF',
    'ABCC/DDCC',
    'ABCC/ABCC',
    'AABC/AABC',
    'ABCD/ABCD',
    'AABB/CCDD',
    'AABB/AABB',
    'AABB/AACC',
  ],
  6: [
    'AABBCD/AAEFCG',
    'ABCCDD/EBFGDD',
    'AABBCC/AABBCC',
    'AABBCC/DDEEFF',
    'ABCDEF/ABCDEF',
    'AABCDD/AABCEE',
    'ABCCDE/ABCCDE',
    'AABBCC/AABBDD',
    'AABBCC/AADDEE',
  ],
};

/** The slots of a drawn band; each letter must cover a rectangle. */
export function bandSlots(drawn: string): Slot[] {
  const rows = drawn.split('/');
  const seen: string[] = [];
  const cells = new Map<string, [number, number][]>();
  rows.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (!cells.has(ch)) {
        seen.push(ch);
        cells.set(ch, []);
      }
      cells.get(ch)!.push([c, r]);
    }),
  );
  return seen.map((ch) => {
    const at = cells.get(ch)!;
    const c0 = Math.min(...at.map(([c]) => c));
    const r0 = Math.min(...at.map(([, r]) => r));
    const w = Math.max(...at.map(([c]) => c)) - c0 + 1;
    const h = Math.max(...at.map(([, r]) => r)) - r0 + 1;
    if (at.length !== w * h) throw new Error(`band ${drawn}: ${ch} is not a rectangle`);
    return [c0, r0, w, h] as const;
  });
}

const BANDS: Record<4 | 6, readonly (readonly Slot[])[]> = {
  4: DRAWN[4].map(bandSlots),
  6: DRAWN[6].map(bandSlots),
};
/** Every count from this up splits into whole bands. */
const MIN_FILL: Record<4 | 6, number> = { 4: 2, 6: 3 };

function bandScore(band: readonly Slot[], items: readonly LayoutItem[], fixed: RowAspect): number {
  let miss = 0;
  band.forEach(([, , w, h], i) => {
    miss += Math.abs(Math.log(w / h / aspectOf(items[i], fixed, 1, 0.25, 4)));
  });
  // Fewer, larger cells fit square items best but make a dull mosaic.
  return miss / band.length + 1 / band.length;
}

/** A narrow Bento (audit #26): a hero across the row, then two columns of square tiles. */
function bentoNarrow(items: readonly LayoutItem[], o: Opts): RowGeometry {
  const cell = (o.width - o.gap) / 2;
  const hero = Math.round(Math.min(o.width, cell * 2 * 0.75 + o.gap));
  const boxes: Box[] = [{ id: items[0].id, x: 0, y: 0, w: o.width, h: hero, mh: hero }];
  let top = hero + o.gap;
  const tile = Math.floor(cell);
  for (let i = 1; i < items.length; i += 2) {
    const pair = items.slice(i, i + 2);
    if (pair.length === 1)
      boxes.push({ id: pair[0].id, x: 0, y: top, w: o.width, h: tile, mh: tile });
    else
      pair.forEach((it, j) => {
        const x = j ? Math.round(cell + o.gap) : 0;
        boxes.push({ id: it.id, x, y: top, w: j ? o.width - x : tile, h: tile, mh: tile });
      });
    top += tile + o.gap;
  }
  return { boxes, width: o.width, height: top - o.gap, scrolls: false };
}

function bento(items: readonly LayoutItem[], o: Opts): RowGeometry {
  if (o.width < BENTO_NARROW) return bentoNarrow(items, o);
  const cell0 = BENTO_CELLS[o.size];
  const columns: 4 | 6 = o.width >= 6 * cell0 + 5 * o.gap ? 6 : 4;
  const cell = Math.max(1, Math.floor((o.width - o.gap * (columns - 1)) / columns));
  const span = (n: number) => n * cell + (n - 1) * o.gap;
  const bands = BANDS[columns];
  const boxes: Box[] = [];
  let top = 0;
  let previous = -1;
  let at = 0;
  while (at < items.length) {
    const left = items.length - at;
    const next = items.slice(at);
    let best = -1;
    let bestScore = Infinity;
    bands.forEach((band, b) => {
      const rest = left - band.length;
      if (rest < 0 || (rest > 0 && rest < MIN_FILL[columns])) return;
      const score = bandScore(band, next, o.aspect) + (b === previous ? 0.35 : 0);
      if (score < bestScore) {
        best = b;
        bestScore = score;
      }
    });
    // Too few items for a whole band (one, or two of six columns): they share the band's width,
    // so a lone item is a banner across the row (2026-11-29), not a square at its left.
    const share = Math.floor(columns / Math.max(1, next.length));
    const band: readonly Slot[] =
      best >= 0
        ? bands[best]
        : next.map((_, i): Slot => [
            i * share,
            0,
            i === next.length - 1 ? columns - i * share : share,
            2,
          ]);
    band.forEach(([c, r, w, h], i) => {
      const box = span(h);
      boxes.push({
        id: next[i].id,
        x: c * (cell + o.gap),
        y: top + r * (cell + o.gap),
        w: span(w),
        h: box,
        mh: box,
      });
    });
    top += span(2) + o.gap;
    at += band.length;
    previous = best;
  }
  return { boxes, width: span(columns), height: top - o.gap, scrolls: false };
}
