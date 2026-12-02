// Where the cards of one container of a collection page sit (WP-10.15, ADR-0013 §3): the one
// geometry ItemField draws and the page's arrow keys move through (nav.ts), so the two cannot
// drift. Boxes come from core/page/layouts.ts, or, for "Everything else" in masonry, from the
// library's own masonry and card heights, so it looks as the library does. A product or lot is a
// catalog tile: its box is square, as its plate is, and a row with captions keeps room for its
// two lines (Brand · Category, then the name and price) under every picture, and for a second
// line of name when its tiles are narrow (a phone), as the library's catalog card does.
import type { Row } from '@saver/extension/sync/merge';
import {
  layoutRow,
  shortColumns,
  type Box,
  type RowAspect,
  type RowGeometry,
  type RowLayout,
} from '@/core/page/layouts';
import { CATALOG, cardHeight, cardKind, type CardFaceOptions } from '@/ui/library/Card';
import { masonry } from '@/ui/library/layout';
import { aspect, cardAsset, isListing } from '@/ui/library/media';
import {
  CATALOG_TILE_CAPTION,
  CATALOG_TILE_CAPTION_TWO,
  TILE_CAPTION,
  tilePaperFrame,
} from './Tile';

export interface FieldLook {
  layout: RowLayout;
  /** 0-4. */
  size: number;
  aspect: RowAspect;
  captions: boolean;
  /** Masonry draws the library's own cards (with their captions), as "Everything else" does. */
  libraryCards?: boolean;
}

/** The size step layouts.ts uses for `size`. */
const sizeStep = (size: number) =>
  Math.min(4, Math.max(0, Math.round(Number.isFinite(size) ? size : 2)));

/** Masonry card widths per size step, in px (as layouts.ts). */
const MASONRY_WIDTHS = [150, 190, 236, 300, 380];
const MASONRY_GAP = 18;

/** Layouts that lay a caption out under their tiles when the row asks for captions. */
export const CAPTIONED: ReadonlySet<RowLayout> = new Set([
  'row',
  'rows2',
  'grid',
  'film',
  'masonry',
]);

/** Whether the tiles show a caption: under the tile, or on the image in a bento. */
export function showsCaptions(look: FieldLook): boolean {
  return look.captions && (CAPTIONED.has(look.layout) || look.layout === 'bento');
}

/** Whether the container draws the library's own cards (masonry of "Everything else"). */
export function drawsLibraryCards(look: FieldLook): boolean {
  return look.layout === 'masonry' && look.libraryCards === true;
}

/**
 * Whether the row sizes a note's or quote's tile to its words (tilePaperFrame, phase-9 Q3): a
 * natural masonry row of tiles. Its tile is then short when its words are few, not when it has no
 * room for them (Tile.tsx `fitted`).
 */
export function fitsPaperToWords(look: FieldLook): boolean {
  return look.layout === 'masonry' && look.aspect === 'natural' && !drawsLibraryCards(look);
}

/** The look "Everything else" has at `layout` and `size` (RestSection draws it so). */
export function restLook(layout: RowLayout, size: number): FieldLook {
  return { layout, size, aspect: 'natural', captions: true, libraryCards: true };
}

/** The boxes of a container's items at `width`; `open` is an opened stack. */
export function fieldGeometry(
  items: readonly Row[],
  look: FieldLook,
  width: number,
  assets: ReadonlyMap<string, Row[]>,
  open = false,
  /** The face the page chose for an item's kind (R-47), for library cards. */
  faces?: (item: Row) => CardFaceOptions | undefined,
): RowGeometry {
  const { layout } = look;
  if (drawsLibraryCards(look)) {
    const heightOf = (i: number, w: number) =>
      cardHeight(items[i], assets.get(items[i].id), w, faces?.(items[i]));
    const m = masonry(
      items.length,
      heightOf,
      width,
      width < 520 ? Math.min(MASONRY_WIDTHS[look.size], 160) : MASONRY_WIDTHS[look.size],
      MASONRY_GAP,
    );
    // Fewer cards than columns share the row in wider columns (round 2, layouts.ts
    // shortColumns): a note's card lays its words out again; pictures share one height (Card
    // fits its face to the box); a lone picture is a feature card, words beside it.
    const short = shortColumns(
      items.map((item, i) => {
        const kind = cardKind(item);
        return {
          id: item.id,
          media: (w: number) => heightOf(i, w),
          kind: kind === 'paper' ? 'words' : kind === 'listing' ? 'plate' : 'picture',
          // A photo alone: ItemField draws its picture without the card's words (they are
          // beside it, said once), at the picture's own shape. A card that is mostly words (a
          // page's, a link's) stays a card.
          feature: kind === 'image',
          own: kind === 'image' ? aspect(cardAsset(item, assets.get(item.id))) : null,
        };
      }),
      { ...m, width, gap: MASONRY_GAP, caption: 0, keep: false },
    );
    if (short) return short;
    return {
      boxes: m.placed.map((p): Box => ({
        id: items[p.index].id,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        mh: p.h,
      })),
      width,
      height: Math.max(0, m.height - MASONRY_GAP),
      scrolls: false,
    };
  }
  const listings = items.some(isListing);
  const captioned = look.captions && CAPTIONED.has(layout);
  const gap = layout === 'film' ? 10 : 14;
  // A note or quote in a natural masonry row is as tall as the words its tile shows at the
  // column's width (phase-9 Q3), not a picture's default square: its proportion is that width
  // over it. A caption under the tile carries the title, so the tile shows no heading then. In a
  // row with products and captions it is a card (Tile.tsx CardTile) whose words sit on a plate
  // inset on both sides and at the top, without a heading: the plate is sized to them (phase-10 R2).
  const column = fitsPaperToWords(look)
    ? masonry(0, () => 0, Math.max(1, Math.floor(width)), MASONRY_WIDTHS[sizeStep(look.size)], gap)
        .cardWidth
    : 0;
  const paperFrame = (i: Row, w: number) =>
    captioned && listings
      ? tilePaperFrame(i, w - 2 * CATALOG.inset, false) + CATALOG.inset
      : tilePaperFrame(i, w, !captioned);
  const rowItems = items.map((i) => {
    const words = column > 0 && cardKind(i) === 'paper';
    return {
      id: i.id,
      // A catalog tile's plate holds its picture contained: a short row widens it last.
      fixed: isListing(i),
      aspect: isListing(i)
        ? 1
        : words
          ? column / paperFrame(i, column)
          : aspect(cardAsset(i, assets.get(i.id))),
      // A short masonry line that widens it lays its words out again (layouts.ts shortColumns).
      heightAt: words ? (w: number) => paperFrame(i, w) : undefined,
    };
  });
  const lay = (caption: number) =>
    layoutRow(layout, rowItems, {
      width,
      size: look.size,
      aspect: look.aspect,
      caption,
      gap,
      open: layout === 'stack' && open,
    });
  if (!captioned) return lay(0);
  if (!listings) return lay(TILE_CAPTION);
  const g = lay(CATALOG_TILE_CAPTION);
  // A tile narrower than a catalog card's two-line width (a phone) gives the name a second line,
  // as the library's card does (phase-8 Q4). The caption is the row's, so every tile of the row
  // gets it and their bottoms still line up; it adds height only, so the widths stay.
  return g.boxes.some((b) => b.w < CATALOG.twoLinesBelow) ? lay(CATALOG_TILE_CAPTION_TWO) : g;
}
