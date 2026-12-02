// One item in the grid (LIB-05, R-18–R-23, 07 §4.5; WP-10.22): one card anatomy, a face per item
// type. Home and the library views give every kind its Home face (images a glass caption, pages
// their picture over a placard, notes a notepad, ideas and files a placard, products the catalog
// plate, lots the countdown card); a collection page may choose others (`face`, `caption`). Every
// face carries its words inside the card, left aligned (audit #8), and its height is known before
// anything loads (faces/layout.ts), the note snippet included (R-20).
//
// One control per corner: the corner row top left (pin, favorite, the collection tag on hover, and
// after a 2 s hover the saved date, R-21), the select circle top right (audit #13), the sync state
// bottom left and the hover bar bottom right. Each face's layout says where (faces/layout.ts
// barBox, corner): never on a picture's edge, over no words (V1a, V1b; round 3). Placards flip to
// their back with the bar's ⓘ or I (R-22). Cards live (WP-10.13): they lift under the pointer,
// press when clicked, and only the card under the pointer shows its bar (R-23). On a touch
// screen the bar and the select circle wait for a held finger or a selection (H4, round 3).
import type { Row } from '@saver/extension/sync/merge';
import { syncLabelKey } from '@saver/extension/status';
import { BookCheck, Check, Clock3, Heart, Pin, TriangleAlert } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react';
import { isRead } from '@/core/reading';
import { createdMs } from '@/core/scope';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { useItemStatus } from '@/data/library';
import {
  CARD_BAR,
  CatalogBody,
  datesItself,
  FaceBody,
  faceKind,
  faceLayout,
  Flip,
  frameClass,
  PlacardBack,
  reducedMotion,
  SavedDateCaption,
  typeLabel,
  useSavedDate,
  type CaptionStyle,
  type FaceId,
  type FaceLayout,
  type Fit,
} from '@/ui/faces';
import { Tip } from '@/ui/kit/popover';
import { CardHoverBar } from './CardHoverBar';
import { useCardTabStop, useTabOrderWithin } from './grid_focus';
import { usePins } from './organize/pins';
import { AutoMark } from './organize/SmartMark';
import { sourceLine } from './format';
import { hexColor } from './media';
import '@/styles/faces.css';
import { personTitle } from '../../core/text';
import { itemLabel } from '../../core/page/notebook';
import { CardTag } from '@/ui/page/items/HomeTag';

export {
  CARD_BAR,
  CATALOG,
  catalogLayout,
  CatalogCaption,
  CatalogPrice,
  catalogMeta,
  catalogPrice,
  cardAspect,
  faceLayout,
  timeLeft,
  type CatalogPriceValue,
} from '@/ui/faces';
export { Plate as CatalogFace } from '@/ui/faces';

/** Caption heights under the frame (before WP-10.22). Faces now carry their words inside. */
export const CAPTION = { none: 0, one: 28, two: 46 } as const;

export type CardKind = 'image' | 'link' | 'paper' | 'listing' | 'file';

/** The broad kind of an item's card, for views that group cards (film, list, pinned). */
export function cardKind(item: Row): CardKind {
  switch (item.type) {
    case 'image':
    case 'snip':
      return 'image';
    case 'note':
    case 'text':
      return 'paper';
    case 'product':
    case 'auction':
      return 'listing';
    case 'file':
      return 'file';
    default:
      return 'link';
  }
}

const titleOf = (item: Row) => personTitle(item.title) || null;

/** What a caption under a card would say, by kind (kept for views that caption cards). */
export function captionFor(item: Row): keyof typeof CAPTION {
  switch (cardKind(item)) {
    case 'image':
      return titleOf(item) ? 'one' : 'none';
    case 'paper':
      return item.type === 'text' && sourceLine(item) ? 'one' : 'none';
    case 'listing':
      return 'two';
    case 'file':
      return 'one';
    default:
      return 'none';
  }
}

/** The options a card is drawn with (C11). */
export interface CardFaceOptions {
  fit?: Fit;
  face?: FaceId;
  caption?: CaptionStyle;
  names?: boolean;
}

/**
 * A card's height for a width before anything loads (masonry layout). C11:
 * `cardHeight(item, width, {fit, face, caption, names})`, with `assets` among the options when
 * the caller has them, else read from nothing (a picture's aspect then counts as 1); the older
 * `cardHeight(item, assets, width)` still works.
 */
export function cardHeight(
  item: Row,
  width: number,
  opts?: CardFaceOptions & { assets?: Row[] },
): number;
export function cardHeight(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  opts?: CardFaceOptions,
): number;
export function cardHeight(
  item: Row,
  a: number | Row[] | undefined,
  b?: number | (CardFaceOptions & { assets?: Row[] }),
  c?: CardFaceOptions,
): number {
  const [assets, width, opts] =
    typeof a === 'number'
      ? [(b as { assets?: Row[] } | undefined)?.assets, a, (b ?? {}) as CardFaceOptions]
      : [a, b as number, c ?? {}];
  const fit = opts.fit ?? 'natural';
  if (fit === 'cell') return width;
  return faceLayout(item, assets, width, { ...opts, fit: 'natural' }).height;
}

/** The tint of a page without a picture: its theme color (else its color) faint on the card. */
export function wordsTint(item: Row): string {
  const color = hexColor(item.source_theme_color) ?? hexColor(item.dominant_color);
  if (!color) return 'color-mix(in srgb, var(--ink) 4%, var(--surface))';
  return `linear-gradient(160deg, color-mix(in srgb, ${color} 20%, var(--surface)), color-mix(in srgb, ${color} 9%, var(--surface)))`;
}

export function SyncBadge({
  itemId,
  className,
  style,
}: {
  itemId: string;
  className?: string;
  style?: CSSProperties;
}) {
  const { account } = useApp();
  const status = useItemStatus(account, itemId);
  if (!status) return null;
  const arriving = status.content === 'arriving';
  const missing = status.content === 'missing';
  if (status.sync === 'synced' && !arriving && !missing) return null;
  const attention = status.sync === 'needs_attention' || missing;
  const label = missing
    ? t('status.missing')
    : arriving && status.sync === 'synced'
      ? t('status.arriving')
      : t(syncLabelKey(status));
  return (
    <span
      className={cn(
        // Opaque, no backdrop blur over the picture (V1c).
        'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium shadow-sm',
        attention ? 'bg-danger text-white' : 'bg-surface text-ink',
        className,
      )}
      style={style}
    >
      {attention ? (
        <TriangleAlert className="size-3" aria-hidden />
      ) : (
        <Clock3 className="size-3" aria-hidden />
      )}
      {label}
    </span>
  );
}

/** Drag props a grid spreads on a card (C13, WP-10.24's `useItemDragSource`). */
export type CardDragProps = HTMLAttributes<HTMLDivElement> & { draggable?: boolean };

interface CardProps extends CardFaceOptions {
  item: Row;
  width: number;
  height: number;
  selected: boolean;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
  dragProps?: CardDragProps;
}

/** The layout a card draws: its natural one, or fitted to the box it was given. */
export function cardLayout(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  height: number,
  opts: CardFaceOptions,
): FaceLayout {
  const fit = opts.fit ?? 'natural';
  if (fit === 'natural') {
    const natural = faceLayout(item, assets, width, { ...opts, fit });
    // A view that caps a card's height (Timeline) fits the face into what it gave.
    if (Math.abs(natural.height - height) <= 1) return natural;
    return faceLayout(item, assets, width, { ...opts, fit: 'fill', box: height });
  }
  return faceLayout(item, assets, width, { ...opts, box: height });
}

export const Card = memo(function Card({
  item,
  width,
  height,
  selected,
  onPointer,
  onOpen,
  onActivate,
  fit,
  face,
  caption,
  names,
  dragProps,
}: CardProps) {
  const { library } = useApp();
  const tab = useCardTabStop(item.id);
  const tabStop = tab.stop;
  // Its bar and chips are in the Tab order only on the grid's stop (grid_focus.ts).
  const host = useRef<HTMLDivElement>(null);
  useTabOrderWithin(host, tab.inner);
  const hold = useTouchHold(host);
  const assets = library.assets.get(item.id);
  const layout = cardLayout(item, assets, width, height, { fit, face, caption, names });
  const [flip, setFlip] = useState({ on: false, ever: false });
  const toggle = useCallback(() => setFlip((f) => ({ on: !f.on, ever: true })), []);
  const saved = useSavedDate(createdMs(item));
  // An untitled note goes by its first line, as the notebook's tabs and the overlay call it (AU-9);
  // a type the catalog does not name is "Untitled", never its raw key (G1).
  const label =
    titleOf(item) ??
    (item.type === 'note' ? itemLabel(item) : null) ??
    typeLabel(item.type, 'card.untitled');
  const catalog = layout.face === 'catalog' || layout.face === 'countdown';
  const flips = layout.flips;

  const corners = (
    <Corners
      item={item}
      selected={selected}
      onPointer={onPointer}
      layout={layout}
      // The saved date steps aside from a face's own head row: a cover's, the back's (V1b).
      saved={
        datesItself(layout) || !layout.savedDate || flip.on ? undefined : (
          <SavedDateCaption shown={saved.shown} />
        )
      }
      tag={<CardTag item={item} />}
      onInfo={flips ? toggle : undefined}
      flipped={flip.on}
    />
  );
  let body: ReactNode = catalog ? (
    <CatalogBody item={item} layout={layout} width={width} corners={corners} />
  ) : (
    <FaceBody item={item} layout={layout} width={width} />
  );
  if (flips)
    body = (
      <Flip
        flipped={flip.on}
        everFlipped={flip.ever}
        fade={flip.ever && reducedMotion()}
        front={body}
        back={<PlacardBack item={item} height={height} />}
      />
    );
  const kind = faceKind(item, assets);
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={label}
      data-item={item.id}
      data-kind={cardKind(item)}
      data-face={layout.face}
      data-read={isRead(item) ? '' : undefined}
      data-held={hold.held ? '' : undefined}
      ref={host}
      // One Tab stop for the grid: the card the keyboard is on (grid_focus.ts).
      tabIndex={tabStop ? 0 : -1}
      {...dragProps}
      onMouseDown={(e) => {
        dragProps?.onMouseDown?.(e);
        onPointer(e, item);
      }}
      onClick={(e) => {
        // The lift after a held finger shows the controls; it opens nothing.
        if (hold.swallow.current) {
          hold.swallow.current = false;
          return;
        }
        onActivate?.(e, item);
      }}
      onDoubleClick={() => onOpen(item)}
      onMouseEnter={(e) => {
        dragProps?.onMouseEnter?.(e);
        saved.onMouseEnter();
      }}
      onMouseLeave={(e) => {
        dragProps?.onMouseLeave?.(e);
        saved.onMouseLeave();
        if (flip.on) setFlip((f) => ({ ...f, on: false }));
      }}
      onKeyDown={(e) => {
        dragProps?.onKeyDown?.(e);
        if (!flips || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === 'i' || e.key === 'I') {
          e.preventDefault();
          e.stopPropagation();
          toggle();
        } else if (e.key === 'Escape' && flip.on) {
          e.preventDefault();
          e.stopPropagation();
          setFlip((f) => ({ ...f, on: false }));
        }
      }}
      className="card-host group relative cursor-pointer outline-none select-none"
      style={{ width, height }}
    >
      <div
        className={cn(
          'card-frame relative',
          frameClass(layout),
          // The library's polaroid look prints a picture on a matte (Settings, Cards).
          (kind === 'image' || kind === 'file') &&
            (layout.face === 'glass' || layout.face === 'plain') &&
            'card-matte',
          selected && 'ring-[2.5px] ring-mark ring-offset-[3px] ring-offset-bg',
        )}
        data-face-frame={layout.face}
        style={
          layout.face === 'ticket'
            ? ({ height, '--notch-y': `${layout.picTop + layout.pic + 8}px` } as CSSProperties)
            : { height }
        }
      >
        {body}
        {!catalog && corners}
      </div>
    </div>
  );
});

/**
 * A card's controls, one per corner, where its layout puts them (V1a): the corner row (marks, the
 * collection tag, the saved date) and the select circle `corner` px in, the sync state and the
 * hover bar at `barBox`. While the back shows, the bar docks at the card's foot, under the back's
 * facts (V1b). Inside a catalog card's plate they sit in the plate's corners.
 */
function Corners({
  item,
  selected,
  onPointer,
  layout,
  saved,
  tag,
  onInfo,
  flipped,
}: {
  item: Row;
  selected: boolean;
  onPointer: CardProps['onPointer'];
  layout: FaceLayout;
  saved?: ReactNode;
  tag?: ReactNode;
  onInfo?(): void;
  flipped?: boolean;
}) {
  const c = layout.corner;
  const bar = flipped ? { right: CARD_BAR.inset, bottom: CARD_BAR.inset } : layout.barBox;
  const pins = usePins();
  // 8 px in is the card's own corner; a face with an inset picture puts them 8 px inside it.
  const inCorner = c === CARD_BAR.inset;
  return (
    <>
      <div
        data-corner-row=""
        className={cn(
          'pointer-events-none absolute z-[3] flex min-w-0 items-center gap-1',
          inCorner && 'top-2 left-2',
        )}
        // It stops 16 px short of the select circle.
        style={{
          ...(inCorner ? null : { top: c, left: c }),
          maxWidth: layout.controls.w - c - 48,
        }}
      >
        <AutoMark item={item} />
        {pins && item.pin_key != null && (
          <span
            data-mark="pin"
            className="grid size-5 shrink-0 place-items-center rounded-full bg-mark text-white shadow-sm"
          >
            <Pin className="size-3" aria-label={t('card.pinned')} />
          </span>
        )}
        {isRead(item) && (
          // Read (WP-10.55): a quiet mark; the card's picture also steps back a little (faces.css).
          <span
            data-mark="read"
            className="grid size-5 shrink-0 place-items-center rounded-full bg-surface text-muted shadow-sm"
          >
            <BookCheck className="size-3" aria-label={t('card.read')} />
          </span>
        )}
        {Boolean(item.favorite) && (
          <span
            data-mark="favorite"
            className="grid size-5 shrink-0 place-items-center rounded-full bg-surface text-danger shadow-sm"
          >
            <Heart className="size-3 fill-current" aria-label={t('card.favorite')} />
          </span>
        )}
        {tag}
        {saved}
      </div>
      <SelectCircle
        item={item}
        selected={selected}
        onPointer={onPointer}
        className={inCorner ? 'top-2 right-2' : undefined}
        style={inCorner ? undefined : { top: c, right: c }}
      />
      <div className="pointer-events-none absolute z-[3]" style={{ left: c, bottom: bar.bottom }}>
        <SyncBadge itemId={item.id} />
      </div>
      <CardHoverBar
        item={item}
        className="absolute z-[3]"
        style={{ right: bar.right, bottom: bar.bottom }}
        buttons={layout.barBox.buttons}
        onInfo={onInfo}
        flipped={flipped}
      />
    </>
  );
}

/** How long a still finger rests on a card before its controls show (H4, round 3), ms. */
export const HOLD_MS = 450;

/**
 * A finger held still on the card shows its hover bar and select circle on a touch screen
 * (`data-held`, styles.css), until a press lands elsewhere; a tap still opens the item. The click
 * that ends the hold is the card's to swallow (`swallow`). A mouse never holds.
 */
function useTouchHold(ref: RefObject<HTMLElement | null>) {
  const [held, setHeld] = useState(false);
  const swallow = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer = 0;
    let x = 0;
    let y = 0;
    const cancel = () => window.clearTimeout(timer);
    const down = (e: PointerEvent) => {
      swallow.current = false;
      if (e.pointerType === 'mouse') return;
      x = e.clientX;
      y = e.clientY;
      cancel();
      timer = window.setTimeout(() => {
        swallow.current = true;
        setHeld(true);
      }, HOLD_MS);
    };
    const move = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - x, e.clientY - y) > 8) cancel();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    return () => {
      cancel();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', cancel);
      el.removeEventListener('pointercancel', cancel);
    };
  }, [ref]);
  useEffect(() => {
    if (!held) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setHeld(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [held, ref]);
  return { held, swallow };
}

/**
 * The select circle (audit #13): a white 1.5 px ring with a soft shadow over a blurred disc, so it
 * reads on light pictures and plates; filled with the selection color when selected.
 */
export function SelectCircle({
  item,
  selected,
  onPointer,
  className,
  style,
}: {
  item: Row;
  selected: boolean;
  onPointer: CardProps['onPointer'];
  className?: string;
  style?: CSSProperties;
}) {
  const label = selected ? t('card.deselect') : t('card.select');
  return (
    <Tip label={label} side="top">
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        data-select-circle=""
        data-selected={selected ? '' : undefined}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => {
          // Other buttons pass to the card: a right-click opens the menu as anywhere on it.
          if (e.button !== 0) return;
          e.stopPropagation();
          onPointer(
            { button: 0, metaKey: true, ctrlKey: true, shiftKey: false } as React.MouseEvent,
            item,
          );
        }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className={cn(
          'card-select press-in pressable absolute z-[3] grid size-6 place-items-center rounded-full',
          className,
        )}
        style={style}
      >
        <Check className="relative size-3.5" strokeWidth={3} aria-hidden />
      </button>
    </Tip>
  );
}
