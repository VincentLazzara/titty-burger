// @vitest-environment jsdom
// vitest:page_native_drag (round 2, 2026-11-29: "a page card dragged out of the browser onto
// another app carries no link"): a page card drags with dnd-kit (pointer events), which never
// makes a native drag, so nothing reached another app. With ⌥ (Alt) held, the press is no
// dnd-kit drag: the card becomes draggable for that gesture only, and the browser's own drag
// carries what a library card's does, the item ids (application/x-saver-items, for the app's
// collection targets) and the web addresses (text/uri-list and text/plain, for another app). A
// selected card takes the selection. Without ⌥ the card is not draggable, so a plain drag stays
// dnd-kit's. Headless Firefox never finishes a native drop: e2e:web_page_drag starts the real ⌥-drag
// and reads what it carries; the drop into another app is not run.
import type { Row } from '@saver/extension/sync/merge';
import { useDraggable } from '@dnd-kit/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StackIndex } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { activeDrag, ITEMS_MIME } from '@/ui/library/drag/payload';
import { PageContext, type PageContextValue } from '../context';
import { REST } from '../controller';
import { pointerStartsDrag, PageDnd } from './PageDnd';

vi.mock('./LiftedCard', () => ({ LiftedCard: () => <div data-lifted="" /> }));

const rows: Row[] = [
  { id: 'a', type: 'bookmark', title: 'A', source_url: 'https://a.example/x' },
  { id: 'b', type: 'note', title: 'B' },
  { id: 'c', type: 'image', title: 'C', source_url: 'https://c.example/y' },
  // A stack in "Everything else", drawn as d's cell.
  {
    id: 'd',
    type: 'bookmark',
    title: 'D',
    source_url: 'https://d.example/1',
    stack_id: 's1',
    stack_key: 'F',
  },
  {
    id: 'e',
    type: 'bookmark',
    title: 'E',
    source_url: 'https://e.example/2',
    stack_id: 's1',
    stack_key: 'G',
  },
];
/** The stack's third member, in a row of the page: its own card there, not part of d's cell. */
const inRow: Row = {
  id: 'f',
  type: 'bookmark',
  title: 'F',
  source_url: 'https://f.example/3',
  stack_id: 's1',
  stack_key: 'H',
};

function app() {
  return {
    organize: { setMembership: vi.fn() },
    notify: vi.fn(),
    library: {
      index: {
        byId: new Map([...rows, inRow].map((r) => [r.id, r])),
        collectionById: new Map(),
        memberships: new Map(),
        hierarchy: { isAncestor: () => false },
      },
      stacks: new StackIndex([{ id: 's1', origin: 'manual' }], [...rows, inRow]),
    },
  } as unknown as AppState;
}

function page(): PageContextValue {
  return {
    collectionId: 'apt',
    page: { blocks: [], tabs: [], byId: new Map(), rest: rows },
    tabs: [],
    containers: [
      { id: 'row1', block: 'row1', items: [inRow] },
      { id: REST, block: null, items: rows },
    ],
    blocks: [],
    activeTabId: null,
    run: vi.fn(),
    insert: vi.fn(),
  } as unknown as PageContextValue;
}

/** A page card as ItemField draws one: a dnd-kit draggable cell carrying its item id. */
function Cell({ id }: { id: string }) {
  const { setNodeRef, listeners } = useDraggable({
    id: `item:${id}`,
    data: { type: 'item', itemId: id, container: REST },
  });
  return (
    <div
      ref={setNodeRef}
      data-cell={id}
      data-stack={id === 'd' ? 's1' : undefined}
      data-testid={`cell-${id}`}
      {...listeners}
    >
      <span data-testid={`face-${id}`}>{id}</span>
    </div>
  );
}

class Transfer {
  data = new Map<string, string>();
  effectAllowed = 'none';
  get types() {
    return [...this.data.keys()];
  }
  setData(k: string, v: string) {
    this.data.set(k, v);
  }
  getData(k: string) {
    return this.data.get(k) ?? '';
  }
  setDragImage() {}
}

function mount(selection: Set<string> = new Set()) {
  render(
    <AppContext.Provider value={app()}>
      <PageContext.Provider value={page()}>
        <PageDnd selection={selection}>
          <article data-page="apt">
            {rows.map((r) => (
              <Cell key={r.id} id={r.id} />
            ))}
          </article>
        </PageDnd>
      </PageContext.Provider>
    </AppContext.Provider>,
  );
}

const mouse = { isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1 };

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (s: string) => s });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('⌥-drag: a page card drags natively, with its link', () => {
  it('a press with ⌥ is no dnd-kit drag; a plain one is', () => {
    const at = (init: Partial<PointerEvent>) =>
      ({
        ...mouse,
        target: null,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        ...init,
      }) as unknown as PointerEvent;
    expect(pointerStartsDrag(at({ altKey: false }))).toBe(true);
    expect(pointerStartsDrag(at({ altKey: true }))).toBe(false);
  });

  it('makes the card draggable for that press only, and carries its ids and web address', () => {
    mount();
    const cell = screen.getByTestId('cell-a');
    expect(cell.getAttribute('draggable')).toBeNull();
    // A plain press leaves it to dnd-kit: not draggable.
    fireEvent.pointerDown(screen.getByTestId('face-a'), { ...mouse });
    expect(cell.getAttribute('draggable')).toBeNull();
    fireEvent.pointerUp(document, { ...mouse });
    fireEvent.pointerDown(screen.getByTestId('face-a'), { ...mouse, altKey: true });
    expect(cell.getAttribute('draggable')).toBe('true');
    const dt = new Transfer();
    fireEvent.dragStart(cell, { dataTransfer: dt });
    expect(JSON.parse(dt.getData(ITEMS_MIME))).toEqual({ ids: ['a'] });
    expect(dt.getData('text/uri-list')).toBe('https://a.example/x');
    expect(dt.getData('text/plain')).toBe('https://a.example/x');
    expect(activeDrag()).toEqual({ ids: ['a'] });
    fireEvent.dragEnd(cell, { dataTransfer: dt });
    expect(cell.getAttribute('draggable')).toBeNull();
    expect(activeDrag()).toBeNull();
  });

  it('a selected card takes the selection, the links of those that have one', () => {
    mount(new Set(['a', 'b', 'c']));
    const cell = screen.getByTestId('cell-c');
    fireEvent.pointerDown(cell, { ...mouse, altKey: true });
    const dt = new Transfer();
    fireEvent.dragStart(cell, { dataTransfer: dt });
    expect(JSON.parse(dt.getData(ITEMS_MIME))).toEqual({ ids: ['c', 'a', 'b'] });
    expect(dt.getData('text/uri-list')).toBe('https://c.example/y\r\nhttps://a.example/x');
  });

  it('a stack’s cell carries the members it stands for and their links, not one in a row', () => {
    mount();
    const cell = screen.getByTestId('cell-d');
    fireEvent.pointerDown(cell, { ...mouse, altKey: true });
    const dt = new Transfer();
    fireEvent.dragStart(cell, { dataTransfer: dt });
    expect(JSON.parse(dt.getData(ITEMS_MIME))).toEqual({ ids: ['d', 'e'] });
    expect(dt.getData('text/uri-list')).toBe('https://d.example/1\r\nhttps://e.example/2');
  });

  it('an ⌥-click that never drags leaves the card as it was', () => {
    mount();
    const cell = screen.getByTestId('cell-b');
    fireEvent.pointerDown(cell, { ...mouse, altKey: true });
    fireEvent.pointerUp(cell, { ...mouse, altKey: true });
    expect(cell.getAttribute('draggable')).toBeNull();
  });
});
