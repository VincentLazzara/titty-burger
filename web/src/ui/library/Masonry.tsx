// The library's placed layouts (WP-10.4, WP-10.23): Masonry, Grid and Justified, virtualized, so
// only cards near the viewport exist. The grid lives (WP-10.13, ADR-0013 §4): cells slide to
// their new places when items move or the layout changes (a morph over --dur-slow, none under
// reduced motion), a new item pops in where it lands, and an item that leaves fades out where it
// was. A card that fades out is inert; a card that arrives out of view just appears when it is
// scrolled to. Date stamps (R-14) are placed cells of their own that nothing selects or opens.
// Every box is drawn on whole device pixels wherever the grid starts (round 3, v2-grid: the text
// above it left cards at y + 0.2, and their edges were antialiased; lib/snap.ts).
import type { Row } from '@saver/extension/sync/merge';
import {
  memo,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import { snapBox, useSnapOrigin } from '@/lib/snap';
import { useApp } from '@/ui/app/context';
import type { Fit } from '@/ui/faces/ids';
import { entryId, entryItem, itemEntries, itemName, type Entry } from '@/ui/layout/entries';
import { moveIn } from '@/ui/layout/nav';
import type { Stamp } from '@/ui/layout/stamps';
import { Card, cardHeight, cardKind } from './Card';
import { useCardDragProps } from './drag';
import { StackCard, stackCardHeight, stackLabel } from './stacks/StackCard';
import {
  gridLayout,
  justifiedAspect,
  justifiedLayout,
  masonry,
  type MasonryLayout,
  type PlacedStamp,
} from './layout';
import { aspect, cardAsset, useLookAhead } from './media';
import { useViewport } from './useViewport';

export type Mover = (from: number, dir: 'up' | 'down' | 'left' | 'right') => number;

/** The masonry gap before Display settings (R-15 makes it 22 by default). */
export const GAP = 22;
const OVERSCAN = 900;
/** More changes than this at once (a new scope, a search) just redraw; fewer animate. */
const ANIMATED_CHANGES = 12;
/** The name line under a Grid plate (Show names). */
export const NAME_LINE = 28;
/** Below this width a phone keeps two columns whatever the card size. */
const PHONE = 640;

interface Ghost {
  entry: Entry;
  place: { x: number; y: number; w: number; h: number };
  /** When it left (performance.now()). */
  at: number;
}
const GHOST_MS = 600;

type Corner = { x: number; y: number };
/**
 * Where a cell is drawn: the model's place in `transform` (which slides when the layout changes,
 * .masonry-cell) and the snap to device pixels in `translate`, which does not slide: a grid that
 * starts at a new fraction (a resize, a font that loads) moves its cards there at once.
 */
const at = (place: Corner, box: Corner): React.CSSProperties => {
  const dx = box.x - place.x;
  const dy = box.y - place.y;
  return {
    transform: `translate(${place.x}px, ${place.y}px)`,
    translate: dx || dy ? `${dx}px ${dy}px` : undefined,
  };
};

export interface ViewProps {
  items: Row[];
  selection: ReadonlySet<string>;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  /** A plain click on an item (it opens; with a modifier key it only selects). */
  onActivate?(e: React.MouseEvent, item: Row): void;
  scroller: RefObject<HTMLElement | null>;
  cardWidth: number;
  /** Arrow-key movement in this view's geometry, set by the view. */
  nav: MutableRefObject<Mover | null>;
}

export type PlacedMode = 'masonry' | 'grid' | 'justified';

export interface PlacedGridProps {
  entries: readonly Entry[];
  mode: PlacedMode;
  /** Card target width (R-16). */
  size: number;
  gap: number;
  names: boolean;
  stamps?: readonly Stamp[];
  selection: ReadonlySet<string>;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
  scroller: RefObject<HTMLElement | null>;
  nav: MutableRefObject<Mover | null>;
  /** Something in the first column above the cards (the older quick note). */
  leading?: ReactNode;
  leadingHeight?: number;
}

export function PlacedGrid({
  entries,
  mode,
  size,
  gap,
  names,
  stamps = [],
  selection,
  onPointer,
  onOpen,
  onActivate,
  scroller,
  nav,
  leading,
  leadingHeight = 0,
}: PlacedGridProps) {
  const { library } = useApp();
  const content = useRef<HTMLDivElement>(null);
  // Cards that render in the first moments of a view settle in, one after another; cards that
  // scroll in later just appear. A card keeps its entrance until it has played out, whatever
  // renders meanwhile.
  const [born] = useState(() => performance.now());
  const entering = performance.now() - born < 700;
  const entrance = useRef(new Map<string, 'playing' | 'done'>());
  const viewport = useViewport(scroller, content);
  // Where the grid starts against the device pixels: each box is drawn snapped to them.
  const origin = useSnapOrigin(content);
  // Arrivals and departures since the last render, found from the entry ids (not from what
  // scrolled into view). Ghosts of departed cards stay until their fade ends.
  const known = useRef<{ ids: Set<string>; places: Map<string, Ghost> } | null>(null);
  const arriving = useRef(new Set<string>());
  const ghosts = useRef(new Map<string, Ghost>());
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const width = Math.max(viewport.width, 200);
  // A phone keeps two columns whatever the card size.
  const target = viewport.width < PHONE ? Math.min(size, 160) : size;
  const starts = useMemo(() => stamps.map((s) => s.before), [stamps]);
  const layout: MasonryLayout = useMemo(() => {
    if (mode === 'grid')
      return gridLayout(entries.length, {
        width,
        size: target,
        gap,
        nameLine: names ? NAME_LINE : 0,
        named: (i) => gridLabel(entries[i]) !== null,
        stamps: starts,
      });
    if (mode === 'justified')
      return justifiedLayout(
        entries.map((e) => {
          const item = entryItem(e);
          return justifiedAspect(aspect(cardAsset(item, library.assets.get(item.id))));
        }),
        { width, size: target, gap, stamps: starts },
      );
    return masonry(
      entries.length,
      (i, w) => {
        const e = entries[i];
        const item = entryItem(e);
        if (e.kind === 'stack')
          return stackCardHeight(
            cardHeight(item, library.assets.get(item.id), w, { fit: 'natural', names: false }),
            { names },
          );
        return cardHeight(item, library.assets.get(item.id), w, { fit: 'natural', names });
      },
      width,
      target,
      gap,
      leading ? [leadingHeight + gap] : [],
      { stamps: starts, balance: true },
    );
  }, [mode, entries, library.assets, width, target, gap, names, starts, leading, leadingHeight]);
  const ids = useMemo(() => new Set(entries.map(entryId)), [entries]);
  const previous = known.current;
  if (previous && previous.ids !== ids) {
    const added = entries.filter((e) => !previous.ids.has(entryId(e)));
    const gone = [...previous.ids].filter((id) => !ids.has(id));
    if (!entering && added.length + gone.length <= ANIMATED_CHANGES) {
      for (const e of added) arriving.current.add(entryId(e));
      for (const id of gone) {
        const ghost = previous.places.get(id);
        if (ghost) ghosts.current.set(id, { ...ghost, at: performance.now() });
      }
    }
    for (const e of added) ghosts.current.delete(entryId(e));
  }
  for (const [id, ghost] of ghosts.current)
    if (performance.now() - ghost.at > GHOST_MS) ghosts.current.delete(id);
  const places = new Map<string, Ghost>();
  for (const p of layout.placed)
    places.set(entryId(entries[p.index]), { entry: entries[p.index], place: p, at: 0 });
  known.current = { ids, places };
  // A ghost whose fade never ends (reduced motion, a hidden tab) is cleared all the same.
  const ghostCount = ghosts.current.size;
  useEffect(() => {
    if (!ghostCount) return;
    const timer = setTimeout(redraw, GHOST_MS + 50);
    return () => clearTimeout(timer);
  }, [ghostCount]);
  nav.current = (from, dir) => moveIn(layout, from, dir);
  const top = viewport.top - OVERSCAN;
  const bottom = viewport.top + viewport.height + OVERSCAN;
  const visible = layout.placed.filter((p) => p.y + p.h >= top && p.y <= bottom);
  // The next two screens below the drawn cards (one above) load their pictures ahead, so a card
  // has its picture when it is drawn.
  const reach = Math.max(viewport.height, 600);
  const ahead = useMemo(
    () =>
      layout.placed
        .filter(
          (p) =>
            (p.y > bottom && p.y <= bottom + 2 * reach) ||
            (p.y + p.h < top && p.y + p.h >= top - reach),
        )
        .map((p) => entryItem(entries[p.index])),
    // Recomputed every 400 px of scrolling, not every frame.
    [layout, entries, Math.round(viewport.top / 400), reach],
  );
  useLookAhead(ahead);
  // An arrival nobody sees now has nothing to show: it must not pop in when scrolled to later.
  if (arriving.current.size) {
    const shown = new Set(visible.map((p) => entryId(entries[p.index])));
    for (const id of arriving.current) if (!shown.has(id)) arriving.current.delete(id);
  }
  const labels = new Map(stamps.map((s) => [s.before, s]));
  const fit: Fit = mode === 'grid' ? 'cell' : mode === 'justified' ? 'fill' : 'natural';
  const face = (entry: Entry, w: number, h: number, live: boolean): ReactNode =>
    entry.kind === 'stack' ? (
      <StackCard
        stack={entry.stack}
        members={entry.members}
        width={w}
        height={h}
        names={mode === 'masonry' ? names : false}
        selection={live ? selection : NONE}
        onPointer={live ? onPointer : noop}
        onActivate={live ? onActivate : undefined}
      />
    ) : live ? (
      <PlacedCard
        item={entry.item}
        width={w}
        height={h}
        fit={fit}
        names={names}
        selection={selection}
        onPointer={onPointer}
        onOpen={onOpen}
        onActivate={onActivate}
      />
    ) : (
      <Card
        item={entry.item}
        width={w}
        height={h}
        fit={fit}
        names={names}
        selected={false}
        onPointer={noop}
        onOpen={noop}
      />
    );
  const plate = mode === 'grid' ? (layout as { cell?: number }).cell : undefined;
  /** A cell's face height: a Grid plate's square, else the cell's own (both snapped). */
  const faceHeight = (p: { x: number; y: number; w: number; h: number }) =>
    snapBox(plate === undefined ? p : { ...p, h: plate }, origin).h;
  const lead = snapBox({ x: 0, y: 0, w: layout.cardWidth, h: 0 }, origin);
  return (
    <div
      ref={content}
      data-view={mode}
      role="listbox"
      aria-multiselectable
      className="placed-grid relative"
      style={{ height: layout.height }}
    >
      {leading && (
        <div className="absolute" style={{ left: lead.x, top: lead.y, width: lead.w }}>
          {leading}
        </div>
      )}
      {layout.stamps
        .filter((s) => s.y + s.h >= top && s.y <= bottom)
        .map((s) => (
          <DateStamp
            key={`stamp-${labels.get(s.before)?.key}-${s.before}`}
            stamp={{ ...s, ...snapBox(s, origin) }}
            mode={mode}
          >
            {labels.get(s.before)?.label}
          </DateStamp>
        ))}
      {[...ghosts.current.values()].map(({ entry, place }) =>
        place.y + place.h >= top && place.y <= bottom ? (
          <div
            key={`ghost-${entryId(entry)}`}
            aria-hidden
            inert
            className="masonry-cell absolute"
            style={at(place, snapBox(place, origin))}
          >
            <div
              className="card-leave"
              onAnimationEnd={(e) => {
                if (e.target !== e.currentTarget) return;
                ghosts.current.delete(entryId(entry));
                redraw();
              }}
            >
              {face(entry, snapBox(place, origin).w, faceHeight(place), false)}
            </div>
          </div>
        ) : null,
      )}
      {visible.map((p) => {
        const entry = entries[p.index];
        const id = entryId(entry);
        if (entering && !entrance.current.has(id)) entrance.current.set(id, 'playing');
        const playing = entrance.current.get(id) === 'playing';
        const arrives = !playing && arriving.current.has(id);
        const box = snapBox(p, origin);
        return (
          <div
            key={id}
            data-cell=""
            data-entry={id}
            className="masonry-cell absolute"
            style={at(p, box)}
          >
            <div
              className={playing ? 'card-in' : arrives ? 'card-arrive' : undefined}
              style={playing ? { animationDelay: `${Math.min(p.index, 18) * 28}ms` } : undefined}
              onAnimationEnd={(e) => {
                if (e.target !== e.currentTarget) return;
                entrance.current.set(id, 'done');
                arriving.current.delete(id);
              }}
            >
              {face(entry, box.w, faceHeight(p), true)}
              {plate !== undefined && names && gridLabel(entry) !== null && (
                <div className="grid-name" style={{ width: box.w }}>
                  {gridLabel(entry)}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A live card: it drags (with the selection) and takes cards dropped on it to stack (C13). */
const PlacedCard = memo(function PlacedCard({
  item,
  selection,
  ...props
}: {
  item: Row;
  width: number;
  height: number;
  fit: Fit;
  names: boolean;
  selection: ReadonlySet<string>;
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
}) {
  const dragProps = useCardDragProps(item, selection);
  return <Card {...props} item={item} selected={selection.has(item.id)} dragProps={dragProps} />;
});

const NONE: ReadonlySet<string> = new Set();

/**
 * A Grid plate's name line (R-19): the name of a picture, whose face shows no words; a face that
 * carries its own words (a placard, a note, a catalog plate) leaves the line empty, not twice.
 */
function gridName(item: Row): string | null {
  return cardKind(item) === 'image' ? itemName(item) : null;
}

/** What a Grid cell writes on its name line (null: the card carries its own words). */
function gridLabel(entry: Entry): string | null {
  return entry.kind === 'stack'
    ? stackLabel(entry.stack, entry.members.length)
    : gridName(entry.item);
}

/** A date stamp (R-14): a masonry cell, or the label in a line's top margin. */
function DateStamp({
  stamp,
  mode,
  children,
}: {
  stamp: PlacedStamp;
  mode: PlacedMode;
  children: ReactNode;
}) {
  return (
    <div
      aria-hidden
      data-stamp={mode === 'masonry' ? 'cell' : 'margin'}
      className="date-stamp absolute"
      style={{
        transform: `translate(${stamp.x}px, ${stamp.y}px)`,
        width: stamp.w,
        height: stamp.h,
      }}
    >
      <span>{children}</span>
    </div>
  );
}

/** The library's masonry of items (the view before Display settings; tests and older callers). */
export function Masonry({
  items,
  cardWidth,
  leading,
  leadingHeight = 0,
  ...props
}: ViewProps & { leading?: ReactNode; leadingHeight?: number }) {
  const entries = useMemo(() => itemEntries(items), [items]);
  return (
    <PlacedGrid
      {...props}
      entries={entries}
      mode="masonry"
      size={cardWidth}
      gap={GAP}
      names
      leading={leading}
      leadingHeight={leadingHeight}
    />
  );
}

const noop = () => {};
