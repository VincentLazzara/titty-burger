// The items of one container of a collection page, in its layout (WP-10.15, ADR-0013 §3; the
// user, 2026-11-07: "the row becomes horizontal scroll if too many are in there"): a row's or
// "Everything else". Boxes come from core/page/layouts.ts (masonry from the library's own card
// heights, so it looks as the library does), laid out again from the live order on every change,
// so cards slide to their new places while something is dragged. One-line and two-line rows and
// film strips scroll sideways with snap points, soft edges and arrow buttons; the others wrap.
// Only cards near the viewport are drawn. Every card can be picked up (dnd-kit); cells sit at
// their place with left and top, so a drag measures the layout, and slide there with a translate
// (slide.ts). A stack shows how many cards wait under it (beside it, or under it where there is
// no room) and opens to show them all; a tap fans it on a touch screen. WP-10.23: the stack layout
// is the Pile (R-60, audit #33), three cards with the count on the pile that fan out on hover;
// the compact film strip (F10) numbers its frames under a "Roll n · Collection" label.
// Round 3 (v2-grid): every cell is drawn on whole device pixels wherever its row starts (a row
// under a title or a paragraph started at y + 0.2, and its cards' edges were antialiased).
import type { Row } from '@saver/extension/sync/merge';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ChevronLeft, ChevronRight, Layers } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  filmstripLabel,
  frameNumber,
  pileBadge,
  SCROLLING_LAYOUTS,
  type Box,
  type RowGeometry,
  type RowLayout,
} from '@/core/page/layouts';
import type { Entry } from '@/core/stacks';
import { cn } from '@/lib/cn';
import { snapBox, useSnapOrigin, type SnapOrigin } from '@/lib/snap';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Tip } from '@/ui/kit/popover';
import { Card } from '@/ui/library/Card';
import { useLookAhead } from '@/ui/library/media';
import { routeTo } from '@/ui/library/stacks/navigate';
import { stackLabel } from '@/ui/library/stacks/StackCard';
import { usePage } from '../context';
import type { Container } from '../controller';
import { liveOrder } from '../dnd/order';
import { dndId, pointerOnly, useDragState } from '../dnd/state';
import {
  drawsLibraryCards,
  fieldGeometry,
  fitsPaperToWords,
  showsCaptions,
  type FieldLook,
} from './geometry';
import { FeatureWords } from './FeatureWords';
import { useItemHandlers } from './handlers';
import { useSlide } from './slide';
import { cardFace, Tile, type TileVariant } from './Tile';
import { useFieldViewport } from './viewport';

/** A control inside a card: its click and keys are its own, not the stack cell's. */
const STACK_CELL_CONTROL =
  'button, a[href], input, select, textarea, [role="button"], [role="menuitem"], [role="checkbox"], [data-card-control]';

export type { FieldLook } from './geometry';

const OVERSCAN = 900;
/** The room a fanned pile keeps after its last card for its count. */
const COUNT_ROOM = 78;
const NO_KEEP: ReadonlySet<string> = new Set();

const VARIANTS: Partial<Record<RowLayout, TileVariant>> = {
  list: 'list',
  bento: 'bento',
  film: 'film',
  filmstrip: 'film',
  stack: 'stack',
  links: 'links',
};

/** The width an element has, kept up to date; 900 until it is measured. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width || 900;
}

/** A stack drawn as one cell: its top member stands for it. */
export type StackEntry = Extract<Entry, { kind: 'stack' }>;

interface Placed extends Box {
  item: Row;
  index: number;
}

export function ItemField({
  container,
  look,
  empty,
  quiet = false,
  label,
  stacks,
}: {
  container: Container;
  look: FieldLook;
  /** What an empty container says (it is a drop zone). */
  empty?: ReactNode;
  /** Empty, it is one muted line until items are dragged. */
  quiet?: boolean;
  /** The container's name, for screen readers. */
  label: string;
  /** Stacks drawn as one cell, by their top member's id ("Everything else" only; R-25). */
  stacks?: ReadonlyMap<string, StackEntry>;
}) {
  const { library } = useApp();
  const page = usePage();
  const drag = useDragState();
  const { scroller } = useItemHandlers();
  const items = useMemo(
    () => liveOrder(container.items, container.id, drag.preview, drag.lookup),
    [container.items, container.id, drag.preview, drag.lookup],
  );
  // The field's root (`data-field`), the same element whether it holds cards or is empty: a drag
  // holds its height, so a row a card leaves does not move the rows below (dnd/hold.ts).
  const measure = useRef<HTMLDivElement>(null);
  const width = useWidth(measure);
  const { layout } = look;
  const natural = drawsLibraryCards(look);
  const scrolls = SCROLLING_LAYOUTS.has(layout);
  const [fanned, setFanned] = useState(false);
  const [opened, setOpened] = useState(false);
  const open = layout === 'stack' && opened;
  // The button that opens or folds a stack goes away when pressed: the keyboard focus moves to
  // the one that takes its place, not to the page.
  const moreButton = useRef<HTMLButtonElement>(null);
  const foldButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef<'more' | 'fold' | null>(null);
  useEffect(() => {
    const to = refocus.current;
    refocus.current = null;
    if (to === 'fold') foldButton.current?.focus();
    else if (to === 'more') moreButton.current?.focus();
  }, [open]);
  const toggleStack = (to: boolean, e: React.MouseEvent<HTMLButtonElement>) => {
    if (document.activeElement === e.currentTarget) refocus.current = to ? 'fold' : 'more';
    setFanned(false);
    setOpened(to);
  };

  const { size, aspect, captions, libraryCards } = look;
  // Library cards wear the face the page chose for their kind (R-47), measured the same way.
  const pageStyle = page.style;
  const faceOf = useCallback((item: Row) => cardFace(item, pageStyle), [pageStyle]);
  const geometry: RowGeometry = useMemo(
    () =>
      fieldGeometry(
        items,
        { layout, size, aspect, captions, libraryCards },
        width,
        library.assets,
        open,
        faceOf,
      ),
    [items, layout, size, aspect, captions, libraryCards, width, library.assets, open, faceOf],
  );

  // A closed pile of two or more shows its count on the pile; it opens them all.
  const pile = layout === 'stack' && !open && items.length > 1;
  const placed: Placed[] = useMemo(() => {
    const out = geometry.boxes.map((b, index) => ({ ...b, item: items[index], index }));
    if (layout !== 'stack' || !fanned || open) return out;
    // A pile fans out under the pointer: its cards side by side, upright, room kept for its count.
    const shown = out.filter((b) => !b.hidden);
    const w = shown[0]?.w ?? 0;
    const room = width >= 2 * w + COUNT_ROOM ? width - COUNT_ROOM : width;
    const step =
      shown.length > 1 ? Math.max(0, Math.min(w + 14, (room - w) / (shown.length - 1))) : 0;
    return out.map((b) =>
      b.hidden ? b : { ...b, x: Math.round(Math.max(0, b.index * step)), y: 0, r: 0 },
    );
  }, [geometry.boxes, items, layout, fanned, open, width]);
  const badge = pile ? pileBadge(placed, width, fanned) : null;

  const { setNodeRef, isOver } = useDroppable({
    id: dndId.container(container.id),
    data: { type: 'container', container: container.id },
  });

  const dragging = drag.active?.type === 'item';
  const keep = dragging ? drag.moving : NO_KEEP;
  const variant = VARIANTS[layout] ?? 'tile';
  const fitted = fitsPaperToWords(look);
  // What a card dragged here would look like (the lifted card takes this shape, dnd/slot.ts).
  const slot: SlotAttrs = {
    'data-variant': natural ? 'tile' : variant,
    'data-natural': natural ? '' : undefined,
    'data-fitted': fitted ? '' : undefined,
  };

  if (!items.length) {
    return (
      <div ref={measure} data-field="" className="relative w-full">
        <div
          ref={setNodeRef}
          data-container={container.id}
          role="listbox"
          aria-label={label}
          data-over={isOver && dragging ? '' : undefined}
          data-quiet={quiet ? '' : undefined}
          data-dragging={dragging ? '' : undefined}
          className="page-empty-zone"
          {...slot}
        >
          {empty}
        </div>
      </div>
    );
  }

  const cells = (visible: Placed[], origin: SnapOrigin) =>
    visible.map((p) => (
      <Cell
        key={p.item.id}
        placed={p}
        origin={origin}
        container={container.id}
        natural={natural}
        variant={variant}
        fitted={fitted}
        captions={showsCaptions(look)}
        numbered={layout === 'filmstrip'}
        moving={dragging && drag.moving.has(p.item.id)}
        stack={stacks?.get(p.item.id)}
      />
    ));

  if (scrolls) {
    return (
      <div ref={measure} data-field="" className="relative w-full">
        <Strip
          id={container.id}
          label={label}
          width={geometry.width}
          height={geometry.height}
          film={layout === 'film' ? 'film' : layout === 'filmstrip' ? 'filmstrip' : null}
          roll={
            layout === 'filmstrip'
              ? filmstripLabel(
                  page.containers.findIndex((c) => c.id === container.id) + 1,
                  (page.collection?.name as string | undefined) ?? label,
                )
              : null
          }
          dropRef={setNodeRef}
          over={isOver && dragging}
          placed={placed}
          render={cells}
          keep={keep}
          slot={slot}
        />
      </div>
    );
  }
  const stack = layout === 'stack';
  const inField = (target: EventTarget | null) =>
    target instanceof Element &&
    target.closest('[data-container]')?.getAttribute('data-container') === container.id;
  return (
    <div ref={measure} data-field="" className="relative w-full">
      <Wrap
        id={container.id}
        label={label}
        height={geometry.height}
        dropRef={setNodeRef}
        over={isOver && dragging}
        scroller={scroller}
        placed={placed}
        render={cells}
        stack={stack}
        fanned={stack && fanned && !open}
        open={open}
        onFan={setFanned}
        listLayout={layout === 'list'}
        keep={keep}
        slot={slot}
        more={moreButton}
      />
      {badge && (
        <button
          ref={moreButton}
          type="button"
          className="page-stack-more"
          aria-expanded={false}
          aria-label={t('page.layout.pileOpen', { count: items.length })}
          data-beside={badge.beside ? '' : undefined}
          style={{ left: badge.x, top: badge.y }}
          onClick={(e) => toggleStack(true, e)}
          // Back to the pile it stays fanned; anywhere else it folds.
          onMouseEnter={() => setFanned(true)}
          onMouseLeave={(e) => !inField(e.relatedTarget) && setFanned(false)}
          onBlur={(e) => !inField(e.relatedTarget) && setFanned(false)}
        >
          <Layers className="size-3" aria-hidden />
          {items.length}
        </button>
      )}
      {open && (
        <button
          ref={foldButton}
          type="button"
          className="page-stack-fold"
          aria-expanded
          onClick={(e) => toggleStack(false, e)}
        >
          <Layers className="size-3.5" aria-hidden />
          {t('page.layout.stack')}
        </button>
      )}
    </div>
  );
}

type SlotAttrs = {
  'data-variant': TileVariant;
  'data-natural': '' | undefined;
  'data-fitted': '' | undefined;
};

function Wrap({
  id,
  label,
  height,
  dropRef,
  over,
  scroller,
  placed,
  render,
  stack,
  fanned,
  open,
  onFan,
  listLayout,
  keep,
  slot,
  more,
}: {
  id: string;
  label: string;
  height: number;
  dropRef(el: HTMLElement | null): void;
  over: boolean;
  scroller: React.RefObject<HTMLDivElement | null>;
  /** "N more" beside the stack: going to it keeps the fan open (it sits past the fan's end). */
  more: React.RefObject<HTMLButtonElement | null>;
  placed: Placed[];
  render(visible: Placed[], origin: SnapOrigin): ReactNode;
  stack: boolean;
  fanned: boolean;
  open: boolean;
  onFan(on: boolean): void;
  listLayout: boolean;
  /** Cards drawn wherever they are (a dragged card stays mounted for dnd-kit). */
  keep: ReadonlySet<string>;
  slot: SlotAttrs;
}) {
  const content = useRef<HTMLDivElement>(null);
  const viewport = useFieldViewport(scroller, content);
  const origin = useSnapOrigin(content);
  const top = viewport.top - OVERSCAN;
  const bottom = viewport.top + Math.max(viewport.height, 800) + OVERSCAN;
  // Cards under a closed stack are not drawn: no click, tap or arrow key can reach them.
  const visible = placed.filter(
    (p) => keep.has(p.item.id) || (!p.hidden && p.y + p.h >= top && p.y <= bottom),
  );
  // The cards of the next two screens load their pictures ahead (one screen back, too).
  const reach = Math.max(viewport.height, 600);
  const step = Math.round(viewport.top / 400);
  const ahead = useMemo(
    () =>
      placed
        .filter(
          (p) =>
            !p.hidden &&
            ((p.y > bottom && p.y <= bottom + 2 * reach) ||
              (p.y + p.h < top && p.y + p.h >= top - reach)),
        )
        .map((p) => p.item),
    [placed, step, reach],
  );
  useLookAhead(ahead);
  // On a touch screen the first tap on a closed stack fans it out instead of opening a card; a
  // tap anywhere else folds it again.
  const tapToFan = useRef(false);
  const [touchFan, setTouchFan] = useState(false);
  useEffect(() => {
    if (!touchFan) return;
    const away = (e: PointerEvent) => {
      if (content.current?.contains(e.target as Node)) return;
      setTouchFan(false);
      onFan(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [touchFan, onFan]);
  const fan = stack && !open;
  const toMore = (e: { relatedTarget: EventTarget | null }) =>
    e.relatedTarget instanceof Node && Boolean(more.current?.contains(e.relatedTarget));
  return (
    <div
      ref={(el) => {
        content.current = el;
        dropRef(el);
      }}
      data-container={id}
      data-over={over ? '' : undefined}
      data-fanned={fanned ? '' : undefined}
      data-open={open ? '' : undefined}
      role="listbox"
      aria-multiselectable
      aria-label={label}
      className={cn('page-field relative', stack && 'page-stack', listLayout && 'page-list')}
      style={{ height }}
      {...slot}
      onMouseEnter={fan ? () => !touchFan && onFan(true) : undefined}
      onMouseLeave={fan ? (e) => !touchFan && !toMore(e) && onFan(false) : undefined}
      onFocus={fan ? () => onFan(true) : undefined}
      onBlur={fan ? (e) => !touchFan && !toMore(e) && onFan(false) : undefined}
      onPointerDownCapture={
        fan
          ? (e) => {
              tapToFan.current = e.pointerType === 'touch' && !fanned;
            }
          : undefined
      }
      onMouseDownCapture={fan ? (e) => tapToFan.current && e.stopPropagation() : undefined}
      onClickCapture={
        fan
          ? (e) => {
              if (!tapToFan.current) return;
              tapToFan.current = false;
              e.stopPropagation();
              e.preventDefault();
              setTouchFan(true);
              onFan(true);
            }
          : undefined
      }
    >
      {render(visible, origin)}
    </div>
  );
}

function Strip({
  id,
  label,
  width,
  height,
  film,
  roll,
  dropRef,
  over,
  placed,
  render,
  keep,
  slot,
}: {
  id: string;
  label: string;
  width: number;
  height: number;
  /** A film strip, or the compact one (F10) with its roll label. */
  film: 'film' | 'filmstrip' | null;
  roll: string | null;
  dropRef(el: HTMLElement | null): void;
  over: boolean;
  placed: Placed[];
  render(visible: Placed[], origin: SnapOrigin): ReactNode;
  keep: ReadonlySet<string>;
  slot: SlotAttrs;
}) {
  const el = useRef<HTMLDivElement | null>(null);
  // The cells' own box inside the strip: where it starts against the device pixels.
  const cellsBox = useRef<HTMLDivElement>(null);
  const origin = useSnapOrigin(cellsBox);
  const [view, setView] = useState({ left: 0, width: 1200, max: 0 });
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      setView({
        left: node.scrollLeft,
        width: node.clientWidth || 1200,
        max: Math.max(0, node.scrollWidth - node.clientWidth),
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    node.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(node);
    return () => {
      node.removeEventListener('scroll', schedule);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [width]);
  const atStart = view.left <= 2;
  const atEnd = view.left >= view.max - 2;
  const scrollBy = (dir: -1 | 1) =>
    el.current?.scrollBy({ left: dir * Math.max(240, view.width * 0.8), behavior: 'smooth' });
  const left = view.left - OVERSCAN;
  const right = view.left + view.width + OVERSCAN;
  const visible = placed.filter((p) => keep.has(p.item.id) || (p.x + p.w >= left && p.x <= right));
  // The next two widths of the strip load their pictures ahead.
  const stepX = Math.round(view.left / 400);
  const ahead = useMemo(
    () =>
      placed
        .filter(
          (p) =>
            (p.x > right && p.x <= right + 2 * view.width) ||
            (p.x + p.w < left && p.x + p.w >= left - view.width),
        )
        .map((p) => p.item),
    [placed, stepX, view.width],
  );
  useLookAhead(ahead);
  return (
    <div
      className={cn(
        'page-strip-wrap group/strip relative',
        film === 'film' && 'page-film',
        film === 'filmstrip' && 'page-filmstrip',
      )}
    >
      {roll && (
        <p className="page-filmstrip-label" aria-hidden>
          {roll}
        </p>
      )}
      <div
        ref={(node) => {
          el.current = node;
          dropRef(node);
        }}
        data-container={id}
        data-scrolls=""
        data-over={over ? '' : undefined}
        data-fade-start={atStart ? undefined : ''}
        data-fade-end={atEnd ? undefined : ''}
        role="listbox"
        aria-multiselectable
        aria-label={label}
        className="page-strip"
        {...slot}
      >
        <div
          className="page-strip-content relative min-w-full"
          style={{ width: `calc(${width}px + 2 * var(--strip-inset))`, height }}
        >
          <div ref={cellsBox} className="absolute inset-y-0 left-(--strip-inset)" style={{ width }}>
            {render(visible, origin)}
          </div>
        </div>
      </div>
      {view.max > 0 && (
        <>
          <StripArrow dir={-1} hidden={atStart} onClick={() => scrollBy(-1)} />
          <StripArrow dir={1} hidden={atEnd} onClick={() => scrollBy(1)} />
        </>
      )}
    </div>
  );
}

function StripArrow({ dir, hidden, onClick }: { dir: -1 | 1; hidden: boolean; onClick(): void }) {
  const Icon = dir < 0 ? ChevronLeft : ChevronRight;
  const label = dir < 0 ? t('page.strip.back') : t('page.strip.more');
  return (
    <Tip label={label}>
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        data-hidden={hidden ? '' : undefined}
        className={cn('page-strip-arrow', dir < 0 ? 'left-1 md:-left-3' : 'right-1 md:-right-3')}
      >
        <Icon className="size-4" aria-hidden strokeWidth={2.25} />
      </button>
    </Tip>
  );
}

const Cell = memo(function Cell({
  placed,
  origin,
  container,
  natural,
  variant,
  fitted,
  captions,
  numbered,
  moving,
  stack,
}: {
  placed: Placed;
  /** Where its row starts against the device pixels: the cell is drawn snapped to them. */
  origin: SnapOrigin;
  container: string;
  natural: boolean;
  variant: TileVariant;
  fitted: boolean;
  captions: boolean;
  /** A compact film strip's frame: its number in a corner. */
  numbered: boolean;
  moving: boolean;
  /** This cell stands for a stack: a plain click or Return opens its sheet. */
  stack?: StackEntry;
}) {
  const { selection, onPointer, onOpen, onActivate } = useItemHandlers();
  const { style: pageStyle } = usePage();
  const stackId = stack?.stack.id;
  // A plain click or key on the card opens the stack; one on the card's own controls (the hover
  // bar, the select circle) is theirs. Capture phase, so the card's own click never opens it.
  const plain = (e: React.MouseEvent | React.KeyboardEvent) =>
    !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && !ownControl(e);
  const ownControl = (e: React.MouseEvent | React.KeyboardEvent) => {
    const control = (e.target as Element).closest?.(STACK_CELL_CONTROL);
    return Boolean(control && e.currentTarget.contains(control));
  };
  const openStack = stackId
    ? (e: React.MouseEvent) => {
        if (e.button !== 0 || !plain(e)) return;
        e.preventDefault();
        e.stopPropagation();
        routeTo({ stack: stackId, item: null });
      }
    : undefined;
  const keyStack = stackId
    ? (e: React.KeyboardEvent) => {
        if ((e.key !== 'Enter' && e.key !== ' ') || !plain(e)) return;
        e.preventDefault();
        e.stopPropagation();
        routeTo({ stack: stackId, item: null });
      }
    : undefined;
  const { item } = placed;
  // The model's box, drawn with both edges on device pixels; the drag keeps the model's numbers.
  const box = snapBox(placed, origin);
  const self = useRef<HTMLDivElement | null>(null);
  useSlide(self, box.x, box.y, variant === 'stack');
  // A feature card (Box.mw) is its picture, drawn at its own width with its words beside it in
  // a cell as wide as the line: it lifts, and holds its place while it moves, at the picture's
  // size, not as a banner the line's width (review of round 2: a lifted card 1059 px wide).
  const feature = placed.mw !== undefined;
  const { setNodeRef, listeners } = useDraggable({
    id: dndId.item(item.id),
    data: {
      type: 'item',
      itemId: item.id,
      container,
      width: placed.mw ?? placed.w,
      height: natural && !feature ? placed.h : placed.mh,
      natural,
      variant,
      fitted,
    },
  });
  // The keyboard stays with the library (arrows select, ⌥ arrows move): no keyboard drags here.
  const pointer = pointerOnly(listeners);
  // A stable callback: a new one each render would detach and attach the draggable's node.
  const cellRef = useCallback(
    (el: HTMLDivElement | null) => {
      self.current = el;
      setNodeRef(el);
    },
    [setNodeRef],
  );
  return (
    <div
      ref={cellRef}
      {...pointer}
      data-cell={placed.hidden ? undefined : item.id}
      data-index={placed.index}
      data-moving={moving ? '' : undefined}
      data-stack={stackId}
      data-count={stack ? stack.members.length : undefined}
      onClickCapture={openStack}
      onKeyDownCapture={keyStack}
      aria-hidden={placed.hidden ? true : undefined}
      className={cn('page-cell absolute', placed.hidden && 'page-cell-hidden')}
      style={{
        left: box.x,
        top: box.y,
        rotate: placed.r ? `${placed.r}deg` : undefined,
        // Its placeholder (the slot the lifted card takes, dnd/slot.ts) is the picture's size.
        width: moving && feature ? snapBox({ ...placed, w: placed.mw! }, origin).w : box.w,
        height: box.h,
        zIndex: placed.z,
      }}
    >
      {moving ? (
        <div className="page-placeholder" style={{ height: natural ? box.h : placed.mh }} />
      ) : placed.mw ? (
        // A short row's lone card (layouts.ts fillLine), or a lone photo among the library's
        // cards in "Everything else" (shortColumns): the picture whole and alone, its words
        // beside it, said once. The library card wore its name, or its note, on the photo
        // (review of round 2: "Monstera by the windowMonstera by the window").
        <div className="page-feature" data-feature="">
          <Tile
            item={item}
            width={placed.mw}
            height={placed.mh}
            media={placed.mh}
            fitted={fitted}
            variant={variant}
            captions={false}
            wordsBeside
            selected={selection.has(item.id)}
            onPointer={onPointer}
            onOpen={onOpen}
            onActivate={onActivate}
          />
          <FeatureWords item={item} height={placed.mh} />
        </div>
      ) : natural ? (
        <Card
          item={item}
          width={box.w}
          height={box.h}
          {...cardFace(item, pageStyle)}
          selected={selection.has(item.id)}
          onPointer={onPointer}
          onOpen={onOpen}
          onActivate={onActivate}
        />
      ) : (
        <Tile
          item={item}
          width={box.w}
          height={box.h}
          media={placed.mh}
          fitted={fitted}
          variant={variant}
          captions={captions}
          selected={selection.has(item.id)}
          onPointer={onPointer}
          onOpen={onOpen}
          onActivate={onActivate}
        />
      )}
      {stack && !moving && (
        <span className="page-stack-count">
          <span aria-hidden>{stack.members.length}</span>
          <span className="sr-only">{stackLabel(stack.stack, stack.members.length)}</span>
        </span>
      )}
      {numbered && !moving && (
        <span className="page-filmstrip-no" aria-hidden>
          {frameNumber(placed.index)}
        </span>
      )}
    </div>
  );
});
