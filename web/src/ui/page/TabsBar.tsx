// The tabs of a collection page (WP-10.15, ADR-0013 §3 `tab`; Craft's page tabs): shown once the
// page has a tab. The page's own blocks, when it has any, are its first tab ("Overview"). A tab
// is picked with a click, renamed with a double-click, F2 or its menu, moved by dragging or with
// ⌥← and ⌥→, and a block dragged by its handle onto a tab moves there. Deleting a tab moves its
// blocks to the page, or, after asking, deletes them too.
//
// The cards have a tab of their own, "Cards" (core/page/tabs.ts; the user, 2026-11-29: "have them
// in their own tab, rename that tab Pins or Ideas etc."): renamed and moved like any tab, derived
// until then. Its menu shows the cards on every tab instead, or removes it: the cards go under the
// first tab.
//
// A tab list (WAI-ARIA tabs, automatic activation): the list holds the tabs and nothing else,
// one tab stop (the tab on show), ←/→/Home/End move between them, and each tab controls the
// page's tab panel (CollectionPage). A tab's menu ("…") sits beside the list, laid over the end
// of its tab: shown on the tab on show, opened on another one with a right-click or Shift+F10,
// so no hidden button holds room after a tab. The tabs drag with the pointer only, so dnd-kit's
// role description stays off them.
import { useDroppable } from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Block } from '@/core/page/model';
import {
  CARDS_TAB,
  cardsShownOn,
  deletedWith,
  deleteTab,
  isCardsTab,
  movableTabs,
  moveTabTo,
  placeCards,
  tabLayout,
  type TabLayout,
  writeCardsTab,
} from '@/core/page/tabs';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from '@/ui/kit/menu';
import { useUi } from '@/ui/library/ui-state';
import { usePage } from './context';
import { dndId, pointerOnly, useDragState } from './dnd/state';
import { InlineText } from './InlineText';
import { Tip } from '@/ui/kit/popover';

export const tabName = (tab: Block | null) =>
  typeof tab?.props.name === 'string' ? tab.props.name.trim() : '';

/** The Cards tab: the derived one (no block) or the layout's Cards tab block. */
const isTheCardsTab = (tab: Block | null, layout: TabLayout) =>
  !tab || tab.id === layout.cardsBlock?.id;

/**
 * What a tab is called: its name, else "Cards" for the cards' tab (only the layout's: another tab
 * still flagged is an ordinary tab), else "Untitled tab".
 */
export const tabTitle = (tab: Block | null, layout: TabLayout) =>
  tabName(tab) || (isTheCardsTab(tab, layout) ? t('page.cards.tab') : t('page.tabs.untitled'));

/** The element id of a tab (null: the page's own, "Overview"; CARDS_TAB: the derived Cards tab). */
export const tabDomId = (collectionId: string, tabId: string | null) =>
  `page-tab-${collectionId}-${tabId ?? 'main'}`;
/** The element id of the page's tab panel. */
export const tabPanelId = (collectionId: string) => `page-tabpanel-${collectionId}`;

/** Where a tab's "…" sits: over the end of its tab (which leaves it room), from that end. */
const MORE_INSET = 28;

export function TabsBar() {
  const ctx = usePage();
  const {
    tabs: layout,
    activeTabId,
    setActiveTabId,
    insert,
    collectionId,
    run,
    whenPage,
    fresh,
  } = ctx;
  const drag = useDragState();
  const list = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const ends = useTabEnds(list);
  if (!layout.tabbed) return null;

  const hasBody = layout.order[0]?.id === null;
  const order = layout.order.map((e) => e.id);
  const movable = layout.order.filter((e) => e.id !== null);
  const focusTab = (id: string | null) =>
    document.getElementById(tabDomId(collectionId, id))?.focus();
  const pick = (id: string | null) => {
    setActiveTabId(id);
    focusTab(id);
  };
  const moveTab = async (id: string, by: -1 | 1) => {
    const ids = movableTabs(layout);
    const from = ids.indexOf(id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= ids.length) return;
    // The derived Cards tab, moved or passed, gets its block in the same undo step.
    const moved = await run((ed) => ed.transaction((tx) => moveTabTo(tx, layout, id, to)));
    // The tab's element moves in the list; the focus follows it there.
    const at = (p: Parameters<typeof tabLayout>[0]) => movableTabs(tabLayout(p, collectionId))[to];
    if (moved && (await whenPage((p) => at(p) === moved, 1500))) {
      if (activeTabId === id) setActiveTabId(moved);
      focusTab(moved);
    }
  };

  const onTabKey = (e: React.KeyboardEvent, id: string | null) => {
    const at = order.indexOf(id);
    const plain = !e.altKey && !e.metaKey && !e.ctrlKey;
    if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (id !== null) void moveTab(id, e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (!plain) return;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (at + 1) % order.length;
    else if (e.key === 'ArrowLeft') next = (at - 1 + order.length) % order.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = order.length - 1;
    if (next !== null) {
      e.preventDefault();
      pick(order[next]);
      return;
    }
    if (id === null) return;
    if (e.key === 'F2') {
      e.preventDefault();
      setRenaming(id);
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      setMenuFor(id);
    }
  };

  const tabDragging = drag.active?.type === 'tab';
  // A tab that shows the cards takes cards dropped on it, from a tab that does not show them.
  const takesCards = (id: string | null) => !ctx.cardsHere && cardsShownOn(layout, id);
  return (
    <nav className="page-tabs" aria-label={t('page.tabs.label')}>
      <div ref={list} className="page-tabs-list">
        <div role="tablist" aria-label={t('page.tabs.label')} className="page-tabs-tabs">
          {hasBody && (
            <BodyTab
              id={tabDomId(collectionId, null)}
              panel={tabPanelId(collectionId)}
              active={activeTabId === null}
              rest={takesCards(null)}
              onPick={() => setActiveTabId(null)}
              onKeyDown={(e) => onTabKey(e, null)}
            />
          )}
          <SortableContext
            items={movable.map((tab) => dndId.tab(tab.id!))}
            strategy={horizontalListSortingStrategy}
          >
            {movable.map(({ id, block, cards }) => (
              <TabChip
                // The Cards tab keeps its element when its block is written (the focus stays).
                key={cards ? CARDS_TAB : id}
                id={id!}
                tab={block}
                cards={cards}
                rest={takesCards(id)}
                domId={tabDomId(collectionId, id)}
                panel={tabPanelId(collectionId)}
                active={activeTabId === id}
                renaming={renaming === id || (renaming === null && fresh === id)}
                menuOpen={menuFor === id}
                onRename={(on) => {
                  setRenaming(on ? id : null);
                  // Done with Enter or Escape, the name field goes: the focus goes back to its tab
                  // (the derived Cards tab's, once named, is its block's).
                  if (!on) {
                    requestAnimationFrame(() => {
                      const at = document.activeElement;
                      if (!at || at === document.body) {
                        const el = cards ? cardsTabEl(list.current) : null;
                        if (el) el.focus();
                        else focusTab(id);
                      }
                    });
                  }
                }}
                onPick={() => setActiveTabId(id)}
                onMenu={() => setMenuFor(id)}
                onKeyDown={(e) => onTabKey(e, id)}
              />
            ))}
          </SortableContext>
        </div>
        {movable.map(({ id, block, cards }) => (
          <TabMenu
            key={cards ? CARDS_TAB : id}
            id={id!}
            tab={block}
            cards={cards}
            tabId={tabDomId(collectionId, id)}
            end={ends.get(id!)}
            shown={activeTabId === id && !tabDragging && renaming !== id}
            open={menuFor === id}
            onOpenChange={(o) => setMenuFor(o ? id : null)}
            onRename={() => setRenaming(id)}
            // Its tab goes: the focus goes to the tab on show, or the first one if it was that.
            onGone={() => {
              const rest = order.filter((x) => x !== id);
              if (activeTabId === id) pick(rest[0] ?? null);
              else focusTab(activeTabId);
            }}
          />
        ))}
        <Tip label={t('page.tabs.add')}>
          <button
            type="button"
            className="page-tab-add pressable"
            aria-label={t('page.tabs.add')}
            onClick={() => void insert('tab')}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </Tip>
      </div>
    </nav>
  );
}

/** A tab takes a dragged block, and dragged cards when it shows them and the tab on show not. */
const takes = (kind: string | undefined, rest: boolean) =>
  kind === 'block' || (kind === 'item' && rest);

/** The right end of each tab in the list's scrolling box, kept up to date. */
function useTabEnds(list: React.RefObject<HTMLDivElement | null>): Map<string, number> {
  const [ends, setEnds] = useState<Map<string, number>>(() => new Map());
  // One observer for the list and its tabs, made when the list appears (the bar draws nothing
  // without tabs) and kept across renders; each render reads the ends again (a rename, a new
  // tab, the pill moving) and watches the tabs it has not seen. The same ends keep the same map.
  const watch = useRef<{ el: HTMLElement; ro: ResizeObserver; seen: Set<Element> } | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const read = () => {
      if (!el) return;
      const next = new Map<string, number>();
      for (const w of el.querySelectorAll<HTMLElement>('[data-tab-wrap]')) {
        next.set(w.dataset.tabWrap!, w.offsetLeft + w.offsetWidth);
      }
      setEnds((now) =>
        now.size === next.size && [...next].every(([k, v]) => now.get(k) === v) ? now : next,
      );
    };
    if (watch.current && watch.current.el !== el) {
      watch.current.ro.disconnect();
      watch.current = null;
    }
    if (!el) return;
    if (!watch.current) {
      const ro = new ResizeObserver(read);
      ro.observe(el);
      watch.current = { el, ro, seen: new Set() };
    }
    const { ro, seen } = watch.current;
    const now = new Set(el.querySelectorAll('[data-tab-wrap]'));
    for (const w of now) if (!seen.has(w)) ro.observe(w);
    for (const w of seen) if (!now.has(w)) ro.unobserve(w);
    watch.current.seen = now;
    read();
  });
  useLayoutEffect(
    () => () => {
      watch.current?.ro.disconnect();
      watch.current = null;
    },
    [],
  );
  return ends;
}

function Pill() {
  return (
    <motion.span
      layoutId="page-tab-pill"
      className="page-tab-pill"
      transition={{ type: 'spring', stiffness: 520, damping: 38 }}
      aria-hidden
    />
  );
}

function BodyTab({
  id,
  panel,
  active,
  rest,
  onPick,
  onKeyDown,
}: {
  id: string;
  panel: string;
  active: boolean;
  /** Cards dropped on it go to "Everything else" (it shows them, the tab on show does not). */
  rest: boolean;
  onPick(): void;
  onKeyDown(e: React.KeyboardEvent): void;
}) {
  const drag = useDragState();
  const drop = useDroppable({ id: dndId.bodyTab, data: { type: 'tab', tabId: null, rest } });
  return (
    <button
      ref={drop.setNodeRef}
      id={id}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={panel}
      tabIndex={active ? 0 : -1}
      data-over={drop.isOver && takes(drag.active?.type, rest) ? '' : undefined}
      onClick={onPick}
      onKeyDown={onKeyDown}
      className="page-tab"
    >
      {active && <Pill />}
      <span className="relative">{t('page.tabs.main')}</span>
    </button>
  );
}

/** The Cards tab's element, whether its block is written yet or not. */
const cardsTabEl = (list: HTMLElement | null) =>
  list?.querySelector<HTMLElement>('[data-cards-tab] [role="tab"]') ?? null;

function TabChip({
  id,
  tab,
  cards,
  rest,
  domId,
  panel,
  active,
  renaming,
  menuOpen,
  onRename,
  onPick,
  onMenu,
  onKeyDown,
}: {
  id: string;
  /** Its block; null for the derived Cards tab. */
  tab: Block | null;
  /** The tab the cards have to themselves. */
  cards: boolean;
  /** Cards dropped on it go to "Everything else" (it shows them, the tab on show does not). */
  rest: boolean;
  domId: string;
  panel: string;
  active: boolean;
  renaming: boolean;
  /** Its "…" is open (also on a tab not on show, after a right-click): its end makes room. */
  menuOpen: boolean;
  onRename(on: boolean): void;
  onPick(): void;
  onMenu(): void;
  onKeyDown(e: React.KeyboardEvent): void;
}) {
  const ctx = usePage();
  const drag = useDragState();
  const { listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({
    id: dndId.tab(id),
    data: { type: 'tab', tabId: id, rest },
  });
  const name = tabName(tab);
  // The cards' tab is "Cards" until named; any other unnamed tab says it has no name.
  const fallback = tabTitle(tab, ctx.tabs);
  // A tab still flagged as the Cards tab but not the layout's (an older write) loses the flag.
  const surplus = tab !== null && isCardsTab(tab) && !isTheCardsTab(tab, ctx.tabs);
  const commit = (v: string) =>
    void ctx.run((ed) =>
      tab
        ? ed.updateBlock(id, { name: v || null, ...(surplus ? { cards: null } : {}) })
        : // The derived Cards tab is written with its name, one undo step.
          ed.transaction(async (tx) => void (await writeCardsTab(tx, ctx.tabs, { name: v }))),
    );
  return (
    <div
      ref={setNodeRef}
      role="none"
      data-tab-wrap={id}
      data-cards-tab={cards ? '' : undefined}
      className="page-tab-wrap"
      data-dragging={isDragging ? '' : undefined}
      data-over={isOver && takes(drag.active?.type, rest) ? '' : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {renaming ? (
        // The id stays, so the tab panel's label still names this tab while it is renamed.
        <span id={domId} className="page-tab" data-renaming="">
          <InlineText
            value={name}
            autoFocus
            singleLine
            placeholder={fallback}
            aria-label={t('page.tabs.name')}
            maxLength={60}
            onFocus={() => {
              // A new tab's name opens on its own; it stays open once the page forgets it is new.
              if (ctx.fresh === id) {
                onRename(true);
                ctx.clearFresh();
              }
            }}
            onCommit={(v) => (v || tab ? commit(v) : undefined)}
            onBlur={() => onRename(false)}
            className="page-tab-input"
          />
        </span>
      ) : (
        <button
          id={domId}
          type="button"
          role="tab"
          aria-selected={active}
          aria-controls={panel}
          tabIndex={active ? 0 : -1}
          onClick={onPick}
          onDoubleClick={() => onRename(true)}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => {
            e.preventDefault();
            onMenu();
          }}
          className="page-tab"
          data-menu-room={active || menuOpen ? '' : undefined}
          // The tab is its own handle: without it the drag sensors refuse a press on a button.
          data-drag-handle=""
          {...pointerOnly(listeners)}
        >
          {active && <Pill />}
          <span className={cn('relative', !name && !isTheCardsTab(tab, ctx.tabs) && 'text-muted')}>
            {name || fallback}
          </span>
        </button>
      )}
    </div>
  );
}

function TabMenu({
  id,
  tab,
  cards,
  tabId,
  end,
  shown,
  open,
  onOpenChange,
  onRename,
  onGone,
}: {
  id: string;
  /** Its block; null for the derived Cards tab. */
  tab: Block | null;
  /** The tab the cards have to themselves: its menu moves them, not its blocks. */
  cards: boolean;
  tabId: string;
  /** The right end of its tab in the list. */
  end: number | undefined;
  shown: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onRename(): void;
  /** Its tab went (deleted, or the cards left it): where the focus goes instead. */
  onGone(): void;
}) {
  const ctx = usePage();
  const ui = useUi();
  const name = tabTitle(tab, ctx.tabs);
  const blocks = tab?.children.length ?? 0;
  // A delete with its blocks keeps the ones on every tab (core/page/tabs.ts deleteTab).
  const deletable = deletedWith(tab);
  // Set by an item that takes the tab away, so the closing menu does not focus a gone trigger.
  const gone = useRef(false);
  const keepBlocks = async () => {
    // One edit, so one undo step: the tab's blocks go to the end of the body, then the tab goes.
    ctx.setActiveTabId(null);
    await ctx.run((ed) => ed.deleteBlock(id, { keepChildren: true }));
  };
  const deleteAll = async () => {
    const ok = await ui.confirm({
      title: t('page.tabs.deleteTitle', { name }),
      body: t('page.tabs.deleteBody', { count: deletable }),
      action: t('page.tabs.deleteAll'),
      danger: true,
    });
    if (!ok) return;
    // The Cards tab's cards go under the first tab with it (core/page/tabs.ts placeCards).
    await ctx.run((ed) =>
      ed.transaction((tx) =>
        cards
          ? placeCards(tx, ctx.tabs, 'first', { remove: true, deleteBlocks: true, page: ctx.page })
          : deleteTab(tx, ctx.page, id),
      ),
    );
  };
  // The first tab once this one is gone: where removing the Cards tab puts the cards.
  const first = ctx.tabs.order.find((e) => e.id !== id);
  const firstName = !first
    ? ''
    : first.id === null
      ? t('page.tabs.main')
      : tabTitle(first.block, ctx.tabs);
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <button
          type="button"
          className="page-tab-more"
          aria-label={t('page.tabs.menu')}
          aria-describedby={tabId}
          // In the tab order only for the tab on show: Tab goes from that tab to its menu.
          tabIndex={shown ? 0 : -1}
          data-hidden={shown || open ? undefined : ''}
          aria-hidden={shown || open ? undefined : true}
          style={end === undefined ? undefined : { left: end - MORE_INSET }}
        >
          <Ellipsis className="size-3.5" aria-hidden />
        </button>
      </MenuTrigger>
      <MenuContent
        align="start"
        onCloseAutoFocus={(e) => {
          if (gone.current) {
            gone.current = false;
            e.preventDefault();
            onGone();
            return;
          }
          // The "…" of a tab not on show hides again: the focus goes to its tab instead.
          if (shown) return;
          e.preventDefault();
          document.getElementById(tabId)?.focus();
        }}
      >
        <MenuItem onSelect={onRename}>
          <Pencil />
          {t('page.tabs.rename')}
        </MenuItem>
        {cards && (
          <MenuCheckboxItem
            checked={false}
            onCheckedChange={() => {
              // An empty Cards tab hides meanwhile; one with blocks stays, as an ordinary tab.
              gone.current = blocks === 0;
              void ctx.run((ed) => ed.transaction((tx) => placeCards(tx, ctx.tabs, 'every')));
            }}
          >
            {t('page.block.everyTab')}
          </MenuCheckboxItem>
        )}
        <MenuSeparator />
        {cards ? (
          <MenuItem
            onSelect={() => {
              gone.current = true;
              void ctx.run((ed) =>
                ed.transaction((tx) => placeCards(tx, ctx.tabs, 'first', { remove: true })),
              );
            }}
          >
            <Trash2 />
            {t('page.cards.remove', { name: firstName })}
          </MenuItem>
        ) : (
          <MenuItem onSelect={() => void keepBlocks()}>
            <Trash2 />
            {t('page.tabs.deleteKeep')}
          </MenuItem>
        )}
        <MenuItem danger onSelect={() => void deleteAll()} disabled={!deletable}>
          <Trash2 />
          {t('page.tabs.deleteAll')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
