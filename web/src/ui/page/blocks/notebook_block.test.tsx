// @vitest-environment jsdom
// vitest:notebook_block (the user, 2026-11-29: "Have pages. Name pages ... This should be wrapped
// in a block"): the notebook block is a region named for its pages ("Notebook, 3 pages") with the
// pages as tabs: the arrows open the next page, ⌥← and ⌥→ move one, F2 or a double-click names
// one in place (Enter keeps the name and goes into the page, Escape keeps the old one), dragging
// a tab moves it, "+" adds a page; a row whose layout is `notebook` draws as one, is offered in
// the Insert menus and as "/notebook", and holds no cards.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Block, Page } from '@/core/page/model';
import { TipProvider } from '@/ui/kit/popover';
import { pageContainers, REST } from '../controller';
import { filterSlash, slashItems } from '../editor/SlashMenu';
import { insertPreset } from '../inspector/inserts';
import { tabStats } from '../PageHeader';
import { NotebookBlock, NotebookView, type NotebookViewProps } from './NotebookBlock';
import { blockComponent } from './registry';
import { RowBlock } from './RowBlock';

afterEach(cleanup);

const PAGES = [
  { id: 'a', name: 'Packing' },
  { id: 'b', name: null },
  { id: 'c', name: 'Days' },
];

function draw(over: Partial<NotebookViewProps> = {}) {
  const props: NotebookViewProps = {
    blockId: 'nb1',
    pages: PAGES,
    openId: 'a',
    renaming: null,
    save: 'idle',
    onSelect: vi.fn(),
    onAdd: vi.fn(),
    onRenameStart: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
    onFull: vi.fn(),
    onEnter: vi.fn(),
    ...over,
  };
  const utils = render(
    <TipProvider>
      <NotebookView {...props}>
        <div data-testid="page">the open page</div>
      </NotebookView>
    </TipProvider>,
  );
  return { ...utils, props };
}

const tab = (name: string) => screen.getByRole('tab', { name });

describe('the notebook block', () => {
  it('is a region named for its pages, with the pages as tabs and the open one shown', () => {
    draw();
    expect(screen.getByRole('region', { name: 'Notebook, 3 pages' })).toBeTruthy();
    const list = screen.getByRole('tablist', { name: 'Pages' });
    expect([...list.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      'Packing',
      'Untitled',
      'Days',
    ]);
    expect(tab('Packing').getAttribute('aria-selected')).toBe('true');
    expect(tab('Packing').tabIndex).toBe(0);
    expect(tab('Days').tabIndex).toBe(-1);
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tab('Packing').id);
    expect(panel.textContent).toContain('the open page');
    cleanup();
    draw({ pages: [PAGES[0]] });
    expect(screen.getByRole('region', { name: 'Notebook, 1 page' })).toBeTruthy();
  });

  it('opens pages with the arrows, Home and End, and goes into the page with Enter', () => {
    const { props } = draw();
    fireEvent.keyDown(tab('Packing'), { key: 'ArrowRight' });
    expect(props.onSelect).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(tab('Packing'), { key: 'ArrowLeft' });
    expect(props.onSelect).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(tab('Packing'), { key: 'End' });
    expect(props.onSelect).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(tab('Packing'), { key: 'Enter' });
    expect(props.onEnter).toHaveBeenCalledTimes(1);
  });

  it('moves a page with ⌥ and the arrows, and by dragging its tab', () => {
    const { props } = draw();
    fireEvent.keyDown(tab('Packing'), { key: 'ArrowRight', altKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith('a', 1);
    fireEvent.keyDown(tab('Packing'), { key: 'ArrowLeft', altKey: true });
    expect(props.onMove).toHaveBeenCalledTimes(1);

    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      get types() {
        return [...data.keys()];
      },
      effectAllowed: 'all',
      dropEffect: 'none',
    };
    fireEvent.dragStart(tab('Packing'), { dataTransfer });
    // jsdom lays nothing out: the pointer is past the middle, so it lands after "Days".
    fireEvent.dragOver(tab('Days'), { dataTransfer, clientX: 1 });
    expect(tab('Days').getAttribute('data-drop')).toBe('after');
    fireEvent.drop(tab('Days'), { dataTransfer, clientX: 1 });
    expect(props.onMove).toHaveBeenLastCalledWith('a', 2);
    expect(tab('Days').hasAttribute('data-drop')).toBe(false);
  });

  it('names a page in place: double-click or F2, Enter keeps it, Escape keeps the old one', () => {
    const { props, rerender } = draw();
    fireEvent.doubleClick(tab('Days'));
    expect(props.onRenameStart).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(tab('Packing'), { key: 'F2' });
    expect(props.onRenameStart).toHaveBeenLastCalledWith('a');

    const view = (renaming: string) => (
      <TipProvider>
        <NotebookView {...props} renaming={renaming} />
      </TipProvider>
    );
    rerender(view('b'));
    const field = screen.getByRole('textbox', { name: 'Page name' }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: 'Day trips' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(props.onRename).toHaveBeenLastCalledWith('b', 'Day trips', 'page');

    rerender(view('a'));
    const again = screen.getByRole('textbox', { name: 'Page name' }) as HTMLInputElement;
    expect(again.value).toBe('Packing');
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(props.onRename).toHaveBeenLastCalledWith('a', null, 'tab');
  });

  it('adds a page with "+", and offers one when it has none', () => {
    const { props } = draw();
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));
    expect(props.onAdd).toHaveBeenCalledTimes(1);
    cleanup();
    const empty = draw({ pages: [], openId: null });
    expect(screen.getByRole('region', { name: 'Notebook, 0 pages' })).toBeTruthy();
    expect(screen.getByText('No pages yet')).toBeTruthy();
    const adds = screen.getAllByRole('button', { name: 'New page' });
    fireEvent.click(adds[adds.length - 1]);
    expect(empty.props.onAdd).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Open full screen' })).toBeNull();
  });

  it('opens the page full screen', () => {
    const { props } = draw({ openId: 'c' });
    fireEvent.click(screen.getByRole('button', { name: 'Open full screen' }));
    expect(props.onFull).toHaveBeenCalledWith('c');
  });

  // Round 2 (2026-11-29): "+" moved 24 px under the pointer when a page named itself after its
  // heading; it sits at the head's end, after the save line, in the same place with or without
  // an open page.
  it('keeps "+" at the head’s end, away from the tabs, with the page buttons’ room kept', () => {
    draw();
    const head = document.querySelector('.pnb-head')!;
    const kids = [...head.children].map((el) =>
      el.getAttribute('data-notebook-add') !== null
        ? '+'
        : (el.getAttribute('class') ?? el.tagName).split(' ')[0],
    );
    expect(kids.indexOf('+')).toBeGreaterThan(kids.indexOf('pnb-spacer'));
    expect(kids.indexOf('+')).toBeGreaterThan(kids.indexOf('nb-save'));
    expect(kids.slice(kids.indexOf('+'))).toHaveLength(3);
    cleanup();
    draw({ pages: [], openId: null });
    const empty = [...document.querySelector('.pnb-head')!.children];
    const plus = empty.findIndex((el) => el.hasAttribute('data-notebook-add'));
    expect(empty.slice(plus + 1).map((el) => el.className)).toEqual(['pnb-slot', 'pnb-slot']);
  });

  // Round 2: while the pointer is on the tabs, a name that changes by itself waits until it
  // leaves, so the tabs after it do not move under it; a name typed in place shows at once.
  it('holds the tabs’ names while the pointer is on them', () => {
    const { props, rerender } = draw();
    const view = (over: Partial<NotebookViewProps>) => (
      <TipProvider>
        <NotebookView {...props} {...over} />
      </TipProvider>
    );
    const names = () =>
      [...screen.getByRole('tablist').querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    fireEvent.pointerEnter(screen.getByRole('tablist'));
    const later = [PAGES[0], { id: 'b', name: 'Rossio square at night' }, PAGES[2]];
    rerender(view({ pages: later }));
    expect(names()).toEqual(['Packing', 'Untitled', 'Days']);
    // A page added meanwhile shows, and is held from then on.
    rerender(view({ pages: [...later, { id: 'd', name: null }] }));
    expect(names()).toEqual(['Packing', 'Untitled', 'Days', 'Untitled']);
    rerender(view({ pages: [...later, { id: 'd', name: 'Ferry' }] }));
    expect(names()).toEqual(['Packing', 'Untitled', 'Days', 'Untitled']);
    // A name typed in place shows at once.
    rerender(view({ pages: [...later, { id: 'd', name: 'Ferry' }], renaming: 'a' }));
    const field = screen.getByRole('textbox', { name: 'Page name' }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '  Bags  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    rerender(view({ pages: [...later, { id: 'd', name: 'Ferry' }], renaming: null }));
    expect(names()).toEqual(['Bags', 'Untitled', 'Days', 'Untitled']);
    // Off the tabs, every name is the page's own again.
    fireEvent.pointerLeave(screen.getByRole('tablist'));
    expect(names()).toEqual(['Packing', 'Rossio square at night', 'Days', 'Ferry']);
  });

  // Round 2 review (2026-11-29): a name emptied in place kept showing the old one while the
  // pointer stayed on the tabs (it does, after a double-click to rename), and the next rename
  // started from it. Emptied, a page goes by its first line, else "Untitled", at once.
  it('shows an emptied name at once: the page’s first line, else Untitled', () => {
    const pages = [
      { id: 'a', name: 'Packing', untitled: 'Socks and chargers' },
      { id: 'b', name: 'Days', untitled: null },
    ];
    const { props, rerender } = draw({ pages });
    const view = (over: Partial<NotebookViewProps>) => (
      <TipProvider>
        <NotebookView {...props} {...over} />
      </TipProvider>
    );
    const names = () =>
      [...screen.getByRole('tablist').querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    fireEvent.pointerEnter(screen.getByRole('tablist'));
    for (const id of ['a', 'b']) {
      rerender(view({ renaming: id }));
      const field = screen.getByRole('textbox', { name: 'Page name' }) as HTMLInputElement;
      fireEvent.change(field, { target: { value: '   ' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      rerender(view({ renaming: null }));
    }
    expect(props.onRename).toHaveBeenCalledWith('a', '   ', 'page');
    expect(names()).toEqual(['Socks and chargers', 'Untitled']);
    // The next rename starts from the name shown.
    rerender(view({ renaming: 'a' }));
    expect((screen.getByRole('textbox', { name: 'Page name' }) as HTMLInputElement).value).toBe(
      'Socks and chargers',
    );
  });
});

describe('a notebook on the page', () => {
  const block = (layout: string) =>
    ({ id: `r-${layout}`, kind: 'row', props: { layout } }) as unknown as Block;

  it('is a row with the notebook layout, drawn by its own block', () => {
    expect(blockComponent('row', { layout: 'notebook' })).toBe(NotebookBlock);
    expect(blockComponent('row', { layout: 'grid' })).toBe(RowBlock);
    expect(blockComponent('row')).toBe(RowBlock);
  });

  it('holds no cards: it is not a container of the page', () => {
    const page = { rows: new Map(), rest: [] } as unknown as Page;
    expect(pageContainers(page, [block('notebook'), block('grid')]).map((c) => c.id)).toEqual([
      'r-grid',
      REST,
    ]);
  });

  it('does not count as a row in the page head; its pages count as items', () => {
    const nb = block('notebook');
    const grid = block('grid');
    const page = {
      tabs: [],
      rows: new Map([
        [nb.id, [{ id: 'p1' }]],
        [grid.id, []],
      ]),
      rest: [],
      rowOf: new Map([['p1', nb.id]]),
      byId: new Map([
        [nb.id, nb],
        [grid.id, grid],
      ]),
    } as unknown as Page;
    expect(tabStats(page, [nb, grid])).toEqual({ items: 1, rows: 1 });
    expect(tabStats({ ...page, tabs: [{} as Block] }, [nb, grid]).rows).toBe(1);
  });

  it('is offered by the Insert menus and as "/notebook"', () => {
    expect(insertPreset('notebook')).toMatchObject({
      kind: 'row',
      props: { layout: 'notebook' },
      label: 'page.insert.notebook',
    });
    const items = slashItems([]);
    const hit = filterSlash(items, 'notebook')[0];
    expect(hit.id).toBe('notebook');
    expect(hit.action).toEqual({ type: 'insert', preset: 'notebook' });
    expect(filterSlash(items, 'markdown').map((i) => i.id)).toContain('notebook');
  });
});
