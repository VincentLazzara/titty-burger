// @vitest-environment jsdom
// vitest:page_cards_tab (the user, 2026-11-29: "Why are ALL cards always pinned to bottom? ... have
// them in their own tab, rename that tab Pins or Ideas ... I'd rather it be the whiteboard [on
// every tab]"; core/page/tabs.ts). On a page with tabs the cards show on a tab of their own, a
// derived one until it is edited, and the edits that need its block write it first; its menu and
// the cards' own menu put them on every tab or under the first; a block shown on every tab draws
// above each tab's blocks; a page without tabs is as it was.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { cardsTabId, pageBlockId, placeId } from '@/core/page/ids';
import { LibraryIndex } from '@/core/scope';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState, useApp } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import type { Mover } from '@/ui/library/Masonry';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { CollectionPage } from './CollectionPage';
import { useCollectionPage } from './controller';

// jsdom has no CSS.escape. Set for the whole file, not per test: CardsPlace's focus retry runs a
// frame after its 1.5 s wait for the page, which outlives the test that picked a place, and
// found the per-test stub gone (integration check, 2026-11-29: an uncaught TypeError at
// CardsPlace.tsx:72 failed `make test-web` under load).
if (!globalThis.CSS?.escape) (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s };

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
/** The Cards tab block's id, the same in every browser (core/page/ids.ts). */
const COMPUTED = { id: cardsTabId(C) };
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

const ITEMS = [
  item('i1', 'Brass lamp', 1),
  item('i2', 'Azulejo tiles', 2),
  item('i3', 'Tram 28', 3),
  item('i4', 'Kilim rug', 4),
];

const block = (
  id: string,
  kind: string,
  key: string,
  props: Record<string, unknown>,
  parent: string | null = null,
): Row =>
  ({
    id,
    collection_id: C,
    kind,
    parent_id: parent,
    sort_key: key,
    block_props: props,
    deleted_at: null,
  }) as Row;

const doc = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
/** The Organization page's shape: a block in the body, then two tabs with a block each. */
const BODY = [
  block('r1', 'row', 'a', { title: 'Kitchen wall', layout: 'grid' }),
  block('t1', 'text', 'c', { style: 'heading', doc: doc('Plan') }),
];
const TABS = [
  block('tab1', 'tab', 'e', { name: 'To Do' }),
  block('tab2', 'tab', 'f', { name: 'Notes' }),
  block('x1', 'text', 'a', { style: 'todo', checked: false, doc: doc('Drawers') }, 'tab1'),
  block('x2', 'text', 'a', { style: 'body', doc: doc('Rags') }, 'tab2'),
];
const PAGE = [...BODY, ...TABS];
const pageRow = (props: Record<string, unknown>) => block(pageBlockId(C), 'page', '', props);

const place = (itemId: string, blockId: string, key: string): Row =>
  ({
    id: placeId(C, itemId),
    collection_id: C,
    item_id: itemId,
    block_id: blockId,
    sort_key: key,
    deleted_at: null,
  }) as Row;
const PLACES = [place('i1', 'r1', 'a')];

function mockEditor() {
  const ok = () => vi.fn(() => Promise.resolve());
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

function Harness({ editor }: { editor: PageEditor }) {
  const { library, calendar } = useApp();
  const members = useMemo(
    () => library.index.query({ kind: 'collection', id: C }, {}, Date.now(), calendar),
    [library.index, calendar],
  );
  const ctl = useCollectionPage(C, members, { editor });
  const nav = useRef<Mover | null>(null);
  return (
    <CollectionPage
      controller={ctl!}
      selection={new Set()}
      selectedIds={[]}
      onPointer={() => {}}
      onOpen={() => {}}
      scroller={{ current: null }}
      nav={nav}
      keys
    />
  );
}

function setup(blocks: Row[] = PAGE, { child = false }: { child?: boolean } = {}) {
  const index = new LibraryIndex({
    items: ITEMS,
    collections: [
      { id: C, name: 'Organization', parent_id: null, sort_key: 'a', deleted_at: null },
      // A subcollection, for the strip of subcollections.
      ...(child
        ? [{ id: 'sub1', name: 'Pantry', parent_id: C, sort_key: 'b', deleted_at: null }]
        : []),
    ],
    item_collections: ITEMS.map((i) => ({
      id: `m-${i.id}`,
      item_id: i.id,
      collection_id: C,
      deleted_at: null,
    })),
    item_tags: [],
    reading_content: [],
  });
  const editor = mockEditor();
  const app = {
    account: {},
    library: {
      ready: true,
      index,
      assets: new Map(),
      products: new Map(),
      auctions: new Map(),
      devices: new Map(),
      rules: [],
      pageBlocks: new Map([[C, blocks]]),
      places: new Map([[C, PLACES]]),
      collections: [],
    },
    prefs: DEFAULT_PREFS,
    setPrefs: vi.fn(),
    calendar: CAL,
    organize: { renameCollection: vi.fn(() => Promise.resolve()) },
    notify: vi.fn(),
    cache: { url: () => new Promise<string>(() => {}) },
  } as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  const view = render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <Harness editor={editor as unknown as PageEditor} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return { ...view, editor, ui };
}

const tab = (name: string) => screen.getByRole('tab', { name });
const tabNames = () =>
  within(screen.getByRole('tablist'))
    .getAllByRole('tab')
    .map((t) => t.textContent);
/** The cards "Everything else" shows (the read-down sections aside). */
const restCards = (c: HTMLElement) =>
  [...c.querySelectorAll('.page-rest [data-item]')].map((e) => e.getAttribute('data-item'));
const pick = async (name: string) => {
  fireEvent.click(tab(name));
  await waitFor(() => expect(tab(name).getAttribute('aria-selected')).toBe('true'));
};
/** Opens a Radix menu from its trigger with the keyboard. */
const openMenu = (trigger: HTMLElement) => {
  act(() => trigger.focus());
  fireEvent.keyDown(trigger, { key: 'Enter' });
};
const blockMenu = (c: HTMLElement, id: string) =>
  c.querySelector<HTMLElement>(`[data-block="${id}"] .page-block-more`)!;

describe('the cards on a page with tabs', () => {
  it('show on a tab of their own, last, and on no other tab', async () => {
    const { container } = setup();
    expect(tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Cards']);
    // Overview shows its own blocks (the row's card too), not the cards in no row.
    expect(container.querySelector('[data-block="r1"]')).not.toBeNull();
    expect(container.querySelector('.page-rest')).toBeNull();
    await pick('To Do');
    expect(container.querySelector('.page-rest')).toBeNull();
    await pick('Cards');
    expect(restCards(container).sort()).toEqual(['i2', 'i3', 'i4']);
    // The tab panel is the Cards tab's, and it does not call itself empty.
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('Cards').id);
    expect(tab('Cards').getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel').id);
    expect(container.querySelector('[data-tab-empty]')).toBeNull();
  });

  it('a page without tabs keeps them under its blocks, and offers no "Show on every tab"', () => {
    const { container } = setup(BODY);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(restCards(container).sort()).toEqual(['i2', 'i3', 'i4']);
    openMenu(blockMenu(container, 't1'));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Show on every tab' })).toBeNull();
  });

  it('a Cards tab block holds them where the user put it, under its name', async () => {
    const { container } = setup([
      ...PAGE,
      block('tab3', 'tab', 'd', { cards: true, name: 'Pins' }),
    ]);
    expect(tabNames()).toEqual(['Overview', 'Pins', 'To Do', 'Notes']);
    await pick('Pins');
    expect(restCards(container).sort()).toEqual(['i2', 'i3', 'i4']);
  });

  it('on every tab (cards_place) there is no Cards tab, and the cards show under each tab', async () => {
    const { container } = setup([pageRow({ cards_place: 'every' }), ...PAGE]);
    expect(tabNames()).toEqual(['Overview', 'To Do', 'Notes']);
    expect(restCards(container).sort()).toEqual(['i2', 'i3', 'i4']);
    await pick('Notes');
    expect(restCards(container).sort()).toEqual(['i2', 'i3', 'i4']);
  });
});

describe('the derived Cards tab', () => {
  it('renamed, is written with its name, where it shows', async () => {
    const { editor } = setup();
    fireEvent.doubleClick(tab('Cards'));
    const input = await screen.findByRole('textbox', { name: 'Tab name' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Pins' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(editor.tx.addBlock).toHaveBeenCalledWith(
        'tab',
        { cards: true, name: 'Pins' },
        { index: 2 },
        ['tab1', 'tab2'],
        COMPUTED,
      ),
    );
    expect(editor.transaction).toHaveBeenCalledTimes(1);
  });

  it('moved with ⌥←, is written where it goes; a tab moved past it writes it first', async () => {
    const { editor } = setup();
    act(() => tab('Cards').focus());
    fireEvent.keyDown(tab('Cards'), { key: 'ArrowLeft', altKey: true });
    await waitFor(() =>
      expect(editor.tx.addBlock).toHaveBeenCalledWith(
        'tab',
        { cards: true },
        { index: 1 },
        ['tab1', 'tab2'],
        COMPUTED,
      ),
    );
    expect(editor.tx.moveBlock).not.toHaveBeenCalled();
    editor.tx.addBlock.mockClear();
    fireEvent.keyDown(tab('Notes'), { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(editor.tx.moveBlock).toHaveBeenCalled());
    expect(editor.tx.addBlock).toHaveBeenCalledWith(
      'tab',
      { cards: true },
      { index: 2 },
      ['tab1', 'tab2'],
      COMPUTED,
    );
    expect(editor.tx.moveBlock).toHaveBeenCalledWith('tab2', { index: 2 }, [
      'tab1',
      'tab2',
      'new-tab',
    ]);
  });

  it('gets its block first when the user starts writing in it', async () => {
    const { editor, container } = setup();
    await pick('Cards');
    fireEvent.click(container.querySelector<HTMLElement>('[data-empty-line]')!);
    await waitFor(() => expect(editor.tx.addBlock).toHaveBeenCalledTimes(2));
    expect(editor.tx.addBlock).toHaveBeenNthCalledWith(
      1,
      'tab',
      { cards: true },
      { index: 2 },
      ['tab1', 'tab2'],
      COMPUTED,
    );
    expect(editor.tx.addBlock.mock.calls[1]).toMatchObject([
      'text',
      { style: 'body' },
      { parent: 'new-tab', index: 0 },
    ]);
    // Nothing went to a tab that does not exist.
    expect(editor.addBlock).not.toHaveBeenCalled();
  });

  it('takes a block moved there from a block’s menu', async () => {
    const { editor, container } = setup();
    openMenu(blockMenu(container, 't1'));
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Move to tab' }), {
      key: 'ArrowRight',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cards' }));
    await waitFor(() =>
      expect(editor.tx.moveBlock).toHaveBeenCalledWith('t1', { parent: 'new-tab', index: 0 }, []),
    );
    expect(editor.tx.addBlock).toHaveBeenCalledWith(
      'tab',
      { cards: true },
      { index: 2 },
      ['tab1', 'tab2'],
      COMPUTED,
    );
  });
});

describe('where the cards show', () => {
  it('the Cards tab’s menu shows them on every tab, or removes the tab', async () => {
    const { editor } = setup();
    fireEvent.contextMenu(tab('Cards'));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Show on every tab' }));
    await waitFor(() => expect(editor.tx.setStyle).toHaveBeenCalledWith({ cards_place: 'every' }));
    fireEvent.contextMenu(tab('Cards'));
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Remove tab, cards go to “Overview”' }),
    );
    await waitFor(() => expect(editor.tx.setStyle).toHaveBeenCalledWith({ cards_place: 'first' }));
    // The derived tab has no block to delete.
    expect(editor.tx.deleteBlock).not.toHaveBeenCalled();
  });

  it('the cards’ own menu moves them, and back to a tab of their own', async () => {
    const { editor } = setup([pageRow({ cards_place: 'first' }), ...PAGE]);
    // Under the first tab only: Overview shows them, with the menu that says so.
    // (Twice in a row header: in its toolbar and beside the folded one; CSS draws one.)
    const [button] = screen.getAllByRole('button', {
      name: 'Under Overview, Where the cards show',
    });
    openMenu(button);
    const radios = await screen.findAllByRole('menuitemradio');
    expect(radios.map((r) => r.textContent)).toEqual([
      'In a tab of their own',
      'On every tab',
      'Only under “Overview”',
    ]);
    expect(radios[2].getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radios[0]);
    await waitFor(() => expect(editor.tx.setStyle).toHaveBeenCalledWith({ cards_place: null }));
  });
});

describe('a block on every tab', () => {
  const FROZEN = [
    block('r1', 'row', 'a', { title: 'Kitchen wall', layout: 'grid' }),
    block('t1', 'text', 'c', { style: 'heading', doc: doc('Plan'), frozen: true }),
    ...TABS,
  ];

  it('shows above each tab’s own blocks, without a handle, and not among its tab’s', async () => {
    const { container } = setup(FROZEN);
    const band = () => screen.getByRole('group', { name: 'On every tab' });
    const order = () =>
      [...container.querySelectorAll('[role="tabpanel"] [data-block]')].map((b) =>
        b.getAttribute('data-block'),
      );
    expect(order()).toEqual(['t1', 'r1']);
    expect(within(band()).getByText('Plan')).toBeTruthy();
    expect(
      container.querySelector('[data-block="t1"] .page-block-gutter')?.hasAttribute('hidden'),
    ).toBe(true);
    await pick('To Do');
    expect(order()).toEqual(['t1', 'x1']);
    await pick('Cards');
    expect(order()[0]).toBe('t1');
  });

  it('is set and unset from the block’s menu', async () => {
    const { editor, container } = setup(FROZEN);
    openMenu(blockMenu(container, 'r1'));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Show on every tab' }));
    await waitFor(() => expect(editor.updateBlock).toHaveBeenCalledWith('r1', { frozen: true }));
    openMenu(blockMenu(container, 't1'));
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Show on every tab' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    // Its place is in its own tab: no moving it here.
    expect(screen.queryByRole('menuitem', { name: 'Move up' })).toBeNull();
    fireEvent.click(item);
    await waitFor(() => expect(editor.updateBlock).toHaveBeenCalledWith('t1', { frozen: null }));
  });
});

describe('review fixes (2026-11-29)', () => {
  it('a second tab still flagged as the Cards tab is ordinary, and loses the flag when renamed', async () => {
    const { editor } = setup([
      ...PAGE,
      block(cardsTabId(C), 'tab', 'g', { cards: true, name: 'Pins' }),
      block('tab9', 'tab', 'h', { cards: true }),
    ]);
    // One Cards tab (the computed id's); the other is untitled, not a second "Cards".
    expect(tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Pins', 'Untitled tab']);
    fireEvent.doubleClick(tab('Untitled tab'));
    const input = await screen.findByRole('textbox', { name: 'Tab name' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Ideas' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(editor.updateBlock).toHaveBeenCalledWith('tab9', { name: 'Ideas', cards: null }),
    );
  });

  it('deleting a tab with its blocks keeps the ones on every tab, and says what goes', async () => {
    const { editor, ui } = setup([
      ...PAGE,
      block('x3', 'row', 'b', { title: 'Shelf', frozen: true }, 'tab1'),
    ]);
    fireEvent.contextMenu(tab('To Do'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete tab and its blocks' }));
    await waitFor(() => expect(editor.tx.deleteBlock).toHaveBeenCalledWith('tab1'));
    // The confirm counts the one block that goes, not the one on every tab.
    expect(ui.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ body: t('page.tabs.deleteBody', { count: 1 }) }),
    );
    expect(editor.tx.moveBlock).toHaveBeenCalledWith('x3', { parent: null, index: 2 }, [
      'r1',
      't1',
    ]);
    expect(editor.tx.moveBlock.mock.invocationCallOrder[0]).toBeLessThan(
      editor.tx.deleteBlock.mock.invocationCallOrder[0],
    );
  });

  it('the head counts the tab on show: no cards on To Do, all of them on Cards', async () => {
    const { container } = setup();
    const count = () => container.querySelector('.page-meta')?.textContent ?? '';
    await pick('To Do');
    expect(count()).toContain('0 items');
    await pick('Cards');
    expect(count()).toContain('3 items');
  });

  it('the strip of subcollections shows with the cards, not on every tab', async () => {
    const { container } = setup(PAGE, { child: true });
    expect(container.querySelector('[data-children-strip]')).toBeNull();
    await pick('Cards');
    expect(container.querySelector('[data-children-strip]')).not.toBeNull();
    // Without tabs it leads the page, as before.
    cleanup();
    const plain = setup(BODY, { child: true });
    expect(plain.container.querySelector('[data-children-strip]')).not.toBeNull();
  });
});
