// @vitest-environment jsdom
// vitest:page_shell (WP-10.15 review, ADR-0013 §3): the shell of a collection page. The cards'
// right-click menu covers only the cards, and pressing into a field lets go of the selection; the
// arrows move in the page's layout even from a card that is not drawn; a keyboard move that does
// not land gives the focus back to no one later; the tabs are a tab list (arrows, ⌥ arrows to move
// one, a tab panel), the cards' own tab among them (2026-11-29); the cover keeps its new height
// until the page shows it; the controller's setter keeps its identity.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo, useRef, type MutableRefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { pageBlockId, placeId } from '@/core/page/ids';
import { LibraryIndex } from '@/core/scope';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState, useApp } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import type { Mover } from '@/ui/library/Masonry';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { CollectionPage } from './CollectionPage';
import { useCollectionPage, type PageController } from './controller';
import { tabDomId } from './TabsBar';

vi.mock('@/data/library', async () => ({
  useItemStatus: () => null,
  usePageRows: (await import('@/test/page_rows')).usePageRowsFromApp,
}));

beforeEach(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const C = '01920000-0000-7000-8000-0000000000c1';
const CAL = { timeZone: 'UTC', firstWeekday: 1 };

const item = (id: string, title: string, day: number): Row =>
  ({
    id,
    type: 'image',
    title,
    created_at: new Date(Date.UTC(2026, 9, day)).toISOString(),
    deleted_at: null,
    purged_at: null,
    favorite: false,
    archived: false,
    pin_key: null,
  }) as Row;

const FIVE = [
  item('i1', 'Brass lamp', 1),
  item('i2', 'Azulejo tiles', 2),
  item('i3', 'Tram 28', 3),
  item('i4', 'Kilim rug', 4),
  item('i5', 'Monstera', 5),
];

const block = (id: string, kind: string, key: string, props: Record<string, unknown>): Row =>
  ({
    id,
    collection_id: C,
    kind,
    parent_id: null,
    sort_key: key,
    block_props: props,
    deleted_at: null,
  }) as Row;

const BLOCKS = [
  block('r1', 'row', 'a', { title: 'Kitchen wall', layout: 'grid' }),
  block('t1', 'text', 'c', {
    style: 'heading',
    doc: { type: 'paragraph', content: [{ type: 'text', text: 'Notes' }] },
  }),
];

const place = (itemId: string, blockId: string, key: string): Row =>
  ({
    id: placeId(C, itemId),
    collection_id: C,
    item_id: itemId,
    block_id: blockId,
    sort_key: key,
    deleted_at: null,
  }) as Row;

const PLACES = [place('i1', 'r1', 'a'), place('i2', 'r1', 'b')];

function mockEditor() {
  const ok = () => vi.fn(() => Promise.resolve());
  // The edits of a transaction go through its tx (the editor refuses calls made inside one).
  const tx = {
    addBlock: vi.fn(() => Promise.resolve('new-tab')),
    moveBlock: ok(),
    updateBlock: ok(),
    deleteBlock: ok(),
    setStyle: ok(),
  };
  return {
    history: new UndoStack(),
    addBlock: vi.fn(() => Promise.resolve('new-block')),
    updateBlock: ok(),
    moveBlock: ok(),
    deleteBlock: ok(),
    moveItems: ok(),
    setStyle: ok(),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    tx,
    transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
}

interface Seen {
  ctl: PageController[];
  nav: MutableRefObject<Mover | null> | null;
}

function Harness({
  editor,
  selection,
  onDeselect,
  seen,
}: {
  editor: PageEditor;
  selection: string[];
  onDeselect(): void;
  seen: Seen;
}) {
  const { library, calendar } = useApp();
  const members = useMemo(
    () => library.index.query({ kind: 'collection', id: C }, {}, Date.now(), calendar),
    [library.index, calendar],
  );
  const ctl = useCollectionPage(C, members, { editor });
  seen.ctl.push(ctl!);
  const nav = useRef<Mover | null>(null);
  seen.nav = nav;
  const set = useMemo(() => new Set(selection), [selection]);
  return (
    <CollectionPage
      controller={ctl!}
      selection={set}
      selectedIds={selection}
      onPointer={() => {}}
      onOpen={() => {}}
      onDeselect={onDeselect}
      scroller={{ current: null }}
      nav={nav}
      keys
    />
  );
}

function setup({
  items = FIVE,
  blocks = BLOCKS,
  places = PLACES,
  assets = new Map<string, Row[]>(),
  selection = [] as string[],
}: {
  items?: Row[];
  blocks?: Row[];
  places?: Row[];
  assets?: Map<string, Row[]>;
  selection?: string[];
} = {}) {
  const index = new LibraryIndex({
    items,
    collections: [{ id: C, name: 'Lisbon trip', parent_id: null, sort_key: 'a', deleted_at: null }],
    item_collections: items.map((i) => ({
      id: `m-${i.id}`,
      item_id: i.id,
      collection_id: C,
      deleted_at: null,
    })),
    item_tags: [],
    reading_content: [],
  });
  const editor = mockEditor();
  const onDeselect = vi.fn();
  const seen: Seen = { ctl: [], nav: null };
  const appFor = (rows: Row[]) =>
    ({
      account: {},
      library: {
        ready: true,
        index,
        assets,
        products: new Map(),
        auctions: new Map(),
        devices: new Map(),
        rules: [],
        pageBlocks: new Map([[C, rows]]),
        places: new Map([[C, places]]),
        collections: [],
      },
      prefs: DEFAULT_PREFS,
      setPrefs: vi.fn(),
      calendar: CAL,
      organize: { renameCollection: vi.fn(() => Promise.resolve()) },
      notify: vi.fn(),
      cache: { url: () => new Promise<string>(() => {}) },
    }) as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  const tree = (value: AppState) => (
    <AppContext.Provider value={value}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <Harness
            editor={editor as unknown as PageEditor}
            selection={selection}
            onDeselect={onDeselect}
            seen={seen}
          />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
  const view = render(tree(appFor(blocks)));
  const showBlocks = (rows: Row[]) => view.rerender(tree(appFor(rows)));
  return { ...view, editor, onDeselect, seen, showBlocks };
}

const card = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-cell] [data-item="${id}"]`)!;

describe('the cards’ context menu', () => {
  it('opens on a card, and leaves the browser’s menu to the page’s text', async () => {
    const { container } = setup({ selection: ['i1'] });
    const heading = container.querySelector('[data-block-kind="text"]')!;
    const outside = fireEvent.contextMenu(heading);
    // Not cancelled: the browser shows its own menu (paste, spelling).
    expect(outside).toBe(true);
    // (The item menu's own lines may add a key hint to the name: "Open ↵".)
    expect(screen.queryByRole('menuitem', { name: /^Open\b/ })).toBeNull();
    fireEvent.contextMenu(card(container, 'i1'));
    expect(await screen.findByRole('menuitem', { name: /^Open\b/ })).toBeTruthy();
  });

  it('lets go of the selection when the user presses into a field, not a card', () => {
    const { container, onDeselect } = setup({ selection: ['i1'] });
    fireEvent.pointerDown(card(container, 'i1'), { button: 0 });
    expect(onDeselect).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Collection name' }), { button: 0 });
    expect(onDeselect).toHaveBeenCalledTimes(1);
  });
});

describe('the arrows', () => {
  const many = Array.from({ length: 60 }, (_, i) => item(`m${i}`, `Item ${i}`, (i % 27) + 1));

  it('move from the layout, also from a card that is not drawn', () => {
    const { container, seen } = setup({ items: many, blocks: [], places: [] });
    const order = seen.ctl.at(-1)!.order;
    const nav = seen.nav!.current!;
    // From a drawn card: the one beside it.
    const right = nav(0, 'right');
    expect(right).not.toBe(0);
    expect(card(container, order[right].id)).toBeTruthy();
    // A card far down the page is not drawn; the arrows still move from it.
    const far = order.findIndex((i) => !card(container, i.id));
    expect(far).toBeGreaterThan(0);
    const up = nav(far, 'up');
    expect(up).not.toBe(far);
    expect(up).toBeLessThan(far);
  });
});

describe('a card moved with the keyboard', () => {
  it('does not take the focus later when its move failed', async () => {
    const { container, editor, showBlocks } = setup();
    editor.moveItems.mockRejectedValueOnce(new Error('offline'));
    const lamp = card(container, 'i1');
    act(() => lamp.focus());
    fireEvent.keyDown(lamp, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(editor.moveItems).toHaveBeenCalledTimes(1));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    // Later the page changes (a sync): the focus stays where the user put it.
    showBlocks([...BLOCKS]);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).not.toBe(card(container, 'i1'));
  });
});

describe('the tabs', () => {
  const TABS = [
    block('tab1', 'tab', 'e', { name: 'Ideas' }),
    block('tab2', 'tab', 'f', { name: 'Shopping' }),
  ];

  it('are a tab list of tabs only, each controlling the tab panel', () => {
    setup({ blocks: [...BLOCKS, ...TABS] });
    const list = screen.getByRole('tablist');
    const tabs = within(list).getAllByRole('tab');
    // The cards have a tab of their own, last (derived: no block yet).
    expect(tabs.map((t) => t.textContent)).toEqual(['Overview', 'Ideas', 'Shopping', 'Cards']);
    // Nothing else of the bar (menus, "Add tab") is inside the list.
    expect(within(list).queryAllByRole('button')).toEqual([]);
    for (const tab of tabs) {
      expect(tab.hasAttribute('aria-roledescription')).toBe(false);
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(panel?.getAttribute('role')).toBe('tabpanel');
    }
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id);
    // One tab stop: the tab on show.
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('move with the arrows, Home and End', async () => {
    setup({ blocks: [...BLOCKS, ...TABS] });
    const tab = (name: string) => screen.getByRole('tab', { name });
    act(() => tab('Overview').focus());
    fireEvent.keyDown(tab('Overview'), { key: 'ArrowRight' });
    await waitFor(() => expect(tab('Ideas').getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement).toBe(tab('Ideas'));
    fireEvent.keyDown(tab('Ideas'), { key: 'End' });
    await waitFor(() => expect(tab('Cards').getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement).toBe(tab('Cards'));
    fireEvent.keyDown(tab('Cards'), { key: 'ArrowLeft' });
    await waitFor(() => expect(tab('Shopping').getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(tab('Shopping'), { key: 'ArrowRight' });
    fireEvent.keyDown(tab('Cards'), { key: 'ArrowRight' });
    await waitFor(() => expect(tab('Overview').getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(tab('Overview'), { key: 'ArrowLeft' });
    await waitFor(() => expect(tab('Cards').getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(tab('Cards'), { key: 'Home' });
    await waitFor(() => expect(tab('Overview').getAttribute('aria-selected')).toBe('true'));
  });

  it('move a tab with ⌥ and the arrows', async () => {
    const { editor } = setup({ blocks: [...BLOCKS, ...TABS] });
    const ideas = screen.getByRole('tab', { name: 'Ideas' });
    act(() => ideas.focus());
    fireEvent.keyDown(ideas, { key: 'ArrowRight', altKey: true });
    // The derived Cards tab stays last: no block for it.
    await waitFor(() =>
      expect(editor.tx.moveBlock).toHaveBeenCalledWith('tab1', { index: 1 }, ['tab1', 'tab2']),
    );
    expect(editor.tx.addBlock).not.toHaveBeenCalled();
    // The first tab goes no further left; the page's own tab never moves.
    editor.tx.moveBlock.mockClear();
    fireEvent.keyDown(ideas, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Overview' }), {
      key: 'ArrowRight',
      altKey: true,
    });
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(editor.tx.moveBlock).not.toHaveBeenCalled();
    expect(editor.moveBlock).not.toHaveBeenCalled();
  });

  it('leave no room for a hidden menu after the last tab', () => {
    const { container } = setup({ blocks: [...BLOCKS, ...TABS] });
    // Only the tab on show draws its "…"; the others keep theirs out of the layout.
    const shown = [...container.querySelectorAll('.page-tab-more')].filter(
      (b) => !b.hasAttribute('data-hidden'),
    );
    expect(shown).toEqual([]);
    // A hidden "…" is hidden from screen readers too.
    for (const b of container.querySelectorAll('.page-tab-more[data-hidden]')) {
      expect(b.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('give the focus back to a tab renamed with F2 and Enter', async () => {
    setup({ blocks: [...BLOCKS, ...TABS] });
    const ideas = screen.getByRole('tab', { name: 'Ideas' });
    act(() => ideas.focus());
    fireEvent.keyDown(ideas, { key: 'F2' });
    const input = await screen.findByRole('textbox', { name: 'Tab name' });
    // While it is renamed, the panel's label still points at it.
    expect(document.getElementById(tabDomId(C, 'tab1'))).not.toBeNull();
    act(() => input.focus());
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => input.blur());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Ideas' })),
    );
  });

  it('make room for the menu of a tab opened with a right-click', async () => {
    setup({ blocks: [...BLOCKS, ...TABS] });
    const shopping = screen.getByRole('tab', { name: 'Shopping' });
    expect(shopping.hasAttribute('data-menu-room')).toBe(false);
    fireEvent.contextMenu(shopping);
    await waitFor(() => expect(shopping.hasAttribute('data-menu-room')).toBe(true));
  });
});

describe('the cover', () => {
  // A cover is an item id (a UUID).
  const PIC = '01920000-0000-7000-8000-0000000000a3';
  const ITEMS = [...FIVE, item(PIC, 'Alfama roofs', 6)];
  const COVER = [...BLOCKS, block(pageBlockId(C), 'page', '', { cover: PIC, cover_height: 240 })];
  const ASSETS = new Map<string, Row[]>([
    [
      PIC,
      [
        {
          id: 'a3',
          item_id: PIC,
          role: 'original',
          state: 'uploaded',
          mime: 'image/jpeg',
          sha256: 'ab'.repeat(32),
          width: 1200,
          height: 800,
          deleted_at: null,
        } as Row,
      ],
    ],
  ]);
  const band = (c: HTMLElement) => c.querySelector<HTMLElement>('.page-cover')!;

  it('keeps its new height after the drag until the page shows it', async () => {
    const { container, editor } = setup({ items: ITEMS, blocks: COVER, assets: ASSETS });
    const handle = screen.getByRole('button', { name: t('page.cover.resize') });
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 160 });
    expect(band(container).style.height).toBe('300px');
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 160 });
    await waitFor(() => expect(editor.setStyle).toHaveBeenCalledWith({ cover_height: 300 }));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    // Saved, but the page has not come back with it yet: no jump back to 240.
    expect(band(container).style.height).toBe('300px');
  });

  it('lets go of a drag the browser cancels', () => {
    const { container, editor } = setup({ items: ITEMS, blocks: COVER, assets: ASSETS });
    const handle = screen.getByRole('button', { name: t('page.cover.resize') });
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 160 });
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    expect(band(container).style.height).toBe('240px');
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 220 });
    expect(band(container).style.height).toBe('240px');
    expect(editor.setStyle).not.toHaveBeenCalled();
  });
});

describe('the page controller', () => {
  it('keeps setActiveTabId the same function across renders', () => {
    const { seen, rerender, container } = setup();
    void rerender;
    void container;
    const first = seen.ctl[0].setActiveTabId;
    act(() => seen.ctl.at(-1)!.setActiveTabId(null));
    expect(seen.ctl.length).toBeGreaterThan(1);
    expect(seen.ctl.at(-1)!.setActiveTabId).toBe(first);
  });
});
