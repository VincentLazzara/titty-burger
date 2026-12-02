// The rail's collections (2026-11-21, mockup C; R-08): the top-level collections as icon tiles,
// the first RAIL_COLLECTIONS in the sidebar's order; children never take a slot. A parent's tile
// carries a small count of its children and opens a flyout menu to its right: on a 150 ms hover,
// on focus and ArrowRight, or on a click of the count. The menu's first row is the parent itself
// (in its title style), then each child with its glyph and count (grandchildren indented), then
// "New subcollection". It closes 300 ms after the pointer leaves the tile and the menu, on Escape
// (the focus goes back to the tile), on navigation and on a click outside. Every row takes dropped
// cards, as the tiles do. A tile without children keeps its tooltip (R-57).
import type { Row } from '@saver/extension/sync/merge';
import { Plus } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { useCollectionDrop } from '@/ui/home/drop';
import { useCollectionDropTarget } from './drag/useCollectionDropTarget';
import { Tip } from '@/ui/kit/popover';
import { IconTile, useCollectionIcon } from '@/ui/look/CollectionIcon';
import { StyledTitle } from '@/ui/page/TitleDisplay';
import { collectionCount } from './counts';
import { act } from './organize/errors';
import { NameDialog } from './organize/NameDialog';
import '@/styles/sidebar_icons.css';

/** How long the pointer rests on a parent's tile before its menu opens, and leaves before it closes. */
export const FLYOUT_OPEN_MS = 150;
export const FLYOUT_CLOSE_MS = 300;
/** The rail's tiles, in px. */
export const RAIL_TILE = 38;

const hrefOf = (id: string) => `#/c/${encodeURIComponent(id)}`;

/** The rail's tile for a top-level collection: a link with its icon; a parent's opens its menu. */
export function RailCollection({ collection, active }: { collection: Row; active: boolean }) {
  const { library } = useApp();
  const kids = library.index.children(collection.id);
  return kids.length ? (
    <RailParent collection={collection} active={active} kids={kids} />
  ) : (
    <RailLeaf collection={collection} active={active} />
  );
}

function RailTileMark({ collection }: { collection: Row }) {
  const name = collection.name as string;
  const { icon, fg, bg } = useCollectionIcon(collection.id, name);
  return (
    <IconTile
      icon={icon}
      colors={{ fg, bg }}
      size={RAIL_TILE}
      name={name}
      className="sb-rail-tile"
      style={{ '--ci-ring': fg } as CSSProperties}
    />
  );
}

function RailLeaf({ collection, active }: { collection: Row; active: boolean }) {
  const name = collection.name as string;
  const drop = useCollectionDrop(collection.id);
  return (
    <li {...drop.props}>
      <Tip label={name} side="right">
        <a
          href={hrefOf(collection.id)}
          aria-label={name}
          aria-current={active ? 'page' : undefined}
          className="sb-rail-btn sb-rail-coll pressable"
        >
          <RailTileMark collection={collection} />
        </a>
      </Tip>
    </li>
  );
}

function RailParent({
  collection,
  active,
  kids,
}: {
  collection: Row;
  active: boolean;
  kids: Row[];
}) {
  const { organize, notify } = useApp();
  const name = collection.name as string;
  const drop = useCollectionDrop(collection.id);
  const [open, setOpen] = useState(false);
  const [focusFirst, setFocusFirst] = useState(false);
  const [newSub, setNewSub] = useState(false);
  const tile = useRef<HTMLAnchorElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const menuId = useId();
  const descId = useId();

  const clear = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  }, []);
  const show = useCallback(
    (focus: boolean) => {
      clear();
      setFocusFirst(focus);
      setOpen(true);
    },
    [clear],
  );
  const hide = useCallback(
    (returnFocus: boolean) => {
      clear();
      setOpen(false);
      if (returnFocus) tile.current?.focus();
    },
    [clear],
  );
  const soon = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), FLYOUT_CLOSE_MS);
  }, []);
  const intend = useCallback(() => {
    clearTimeout(closeTimer.current);
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => show(false), FLYOUT_OPEN_MS);
  }, [show]);
  useEffect(() => clear, [clear]);

  const onTileKey = (e: KeyboardEvent<HTMLAnchorElement>) => {
    if (e.key === 'ArrowRight' || (open && e.key === 'ArrowDown')) {
      e.preventDefault();
      show(true);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      hide(true);
    }
  };
  const carries = (e: DragEvent) => !e.dataTransfer.types.includes('Files');

  return (
    <>
      <li {...drop.props} data-rail-parent="">
        <a
          ref={tile}
          href={hrefOf(collection.id)}
          aria-label={name}
          aria-describedby={descId}
          aria-current={active ? 'page' : undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          className="sb-rail-btn sb-rail-coll pressable"
          onPointerEnter={(e) => e.pointerType === 'mouse' && intend()}
          onPointerLeave={(e) => e.pointerType === 'mouse' && (open ? soon() : clear())}
          onKeyDown={onTileKey}
          onDragEnter={(e) => carries(e) && intend()}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) soon();
          }}
          onClick={() => clear()}
        >
          <RailTileMark collection={collection} />
          <span
            className="sb-rail-kids"
            aria-hidden
            data-rail-kids={kids.length}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (open) hide(false);
              else show(false);
            }}
          >
            {kids.length}
          </span>
        </a>
        <span id={descId} className="sr-only">
          {t('rail.subcollections', { count: kids.length })}
        </span>
      </li>
      {open &&
        createPortal(
          <RailFlyout
            id={menuId}
            parent={collection}
            anchor={tile}
            focusFirst={focusFirst}
            onClose={hide}
            onEnter={clear}
            onLeave={soon}
            onNewSub={() => {
              hide(false);
              setNewSub(true);
            }}
          />,
          document.body,
        )}
      <NameDialog
        open={newSub}
        onOpenChange={setNewSub}
        title={t('collections.newSubIn', { name })}
        action={t('collections.create')}
        onSubmit={(n) => act(notify, () => organize.createCollection(n, collection.id))}
      />
    </>
  );
}

/** The menu's rows, in order: the parent, its children and their children (two levels). */
function flyoutRows(children: (id: string) => Row[], parentId: string) {
  const out: { row: Row; depth: 1 | 2 }[] = [];
  for (const c of children(parentId)) {
    out.push({ row: c, depth: 1 });
    for (const g of children(c.id)) out.push({ row: g, depth: 2 });
  }
  return out;
}

/**
 * A row that takes dropped cards; the menu closes once they are dropped, either way in: a
 * library card's native drop, or a page card's or stack member's pointer drop (round 2: that one
 * left the menu open under the pointer, as `onDropped` was wired to the native `onDrop` alone).
 */
function DropRow({
  collectionId,
  className,
  style,
  onDropped,
  children,
  ...rest
}: {
  collectionId: string;
  className: string;
  style?: CSSProperties;
  onDropped(): void;
  children: ReactNode;
  href: string;
  onClick(): void;
  'data-depth'?: number;
  'data-fly-head'?: '';
}) {
  const drop = useCollectionDropTarget(collectionId, { onDropped });
  return (
    <a
      role="menuitem"
      tabIndex={-1}
      {...drop.props}
      {...rest}
      style={{ ...drop.props.style, ...style }}
      className={className}
    >
      {children}
    </a>
  );
}

function ChildRow({
  row,
  depth,
  count,
  onPick,
}: {
  row: Row;
  depth: 1 | 2;
  count: number;
  onPick(): void;
}) {
  const name = row.name as string;
  const { icon, fg, bg } = useCollectionIcon(row.id, name);
  return (
    <DropRow
      collectionId={row.id}
      href={hrefOf(row.id)}
      className="sb-fly-row"
      data-depth={depth}
      onClick={onPick}
      onDropped={onPick}
    >
      <IconTile icon={icon} colors={{ fg, bg }} size={16} variant="glyph" name={name} />
      <span className="sb-fly-name">{name}</span>
      <span className="sb-fly-count">{count}</span>
    </DropRow>
  );
}

/** The flyout menu, drawn on the body at the tile's right. */
export function RailFlyout({
  id,
  parent,
  anchor,
  focusFirst,
  onClose,
  onEnter,
  onLeave,
  onNewSub,
}: {
  id: string;
  parent: Row;
  anchor: { current: HTMLElement | null };
  focusFirst: boolean;
  onClose(returnFocus: boolean): void;
  onEnter(): void;
  onLeave(): void;
  onNewSub(): void;
}) {
  const { library, calendar } = useApp();
  const { index } = library;
  const name = parent.name as string;
  const menu = useRef<HTMLDivElement>(null);
  const head = useCollectionIcon(parent.id, name);
  const rows = flyoutRows((pid) => index.children(pid), parent.id);
  const count = (cid: string) => collectionCount(index, cid, calendar);

  // Beside the tile, kept on the screen.
  useLayoutEffect(() => {
    const place = () => {
      const el = menu.current;
      const box = anchor.current?.getBoundingClientRect();
      if (!el || !box) return;
      const height = el.offsetHeight;
      const top = Math.max(8, Math.min(box.top - 8, window.innerHeight - 8 - height));
      el.style.top = `${top}px`;
      el.style.left = `${box.right + 10}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, rows.length]);

  useEffect(() => {
    if (focusFirst) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [focusFirst]);

  // A click outside, or a new place, closes it.
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menu.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose(false);
    };
    const moved = () => onClose(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('hashchange', moved);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('hashchange', moved);
    };
  }, [anchor, onClose]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(at + 1);
      case 'ArrowUp':
        return go(at < 0 ? items.length - 1 : at - 1);
      case 'Home':
        return go(0);
      case 'End':
        return go(items.length - 1);
      case 'Escape':
      case 'ArrowLeft':
      case 'Tab':
        e.preventDefault();
        e.stopPropagation();
        return onClose(true);
    }
  };
  const picked = () => onClose(false);

  return (
    <div
      ref={menu}
      id={id}
      role="menu"
      aria-label={t('rail.flyout', { name })}
      className="sb-flyout"
      data-rail-flyout=""
      onKeyDown={onKeyDown}
      onPointerEnter={onEnter}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onLeave()}
      onDragEnter={onEnter}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onLeave();
      }}
    >
      <DropRow
        collectionId={parent.id}
        href={hrefOf(parent.id)}
        className="sb-fly-row sb-fly-head"
        data-fly-head=""
        onClick={picked}
        onDropped={picked}
      >
        <IconTile icon={head.icon} colors={{ fg: head.fg, bg: head.bg }} size={26} name={name} />
        {/* No ground given: StyledTitle reads the live --surface, which the panel is painted
            with (Studio's #30353d too, not a fixed dark). */}
        <StyledTitle collectionId={parent.id} name={name} className="sb-fly-name sb-fly-title" />
        <span className="sb-fly-count">{count(parent.id)}</span>
      </DropRow>
      <div role="separator" className="sb-fly-sep" />
      {rows.map(({ row, depth }) => (
        <ChildRow key={row.id} row={row} depth={depth} count={count(row.id)} onPick={picked} />
      ))}
      <div role="separator" className="sb-fly-sep" />
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="sb-fly-row sb-fly-new"
        onClick={onNewSub}
      >
        <Plus aria-hidden />
        <span className="sb-fly-name">{t('collections.newSub')}</span>
      </button>
    </div>
  );
}
