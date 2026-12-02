// Faces by what a page is (WP-10.55; the user, 2026-11-13: "card saved things is good. make it able
// to adapt aspect ratios, im not sure how I feel about tall ones so that may change but lets try it
// as is"). A saved page that says what it is (items.source_kind, from its JSON-LD or og:type, or
// the model's guess, or the user's choice) wears that kind's face in place of the website card:
//   reading  an article: its picture full bleed at its own shape (READING_RATIO), a soft scrim,
//            the kicker "site · section", the title, "By author · N min read" and an arrow;
//   book     a book: its cover standing on a stage with a spine shadow, or a typeset cover;
//   poster   a film or a video: a poster crop (a wide picture is a still), title and year;
//   recipe   a recipe: its picture over an index card, "N min · M ingredients · yield"; with no
//            picture, the reading card's kicker "site · N min" and arrow lead the card.
// Pure, like layout.ts and site_layout.ts: every part and height is known before an image loads.
// The AI switch `kind` off (Settings, AI and automation) puts every page back on its website card;
// nothing stored changes (the library marks its rows, core/ai_features.ts withoutKindFaces).
import type { Row } from '@saver/extension/sync/merge';
import { kindFacesOff } from '@/core/ai_features';
import { textureLayers, type Texture } from '@/core/page/style';
import { t } from '@/messages/t';
import { aspect, chosenAsset, VERSION_ROLES } from '@/ui/library/media';
import { faceKind } from './ids';
import { lineCount, noteSnippet } from './text';
import { factsOf, palette, readMinutes, siteParts, whole, type Palette } from './site_layout';

export type KindFaceId = 'reading' | 'book' | 'poster' | 'recipe';
export const KIND_FACES: readonly KindFaceId[] = ['reading', 'book', 'poster', 'recipe'];

/**
 * The shapes a reading card may take, width over height: its picture's own, held between 4:5
 * (tall) and 2:1 (wide). Tall pictures are allowed for now; the user may narrow this later, here.
 */
export const READING_RATIO = { min: 4 / 5, max: 2 } as const;

/** The hover bar's height (layout.ts CARD_BAR), which a face keeps clear above its words. */
const BAR = 34;
/** The room a card of words keeps at its foot for the hover bar (layout.ts CARD_BAR.room). */
const BAR_ROOM = 42;
/** The corner row at a card's top (Card.tsx): 8 px in, then the 24 px select circle. */
const CORNER = 8 + 24;
/** A note snippet's line (layout.ts SNIPPET). */
const NOTE_LINE = 18;
/** The note snippet's type (text.ts CHAR.note) and pen room (text.ts PEN). */
const NOTE_CHAR = 6.5;
const NOTE_PEN = 18;

/** The reading card's inner padding, and the gap between the hover bar and its first line. */
const READING_PAD = 16;
const READING_BAR_GAP = 6;

/** A reading card's spacing, in px (Kind.tsx draws exactly these). */
export const READING = {
  pad: READING_PAD,
  /** The hover bar's foot sits this far over the words' first line (into their top padding). */
  barGap: READING_BAR_GAP,
  /**
   * Room the card keeps over its words: the bar (barGap over the first line, so it overlaps the
   * words' top padding), a gap, then the corner row at the top. The bar rides at the card's foot
   * just above the words, as on the other faces, and never comes up into the select circle or
   * the saved date (R-21, R-23; design review 2026-11-13).
   */
  above: READING_BAR_GAP - READING_PAD + BAR + 6 + CORNER,
  kicker: 16,
  kickerGap: 6,
  /** Newsreader 20 px medium on 24 px lines, about 9.6 px a character. */
  line: 24,
  char: 9.6,
  maxLines: 3,
  /** Without a picture the title has room for one more line. */
  plainLines: 4,
  bylineGap: 9,
  byline: 16,
  /** The arrow's room at the right of the byline. */
  arrow: 26,
  noteGap: 8,
  /** Without a picture: the card's shape, width over height. */
  plainRatio: 6 / 5,
} as const;

/** A book: an inset stage holding the cover, then the title and author. */
export const BOOK = {
  inset: 8,
  stagePad: 20,
  /** The cover's width as a share of the stage. */
  coverShare: 0.5,
  coverMax: 190,
  /** Newsreader 16 px medium on 20 px lines. */
  textTop: 12,
  line: 20,
  char: 8.2,
  maxLines: 2,
  author: 17,
  bottom: 14,
  noteGap: 6,
} as const;

/** A poster or a still, then the title and "year · site". */
export const POSTER = {
  /** Height over width: a one-sheet's 2:3, a typeset poster's 5:4 and a still's 9:16. */
  poster: 3 / 2,
  plain: 5 / 4,
  still: 9 / 16,
  pad: 12,
  /** Newsreader 16 px medium on 20 px lines, as the book's title. */
  line: 20,
  char: 8.2,
  maxLines: 2,
  gap: 3,
  meta: 16,
  noteGap: 6,
} as const;

/**
 * A recipe: its picture, then an index card (title, a red rule, the facts line). Without a
 * picture the card leads with the reading card's kicker ("site · 45 min") and arrow, and keeps
 * the hover bar's room at its foot unruled.
 */
export const RECIPE = {
  /** The picture's shape, width over height. */
  min: 1.1,
  max: 1.8,
  pad: 14,
  /** Newsreader 17 px medium on 22 px lines. */
  line: 22,
  char: 8.8,
  maxLines: 2,
  /** The red header rule under the title; the facts then sit on the blue rules, 22 px apart. */
  ruleGap: 6,
  rule: 2,
  metaGap: 0,
  metaLine: 22,
  metaChar: 6.7,
  metaMax: 2,
  /** Without a picture: the kicker line (READING's) over the title, and the bar's room below. */
  kicker: 16,
  kickerGap: 8,
  room: BAR_ROOM,
  noteGap: 6,
} as const;

/** The background patterns a page without a picture may wear (core/page/style.ts TEXTURES). */
const PATTERNS: readonly Texture[] = ['dots', 'diagonal', 'graph', 'lines', 'reverse', 'grain'];

export interface KindParts {
  face: KindFaceId;
  /** The picture (never a page screenshot or the icon), or null for a typeset face. */
  picture: Row | null;
  /** The card's width over height (reading) or the picture's (book cover, poster, recipe). */
  ratio: number;
  site: string;
  /** "site · section" (reading), "site · 45 min" (a recipe without a picture), or null. */
  kicker: string | null;
  title: string;
  titleLines: number;
  /** "By author · N min read" (reading), the author (book), "year · site" (poster), facts (recipe). */
  byline: string | null;
  bylineLines: number;
  author: string | null;
  year: number | null;
  /** A poster's picture is a wide still (a video): a play mark, a 16:9 crop. */
  still: boolean;
  /** The note snippet and its lines, or null. */
  note: { text: string; lines: number } | null;
  palette: Palette;
  /** The pattern behind a typeset face, light or dark ink for its ground. */
  pattern: Texture;
  /** The picture's box (reading: the whole card; book: the stage) and the cover inside it. */
  pic: number;
  cover: { width: number; height: number } | null;
  /** The words' block under or over the picture, in px. */
  words: number;
  height: number;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The face a page wears by its kind, or null for its website card. */
export function kindFaceOf(item: Row): KindFaceId | null {
  if (faceKind(item) !== 'link' || kindFacesOff(item)) return null;
  switch (text(item.source_kind)) {
    case 'article':
      return 'reading';
    case 'book':
      return 'book';
    case 'movie':
    case 'video':
      return 'poster';
    case 'recipe':
      return 'recipe';
    case null:
      return item.type === 'article' ? 'reading' : null;
    default:
      // A product or an album keeps its website card.
      return null;
  }
}

/** A ratio held to its range (a missing one is `fallback`). */
export function clampRatio(r: number | null, min: number, max: number, fallback: number): number {
  return Math.min(max, Math.max(min, r ?? fallback));
}

/** A reading card's shape for its picture: the picture's own, within READING_RATIO. */
export const readingRatio = (picture: Row | null) =>
  picture
    ? clampRatio(aspect(picture), READING_RATIO.min, READING_RATIO.max, 1.6)
    : READING.plainRatio;

const pictured = (a: Row) =>
  a.state === 'uploaded' &&
  a.deleted_at == null &&
  typeof a.mime === 'string' &&
  a.mime.startsWith('image/');
const area = (a: Row) => (Number(a.width) || 0) * (Number(a.height) || 0);

/**
 * The picture a kind face shows: the page's preview image, else its thumbnail, cover or largest
 * article image. A page screenshot is the website itself, not its picture, and the icon is a mark.
 */
export function kindPicture(item: Row, assets: Row[] | undefined): Row | null {
  // A chosen image version shows here too (ADR-0021 §1); no fallback shows one.
  const chosen = chosenAsset(item, assets);
  if (chosen) return chosen;
  const list = (assets ?? []).filter(
    (a) =>
      pictured(a) &&
      a.role !== 'icon' &&
      a.role !== 'screenshot' &&
      !VERSION_ROLES.has(a.role as string),
  );
  const largest = list
    .filter((a) => a.role === 'article_image')
    .reduce<Row | null>((best, a) => (best && area(best) >= area(a) ? best : a), null);
  return (
    list.find((a) => a.role === 'preview') ??
    list.find((a) => a.role === 'thumbnail') ??
    list.find((a) => a.id === item.cover_asset_id) ??
    largest ??
    list.find((a) => a.role === 'original' || a.role === 'polished') ??
    null
  );
}

// The page's facts and its minutes to read live in site_layout: the website card shows them too.
export { readMinutes };

/** The year a film, a book or a video came out: the page's, else its publication date's. */
export function yearOf(item: Row): number | null {
  const year = whole(factsOf(item).year);
  if (year) return year;
  const at = Date.parse(String(item.source_published_at ?? ''));
  return Number.isFinite(at) ? new Date(at).getUTCFullYear() : null;
}

/** Two parts joined as the faces join them ("site · section"); either alone, or null. */
export function pair(a: string | null, b: string | null): string | null {
  return a && b ? t('face.kind.pair', { a, b }) : (a ?? b);
}

const join = (parts: (string | null)[]) =>
  parts.filter((p): p is string => !!p).reduce<string | null>((out, p) => pair(out, p), null);

/** "By Ada Lovelace · 9 min read", each part only when known. */
export function bylineOf(item: Row, author: string | null): string | null {
  const minutes = readMinutes(item);
  return join([
    author ? t('face.kind.by', { author }) : null,
    minutes ? t('face.kind.readMinutes', { count: minutes }) : null,
  ]);
}

/** "45 min · 9 ingredients · 4 servings", each part only when known. */
export function recipeLine(item: Row): string | null {
  const f = factsOf(item);
  const minutes = whole(f.minutes);
  const ingredients = whole(f.ingredients);
  return join([
    minutes ? t('face.kind.minutes', { count: minutes }) : null,
    ingredients ? t('face.kind.ingredients', { count: ingredients }) : null,
    text(f.yield),
  ]);
}

/** A recipe's facts after its time: "9 ingredients · 4 servings", or null. */
export function recipeRest(item: Row): string | null {
  const f = factsOf(item);
  const ingredients = whole(f.ingredients);
  return join([
    ingredients ? t('face.kind.ingredients', { count: ingredients }) : null,
    text(f.yield),
  ]);
}

/** A steady pattern for a site, so its typeset cards agree. */
export function patternOf(key: string): Texture {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PATTERNS[h % PATTERNS.length];
}

/** The pattern's CSS layer for a ground: dark ink on a light one, light on a dark one. */
export function patternLayer(pattern: Texture, ink: Palette['ink']) {
  return textureLayers(pattern, ink === 'light')?.base ?? null;
}

function noteOf(item: Row, px: number, max = 2): KindParts['note'] {
  const snippet = noteSnippet(item);
  return snippet
    ? { text: snippet, lines: lineCount(snippet, px, NOTE_CHAR, max, NOTE_PEN) }
    : null;
}

const noteHeight = (note: KindParts['note'], gap: number) =>
  note ? gap + note.lines * NOTE_LINE : 0;

/**
 * In a box (a grid cell, a justified row), the words give up parts, each step as far as it goes in
 * order, until `fits`: the rendered parts then add up to the box, never clipped mid-line.
 */
function shed(fits: () => boolean, steps: (() => boolean)[]) {
  for (const step of steps) while (!fits() && step()) continue;
}

/** The least room a picture keeps in a box: a book's stage, a poster's or a recipe's picture. */
export const MIN_PICTURE = { stage: 60, cover: 36, picture: 40 } as const;

/** The parts every kind face shares: the site's name, the clean title, the author, its colors. */
function common(item: Row, assets: Row[] | undefined, width: number) {
  const s = siteParts(item, assets, width);
  return {
    site: s.site,
    title: s.title || t('card.untitled'),
    author: s.author,
    palette: palette(item),
    pattern: patternOf(s.hostLabel ?? s.site),
    picture: kindPicture(item, assets),
  };
}

function reading(item: Row, assets: Row[] | undefined, width: number, box?: number): KindParts {
  const R = READING;
  const c = common(item, assets, width);
  const section = text(item.source_section);
  const kicker = pair(c.site || null, section);
  const byline = bylineOf(item, c.author);
  const px = width - 2 * R.pad;
  const ratio = readingRatio(c.picture);
  let titleLines = lineCount(c.title, px, R.char, c.picture ? R.maxLines : R.plainLines);
  let note = noteOf(item, px);
  let shownKicker = kicker;
  const words = () =>
    R.pad +
    (shownKicker ? R.kicker + R.kickerGap : 0) +
    titleLines * R.line +
    (byline ? R.bylineGap + R.byline : 0) +
    noteHeight(note, R.noteGap) +
    R.pad;
  let height: number;
  if (box) {
    // A grid cell or a justified row: the words give up lines until they fit with the bar's room.
    while (words() + R.above > box && titleLines > 1) titleLines -= 1;
    if (words() + R.above > box) note = null;
    if (words() + R.above > box) shownKicker = null;
    height = box;
  } else {
    height = Math.max(Math.round(width / ratio), words() + R.above);
  }
  return {
    face: 'reading',
    ...c,
    ratio,
    kicker: shownKicker,
    titleLines,
    byline,
    bylineLines: byline ? 1 : 0,
    year: null,
    still: false,
    note,
    pic: height,
    cover: null,
    words: words(),
    height,
  };
}

function book(item: Row, assets: Row[] | undefined, width: number, box?: number): KindParts {
  const B = BOOK;
  const c = common(item, assets, width);
  const inner = Math.max(40, width - 2 * B.inset);
  const ratio = c.picture ? clampRatio(aspect(c.picture), 0.58, 0.85, 2 / 3) : 2 / 3;
  let titleLines = lineCount(c.title, inner - 8, B.char, B.maxLines);
  let byline = c.author ?? (c.site || null);
  let note = noteOf(item, inner - 8);
  const wordsNow = () =>
    B.textTop +
    titleLines * B.line +
    (byline ? B.author : 0) +
    noteHeight(note, B.noteGap) +
    B.bottom;
  let coverW = Math.min(B.coverMax, Math.round(inner * B.coverShare));
  let coverH = Math.round(coverW / ratio);
  let stage = coverH + 2 * B.stagePad;
  if (box) {
    shed(
      () => B.inset + MIN_PICTURE.stage + wordsNow() <= box,
      [
        () => {
          if (!note) return false;
          note = null;
          return true;
        },
        () => titleLines > 1 && Boolean((titleLines -= 1)),
        // A very small cell: the cover and the title alone.
        () => {
          if (!byline) return false;
          byline = null;
          return true;
        },
      ],
    );
  }
  const words = wordsNow();
  if (box) {
    stage = Math.max(MIN_PICTURE.stage, box - B.inset - words);
    coverH = Math.max(
      MIN_PICTURE.cover,
      Math.min(coverH, stage - 2 * Math.min(B.stagePad, stage * 0.12)),
    );
    coverW = Math.min(Math.round(inner * 0.8), Math.round(coverH * ratio));
  }
  return {
    face: 'book',
    ...c,
    ratio,
    kicker: null,
    titleLines,
    byline,
    bylineLines: byline ? 1 : 0,
    year: yearOf(item),
    still: false,
    note,
    pic: stage,
    cover: { width: coverW, height: coverH },
    words,
    height: box ?? B.inset + stage + words,
  };
}

function poster(item: Row, assets: Row[] | undefined, width: number, box?: number): KindParts {
  const P = POSTER;
  const c = common(item, assets, width);
  const ar = c.picture ? aspect(c.picture) : null;
  const still = !!c.picture && (ar ?? 0) >= 1.2;
  const year = yearOf(item);
  const byline = pair(year ? String(year) : null, c.site || null);
  const px = width - 2 * P.pad;
  let titleLines = lineCount(c.title, px, P.char, P.maxLines);
  let note = noteOf(item, px, 1);
  const wordsNow = () =>
    P.pad +
    titleLines * P.line +
    (byline ? P.gap + P.meta : 0) +
    noteHeight(note, P.noteGap) +
    P.pad;
  if (box) {
    shed(
      () => MIN_PICTURE.picture + wordsNow() <= box,
      [
        () => {
          if (!note) return false;
          note = null;
          return true;
        },
        () => titleLines > 1 && Boolean((titleLines -= 1)),
      ],
    );
  }
  const words = wordsNow();
  const natural = Math.round(width * (still ? P.still : c.picture ? P.poster : P.plain));
  const pic = box ? Math.max(MIN_PICTURE.picture, box - words) : natural;
  return {
    face: 'poster',
    ...c,
    ratio: width / pic,
    kicker: null,
    titleLines,
    byline,
    bylineLines: byline ? 1 : 0,
    year,
    still,
    note,
    pic,
    cover: null,
    words,
    height: box ?? pic + words,
  };
}

function recipe(item: Row, assets: Row[] | undefined, width: number, box?: number): KindParts {
  const R = RECIPE;
  const c = common(item, assets, width);
  const px = width - 2 * R.pad;
  let titleLines = lineCount(c.title, px, R.char, R.maxLines);
  // Without a picture the kicker carries the site and the time, so the facts say the rest.
  const minutes = whole(factsOf(item).minutes);
  let kicker = c.picture
    ? null
    : pair(c.site || null, minutes ? t('face.kind.minutes', { count: minutes }) : null);
  const byline = c.picture
    ? (recipeLine(item) ?? (c.site || null))
    : kicker
      ? recipeRest(item)
      : recipeLine(item);
  let bylineLines = byline ? lineCount(byline, px, R.metaChar, R.metaMax) : 0;
  let note = noteOf(item, px, 1);
  const ratio = c.picture ? clampRatio(aspect(c.picture), R.min, R.max, 4 / 3) : 0;
  const wordsNow = () =>
    R.pad +
    (kicker ? R.kicker + R.kickerGap : 0) +
    titleLines * R.line +
    R.ruleGap +
    R.rule +
    (bylineLines ? R.metaGap + bylineLines * R.metaLine : 0) +
    noteHeight(note, R.noteGap) +
    (c.picture ? R.pad : R.room);
  if (box) {
    shed(
      () => (c.picture ? MIN_PICTURE.picture : 0) + wordsNow() <= box,
      [
        () => {
          if (!note) return false;
          note = null;
          return true;
        },
        () => titleLines > 1 && Boolean((titleLines -= 1)),
        () => bylineLines > 1 && Boolean((bylineLines -= 1)),
        () => {
          if (!kicker) return false;
          kicker = null;
          return true;
        },
      ],
    );
  }
  const words = wordsNow();
  const natural = c.picture ? Math.round(width / ratio) : 0;
  const pic = c.picture ? (box ? Math.max(MIN_PICTURE.picture, box - words) : natural) : 0;
  return {
    face: 'recipe',
    ...c,
    ratio,
    kicker,
    titleLines,
    byline,
    bylineLines,
    author: c.author,
    year: null,
    still: false,
    note,
    pic,
    cover: null,
    words: box && !c.picture ? box : words,
    height: box ?? pic + words,
  };
}

/** A kind face's parts and height for a width; `box` (a grid cell, a justified row) fits it. */
export function kindParts(
  face: KindFaceId,
  item: Row,
  assets: Row[] | undefined,
  width: number,
  box?: number,
): KindParts {
  switch (face) {
    case 'reading':
      return reading(item, assets, width, box);
    case 'book':
      return book(item, assets, width, box);
    case 'poster':
      return poster(item, assets, width, box);
    default:
      return recipe(item, assets, width, box);
  }
}
