// @vitest-environment jsdom
// vitest:page_view (WP-10.15, ADR-0013 §3): a collection's page. Rows render in block order with
// their layouts and items; "Everything else" holds the rest; text blocks show their style; a
// search shows the results grid instead of the page; the title renames the collection; the
// inspector's Insert adds a row where the user is, and so does the block dock in the right
// gutter, a toolbar that steps aside while the inspector is open and gets the focus back without
// popping its tip; ⌥ with the arrows moves a card with the order exactly as shown; ⌘Z and ⇧⌘Z
// undo and redo page edits but not a field's typing.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { placeId } from '@/core/page/ids';
import { LibraryIndex } from '@/core/scope';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState, useApp } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { handOnUndoKey, libraryUndo } from '@/ui/library/undo';
import { parseRoute } from '@/ui/route';
import { CollectionPage } from './CollectionPage';
import { pageCollection, useCollectionPage } from './controller';
import { parseRule } from './rules';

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
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // The library's undo stack is one per window (ui/library/undo.ts): a rename in one test must not
  // answer the next test's ⌘Z.
  libraryUndo.clear();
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

const ITEMS = [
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
  block('r2', 'row', 'b', { title: 'Lighting', layout: 'film' }),
  block('t1', 'text', 'c', {
    style: 'heading',
    doc: { type: 'paragraph', content: [{ type: 'text', text: 'Notes' }] },
  }),
  block('t2', 'text', 'd', {
    style: 'todo',
    checked: false,
    doc: { type: 'paragraph', content: [{ type: 'text', text: 'Frame the tiles' }] },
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

const PLACES = [place('i1', 'r1', 'a'), place('i2', 'r1', 'b'), place('i3', 'r2', 'a')];

function mockEditor() {
  const history = new UndoStack();
  const ok = () => vi.fn(() => Promise.resolve());
  return {
    history,
    addBlock: vi.fn(() => Promise.resolve('new-block')),
    updateBlock: ok(),
    moveBlock: ok(),
    deleteBlock: ok(),
    duplicateBlock: vi.fn(() => Promise.resolve('copy')),
    moveItems: ok(),
    createRowWith: vi.fn(() => Promise.resolve('new-row')),
    setStyle: ok(),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    // The edits of a transaction go through its tx (the editor refuses calls made inside one).
    tx: { moveBlock: ok(), deleteBlock: ok(), updateBlock: ok() },
    transaction: vi.fn(function (this: void, fn: (tx: unknown) => Promise<unknown>) {
      return fn(editorTx);
    }),
  };
}
let editorTx: unknown = null;

function Harness({ editor }: { editor: PageEditor }) {
  const { library, calendar } = useApp();
  const members = useMemo(
    () => library.index.query({ kind: 'collection', id: C }, {}, Date.now(), calendar),
    [library.index, calendar],
  );
  const ctl = useCollectionPage(C, members, { editor });
  const nav = useRef(null);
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

function setup({ blocks = BLOCKS, places = PLACES }: { blocks?: Row[]; places?: Row[] } = {}) {
  const index = new LibraryIndex({
    items: ITEMS,
    collections: [{ id: C, name: 'Lisbon trip', parent_id: null, sort_key: 'a', deleted_at: null }],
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
  editorTx = editor.tx;
  const organize = { renameCollection: vi.fn(() => Promise.resolve()) };
  const appFor = (rows: Row[]) =>
    ({
      account: {},
      library: {
        ready: true,
        index,
        assets: new Map(),
        products: new Map(),
        auctions: new Map(),
        devices: new Map(),
        rules: [],
        pageBlocks: new Map([[C, rows]]),
        places: new Map([[C, places]]),
      },
      prefs: DEFAULT_PREFS,
      setPrefs: vi.fn(),
      calendar: CAL,
      organize,
      notify: vi.fn(),
      cache: { url: () => new Promise<string>(() => {}) },
    }) as unknown as AppState;
  const app = appFor(blocks);
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  const tree = (value: AppState) => (
    <AppContext.Provider value={value}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <Harness editor={editor as unknown as PageEditor} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
  const view = render(tree(app));
  /** The page as the live query shows it after a write. */
  const showBlocks = (rows: Row[]) => view.rerender(tree(appFor(rows)));
  return { ...view, editor, organize, app, showBlocks };
}

/** A full press: down, up, click, as a pointer makes it. */
function press(el: Element) {
  fireEvent.pointerDown(el, { button: 0 });
  fireEvent.mouseDown(el, { button: 0 });
  fireEvent.pointerUp(el, { button: 0 });
  fireEvent.mouseUp(el, { button: 0 });
  fireEvent.click(el, { button: 0 });
}

const idsIn = (el: Element | null) =>
  [...(el?.querySelectorAll('[data-cell] [data-item]') ?? [])].map((e) =>
    e.getAttribute('data-item'),
  );

describe('collection page', () => {
  it('shows the rows in block order with their layouts, then everything else', () => {
    const { container } = setup();
    const rows = [...container.querySelectorAll('[data-block-kind="row"]')];
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Kitchen wall', 'Lighting']);
    expect(rows.map((r) => r.getAttribute('data-layout'))).toEqual(['grid', 'film']);
    expect(idsIn(container.querySelector('[data-container="r1"]'))).toEqual(['i1', 'i2']);
    expect(idsIn(container.querySelector('[data-container="r2"]'))).toEqual(['i3']);
    // A film strip scrolls sideways; a gallery wraps.
    expect(container.querySelector('[data-container="r2"]')?.hasAttribute('data-scrolls')).toBe(
      true,
    );
    expect(container.querySelector('[data-container="r1"]')?.hasAttribute('data-scrolls')).toBe(
      false,
    );
    // Items in no row, newest first.
    expect(idsIn(container.querySelector('[data-container="rest"]'))).toEqual(['i5', 'i4']);
    expect(screen.getByText('Everything else', { selector: 'span' })).toBeTruthy();
    const kinds = [...container.querySelectorAll('[data-block]')].map((b) =>
      b.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['row', 'row', 'text', 'text']);
  });

  it('draws text blocks in their style and ticks a to-do', async () => {
    const { container, editor } = setup();
    const heading = container.querySelector('[data-block-kind="text"][data-style="heading"]');
    expect(heading?.textContent).toBe('Notes');
    expect(heading?.className).toContain('page-text-heading');
    const todo = screen.getByRole('checkbox', { name: 'To-do' });
    expect(todo.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(todo);
    await waitFor(() => expect(editor.updateBlock).toHaveBeenCalledWith('t2', { checked: true }));
  });

  it('is shown for a collection without a search, and a search shows results instead', () => {
    const index = new LibraryIndex({
      items: [],
      collections: [{ id: C, name: 'Lisbon trip', sort_key: 'a', deleted_at: null }],
      item_collections: [],
      item_tags: [],
      reading_content: [],
    });
    expect(pageCollection(parseRoute(`#/c/${C}`), false, index)).toBe(C);
    expect(pageCollection(parseRoute(`#/c/${C}`), true, index)).toBeNull();
    expect(pageCollection(parseRoute(`#/c/${C}?item=i1`), false, index)).toBe(C);
    expect(pageCollection(parseRoute('#/c/gone'), false, index)).toBeNull();
    expect(pageCollection(parseRoute('#/all'), false, index)).toBeNull();
    expect(pageCollection(parseRoute('#/collections'), false, index)).toBeNull();
  });

  it('renames the collection from its title', async () => {
    const { organize } = setup();
    const title = screen.getByRole('textbox', { name: 'Collection name' }) as HTMLTextAreaElement;
    expect(title.value).toBe('Lisbon trip');
    act(() => title.focus());
    fireEvent.change(title, { target: { value: 'Porto  trip ' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(organize.renameCollection).toHaveBeenCalledWith(C, 'Porto trip'));
  });

  it('adds a row from the Insert panel at the end of the page', async () => {
    const { container, editor } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    const gallery = await waitFor(() => {
      const el = container.ownerDocument.querySelector('[data-insert="row-grid"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(gallery);
    await waitFor(() =>
      expect(editor.addBlock).toHaveBeenCalledWith(
        'row',
        { layout: 'grid' },
        { parent: null, index: 4, after: 't2' },
      ),
    );
  });

  it('inserts after the block the user is on', async () => {
    const { container, editor } = setup();
    fireEvent.pointerDown(container.querySelector('[data-block="r1"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    const divider = await waitFor(() => {
      const el = container.ownerDocument.querySelector('[data-insert="divider-wave"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(divider);
    await waitFor(() =>
      expect(editor.addBlock).toHaveBeenCalledWith(
        'divider',
        { style: 'wave' },
        { parent: null, index: 1, after: 'r1' },
      ),
    );
  });

  it('adds blocks from the dock in the right gutter, where the user is', async () => {
    const { editor } = setup();
    const dock = screen.getByRole('toolbar', { name: t('page.dock.label') });
    expect(
      within(dock)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      ...['text', 'heading', 'notebook', 'row', 'links', 'divider', 'board'].map((k) =>
        t(`page.dock.${k}`),
      ),
      'All blocks',
    ]);
    // One-shot actions: no tile shows a pressed state.
    expect(dock.querySelector('[aria-pressed]')).toBeNull();
    // Nothing touched yet: at the end of the tab.
    fireEvent.click(within(dock).getByRole('button', { name: t('page.dock.text') }));
    await waitFor(() =>
      expect(editor.addBlock).toHaveBeenCalledWith(
        'text',
        { style: 'body', doc: { type: 'paragraph', content: [] } },
        { parent: null, index: 4, after: 't2' },
      ),
    );
    // After the block the user is on; the link list is a row in the links layout.
    fireEvent.pointerDown(document.querySelector('[data-block="r1"]')!);
    fireEvent.click(within(dock).getByRole('button', { name: t('page.dock.links') }));
    await waitFor(() =>
      expect(editor.addBlock).toHaveBeenLastCalledWith(
        'row',
        { layout: 'links' },
        { parent: null, index: 1, after: 'r1' },
      ),
    );
  });

  it('opens the Insert panel from the dock and steps aside while it is open', async () => {
    const { container } = setup();
    const lane = () => container.querySelector('[data-page-dock]')!;
    expect(lane().hasAttribute('inert')).toBe(false);
    const all = screen.getByRole('button', { name: 'All blocks' });
    fireEvent.click(all);
    await screen.findByRole('complementary', { name: 'Page inspector' });
    expect(container.ownerDocument.querySelector('[data-insert="row-row"]')).toBeTruthy();
    // The rail takes the right side: the dock fades out and takes no clicks or focus.
    expect(lane().hasAttribute('inert')).toBe(true);
    expect(lane().hasAttribute('data-hidden')).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(lane().hasAttribute('inert')).toBe(false));
    expect(lane().hasAttribute('data-hidden')).toBe(false);
    expect(document.activeElement).toBe(all);
    // The focus came back, not the user: no tip opens beside the dock.
    expect(screen.queryByRole('tooltip')).toBeNull();
    // A focus of the user's own shows it again.
    all.blur();
    fireEvent.focus(all);
    expect(await screen.findByRole('tooltip')).toBeTruthy();
  });

  it('moves a card with ⌥ and the arrows, with the order as shown', async () => {
    const { container, editor } = setup();
    const card = (id: string) => container.querySelector(`[data-cell] [data-item="${id}"]`)!;
    fireEvent.keyDown(card('i1'), { key: 'ArrowRight', altKey: true });
    await waitFor(() =>
      expect(editor.moveItems).toHaveBeenLastCalledWith(['i1'], { block: 'r1', index: 1 }, ['i2']),
    );
    fireEvent.keyDown(card('i1'), { key: 'ArrowDown', altKey: true });
    await waitFor(() =>
      expect(editor.moveItems).toHaveBeenLastCalledWith(['i1'], { block: 'r2', index: 0 }, ['i3']),
    );
    fireEvent.keyDown(card('i3'), { key: 'ArrowDown', altKey: true });
    await waitFor(() =>
      expect(editor.moveItems).toHaveBeenLastCalledWith(['i3'], { block: null, index: 0 }, [
        'i5',
        'i4',
      ]),
    );
    // Nothing before the first card of a row, nothing above the first row.
    editor.moveItems.mockClear();
    fireEvent.keyDown(card('i1'), { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(card('i1'), { key: 'ArrowUp', altKey: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(editor.moveItems).not.toHaveBeenCalled();
  });

  it('undoes and redoes with ⌘Z and ⇧⌘Z, but not while typing in a field', async () => {
    const { editor } = setup();
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => expect(editor.undo).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    await waitFor(() => expect(editor.redo).toHaveBeenCalledTimes(1));
    const title = screen.getByRole('textbox', { name: 'Collection name' });
    fireEvent.keyDown(title, { key: 'z', metaKey: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(editor.undo).toHaveBeenCalledTimes(1);
  });

  // Round 2 review (2026-11-29): "Move into notebook" leaves the caret in the new notebook page,
  // whose own history is empty, and ⌘Z there did nothing while the toast offered Undo. ProseMirror
  // prevents ⌘Z's default in its text either way; an editor with no step for the key hands it on
  // with a mark (handOnUndoKey), and only then does the page take it.
  it('takes ⌘Z from an editor that handed it on, not from one that kept it', async () => {
    const { container, editor } = setup();
    const line = (hands: boolean) => {
      const el = document.createElement('div');
      el.setAttribute('contenteditable', 'true');
      el.addEventListener('keydown', (e) => {
        e.preventDefault();
        if (hands) handOnUndoKey(e);
      });
      container.append(el);
      return el;
    };
    const keeps = line(false);
    const hands = line(true);
    fireEvent.keyDown(keeps, { key: 'z', metaKey: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(editor.undo).not.toHaveBeenCalled();
    fireEvent.keyDown(hands, { key: 'z', metaKey: true });
    await waitFor(() => expect(editor.undo).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(hands, { key: 'z', metaKey: true, shiftKey: true });
    await waitFor(() => expect(editor.redo).toHaveBeenCalledTimes(1));
  });

  // The page's stack and the library's take turns (audit AU-4): the one that changed last answers.
  it('takes turns with the library’s undo: a rename, then a page edit', async () => {
    const { editor, organize } = setup();
    const title = screen.getByRole('textbox', { name: 'Collection name' }) as HTMLTextAreaElement;
    act(() => title.focus());
    fireEvent.change(title, { target: { value: 'Porto trip' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(organize.renameCollection).toHaveBeenCalledWith(C, 'Porto trip'));
    act(() => title.blur());
    // The rename is newer than any page edit: ⌘Z takes it back, not the page.
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() =>
      expect(organize.renameCollection).toHaveBeenLastCalledWith(C, 'Lisbon trip'),
    );
    expect(editor.undo).not.toHaveBeenCalled();
    // A page edit after it: now ⌘Z is the page's.
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    await waitFor(() =>
      expect(organize.renameCollection).toHaveBeenLastCalledWith(C, 'Porto trip'),
    );
    act(() => editor.history.push({ steps: [], at: Date.now() } as never));
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => expect(editor.undo).toHaveBeenCalledTimes(1));
    expect(organize.renameCollection).toHaveBeenCalledTimes(3);
  });

  it('deletes a tab but keeps its blocks, in one edit (one undo step)', async () => {
    const tab = { ...block('tab1', 'tab', 'e', { name: 'Ideas' }) } as Row;
    const kids = [
      { ...block('x1', 'text', 'a', { style: 'body' }), parent_id: 'tab1' } as Row,
      { ...block('x2', 'divider', 'b', { style: 'line' }), parent_id: 'tab1' } as Row,
    ];
    const { editor } = setup({ blocks: [...BLOCKS, tab, ...kids] });
    // The "…" of a tab not on show is hidden (from screen readers too): a right-click opens it.
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Ideas' }));
    press(await screen.findByRole('menuitem', { name: 'Delete tab, keep its blocks' }));
    await waitFor(() =>
      expect(editor.deleteBlock).toHaveBeenCalledWith('tab1', { keepChildren: true }),
    );
    expect(editor.deleteBlock).toHaveBeenCalledTimes(1);
    expect(editor.transaction).not.toHaveBeenCalled();
    expect(editor.moveBlock).not.toHaveBeenCalled();
  });

  it('measures the tab ends with one observer, not a new one each render', () => {
    const made: { observed: Element[] }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observed: Element[] = [];
        constructor() {
          made.push(this);
        }
        observe(el: Element) {
          this.observed.push(el);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const tabs = [
      block('tab1', 'tab', 'e', { name: 'Ideas' }),
      block('tab2', 'tab', 'f', { name: 'Shopping' }),
    ];
    const { container } = setup({ blocks: [...BLOCKS, ...tabs] });
    const list = container.querySelector('.page-tabs-list')!;
    for (const name of ['Ideas', 'Shopping', 'Ideas', 'Shopping']) {
      fireEvent.click(screen.getByRole('tab', { name }));
    }
    const ours = made.filter((o) => o.observed.includes(list));
    expect(ours).toHaveLength(1);
    // It still watches every tab.
    for (const w of container.querySelectorAll('[data-tab-wrap]')) {
      expect(ours[0].observed).toContain(w);
    }
  });

  it('drags a whiteboard as a compact chip, not the whole board', async () => {
    const board = block('b1', 'board', 'e', { title: 'Moodboard' });
    const { container } = setup({ blocks: [...BLOCKS, board] });
    const shell = container.querySelector<HTMLElement>('[data-block="b1"]')!;
    const handle = within(shell).getByRole('button', { name: 'Drag to move' });
    act(() => handle.focus());
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(shell.hasAttribute('data-dragging')).toBe(true);
    expect(shell.hasAttribute('data-compact')).toBe(true);
    const chip = shell.querySelector('.page-block-chip');
    expect(chip?.textContent).toContain('Moodboard');
    fireEvent.keyDown(handle, { key: 'Escape', code: 'Escape' });
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(shell.hasAttribute('data-compact')).toBe(false);
  });

  it('drags a tab by itself to reorder it', async () => {
    const tabs = [
      block('tab1', 'tab', 'e', { name: 'Ideas' }),
      block('tab2', 'tab', 'f', { name: 'Shopping' }),
    ];
    const { container } = setup({ blocks: [...BLOCKS, ...tabs] });
    const chip = screen.getByRole('tab', { name: 'Shopping' });
    fireEvent.pointerDown(chip, {
      isPrimary: true,
      button: 0,
      pointerType: 'mouse',
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(chip.ownerDocument, { isPrimary: true, clientX: 40, clientY: 10 });
    await waitFor(() =>
      expect(container.querySelector('.page-tab-wrap[data-dragging]')?.textContent).toContain(
        'Shopping',
      ),
    );
    fireEvent.pointerUp(chip.ownerDocument, { isPrimary: true, clientX: 40, clientY: 10 });
  });

  it('moves a card with ⌥↑ and ⌥↓ to the end of a shorter row', async () => {
    const { container, editor } = setup({
      places: [place('i1', 'r1', 'a'), place('i2', 'r1', 'b'), place('i3', 'r1', 'c')],
    });
    const card = (id: string) => container.querySelector(`[data-cell] [data-item="${id}"]`)!;
    fireEvent.keyDown(card('i3'), { key: 'ArrowDown', altKey: true });
    await waitFor(() =>
      expect(editor.moveItems).toHaveBeenLastCalledWith(['i3'], { block: 'r2', index: 0 }, []),
    );
    // "Everything else" shows i5, i4: the second card goes up to the end of the empty strip.
    fireEvent.keyDown(card('i4'), { key: 'ArrowUp', altKey: true });
    await waitFor(() =>
      expect(editor.moveItems).toHaveBeenLastCalledWith(['i4'], { block: 'r2', index: 0 }, []),
    );
  });

  it('keeps the keys of a keyboard block drag from the library shortcuts', async () => {
    setup();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    try {
      const handle = screen.getAllByRole('button', { name: 'Drag to move' })[0];
      act(() => handle.focus());
      fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
      await act(() => new Promise((r) => setTimeout(r, 10)));
      fireEvent.keyDown(handle, { key: 'ArrowDown', code: 'ArrowDown' });
      fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(seen).not.toHaveBeenCalled();
      // Once the drag is over, keys reach the library again.
      fireEvent.keyDown(handle, { key: 'ArrowDown', code: 'ArrowDown' });
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', seen);
    }
  });

  it('puts the "Everything else" size back at once when its write fails', async () => {
    const { editor } = setup();
    editor.setStyle.mockRejectedValueOnce(new Error('offline'));
    const rest = screen.getByRole('region', { name: 'Everything else' });
    const thumb = within(rest).getByRole('slider');
    const before = thumb.getAttribute('aria-valuenow');
    fireEvent.keyDown(thumb, { key: 'End' });
    await waitFor(() => expect(editor.setStyle).toHaveBeenCalledTimes(1));
    // Not the 1.5 s wait for a page that would show the new size.
    await waitFor(() => expect(thumb.getAttribute('aria-valuenow')).toBe(before), {
      timeout: 400,
    });
  });

  it('writes the size of "Everything else" once per slider drag', async () => {
    const { editor } = setup();
    const rest = screen.getByRole('region', { name: 'Everything else' });
    const slider = within(rest).getByLabelText('Size');
    const proto = Element.prototype as unknown as Record<string, unknown>;
    const saved = {
      set: proto.setPointerCapture,
      has: proto.hasPointerCapture,
      release: proto.releasePointerCapture,
    };
    proto.setPointerCapture = () => {};
    proto.hasPointerCapture = () => true;
    proto.releasePointerCapture = () => {};
    slider.getBoundingClientRect = () =>
      ({ left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20, x: 0, y: 0 }) as DOMRect;
    try {
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 0, clientY: 5 });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: 26, clientY: 5 });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: 100, clientY: 5 });
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: 100, clientY: 5 });
      await waitFor(() => expect(editor.setStyle).toHaveBeenCalledWith({ rest_size: 4 }));
      await new Promise((r) => setTimeout(r, 20));
      expect(editor.setStyle).toHaveBeenCalledTimes(1);
    } finally {
      proto.setPointerCapture = saved.set;
      proto.hasPointerCapture = saved.has;
      proto.releasePointerCapture = saved.release;
    }
  });

  it('closes the inspector on Escape, but not when Escape closes a popover or dialog in it', async () => {
    const { container } = setup();
    const open = () => container.querySelector('.page-root')!.hasAttribute('data-inspector');
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    const rail = await screen.findByRole('complementary', { name: 'Page inspector' });
    // Radix closes its own layer first and marks the key as used (preventDefault).
    const layer = (e: KeyboardEvent) => e.key === 'Escape' && e.preventDefault();
    document.addEventListener('keydown', layer, true);
    try {
      fireEvent.keyDown(within(rail).getAllByRole('button')[0], { key: 'Escape' });
    } finally {
      document.removeEventListener('keydown', layer, true);
    }
    expect(open()).toBe(true);
    // A plain Escape inside the rail puts it away.
    fireEvent.keyDown(within(rail).getAllByRole('button')[0], { key: 'Escape' });
    expect(open()).toBe(false);
  });

  it('keeps the inspector when Escape closes the style gallery opened from it', async () => {
    const { container } = setup();
    const open = () => container.querySelector('.page-root')!.hasAttribute('data-inspector');
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    const rail = await screen.findByRole('complementary', { name: 'Page inspector' });
    fireEvent.click(
      await within(rail).findByRole('button', {
        name: new RegExp(`^${t('page.style.openGallery', { name: '' })}`),
      }),
    );
    const gallery = await screen.findByRole('dialog');
    fireEvent.keyDown(gallery, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(open()).toBe(true);
  });
});

describe('smart-row rules', () => {
  const now = Date.UTC(2026, 10, 7, 12);
  it('keeps the words of a date together, as one search chip', () => {
    expect(parseRule('lamp last week', CAL, now)).toEqual(['lamp', 'last week']);
    expect(parseRule('3 days ago images', CAL, now)).toEqual(['3 days ago', 'images']);
    expect(parseRule('march 3 2026 #tiles', CAL, now)).toEqual(['march 3 2026', '#tiles']);
    expect(parseRule('past 2 weeks', CAL, now)).toEqual(['past 2 weeks']);
    expect(parseRule('this month "brass lamp"', CAL, now)).toEqual(['this month', '"brass lamp"']);
  });
  it('splits other words on spaces', () => {
    expect(parseRule('brass  lamp -rug', CAL, now)).toEqual(['brass', 'lamp', '-rug']);
    expect(parseRule('last lamp', CAL, now)).toEqual(['last', 'lamp']);
  });
});
