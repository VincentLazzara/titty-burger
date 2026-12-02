// A collection as a page (WP-10.15, ADR-0013 §3, LIB-14; the user, 2026-11-07: "date is useless,
// we should be able to arrange rows how we want ... all unrowed ones go beneath the rows, rows are
// pinned to top"; Craft's pages, Bleep's rooms). The library window shows it for a collection
// without a search: behind it the backdrop (PageBackdrop, drawn by LibraryScreen), then the
// document in the page's colors and font: the head (cover, name, actions), the tabs, the blocks
// on every tab, the blocks of the tab (rows, text, dividers, subcollection links, whiteboards), the
// "New row" zone and "Everything else" (on a page with tabs, on the tab the cards have to
// themselves, or wherever the page puts them: core/page/tabs.ts). The inspector rail sits beside
// it, and the block dock (PageDock) at its right, in the gutter where there is room and in room
// the document makes for it where there is not, in the page's own colors. An unstyled page uses
// the library's own colors, so a collection nobody arranged looks as it did, with its items under
// the head.
//
// Keys: ⌘Z and ⇧⌘Z undo and redo page edits (not while typing in a field); ⌥ with the arrows
// moves the focused card (or the selection) within its row and to the row above or below; the
// plain arrows move the focus in the page's layout (nav.ts), also from a card scrolled out of
// view. The cards' right-click menu is the cards' alone: the page's text keeps the browser's
// menu, and pressing into a field lets go of the selected cards.
import { useLibraryGround } from '@/ui/look/scheme';
import type { Row } from '@saver/extension/sync/merge';
import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { PageEditError, type PageEditor } from '@/core/page/editor';
import type { Page } from '@/core/page/model';
import { CARDS_TAB, writeCardsTab } from '@/core/page/tabs';
import { t } from '@/messages/t';
import { loadPageFont } from '@/prefs/theme';
import { useApp } from '@/ui/app/context';
import type { Mover } from '@/ui/library/Masonry';
import { ItemContextMenu } from '@/ui/library/organize/ItemContextMenu';
import { answerUndoKey, libraryUndo, undoKeyHandedOn } from '@/ui/library/undo';
import { BlockList } from './BlockList';
import { FrozenBlocks } from './FrozenBlocks';
import { REST, type PageController } from './controller';
import {
  PageContext,
  placeAt,
  type BlockPlace,
  type InspectorTab,
  type PageContextValue,
  type TextEditorHandle,
} from './context';
import { PageDnd } from './dnd/PageDnd';
import { Inspector } from './inspector/Inspector';
import { insertPreset } from './inspector/inserts';
import { ItemHandlersContext, type ItemHandlers } from './items/handlers';
import { lookTheme, pageLook, shownStyle } from './look';
import { MoveToRowItems } from './MoveToRow';
import { PageDock } from './PageDock';
import { PageHeader } from './PageHeader';
import { nearestBox, pageBoxes, revealBox, type Dir } from './nav';
import { RestSection } from './RestSection';
import { useRevealLine } from './reveal';
import { LinkMenuItems } from './LinkMenu';
import { ChildrenStrip, ReadDownSections } from './Nested';
import { NestContext } from './nest_context';
import { tabDomId, tabPanelId, TabsBar } from './TabsBar';

const ARROWS: Record<string, Dir> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** How long a card moved with the keyboard may wait to take the focus back where it lands. */
const REFOCUS_MS = 2000;
const FIELDS = 'input, textarea, select, [contenteditable="true"]';

/** What a page edit that failed tells the user. */
export function pageError(error: unknown): string {
  if (error instanceof PageEditError) return t(`page.error.${error.code}`);
  return t('page.error.other', { reason: error instanceof Error ? error.message : String(error) });
}

export interface CollectionPageProps {
  controller: PageController;
  selection: ReadonlySet<string>;
  /** The selection in page order (the context menu acts on it). */
  selectedIds: string[];
  onPointer(e: React.MouseEvent, item: Row): void;
  onOpen(item: Row): void;
  onActivate?(e: React.MouseEvent, item: Row): void;
  /** Lets go of the selected cards (the user pressed into a field of the page). */
  onDeselect?(): void;
  scroller: RefObject<HTMLDivElement | null>;
  /** Arrow-key movement in the page's geometry (LibraryScreen's shortcuts call it). */
  nav: MutableRefObject<Mover | null>;
  /** ⌘Z and ⇧⌘Z listen: nothing (the overlay, a dialog) is over the page. */
  keys: boolean;
}

export function CollectionPage(props: CollectionPageProps) {
  const { controller: ctl, selection, scroller } = props;
  const app = useApp();
  const { page, editor, collectionId } = ctl;
  const style = useMemo(() => shownStyle(page, ctl.seed), [page, ctl.seed]);
  const ground = useLibraryGround();
  const look = pageLook(style, ground);
  useEffect(() => loadPageFont(style.font), [style.font]);
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('insert');
  const [fresh, setFresh] = useState<string | null>(null);
  const textEditors = useRef(new Map<string, TextEditorHandle>());
  const [editorsVersion, editorsChanged] = useReducer((n: number) => n + 1, 0);
  const root = useRef<HTMLDivElement>(null);
  const live = useRef({ ctl, focusedBlockId, selection });
  live.current = { ctl, focusedBlockId, selection };

  // Edits run one after another; a failure shows in the toast line.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const { notify } = app;
  const run = useCallback(
    <T,>(fn: (ed: PageEditor) => Promise<T>): Promise<T | undefined> => {
      const next = chain.current.then(() => fn(editor));
      chain.current = next.catch(() => undefined);
      return next.catch((e: unknown) => {
        notify(pageError(e), 'error');
        return undefined;
      });
    },
    [editor, notify],
  );

  // Waiters for the page rebuilt from the live rows (whenPage).
  const pageRef = useRef<Page>(page);
  pageRef.current = page;
  const waiters = useRef(new Set<() => void>());
  useEffect(() => {
    for (const w of [...waiters.current]) w();
  }, [page]);
  const whenPage = useCallback(
    (test: (p: Page) => boolean, timeoutMs = 3000) =>
      new Promise<boolean>((resolve) => {
        if (test(pageRef.current)) return resolve(true);
        const done = (v: boolean) => {
          clearTimeout(timer);
          waiters.current.delete(check);
          resolve(v);
        };
        const check = () => test(pageRef.current) && done(true);
        const timer = setTimeout(() => done(false), timeoutMs);
        waiters.current.add(check);
      }),
    [],
  );

  const insert = useCallback(
    async (presetId: string, at?: BlockPlace, extra?: Record<string, unknown>) => {
      const preset = insertPreset(presetId);
      if (!preset) return undefined;
      const blockProps = { ...structuredClone(preset.props), ...(extra ?? {}) };
      const { ctl: now, focusedBlockId: focused } = live.current;
      if (preset.kind === 'tab') {
        const id = await run((ed) => ed.addBlock('tab', blockProps));
        if (id) {
          now.setActiveTabId(id);
          setFresh(id);
        }
        return id;
      }
      const index = focused ? now.blocks.findIndex((b) => b.id === focused) : -1;
      // After the focused block, else after the last one shown, by id: the index in the list
      // shown is only a fallback (it is not the stored list's on a tab with blocks shown on
      // every tab, or the Cards tab; the 2026-11-29 index-handoff sweep).
      const place: BlockPlace = at ?? {
        ...placeAt(now.blocks, now.activeTabId, index >= 0 ? index + 1 : now.blocks.length),
        ...(index >= 0 ? { before: undefined, after: focused! } : {}),
      };
      // The derived Cards tab gets its block first, in the same undo step (core/page/tabs.ts).
      const id = await run((ed) =>
        place.parent === CARDS_TAB
          ? ed.transaction(async (tx) => {
              const tab = await writeCardsTab(tx, now.tabs);
              return tx.addBlock(preset.kind, blockProps, { ...place, parent: tab });
            })
          : ed.addBlock(preset.kind, blockProps, place),
      );
      if (id) {
        setFresh(id);
        setFocusedBlockId(id);
      }
      return id;
    },
    [run],
  );

  const registerTextEditor = useCallback((blockId: string, ed: TextEditorHandle | null) => {
    if (ed) textEditors.current.set(blockId, ed);
    else textEditors.current.delete(blockId);
    editorsChanged();
  }, []);

  const nest = useMemo(
    () => ({ links: ctl.links, sections: ctl.sections, homes: ctl.homes }),
    [ctl.links, ctl.sections, ctl.homes],
  );
  const activeTextEditor = useMemo(() => {
    void editorsVersion;
    const ed = focusedBlockId ? textEditors.current.get(focusedBlockId) : undefined;
    return ed && focusedBlockId ? { blockId: focusedBlockId, editor: ed } : null;
  }, [focusedBlockId, editorsVersion]);

  const value: PageContextValue = useMemo(
    () => ({
      collectionId,
      collection: ctl.collection,
      page,
      style,
      editor,
      blocks: ctl.blocks,
      containers: ctl.containers,
      tabs: ctl.tabs,
      cardsHere: ctl.cardsHere,
      activeTabId: ctl.activeTabId,
      setActiveTabId: ctl.setActiveTabId,
      focusedBlockId,
      setFocusedBlockId,
      inspector: {
        open: inspectorOpen,
        tab: inspectorTab,
        setOpen: setInspectorOpen,
        setTab: setInspectorTab,
        show: (tab) => {
          setInspectorTab(tab);
          setInspectorOpen(true);
        },
      },
      registerTextEditor,
      activeTextEditor,
      run,
      insert,
      whenPage,
      fresh,
      markFresh: setFresh,
      clearFresh: () => setFresh(null),
    }),
    [
      collectionId,
      ctl.collection,
      page,
      style,
      editor,
      ctl.blocks,
      ctl.containers,
      ctl.tabs,
      ctl.cardsHere,
      ctl.activeTabId,
      ctl.setActiveTabId,
      focusedBlockId,
      inspectorOpen,
      inspectorTab,
      registerTextEditor,
      activeTextEditor,
      run,
      insert,
      whenPage,
      fresh,
    ],
  );

  // The cards' handlers keep their identity: the library window makes new ones on every click
  // (the anchor moves), and every card drawn would draw again with them (review of WP-10.15).
  const latest = useRef(props);
  latest.current = props;
  const onPointer = useCallback(
    (e: React.MouseEvent, item: Row) => latest.current.onPointer(e, item),
    [],
  );
  const onOpen = useCallback((item: Row) => latest.current.onOpen(item), []);
  const onActivate = useCallback(
    (e: React.MouseEvent, item: Row) => latest.current.onActivate?.(e, item),
    [],
  );
  const handlers: ItemHandlers = useMemo(
    () => ({ selection, onPointer, onOpen, onActivate, scroller }),
    [selection, onPointer, onOpen, onActivate, scroller],
  );

  // A search hit on this page opens it at its line (audit AU-7); what a capture just saved here
  // (the toast's Open or Show, a paste or drop; round 2 AU-8) at its cards, on the tab they are on.
  useRevealLine(collectionId, ctl.activeTabId, ctl.setActiveTabId, root, page, ctl.tabs);

  // ⌘Z, ⇧⌘Z (and Ctrl+Y) undo and redo the page's edits, not a field's typing. The library's own
  // stack (a card trashed, a tag added: ui/library/undo.ts, audit AU-4) takes turns with this one:
  // whichever changed last answers, so this stack is watched there and the library's asked first.
  const { keys } = props;
  useEffect(() => (keys ? libraryUndo.watch(editor.history) : undefined), [keys, editor]);
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      // A notebook page with no step of its own for the key hands it on (undo.ts rule 1).
      const handed = undoKeyHandedOn(e);
      if ((e.defaultPrevented && !handed) || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      const target = e.target instanceof Element ? e.target : null;
      if (!handed && target?.closest(`${FIELDS}, [role="dialog"], [data-board]`)) return;
      if (answerUndoKey(e)) return;
      e.preventDefault();
      const redo = k === 'y' || e.shiftKey;
      void run((ed) => (redo ? ed.redo() : ed.undo()));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, run]);

  // A card moved with the keyboard keeps the focus where it lands: once, on the page that shows
  // the move, and only for a short while. A move that failed, or one that lands where the card is
  // not drawn (far along a strip), gives up, so the focus never jumps to it later (a sync, an
  // edit of the user's own).
  const refocus = useRef<{ id: string; container: string; until: number } | null>(null);
  useEffect(() => {
    const want = refocus.current;
    if (!want) return;
    if (Date.now() > want.until) {
      refocus.current = null;
      return;
    }
    const el = root.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(want.id)}"]`);
    const landed =
      want.container === REST
        ? !page.rowOf.has(want.id)
        : page.rowOf.get(want.id) === want.container;
    if (!el) {
      if (landed) refocus.current = null;
      return;
    }
    if (!landed) return;
    refocus.current = null;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [page]);

  const moveByKey = (itemId: string, dir: Dir) => {
    const { ctl: now, selection: sel } = live.current;
    const ids =
      sel.has(itemId) && sel.size > 1
        ? now.order.filter((i) => sel.has(i.id)).map((i) => i.id)
        : [itemId];
    const moving = new Set(ids);
    const from = now.containers.findIndex((c) => c.items.some((i) => i.id === itemId));
    if (from < 0) return;
    const source = now.containers[from];
    const at = source.items
      .slice(
        0,
        source.items.findIndex((i) => i.id === itemId),
      )
      .filter((i) => !moving.has(i.id)).length;
    let target = source;
    let index = at;
    if (dir === 'left') index = at - 1;
    else if (dir === 'right') index = at + 1;
    else target = now.containers[from + (dir === 'up' ? -1 : 1)];
    if (!target) return;
    const order = target.items.filter((i) => !moving.has(i.id)).map((i) => i.id);
    // Within the row, nothing before the first card or after the last; up or down, the card
    // keeps its place, or goes last in a shorter row.
    if (target === source && (index < 0 || index > order.length)) return;
    index = Math.min(index, order.length);
    const want = { id: itemId, container: target.id, until: Date.now() + REFOCUS_MS };
    refocus.current = want;
    void run(async (ed) => {
      await ed.moveItems(ids, { block: target.id === REST ? null : target.id, index }, order);
      return true;
    }).then((ok) => {
      if (!ok && refocus.current === want) refocus.current = null;
    });
  };

  // The plain arrows move the focus to the nearest card that way, as the page lays them out:
  // from the containers' layouts, so a card scrolled away (and not drawn) still has its place.
  // A card that is not drawn is scrolled into view, and LibraryScreen focuses it once it is.
  props.nav.current = (from, dir) => {
    const { ctl: now } = live.current;
    const item = now.order[from];
    const el = root.current;
    if (!item || !el) return from;
    const { boxes, strips } = pageBoxes(
      el,
      now.containers,
      style,
      app.library.assets,
      app.library.stacks,
    );
    const best = nearestBox(boxes, item.id, dir);
    const at = best ? now.order.findIndex((i) => i.id === best) : -1;
    if (at < 0) return from;
    if (!el.querySelector(`[data-item="${CSS.escape(best!)}"]`)) {
      const box = boxes.find((b) => b.id === best)!;
      revealBox(box, strips.get(best!), scroller.current);
    }
    return at;
  };

  // The page's own text keeps the browser's menu (paste, spelling): only a card opens the cards'
  // menu. Pressing into a field lets go of the selection, so the menu and the keys of the cards
  // stop acting on cards the user has left.
  const onContextMenu = (e: React.MouseEvent) => {
    if (!(e.target as Element).closest('[data-item]')) e.stopPropagation();
  };
  const onPointerDown = (e: React.PointerEvent) => {
    const target = e.target as Element;
    if (!live.current.selection.size || target.closest('[data-item]')) return;
    if (target.closest(FIELDS)) latest.current.onDeselect?.();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const dir = ARROWS[e.key];
    if (!dir || !e.altKey || e.metaKey || e.ctrlKey) return;
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
    const id = card?.dataset.item;
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    moveByKey(id, dir);
  };

  return (
    <PageContext.Provider value={value}>
      <NestContext.Provider value={nest}>
        <ItemHandlersContext.Provider value={handlers}>
          <PageDnd selection={selection}>
            <ItemContextMenu
              selectedIds={props.selectedIds}
              trash={false}
              extra={
                <>
                  <LinkMenuItems ids={props.selectedIds} />
                  <MoveToRowItems ids={props.selectedIds} />
                </>
              }
              only="[data-item]"
            >
              <div
                ref={root}
                className="page-root"
                data-inspector={inspectorOpen ? '' : undefined}
                onKeyDown={onKeyDown}
              >
                <motion.article
                  data-page={collectionId}
                  className="page-doc"
                  data-sheet={look.sheet ? '' : undefined}
                  data-colors={look.colors}
                  data-text={look.text ? '' : undefined}
                  data-heading={look.heading ? '' : undefined}
                  data-accent={look.accent ? '' : undefined}
                  data-texture={look.sheet && look.texture !== 'none' ? look.texture : undefined}
                  data-font={style.font}
                  data-cards={style.cardStyle ?? undefined}
                  data-wide={style.wide ? '' : undefined}
                  style={look.style}
                  onContextMenu={onContextMenu}
                  onPointerDown={onPointerDown}
                >
                  <PageHeader />
                  <TabsBar />
                  <div
                    {...(ctl.tabs.tabbed
                      ? {
                          role: 'tabpanel',
                          id: tabPanelId(collectionId),
                          'aria-labelledby': tabDomId(collectionId, ctl.activeTabId),
                        }
                      : {})}
                  >
                    {/* The same element on every tab, so a whiteboard there never reloads. */}
                    <FrozenBlocks />
                    {/* The subcollections go with the cards (under the blocks on every tab, so
                        those stay put); a page without tabs has none of those, so it leads. */}
                    {ctl.cardsHere && <ChildrenStrip />}
                    <BlockList />
                    {ctl.cardsHere && <RestSection />}
                    {ctl.cardsHere && <ReadDownSections />}
                  </div>
                </motion.article>
                <PageDock theme={lookTheme(look)} />
              </div>
            </ItemContextMenu>
            <Inspector />
          </PageDnd>
        </ItemHandlersContext.Provider>
      </NestContext.Provider>
    </PageContext.Provider>
  );
}
