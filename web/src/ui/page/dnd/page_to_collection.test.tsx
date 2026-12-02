// @vitest-environment jsdom
// vitest:page_to_collection (R-28; user, 2026-11-29: "can't drag from organization to any other
// folder"): a collection page's card, dragged with dnd-kit's pointer sensor (press, moves past
// 6 px, release), drops on a collection target outside the page's context, as a sidebar row is.
// From Organization's page (Apartment > Organization) the nested row Apartment > Bathroom > Sink
// lights while the card hovers ("Add to Sink"); the drop adds the item with Undo, as the library's
// native drag does. A collection below the page, a grandchild too, takes the page's own items in
// and out of the page ("Move to Bathroom"), as the subcollection's card does; Home, the page's
// own row, a covered row and a row behind a modal take nothing. The topmost element decides: a
// sidebar row wins over a page row dnd-kit's rects put under it, and a page row counts only when
// the page is on top. Escape mid-hover lets the row go and writes nothing; a release before the
// next frame still drops. The live region says where the cards are (review, 2026-11-29).
import type { Row } from '@saver/extension/sync/merge';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { StackIndex } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { useCollectionDropTarget } from '@/ui/library/drag/useCollectionDropTarget';
import { PageContext, type PageContextValue } from '../context';
import { REST } from '../controller';
import { outsideDropMode, PageDnd } from './PageDnd';

vi.mock('@/ui/look/identity', () => ({
  useCollectionLook: (id: string | null) => (id ? { id, accent: '#2f6db8' } : null),
}));
// The card under the pointer is the page's own business (drag_lift.test.tsx).
vi.mock('./LiftedCard', () => ({ LiftedCard: () => <div data-lifted="" /> }));

const NAMES: Record<string, string> = {
  apt: 'Apartment',
  bath: 'Bathroom',
  sink: 'Sink',
  org: 'Organization',
};
const PARENT: Record<string, string | null> = { apt: null, bath: 'apt', sink: 'bath', org: 'apt' };
const isAncestor = (a: string, b: string): boolean => {
  for (let p = PARENT[b]; p; p = PARENT[p]) if (p === a) return true;
  return false;
};

const rows: Row[] = [
  ...['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'note', title: id })),
  // A stack of Apartment's own, shown as one cell in "Everything else" (round 2).
  { id: 'e', type: 'note', title: 'e', stack_id: 's1', stack_key: 'F' },
  { id: 'f', type: 'note', title: 'f', stack_id: 's1', stack_key: 'G' },
];
/**
 * The stack's third member, placed in the page's row: drawn there as its own card (R-25), so the
 * cell in "Everything else" stands for e and f only (round 2 review: it went with the cell).
 */
const inRow: Row = { id: 'g', type: 'note', title: 'g', stack_id: 's1', stack_key: 'H' };
const ROW = 'row1';

function app() {
  const organize = { setMembership: vi.fn(async () => undefined) };
  const notify = vi.fn();
  const value = {
    organize,
    notify,
    library: {
      index: {
        byId: new Map([...rows, inRow].map((r) => [r.id, r])),
        collectionById: new Map(Object.entries(NAMES).map(([id, name]) => [id, { id, name }])),
        memberships: new Map([
          ['a', new Set(['org'])],
          ['b', new Set(['apt'])],
          ['c', new Set(['apt'])],
          // Shown on Apartment's page from Bathroom's section (read-down), not Apartment's own.
          ['d', new Set(['bath'])],
          ['e', new Set(['apt'])],
          ['f', new Set(['apt'])],
          ['g', new Set(['apt'])],
        ]),
        hierarchy: { isAncestor },
      },
      stacks: new StackIndex([{ id: 's1', origin: 'manual' }], [...rows, inRow]),
    },
  } as unknown as AppState;
  return { value, organize, notify };
}

function page(collectionId: string, run: () => void): PageContextValue {
  return {
    collectionId,
    page: { blocks: [], tabs: [], byId: new Map(), rest: rows },
    tabs: [],
    containers: [
      { id: ROW, block: null, items: [inRow] },
      { id: REST, block: null, items: rows },
    ],
    blocks: [],
    activeTabId: null,
    run,
    insert: vi.fn(),
  } as unknown as PageContextValue;
}

/** A page card as ItemField draws one: a dnd-kit draggable of type `item`. */
function Cell({ id }: { id: string }) {
  const { setNodeRef, listeners } = useDraggable({
    id: `item:${id}`,
    data: { type: 'item', itemId: id, container: REST },
  });
  // ItemField's cell: its item id, and the stack it stands for (a stack in "Everything else").
  return (
    <div
      ref={setNodeRef}
      data-testid={`cell-${id}`}
      data-cell={id}
      data-stack={id === 'e' ? 's1' : undefined}
      {...listeners}
    />
  );
}

/**
 * A page row as ItemField draws it: a dnd-kit container whose rect (dnd-kit measures rects, not
 * what is drawn on top) spans the whole window, under the sidebar too.
 */
function PageRow() {
  const { setNodeRef } = useDroppable({
    id: `c:${ROW}`,
    data: { type: 'container', container: ROW },
  });
  const ref = (el: HTMLElement | null) => {
    if (el) el.getBoundingClientRect = () => new DOMRect(0, 0, 2000, 2000);
    setNodeRef(el);
  };
  return <div ref={ref} data-testid="page-row" data-container={ROW} />;
}

/** A sidebar row: outside the page's dnd-kit context, a collection target for native drags. */
function SidebarRow({ id }: { id: string }) {
  const { props, label } = useCollectionDropTarget(id);
  return (
    <li data-testid={`row-${id}`} {...props}>
      {label}
    </li>
  );
}

/**
 * Where things are on screen, topmost first, with the lifted card on top everywhere. x ≥ 200 is
 * the page's row; x < 200 the sidebar, in bands of 40 px: Home, Sink, Bathroom, Organization,
 * Bathroom under a scrim (a sheet over it), and Apartment behind a modal (aria-hidden).
 */
function layout() {
  const lifted = document.querySelector('[data-lifted]');
  const at = (x: number, y: number): Element[] => {
    const top = lifted ? [lifted] : [];
    if (x >= 200) return [...top, screen.getByTestId('page-row'), document.body];
    const band = ['home', 'row-sink', 'row-bath', 'row-org', 'scrim', 'row-apt'][
      Math.floor(y / 40)
    ];
    if (band === 'scrim') {
      return [...top, screen.getByTestId('scrim'), screen.getByTestId('row-bath'), document.body];
    }
    return [...top, screen.getByTestId(band ?? 'home'), document.body];
  };
  document.elementsFromPoint = ((x: number, y: number) =>
    at(x, y)) as typeof document.elementsFromPoint;
}

function mount(collectionId: string, selection: Set<string> = new Set()) {
  const { value, organize, notify } = app();
  const run = vi.fn();
  render(
    <AppContext.Provider value={value}>
      <ul>
        <li data-testid="home" data-place="home">
          Home
        </li>
        <SidebarRow id="sink" />
        <SidebarRow id="bath" />
        <SidebarRow id="org" />
        <div aria-hidden="true">
          <SidebarRow id="apt" />
        </div>
      </ul>
      <div data-testid="scrim" />
      <PageContext.Provider value={page(collectionId, run)}>
        <PageDnd selection={selection}>
          <article data-page={collectionId}>
            <PageRow />
            {rows.map((r) => (
              <Cell key={r.id} id={r.id} />
            ))}
          </article>
        </PageDnd>
      </PageContext.Provider>
    </AppContext.Provider>,
  );
  layout();
  return { organize, notify, run };
}

const frames = () => act(() => new Promise<void>((r) => setTimeout(r, 60)));
const mouse = { isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1 };

/**
 * Presses on the cell and moves in steps through each stop, resting a few frames on each (no
 * rest with `quick`), then lets go on the last, unless `release` is false.
 */
async function drag(
  cell: string,
  stops: [number, number][],
  opts: { atStop?: (i: number) => void; quick?: boolean; release?: boolean } = {},
) {
  let [x, y] = [500, 300];
  fireEvent.pointerDown(screen.getByTestId(`cell-${cell}`), { ...mouse, clientX: x, clientY: y });
  for (const [i, [tx, ty]] of stops.entries()) {
    for (let s = 1; s <= 8; s++) {
      fireEvent.pointerMove(document, {
        ...mouse,
        clientX: x + ((tx - x) * s) / 8,
        clientY: y + ((ty - y) * s) / 8,
      });
    }
    [x, y] = [tx, ty];
    // The lifted card is drawn once the drag starts: it lies over everything from then on.
    layout();
    if (!opts.quick) await frames();
    opts.atStop?.(i);
  }
  if (opts.release === false) return { x, y };
  await act(async () => {
    fireEvent.pointerUp(document, { ...mouse, clientX: x, clientY: y });
  });
  return { x, y };
}

const lit = () =>
  [...document.querySelectorAll('[data-drop-over]')].map((e) => e.getAttribute('data-drop-label'));
const said = () => document.querySelector('[data-drag-live]')?.textContent ?? '';

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a page card dragged onto a collection outside the page', () => {
  it('lights the row it hovers, not Home, and adds the item there with Undo', async () => {
    const { organize, notify, run } = mount('org');
    const seen: (string | null)[][] = [];
    const heard: string[] = [];
    await drag(
      'a',
      [
        [100, 20],
        [100, 60],
      ],
      {
        atStop: () => {
          seen.push(lit());
          heard.push(said());
        },
      },
    );
    // Over Home: nothing lit. Over Sink: "Add to Sink", and the live region says so.
    expect(seen).toEqual([[], ['Add to Sink']]);
    expect(heard[1]).toBe(t('page.drag.overAdd', { count: 1, name: 'Sink' }));
    expect(lit()).toEqual([]);
    // The sidebar row won over the page row dnd-kit's rects put under it: no page write.
    expect(run).not.toHaveBeenCalled();
    expect(organize.setMembership).toHaveBeenCalledTimes(1);
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['a'], 'sink');
    const [message, opts] = notify.mock.calls[0];
    expect(message).toBe('Added 1 item to Sink');
    await act(async () => opts.action.run());
    expect(organize.setMembership).toHaveBeenLastCalledWith(false, ['a'], 'sink');
  });

  it('moves the page’s own selected items into a collection below the page', async () => {
    const { organize, notify } = mount('apt', new Set(['b', 'c']));
    let label: (string | null)[] = [];
    let heard = '';
    await drag('b', [[100, 100]], {
      atStop: () => {
        label = lit();
        heard = said();
      },
    });
    expect(label).toEqual(['Move to Bathroom']);
    expect(heard).toBe(t('page.drag.overMove', { count: 2, name: 'Bathroom' }));
    expect(organize.setMembership.mock.calls).toEqual([
      [true, ['b', 'c'], 'bath'],
      [false, ['b', 'c'], 'apt'],
    ]);
    expect(notify.mock.calls[0][0]).toBe('Moved 2 items to Bathroom');
  });

  it('moves them into a grandchild below the page too', async () => {
    const { organize } = mount('apt');
    let label: (string | null)[] = [];
    await drag('b', [[100, 60]], { atStop: () => (label = lit()) });
    expect(label).toEqual(['Move to Sink']);
    expect(organize.setMembership.mock.calls).toEqual([
      [true, ['b'], 'sink'],
      [false, ['b'], 'apt'],
    ]);
  });

  it('a stack’s cell takes the members it stands for outside the page, as the library’s tile does', async () => {
    // g is the stack's too, but sits in the page's row as its own card: it stays (review fix).
    const { organize } = mount('apt');
    let label: (string | null)[] = [];
    let heard = '';
    await drag('e', [[100, 60]], {
      atStop: () => {
        label = lit();
        heard = said();
      },
    });
    expect(label).toEqual(['Move to Sink']);
    expect(heard).toBe(t('page.drag.overMove', { count: 2, name: 'Sink' }));
    expect(organize.setMembership.mock.calls).toEqual([
      [true, ['e', 'f'], 'sink'],
      [false, ['e', 'f'], 'apt'],
    ]);
  });

  it('drops nothing over Home, the page’s own row, a covered row or a row behind a modal', async () => {
    for (const y of [20, 140, 180, 220]) {
      const { organize, notify, run } = mount('org');
      let seen: (string | null)[] = ['?'];
      await drag('a', [[100, y]], { atStop: () => (seen = lit()) });
      expect(seen).toEqual([]);
      expect(organize.setMembership).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
      // dnd-kit's rect says the page row is there too, but the page is not on top: no write.
      expect(run).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('still drops into the page row when the page is on top', async () => {
    const { organize, run } = mount('org');
    await drag('a', [[600, 400]]);
    expect(organize.setMembership).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('lets the row go and writes nothing on Escape mid-hover', async () => {
    const { organize, notify, run } = mount('org');
    const at = await drag('a', [[100, 60]], { release: false });
    expect(lit()).toEqual(['Add to Sink']);
    await act(async () => {
      // dnd-kit's pointer sensor listens for it on the document.
      fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    });
    expect(lit()).toEqual([]);
    await act(async () => {
      fireEvent.pointerUp(document, { ...mouse, clientX: at.x, clientY: at.y });
    });
    await frames();
    expect(organize.setMembership).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('drops on a release before the next frame has lit the row', async () => {
    const { organize } = mount('org');
    let seen: (string | null)[] = ['?'];
    await drag('a', [[100, 60]], { quick: true, atStop: () => (seen = lit()) });
    // Not lit yet (no frame ran), yet the release read what was under the pointer.
    expect(seen).toEqual([]);
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['a'], 'sink');
  });
});

describe('outsideDropMode', () => {
  const index = app().value.library.index;
  it('moves the page’s own items into a collection below it, adds anywhere else', () => {
    expect(outsideDropMode(index, 'apt', 'bath', ['b'])).toBe('move');
    expect(outsideDropMode(index, 'apt', 'sink', ['b', 'd'])).toBe('move');
    // Only items from a child's section: they are not the page's to move out.
    expect(outsideDropMode(index, 'apt', 'sink', ['d'])).toBe('add');
    // A sibling's row, an ancestor's, the page's own.
    expect(outsideDropMode(index, 'org', 'bath', ['a'])).toBe('add');
    expect(outsideDropMode(index, 'org', 'apt', ['a'])).toBe('add');
    expect(outsideDropMode(index, 'apt', 'apt', ['b'])).toBe('add');
  });
});
