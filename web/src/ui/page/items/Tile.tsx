// An item in a row of a collection page (WP-10.15, ADR-0013 §3 and §4): a uniform rounded tile in
// the row's box, as Bleep shows a room ("uniform rounded tiles"), living like every card (it
// lifts, presses and shows its hover bar). Pictures fill the tile; web pages show their screenshot
// or preview with the site's chip, else the site's icon on its color; notes are paper; products
// and auctions are catalog tiles, as in the library (WP-10.19, phase-6 QA 1): the library's
// catalog face (the newest cut-out, else the original, contained on the plate, never cropped) and
// the price as its card shows it; with the row's captions, Brand · Category and the name with the
// price inside the card, else a price tag on the plate. A caption under the tile is the row's
// choice. The list layout is a line with a thumbnail, the title and where it came from (a
// product: Brand · Category and its price).
//
// Card faces (WP-10.22, R-20, R-47): a page that chooses a face for a kind (`cardFaces`), or a
// caption style for its pictures (`captionStyle`), draws those tiles with the library's face
// fitted to the tile's box; a face a kind cannot wear falls back to its Home face. Tiles show the
// note's first words as the library does, in a glass strip at the picture's foot; a text tile's
// label is a paper footer, never a photo scrim (audit #30).
import type { Row } from '@saver/extension/sync/merge';
import { FileText, Heart, Pin } from 'lucide-react';
import { memo, useContext, type CSSProperties, type ReactNode } from 'react';
import { timeOf } from '@/core/scope';
import type { PageStyle } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import {
  FaceBody,
  faceKind,
  faceLayout,
  frameClass,
  noteSnippet,
  NoteSnippet,
  CARD_BAR,
  CORNER,
  resolveFace,
  typeLabel,
  type CaptionStyle,
  type CardFaceId,
  type FaceId,
} from '@/ui/faces';
import {
  CATALOG,
  CatalogCaption,
  CatalogFace,
  catalogMeta,
  CatalogPrice,
  catalogPrice,
  type CardFaceOptions,
  type CatalogPriceValue,
  cardKind,
  SelectCircle,
  SyncBadge,
} from '@/ui/library/Card';
import { CardHoverBar } from '@/ui/library/CardHoverBar';
import { excerpt, fileExtension, formatDate, siteName, sourceLine } from '@/ui/library/format';
import { listingValues } from '@/ui/library/listing';
import { SiteIcon } from '@/ui/library/marks';
import { AutoMark, useRuleOnly } from '@/ui/library/organize/SmartMark';
import { AssetImage, cardAsset, hexColor, previewAsset, siteIcon } from '@/ui/library/media';
import { PageContext } from '../context';
import { personTitle } from '../../../core/text';
import { CardTag } from './HomeTag';
import { displayHost, siteParts } from '@/ui/faces/site_layout';
import { PlayMark } from '@/ui/faces/Picture';
import { DurationChip, HoverVideo } from '@/ui/faces/Video';
import { storedVideo } from '@/core/video';

export type TileVariant = 'tile' | 'bento' | 'film' | 'list' | 'stack' | 'links';

/** The caption under a tile, in px. */
export const TILE_CAPTION = 30;

/** Room for a catalog caption inside a tile: 8 px, Brand · Category, the name and price, 8 px. */
export const CATALOG_TILE_CAPTION = 8 + CATALOG.meta + CATALOG.gap + CATALOG.name + 8;
/** The same with a second line of name, under tiles narrower than `CATALOG.twoLinesBelow`. */
export const CATALOG_TILE_CAPTION_TWO = CATALOG_TILE_CAPTION + CATALOG.name;
/** How many lines of name a catalog caption with `room` px under the picture has. */
const nameLinesFor = (room: number): 1 | 2 => (room >= CATALOG_TILE_CAPTION_TWO - 2 ? 2 : 1);
/** Room for its one line (the name and price) on a small bento tile. */
const CATALOG_TILE_LINE = 7 + CATALOG.name + 7;
/** Room for a long name on two lines, without Brand · Category, on a bento tile. */
export const CATALOG_TILE_NAME_TWO = 7 + 2 * CATALOG.name + 7;

/** Whether a catalog caption's name and price fit one line of a card `width` px wide. */
function nameFitsOneLine(name: string, price: string | null, width: number): boolean {
  // The caption's 10 px sides, the price and its 8 px gap; about 7.4 px a character at 14 px.
  const room = width - 20 - (price ? price.length * 8.2 + 8 : 0);
  return name.length * 7.4 <= room;
}

/**
 * The caption inside a bento tile of a product or lot (phase-9 QA): Brand · Category and the
 * name on large tiles, the name alone on smaller ones, none on the smallest. A name too long for
 * one line gets a second where room allows: with Brand · Category while the plate keeps half the
 * tile, else in place of Brand · Category, so the plate keeps the size it had.
 */
export function bentoCaption(
  media: number,
  width: number,
  name: string,
  price: string | null,
): { room: number; lines: 1 | 2; nameLines: 1 | 2 } {
  if (media >= 150 && width >= 140) {
    if (nameFitsOneLine(name, price, width))
      return { room: CATALOG_TILE_CAPTION, lines: 2, nameLines: 1 };
    if (media - CATALOG_TILE_CAPTION_TWO - CATALOG.inset >= media / 2)
      return { room: CATALOG_TILE_CAPTION_TWO, lines: 2, nameLines: 2 };
    return { room: CATALOG_TILE_NAME_TWO, lines: 1, nameLines: 2 };
  }
  if (media >= 100) return { room: CATALOG_TILE_LINE, lines: 1, nameLines: 1 };
  return { room: 0, lines: 1, nameLines: 1 };
}

/** Where a tile's select circle sits, in px from its top right corner (`top-2 right-2 size-6`). */
export const SELECT_CORNER = { inset: 8, size: 24 } as const;
/** A note's padding on a tile, in px; small tiles pad 6. */
export const PAPER_PAD = { x: 14, y: 12 } as const;
const PAPER_PAD_COMPACT = 6;
/**
 * A note's words on a tile, in px (TileFace): a heading of 13 px on 18 px lines (two at most) and
 * 4 under it, a note's text at 12.5/1.5, a quote's at 14/1.5, and room at the foot (`foot`) where
 * the hover bar sits and the text fades out. `char*` are the widths of an average character, set a
 * little wide so a line is never counted short.
 */
export const TILE_PAPER = {
  headingLine: 18,
  headingGap: 4,
  noteLine: 18.75,
  quoteLine: 21,
  foot: 30,
  maxLines: 10,
  charHeading: 7.4,
  charNote: 6.6,
  charQuote: 7.2,
} as const;

/** The room TileFace floats for the select circle at the head of a note's words, in px. */
const SELECT_FLOAT = {
  width: SELECT_CORNER.inset + SELECT_CORNER.size + 2 - PAPER_PAD.x,
  height: SELECT_CORNER.inset + SELECT_CORNER.size - PAPER_PAD.y,
} as const;

/**
 * How many lines `chars` characters take at `perLine` a line, when the select circle's float sits
 * at their head: every line it reaches (it is taller than one line of a note or a heading) is
 * shorter by the characters as wide as it, `char` px each, on lines `line` px tall.
 */
function linesBesideFloat(chars: number, perLine: number, char: number, line: number): number {
  const narrow = Math.max(1, perLine - Math.ceil(SELECT_FLOAT.width / char));
  const spans = Math.ceil(SELECT_FLOAT.height / line);
  if (chars <= spans * narrow) return Math.max(1, Math.ceil(chars / narrow));
  return spans + Math.ceil((chars - spans * narrow) / perLine);
}

/**
 * How tall a note's or quote's tile is for its words at `width` (phase 9): its padding, its heading
 * (when the tile shows one) and its lines, and room for the hover bar. Lines are counted from the
 * characters, as the library's paperLayout counts them, with the select circle's corner taken out
 * of each line it reaches, in the heading when there is one, else in the text (phase-10 R3); a
 * heading is never shorter than the float in it.
 */
export function tilePaperFrame(item: Row, width: number, heading: boolean): number {
  const inner = Math.max(40, width - 2 * PAPER_PAD.x);
  const title = heading && item.body_md ? personTitle(item.title) : null;
  const headingLines = title
    ? Math.min(
        2,
        linesBesideFloat(
          title.length,
          Math.floor(inner / TILE_PAPER.charHeading),
          TILE_PAPER.charHeading,
          TILE_PAPER.headingLine,
        ),
      )
    : 0;
  const text = excerpt(item.body_md ?? item.title, 220) || t('card.emptyNote');
  const quote = item.type === 'text';
  const char = quote ? TILE_PAPER.charQuote : TILE_PAPER.charNote;
  const line = quote ? TILE_PAPER.quoteLine : TILE_PAPER.noteLine;
  const perLine = Math.max(8, Math.floor(inner / char));
  const lines = Math.min(
    TILE_PAPER.maxLines,
    headingLines
      ? Math.max(1, Math.ceil(text.length / perLine))
      : linesBesideFloat(text.length, perLine, char, line),
  );
  return Math.ceil(
    2 * PAPER_PAD.y +
      (headingLines
        ? Math.max(headingLines * TILE_PAPER.headingLine, SELECT_FLOAT.height) +
          TILE_PAPER.headingGap
        : 0) +
      lines * line +
      TILE_PAPER.foot,
  );
}

export interface TileProps {
  item: Row;
  width: number;
  /** Media plus caption. */
  height: number;
  /** Media height. */
  media: number;
  /**
   * The row sizes a note's or quote's tile to its words (geometry.ts fitsPaperToWords): a short
   * tile then holds them full size.
   */
  fitted?: boolean;
  variant: TileVariant;
  captions: boolean;
  /**
   * The item's words sit beside the tile (a short row's feature card, FeatureWords): the tile
   * shows none of them, no note strip, site pill or caption style (review 2026-11-29).
   */
  wordsBeside?: boolean;
  selected: boolean;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
}

/** What a tile or a dragged card is called and shows under it. */
export function tileTitle(item: Row): string {
  return (
    personTitle(item.title) ||
    personTitle(item.source_title) ||
    excerpt(item.body_md, 80) ||
    siteName(item) ||
    typeLabel(item.type, 'card.untitled')
  );
}

function tint(item: Row, strength = 30): string {
  const color = hexColor(item.source_theme_color) ?? hexColor(item.dominant_color);
  return color ? `color-mix(in srgb, ${color} ${strength}%, var(--surface-2))` : 'var(--surface-2)';
}

/**
 * The name a card beside catalog tiles says under its picture (CardTile), never words it shows
 * already: its title, unless a note shows that title as its words; else a note's date (its words
 * are on the picture); else the tile's title, unless that is what the line above says (a link's
 * site, "Image"), when it is the date too.
 */
export function cardTileName(item: Row): string {
  const paper = cardKind(item) === 'paper';
  const title = personTitle(item.title) || personTitle(item.source_title);
  // TileFace writes a note's title as its words when it has none (`body_md ?? title`).
  const titleOnPicture = paper && item.body_md == null && Boolean(item.title);
  if (title && !titleOnPicture) return title;
  const at = timeOf(item.created_at);
  const date = at != null ? formatDate(at) : null;
  if (paper && date) return date;
  const name = tileTitle(item);
  return name === catalogMeta(item, undefined) && date ? date : name;
}

/**
 * The picture or face of an item, filling its box. `bare`: no words that the caption under or
 * over it says too (a link's site pill, a note's heading), for a card with a catalog caption or a
 * bento tile with its caption on it. `selectRoom`: a note's words keep clear of the select circle
 * in the top right corner (phase-9 QA).
 */
export function TileFace({
  item,
  compact = false,
  bare = false,
  selectRoom = false,
  pillUnderBar = false,
}: {
  item: Row;
  compact?: boolean;
  bare?: boolean;
  selectRoom?: boolean;
  /** The hover bar sits on the site pill's foot: the pill steps aside while the bar is up. */
  pillUnderBar?: boolean;
}) {
  const { library } = useApp();
  const assets = library.assets.get(item.id);
  const kind = cardKind(item);
  // A stored video (WP-10.60): its poster, its running time and its hover preview.
  const video = storedVideo(item, assets);
  if (video) {
    return (
      <div className="relative size-full" data-video-tile="">
        <AssetImage
          asset={cardAsset(item, assets)}
          tint={tint(item)}
          alt=""
          className="size-full"
          imgClassName="card-img"
        />
        {!compact && <PlayMark />}
        {!compact && <DurationChip item={item} />}
        {!compact && <HoverVideo video={video} />}
      </div>
    );
  }
  if (kind === 'link') {
    const preview = previewAsset(item, assets);
    const icon = siteIcon(assets);
    const site = siteName(item);
    return (
      <div className="relative size-full" style={{ background: tint(item, 40) }}>
        {preview ? (
          <AssetImage
            asset={preview}
            fit={preview.role === 'screenshot' ? 'top' : 'cover'}
            tint="transparent"
            alt=""
            className="size-full"
            sharp
            imgClassName="card-img"
          />
        ) : (
          <div className="grid size-full place-items-center">
            <SiteIcon
              icon={icon}
              site={site}
              size={compact ? 'sm' : 'lg'}
              className={cn(!icon && 'bg-surface/85 text-ink/70 shadow-sm')}
            />
          </div>
        )}
        {!compact && !bare && (
          // Opaque, no backdrop blur (V1c); under the bar on a short tile it steps aside, as
          // the screenshot's chip does (faces.css, V1b).
          <span
            data-site-pill=""
            data-under-bar={pillUnderBar ? '' : undefined}
            className="face-site-pill pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-1.5 rounded-full bg-surface pr-2 pl-0.5 text-[11px] font-medium text-ink/80 shadow-sm"
            style={{ height: SITE_PILL.height }}
          >
            <SiteIcon icon={icon} site={site} size="xs" className="rounded-full" />
            <span className="truncate">{site ?? typeLabel(item.type)}</span>
          </span>
        )}
      </div>
    );
  }
  if (kind === 'paper') {
    const text = excerpt(item.body_md ?? item.title, 220) || t('card.emptyNote');
    const heading = item.body_md && !bare && !compact ? personTitle(item.title) : null;
    const pad = compact ? { x: PAPER_PAD_COMPACT, y: PAPER_PAD_COMPACT } : PAPER_PAD;
    // The select circle's corner: a float at the head of the first words, so only the lines
    // beside the circle make way for it.
    const room = selectRoom ? (
      <span
        aria-hidden
        data-select-room=""
        style={{
          float: 'right',
          width: SELECT_CORNER.inset + SELECT_CORNER.size + 2 - pad.x,
          height: SELECT_CORNER.inset + SELECT_CORNER.size - pad.y,
        }}
      />
    ) : null;
    // (tilePaperFrame counts the lines this float reaches, SELECT_FLOAT.)
    return (
      <div
        className={cn(
          'flex size-full flex-col bg-surface text-left',
          compact && 'text-[8px] leading-tight',
        )}
        style={{ padding: `${pad.y}px ${pad.x}px` }}
      >
        {heading && (
          // Two lines at most, clipped (not clamped: a clamped box would not let the float in).
          <span className="mb-1 max-h-[36px] shrink-0 overflow-clip text-[13px] leading-[18px] font-semibold text-ink">
            {room}
            {heading}
          </span>
        )}
        <span
          className={cn(
            'min-h-0 flex-1 overflow-hidden text-ink/80 [mask-image:linear-gradient(to_bottom,black_calc(100%-24px),transparent)]',
            !compact && 'text-[12.5px] leading-[1.5]',
            item.type === 'text' && !compact && 'font-display text-[14px] italic',
          )}
        >
          {!heading && room}
          {text}
        </span>
      </div>
    );
  }
  if (kind === 'listing') {
    return (
      <div className="catalog-frame relative size-full">
        <div className="catalog-plate absolute inset-0 rounded-none!">
          <CatalogFace item={item} compact />
        </div>
      </div>
    );
  }
  if (kind === 'file') {
    const original = assets?.find((a) => a.role === 'original');
    const ext = fileExtension(item.title, original?.mime);
    return (
      <div className="grid size-full place-items-center bg-surface-2 text-muted">
        <span className="relative">
          <FileText className={compact ? 'size-5' : 'size-9'} strokeWidth={1.4} aria-hidden />
          {ext && !compact && (
            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-[3px] bg-ink px-1 text-[9px] font-bold tracking-wide text-surface">
              {ext}
            </span>
          )}
        </span>
      </div>
    );
  }
  const asset = cardAsset(item, assets);
  return (
    <AssetImage
      asset={asset}
      tint={tint(item)}
      alt=""
      className="size-full"
      imgClassName="card-img"
      // A short row's wide tile loads the picture itself, not the soft thumbnail (2026-11-29).
      sharp
    />
  );
}

/**
 * A tile too small for full-size words and the hover bar: narrower than 120 px, or shorter than
 * 96 px. A note's or quote's tile that the row sized to its words (`fitted`, tilePaperFrame) is
 * short when its words are few, not when it lacks room for them, so only its width counts; in any
 * other row a short slot (a bento's 2x1 on a phone) is short of room (phase-10 R1).
 */
function isSmallTile(item: Row, width: number, media: number, fitted = false): boolean {
  return width < 120 || (media < 96 && !(fitted && cardKind(item) === 'paper'));
}

/** A link tile's site pill (TileFace), in px from the tile's foot: the hover bar goes above it. */
export const SITE_PILL = { bottom: 8, height: 22 } as const;
/**
 * Where the hover bar sits over a tile with a site pill: 8 px above it, as every control keeps
 * 8 px from what it sits near (QA 1; round 3, V1b). A tile too short for that under its select
 * circle keeps the bar at its foot, and the pill steps aside while the bar is up.
 */
const BAR_OVER_PILL = SITE_PILL.bottom + SITE_PILL.height + CARD_BAR.inset;
const PILL_ROOM = BAR_OVER_PILL + CARD_BAR.height + CARD_BAR.inset + CORNER.select + CARD_BAR.inset;

/**
 * What a caption over a bento tile, or under a note's tile, says: its name, unless the tile shows
 * those words already (a note without a title, or with only a title, is its words), when there is
 * none.
 */
function overlayName(item: Row): string | null {
  if (cardKind(item) !== 'paper') return tileTitle(item);
  if (item.type === 'text') return sourceLine(item);
  return item.body_md ? personTitle(item.title) || null : null;
}

/** A page's face for an item's tile, when the page chose one (or a caption for a picture). */
export function pageFace(
  item: Row,
  style: PageStyle | null | undefined,
): { face: FaceId; caption: CaptionStyle | null } | null {
  if (!style) return null;
  const kind = faceKind(item);
  const chosen = style.cardFaces?.[kind];
  const caption = style.captionStyle ?? null;
  if (!chosen && !(caption && (kind === 'image' || kind === 'link'))) return null;
  return { face: resolveFace(item, chosen), caption };
}

/** The face and caption a page chose for an item's library card (R-47), if any. */
export function cardFace(
  item: Row,
  style: PageStyle | null | undefined,
): CardFaceOptions | undefined {
  const chosen = pageFace(item, style);
  if (!chosen) return undefined;
  return chosen.caption ? { face: chosen.face, caption: chosen.caption } : { face: chosen.face };
}

/** The glass strip of a tile's note: inset 8 px, one or two lines of the note's style. */
const TILE_NOTE = { inset: 8, pad: 6, line: 18 } as const;

function tileNote(item: Row, media: number, small: boolean) {
  const text = small ? null : noteSnippet(item);
  if (!text) return null;
  const lines = media >= 170 ? 2 : 1;
  return { text, lines, height: 2 * TILE_NOTE.pad + lines * TILE_NOTE.line };
}

function TileNote({
  note,
  bottom,
}: {
  note: NonNullable<ReturnType<typeof tileNote>>;
  bottom: number;
}) {
  return (
    <span
      data-caption="glass"
      className="face-glass pointer-events-none absolute text-left"
      style={{
        left: TILE_NOTE.inset,
        right: TILE_NOTE.inset,
        bottom,
        height: note.height,
        padding: `${TILE_NOTE.pad}px 10px`,
        borderRadius: 12,
      }}
    >
      <NoteSnippet snippet={{ text: note.text, lines: note.lines }} tone="light" />
    </span>
  );
}

/** A product's or lot's price, as its card shows it. */
function useCatalogPrice(item: Row) {
  const { library } = useApp();
  return catalogPrice(
    listingValues(item, library.products.get(item.id), library.auctions.get(item.id)),
  );
}

/** The price on the plate of a catalog tile without a caption. */
function PriceTag({ price }: { price: CatalogPriceValue | null }) {
  return (
    <CatalogPrice
      price={price}
      className="pointer-events-none absolute top-2 right-2 rounded-md bg-surface/95 px-1.5 py-0.5 text-[11.5px] font-medium shadow-sm"
    />
  );
}

/** The line under a list row's title: Brand · Category for a product or lot, else its site. */
function ListMeta({ item }: { item: Row }) {
  const { library } = useApp();
  const text =
    cardKind(item) === 'listing'
      ? catalogMeta(item, library.products.get(item.id), library.auctions.get(item.id))
      : (siteName(item) ?? typeLabel(item.type));
  return (
    <div className="truncate text-[12px] leading-4 text-muted" title={text}>
      {text}
    </div>
  );
}

/**
 * A link list's line (2026-11-13, the user's "Resources" list): the site's icon, the name in
 * bold, " / " and the description, and the site's address in mono at the right. Other items take
 * the same line with their kind for the description.
 */
function LinkLine(props: TileProps) {
  const { item, width, selected } = props;
  const { library } = useApp();
  const link = cardKind(item) === 'link';
  const parts = link ? siteParts(item, library.assets.get(item.id), width) : null;
  // A note's first line, not its whole text with its to-do marks.
  const firstLine =
    typeof item.body_md === 'string'
      ? (item.body_md
          .split('\n')
          .map((l) => l.replace(/^\s*(?:[-*]\s*)?(?:\[[ xX]\]\s*)?#*\s*/, '').trim())
          .find(Boolean) ?? '')
      : '';
  const title =
    parts?.title ||
    personTitle(item.title) ||
    personTitle(item.source_title) ||
    excerpt(firstLine, 80) ||
    tileTitle(item);
  const description = parts ? parts.description : typeLabel(item.type);
  const host = link ? displayHost(item) : null;
  // A page shows its site's icon; anything with a picture (an image, a snip, a product) a small
  // thumbnail of it; a note or a file without one, the document glyph.
  const thumb = parts ? null : cardAsset(item, library.assets.get(item.id));
  return (
    <Host {...props} className="flex items-center">
      <div
        className={cn(
          'page-link-line relative flex size-full items-center gap-3 rounded-[9px] pr-2.5 pl-2',
          selected && 'ring-2 ring-mark',
        )}
      >
        {parts ? (
          <SiteIcon icon={parts.icon} site={parts.site} size="xs" />
        ) : thumb ? (
          // The site icon's size (16 px), so every line's words start at one edge.
          <span data-link-thumb="" className="page-link-thumb size-4 shrink-0">
            <AssetImage
              asset={thumb}
              tint={tint(item)}
              alt=""
              className="size-full rounded-[4px]"
            />
          </span>
        ) : (
          <FileText className="size-4 shrink-0 text-muted" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate text-[14px] leading-5">
          <span className="font-semibold text-ink">{title}</span>
          {description && <span className="page-link-meta"> / {description}</span>}
        </span>
        {host && (
          <span className="page-link-host page-link-meta shrink-0 font-mono text-[12.5px]">
            {host}
          </span>
        )}
        {/* The actions come in over the site's address under the pointer. */}
        <span className="page-link-actions absolute inset-y-0 right-1.5 flex items-center gap-1">
          <CardHoverBar item={item} compact className="shrink-0" />
          <SelectCheck
            item={item}
            selected={selected}
            onPointer={props.onPointer}
            className="relative shrink-0"
          />
        </span>
      </div>
    </Host>
  );
}

/** A list row's price, beside its actions. */
function ListPrice({ item }: { item: Row }) {
  const price = useCatalogPrice(item);
  return <CatalogPrice price={price} className="text-[13px] leading-5" />;
}

/**
 * A tile's corner row: its marks and the collection tag (ADR-0018 §5), which shows on hover or
 * focus only, never over the tile's words at rest (H10, faces.css). `corner` px in.
 */
function Marks({ item, corner = 8 }: { item: Row; corner?: number }) {
  const auto = useRuleOnly(item);
  return (
    <span
      data-corner-row=""
      className="pointer-events-none absolute z-[3] flex min-w-0 items-center gap-1"
      style={{ top: corner, left: corner, maxWidth: `calc(100% - ${corner + 48}px)` }}
    >
      {auto && <AutoMark item={item} />}
      {item.pin_key != null && (
        <span
          data-mark="pin"
          className="grid size-5 place-items-center rounded-full bg-mark text-white shadow-sm"
        >
          <Pin className="size-3" aria-label={t('card.pinned')} />
        </span>
      )}
      {Boolean(item.favorite) && (
        <span
          data-mark="favorite"
          className="grid size-5 place-items-center rounded-full bg-surface/92 text-danger shadow-sm"
        >
          <Heart className="size-3 fill-current" aria-label={t('card.favorite')} />
        </span>
      )}
      <CardTag item={item} />
    </span>
  );
}

function SelectCheck({
  item,
  selected,
  onPointer,
  className,
  style,
}: {
  item: Row;
  selected: boolean;
  onPointer: TileProps['onPointer'];
  className?: string;
  style?: CSSProperties;
}) {
  // The library's select circle (audit #13), with its tooltip (R-57).
  return (
    <SelectCircle
      item={item}
      selected={selected}
      onPointer={onPointer}
      className={className}
      style={style}
    />
  );
}

function Host({
  item,
  selected,
  width,
  height,
  className,
  children,
  onPointer,
  onOpen,
  onActivate,
  face,
}: Pick<
  TileProps,
  'item' | 'selected' | 'width' | 'height' | 'onPointer' | 'onOpen' | 'onActivate'
> & {
  className?: string;
  children: ReactNode;
  face?: CardFaceId;
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={tileTitle(item)}
      data-item={item.id}
      data-kind={cardKind(item)}
      data-face={face}
      tabIndex={-1}
      onMouseDown={(e) => onPointer(e, item)}
      onClick={(e) => onActivate?.(e, item)}
      onDoubleClick={() => onOpen(item)}
      className={cn('card-host group relative cursor-pointer outline-none select-none', className)}
      style={{ width, height }}
    >
      {children}
    </div>
  );
}

export const Tile = memo(function Tile(props: TileProps) {
  const { item, width, height, media, variant, captions, selected } = props;
  const kind = cardKind(item);
  const page = useContext(PageContext);
  if (variant === 'links') return <LinkLine {...props} />;
  if (variant === 'list') {
    return (
      <Host {...props} className="flex items-center">
        <div
          className={cn(
            'card-frame page-list-line flex size-full items-center gap-3 rounded-[calc(var(--radius-card)+2px)] pr-2 pl-1.5',
            selected && 'ring-2 ring-mark',
          )}
        >
          <div
            className="relative shrink-0 overflow-hidden rounded-[max(4px,calc(var(--radius-card)-3px))] bg-surface-2 shadow-(--card-shadow)"
            style={{ width: height - 12, height: height - 12 }}
          >
            <TileFace item={item} compact />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] leading-5 font-medium text-ink">
              {tileTitle(item)}
            </div>
            {height >= 56 && <ListMeta item={item} />}
          </div>
          {kind === 'listing' && <ListPrice item={item} />}
          <SyncBadge itemId={item.id} className="shrink-0" />
          <CardHoverBar item={item} compact className="shrink-0" />
          <SelectCheck
            item={item}
            selected={selected}
            onPointer={props.onPointer}
            className="relative shrink-0"
          />
        </div>
      </Host>
    );
  }
  // The page's face for this kind, fitted to the tile; the catalog faces are the catalog tile.
  // A feature card's words are beside it (wordsBeside): its picture alone, in no face that
  // carries them (a glass caption would say the name twice).
  const choice = props.wordsBeside ? null : pageFace(item, page?.style);
  if (
    choice &&
    variant !== 'film' &&
    choice.face !== 'catalog' &&
    choice.face !== 'countdown' &&
    !isSmallTile(item, width, height)
  )
    return <FaceTile {...props} face={choice.face} caption={choice.caption} />;
  if (kind === 'listing') return <CatalogTile {...props} />;
  // A row with products keeps room for their two-line caption under every tile (geometry.ts):
  // the other items there are cards too, so the row's bottoms and captions line up.
  if (
    captions &&
    variant !== 'stack' &&
    variant !== 'bento' &&
    height - media >= CATALOG_TILE_CAPTION - 2
  )
    return <CardTile {...props} />;
  // A bento lays its caption over the tile: the face under it says no word of it (phase-9 Q1).
  const overlay = variant === 'bento' && captions ? overlayName(item) : null;
  const overlayCaption = variant === 'bento' && captions;
  // A caption under the tile: for a note it is the title, so the note on the tile goes without
  // its heading, and a note that is only its words (no title, or only a title) gets an empty one.
  const underCaption = captions && !overlayCaption && variant !== 'stack' && height > media;
  const paper = kind === 'paper';
  const small = isSmallTile(item, width, media, props.fitted);
  const bare = overlayCaption || (underCaption && paper) || props.wordsBeside === true;
  // The hover bar covers no words at the tile's foot (phase-10 QA 1): it rides above a caption
  // laid over the tile (in the caption, on its words' top edge, however many lines they take) and
  // above a link's site pill; else it sits in the corner.
  const pill = kind === 'link' && !small && !bare;
  // The note's first words (R-20): a glass strip at the picture's foot, above a link's site pill;
  // in a bento's caption, a line under the name.
  const note = props.wordsBeside ? null : tileNote(item, media, small);
  const noteBottom = pill ? SITE_PILL.bottom + SITE_PILL.height + 6 : TILE_NOTE.inset;
  // 8 px over the note's strip, else over the site pill; a short tile's pill steps aside (V1b).
  const overPill = pill && media >= PILL_ROOM;
  const barStyle: CSSProperties | undefined =
    note && !overlay
      ? { bottom: noteBottom + note.height + 8 }
      : overPill
        ? { bottom: BAR_OVER_PILL }
        : undefined;
  const bar = small ? null : overlay ? (
    <CardHoverBar item={item} className="absolute right-[-4px] bottom-full mb-1.5" />
  ) : (
    <CardHoverBar
      item={item}
      className={cn('absolute right-2', !barStyle && 'bottom-2')}
      style={barStyle}
    />
  );
  return (
    <Host {...props}>
      <div
        className={cn(
          'card-frame relative overflow-hidden shadow-(--card-shadow)',
          variant === 'film' ? 'rounded-[3px]' : 'rounded-(--radius-card)',
          selected && 'ring-[2.5px] ring-mark ring-offset-[3px] ring-offset-bg',
        )}
        style={{ height: media }}
      >
        {/* The tile's ground is its face's, not the frame's: one rounded edge (V1e). */}
        <div className="size-full overflow-hidden rounded-[inherit] bg-surface">
          <TileFace
            item={item}
            compact={small}
            bare={bare}
            selectRoom
            pillUnderBar={pill && !overPill && !note}
          />
        </div>
        <Marks item={item} />
        {overlay && (
          <span
            data-overlay-caption={paper ? 'paper' : 'scrim'}
            className={cn(
              'pointer-events-none absolute inset-x-0 bottom-0 text-left text-[12.5px] leading-tight font-medium',
              // A text tile's label is ink on paper over a hairline, never a photo scrim (#30).
              paper
                ? 'tile-paper-foot px-3 pt-2 pb-2.5 text-ink'
                : 'bg-linear-to-t from-black/60 via-black/25 to-transparent px-3 pt-8 pb-2.5 text-white',
            )}
          >
            <span className="relative block">
              <span className="line-clamp-2">{overlay}</span>
              {note && (
                <NoteSnippet
                  snippet={{ text: note.text, lines: 1 }}
                  tone={paper ? 'inherit' : 'light'}
                  className="mt-1 font-normal"
                />
              )}
              {bar}
            </span>
          </span>
        )}
        {note && !overlay && <TileNote note={note} bottom={noteBottom} />}
        <SelectCheck
          item={item}
          selected={selected}
          onPointer={props.onPointer}
          className="top-2 right-2"
        />
        <span className="pointer-events-none absolute bottom-2 left-2">
          <SyncBadge itemId={item.id} />
        </span>
        {!overlay && bar}
      </div>
      {underCaption && (
        <div
          data-tile-caption=""
          className="truncate px-1 pt-2 text-left text-[12px] leading-[18px] text-muted"
          style={{ height: height - media }}
        >
          {paper ? overlayName(item) : tileTitle(item)}
        </div>
      )}
    </Host>
  );
});

/**
 * A tile in the face the page chose for its kind (WP-10.22, R-47): the library's face fitted to
 * the tile's whole box (its caption room included: a face carries its words inside), with the
 * tile's corner controls; the hover bar sits where the face keeps clear of its words.
 */
function FaceTile(props: TileProps & { face: FaceId; caption: CaptionStyle | null }) {
  const { item, width, height, selected, face, caption } = props;
  const { library } = useApp();
  const layout = faceLayout(item, library.assets.get(item.id), width, {
    face,
    caption,
    fit: 'fill',
    box: height,
  });
  // Where the face's layout puts the controls (V1a): never on a picture's edge, over no words.
  const c = layout.corner;
  const bar = layout.barBox;
  return (
    <Host {...props} face={layout.face}>
      <div
        className={cn(
          'card-frame relative',
          frameClass(layout),
          selected && 'ring-[2.5px] ring-mark ring-offset-[3px] ring-offset-bg',
        )}
        data-face-frame={layout.face}
        style={{ height }}
      >
        <FaceBody item={item} layout={layout} width={width} />
        <Marks item={item} corner={c} />
        <SelectCheck
          item={item}
          selected={selected}
          onPointer={props.onPointer}
          className={c === CARD_BAR.inset ? 'top-2 right-2' : undefined}
          style={c === CARD_BAR.inset ? undefined : { top: c, right: c }}
        />
        <span className="pointer-events-none absolute" style={{ left: c, bottom: bar.bottom }}>
          <SyncBadge itemId={item.id} />
        </span>
        <CardHoverBar
          item={item}
          className="absolute"
          style={{ right: bar.right, bottom: bar.bottom }}
          buttons={bar.buttons}
        />
      </div>
    </Host>
  );
}

/**
 * Another item in a row with products and captions (phase 7): a card as the catalog tiles beside
 * it are, so the row's bottoms and captions line up. Its picture fills the place of their plate
 * (inset, cover), then where it came from and its name inside the card, set as theirs.
 */
function CardTile(props: TileProps) {
  const { item, width, height, media, variant, selected, fitted } = props;
  const small = isSmallTile(item, width, media, fitted);
  const inset = small ? 4 : CATALOG.inset;
  const plate = Math.max(1, media - inset);
  const note = tileNote(item, plate, small);
  return (
    <Host {...props}>
      <div
        className={cn(
          'card-frame catalog-frame relative flex flex-col overflow-hidden bg-surface shadow-(--catalog-edge)',
          variant === 'film' ? 'rounded-[3px]' : 'rounded-[calc(var(--radius-card)*1.6)]',
          selected && 'ring-[2.5px] ring-mark ring-offset-[3px] ring-offset-bg',
        )}
        style={{ height }}
      >
        <div
          data-tile-picture=""
          className={cn(
            'tile-picture relative shrink-0 overflow-hidden',
            variant === 'film' && 'rounded-[2px]!',
          )}
          style={{ margin: `${inset}px ${inset}px 0`, height: plate }}
        >
          {/* Holds still under the pointer: no lift, no zoom (V1c). */}
          <div className="absolute inset-0">
            <TileFace item={item} compact={small} bare selectRoom />
          </div>
          {note && <TileNote note={note} bottom={TILE_NOTE.inset} />}
          <Marks item={item} />
          <SelectCheck
            item={item}
            selected={selected}
            onPointer={props.onPointer}
            className="top-2 right-2"
          />
          <span className="pointer-events-none absolute bottom-2 left-2">
            <SyncBadge itemId={item.id} />
          </span>
          {!small && (
            <CardHoverBar
              item={item}
              className={cn('absolute right-2', !note && 'bottom-2')}
              style={note ? { bottom: TILE_NOTE.inset + note.height + 8 } : undefined}
            />
          )}
        </div>
        <CatalogCaption
          item={item}
          name={cardTileName(item)}
          nameLines={nameLinesFor(height - media)}
          className="px-2.5"
          style={{ paddingTop: 8 }}
        />
      </div>
    </Host>
  );
}

/**
 * A product or lot as a catalog tile (WP-10.19, phase-6 QA 1): the library's catalog card in the
 * tile's box. Its picture sits on the plate, inset, contained and never cropped; with a caption
 * (under the tile's picture, or inside a large enough bento tile) the card carries Brand ·
 * Category and the name with the price, else the price is a tag on the plate; under tiles
 * narrower than a library card's two-line width the row keeps a second line for a long name
 * (geometry.ts, phase-8 Q4). Under the pointer the picture lifts, not the card.
 */
function CatalogTile(props: TileProps) {
  const { item, width, height, media, variant, captions, selected } = props;
  const small = width < 120 || media < 96;
  const inset = small ? 4 : CATALOG.inset;
  const price = useCatalogPrice(item);
  // Where the caption goes: the room under the picture the row keeps, or inside a bento tile.
  const under = captions && variant !== 'stack' && variant !== 'bento' && height > media;
  const inside =
    captions && variant === 'bento'
      ? bentoCaption(
          media,
          width,
          personTitle(item.title) || personTitle(item.source_title) || '',
          price?.text ?? null,
        )
      : null;
  const frame = under ? height : media;
  const room = under ? height - media : (inside?.room ?? 0);
  const plate = Math.max(1, frame - room - inset - (room ? 0 : inset));
  const lines = under ? (room >= CATALOG_TILE_CAPTION - 2 ? 2 : 1) : (inside?.lines ?? 1);
  // The note's first words on the plate's foot, one line (R-20).
  const note = small ? null : tileNote(item, 0, false);
  return (
    <Host {...props}>
      <div
        className={cn(
          'card-frame catalog-frame relative flex flex-col overflow-hidden bg-surface shadow-(--catalog-edge)',
          variant === 'film' ? 'rounded-[3px]' : 'rounded-[calc(var(--radius-card)*1.6)]',
          selected && 'ring-[2.5px] ring-mark ring-offset-[3px] ring-offset-bg',
        )}
        style={{ height: frame }}
      >
        <div
          className={cn(
            'catalog-plate relative shrink-0 overflow-hidden',
            variant === 'film' && 'rounded-[2px]!',
          )}
          style={{ margin: `${inset}px ${inset}px 0`, height: plate }}
        >
          <CatalogFace item={item} compact={small} />
          {!room && <PriceTag price={price} />}
          {note && <TileNote note={note} bottom={TILE_NOTE.inset} />}
          <Marks item={item} />
          <SelectCheck
            item={item}
            selected={selected}
            onPointer={props.onPointer}
            className={cn('top-2 right-2', !room && !selected && 'top-9')}
          />
          <span className="pointer-events-none absolute bottom-2 left-2">
            <SyncBadge itemId={item.id} />
          </span>
          {!small && (
            <CardHoverBar
              item={item}
              className={cn('absolute right-2', !note && 'bottom-2')}
              style={note ? { bottom: TILE_NOTE.inset + note.height + 8 } : undefined}
            />
          )}
        </div>
        {room > 0 && (
          <CatalogCaption
            item={item}
            lines={lines}
            nameLines={under ? nameLinesFor(room) : (inside?.nameLines ?? 1)}
            className="px-2.5"
            style={{ paddingTop: lines === 2 ? 8 : 7 }}
          />
        )}
      </div>
    </Host>
  );
}
