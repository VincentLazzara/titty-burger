// The page's block dock (the user, 2026-11-13: "For blocks in pages gutter lets try right"): the
// editors' tool dock (ui/kit/dock) standing at the right of the document, centred in the visible
// part of the window while the page scrolls. Its tiles add the blocks a page is mostly made of
// through the same insert() as the Insert panel, so a block lands after the one the user was last
// on, or at the end of the tab, and takes the focus. The rose "All blocks" opens the Insert panel
// for the rest; the header's Insert button stays as it was.
//
// Where it stands (dockRoom; design review, 2026-11-13): in the gutter beside the document when
// the gutter has room for it; else, from 880 px of page, the document gives up the dock's width at
// its right (a laptop with the sidebar open, a wide page), so the dock is there on 1440 and 1512
// px windows too and never covers the page; below that (a tablet, a phone) there is no dock and
// the header's Insert does the work. It sticks at the middle of the window, never closer than
// 16 px to its top, and the lane is tall enough for it to get there on a short page as on a long
// one, so it does not jump between pages. It takes the page's own colors (data-colors, as the
// header's Insert and Customize do), not the app's theme. The inspector takes the right side, so
// the dock fades out and goes inert while it is open, and comes back when it closes. Like the
// inspector it is a place where nothing drops while it shows: a block or a preset dragged over it
// lands nowhere rather than at the nearest gap. Hidden, it takes nothing, so its empty column in
// a wide window's gutter drops at the nearest gap like the rest of the gutter.
//
// "All blocks" takes the focus when it opens the panel, and gets it back when the panel closes.
// Neither focus is the user's own, so neither shows the tile's tip: a tip would otherwise open
// beside the dock after the rail's X was clicked, and stay there.
import { useDroppable } from '@dnd-kit/core';
import { Blocks, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
} from 'react';
import { t } from '@/messages/t';
import { DockSeparator, DockTool, ToolDock } from '@/ui/kit/dock';
import { usePage } from './context';
import { insertPreset, LAYOUT_ICONS } from './inspector/inserts';
import type { PageTheme } from './look';

/** The dock's drop-free zone; PageDnd drops nothing over an 'inspector' droppable. */
const DOCK_DROP = 'page-dock';

interface DockBlock {
  /** Names the tile (data-dock-insert); not a preset id for the link list. */
  id: string;
  preset: string;
  label: string;
  /** Props over the preset's own (a link list is a row in the links layout). */
  extra?: Record<string, unknown>;
  icon?: LucideIcon;
}

/** Where the dock stands for a page lane this wide: beside the document, in room it makes, or not. */
export type DockRoom = 'gutter' | 'reserve' | 'none';

/**
 * The tray's width (a 44 px tile, 10 px padding, a 1 px border), how far it may reach into the
 * main pane's own padding (at least 24 px) and its gap to the document in the gutter.
 */
const TRAY = 66;
const INTO_PAD = 16;
const GAP = 32;
/** The narrowest page that makes room for the dock: a laptop with the sidebar open is wider. */
export const DOCK_MIN_PAGE = 880;

export function dockRoom(width: number, wide: boolean): DockRoom {
  const doc = wide ? 1500 : 1100;
  if (width >= doc + 2 * (GAP + TRAY - INTO_PAD)) return 'gutter';
  return width >= DOCK_MIN_PAGE ? 'reserve' : 'none';
}

/** The tiles, top to bottom: existing presets, each with its own icon. */
function dockBlocks(): DockBlock[] {
  return [
    { id: 'text-body', preset: 'text-body', label: t('page.dock.text') },
    { id: 'text-heading', preset: 'text-heading', label: t('page.dock.heading') },
    // Notes as one document with named pages (2026-11-29, core/page/notebook.ts).
    { id: 'notebook', preset: 'notebook', label: t('page.dock.notebook') },
    { id: 'row-row', preset: 'row-row', label: t('page.dock.row') },
    {
      id: 'row-links',
      preset: 'row-row',
      label: t('page.dock.links'),
      extra: { layout: 'links' },
      icon: LAYOUT_ICONS.links,
    },
    { id: 'divider-line', preset: 'divider-line', label: t('page.dock.divider') },
    { id: 'board', preset: 'board', label: t('page.dock.board') },
  ];
}

export function PageDock({ theme }: { theme?: PageTheme | null }) {
  const { insert, inspector } = usePage();
  const lane = useRef<HTMLDivElement>(null);
  // The room the page has decides where the dock stands; the page root carries it (data-dock), so
  // the document can give up the dock's width (styles.css "The block dock"). Before the first
  // paint, so the document does not ease narrower as the page opens.
  useLayoutEffect(() => {
    const el = lane.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    const stick = el.firstElementChild as HTMLElement | null;
    const place = () => {
      const doc = root.querySelector(':scope > .page-doc');
      const room = dockRoom(el.clientWidth, Boolean(doc?.hasAttribute('data-wide')));
      if (root.dataset.dock !== room) root.dataset.dock = room;
      const tray = stick?.firstElementChild as HTMLElement | null;
      // The tray's height, for the stick's middle and the lane's least height.
      if (tray?.offsetHeight) el.style.setProperty('--page-dock-h', `${tray.offsetHeight}px`);
    };
    place();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    resize?.observe(el);
    const doc = root.querySelector(':scope > .page-doc');
    const wide = typeof MutationObserver === 'undefined' ? null : new MutationObserver(place);
    if (doc) wide?.observe(doc, { attributes: true, attributeFilter: ['data-wide'] });
    return () => {
      resize?.disconnect();
      wide?.disconnect();
      delete root.dataset.dock;
    };
  }, []);
  const hidden = inspector.open;
  const { setNodeRef } = useDroppable({
    id: DOCK_DROP,
    data: { type: 'inspector' },
    disabled: hidden,
  });
  // True from "All blocks" opening the panel until its focus has come back after the close.
  const quiet = useRef(false);
  useEffect(() => {
    // The panel's own effect gives the focus back as it closes, before this one runs.
    if (!hidden) quiet.current = false;
  }, [hidden]);

  // The tile keeps the focus, so closing the panel gives it back here (useInspectorKeys), also
  // after a click that would leave the focus on the page (a Mac does not focus a clicked button).
  const showAll = (e: MouseEvent<HTMLButtonElement>) => {
    quiet.current = true;
    e.currentTarget.focus({ preventScroll: true });
    inspector.show('insert');
  };
  // The tip opens on focus unless the focus handler before it declines (Radix checks
  // defaultPrevented), so a focus that is not the user's is declined.
  const keepTipShut = (e: FocusEvent<HTMLButtonElement>) => {
    if (quiet.current) e.preventDefault();
  };

  return (
    <div
      ref={lane}
      className="page-dock-lane"
      {...(theme ? { ...theme, style: theme.style as CSSProperties } : {})}
    >
      <div
        ref={setNodeRef}
        className="page-dock-stick"
        data-page-dock=""
        data-hidden={hidden ? '' : undefined}
        inert={hidden}
      >
        <ToolDock label={t('page.dock.label')}>
          {dockBlocks().map(({ id, preset, label, extra, icon }) => {
            const p = insertPreset(preset);
            if (!p) return null;
            return (
              <DockTool
                key={id}
                icon={icon ?? p.icon}
                label={label}
                data-dock-insert={id}
                onClick={() => void insert(preset, undefined, extra)}
              />
            );
          })}
          <DockSeparator />
          <DockTool
            icon={Blocks}
            label={t('page.dock.all')}
            tone="more"
            data-inspector-opener=""
            data-dock-insert="all"
            onClick={showAll}
            onFocus={keepTipShut}
          />
        </ToolDock>
      </div>
    </div>
  );
}
