// @vitest-environment jsdom
// vitest:page_items (WP-10.15, ADR-0013 §3): the items of a collection page as rows and
// "Everything else" show them. Cells sit at their place without a transform, so a drag measures
// where they are; the row header keeps its title whole and folds its toolbar into one "Row
// options" button where it is narrow; "Everything else" knows the collection is not empty on a
// tab without rows, says "Everything is in a row" in one quiet line, and gives an unarranged
// collection its card size; a stack shows how many cards wait under it and opens on a tap; a new
// subtitle stays while it saves; captions follow the row's switch in every layout.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useMemo, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { pageBlockId, placeId } from '@/core/page/ids';
import { LibraryIndex } from '@/core/scope';
import { StackIndex } from '@/core/stacks';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState, useApp } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { DEFAULT_STYLE } from '@/core/page/style';
import { CollectionPage } from '../CollectionPage';
import { useCollectionPage, type Container } from '../controller';
import { pageBoxes } from '../nav';
import { toolbarFit } from './toolbar_fit';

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
});

const css = readFileSync(join(import.meta.dirname, '../../../styles.css'), 'utf8');
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) return '';
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
};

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

const NAMES = ['Brass lamp', 'Azulejo tiles', 'Tram 28', 'Kilim rug', 'Monstera', 'Cork board'];
const ITEMS = [...NAMES, 'Linen', 'Fig tree'].map((n, i) => item(`i${i + 1}`, n, i + 1));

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

const place = (itemId: string, blockId: string, key: string): Row =>
  ({
    id: placeId(C, itemId),
    collection_id: C,
    item_id: itemId,
    block_id: blockId,
    sort_key: key,
    deleted_at: null,
  }) as Row;

function mockEditor() {
  const ok = () => vi.fn(() => Promise.resolve());
  return {
    history: new UndoStack(),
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
    tx: { moveBlock: ok(), deleteBlock: ok(), updateBlock: ok() },
    transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(null)),
  };
}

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

function setup({
  blocks = [] as Row[],
  places = [] as Row[],
  items = ITEMS.slice(0, 5),
  stacks,
  assets = new Map<string, Row[]>(),
}: {
  blocks?: Row[];
  places?: Row[];
  items?: Row[];
  stacks?: Row[];
  assets?: Map<string, Row[]>;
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
        ...(stacks ? { stacks: new StackIndex(stacks, items) } : {}),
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
          <Harness editor={editor as unknown as PageEditor} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
  const view = render(tree(appFor(blocks)));
  const showBlocks = (rows: Row[]) => view.rerender(tree(appFor(rows)));
  return { ...view, editor, ui, showBlocks };
}

const row = (id: string, key: string, props: Record<string, unknown>) =>
  block(id, 'row', key, { title: id, ...props });
const placeAll = (rowId: string, list: Row[]) =>
  list.map((i, n) => place(i.id, rowId, String.fromCharCode(97 + n)));

describe('stacks on a collection page (R-25, C13)', () => {
  const S = '01920000-0000-7000-8000-0000000000s1';
  const stacked = ITEMS.slice(0, 5).map((i, n) =>
    n === 1 || n === 3 || n === 4 ? ({ ...i, stack_id: S, stack_key: `k${n}` } as Row) : i,
  );
  const stack = { id: S, name: 'Tiles', deleted_at: null, cover_item_id: null } as Row;

  it('collapse into one cell in "Everything else" that opens the stack', () => {
    history.replaceState(null, '', '#/c/' + C);
    const { container } = setup({ items: stacked, stacks: [stack] });
    const cells = [...container.querySelectorAll('[data-cell]')];
    expect(cells).toHaveLength(3);
    const pile = container.querySelector(`[data-stack="${S}"]`)!;
    expect(pile).not.toBeNull();
    expect(pile.getAttribute('data-count')).toBe('3');
    expect(pile.getAttribute('data-cell')).toBe('i2');
    fireEvent.click(pile.querySelector('[data-item-id], [role="button"], div')!);
    expect(location.hash).toContain(`stack=${S}`);
    history.replaceState(null, '', '#/');
  });

  it('leave the clicks and keys of the top card’s own controls to them', () => {
    history.replaceState(null, '', '#/c/' + C);
    const { container } = setup({ items: stacked, stacks: [stack] });
    const pile = container.querySelector<HTMLElement>(`[data-stack="${S}"]`)!;
    const controls = [...pile.querySelectorAll<HTMLElement>('button')];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      fireEvent.click(control);
      fireEvent.keyDown(control, { key: 'Enter' });
      fireEvent.keyDown(control, { key: ' ' });
    }
    expect(location.hash).not.toContain('stack=');
    // The card itself still opens the stack.
    fireEvent.click(pile.querySelector('[data-item]')!);
    expect(location.hash).toContain(`stack=${S}`);
    history.replaceState(null, '', '#/');
  });

  it('show members placed in a row one by one', () => {
    const blocks = [row('r1', 'a', {})];
    const { container } = setup({
      items: stacked,
      stacks: [stack],
      blocks,
      places: placeAll('r1', [stacked[1], stacked[3]]),
    });
    // i2 and i4 sit in the row; only i5 is left of the stack in the rest: one by one.
    expect(container.querySelector('[data-stack]')).toBeNull();
    expect(container.querySelectorAll('[data-cell]')).toHaveLength(5);
  });
});

describe('card faces on a collection page (R-47, C9)', () => {
  it('draw "Everything else"’s library cards in the face the page chose for their kind', () => {
    const note = {
      ...item('n1', 'Call the framer', 9),
      type: 'note',
      body_md: 'Ask for the oak moulding',
    } as Row;
    const { container } = setup({
      items: [ITEMS[0], note],
      blocks: [block(pageBlockId(C), 'page', 'a', { card_faces: { note: 'sticky' } })],
    });
    const cell = container.querySelector('[data-item="n1"]');
    expect(cell?.getAttribute('data-face')).toBe('sticky');
  });
});

describe('cells', () => {
  it('sit at their place with left and top, not a transform (a drag measures without it)', () => {
    const { container } = setup({
      blocks: [row('r1', 'a', { layout: 'grid' })],
      places: placeAll('r1', ITEMS.slice(0, 3)),
    });
    const cells = [...container.querySelectorAll<HTMLElement>('[data-container="r1"] [data-cell]')];
    expect(cells.length).toBe(3);
    for (const cell of cells) {
      expect(cell.style.transform).toBe('');
      expect(cell.style.left).toMatch(/px$/);
      expect(cell.style.top).toMatch(/px$/);
    }
    expect(cells[1].style.left).not.toBe(cells[0].style.left);
  });

  it('slide to a new place with a transform, not by animating left and top', () => {
    // Left and top change at once (a drag measures the layout there); the slide is a translate
    // from where the cell was drawn, so it costs no layout while cards make room.
    expect(rule('.page-cell')).not.toMatch(/\b(left|top) \d/);
    expect(rule('.page-stack .page-cell')).not.toMatch(/\b(left|top) \d/);
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      value: animate,
      configurable: true,
      writable: true,
    });
    try {
      const props = { layout: 'grid' };
      const places = placeAll('r1', ITEMS.slice(0, 3));
      const { container, showBlocks } = setup({ blocks: [row('r1', 'a', props)], places });
      const cellOf = (id: string) =>
        container.querySelector<HTMLElement>(`[data-container="r1"] [data-cell="${id}"]`)!;
      const before = parseFloat(cellOf('i2').style.left);
      expect(animate).not.toHaveBeenCalled();
      showBlocks([row('r1', 'a', { layout: 'list' })]);
      const after = cellOf('i2');
      expect(parseFloat(after.style.left)).not.toBe(before);
      const call = (animate.mock.calls as unknown as [Keyframe[], KeyframeAnimationOptions][]).find(
        (_, i) => (animate.mock.contexts[i] as unknown) === after,
      );
      expect(call).toBeTruthy();
      const [frames] = call!;
      expect(frames[0].translate).toMatch(/^-?[\d.]+px -?[\d.]+px$/);
      expect(frames.at(-1)!.translate).toBe('0px 0px');
      expect(after.style.transform).toBe('');
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  it('follow the row’s caption switch in every layout, masonry too', () => {
    const titled = (captions: boolean) => {
      const { container } = setup({
        blocks: [row('r1', 'a', { layout: 'masonry', captions })],
        places: placeAll('r1', ITEMS.slice(0, 2)),
      });
      const cell = container.querySelector('[data-container="r1"] [data-cell]')!;
      const text = cell.textContent ?? '';
      cleanup();
      return text.includes('Brass lamp') || text.includes('Azulejo tiles');
    };
    expect(titled(false)).toBe(false);
    expect(titled(true)).toBe(true);
  });

  it('show a bento row’s captions on the image when the switch is on', () => {
    const titled = (captions: boolean) => {
      const { container } = setup({
        blocks: [row('r1', 'a', { layout: 'bento', captions })],
        places: placeAll('r1', ITEMS.slice(0, 3)),
      });
      const text = container.querySelector('[data-container="r1"]')?.textContent ?? '';
      cleanup();
      return text.includes('Brass lamp');
    };
    expect(titled(false)).toBe(false);
    expect(titled(true)).toBe(true);
  });
});

describe('arrow keys', () => {
  /** The drawn cells of a container, as {id: [left, top]}. */
  const drawn = (root: ParentNode, id: string) =>
    Object.fromEntries(
      [...root.querySelectorAll<HTMLElement>(`[data-container="${id}"] [data-cell]`)].map((c) => [
        c.getAttribute('data-cell'),
        [parseFloat(c.style.left), parseFloat(c.style.top)],
      ]),
    );
  const boxed = (root: HTMLElement, containers: Container[], id: string) =>
    Object.fromEntries(
      pageBoxes(root, containers, DEFAULT_STYLE, new Map())
        .boxes.filter((b) => drawn(root, id)[b.id])
        .map((b) => [b.id, [b.x, b.y]]),
    );

  it('move through a masonry row with captions as it is drawn', () => {
    const list = ITEMS.slice(0, 5);
    const props = { title: 'r1', layout: 'masonry', captions: true, size: 2 };
    const { container } = setup({
      blocks: [row('r1', 'a', props)],
      places: placeAll('r1', list),
    });
    const containers = [{ id: 'r1', block: { id: 'r1', props } as never, items: list }];
    expect(Object.keys(drawn(container, 'r1'))).toHaveLength(5);
    expect(boxed(container, containers, 'r1')).toEqual(drawn(container, 'r1'));
  });

  it('reach every card of an opened stack, where it is drawn', () => {
    const list = ITEMS.slice(0, 8);
    const props = { title: 'r1', layout: 'stack' };
    const { container } = setup({
      items: list,
      blocks: [row('r1', 'a', props)],
      places: placeAll('r1', list),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 cards' }));
    const containers = [{ id: 'r1', block: { id: 'r1', props } as never, items: list }];
    const boxes = boxed(container, containers, 'r1');
    expect(Object.keys(boxes)).toHaveLength(8);
    expect(boxes).toEqual(drawn(container, 'r1'));
  });
});

describe('row header', () => {
  it('keeps the title at its own width: the toolbar wraps or folds, never the title', () => {
    const { container } = setup({ blocks: [row('r1', 'a', { layout: 'row', title: '' })] });
    const heading = container.querySelector('.page-row-header > .page-row-heading');
    expect(heading).not.toBeNull();
    expect(heading!.className).not.toMatch(/\bflex-1\b/);
    expect(rule('.page-row-heading')).toMatch(/flex: 1 0 auto/);
    expect(rule('.page-row-header')).toMatch(/container-type: inline-size/);
    // A narrow header folds the toolbar into one button.
    expect(css).toMatch(
      /@container \(max-width: \d+px\) \{\s*\.page-row-tools-full \{\s*display: none;\s*\}\s*\.page-row-tools-compact \{\s*display: flex;/,
    );
  });

  it('folds the toolbar when it would not fit beside the title, and shows it when it wraps', () => {
    // A wide header whose title and toolbar do not fit on one line: the toolbar went under the
    // title, hidden until hover, and left a blank band there.
    expect(toolbarFit({ room: 900, title: 300, full: 420, compact: 170, gap: 14 })).toEqual({
      fold: false,
      wrapped: false,
    });
    expect(toolbarFit({ room: 700, title: 400, full: 420, compact: 170, gap: 14 })).toEqual({
      fold: true,
      wrapped: false,
    });
    expect(toolbarFit({ room: 700, title: 600, full: 420, compact: 170, gap: 14 })).toEqual({
      fold: true,
      wrapped: true,
    });
    expect(css).toMatch(
      /\.page-row-header\[data-fold\] \.page-row-tools-full \{\s*display: none;\s*\}\s*\.page-row-header\[data-fold\] \.page-row-tools-compact \{\s*display: flex;/,
    );
    expect(rule('.page-row-header[data-wrapped] .page-row-tools')).toMatch(/opacity: 1/);
  });

  it('puts "Add a subtitle" under the title on a phone, so the folded toolbar stays beside it', () => {
    // It adds nothing to the title's width there (as the subtitle itself).
    expect(css).toMatch(
      /@media \(hover: none\), \(max-width: 767px\) \{[^@]*\.page-row-title-line \{\s*flex-wrap: wrap;[^@]*\.page-row-heading \.page-ghost-button \{[^}]*width: 0;[^}]*min-width: 100%;/,
    );
    setup({ blocks: [row('r1', 'a', { layout: 'row' })] });
    const add = screen.getByRole('button', { name: 'Add a subtitle' });
    expect(add.closest('.page-row-title-line')).not.toBeNull();
  });

  it('folds its options into one "Row options" button that opens them all', async () => {
    const { editor } = setup({ blocks: [row('r1', 'a', { layout: 'row' })] });
    const region = screen.getByRole('region', { name: 'r1' });
    // Its name starts with the layout it shows (WCAG 2.5.3), then says what it opens.
    const button = within(region).getByRole('button', { name: 'One row, Row options' });
    expect(button.textContent).toContain('One row');
    expect(button.closest('.page-row-tools-compact')).not.toBeNull();
    // The rule stays beside it, on the same line.
    expect(
      within(button.closest('.page-row-tools-compact') as HTMLElement).getByRole('button', {
        name: 'Smart row',
      }),
    ).toBeTruthy();
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByLabelText('Size')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Captions' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Gallery' }));
    await waitFor(() =>
      expect(editor.updateBlock).toHaveBeenCalledWith('r1', { layout: 'grid' }, expect.anything()),
    );
  });

  it('keeps a new subtitle on show while it saves, and when the save fails', async () => {
    const { editor } = setup({ blocks: [row('r1', 'a', { layout: 'row' })] });
    editor.updateBlock.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Add a subtitle' }));
    const field = screen.getByRole('textbox', { name: 'Row subtitle' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'Sunny corner' } });
    fireEvent.blur(field);
    expect(screen.getByRole('textbox', { name: 'Row subtitle' })).toHaveProperty(
      'value',
      'Sunny corner',
    );
    await waitFor(() => expect(editor.updateBlock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByRole('textbox', { name: 'Row subtitle' })).toHaveProperty(
      'value',
      'Sunny corner',
    );
  });
});

describe('everything else', () => {
  it('on a tab without rows, knows the collection has items in rows elsewhere', () => {
    const items = ITEMS.slice(0, 3);
    setup({
      items,
      blocks: [row('r1', 'a', { layout: 'row' }), block('tab1', 'tab', 'e', { name: 'Food' })],
      places: placeAll('r1', items),
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Food' }));
    expect(screen.queryByText(/This collection is empty/)).toBeNull();
    // The empty tab says so itself (WP-10.29, audit #35), not "Everything is in a row."
    expect(screen.getByText(t('page.tabEmpty.title'))).toBeTruthy();
    expect(screen.queryByText('Everything is in a row.')).toBeNull();
  });

  it('says "Everything is in a row" in one quiet line, without its header', () => {
    const items = ITEMS.slice(0, 3);
    const { container } = setup({
      items,
      blocks: [row('r1', 'a', { layout: 'row' })],
      places: placeAll('r1', items),
    });
    const zone = container.querySelector('[data-container="rest"]')!;
    expect(zone.hasAttribute('data-quiet')).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Rename Everything else' })).toBeNull();
    expect(rule('.page-empty-zone[data-quiet]')).toMatch(/min-height: 0/);
  });

  it('gives a collection nobody arranged its card size', async () => {
    const { editor } = setup();
    const rest = screen.getByRole('region', { name: 'Everything else' });
    expect(within(rest).getByLabelText('Card size')).toBeTruthy();
    const thumb = within(rest).getByRole('slider');
    fireEvent.keyDown(thumb, { key: 'End' });
    await waitFor(() => expect(editor.setStyle).toHaveBeenCalledWith({ rest_size: 4 }));
  });
});

describe('link list (design review 2026-11-13)', () => {
  const links = block(pageBlockId(C), 'page', 'a', { rest_layout: 'links' });

  it('shows no size slider: a link list is one line of text whatever the size', () => {
    setup({ blocks: [links] });
    const rest = screen.getByRole('region', { name: 'Everything else' });
    expect(within(rest).queryByRole('slider')).toBeNull();
    expect(within(rest).queryByLabelText('Card size')).toBeNull();
    cleanup();
    // A row laid out as a link list has no Size in its toolbar either; other rows keep it.
    const items = ITEMS.slice(0, 4);
    setup({
      items,
      blocks: [row('r1', 'a', { layout: 'links' }), row('r2', 'b', { layout: 'grid' })],
      places: [...placeAll('r1', items.slice(0, 2)), ...placeAll('r2', items.slice(2))],
    });
    const toolbars = screen.getAllByRole('toolbar', { name: 'Row options' });
    expect(toolbars).toHaveLength(2);
    expect(within(toolbars[0]).queryByRole('slider')).toBeNull();
    expect(within(toolbars[1]).getByRole('slider')).toBeTruthy();
    expect(within(toolbars[1]).getByLabelText('Size')).toBeTruthy();
  });

  it('names the card size on screen where it applies', () => {
    const { container } = setup();
    const tools = container.querySelector('.page-rest-tools')!;
    expect(tools.querySelector('.page-rest-size-label')!.textContent).toBe('Card size');
  });

  it('shows a picture’s thumbnail, not the document glyph, and its meta at 68% ink', () => {
    const thumb = {
      id: 'a-thumb',
      item_id: 'i1',
      role: 'thumbnail',
      state: 'uploaded',
      mime: 'image/webp',
      deleted_at: null,
    } as Row;
    const note = { ...item('n1', 'Packing list', 9), type: 'note', title: null, body_md: 'socks' };
    const { container } = setup({
      blocks: [links],
      items: [ITEMS[0], note as Row],
      assets: new Map([['i1', [thumb]]]),
    });
    const line = (id: string) => container.querySelector(`[data-item="${id}"] .page-link-line`)!;
    expect(line('i1').querySelector('[data-link-thumb]')).not.toBeNull();
    // A note has no picture: the document glyph stays.
    expect(line('n1').querySelector('[data-link-thumb]')).toBeNull();
    expect(line('n1').querySelector('svg')).not.toBeNull();
    const meta = line('i1').querySelector('.page-link-meta')!;
    expect(meta.textContent).toBe(' / Image');
    expect(meta.className).not.toContain('text-muted');
    expect(rule('.page-link-meta')).toMatch(
      /color: color-mix\(in srgb, var\(--ink\) 68%, transparent\)/,
    );
  });
});

describe('stack', () => {
  const stackOf = (n: number) =>
    setup({
      items: ITEMS.slice(0, n),
      blocks: [row('r1', 'a', { layout: 'stack' })],
      places: placeAll('r1', ITEMS.slice(0, n)),
    });
  const cardsIn = (root: ParentNode) =>
    [...root.querySelectorAll('[data-container="r1"] [data-item]')].map((e) =>
      e.getAttribute('data-item'),
    );

  it('shows how many cards it holds, and opens to show them all', () => {
    const { container } = stackOf(8);
    // The cards under the pile are not drawn: the arrows and a click cannot reach them.
    expect(cardsIn(container)).toEqual(['i1', 'i2', 'i3']);
    const more = screen.getByRole('button', { name: 'Show all 8 cards' });
    expect(more.textContent).toBe('8');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    more.focus();
    fireEvent.click(more);
    expect(cardsIn(container)).toHaveLength(8);
    expect(container.querySelector('[data-container="r1"]')?.hasAttribute('data-open')).toBe(true);
    // The keyboard focus moves to the button that folds it, not to the page.
    const fold = screen.getByRole('button', { name: 'Pile' });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(fold);
    // And folds back into a stack.
    fireEvent.click(fold);
    expect(cardsIn(container)).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show all 8 cards' }));
  });

  it('puts its count on the pile, and past the fan when there is room (audit #33)', () => {
    const right = (el: HTMLElement) => parseFloat(el.style.left) + parseFloat(el.style.width);
    const { container } = stackOf(8);
    const field = container.querySelector<HTMLElement>('[data-container="r1"]')!;
    const more = () => screen.getByRole('button', { name: 'Show all 8 cards' });
    const cells = () =>
      [...field.querySelectorAll<HTMLElement>('[data-cell]')].filter(
        (c) => c.getAttribute('aria-hidden') !== 'true',
      );
    // On the pile: inside the top card, at its bottom-right corner.
    const top = cells()[0];
    expect(more().hasAttribute('data-beside')).toBe(false);
    expect(parseFloat(more().style.left)).toBeLessThanOrEqual(right(top));
    expect(parseFloat(more().style.left)).toBeGreaterThan(parseFloat(top.style.left));
    // Fanned out under the pointer, the cards stop short of it and it moves past them.
    fireEvent.mouseEnter(field);
    expect(field.hasAttribute('data-fanned')).toBe(true);
    expect(more().hasAttribute('data-beside')).toBe(true);
    for (const c of cells()) expect(right(c)).toBeLessThanOrEqual(parseFloat(more().style.left));
    // Going to it keeps the fan (it would slide away from the pointer otherwise); away, it folds.
    fireEvent.mouseLeave(field, { relatedTarget: more() });
    expect(field.hasAttribute('data-fanned')).toBe(true);
    fireEvent.mouseLeave(more(), { relatedTarget: document.body });
    expect(field.hasAttribute('data-fanned')).toBe(false);
    cleanup();
    // A phone: no room past the fan, so it stays on the last card.
    const width = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!;
    Object.defineProperty(Element.prototype, 'clientWidth', {
      configurable: true,
      get: () => 340,
    });
    try {
      const narrow = stackOf(8);
      fireEvent.mouseEnter(narrow.container.querySelector('[data-container="r1"]')!);
      expect(more().hasAttribute('data-beside')).toBe(false);
    } finally {
      Object.defineProperty(Element.prototype, 'clientWidth', width);
    }
  });

  it('fans out on the first tap of a touch screen instead of opening a card', () => {
    const { container, ui } = stackOf(3);
    const field = container.querySelector<HTMLElement>('[data-container="r1"]')!;
    const card = field.querySelector('[data-item="i2"]')!;
    fireEvent.pointerDown(card, { pointerType: 'touch', button: 0 });
    fireEvent.mouseDown(card, { button: 0 });
    fireEvent.click(card, { button: 0 });
    expect(field.hasAttribute('data-fanned')).toBe(true);
    expect(ui.openItem).not.toHaveBeenCalled();
    // A tap elsewhere folds it again.
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    expect(field.hasAttribute('data-fanned')).toBe(false);
  });
});

describe('strips', () => {
  it('let taps through their arrows while hidden, and hide them on touch screens', () => {
    expect(rule('.page-strip-arrow')).toMatch(/pointer-events: none/);
    expect(css).toMatch(
      /\.page-strip-wrap:hover \.page-strip-arrow:not\(\[data-hidden\]\) \{[^}]*pointer-events: auto/,
    );
    expect(css).toMatch(/@media \(hover: none\) \{\s*\.page-strip-arrow \{\s*display: none;/);
  });

  it('draw a film strip inside the text column with rounded corners, light in a light theme', () => {
    expect(rule('.page-film')).toMatch(/margin-inline: 0/);
    const film = rule('.page-film .page-strip');
    expect(film).toMatch(/border-radius: calc\(var\(--radius-card\)/);
    expect(film).not.toMatch(/#151413/);
    expect(rule('.page-film')).toMatch(/--film: color-mix\(in srgb, var\(--ink\)/);
  });
});

// Review 2026-11-29: a short row's lone card is a feature card (layouts.ts fillLine), not a 4:1
// banner that crops a portrait photo; the user's "Projects" row holds one 736 × 981 photo.
describe('a row of one portrait photo', () => {
  const photo = {
    ...item('i1', 'Vinyl Record Display Shelves', 1),
    cover_asset_id: 'i1-o',
    body_md: 'Crates at the shop on Fifth.',
  } as Row;
  const assets = new Map<string, Row[]>([
    [
      'i1',
      [
        {
          id: 'i1-o',
          item_id: 'i1',
          role: 'original',
          state: 'uploaded',
          deleted_at: null,
          mime: 'image/jpeg',
          sha256: 'a'.repeat(64),
          width: 736,
          height: 981,
        } as Row,
      ],
    ],
  ]);

  it.each([
    [true, null],
    [false, null],
    [true, 'glass'],
  ])(
    'draws the photo whole at its own shape with its words beside it (captions %s, caption style %s)',
    (captions, captionStyle) => {
      // The page's caption style (the user's Apartment: glass) puts no name on the tile either.
      const page = block(
        pageBlockId(C),
        'page',
        '0',
        captionStyle ? { caption_style: captionStyle } : {},
      );
      const { container } = setup({
        items: [photo],
        assets,
        blocks: [page, row('r1', 'a', { layout: 'row', captions })],
        places: placeAll('r1', [photo]),
      });
      const cell = container.querySelector<HTMLElement>('[data-container="r1"] [data-cell="i1"]')!;
      // The cell takes the row (900 px here); the tile inside keeps the photo's 3:4.
      expect(cell.style.width).toBe('900px');
      const feature = cell.querySelector<HTMLElement>('[data-feature]')!;
      expect(feature).not.toBeNull();
      const host = feature.querySelector<HTMLElement>('.card-host')!;
      const w = parseFloat(host.style.width);
      const h = parseFloat(host.style.height);
      expect(Math.abs(w / h - 736 / 981)).toBeLessThan(0.01);
      expect(h).toBe(250);
      expect(cell.style.height).toBe('250px');
      // Its name beside it, not under it; hidden from assistive technology (the tile names it).
      const words = feature.querySelector<HTMLElement>('.page-feature-words')!;
      expect(words.getAttribute('aria-hidden')).toBe('true');
      expect(words.textContent).toContain('Vinyl Record Display Shelves');
      expect(cell.querySelector('[data-tile-caption]')).toBeNull();
      // The note is beside the picture too, so the tile has no glass strip repeating it.
      expect(words.querySelector('.page-feature-note')?.textContent).toBe(
        'Crates at the shop on Fifth.',
      );
      expect(host.querySelector('[data-caption]')).toBeNull();
      expect(host.textContent).not.toContain('Vinyl Record Display Shelves');
    },
  );

  // Round 2 (2026-11-29): "Everything else" in masonry draws the library's own cards; a lone
  // photo there left the row empty past one column. It is a feature card too: the photo whole.
  // Its review: the library card wore its name in a glass pill on the photo and the words beside
  // it said it again ("Monstera by the windowMonstera by the window"). As in a row's feature, the
  // picture is alone and the words beside it say its name and note once.
  it.each([
    ['the Home face', null],
    ['a plain face', 'plain'],
  ])(
    'draws a lone photo in "Everything else" whole, its name and note once, beside it (%s)',
    (_label, face) => {
      const page = block(pageBlockId(C), 'page', '0', face ? { card_faces: { image: face } } : {});
      const { container } = setup({ items: [photo], assets, blocks: [page] });
      const cell = container.querySelector<HTMLElement>(
        '[data-container="rest"] [data-cell="i1"]',
      )!;
      expect(cell.style.width).toBe('900px');
      const feature = cell.querySelector<HTMLElement>('[data-feature]')!;
      expect(feature).not.toBeNull();
      const host = feature.querySelector<HTMLElement>('.card-host')!;
      const w = parseFloat(host.style.width);
      const h = parseFloat(host.style.height);
      expect(w).toBeGreaterThan(200);
      expect(w).toBeLessThan(900 * 0.6);
      // The photo whole, at its own 3:4, and the cell as tall as it.
      expect(Math.abs(w / h - 736 / 981)).toBeLessThan(0.01);
      expect(cell.style.height).toBe(host.style.height);
      const words = feature.querySelector<HTMLElement>('.page-feature-words')!;
      expect(words.getAttribute('aria-hidden')).toBe('true');
      const count = (text: string) => (feature.textContent ?? '').split(text).length - 1;
      expect(count('Vinyl Record Display Shelves')).toBe(1);
      expect(count('Crates at the shop on Fifth.')).toBe(1);
      expect(host.querySelector('[data-caption]')).toBeNull();
    },
  );
});
