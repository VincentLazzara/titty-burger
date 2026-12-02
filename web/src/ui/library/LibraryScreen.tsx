// The library window (WP-10.4, WP-10.9, WP-10.21): the sidebar (or its rail) with the search
// pinned at its top, and the main area: Home (the collections strip, pins, the feed bar, the
// capture bar and the grid), a library view, search results, All collections, Auctions, or a
// collection's page. A click opens an item; Ctrl/⌘ or Shift with a click, or the card's check,
// selects. A collection without a search opens as its page (WP-10.15, ADR-0013 §3).
import type { Row } from '@saver/extension/sync/merge';
import { Menu as MenuIcon, Search as SearchIcon } from 'lucide-react';
import { Dialog as D } from 'radix-ui';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveSearch } from '@/core/chips';
import type { Scope } from '@/core/scope';
import { searchItems } from '@/core/search';
import { useLive } from '@/data/live';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { displayFor } from '@/prefs/prefs';
import { useApp } from '@/ui/app/context';
import { Tip } from '@/ui/kit/popover';
import { CaptureButton } from '@/ui/capture/SideCapture';
import { useCaptureDrop } from '@/ui/capture/useCaptureDrop';
import { collapseStacks, flattenEntries } from '@/core/stacks';
import { AUCTIONS_VIEW, AuctionsView } from '@/ui/auctions/AuctionsView';
import { AUCTION_LAYOUTS } from '@/ui/display/settings';
import { DisplayBar } from '@/ui/display/DisplayBar';
import { useShuffleSeed } from '@/ui/display/shuffle';
import { FeedBar } from '@/ui/home/FeedBar';
import { LooksContext } from '@/ui/home/useShellLook';
import { collapsesStacks, entryItem } from '@/ui/layout/entries';
import { LibraryLayout } from '@/ui/layout/LibraryLayout';
import { usePointerPress } from './pointer_press';
import { useCollectionLooks } from '@/ui/look/identity';
import { CollectionStrip } from '@/ui/home/CollectionStrip';
import { HomeEmpty } from '@/ui/home/HomeEmpty';
import { filterHome, homeChips, orderItems, showPins } from '@/ui/home/feed';
import { SettingsSheet } from '@/ui/settings/SettingsSheet';
import { CollectionsView } from '@/ui/views/CollectionsView';
import { CollectionPage } from '@/ui/page/CollectionPage';
import { pageCollection, useCollectionPage } from '@/ui/page/controller';
import { shownStyle } from '@/ui/page/look';
import { easeLayout } from '@/ui/kit/motion';
import { PageBackdrop, groundTone } from '@/ui/page/PageBackdrop';
import {
  documentTitle,
  homeRoute,
  homeScope,
  routePath,
  useRoute,
  viewKey as viewKeyOf,
  withHome,
  type HomeFilter,
  type HomeSet,
} from '@/ui/route';
import { SearchContext, searchScope, useSearchState } from '@/ui/search/context';
import { isSearchKey } from '@/ui/search/keys';
import { NoResults, ResultsHeader } from '@/ui/search/ResultsHeader';
import { PageHits, usePageHits } from '@/ui/search/PageHits';
import { GridTabStop, useFocusRescue } from './grid_focus';
import { MAIN_ID, SkipLink } from './SkipLink';
import { useSearchHighlight } from '@/ui/search/highlight';
import { AttentionPanel } from './AttentionPanel';
import { libraryBody } from './body';
import { GridSkeleton } from './GridSkeleton';
import { sidebarCounts } from './counts';
import { BatchBar } from './organize/BatchBar';
import { ConfirmDialog, type ConfirmRequest } from './ConfirmDialog';
import { ItemContextMenu } from './organize/ItemContextMenu';
import { useShortcuts } from './organize/shortcuts';
import type { Mover } from './Masonry';
import { Overlay } from './Overlay';
import { PinnedStrip } from './PinnedStrip';
import { sceneOf, sceneShift, type Scene, type SceneShift } from './scene';
import { usePageTransitions } from './viewTransition';
import { PinsContext } from './organize/pins';
import { ScopeHeader } from './ScopeHeader';
import { HomeLogo, Rail, Sidebar } from './Sidebar';
import { SignOutDialog } from './SignOutDialog';
import { StackSheet } from './stacks/StackSheet';
import { UiContext, type UiState } from './ui-state';
import { useServerSearch } from './useServerSearch';
import { HeaderTargetContext, useHeaderTargetOf } from '@/ui/page/headerTarget';
import { ReportProblem } from '@/ui/report/ReportProblem';
import '@/styles/home.css';

type SearchRpc = { results?: { item_id: string }[]; truncated?: boolean };

const RAIL_KEY = 'saver.sidebar';
const PHONE = '(max-width: 767px)';

function readRail(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === 'rail';
  } catch {
    return false;
  }
}

export function LibraryScreen() {
  const app = useApp();
  const { library, calendar, prefs, setPrefs, local, online, session } = app;
  const [route, go] = useRoute();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [panel, setPanel] = useState<'settings' | 'signout' | 'attention' | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [rail, setRailState] = useState(readRail);
  const seed = useShuffleSeed();
  const looks = useCollectionLooks();
  const setRail = (next: boolean) => {
    setRailState(next);
    setPeek(false);
    try {
      localStorage.setItem(RAIL_KEY, next ? 'rail' : 'full');
    } catch {
      // Remembering the sidebar is a convenience; without storage it opens full next time.
    }
  };
  const scroller = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const results = useRef<HTMLDivElement>(null);
  const nav = useRef<Mover | null>(null);
  // The card the keyboard went to, until it is drawn and takes the focus.
  const pendingFocus = useRef<string | null>(null);

  // The search: driven by the sidebar's field, shown here (R-06, R-07).
  const search = useSearchState({
    origin: route.scope,
    onExit: () => {
      if (route.search) go(homeRoute());
    },
    onFocus: () => {
      if (window.matchMedia?.(PHONE).matches) setNavOpen(true);
      else if (rail) setPeek(true);
    },
  });
  const searching = search.active;

  // A saved search sets its chips; going anywhere else clears the search.
  const saved = useLive(
    async () => (route.search ? ((await local.searches.get(route.search)) ?? null) : null),
    [local, route.search],
    null,
  );
  const path = routePath(route);
  const { setChips, clear: clearSearch } = search;
  useEffect(() => {
    if (saved) setChips(saved.chips);
  }, [saved, setChips]);
  useEffect(() => {
    if (!route.search) clearSearch();
  }, [path, route.search, clearSearch]);

  // ⌘K and `/` go to the search from anywhere (R-06); a folded sidebar opens over the page.
  const openItem = route.item;
  const focusSearch = search.focus;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = isSearchKey(e);
      if (!key) return;
      e.preventDefault();
      // The item overlay holds the focus: ⌘K closes it first.
      if (openItem) go({ ...route, item: null }, true);
      focusSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusSearch, openItem, go, route]);

  // What the main area shows, and from which items.
  const isHome = route.page === 'home' && !searching;
  const homeSet: HomeSet = route.home?.set ?? prefs.homeSet;
  const filters = useMemo(() => route.home?.filters ?? [], [route.home?.filters]);
  const scopeJson = JSON.stringify(
    searching
      ? searchScope(search.within)
      : route.page === 'home'
        ? homeScope(route, prefs.homeSet)
        : route.scope,
  );
  // The scope keeps its identity while it stays the same: a new object would search again.
  const scope = useMemo(() => JSON.parse(scopeJson) as Scope, [scopeJson]);

  const resolved = useMemo(
    () => (searching ? resolveSearch(search.chips, search.typing, Date.now(), calendar) : null),
    [searching, search.chips, search.typing, calendar],
  );

  // Text also asks the server when online: article and transcript text are not in this browser.
  const rpc = useCallback(
    async (p: Record<string, unknown>) => {
      const { data, error } = await session.install.auth.client.rpc('search', { p });
      if (error) throw error;
      return data as SearchRpc;
    },
    [session],
  );
  const known = useCallback((id: string) => library.index.byId.has(id), [library.index]);
  const { server, coverage } = useServerSearch({
    resolved,
    online,
    rpc,
    trash: scope.kind === 'trash',
    known,
  });

  const scoped = useMemo(
    () => searchItems(library.index, scope, resolved, Date.now(), calendar, server?.ids),
    [library.index, scope, resolved, calendar, server],
  );
  // Lines written on collection pages (audit AU-7), for plain text: a type, tag, color or date
  // chip says what kind of item is wanted, and a page line is none of them.
  const c = resolved?.criteria;
  const pageText =
    c && scope.kind !== 'trash' && !c.types.length && !c.dates && !c.colors.length
      ? !resolved.tags.length && !resolved.sites.length && !resolved.impossible
        ? c.text
        : ''
      : '';
  const pageHits = usePageHits(pageText, scope.kind === 'collection' ? scope.id : null);
  // A collection without a search is a page; its items go in page order.
  const pageId = library.ready ? pageCollection(route, searching, library.index) : null;
  const collectionPage = useCollectionPage(pageId, scoped);
  // WP-10.65: an item opened over this page can make one of its versions the page's header.
  const headerTarget = useHeaderTargetOf(collectionPage);

  // The Display settings of this view (R-17): a search has its own key.
  const vk = searching ? 'search' : viewKeyOf(route);
  const display = displayFor(prefs, vk);
  const sort = isHome && route.home?.sort === 'random' ? 'random' : display.sort;
  const filtered = useMemo(
    () => (isHome ? filterHome(scoped, filters, library.index) : scoped),
    [isHome, scoped, filters, library.index],
  );
  const ordered = useMemo(
    () => (collectionPage ? collectionPage.order : orderItems(filtered, sort, seed)),
    [collectionPage, filtered, sort, seed],
  );
  // Stacks show as one tile with no search or filter, in the layouts that draw one (R-25, C13).
  // List and Film show members one by one; a collection page collapses them in RestSection. The
  // overlay, the selection's ranges and the batch bar go through members in the order shown.
  const entries = useMemo(
    () =>
      collapseStacks(ordered, library.stacks, {
        active:
          !collectionPage &&
          !searching &&
          !(isHome && filters.length > 0) &&
          collapsesStacks(display.layout),
      }),
    [ordered, library.stacks, collectionPage, searching, isHome, filters.length, display.layout],
  );
  const items = useMemo(
    () => (collectionPage ? ordered : flattenEntries(entries)),
    [collectionPage, ordered, entries],
  );
  // The arrow keys move over what is shown: a stack is one stop, its top member.
  const stops = useMemo(
    () => (collectionPage ? ordered : entries.map(entryItem)),
    [collectionPage, ordered, entries],
  );
  const position = useMemo(() => new Map(items.map((item, i) => [item.id, i])), [items]);
  const stopAt = useMemo(() => new Map(stops.map((item, i) => [item.id, i])), [stops]);
  // The cards are one Tab stop, the one the keyboard is on (grid_focus.ts); a focused card that
  // leaves (trashed, archived) hands the focus to its neighbour, never to the body.
  const tabStop = anchor && stopAt.has(anchor) ? anchor : (stops[0]?.id ?? null);
  useFocusRescue(stops, (id) => focusCard(id));

  // Paste and drop save into Home or the open collection (R-51, C15).
  const collectionId = route.scope.kind === 'collection' ? route.scope.id : null;
  useCaptureDrop(collectionId);

  // The tab's title follows the view (R-11).
  const title = documentTitle(route, {
    collection: (id) => (library.index.collectionById.get(id)?.name as string | undefined) ?? null,
    tag: (norm) => library.index.tagNames().find((n) => n.norm === norm)?.display ?? null,
    searching,
  });
  useEffect(() => {
    document.title = title;
  }, [title]);

  // A new view starts at the top with nothing selected.
  const viewId = `${path}|${filters.join(',')}|${searching}|${scopeJson}`;
  useEffect(() => {
    setSelection(new Set());
    setAnchor(null);
    scroller.current?.scrollTo({ top: 0 });
  }, [viewId]);

  useSearchHighlight(results, searching ? search.typing : '');

  const open = useCallback(
    (id: string) => route.item !== id && go({ ...route, item: id }),
    [go, route],
  );
  const close = useCallback(() => go({ ...route, item: null }, true), [go, route]);

  // A plain press marks where the keyboard starts; the click that follows opens the item. A stack
  // tile presses every member in one event, and each call builds on the last (pointer_press.ts).
  const onPointer = usePointerPress({ items, position, anchor, setAnchor, setSelection });

  const onActivate = useCallback(
    (e: React.MouseEvent, item: Row) => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (selection.size) setSelection(new Set());
      open(item.id);
    },
    [open, selection],
  );

  const selectedIds = useMemo(
    () => items.filter((i) => selection.has(i.id)).map((i) => i.id),
    [items, selection],
  );

  const ui: UiState = useMemo(
    () => ({
      openSettings: () => setPanel('settings'),
      openSignOut: () => setPanel('signout'),
      openAttention: () => setPanel('attention'),
      openItem: open,
      confirm: (options) => new Promise<boolean>((resolve) => setConfirm({ ...options, resolve })),
    }),
    [open],
  );

  const body = libraryBody({
    scope,
    ready: library.ready,
    count: items.length,
    searching,
    saved: Boolean(route.search),
  });
  const piles = route.page === 'collections' && !searching;
  const auctions = body.kind === 'auctions' || body.kind === 'plan';

  // All collections and Auctions show no items: the grid's keys have nothing there to act on.
  useShortcuts({
    links: collectionPage?.links.size
      ? {
          has: (id) => collectionPage.links.has(id),
          remove: (ids) =>
            void collectionPage.editor.unfeatureItems(collectionPage.collectionId, ids),
        }
      : undefined,
    enabled: !route.item && !panel && !confirm && !piles && !auctions,
    items,
    selectedIds,
    selectAll: () => setSelection(new Set(items.map((i) => i.id))),
    clear: () => setSelection(new Set()),
    move: (dir, extend) => {
      const current = anchor && stopAt.has(anchor) ? stopAt.get(anchor)! : -1;
      const next = current < 0 ? 0 : (nav.current?.(current, dir) ?? current);
      const target = stops[Math.min(Math.max(next, 0), stops.length - 1)];
      if (!target) return;
      // Nothing that way: the selection stays as it is (a multi-selection does not collapse).
      if (next !== current) {
        if (extend) setSelection(new Set([...selection, target.id]));
        else setSelection(new Set([target.id]));
        setAnchor(target.id);
      }
      // Focus follows the keyboard, so the card shows its focus ring and actions (WP-10.13). A
      // card scrolled into view is drawn a frame or two later; it takes the focus then.
      focusCard(target.id);
    },
    open: (id) => {
      const which = id ?? anchor;
      if (which) open(which);
    },
    trash: scope.kind === 'trash',
    pins: Boolean(collectionPage),
  });

  function focusCard(id: string) {
    pendingFocus.current = id;
    let frames = 0;
    const tryFocus = () => {
      if (pendingFocus.current !== id) return;
      const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
      if (el) {
        pendingFocus.current = null;
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else if ((frames += 1) <= 30) requestAnimationFrame(tryFocus);
      else pendingFocus.current = null;
    };
    tryFocus();
  }

  const deselect = useCallback(() => setSelection(new Set()), []);
  const setFilters = (next: HomeFilter[]) => go(withHome(route, { filters: next }));
  const setHomeSet = (set: HomeSet) => {
    setPrefs((p) => ({ ...p, homeSet: set }));
    // A legacy #/inbox or #/all names its set; the choice goes on at plain Home.
    if (route.home?.set) go(homeRoute(filters));
  };

  const counts = useMemo(
    () => sidebarCounts(library.index, Date.now(), calendar),
    [library.index, calendar],
  );
  const chips = useMemo(
    () => (isHome ? homeChips(scoped, library.index, filters) : []),
    [isHome, scoped, library.index, filters],
  );
  const favorites = useMemo(
    () => (isHome ? scoped.filter((i) => i.favorite).length : 0),
    [isHome, scoped],
  );

  const grid = (
    <ItemContextMenu selectedIds={selectedIds} trash={scope.kind === 'trash'}>
      <div key={viewId}>
        <LibraryLayout
          entries={entries}
          display={display}
          viewKey={vk}
          selection={selection}
          onOpen={(i: Row) => open(i.id)}
          onCardClick={onActivate}
          onPointer={onPointer}
          scroller={scroller}
          nav={nav}
        />
      </div>
    </ItemContextMenu>
  );

  // The scene the main pane shows, and how it changed from the last one (scene.ts).
  const scene = sceneOf(route, { searching, pageId, piles, auctions });
  const viewTransit = usePageTransitions(
    useCallback((id: string) => library.index.hierarchy.ancestors(id), [library.index]),
    scroller,
    !reduce,
  );
  const lastScene = useRef<Scene | null>(null);
  const shiftOf = useRef<{ key: string; shift: SceneShift | null }>({ key: '', shift: null });
  if (shiftOf.current.key !== scene.key) {
    shiftOf.current = {
      key: scene.key,
      // A view transition draws a step between pages itself: the scene stays still under it.
      shift: viewTransit.current
        ? null
        : sceneShift(lastScene.current, scene, (id) => library.index.hierarchy.ancestors(id)),
    };
  }
  useEffect(() => {
    lastScene.current = scene;
  });

  let content;
  if (collectionPage)
    content = (
      <div className="pt-5 md:pt-8">
        {showPins(route, searching) && (
          // On the page's backdrop, outside its document: ink that reads on the backdrop.
          <div data-page-ground={groundTone(shownStyle(collectionPage.page, collectionPage.seed))}>
            <PinnedStrip onOpen={open} collectionId={collectionPage.collectionId} />
          </div>
        )}
        <CollectionPage
          key={collectionPage.collectionId}
          controller={collectionPage}
          selection={selection}
          selectedIds={selectedIds}
          onPointer={onPointer}
          onActivate={onActivate}
          onOpen={(i: Row) => open(i.id)}
          onDeselect={deselect}
          scroller={scroller}
          nav={nav}
          keys={!route.item && !panel && !confirm}
        />
      </div>
    );
  // The page's rows are still being read (a moment): placeholder cards meanwhile, not a grid of
  // the wrong items and not an empty page.
  else if (pageId || !library.ready)
    content = (
      <div className="pt-7 md:pt-10">
        <GridSkeleton />
      </div>
    );
  else if (piles)
    content = (
      <div className="pt-8 md:pt-10">
        <CollectionsView />
      </div>
    );
  else if (auctions)
    content = (
      <div className="pt-8 md:pt-10">
        <AuctionsView scroller={scroller} />
      </div>
    );
  else if (searching)
    content = (
      <div ref={results} className="pt-7 md:pt-10" data-search-results>
        <ResultsHeader
          count={items.length}
          lines={pageHits.length}
          coverage={coverage}
          notHereYet={server?.notHereYet ?? 0}
        />
        <PageHits hits={pageHits} />
        {body.kind !== 'empty' ? grid : pageHits.length === 0 && <NoResults />}
      </div>
    );
  else if (route.page === 'home')
    content = (
      <div className="home pt-6 md:pt-8" data-home>
        <CollectionStrip />
        <FeedBar
          set={homeSet}
          counts={counts.home}
          filters={filters}
          chips={chips}
          favorites={favorites}
          onSet={setHomeSet}
          onFilters={setFilters}
        />
        {body.kind === 'empty' ? (
          <HomeEmpty
            set={homeSet}
            filtered={filters.length > 0}
            libraryEmpty={counts.all === 0}
            onEverything={() => setHomeSet('all')}
            onClearFilters={() => setFilters([])}
          />
        ) : (
          grid
        )}
      </div>
    );
  else
    content = (
      <div className="pt-7 md:pt-10">
        <ScopeHeader route={route} count={items.length} savedName={saved?.name ?? null} />
        {body.kind === 'empty' ? <Empty scope={scope} /> : grid}
      </div>
    );

  return (
    <SearchContext.Provider value={search}>
      <LooksContext.Provider value={looks}>
        <UiContext.Provider value={ui}>
          <PinsContext.Provider value={Boolean(collectionPage)}>
            {/* The first Tab stop on every route: past the sidebar, to the library (AU-1). */}
            <SkipLink />
            <div
              className={cn(
                'grid h-full grid-cols-1',
                rail ? 'md:grid-cols-[60px_minmax(0,1fr)]' : 'md:grid-cols-[248px_minmax(0,1fr)]',
              )}
            >
              <aside className="sb-aside relative hidden min-h-0 md:block">
                {rail ? (
                  <Rail route={route} onExpand={() => setRail(false)} onSearch={focusSearch} />
                ) : (
                  <Sidebar route={route} onCollapse={() => setRail(true)} />
                )}
                {rail && peek && (
                  <div className="sb-peek" data-sidebar-peek>
                    <Sidebar
                      route={route}
                      onCollapse={() => setPeek(false)}
                      onNavigate={() => setPeek(false)}
                      onBlurEmpty={() => setPeek(false)}
                    />
                  </div>
                )}
              </aside>
              <D.Root open={navOpen} onOpenChange={setNavOpen}>
                <D.Portal>
                  <D.Overlay className="fade-in fixed inset-0 z-40 bg-(--scrim) backdrop-blur-[6px]" />
                  <D.Content
                    className="sb-drawer fixed inset-y-0 left-0 z-50 w-[min(300px,86vw)] border-r border-line bg-bg shadow-(--panel-shadow) outline-none"
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    aria-describedby={undefined}
                  >
                    <D.Title className="sr-only">{t('sidebar.label')}</D.Title>
                    <Sidebar
                      route={route}
                      onNavigate={() => setNavOpen(false)}
                      onClose={() => setNavOpen(false)}
                    />
                  </D.Content>
                </D.Portal>
              </D.Root>
              <main className="relative flex min-h-0 min-w-0 flex-col">
                {/* The backdrop fades out with its page, not at once. */}
                <AnimatePresence>
                  {collectionPage && (
                    <motion.div
                      key="backdrop"
                      className="pointer-events-none absolute inset-0"
                      initial={reduce ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={easeLayout}
                    >
                      <PageBackdrop style={shownStyle(collectionPage.page, collectionPage.seed)} />
                    </motion.div>
                  )}
                </AnimatePresence>
                <div className="relative flex h-12 shrink-0 items-center gap-1 px-2 md:hidden">
                  <Tip label={t('sidebar.open')}>
                    <button
                      type="button"
                      className="sb-round pressable"
                      aria-label={t('sidebar.open')}
                      onClick={() => setNavOpen(true)}
                    >
                      <MenuIcon className="size-[18px]" />
                    </button>
                  </Tip>
                  <HomeLogo className="mr-auto" />
                  <CaptureButton route={route} side="bottom" className="sb-round pressable" />
                  <Tip label={t('nav.search')}>
                    <button
                      type="button"
                      className="sb-round pressable"
                      aria-label={t('nav.search')}
                      onClick={focusSearch}
                    >
                      <SearchIcon className="size-[18px]" />
                    </button>
                  </Tip>
                </div>
                <div
                  ref={scroller}
                  className={cn(
                    'main-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto',
                    isHome && 'is-home',
                  )}
                  onMouseDown={(e) => e.target === e.currentTarget && setSelection(new Set())}
                >
                  <div
                    className="main-pane mx-auto w-full max-w-[1720px] flex-1 pb-28"
                    id={MAIN_ID}
                    tabIndex={-1}
                    // A card that takes the focus (Tab, a click) is where the arrows start.
                    onFocus={(e) => {
                      const id = (e.target as HTMLElement).getAttribute('data-item');
                      if (id && id !== anchor) setAnchor(id);
                    }}
                    onMouseDown={(e) => e.target === e.currentTarget && setSelection(new Set())}
                  >
                    <div
                      key={scene.key}
                      className="scene"
                      data-shift={shiftOf.current.shift ?? undefined}
                    >
                      <GridTabStop.Provider value={tabStop}>{content}</GridTabStop.Provider>
                    </div>
                  </div>
                  {vk &&
                    !collectionPage &&
                    !pageId &&
                    !piles &&
                    !auctions &&
                    body.kind !== 'loading' && <DisplayBar viewKey={vk} />}
                  {auctions && (
                    <DisplayBar
                      viewKey={AUCTIONS_VIEW}
                      sorts={false}
                      layouts={AUCTION_LAYOUTS}
                      dates={false}
                    />
                  )}
                </div>
              </main>
            </div>
            {selectedIds.length > 0 && (
              <BatchBar
                ids={selectedIds}
                total={items.length}
                trash={scope.kind === 'trash'}
                sidebar={rail ? 60 : 248}
                onDone={() => setSelection(new Set())}
              />
            )}
            {/* A member opened from the sheet shows alone: the modal sheet would sit over the item
              and hold the page. The address keeps the stack, so closing the item brings it back. */}
            {route.stack && !route.item && (
              <StackSheet
                stackId={route.stack}
                onClose={() => go({ ...route, stack: null }, true)}
              />
            )}
            {route.item && (
              <HeaderTargetContext.Provider value={headerTarget}>
                <Overlay
                  itemId={route.item}
                  items={items}
                  onClose={close}
                  onMove={(id) => go({ ...route, item: id }, true)}
                />
              </HeaderTargetContext.Provider>
            )}
            <SettingsSheet
              open={panel === 'settings'}
              onOpenChange={(o) => setPanel(o ? 'settings' : null)}
            />
            <SignOutDialog
              open={panel === 'signout'}
              onOpenChange={(o) => setPanel(o ? 'signout' : null)}
            />
            <AttentionPanel
              open={panel === 'attention'}
              onOpenChange={(o) => setPanel(o ? 'attention' : null)}
            />
            <ConfirmDialog request={confirm} onDone={() => setConfirm(null)} />
            {/* ⌥⇧B or the account menu: a bug note with where the user was (user, 2026-11-29). */}
            <ReportProblem route={route} selectedIds={selectedIds} />
          </PinsContext.Provider>
        </UiContext.Provider>
      </LooksContext.Provider>
    </SearchContext.Provider>
  );
}

function Empty({ scope }: { scope: Scope }) {
  return (
    <div className="grid place-items-center py-28 text-center" data-empty>
      <p className="font-display max-w-[460px] text-[21px] leading-snug text-muted italic">
        {t(scope.kind === 'later' && scope.read ? 'empty.laterRead' : `empty.${scope.kind}`)}
      </p>
    </div>
  );
}
