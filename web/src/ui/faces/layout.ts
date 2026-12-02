// Every face's parts and height for a width, before anything loads (07 §4.5 and §7, C11): the
// masonry places cards by these heights, so each face renders exactly the parts and line counts
// counted here, every block at a fixed height and clamped to it. A box (`fit` cell or fill) keeps
// the words and gives the picture what is left; a face of words takes fewer lines and fades.
import type { Row } from '@saver/extension/sync/merge';
import { createdMs } from '@/core/scope';
import { hasMessage, t } from '@/messages/t';
import { excerpt, fileExtension, formatBytes, inventoryDate, siteName } from '@/ui/library/format';
import { aspect, cardAsset, previewAsset, siteIcon } from '@/ui/library/media';
import {
  defaultCaption,
  faceKind,
  isCaptionStyle,
  resolveFace,
  type CaptionStyle,
  type FaceId,
  type FaceKind,
  type Fit,
} from './ids';
import {
  CHAR,
  lineCount,
  noteLines,
  noteOf,
  noteSnippet,
  paperLines,
  PEN,
  type NoteLine,
} from './text';
import { personTitle } from '../../core/text';
import { storedVideo } from '../../core/video';
import { SITE, siteLook, siteParts, type SiteParts } from './site_layout';
import { kindFaceOf, kindParts, READING, type KindFaceId, type KindParts } from './kind_layout';

/** The face a card draws: a page style's face, or a face by what a page is (WP-10.55). */
export type CardFaceId = FaceId | KindFaceId;

/**
 * The hover bar (CardHoverBar.tsx): its height, the room a card of words keeps for it at its foot,
 * its buttons (28 px, 2 px apart, 3 px round them with its border) and how many it holds at most,
 * in px. `inset` is the clearance every corner control keeps: from the card's edge, and from any
 * picture edge it sits near (V1a, round 3).
 */
export const CARD_BAR = {
  height: 34,
  /** The bar and 8 px over and under it. */
  room: 50,
  button: 28,
  gap: 2,
  pad: 3,
  buttons: 5,
  inset: 8,
} as const;

/** The bar's width for `buttons` buttons. */
export const barWidth = (buttons: number) =>
  buttons * CARD_BAR.button + (buttons - 1) * CARD_BAR.gap + 2 * CARD_BAR.pad;

/** The select circle's size (Card.tsx SelectCircle) and the corner row's height, in px. */
export const CORNER = { select: 24, row: 20, savedDate: 112 } as const;

/**
 * The least height of a picture the select circle and the bar both sit inside: the circle 8 px
 * in, 8 px, the bar, 8 px (V1a).
 */
export const PIC_MIN =
  CARD_BAR.inset + CORNER.select + CARD_BAR.inset + CARD_BAR.height + CARD_BAR.inset;

/** Room over a picture's controls: 8 px, the select circle (or the saved date), 8 px. */
const TOP_ROOM = CARD_BAR.inset + CORNER.select + CARD_BAR.inset;

/** A box in a card, px from its top left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The hover bar's place and size: px from the right and the foot of the box it sits in. */
export interface BarBox {
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** How many buttons fit (CardHoverBar drops the rest into its "•••" menu). */
  buttons: number;
}

/**
 * A catalog card's spacing, in px: the plate's inset, then its caption's two lines (Brand ·
 * Category at 13 px, the name and price at 14 px, as curated.supply sets them). A card narrower
 * than `twoLinesBelow` (a phone's two columns) gives the name a second line (phase-7 QA 4).
 */
export const CATALOG = {
  inset: 6,
  captionTop: 10,
  meta: 18,
  gap: 3,
  name: 20,
  bottom: 12,
  caption: 10 + 18 + 3 + 20 + 12,
  twoLinesBelow: 200,
} as const;

/**
 * A catalog card for a width: a square plate, then its caption, all inside the card. Every card
 * of one width has the same height, so a narrow card keeps room for two lines of name whatever
 * its own name is.
 */
export function catalogLayout(width: number): { plate: number; height: number; nameLines: 1 | 2 } {
  const plate = Math.max(40, width - 2 * CATALOG.inset);
  const nameLines = width < CATALOG.twoLinesBelow ? 2 : 1;
  return {
    plate,
    nameLines,
    height: CATALOG.inset + plate + CATALOG.caption + (nameLines - 1) * CATALOG.name,
  };
}

/** A note snippet's type (R-20): Newsreader italic 13 on 18 px lines, two at most. */
export const SNIPPET = { line: 18, max: 2 } as const;

/** The glass caption (07 §4.5): a strip inset 10 px, padded 8 × 12, 18 px lines. */
export const GLASS = { inset: 10, padY: 8, padX: 12, line: 18, site: 16 } as const;
/** The words under a picture: 12 px around them, a 13 px title on 18 px. */
export const PLAIN = { pad: 12, title: 18, gap: 4 } as const;
/** A placard under a picture: 12 px around, the inventory line, title, rule and description. */
export const PLACARD_CAPTION = {
  pad: 12,
  padX: 14,
  inventory: 14,
  titleGap: 6,
  title: 21,
  ruleGap: 8,
  desc: 16,
  noteGap: 10,
} as const;
/** A placard of words (07 §4.5): 14 px top, 16 px sides, then its lines, the bar's room. */
export const PLACARD = {
  top: 14,
  padX: 16,
  inventory: 14,
  titleGap: 8,
  title: 22,
  metaGap: 4,
  meta: 16,
  ruleGap: 10,
  desc: 16,
  noteGap: 10,
} as const;
/** A notepad: 12 px, the mono header over its hairline (24), 24 px lines, the bar's room. */
export const NOTEPAD = { top: 12, padX: 16, header: 24, line: 24, maxLines: 14 } as const;
/** A journal page: its header band, 6 px, 28 px lines, the bar's room. */
export const JOURNAL = {
  band: 50,
  top: 6,
  line: 28,
  textLeft: 30,
  padRight: 14,
  maxLines: 12,
} as const;
/**
 * A sticky note on its own (2026-11-13, after the user's "note to self" card): a pad of paper with
 * a second sheet 6 px behind it, 16 px inside, a 16 px mono label row and 12 px under it, 22 px
 * serif lines, 16 px below.
 */
export const STICKY = {
  above: 2,
  side: 2,
  below: 8,
  top: 44,
  padX: 16,
  line: 22,
  gap: 16,
  maxLines: 10,
} as const;
/**
 * A placard's back (Placard.tsx PlacardBack): 16 px in, a fact's label (14 px and 4 under it),
 * its 18 px lines, 14 px between facts, and the bar's room at its foot (V1b, round 3).
 */
export const BACK = { pad: 16, label: 18, line: 18, gap: 14 } as const;

/**
 * Which facts a back of `height` shows, and how tall their block is: the note (its lines, at
 * least one, at most eight), the source, the saved date, the type, dropping from the end what
 * does not fit over the bar's room.
 */
export function backFacts(height: number, hasNote: boolean, hasSource: boolean) {
  const room = height - BACK.pad - CARD_BAR.room;
  const one = BACK.label + BACK.line;
  const rest = [hasSource ? 'source' : null, 'saved', 'type'].filter(Boolean) as string[];
  const used = (n: number, lines: number) => {
    const blocks = n + (hasNote ? 1 : 0);
    return (
      n * one + (hasNote ? BACK.label + lines * BACK.line : 0) + Math.max(0, blocks - 1) * BACK.gap
    );
  };
  let keep = rest.length;
  while (keep > 0 && used(keep, 1) > room) keep -= 1;
  const note = hasNote
    ? Math.max(1, Math.min(8, 1 + Math.floor((room - used(keep, 1)) / BACK.line)))
    : 0;
  const shown = rest.slice(0, keep);
  return {
    note,
    source: shown.includes('source'),
    saved: shown.includes('saved'),
    type: shown.includes('type'),
    height: Math.max(0, room),
  };
}

/** A sticky note's foot under its lines: the bar's room. */
const STICKY_FOOT = Math.max(STICKY.gap, CARD_BAR.room);

/** An editorial card: 18 px around, the quote mark, 18 px serif text on 26 px, attribution. */
export const EDITORIAL = {
  pad: 18,
  mark: 32,
  markGap: 4,
  line: 26,
  attrGap: 14,
  attr: 14,
  maxLines: 8,
} as const;
/** An editorial product: picture, then 14 px around the name, meta, accent rule and price. */
export const EDITORIAL_PRODUCT = {
  pad: 14,
  name: 24,
  metaGap: 6,
  meta: 14,
  rule: 22,
  price: 18,
  noteGap: 8,
} as const;
/** A polaroid: a white matte 10 px around and a 36 px foot. */
export const POLAROID = { matte: 10, foot: 36 } as const;
/** A slow polaroid: a warm matte 12 px around, an italic line or two and the date under it. */
export const SLOW = { matte: 12, top: 10, line: 20, dateGap: 4, date: 12, bottom: 12 } as const;
/** A postcard: the picture, then the message beside the address side (stamp, from, rules). */
export const POSTCARD = { pad: 12, line: 18, address: 98, maxLines: 5 } as const;
/** A ticket: the plate, a perforation, then the stub's lines. */
export const TICKET = {
  inset: 6,
  perf: 16,
  top: 4,
  mono: 14,
  gap: 4,
  title: 19,
  bidGap: 6,
  bid: 18,
  bottom: 12,
  stub: 60,
} as const;

export interface Snippet {
  text: string;
  lines: number;
}

/** What a face shows, where, and how tall it is. */
export interface FaceLayout {
  face: CardFaceId;
  kind: FaceKind;
  /** The caption a picture face carries (null: a face of words or a catalog card). */
  caption: CaptionStyle | null;
  /** The card's height. */
  height: number;
  /** The picture's box from the card's top (pic 0: none) and how it fits. */
  picTop: number;
  pic: number;
  picFit: 'cover' | 'contain' | 'top';
  /** Placard and caption words. */
  inventory: string | null;
  title: string | null;
  titleLines: number;
  meta: string | null;
  desc: string | null;
  descLines: number;
  /** The glass strip's or foot's height (0: none). */
  foot: number;
  /** The title shows only under the pointer (Show names off, R-19). */
  hoverTitle: boolean;
  snippet: Snippet | null;
  /** A paper face's lines: heading, then each line with its count. */
  heading: string | null;
  headingLines: number;
  blocks: { line: NoteLine; lines: number }[];
  /** The words run past the face: they fade at its foot. */
  cut: boolean;
  /** Where the hover bar and the sync badge sit, in px above the foot of `controls`. */
  bar: number;
  /**
   * The hover bar's box (V1a, round 3): never on a picture's edge, fully inside a picture or in
   * the room the card keeps at its foot, and clear of the words and the select circle.
   */
  barBox: BarBox;
  /** How far in from the top and the sides of `controls` the select circle and corner row sit. */
  corner: number;
  /** The box the corner controls sit in, px in the card: the card, or a catalog card's plate. */
  controls: Rect;
  /** The long-hover saved date shows in the corner row (not over a face's own head row). */
  savedDate: boolean;
  /** Placards flip to their back (R-22). */
  flips: boolean;
  /** The sticky note's size over a picture (caption `sticky`), in px. */
  sticky: number;
  /** The website card's parts (face `site`), else null. */
  site: SiteParts | null;
  /** A face by kind's parts (reading, book, poster, recipe), else null. */
  kindFace: KindParts | null;
}

export interface FaceOptions {
  fit?: Fit;
  face?: FaceId | string | null;
  caption?: CaptionStyle | string | null;
  names?: boolean;
  /** The box a `cell` or `fill` card fits (its height); natural ignores it. */
  box?: number;
}

const titleOf = (item: Row) => personTitle(item.title) || personTitle(item.source_title) || null;

/**
 * The card picture's width over height; a stored video without a poster yet takes its own frame
 * size, so its card keeps the video's shape (WP-10.60).
 */
const pictureAspect = (item: Row, assets: Row[] | undefined) =>
  aspect(cardAsset(item, assets)) ?? aspect(storedVideo(item, assets));

const clampAspect = (a: number | null, lo = 0.4, hi = 2.5) => Math.min(Math.max(a ?? 1, lo), hi);

/**
 * An item type's name ("Bookmark"), never the raw key: a type the catalog does not name (a row
 * from a newer client, a purged item's empty type) takes `fallback` (G1, round 3).
 */
export function typeLabel(type: unknown, fallback = 'card.item'): string {
  const key = `type.${String(type)}`;
  return hasMessage(key) ? t(key) : t(fallback);
}

/** The time a card says it was saved. */
export const savedMs = (item: Row) => createdMs(item);

/** A placard's inventory line: "SITE · SAVED 2026.11.03" (uppercased by its type). */
export function inventoryOf(item: Row, assets: Row[] | undefined): string {
  const kind = faceKind(item, assets);
  const original = assets?.find((a) => a.role === 'original');
  const label =
    kind === 'text'
      ? t('face.quote')
      : kind === 'file'
        ? (fileExtension(item.title, original?.mime) ?? t('card.file'))
        : kind === 'note'
          ? t('type.note')
          : (siteName(item) ?? typeLabel(item.type));
  return t('face.inventory', { label, date: inventoryDate(savedMs(item)) });
}

/** The picture a picture face shows: a page's preview, else the item's image. */
export function pictureOf(item: Row, assets: Row[] | undefined): Row | null {
  return faceKind(item, assets) === 'link' ? previewAsset(item, assets) : cardAsset(item, assets);
}

/** A page without a preview image shows its site's logo instead, when it has one (WP-10.37). */
export function logoOf(item: Row, assets: Row[] | undefined): Row | null {
  return faceKind(item, assets) === 'link' && !previewAsset(item, assets) ? siteIcon(assets) : null;
}

/** A picture face's natural picture height for a width. */
function pictureHeight(item: Row, assets: Row[] | undefined, width: number): number {
  const kind = faceKind(item, assets);
  if (kind === 'link') return Math.round((width * 10) / 16);
  if (kind === 'file') return Math.round(width * 0.62);
  return Math.round(width / clampAspect(pictureAspect(item, assets)));
}

function snippetOf(item: Row, px: number, max: number = SNIPPET.max): Snippet | null {
  const text = noteSnippet(item);
  if (!text) return null;
  return { text, lines: lineCount(text, px, CHAR.note, max, PEN) };
}

function base(face: CardFaceId, kind: FaceKind): FaceLayout {
  return {
    face,
    kind,
    caption: null,
    height: 0,
    picTop: 0,
    pic: 0,
    picFit: 'cover',
    inventory: null,
    title: null,
    titleLines: 0,
    meta: null,
    desc: null,
    descLines: 0,
    foot: 0,
    hoverTitle: false,
    snippet: null,
    heading: null,
    headingLines: 0,
    blocks: [],
    cut: false,
    bar: 8,
    barBox: {
      right: CARD_BAR.inset,
      bottom: 8,
      width: barWidth(CARD_BAR.buttons),
      height: CARD_BAR.height,
      buttons: CARD_BAR.buttons,
    },
    corner: CARD_BAR.inset,
    controls: { x: 0, y: 0, w: 0, h: 0 },
    savedDate: true,
    flips: false,
    sticky: 0,
    site: null,
    kindFace: null,
  };
}

/** The words a placard of an item says: its title line, the meta under it, the description. */
function placardWords(item: Row, assets: Row[] | undefined) {
  const kind = faceKind(item, assets);
  const body = noteOf(item);
  if (kind === 'text') {
    const quote = excerpt(body ?? item.title, 400) || t('card.emptyNote');
    const source = personTitle(item.source_title) || siteName(item);
    return { title: `“${quote}”`, titleMax: 8, meta: null, desc: source, descMax: 1 };
  }
  if (kind === 'note') {
    const title = personTitle(item.title) || null;
    const text = excerpt(body, 400);
    if (title) return { title, titleMax: 3, meta: null, desc: text || null, descMax: 6 };
    return { title: text || t('card.emptyNote'), titleMax: 6, meta: null, desc: null, descMax: 0 };
  }
  if (kind === 'file') {
    const original = assets?.find((a) => a.role === 'original');
    const bytes = Number(original?.bytes) || 0;
    return {
      title: personTitle(item.title) || t('card.file'),
      titleMax: 3,
      meta: bytes ? formatBytes(bytes) : null,
      desc: null,
      descMax: 0,
    };
  }
  const raw = typeof item.source_description === 'string' ? item.source_description.trim() : '';
  return {
    title: titleOf(item) ?? siteName(item) ?? t('card.untitled'),
    titleMax: 3,
    meta: null,
    desc: raw || null,
    descMax: 3,
  };
}

/**
 * Whether a face prints the saved date in its own top line (a placard of words' inventory, the
 * notepad's and the journal's heading): the long-hover caption (R-21) would only cover it.
 */
export function datesItself(L: FaceLayout): boolean {
  return L.face === 'notepad' || L.face === 'journal' || (L.face === 'placard' && !L.pic);
}

/** A placard of words (text, notes, files, a page without a picture). */
function placard(item: Row, assets: Row[] | undefined, width: number, box?: number): FaceLayout {
  const P = PLACARD;
  const L = base('placard', faceKind(item, assets));
  const px = width - 2 * P.padX;
  const w = placardWords(item, assets);
  L.flips = true;
  L.inventory = inventoryOf(item, assets);
  L.title = w.title;
  L.meta = w.meta;
  L.desc = w.desc;
  L.snippet = snippetOf(item, px);
  let titleLines = lineCount(w.title, px, CHAR.placardTitle, w.titleMax);
  let descLines = w.desc ? lineCount(w.desc, px, CHAR.desc, w.descMax) : 0;
  const fixed = () =>
    P.top +
    P.inventory +
    P.titleGap +
    (w.meta ? P.metaGap + P.meta : 0) +
    P.ruleGap +
    1 +
    (L.snippet ? P.noteGap + L.snippet.lines * SNIPPET.line : 0) +
    CARD_BAR.room;
  const total = () =>
    fixed() + titleLines * P.title + (descLines ? P.ruleGap + descLines * P.desc : 0);
  const cap = box ?? Math.round(width * 1.6);
  while (total() > cap && descLines > 1) {
    descLines -= 1;
    L.cut = true;
  }
  while (total() > cap && titleLines > 1) {
    titleLines -= 1;
    L.cut = true;
  }
  if (total() > cap && descLines) {
    descLines = 0;
    L.cut = true;
  }
  L.titleLines = titleLines;
  L.descLines = descLines;
  L.height = box ?? total();
  return L;
}

/** A picture with its caption under it or over it. */
function picture(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  face: FaceId,
  caption: CaptionStyle,
  names: boolean,
  fit: Fit,
  box?: number,
): FaceLayout {
  const kind = faceKind(item, assets);
  const L = base(face, kind);
  L.caption = caption;
  L.picFit =
    fit === 'cell'
      ? 'contain'
      : kind === 'link' && pictureOf(item, assets)?.role === 'screenshot'
        ? 'top'
        : 'cover';
  const natural = pictureHeight(item, assets, width);
  // A Grid cell with Show names on writes an image's name under the plate (Masonry's name line).
  const title = fit === 'cell' && names && kind === 'image' ? null : titleOf(item);
  if (caption === 'glass' || caption === 'sticky') {
    const px = width - 2 * GLASS.inset - 2 * GLASS.padX;
    if (caption === 'sticky') {
      const text = noteSnippet(item) ?? title;
      L.sticky = Math.round(Math.min(width * 0.42, 132));
      if (text) {
        L.snippet = noteSnippet(item)
          ? { text, lines: lineCount(text, L.sticky - 16, CHAR.cursive * 0.75, 4) }
          : null;
        L.title = L.snippet ? null : title;
      } else L.sticky = 0;
      // The bar at the foot, 8 px under the note (V1b).
      const min = L.sticky ? 36 + L.sticky + CARD_BAR.room : PIC_MIN;
      L.height = box ?? Math.max(natural, min, PIC_MIN);
      L.pic = L.height;
      return L;
    }
    L.snippet = snippetOf(item, px);
    const site = kind === 'link' ? (siteName(item) ?? null) : null;
    L.meta = site;
    // The note wins over the title (R-20).
    if (!L.snippet && title) {
      L.title = title;
      L.titleLines = kind === 'link' ? lineCount(title, px, CHAR.caption, 2) : 1;
      L.hoverTitle = !names && kind !== 'link';
    }
    const lines = L.snippet ? L.snippet.lines : L.titleLines;
    L.foot = lines ? 2 * GLASS.padY + (site ? GLASS.site : 0) + lines * GLASS.line : 0;
    // The bar rides 8 px above the strip (the hover title's too), and the card is tall enough
    // for it under the select circle: a short card grows (V1b).
    L.bar = L.foot ? GLASS.inset + L.foot + CARD_BAR.inset : CARD_BAR.inset;
    L.height = box ?? Math.max(natural, L.bar + CARD_BAR.height + TOP_ROOM);
    L.pic = L.height;
    return L;
  }
  if (caption === 'placard') {
    const C = PLACARD_CAPTION;
    const px = width - 2 * C.padX;
    const w = placardWords(item, assets);
    L.flips = true;
    L.inventory = inventoryOf(item, assets);
    L.title = kind === 'link' || kind === 'file' ? w.title : title;
    L.titleLines = L.title ? lineCount(L.title, px, CHAR.placardTitle, 2) : 0;
    L.desc = kind === 'link' ? w.desc : null;
    L.descLines = L.desc ? lineCount(L.desc, px, CHAR.desc, 2) : 0;
    L.snippet = snippetOf(item, px);
    L.foot =
      C.pad +
      C.inventory +
      (L.titleLines ? C.titleGap + L.titleLines * C.title : 0) +
      (L.descLines ? 2 * C.ruleGap + 1 + L.descLines * C.desc : 0) +
      (L.snippet ? C.noteGap + L.snippet.lines * SNIPPET.line : 0) +
      C.pad;
  } else {
    // Plain: the title (Show names) and the note under the picture, inside the card.
    const P = PLAIN;
    const px = width - 2 * P.pad;
    L.title = names ? title : null;
    L.titleLines = L.title ? 1 : 0;
    L.hoverTitle = false;
    L.snippet = snippetOf(item, px);
    const words =
      (L.titleLines ? P.title : 0) +
      (L.titleLines && L.snippet ? P.gap : 0) +
      (L.snippet ? L.snippet.lines * SNIPPET.line : 0);
    L.foot = words ? 2 * P.pad + words : 0;
  }
  // The select circle and the bar both inside the picture (V1a).
  L.pic = box ? Math.max(40, box - L.foot) : Math.max(natural, PIC_MIN);
  L.height = box ?? L.pic + L.foot;
  L.bar = L.foot + CARD_BAR.inset;
  return L;
}

function notepad(item: Row, width: number, box?: number): FaceLayout {
  const N = NOTEPAD;
  const L = base('notepad', faceKind(item));
  const px = width - 2 * N.padX;
  const body = noteOf(item);
  const title = personTitle(item.title) || null;
  L.heading = body && title && faceKind(item) === 'note' ? title : null;
  L.headingLines = L.heading ? lineCount(L.heading, px, CHAR.heading, 2) : 0;
  const lines = body
    ? noteLines(body)
    : [{ kind: 'text' as const, done: false, text: title || t('card.emptyNote') }];
  const cap = box ?? Math.round(width * 1.5);
  const room = Math.floor((cap - N.top - N.header - CARD_BAR.room) / N.line) - L.headingLines;
  const fit = paperLines(lines, px, CHAR.paper, Math.max(1, Math.min(N.maxLines, room)));
  L.blocks = fit.blocks;
  L.cut = fit.cut;
  L.height = box ?? N.top + N.header + (L.headingLines + fit.total) * N.line + CARD_BAR.room;
  return L;
}

function journal(item: Row, width: number, box?: number): FaceLayout {
  const J = JOURNAL;
  const L = base('journal', faceKind(item));
  const px = width - J.textLeft - J.padRight;
  const body = noteOf(item);
  L.heading = personTitle(item.title) || null;
  const lines = body
    ? noteLines(body)
    : [{ kind: 'text' as const, done: false, text: L.heading ? '' : t('card.emptyNote') }].filter(
        (l) => l.text,
      );
  const cap = box ?? Math.round(width * 1.6);
  const room = Math.floor((cap - J.band - J.top - CARD_BAR.room) / J.line);
  const fit = paperLines(lines, px, CHAR.journal, Math.max(1, Math.min(J.maxLines, room)));
  L.blocks = fit.blocks;
  L.cut = fit.cut;
  L.height = box ?? J.band + J.top + Math.max(1, fit.total) * J.line + CARD_BAR.room;
  return L;
}

function sticky(item: Row, width: number, box?: number): FaceLayout {
  const S = STICKY;
  const L = base('sticky', faceKind(item));
  const px = width - 2 * S.side - 2 * S.padX;
  const body = noteOf(item);
  const title = personTitle(item.title) || null;
  L.heading = body && title && faceKind(item) === 'note' ? title : null;
  const text = faceKind(item) === 'text' ? `“${excerpt(body ?? title, 300)}”` : null;
  const lines = text
    ? [{ kind: 'text' as const, done: false, text }]
    : body
      ? noteLines(body)
      : [{ kind: 'text' as const, done: false, text: title || t('card.emptyNote') }];
  if (L.heading) lines.unshift({ kind: 'text', done: false, text: L.heading });
  // The bar's room at the paper's foot (V1b): it rode over the last lines.
  const foot = STICKY_FOOT;
  const cap = box ?? Math.round(width * 1.4);
  const room = Math.floor((cap - S.above - S.below - S.top - foot) / S.line);
  const fit = paperLines(lines, px, CHAR.journal, Math.max(1, Math.min(S.maxLines, room)));
  L.blocks = fit.blocks;
  L.cut = fit.cut;
  L.height = box ?? S.above + S.top + fit.total * S.line + foot + S.below;
  // On the paper, 8 px in from its edges (it stands 2 px in, and 6 more on the right).
  L.bar = S.below + CARD_BAR.inset;
  L.barBox.right = L.corner = S.side + 6 + CARD_BAR.inset;
  return L;
}

function editorial(item: Row, width: number, box?: number): FaceLayout {
  const E = EDITORIAL;
  const kind = faceKind(item);
  const L = base('editorial', kind);
  const px = width - 2 * E.pad;
  const body = noteOf(item);
  const desc = typeof item.source_description === 'string' ? item.source_description.trim() : '';
  const quote =
    kind === 'text'
      ? excerpt(body ?? item.title, 400)
      : kind === 'note'
        ? excerpt(body ?? item.title, 400)
        : desc || titleOf(item) || siteName(item) || t('card.untitled');
  L.title = quote || t('card.emptyNote');
  L.meta =
    kind === 'link'
      ? (siteName(item) ?? null)
      : personTitle(item.source_title) || siteName(item) || null;
  L.snippet = kind === 'link' ? snippetOf(item, px) : null;
  const fixed =
    E.pad +
    E.mark +
    E.markGap +
    (L.meta ? E.attrGap + E.attr : 0) +
    (L.snippet ? PLACARD.noteGap + L.snippet.lines * SNIPPET.line : 0) +
    CARD_BAR.room;
  const cap = box ?? Math.round(width * 1.6);
  const want = lineCount(L.title, px, CHAR.editorial, E.maxLines);
  const lines = Math.max(1, Math.min(want, Math.floor((cap - fixed) / E.line)));
  L.cut = lines < want;
  L.titleLines = lines;
  L.height = box ?? fixed + lines * E.line;
  return L;
}

function editorialProduct(item: Row, width: number, box?: number): FaceLayout {
  const E = EDITORIAL_PRODUCT;
  const L = base('editorial', faceKind(item));
  const px = width - 2 * E.pad;
  L.title = titleOf(item) ?? t('card.untitled');
  L.titleLines = lineCount(L.title, px, CHAR.heading, 2);
  L.snippet = snippetOf(item, px, 1);
  L.picFit = 'contain';
  L.foot =
    E.pad +
    L.titleLines * E.name +
    E.metaGap +
    E.meta +
    E.rule +
    E.price +
    (L.snippet ? E.noteGap + SNIPPET.line : 0) +
    E.pad;
  L.pic = box ? Math.max(40, box - L.foot) : width;
  L.height = box ?? L.pic + L.foot;
  L.bar = L.foot + CARD_BAR.inset;
  return L;
}

function polaroid(item: Row, assets: Row[] | undefined, width: number, box?: number): FaceLayout {
  const M = POLAROID;
  const kind = faceKind(item, assets);
  const L = base('polaroid', kind);
  const inner = width - 2 * M.matte;
  L.picTop = M.matte;
  L.picFit = kind === 'product' ? 'contain' : 'cover';
  const natural =
    kind === 'product'
      ? inner
      : Math.round(inner / clampAspect(pictureAspect(item, assets), 0.8, 1.25));
  const note = noteSnippet(item);
  L.title = note ?? titleOf(item);
  L.snippet = note ? { text: note, lines: 1 } : null;
  L.pic = box ? Math.max(40, box - M.matte - M.foot) : Math.max(natural, PIC_MIN);
  L.height = box ?? M.matte + L.pic + M.foot;
  // Inside the picture, 8 px from its edges, not on the matte's edge (V1a).
  L.bar = M.foot + CARD_BAR.inset;
  L.barBox.right = L.corner = M.matte + CARD_BAR.inset;
  return L;
}

function slowPolaroid(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  box?: number,
): FaceLayout {
  const S = SLOW;
  const L = base('slow_polaroid', faceKind(item, assets));
  const inner = width - 2 * S.matte;
  L.picTop = S.matte;
  const natural = Math.round(inner / clampAspect(pictureAspect(item, assets), 0.75, 1.34));
  const note = noteSnippet(item);
  L.title = note ?? titleOf(item);
  L.snippet = note ? { text: note, lines: lineCount(note, inner, CHAR.placardTitle, 2) } : null;
  L.titleLines = L.title ? (L.snippet?.lines ?? 1) : 0;
  L.foot = S.top + L.titleLines * S.line + (L.titleLines ? S.dateGap : 0) + S.date + S.bottom;
  L.pic = box ? Math.max(40, box - S.matte - L.foot) : Math.max(natural, PIC_MIN);
  L.height = box ?? S.matte + L.pic + L.foot;
  L.bar = L.foot + CARD_BAR.inset;
  L.barBox.right = L.corner = S.matte + CARD_BAR.inset;
  return L;
}

function postcard(item: Row, assets: Row[] | undefined, width: number, box?: number): FaceLayout {
  const P = POSTCARD;
  const L = base('postcard', faceKind(item, assets));
  const note = noteSnippet(item);
  L.title = note ?? titleOf(item) ?? siteName(item);
  L.snippet = note ? { text: note, lines: 0 } : null;
  L.meta = siteName(item) ?? typeLabel(item.type);
  const px = width / 2 - 2 * P.pad;
  L.titleLines = L.title ? lineCount(L.title, px, CHAR.postcard, P.maxLines) : 0;
  if (L.snippet) L.snippet.lines = L.titleLines;
  L.foot = 2 * P.pad + Math.max(L.titleLines * P.line, P.address);
  L.pic = box ? Math.max(40, box - L.foot) : Math.max(PIC_MIN, Math.round((width * 2) / 3));
  L.height = box ?? L.pic + L.foot;
  L.bar = L.foot + CARD_BAR.inset;
  return L;
}

function catalog(item: Row, width: number, face: FaceId, box?: number): FaceLayout {
  const L = base(face, faceKind(item));
  const c = catalogLayout(width);
  L.snippet = snippetOf(item, width - 20, 1);
  L.picTop = CATALOG.inset;
  L.pic = c.plate;
  L.picFit = 'contain';
  L.foot = CATALOG.caption + (c.nameLines - 1) * CATALOG.name + (L.snippet ? SNIPPET.line + 2 : 0);
  if (box) L.pic = Math.max(40, box - CATALOG.inset - L.foot);
  L.height = box ?? CATALOG.inset + L.pic + L.foot;
  return L;
}

function ticket(item: Row, width: number, box?: number): FaceLayout {
  const T = TICKET;
  const L = base('ticket', faceKind(item));
  const px = width - 2 * 14 - T.stub;
  L.title = titleOf(item) ?? t('card.untitled');
  L.titleLines = lineCount(L.title, px, CHAR.ticket, 2);
  L.snippet = snippetOf(item, px, 1);
  L.picTop = T.inset;
  L.picFit = 'contain';
  L.foot =
    T.perf +
    T.top +
    T.mono +
    T.gap +
    L.titleLines * T.title +
    T.bidGap +
    T.bid +
    (L.snippet ? T.gap + SNIPPET.line : 0) +
    T.bottom;
  L.pic = box
    ? Math.max(40, box - T.inset - L.foot)
    : Math.max(PIC_MIN, Math.round((width - 2 * T.inset) * 0.72));
  L.height = box ?? T.inset + L.pic + L.foot;
  // On the plate, 8 px from its edges: the stub's words stay clear (V1b).
  L.bar = L.foot + CARD_BAR.inset;
  L.barBox.right = L.corner = T.inset + CARD_BAR.inset;
  return L;
}

/** The website card (face `site`): one of seven looks from the page's picture, icon and kind. */
function site(item: Row, assets: Row[] | undefined, width: number, box?: number): FaceLayout {
  const L = base('site', faceKind(item, assets));
  // The screenshot cover's words run full bleed less their padding; the others sit in the inset.
  const shot = siteLook(item, assets) === 'screenshot';
  const px = shot ? width - 2 * SITE.shotPadX : width - 2 * SITE.inset - 8;
  L.snippet = snippetOf(item, px);
  const parts = siteParts(item, assets, width, box, L.snippet ? L.snippet.lines * SNIPPET.line : 0);
  L.site = parts;
  L.title = parts.title;
  L.titleLines = parts.titleLines;
  L.desc = parts.description;
  L.descLines = parts.descLines;
  L.picTop = parts.look === 'cover' || parts.look === 'screenshot' ? 0 : SITE.inset;
  L.pic = parts.panel;
  L.picFit = parts.look === 'screenshot' ? 'top' : 'cover';
  L.height = parts.height;
  // The bar and the corner controls sit inside the picture, 8 px from its edges (V1a): an inset
  // panel's controls 8 px inside its inset. On a cover the bar rides its foot, where the address
  // line steps aside for it, and the saved date waits: the cover's head row is there.
  const inset = parts.look === 'cover' || parts.look === 'screenshot' ? 0 : SITE.inset;
  L.bar =
    parts.look === 'cover' ? CARD_BAR.inset : parts.height - inset - parts.panel + CARD_BAR.inset;
  L.barBox.right = L.corner = inset + CARD_BAR.inset;
  L.savedDate = parts.look !== 'cover';
  L.flips = true;
  return L;
}

/**
 * A face by what the page is (WP-10.55): a reading card, a book, a poster or a recipe card. The
 * hover bar rides at a reading card's foot just above its words (the card keeps room for it under
 * the corner row, READING.above), and on the others' picture foot. A cell too small for that room
 * puts it at the foot, never up in the corner row (R-23; design review 2026-11-13).
 */
function kindFace(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  face: KindFaceId,
  box?: number,
): FaceLayout {
  const parts = roomyKind(kindParts(face, item, assets, width, box), box);
  const L = base(face, faceKind(item, assets));
  L.kindFace = parts;
  L.title = parts.title;
  L.titleLines = parts.titleLines;
  L.meta = parts.byline;
  L.snippet = parts.note;
  L.pic = parts.pic;
  L.picTop = face === 'book' ? 8 : 0;
  L.height = parts.height;
  L.bar =
    face === 'reading'
      ? parts.words + READING.above <= parts.height
        ? parts.words - READING.pad + READING.barGap
        : 8
      : face === 'recipe' && !parts.picture
        ? 8
        : parts.height - L.picTop - parts.pic + CARD_BAR.inset;
  // A book's stage is inset: its controls 8 px inside it (V1a).
  if (face === 'book') L.barBox.right = L.corner = BOOK_INSET + CARD_BAR.inset;
  L.flips = true;
  return L;
}

/** The book's stage inset (kind_layout.ts BOOK.inset). */
const BOOK_INSET = 8;

/**
 * A face by kind with room for the corner controls (V1a, round 3): a picture across the top at
 * least PIC_MIN tall, and a book's cover between the stage's top room (the select circle, the
 * saved date) and its foot room (the bar), so no control lies on the cover's edge. A box keeps
 * its height.
 */
function roomyKind(parts: KindParts, box?: number): KindParts {
  if (box) return parts;
  let pic = parts.pic;
  if (parts.face === 'book' && parts.cover)
    pic = Math.max(pic, TOP_ROOM + parts.cover.height + CARD_BAR.room);
  else if ((parts.face === 'poster' || parts.face === 'recipe') && parts.pic > 0)
    pic = Math.max(pic, PIC_MIN);
  return pic === parts.pic ? parts : { ...parts, pic, height: parts.height + pic - parts.pic };
}

/** A book cover's top in its stage: in the middle of what the controls' rooms leave. */
export function coverTop(parts: KindParts): number {
  const h = parts.cover?.height ?? 0;
  const free = parts.pic - TOP_ROOM - CARD_BAR.room - h;
  return free >= 0 ? TOP_ROOM + Math.round(free / 2) : Math.max(0, Math.round((parts.pic - h) / 2));
}

/** The face an item wears for these options, and its layout at `width`. */
export function faceLayout(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  opts: FaceOptions = {},
): FaceLayout {
  return placeControls(faceOf(item, assets, width, opts), width);
}

function faceOf(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  opts: FaceOptions,
): FaceLayout {
  const kind = faceKind(item, assets);
  const face = resolveFace(item, opts.face, assets);
  const fit = opts.fit ?? 'natural';
  const box = fit === 'natural' || !opts.box ? undefined : opts.box;
  const names = opts.names ?? true;
  const asked = isCaptionStyle(opts.caption) ? opts.caption : null;
  switch (face) {
    case 'site': {
      // A page that says what it is wears its kind's face (unless the `kind` switch is off).
      const byKind = kindFaceOf(item);
      return byKind ? kindFace(item, assets, width, byKind, box) : site(item, assets, width, box);
    }
    case 'notepad':
      return notepad(item, width, box);
    case 'journal':
      return journal(item, width, box);
    case 'sticky':
      return sticky(item, width, box);
    case 'editorial':
      return kind === 'product' ? editorialProduct(item, width, box) : editorial(item, width, box);
    case 'catalog':
    case 'countdown':
      return catalog(item, width, face, box);
    case 'ticket':
      return ticket(item, width, box);
    case 'polaroid':
      return polaroid(item, assets, width, box);
    case 'slow_polaroid':
      return slowPolaroid(item, assets, width, box);
    case 'postcard':
      return postcard(item, assets, width, box);
    case 'placard':
      // A page with a picture is its picture over a placard caption; any other placard is words.
      if (kind === 'link' && (pictureOf(item, assets) || logoOf(item, assets)))
        return picture(item, assets, width, 'placard', asked ?? 'placard', names, fit, box);
      return placard(item, assets, width, box);
    case 'glass':
      if (kind === 'link' && !pictureOf(item, assets) && !logoOf(item, assets))
        return placard(item, assets, width, box);
      return picture(item, assets, width, 'glass', asked ?? defaultCaption(face), names, fit, box);
    default:
      return picture(item, assets, width, face, asked ?? defaultCaption(face), names, fit, box);
  }
}

/** Width over height of the card's picture, for a layout that sizes by aspect (Justified). */
export function cardAspect(item: Row, assets: Row[] | undefined): number {
  const kind = faceKind(item, assets);
  const byKind = kind === 'link' ? kindFaceOf(item) : null;
  if (byKind) return 300 / roomyKind(kindParts(byKind, item, assets, 300)).height;
  if (kind === 'image') return clampAspect(pictureAspect(item, assets));
  if (kind === 'link') return pictureOf(item, assets) || logoOf(item, assets) ? 1.6 : 1;
  return 1;
}

// -- The corner controls' boxes (V1a, V1b; round 3) -------------------------------------------

/**
 * Where a face's controls sit, once its parts are known: the box they sit in (a catalog card's
 * plate, else the card), the bar's box with as many buttons as fit 8 px clear of its zone's
 * sides, and `bar` (its foot) kept for the sync badge.
 */
function placeControls(L: FaceLayout, width: number): FaceLayout {
  const plate = L.face === 'catalog' || L.face === 'countdown';
  L.controls = plate
    ? { x: CATALOG.inset, y: CATALOG.inset, w: width - 2 * CATALOG.inset, h: L.pic }
    : { x: 0, y: 0, w: width, h: L.height };
  if (plate) {
    L.bar = CARD_BAR.inset;
    L.barBox.right = L.corner = CARD_BAR.inset;
  }
  // As many buttons as fit its zone with 8 px either side: the zone is as inset as the bar.
  const room = L.controls.w - 2 * L.barBox.right;
  const fit = Math.floor(
    (room - 2 * CARD_BAR.pad + CARD_BAR.gap) / (CARD_BAR.button + CARD_BAR.gap),
  );
  L.barBox.buttons = Math.max(2, Math.min(CARD_BAR.buttons, fit));
  L.barBox.width = barWidth(L.barBox.buttons);
  L.barBox.bottom = L.bar;
  return L;
}

/** What a card's controls keep clear of, and where they are, px in the card (vitest:bar_room). */
export interface CardBoxes {
  frame: Rect;
  /** Pictures: a control sits fully inside one, 8 px from its edges, or clear of it. */
  pictures: Rect[];
  /** Words: the bar never meets them. */
  words: Rect[];
  bar: Rect;
  select: Rect;
  /** The corner row's first mark, and the saved date after it (null where it never shows). */
  corner: Rect;
  saved: Rect | null;
}

export function cardBoxes(L: FaceLayout, width: number): CardBoxes {
  const C = L.controls;
  const b = L.barBox;
  const c = L.corner;
  const bar = {
    x: C.x + C.w - b.right - b.width,
    y: C.y + C.h - b.bottom - b.height,
    w: b.width,
    h: b.height,
  };
  const select = {
    x: C.x + C.w - c - CORNER.select,
    y: C.y + c,
    w: CORNER.select,
    h: CORNER.select,
  };
  const corner = { x: C.x + c, y: C.y + c, w: CORNER.row, h: CORNER.row };
  const room = Math.max(0, C.w - 2 * c - CORNER.select - 8);
  const saved =
    L.savedDate && !datesItself(L)
      ? { x: C.x + c, y: C.y + c, w: Math.min(CORNER.savedDate, room), h: CORNER.row }
      : null;
  return {
    frame: { x: 0, y: 0, w: width, h: L.height },
    ...zones(L, width),
    bar,
    select,
    corner,
    saved,
  };
}

/** A face's pictures and words, as its component draws them (px in the card). */
function zones(L: FaceLayout, width: number): { pictures: Rect[]; words: Rect[] } {
  const W = width;
  const H = L.height;
  const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
  const pictures: Rect[] = [];
  const words: Rect[] = [];
  const under = (pic: number, top = 0, side = 0) => {
    pictures.push(rect(side, top, W - 2 * side, pic));
    if (L.foot > 0) words.push(rect(0, top + pic, W, H - top - pic));
  };
  switch (L.face) {
    case 'site': {
      const p = L.site!;
      const i = SITE.inset;
      if (p.look === 'cover') {
        // The head row, the title and description; the address line hides under the bar.
        words.push(
          rect(
            SITE.coverPad,
            SITE.coverPad,
            W - 2 * SITE.coverPad,
            H - 2 * SITE.coverPad - p.coverFoot,
          ),
        );
      } else if (p.look === 'screenshot') {
        pictures.push(rect(0, 0, W, p.panel));
        words.push(rect(0, p.panel, W, H - p.panel));
      } else {
        const panel = rect(i, i, W - 2 * i, p.panel);
        pictures.push(panel);
        words.push(rect(i, i + p.panel, W - 2 * i, H - i - p.panel));
        const f = siteFloat(p, W);
        if (f) pictures.push(f);
      }
      break;
    }
    case 'reading':
    case 'book':
    case 'poster':
    case 'recipe': {
      const k = L.kindFace!;
      if (L.face === 'reading') {
        // The words' block is padded: its lines start READING.pad in.
        pictures.push(rect(0, 0, W, H));
        words.push(
          rect(
            READING.pad,
            H - k.words + READING.pad,
            W - 2 * READING.pad,
            k.words - 2 * READING.pad,
          ),
        );
      } else if (L.face === 'book') {
        pictures.push(rect(BOOK_INSET, BOOK_INSET, W - 2 * BOOK_INSET, k.pic));
        if (k.cover)
          pictures.push(
            rect((W - k.cover.width) / 2, BOOK_INSET + coverTop(k), k.cover.width, k.cover.height),
          );
        words.push(
          rect(BOOK_INSET, BOOK_INSET + k.pic, W - 2 * BOOK_INSET, H - BOOK_INSET - k.pic),
        );
      } else if (k.pic > 0) {
        pictures.push(rect(0, 0, W, k.pic));
        words.push(rect(0, k.pic, W, H - k.pic));
      } else words.push(rect(0, 0, W, H - CARD_BAR.room));
      break;
    }
    case 'notepad':
      words.push(
        rect(NOTEPAD.padX, NOTEPAD.top, W - 2 * NOTEPAD.padX, H - NOTEPAD.top - CARD_BAR.room),
      );
      break;
    case 'journal':
      words.push(rect(0, 0, W, H - CARD_BAR.room));
      break;
    case 'sticky':
      words.push(
        rect(
          STICKY.side,
          STICKY.above,
          W - 2 * STICKY.side,
          H - STICKY.above - STICKY_FOOT - STICKY.below,
        ),
      );
      break;
    case 'editorial':
      if (L.pic) under(L.pic);
      else
        words.push(
          rect(
            EDITORIAL.pad,
            EDITORIAL.pad,
            W - 2 * EDITORIAL.pad,
            H - EDITORIAL.pad - CARD_BAR.room,
          ),
        );
      break;
    case 'catalog':
    case 'countdown':
      under(L.pic, CATALOG.inset, CATALOG.inset);
      break;
    case 'ticket':
      under(L.pic, TICKET.inset, TICKET.inset);
      break;
    case 'polaroid':
      under(L.pic, POLAROID.matte, POLAROID.matte);
      break;
    case 'slow_polaroid':
      under(L.pic, SLOW.matte, SLOW.matte);
      break;
    case 'postcard':
      under(L.pic);
      break;
    default:
      if (L.caption === 'glass' || L.caption === 'sticky') {
        pictures.push(rect(0, 0, W, H));
        if (L.caption === 'glass' && L.foot)
          words.push(rect(GLASS.inset, H - GLASS.inset - L.foot, W - 2 * GLASS.inset, L.foot));
        if (L.caption === 'sticky' && L.sticky)
          words.push(rect(W - 8 - L.sticky, 36, L.sticky, L.sticky));
      } else if (L.pic) under(L.pic);
      else
        words.push(
          rect(PLACARD.padX, PLACARD.top, W - 2 * PLACARD.padX, H - PLACARD.top - CARD_BAR.room),
        );
  }
  return { pictures, words };
}

/** A site card's floating picture in its panel (poster, avatar) or its icon tile (tile), px. */
export function siteFloat(p: SiteParts, width: number): Rect | null {
  const i = SITE.inset;
  const inner = width - 2 * i;
  const box =
    p.float ?? (p.look === 'tile' ? { width: SITE.tileIcon, height: SITE.tileIcon } : null);
  if (!box) return null;
  return { x: i + (inner - box.width) / 2, y: i + p.floatTop, w: box.width, h: box.height };
}
