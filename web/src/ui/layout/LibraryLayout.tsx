// The library's items in the view's Display layout (WP-10.23, contract C12; R-13 to R-16, R-24):
// Grid, Masonry, Justified, List or Film, with light date stamps, the shared click handler (⌘ or
// Ctrl toggles, Shift selects a range from the anchor in the order shown) and the card size the
// user pinches (ctrl+wheel, ×1.08 a notch), steps with + and − while the grid has the focus, or
// drags in the Display panel. A size change shows at once and is stored when the gesture rests.
import type { Row } from '@saver/extension/sync/merge';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import { DEFAULT_VIEW_KEY } from '@/prefs/prefs';
import { useApp } from '@/ui/app/context';
import { previewSize, usePreviewSize } from '@/ui/display/preview';
import {
  clampSize,
  SIZE_STEP,
  SIZED,
  useDisplay,
  type DisplaySettings,
} from '@/ui/display/settings';
import { PlacedGrid, type Mover } from '@/ui/library/Masonry';
import { FilmView } from '@/ui/views/FilmView';
import { ListView } from '@/ui/views/ListView';
import { entryItem, type Entry } from './entries';
import { stampDate, stampsFor } from './stamps';
import '@/styles/layout.css';

export interface LibraryLayoutProps {
  entries: readonly Entry[];
  display: DisplaySettings;
  /** The view whose settings these are (`home`, `type:images`, …); null for none. */
  viewKey: string | null;
  selection: ReadonlySet<string>;
  onOpen(item: Row): void;
  /** The shared click handler: a plain click opens, ⌘/Ctrl toggles, Shift selects a range. */
  onCardClick(e: React.MouseEvent, item: Row): void;
  /** Above the items (the capture bar). */
  leading?: ReactNode;
  /** A press on a card, before its click (where the keyboard starts, a right-click's selection). */
  onPointer?(e: React.MouseEvent, item: Row): void;
  /** The scroll area; the nearest one that scrolls when not given. */
  scroller?: RefObject<HTMLElement | null>;
  /** The arrow keys' movement in this layout, set by the layout (entry indexes). */
  nav?: MutableRefObject<Mover | null>;
  /** The clock the date stamps are read at (tests). */
  now?: number;
}

/** How long a size gesture rests before it is stored, in ms. */
const SIZE_SETTLE_MS = 450;

const editable = (el: EventTarget | null) =>
  el instanceof Element &&
  Boolean(el.closest('input, textarea, select, [contenteditable="true"], [role="slider"]'));

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let up = el?.parentElement ?? null; up; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (overflowY === 'auto' || overflowY === 'scroll') return up;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

export function LibraryLayout({
  entries,
  display,
  viewKey,
  selection,
  onOpen,
  onCardClick,
  leading,
  onPointer,
  scroller,
  nav,
  now,
}: LibraryLayoutProps) {
  const { calendar } = useApp();
  const { set } = useDisplay(viewKey);
  const key = viewKey ?? DEFAULT_VIEW_KEY;
  const root = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLElement | null>(null);
  const ownNav = useRef<Mover | null>(null);
  useLayoutEffect(() => {
    if (!scroller) own.current = scrollParent(root.current);
  }, [scroller]);
  const scroll = scroller ?? own;
  const moves = nav ?? ownNav;

  const live = usePreviewSize(key);
  const size = clampSize(live ?? display.size);
  const sized = SIZED.has(display.layout);
  const rows = useMemo(() => entries.map(entryItem), [entries]);
  const stamps = useMemo(
    () =>
      stampsFor(
        rows,
        { sort: display.sort, dates: display.dates, layout: display.layout },
        now ?? Date.now(),
        calendar,
      ),
    [rows, display.sort, display.dates, display.layout, now, calendar],
  );

  // A size gesture: the grid follows at once; the settings take it when it rests.
  const pending = useRef<{ size: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const store = useRef(set);
  store.current = set;
  const resize = useCallback(
    (factor: number) => {
      const from = pending.current?.size ?? size;
      const next = clampSize(from * factor);
      if (pending.current) clearTimeout(pending.current.timer);
      previewSize(key, next);
      pending.current = {
        size: next,
        timer: setTimeout(() => {
          pending.current = null;
          store.current({ size: next });
          previewSize(key, undefined);
        }, SIZE_SETTLE_MS),
      };
    },
    [key, size],
  );
  // Leaving the view stores a gesture that has not rested yet.
  useEffect(
    () => () => {
      if (!pending.current) return;
      clearTimeout(pending.current.timer);
      store.current({ size: pending.current.size });
      pending.current = null;
      previewSize(key, undefined);
    },
    [key],
  );

  // Pinch on a trackpad (and ctrl+wheel): the page must not zoom, the cards do.
  useEffect(() => {
    const el = root.current;
    if (!el || !sized) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const notches = Math.max(-3, Math.min(3, -e.deltaY / 100));
      resize(Math.pow(SIZE_STEP, notches));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [sized, resize]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!sized || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return;
    if (e.key === '+' || e.key === '=') resize(SIZE_STEP);
    else if (e.key === '-' || e.key === '_') resize(1 / SIZE_STEP);
    else return;
    e.preventDefault();
  };

  const pointer = onPointer ?? noop;
  let body: ReactNode;
  if (display.layout === 'list')
    body = (
      <ListView
        items={rows}
        selection={selection}
        onPointer={pointer}
        onOpen={onOpen}
        onActivate={onCardClick}
        scroller={scroll}
        cardWidth={size}
        nav={moves}
        density={display.list}
        stamps={stamps}
        dateOf={(item) => stampDate(item, display.sort === 'updated' ? 'updated' : 'newest')!}
      />
    );
  else if (display.layout === 'film')
    body = (
      <FilmView
        items={rows}
        selection={selection}
        onPointer={pointer}
        onOpen={onOpen}
        onActivate={onCardClick}
        scroller={scroll}
        cardWidth={size}
        nav={moves}
        collectionId={null}
      />
    );
  else
    body = (
      <PlacedGrid
        entries={entries}
        mode={display.layout}
        size={size}
        gap={display.gap}
        names={display.names}
        stamps={stamps}
        selection={selection}
        onPointer={pointer}
        onOpen={onOpen}
        onActivate={onCardClick}
        scroller={scroll}
        nav={moves}
      />
    );
  return (
    <div
      ref={root}
      data-library-layout={display.layout}
      data-size={sized ? size : undefined}
      className="library-layout"
      onKeyDown={onKeyDown}
    >
      {leading && <div className="library-leading">{leading}</div>}
      {body}
    </div>
  );
}

const noop = () => {};
