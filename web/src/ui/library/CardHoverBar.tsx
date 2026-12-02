// The bar a card shows under the pointer (ADR-0013 §4, WP-10.13; user 2026-11-07 "cards dont
// hover when we hover over them"): Open the source, Favorite, Add to collection and "•••" with the
// item menu's actions. It acts on its card's item only, never on the selection, and its buttons
// keep their presses to themselves, so they never select or open the card; a right-click passes
// to the card, which selects it first, so the grid's menu acts on this card. It stays up while one
// of its menus is open. On touch screens it shows for a held finger or a selected card
// (styles.css `.card-bar`, H4). The list view uses the compact variant. A card places it
// (`style`) where its face's layout says (faces/layout.ts barBox): fully inside a picture, 8 px
// from its edges, or in the room the card keeps at its foot; a narrow card's bar holds the
// `buttons` that fit and its "•••" menu takes the rest (V1a, round 3). It is opaque, with no
// backdrop blur: a blur made the compositor cut the picture's layer at the bar's box, the
// hairline of the user's crop (V1c). Trashed items get Restore in view (audit #58); placards get
// ⓘ, which flips them (R-22). One bar shows at a time: a card under the pointer wins over the
// one the keyboard is on (R-23, styles.css).
//
// Every card, list row and tile has a bar, so its menus and tooltips (Radix roots) mount only once
// a mouse comes over its card or the focus comes into it other than by a touch or a pen (review
// 2026-11-08). Until then its buttons are plain ones that do the same: a touch or a pen, which
// must not have the button change under it between its press and its click, opens a menu by
// mounting it open.
import type { Row } from '@saver/extension/sync/merge';
import {
  Archive,
  ArchiveRestore,
  BookCheck,
  BookOpen,
  ExternalLink,
  FolderPlus,
  Heart,
  Info,
  MoreHorizontal,
  Pin,
  PinOff,
  RotateCcw,
  SquareArrowOutUpRight,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { isRead, isReadingItem } from '@/core/reading';
import { cn } from '@/lib/cn';
import { inkFor } from '@/lib/hue';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import { act } from './organize/errors';
import { usePins } from './organize/pins';
import { markRead } from './organize/read';
import { trashWithUndo } from './organize/trash';
import { offerUndo, rowsHold, undoKey } from './undo';
import { useUi } from './ui-state';
import { treeIndent } from './tree_indent';

/** Stops a press inside the bar from reaching the card (select, open, drag). */
const keep = (e: React.SyntheticEvent) => e.stopPropagation();

export function CardHoverBar({
  item,
  compact = false,
  className,
  style,
  onInfo,
  flipped = false,
  buttons,
}: {
  item: Row;
  compact?: boolean;
  className?: string;
  style?: CSSProperties;
  /** A placard's ⓘ: flips the card to its back and back again (R-22). */
  onInfo?(): void;
  flipped?: boolean;
  /** How many buttons fit (faces/layout.ts barBox); the rest go into "•••". All by default. */
  buttons?: number;
}) {
  const { organize, notify } = useApp();
  const ui = useUi();
  const ids = [item.id];
  const trashed = item.deleted_at != null;
  const fav = Boolean(item.favorite);
  const source = typeof item.source_url === 'string' && /^https?:/i.test(item.source_url);
  // A right-click passes to the card, which selects it before the grid's menu opens. Any other
  // way to that menu from the bar (a long press, a Ctrl-click, the menu key) never reached the
  // card, so the menu would act on another selection: the bar opens none. A right press lets
  // through one menu only: the flag clears once a menu has been decided and on any key, so the
  // menu key or Shift+F10 later never rides on an old right-click.
  const secondary = useRef(false);
  const press = (e: React.MouseEvent) => {
    secondary.current = e.button !== 0;
    if (!secondary.current) e.stopPropagation();
  };
  const menu = (e: React.MouseEvent) => {
    const passes = secondary.current;
    secondary.current = false;
    if (passes) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const key = (e: React.KeyboardEvent) => {
    secondary.current = false;
    // ⌘Z and ⇧⌘Z go on to the library's undo (audit AU-4); the bar's other keys stay its own.
    if (undoKey(e.nativeEvent)) return;
    e.stopPropagation();
  };
  const lazy = useLazyBar();
  const { armed } = lazy;
  // Restore, ⓘ and "•••" always; then Favorite, Add to collection and Open link while they fit
  // (Open link is in "•••" already; the others move there).
  const slots = (buttons ?? Infinity) - (trashed ? 1 : 0) - (onInfo ? 1 : 0) - 1;
  const showFav = !trashed && slots >= 1;
  const showCollections = !trashed && slots >= 2;
  const showSource = source && slots >= (trashed ? 1 : 3);
  const favorite = () =>
    void act(notify, () => organize.setFavorite(!fav, ids)).then(
      (ok) =>
        ok &&
        // ⌘Z takes it back (audit AU-4).
        offerUndo(notify, {
          message: fav ? t('organize.unfavorite') : t('organize.favorite'),
          quiet: true,
          undo: () => organize.setFavorite(fav, ids),
          redo: () => organize.setFavorite(!fav, ids),
          stillDone: rowsHold('items', ids, (r) => Boolean(r.favorite) !== fav),
          stillUndone: rowsHold('items', ids, (r) => Boolean(r.favorite) === fav),
        }),
    );
  return (
    <div
      ref={lazy.ref}
      role="toolbar"
      aria-label={t('card.actions')}
      data-card-bar=""
      onMouseDown={press}
      onPointerDown={press}
      onPointerUp={(e) => {
        if (e.button === 0) secondary.current = false;
      }}
      onContextMenu={menu}
      onClick={keep}
      onDoubleClick={keep}
      onKeyDown={key}
      className={cn(
        'card-bar flex items-center gap-0.5 rounded-full',
        !compact &&
          'border border-black/5 bg-surface p-0.5 shadow-[0_1px_2px_rgb(0_0_0/0.06),0_6px_18px_-6px_rgb(0_0_0/0.25)]',
        className,
      )}
      style={style}
    >
      {trashed && (
        // Restore in view (audit #58), not only under "•••".
        <BarButton
          armed={armed}
          label={t('card.restore')}
          compact={compact}
          action="restore"
          onClick={() =>
            void act(
              notify,
              () => organize.restoreFromTrash(ids),
              t('organize.restored', { count: 1 }),
            )
          }
        >
          <RotateCcw />
        </BarButton>
      )}
      {onInfo && (
        <BarButton
          armed={armed}
          label={flipped ? t('card.unflip') : t('card.flip')}
          compact={compact}
          pressed={flipped}
          action="info"
          onClick={onInfo}
        >
          <Info />
        </BarButton>
      )}
      {showSource && (
        <BarButton
          armed={armed}
          label={t('media.openLink')}
          compact={compact}
          action="open-source"
          href={String(item.source_url)}
        >
          <SquareArrowOutUpRight />
        </BarButton>
      )}
      {showFav && (
        <BarButton
          armed={armed}
          label={fav ? t('organize.unfavorite') : t('organize.favorite')}
          compact={compact}
          pressed={fav}
          action="favorite"
          onClick={favorite}
        >
          <Heart className={cn(fav && 'fill-danger text-danger')} />
        </BarButton>
      )}
      {showCollections && <CollectionMenu item={item} compact={compact} lazy={lazy} />}
      <BarMenu
        lazy={lazy}
        label={t('menu.more')}
        action="more"
        compact={compact}
        icon={<MoreHorizontal />}
      >
        <MenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
          <MenuItem onSelect={() => ui.openItem(item.id)}>{t('menu.open')}</MenuItem>
          {source && (
            <MenuItem asChild>
              <a href={String(item.source_url)} target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                {t('media.openLink')}
              </a>
            </MenuItem>
          )}
          {!trashed && !showFav && (
            <MenuItem onSelect={favorite}>
              <Heart className={cn(fav && 'fill-danger text-danger')} />
              {fav ? t('organize.unfavorite') : t('organize.favorite')}
            </MenuItem>
          )}
          {!trashed && !showCollections && (
            <MenuSub>
              <MenuSubTrigger>
                <FolderPlus />
                {t('collections.add')}
              </MenuSubTrigger>
              <MenuSubContent className="max-h-[320px] overflow-y-auto">
                <CollectionItems item={item} />
              </MenuSubContent>
            </MenuSub>
          )}
          <MenuSeparator />
          {trashed ? <TrashItems ids={ids} /> : <LiveItems item={item} />}
        </MenuContent>
      </BarMenu>
    </div>
  );
}

interface LazyBar {
  ref: React.RefObject<HTMLDivElement | null>;
  /** The menus and tooltips are mounted. */
  armed: boolean;
  /** Mounts them, with the menu `open` names open. */
  arm(open?: string): void;
  /** The menu to mount open: a press on it before the bar was armed. */
  opening: React.RefObject<string | null>;
}

/**
 * Arms the bar (mounts its menus and tooltips) once a mouse comes over its card or the focus
 * comes into the card other than by a touch or a pen press; a button that had the focus has it
 * again after the mount.
 */
function useLazyBar(): LazyBar {
  const ref = useRef<HTMLDivElement | null>(null);
  const [armed, setArmed] = useState(false);
  const opening = useRef<string | null>(null);
  const focus = useRef<string | null>(null);
  useEffect(() => {
    const bar = ref.current;
    if (armed || !bar) return;
    const host = bar.closest('.card-host') ?? bar;
    /** The last press was a touch or a pen: its click is still to come. */
    let pressing = false;
    const over = (e: Event) => {
      if ((e as PointerEvent).pointerType === 'mouse') setArmed(true);
    };
    const down = (e: Event) => {
      pressing = (e as PointerEvent).pointerType !== 'mouse';
    };
    const key = () => {
      pressing = false;
    };
    const focusIn = (e: Event) => {
      if (pressing) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && bar.contains(target)) focus.current = target.getAttribute('data-action');
      setArmed(true);
    };
    host.addEventListener('pointerover', over);
    host.addEventListener('pointerdown', down, true);
    host.addEventListener('keydown', key, true);
    host.addEventListener('focusin', focusIn);
    return () => {
      host.removeEventListener('pointerover', over);
      host.removeEventListener('pointerdown', down, true);
      host.removeEventListener('keydown', key, true);
      host.removeEventListener('focusin', focusIn);
    };
  }, [armed]);
  useEffect(() => {
    if (!armed) return;
    opening.current = null;
    const action = focus.current;
    focus.current = null;
    if (action === null) return;
    ref.current
      ?.querySelector<HTMLElement>(`[data-action="${action}"]`)
      ?.focus({ preventScroll: true });
  }, [armed]);
  return {
    ref,
    armed,
    opening,
    arm: (open) => {
      if (open) opening.current = open;
      setArmed(true);
    },
  };
}

/**
 * A menu button of the bar. Before the bar is armed it is a plain button that mounts its menu
 * open on the press Radix's trigger opens on: a primary press without Ctrl, Enter, Space or the
 * down arrow.
 */
function BarMenu({
  lazy,
  label,
  action,
  compact,
  icon,
  children,
}: {
  lazy: LazyBar;
  label: string;
  action: string;
  compact: boolean;
  icon: ReactNode;
  /** The menu's content. */
  children: ReactNode;
}) {
  if (!lazy.armed) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={false}
        data-action={action}
        className={buttonClass(compact)}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.ctrlKey) return;
          e.preventDefault();
          lazy.arm(action);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          lazy.arm(action);
        }}
      >
        {icon}
      </button>
    );
  }
  return (
    <Menu modal={false} defaultOpen={lazy.opening.current === action}>
      <Tip label={label} side="top">
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            data-action={action}
            className={buttonClass(compact)}
          >
            {icon}
          </button>
        </MenuTrigger>
      </Tip>
      {children}
    </Menu>
  );
}

function LiveItems({ item }: { item: Row }) {
  const { organize, notify, library } = useApp();
  const pins = usePins();
  const ids = [item.id];
  const pinned = item.pin_key != null;
  const archived = Boolean(item.archived);
  // A reading item (WP-10.55): Mark as read, or unread, with Undo in the toast.
  const reading = isReadingItem(item, library?.index);
  const read = isRead(item);
  return (
    <>
      {reading && (
        <MenuItem onSelect={() => void markRead(organize, notify, [item], !read)}>
          {read ? <BookOpen /> : <BookCheck />}
          {read ? t('reading.markUnread') : t('reading.markRead')}
        </MenuItem>
      )}
      {pins && (
        <MenuItem
          onSelect={() => {
            const pin = (on: boolean) => (on ? organize.pin(ids) : organize.unpin(ids));
            // ⌘Z takes it back (audit AU-4).
            void act(notify, () => pin(!pinned)).then(
              (ok) =>
                ok &&
                offerUndo(notify, {
                  message: pinned ? t('organize.unpin') : t('organize.pin'),
                  quiet: true,
                  undo: () => pin(pinned),
                  redo: () => pin(!pinned),
                  stillDone: rowsHold('items', ids, (r) => (r.pin_key != null) !== pinned),
                  stillUndone: rowsHold('items', ids, (r) => (r.pin_key != null) === pinned),
                }),
            );
          }}
        >
          {pinned ? <PinOff /> : <Pin />}
          {pinned ? t('organize.unpin') : t('organize.pin')}
        </MenuItem>
      )}
      <MenuItem
        onSelect={() =>
          // Undo in the toast and on ⌘Z (audit AU-4).
          void act(notify, () => organize.setArchived(!archived, ids)).then(
            (ok) =>
              ok &&
              offerUndo(notify, {
                message: archived ? t('organize.unarchived') : t('organize.archived'),
                undo: () => organize.setArchived(archived, ids),
                redo: () => organize.setArchived(!archived, ids),
                stillDone: rowsHold('items', ids, (r) => Boolean(r.archived) !== archived),
                stillUndone: rowsHold('items', ids, (r) => Boolean(r.archived) === archived),
              }),
          )
        }
      >
        {archived ? <ArchiveRestore /> : <Archive />}
        {archived ? t('organize.unarchive') : t('organize.archive')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        danger
        // With Undo in the toast and on ⌘Z, as the grid's menu (audit AU-4).
        onSelect={() => void trashWithUndo(organize, notify, ids)}
      >
        <Trash2 />
        {t('organize.trash')}
      </MenuItem>
    </>
  );
}

function TrashItems({ ids }: { ids: string[] }) {
  const { organize, notify } = useApp();
  const ui = useUi();
  return (
    <>
      <MenuItem
        onSelect={() =>
          void act(
            notify,
            () => organize.restoreFromTrash(ids),
            t('organize.restored', { count: 1 }),
          )
        }
      >
        <RotateCcw />
        {t('organize.restore')}
      </MenuItem>
      <MenuItem
        danger
        onSelect={async () => {
          if (
            await ui.confirm({
              title: t('organize.purgeTitle', { count: 1 }),
              body: t('organize.purgeBody'),
              action: t('organize.purge'),
              danger: true,
            })
          )
            await act(notify, () => organize.purge(ids), t('organize.purged', { count: 1 }));
        }}
      >
        <XCircle />
        {t('organize.purge')}
      </MenuItem>
    </>
  );
}

/** Add to collection: every collection, checked where the item already is; a click toggles. */
function CollectionMenu({ item, compact, lazy }: { item: Row; compact: boolean; lazy: LazyBar }) {
  return (
    <BarMenu
      lazy={lazy}
      label={t('collections.add')}
      action="collection"
      compact={compact}
      icon={<FolderPlus />}
    >
      <MenuContent
        align="end"
        className="max-h-[320px] overflow-y-auto"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <MenuLabel>{t('collections.add')}</MenuLabel>
        <CollectionItems item={item} />
      </MenuContent>
    </BarMenu>
  );
}

/** Every collection, checked where the item already is; a click toggles (the bar or "•••"). */
function CollectionItems({ item }: { item: Row }) {
  const { library, organize, notify, prefs } = useApp();
  const collections = library.index.collections;
  const member = library.index.memberships.get(item.id) ?? new Set<string>();
  return (
    <>
      {collections.length === 0 && <MenuLabel>{t('sidebar.noCollections')}</MenuLabel>}
      {collections.map((c) => {
        const name = c.name as string;
        const inside = member.has(c.id);
        return (
          <MenuCheckboxItem
            key={c.id}
            checked={inside}
            style={treeIndent(library.index, c.id, 1.5)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) =>
              void act(
                notify,
                () => organize.updateCollections(item.id, on ? [c.id] : [], on ? [] : [c.id]),
                on ? t('collections.added', { name }) : t('card.removedFrom', { name }),
              )
            }
          >
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full border-2"
              style={{ borderColor: prefs.collections[c.id]?.accent ?? inkFor(name) }}
            />
            <span className="truncate">{name}</span>
          </MenuCheckboxItem>
        );
      })}
    </>
  );
}

const buttonClass = (compact: boolean) =>
  cn(
    'press-in pressable grid place-items-center rounded-full text-ink/75 transition-[background-color,color,transform] duration-(--dur-fast) hover:bg-ink/8 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent/60 aria-expanded:bg-ink/10 aria-expanded:text-ink',
    compact ? 'size-8 [&_svg]:size-4' : 'size-7 [&_svg]:size-[15px]',
  );

function BarButton({
  armed,
  label,
  compact,
  pressed,
  action,
  onClick,
  href,
  children,
}: {
  /** With its tooltip: the bar is armed (useLazyBar). */
  armed: boolean;
  label: string;
  compact: boolean;
  pressed?: boolean;
  action: string;
  onClick?(): void;
  /** A link opens in a new tab, without this page as its opener. */
  href?: string;
  children: ReactNode;
}) {
  const button = href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      data-action={action}
      className={buttonClass(compact)}
    >
      {children}
    </a>
  ) : (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      data-action={action}
      onClick={onClick}
      className={buttonClass(compact)}
    >
      {children}
    </button>
  );
  return armed ? (
    <Tip label={label} side="top">
      {button}
    </Tip>
  ) : (
    button
  );
}
