// The sidebar (WP-10.21, R-05, 07 §4.1): the logo (a link Home) and the fold button; the search,
// pinned outside the scrolling list; Home; Everything (Home's every-item set, #/all); Auctions with
// its ending-soon badge; Collections (the tree, any depth, ADR-0018 §2; the header opens All
// collections, batch 3 B2); Types; Tags; Saved searches; Trash; the footer.
// Inbox, All, Favorites, Serendipity and the Priority list are Home filters, a sort and an
// Auctions view now (R-01 to R-04). A collection's row carries its look and its icon (2026-11-21,
// mockup A): a top-level or parent row a filled tile, a child row the bare glyph on its parent's
// guide line, a closed parent its first children as tiny tiles; its wash while selected (R-49).
// Clicking the tile, or the menu's "Icon and color…", opens the icon picker. The sidebar folds to
// a rail of icons (R-08; RailFlyout.tsx).
import { CaptureButton, SideCapture } from '@/ui/capture/SideCapture';
import {
  BookOpen,
  Glasses,
  Bookmark,
  ChevronRight,
  FileText,
  Gavel,
  Hash,
  House,
  Image,
  Layers,
  LayoutGrid,
  Link2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Quote,
  Search,
  ShoppingBag,
  Sparkle,
  StickyNote,
  Sun,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Row } from '@saver/extension/sync/merge';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type CSSProperties,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import { CATEGORIES, type Category } from '@/core/scope';
import { useLive } from '@/data/live';
import { cn } from '@/lib/cn';
import { inkFor } from '@/lib/hue';
import { resolvedTheme } from '@/prefs/theme';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Tip } from '@/ui/kit/popover';
import { withThemeTransition } from '@/ui/kit/transition';
import { useAuctionBadge, type Badge } from '@/ui/home/badge';
import { useShellLook } from '@/ui/home/useShellLook';
import { useCollectionDrop, type DropProps } from '@/ui/home/drop';
import { RowWash } from '@/ui/home/RowWash';
import { IconTile, useCollectionIcon } from '@/ui/look/CollectionIcon';
import { routePath, type Route } from '@/ui/route';
import { SidebarSearch } from '@/ui/search/SidebarSearch';
import { useSearch } from '@/ui/search/context';
import { CollectionMenu, NewCollectionButton, TagMenu } from './organize/SidebarMenus';
import { sidebarCounts } from './counts';
import { IconPicker } from './IconPicker';
import { Logo } from './marks';
import { RailCollection } from './RailFlyout';
import { SyncStatus } from './SyncStatus';
import { useIconResolver } from './useIconResolver';
import { useRowSettle } from './useRowSettle';
import { useRovingList } from './roving';
import { moveCollectionTo } from './collection_moves';
import {
  collectionDrag,
  COLLECTION_DRAG,
  dropZone,
  foldedSet,
  guideLayers,
  kidsPreview,
  openAncestors,
  planDrop,
  readExpanded,
  ROW_BASE,
  ROW_STEP,
  writeExpanded,
  type DropZone,
  type Expanded,
} from './sidebar_tree';
import { MAX_DRAWN_DEPTH } from './tree_indent';
import '@/styles/tree.css';
import '@/styles/sidebar_icons.css';

export const CATEGORY_ICONS: Record<Category, LucideIcon> = {
  quickNotes: StickyNote,
  bookmarks: Bookmark,
  links: Link2,
  images: Image,
  ideas: Quote,
  items: ShoppingBag,
  reading: BookOpen,
  files: FileText,
};

const SECTIONS_KEY = 'saver.sidebar.sections';

/** The rows whose icon moves on hover (sidebar_icons.css): Home to Read later, the collections. */
const SETTLE_ROWS =
  ":is([data-place='home'], [data-place='everything'], [data-place='auctions'], " +
  "[data-place='later'], [data-place='collection']) > .sb-row";

function readSections(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

function writeSection(id: string, open: boolean) {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...readSections(), [id]: open }));
  } catch {
    // Remembering a section is a convenience; without storage it opens as it did.
  }
}

function Entry({
  icon: Icon,
  label,
  count,
  active,
  href,
  dot,
  mark,
  after,
  sr,
  indent,
  menu,
  badge,
  wash,
  place,
  drop,
  lead,
  rowProps,
  smart,
}: {
  icon?: LucideIcon;
  label: ReactNode;
  count?: number;
  active: boolean;
  href: string;
  /** A dot of the entry's color, shown in place of the icon. */
  dot?: string | null;
  /** Drawn in place of the icon (a collection's icon tile). */
  mark?: ReactNode;
  /** Drawn right after the label (a closed parent's children); adds no text. */
  after?: ReactNode;
  /** Read after the label by a screen reader only (", 2 subcollections"). */
  sr?: string;
  indent?: boolean;
  menu?: ReactNode;
  badge?: Badge | null;
  /** A collection's wash, under the row while selected or hovered (R-49). */
  wash?: ReactNode;
  place?: string;
  /** A collection row takes dropped cards (R-28). */
  drop?: DropProps;
  /** Drawn before the link, over its left padding (a tree row's chevron). */
  lead?: ReactNode;
  /** More props of the link (a tree row's indent, drag and keys). */
  rowProps?: AnchorHTMLAttributes<HTMLAnchorElement> &
    Record<`data-${string}`, unknown> & { ref?: Ref<HTMLAnchorElement> };
  /** A smart space (WP-10.55): a small sparkle after the name (the design review, SR 31). */
  smart?: boolean;
}) {
  return (
    <li className="group/entry relative" data-place={place} {...drop}>
      {lead}
      <a
        href={href}
        aria-current={active ? 'page' : undefined}
        {...rowProps}
        className={cn('sb-row', indent && 'pl-7', wash ? 'sb-row-collection' : null)}
      >
        {wash}
        {mark ? (
          mark
        ) : dot ? (
          <span className="relative grid size-[15px] shrink-0 place-items-center" aria-hidden>
            <span className="sb-dot" style={{ '--dot': dot } as CSSProperties} />
          </span>
        ) : Icon ? (
          <Icon className="sb-glyph relative size-[15px] shrink-0" aria-hidden />
        ) : null}
        <span className={cn('sb-label relative min-w-0 truncate', !after && 'flex-1')}>
          {label}
        </span>
        {sr && <span className="sr-only">{sr}</span>}
        {after}
        {after && <span className="flex-1" aria-hidden />}
        {smart && (
          <span className="sb-smart-mark relative inline-flex" data-smart-mark="">
            <Sparkle className="sb-smart" aria-hidden />
            <span className="sr-only">{t('smart.mark')}</span>
          </span>
        )}
        {badge && badge.count > 0 && (
          <span className="sb-badge relative" data-level={badge.level} data-auction-badge>
            <span aria-hidden>{badge.count}</span>
            <span className="sr-only">{t('nav.endingSoon', { count: badge.count })}</span>
          </span>
        )}
        {count !== undefined && (
          <span className={cn('sb-count relative', menu ? 'sb-count-hides' : null)}>{count}</span>
        )}
      </a>
      {menu && <div className="sb-menu">{menu}</div>}
    </li>
  );
}

function Section({
  id,
  title,
  count,
  children,
  action,
  defaultOpen = true,
  href,
  headProps,
  roving,
}: {
  id: string;
  title: string;
  /** One Tab stop for the whole list, arrows inside it (roving.ts). */
  roving?: boolean;
  /** The head is a link there and the section never folds (batch 3 B2). */
  href?: string;
  headProps?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, unknown>;
  /** Shown as "· N" while the section is folded (audit #1). */
  count: number;
  children: ReactNode;
  action?: ReactNode;
  defaultOpen?: boolean;
}) {
  const [folded, setOpen] = useState(() => readSections()[id] ?? defaultOpen);
  const list = useRef<HTMLUListElement>(null);
  useRovingList(list, Boolean(roving));
  const open = href ? true : folded;
  return (
    <section className="sb-section mt-4" data-section={id} data-open={open || undefined}>
      <div className="flex items-center pr-1">
        {href ? (
          <a href={href} className="sb-section-head sb-section-link pressable" {...headProps}>
            <span>{title}</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => {
              setOpen(!open);
              writeSection(id, !open);
            }}
            aria-expanded={open}
            className="sb-section-head pressable"
          >
            <span>{title}</span>
            {!open && (
              <span className="sb-folded-count" data-folded-count>
                {t('sidebar.foldedCount', { count })}
              </span>
            )}
            <ChevronRight className="sb-chevron size-3" aria-hidden />
          </button>
        )}
        {action}
      </div>
      <div className="sb-section-body" inert={!open}>
        <ul ref={list} className="min-h-0 space-y-px pt-1">
          {children}
        </ul>
      </div>
    </section>
  );
}

/** Light or dark at one press: the theme follows the system until it is picked here. */
export function ThemeToggle() {
  const { prefs, setPrefs } = useApp();
  const dark =
    resolvedTheme(prefs, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false) ===
    'dark';
  const label = dark ? t('theme.toLight') : t('theme.toDark');
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={() =>
          // The theme cross-fades where the browser can (audit #56); reduced motion swaps at once.
          withThemeTransition(() =>
            setPrefs((p) => ({
              ...p,
              theme: dark ? 'light' : 'dark',
              // A preset that only comes in the other shade gives way to the light table.
              preset: (dark ? ['darkroom', 'studio'] : ['paper']).includes(p.preset)
                ? 'lighttable'
                : p.preset,
            })),
          )
        }
        className="sb-round pressable"
        data-theme-toggle={prefs.theme}
      >
        {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </button>
    </Tip>
  );
}

/** The logo and wordmark: a link Home (R-05, audit #4). */
export function HomeLogo({ className }: { className?: string }) {
  return (
    <a href="#/" className={cn('sb-logo pressable', className)} aria-label={t('nav.homeLink')}>
      <Logo />
      <span className="font-display text-[20px] tracking-[-0.01em] italic" aria-hidden>
        {t('app.name')}
      </span>
    </a>
  );
}

const carriesCollection = (e: DragEvent) => e.dataTransfer.types.includes(COLLECTION_DRAG);

/** A collection's lead: a tile for a top-level or parent row, the bare glyph for a child. */
function CollectionMark({
  collection,
  tile,
  markRef,
  onOpen,
}: {
  collection: Row;
  tile: boolean;
  markRef: Ref<HTMLSpanElement>;
  onOpen(): void;
}) {
  const name = collection.name as string;
  const { icon, fg, bg } = useCollectionIcon(collection.id, name);
  return (
    <span
      ref={markRef}
      className="sb-mark relative"
      data-mark={tile ? 'tile' : 'glyph'}
      // The tile opens the icon picker, not the page; the menu's item is the keyboard's way.
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen();
      }}
    >
      <IconTile
        icon={icon}
        colors={{ fg, bg }}
        size={tile ? 22 : 16}
        variant={tile ? 'tile' : 'glyph'}
        name={name}
      />
    </span>
  );
}

/** A closed parent's first children as tiny tiles, and "+N" past three (no text in the link). */
function KidsPreview({ kids }: { kids: Row[] }) {
  const resolve = useIconResolver();
  const { shown, more } = kidsPreview(kids);
  return (
    <span className="sb-kids relative" aria-hidden data-kids={kids.length}>
      {shown.map((k) => {
        const r = resolve(k.id, k.name as string);
        return (
          <IconTile
            key={k.id}
            icon={r.icon}
            colors={{ fg: r.fg, bg: r.bg }}
            variant="mini"
            name={k.name as string}
          />
        );
      })}
      {more > 0 && (
        <span className="sb-kids-more" data-text={t('sidebar.moreKids', { count: more })} />
      )}
    </span>
  );
}

function CollectionRow({
  collection,
  count,
  active,
  depth,
  hasChildren,
  open,
  onFold,
}: {
  collection: Row;
  count: number | undefined;
  active: boolean;
  depth: number;
  hasChildren: boolean;
  open: boolean;
  onFold(open: boolean): void;
}) {
  const app = useApp();
  const { library } = app;
  const { hierarchy } = library.index;
  const look = useShellLook(collection.id, collection.name as string);
  const resolve = useIconResolver();
  const drop = useCollectionDrop(collection.id);
  const [zone, setZone] = useState<DropZone | null>(null);
  const [picker, setPicker] = useState(false);
  const markRef = useRef<HTMLSpanElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const href = `#/c/${encodeURIComponent(collection.id)}`;
  const name = collection.name as string;
  const drawn = Math.min(depth, MAX_DRAWN_DEPTH);
  // A line per ancestor level, each in that ancestor's colour (the open group's guide).
  const guides = useMemo(() => {
    if (depth === 0) return '';
    const path = hierarchy.ancestors(collection.id).reverse().slice(0, drawn);
    return guideLayers(path.map((id) => resolve(id, (hierarchy.get(id)?.name as string) ?? '').fg));
  }, [depth, drawn, hierarchy, collection.id, resolve]);
  const kids = hasChildren && !open ? hierarchy.children(collection.id) : null;
  const plan = (e: DragEvent) => {
    const dragged = collectionDrag.get();
    if (!dragged) return null;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const z = dropZone(e.clientY - box.top, box.height);
    const p = planDrop(library.index.hierarchy, dragged, collection.id, z);
    return p ? { zone: z, plan: p, dragged } : null;
  };
  // A collection drag nests, orders or is refused here; an item drag goes on to the item target.
  const treeDrop: DropProps = {
    ...drop.props,
    'data-tree-drop': zone ?? undefined,
    onDragOver(e) {
      if (!carriesCollection(e)) return drop.props.onDragOver?.(e);
      const p = plan(e);
      if (!p) {
        e.dataTransfer.dropEffect = 'none';
        setZone(null);
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (p.zone !== zone) setZone(p.zone);
    },
    onDragEnter(e) {
      if (!carriesCollection(e)) return drop.props.onDragEnter?.(e);
    },
    onDragLeave(e) {
      if (!carriesCollection(e)) return drop.props.onDragLeave?.(e);
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setZone(null);
    },
    onDrop(e) {
      if (!carriesCollection(e)) return drop.props.onDrop?.(e);
      const p = plan(e);
      setZone(null);
      if (!p) return;
      e.preventDefault();
      collectionDrag.set(null);
      void moveCollectionTo(app, p.dragged, p.plan.parent, p.plan.index);
    },
  } as DropProps;
  return (
    <>
      <Entry
        label={name}
        count={count}
        href={href}
        active={active}
        mark={
          <CollectionMark
            collection={collection}
            tile={depth === 0 || hasChildren}
            markRef={markRef}
            onOpen={() => setPicker(true)}
          />
        }
        after={kids ? <KidsPreview kids={kids} /> : undefined}
        sr={kids ? t('sidebar.subcollections', { count: kids.length }) : undefined}
        wash={<RowWash look={look} selected={active} over={drop.over} />}
        menu={<CollectionMenu collection={collection} onEditIcon={() => setPicker(true)} />}
        smart={library.index.isSmart(collection.id)}
        place="collection"
        drop={treeDrop}
        lead={
          hasChildren ? (
            <button
              type="button"
              className="sb-tree-chevron pressable"
              style={{ left: 2 + drawn * ROW_STEP }}
              aria-expanded={open}
              aria-label={t(open ? 'collections.collapse' : 'collections.expand', { name })}
              data-tree-chevron
              onClick={() => onFold(!open)}
            >
              <ChevronRight className="size-3" aria-hidden />
            </button>
          ) : null
        }
        rowProps={{
          ref: linkRef,
          style: {
            paddingLeft: ROW_BASE + drawn * ROW_STEP,
            ...(guides ? { '--sb-guides': guides } : {}),
          } as CSSProperties,
          draggable: true,
          'data-depth': depth,
          'data-guides': guides ? '' : undefined,
          'aria-expanded': hasChildren ? open : undefined,
          onDragStart(e) {
            e.dataTransfer.setData(COLLECTION_DRAG, collection.id);
            e.dataTransfer.effectAllowed = 'move';
            collectionDrag.set(collection.id);
          },
          onDragEnd() {
            collectionDrag.set(null);
          },
          onKeyDown(e) {
            if (!hasChildren) return;
            if (e.key === 'ArrowLeft' && open) {
              e.preventDefault();
              onFold(false);
            } else if (e.key === 'ArrowRight' && !open) {
              e.preventDefault();
              onFold(true);
            }
          },
        }}
      />
      <IconPicker
        collectionId={collection.id}
        name={name}
        open={picker}
        onOpenChange={setPicker}
        anchor={markRef}
        returnFocus={linkRef}
      />
    </>
  );
}

/** The "Collections" head: a drop there moves a dragged collection to the top level. */
function useTopLevelDrop(): HTMLAttributes<HTMLElement> & Record<`data-${string}`, unknown> {
  const app = useApp();
  const [over, setOver] = useState(false);
  const target = (e: DragEvent) => {
    const id = collectionDrag.get();
    return carriesCollection(e) && id && app.library.index.hierarchy.parentOf(id) !== null
      ? id
      : null;
  };
  return {
    'data-tree-drop': over ? 'top' : undefined,
    onDragOver(e) {
      if (!target(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
    },
    onDragLeave() {
      setOver(false);
    },
    onDrop(e) {
      const id = target(e);
      setOver(false);
      if (!id) return;
      e.preventDefault();
      collectionDrag.set(null);
      void moveCollectionTo(app, id, null);
    },
  };
}

export function Sidebar({
  route,
  onNavigate,
  onCollapse,
  onClose,
  onBlurEmpty,
  className,
}: {
  route: Route;
  /** A link was followed (the phone drawer closes, a peeking sidebar folds). */
  onNavigate?(): void;
  /** Folds the sidebar to the rail. */
  onCollapse?(): void;
  /** The phone drawer's close button. */
  onClose?(): void;
  /** The search lost the focus while empty (a peeking sidebar folds again). */
  onBlurEmpty?(): void;
  className?: string;
}) {
  const { library, calendar, local, prefs } = useApp();
  const search = useSearch();
  const { index } = library;
  const searches = useLive(() => local.searches.orderBy('createdAt').toArray(), [local], []);
  const counts = useMemo(() => sidebarCounts(index, Date.now(), calendar), [index, calendar]);
  const badge = useAuctionBadge();
  const current = routePath(route);
  const is = (href: string) => current === href;
  const tags = index.tagNames();
  const types = CATEGORIES.filter((c) => counts.categories[c] > 0 || is(`#/type/${c}`));
  // Read later (WP-10.55) is a view beside Home and Auctions (the design review, SR 01), shown
  // while anything is or was to read.
  const later = counts.later > 0 || counts.categories.reading > 0 || route.scope.kind === 'later';
  const home = route.page === 'home';
  // Everything is Home showing its every-item set (#/all, or the stored set); Home is the rest.
  const everything = home && (route.home?.set ?? prefs.homeSet) === 'all' && !search.active;
  const [expanded, setExpanded] = useState<Expanded>(readExpanded);
  const fold = (id: string, open: boolean) => {
    const next = { ...expanded, [id]: open };
    setExpanded(next);
    writeExpanded(next);
  };
  // Opening a collection's page opens its ancestors in the tree.
  const shownId = route.scope.kind === 'collection' ? route.scope.id : null;
  useEffect(() => {
    if (!shownId) return;
    setExpanded((map) => {
      const next = openAncestors(map, index.hierarchy, shownId);
      if (next !== map) writeExpanded(next);
      return next;
    });
  }, [shownId, index.hierarchy]);
  const tree = useMemo(() => index.hierarchy.visible(foldedSet(expanded)), [index, expanded]);
  const topDrop = useTopLevelDrop();
  // The row the pointer or keyboard settles on plays its icon's motion (2026-11-29).
  const navRef = useRef<HTMLElement>(null);
  useRowSettle(navRef, SETTLE_ROWS);

  return (
    <nav
      ref={navRef}
      aria-label={t('sidebar.label')}
      className={cn('sb flex h-full flex-col', className)}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest('a');
        if (!link) return;
        // A place in the sidebar ends the search that was over the last one.
        if (!link.getAttribute('href')?.startsWith('#/search/')) search.clear();
        onNavigate?.();
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-1 pr-2.5 pl-3">
        <HomeLogo className="mr-auto" />
        {onCollapse && (
          <Tip label={t('sidebar.collapse')}>
            <button
              type="button"
              onClick={onCollapse}
              aria-label={t('sidebar.collapse')}
              className="sb-round pressable"
            >
              <PanelLeftClose className="size-4" />
            </button>
          </Tip>
        )}
        {onClose && (
          <Tip label={t('sidebar.close')}>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('sidebar.close')}
              className="sb-round pressable"
            >
              <X className="size-4" />
            </button>
          </Tip>
        )}
      </div>
      <div className="shrink-0 px-3 pb-2">
        <SidebarSearch onSubmit={onClose ? onNavigate : undefined} onBlurEmpty={onBlurEmpty} />
      </div>
      <div className="sb-capture shrink-0 px-3 pb-2">
        <SideCapture route={route} />
      </div>
      <div className="sb-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-6">
        <ul className="space-y-px">
          <Entry
            icon={House}
            label={t('nav.home')}
            href="#/"
            active={home && !everything && !search.active}
            place="home"
          />
          <Entry
            icon={LayoutGrid}
            label={t('sidebar.everything')}
            count={counts.all}
            href="#/all"
            active={everything}
            place="everything"
          />
          <Entry
            icon={Gavel}
            label={t('scope.auctions')}
            href="#/auctions"
            active={route.scope.kind === 'auctions' && !route.page}
            badge={badge}
            place="auctions"
          />
          {later && (
            <Entry
              icon={Glasses}
              label={t('scope.later')}
              count={counts.later}
              href="#/later"
              active={route.scope.kind === 'later' && !route.page && !search.active}
              place="later"
            />
          )}
        </ul>
        <Section
          id="collections"
          title={t('sidebar.collections')}
          count={index.collections.length}
          action={<NewCollectionButton />}
          href="#/collections"
          headProps={topDrop}
        >
          {tree.map(({ row: c, depth, hasChildren }) => {
            const href = `#/c/${encodeURIComponent(c.id)}`;
            return (
              <CollectionRow
                key={c.id}
                collection={c}
                count={counts.collections.get(c.id)}
                active={is(href)}
                depth={depth}
                hasChildren={hasChildren}
                open={expanded[c.id] !== false}
                onFold={(open) => fold(c.id, open)}
              />
            );
          })}
          {!index.collections.length && (
            <li className="px-2 py-1 text-[12px] text-muted">{t('sidebar.noCollections')}</li>
          )}
          <Entry
            icon={Layers}
            label={t('piles.title')}
            href="#/collections"
            active={is('#/collections')}
            place="all-collections"
          />
        </Section>
        {types.length > 0 && (
          <Section id="types" title={t('sidebar.types')} count={types.length}>
            {types.map((c) => (
              <Entry
                key={c}
                icon={CATEGORY_ICONS[c]}
                label={t(`category.${c}`)}
                count={counts.categories[c]}
                href={`#/type/${c}`}
                active={is(`#/type/${c}`)}
                place="type"
              />
            ))}
          </Section>
        )}
        {tags.length > 0 && (
          <Section
            id="tags"
            title={t('sidebar.tags')}
            count={tags.length}
            defaultOpen={tags.length <= 20}
            // About 90 tags on a real library: one Tab stop, not two per tag (AU-1 follow-up).
            roving
          >
            {tags.map((tag) => {
              const href = `#/tag/${encodeURIComponent(tag.norm)}`;
              return (
                <Entry
                  key={tag.norm}
                  icon={Hash}
                  dot={inkFor(tag.norm)}
                  label={tag.display}
                  count={tag.count}
                  href={href}
                  active={is(href)}
                  menu={<TagMenu tag={tag} />}
                  place="tag"
                />
              );
            })}
          </Section>
        )}
        {searches.length > 0 && (
          <Section id="searches" title={t('sidebar.searches')} count={searches.length}>
            {searches.map((s) => {
              const href = `#/search/${encodeURIComponent(s.id)}`;
              return (
                <Entry
                  key={s.id}
                  icon={Search}
                  label={s.name}
                  href={href}
                  active={is(href)}
                  place="search"
                />
              );
            })}
          </Section>
        )}
        <ul className="mt-4 space-y-px">
          <Entry
            icon={Trash2}
            label={t('scope.trash')}
            count={counts.trash}
            href="#/trash"
            active={is('#/trash')}
            place="trash"
          />
        </ul>
      </div>
      <div className="flex shrink-0 items-end gap-1 px-3 pt-2 pb-3">
        <div className="min-w-0 flex-1">
          <SyncStatus />
        </div>
        <ThemeToggle />
      </div>
    </nav>
  );
}

/** How many top-level collections the rail shows as tiles. */
export const RAIL_COLLECTIONS = 8;

function RailLink({
  href,
  label,
  active,
  children,
  badge,
  drop,
}: {
  href: string;
  label: string;
  active: boolean;
  children: ReactNode;
  badge?: Badge | null;
  drop?: DropProps;
}) {
  return (
    <li {...drop}>
      <Tip label={label} side="right">
        <a
          href={href}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          className="sb-rail-btn pressable"
        >
          {children}
          {badge && badge.count > 0 && (
            <span className="sb-rail-badge" data-level={badge.level} aria-hidden>
              {badge.count}
            </span>
          )}
        </a>
      </Tip>
    </li>
  );
}

/**
 * The folded sidebar (R-08, audit #4): the logo links Home and a PanelLeftOpen button shows on
 * hover or focus of the rail's top; then Search, Home, Auctions (badge), All collections, Trash,
 * and the first eight top-level collections as their icon tiles (a parent's opens its children in
 * a flyout menu). Every other icon has a tooltip.
 */
export function Rail({
  route,
  onExpand,
  onSearch,
}: {
  route: Route;
  onExpand(): void;
  onSearch(): void;
}) {
  const { library } = useApp();
  const search = useSearch();
  const badge = useAuctionBadge();
  const current = routePath(route);
  const collections = library.index.children(null).slice(0, RAIL_COLLECTIONS);
  // The rail's links play their icon's motion where the pointer settles, as the sidebar's rows.
  const railRef = useRef<HTMLElement>(null);
  useRowSettle(railRef, 'a.sb-rail-btn');
  return (
    <nav
      ref={railRef}
      aria-label={t('sidebar.label')}
      className="sb flex h-full flex-col items-center py-3"
    >
      <div className="sb-rail-top relative grid size-10 place-items-center">
        <Tip label={t('nav.home')} side="right">
          <a
            href="#/"
            aria-label={t('nav.homeLink')}
            className="sb-rail-btn sb-rail-logo pressable"
          >
            <Logo />
          </a>
        </Tip>
        <Tip label={t('sidebar.expand')} side="right">
          <button
            type="button"
            onClick={onExpand}
            aria-label={t('sidebar.expand')}
            className="sb-rail-expand pressable"
          >
            <PanelLeftOpen className="size-4" />
          </button>
        </Tip>
      </div>
      <ul className="mt-4 flex flex-col items-center gap-1">
        <li>
          <Tip label={t('nav.search')} side="right">
            <button
              type="button"
              onClick={onSearch}
              aria-label={t('nav.search')}
              className="sb-rail-btn pressable"
              data-on={search.active || undefined}
            >
              <Search className="size-[17px]" aria-hidden />
            </button>
          </Tip>
        </li>
        <li>
          <CaptureButton route={route} />
        </li>
        <RailLink href="#/" label={t('nav.home')} active={route.page === 'home'}>
          <House className="size-[17px]" aria-hidden />
        </RailLink>
        <RailLink
          href="#/auctions"
          label={t('scope.auctions')}
          active={route.scope.kind === 'auctions' && !route.page}
          badge={badge}
        >
          <Gavel className="size-[17px]" aria-hidden />
        </RailLink>
        <RailLink
          href="#/collections"
          label={t('piles.title')}
          active={current === '#/collections'}
        >
          <Layers className="size-[17px]" aria-hidden />
        </RailLink>
        <RailLink href="#/trash" label={t('scope.trash')} active={current === '#/trash'}>
          <Trash2 className="size-[17px]" aria-hidden />
        </RailLink>
      </ul>
      {collections.length > 0 && (
        <ul className="mt-3 flex flex-col items-center gap-1 border-t border-line/70 pt-3">
          {collections.map((c) => (
            <RailCollection
              key={c.id}
              collection={c}
              active={current === `#/c/${encodeURIComponent(c.id)}`}
            />
          ))}
        </ul>
      )}
      <div className="mt-auto flex flex-col items-center gap-1">
        <ThemeToggle />
        <SyncStatus compact />
      </div>
    </nav>
  );
}
