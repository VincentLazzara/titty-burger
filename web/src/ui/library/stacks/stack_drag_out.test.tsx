// @vitest-environment jsdom
// vitest:stack_drag_out (round 2, 2026-11-29: "a stack sheet's members can't be dragged out of the
// stack"): a member dragged past the sheet's edge leaves the stack. The sheet and its scrim step
// aside (they stop taking the pointer), the member waits beside the pointer as a small token, and
// the drop targets behind the sheet (the pointer-drag registry, pointerTargets.ts) light as they do
// for a page card: a sidebar row says "Add to Sink". Letting go there takes the member out of the
// stack and adds it to Sink, with one Undo for both (the toast's and ⌘Z in the sheet); letting go
// over anything else outside the sheet only takes it out. Escape while outside puts it back and
// writes nothing. Inside the sheet the drag still reorders (e2e:web_stack_cover).
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { StackIndex, type StackTakeUndo } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { useCollectionDropTarget } from '../drag/useCollectionDropTarget';
import { libraryUndo } from '../undo';
import { UiContext, type UiState } from '../ui-state';
import { StackSheet } from './StackSheet';

const taken: StackTakeUndo = {
  stackId: 's1',
  taken: [{ id: 'b', key: 'k' }],
  dissolved: null,
};
const stacker = {
  create: vi.fn(async () => 'new-stack'),
  add: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
  rename: vi.fn(async () => undefined),
  unstack: vi.fn(async () => undefined),
  deleteWithItems: vi.fn(async () => undefined),
  move: vi.fn(async (): Promise<unknown> => ({ keys: {} })),
  restore: vi.fn(async () => undefined),
  setCover: vi.fn(async () => undefined),
  promote: vi.fn(async () => 'c1'),
  takeOut: vi.fn(async (): Promise<StackTakeUndo | null> => taken),
  putBack: vi.fn(async (): Promise<string | null> => 's1'),
};
vi.mock('@/data/stacks', async (orig) => ({
  ...(await orig<typeof import('@/data/stacks')>()),
  useStacker: () => stacker,
}));
vi.mock('./navigate', () => ({ routeTo: vi.fn() }));
vi.mock('@/ui/look/identity', () => ({
  useCollectionLook: (id: string | null) => (id ? { id, accent: '#2f6db8' } : null),
}));
vi.mock('../Card', () => ({
  Card: ({ item }: { item: Row }) => <div data-item={item.id}>{item.title as string}</div>,
  CatalogFace: () => null,
  cardKind: () => 'image',
  cardHeight: () => 120,
}));

const rows: Row[] = [
  { id: 'a', type: 'image', title: 'Lamp', stack_id: 's1', stack_key: 'V' },
  { id: 'b', type: 'image', title: 'Chair', stack_id: 's1', stack_key: 'k' },
  { id: 'c', type: 'image', title: 'Rug', stack_id: 's1', stack_key: 't' },
];

function app() {
  const organize = { setMembership: vi.fn(async () => undefined) };
  const notify = vi.fn();
  const value = {
    account: {},
    organize,
    notify,
    library: {
      assets: new Map(),
      index: {
        byId: new Map(rows.map((r) => [r.id, r])),
        collectionById: new Map([
          ['sink', { id: 'sink', name: 'Sink' }],
          ['bath', { id: 'bath', name: 'Bathroom' }],
        ]),
        memberships: new Map([['b', new Set(['bath'])]]),
        hierarchy: { isAncestor: () => false },
      },
      stacks: new StackIndex([{ id: 's1', origin: 'manual', name: 'Lamps' }], rows),
    },
  } as unknown as AppState;
  return { value, organize, notify };
}

/** A sidebar row, outside the sheet's portal: Radix's modal hides it (aria-hidden). */
function SidebarRow({ id }: { id: string }) {
  const { props, label } = useCollectionDropTarget(id);
  return (
    <li data-testid={`row-${id}`} {...props}>
      {label}
    </li>
  );
}

// Where things are on screen. The sheet spans x 300–1100, y 100–700 (its members from y 180);
// left of it are the sidebar rows (y 0–40 Sink, 40–80 Bathroom) and below them the grid.
const SHEET = new DOMRect(300, 100, 800, 600);
const AREA = new DOMRect(324, 180, 752, 400);
function layout() {
  const proto = HTMLElement.prototype;
  vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-stack-sheet')) return SHEET;
    if (this.classList.contains('stack-members')) return AREA;
    return new DOMRect(0, 0, 0, 0);
  });
  document.elementsFromPoint = ((x: number, y: number) => {
    const sheet = document.querySelector<HTMLElement>('[data-stack-sheet]');
    const token = [...document.querySelectorAll('[data-lifted]')];
    const aside = sheet?.hasAttribute('data-aside');
    const inSheet = x >= 300 && x <= 1100 && y >= 100 && y <= 700;
    // The sheet takes the pointer until it steps aside (pointer-events: none then).
    if (inSheet && sheet && !aside) return [...token, sheet, document.body];
    // Once it has, a target where the sheet's top left corner was (Sink's row, as a rail flyout
    // draws one there).
    if (inSheet && x < 360 && y < 140)
      return [...token, screen.getByTestId('row-sink'), document.body];
    if (x < 300 && y < 40) return [...token, screen.getByTestId('row-sink'), document.body];
    if (x < 300 && y < 80) return [...token, screen.getByTestId('row-bath'), document.body];
    return [...token, screen.getByTestId('grid'), document.body];
  }) as typeof document.elementsFromPoint;
}

function mount() {
  const { value, organize, notify } = app();
  const onClose = vi.fn();
  render(
    <AppContext.Provider value={value}>
      <UiContext.Provider value={{ confirm: vi.fn() } as unknown as UiState}>
        <TipProvider>
          <ul>
            <SidebarRow id="sink" />
            <SidebarRow id="bath" />
          </ul>
          <div data-testid="grid" />
          <StackSheet stackId="s1" onClose={onClose} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  layout();
  return { organize, notify, onClose };
}

const mouse = { isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1 };
const frames = () => act(() => new Promise<void>((r) => setTimeout(r, 40)));
const member = (id: string) =>
  document.querySelector<HTMLElement>(`[data-stack-sheet] [data-member="${id}"]`)!;

/** Presses on member `id` at (500, 300), moves in steps through each stop, rests on each. */
async function drag(
  id: string,
  stops: [number, number][],
  opts: { atStop?: (i: number) => void | Promise<void>; release?: boolean } = {},
) {
  let [x, y] = [500, 300];
  fireEvent.pointerDown(member(id), { ...mouse, clientX: x, clientY: y });
  for (const [i, [tx, ty]] of stops.entries()) {
    for (let s = 1; s <= 8; s++) {
      fireEvent.pointerMove(document, {
        ...mouse,
        clientX: x + ((tx - x) * s) / 8,
        clientY: y + ((ty - y) * s) / 8,
      });
      await frames();
    }
    [x, y] = [tx, ty];
    await opts.atStop?.(i);
  }
  if (opts.release === false) return;
  await act(async () => {
    fireEvent.pointerUp(document, { ...mouse, clientX: x, clientY: y });
  });
  await frames();
}

const lit = () =>
  [...document.querySelectorAll('[data-drop-over]')].map((e) => e.getAttribute('data-drop-label'));
const sheet = () => document.querySelector<HTMLElement>('[data-stack-sheet]')!;

beforeEach(() => {
  for (const f of Object.values(stacker)) f.mockClear();
  libraryUndo.clear();
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-stack-out');
});

describe('a member dragged out of the stack sheet', () => {
  it('steps the sheet aside past its edge and lights the sidebar row behind it', async () => {
    mount();
    // The sidebar is behind the modal (Radix hid it), and the sheet is on top.
    expect(screen.getByTestId('row-sink').closest('[aria-hidden="true"]')).not.toBeNull();
    const seen: { aside: boolean; lit: (string | null)[]; token: boolean }[] = [];
    await drag(
      'b',
      [
        [700, 300],
        [150, 20],
      ],
      {
        release: false,
        atStop: () =>
          void seen.push({
            aside: sheet().hasAttribute('data-aside'),
            lit: lit(),
            token: document.querySelector('[data-lifted][data-aside]') !== null,
          }),
      },
    );
    // Inside the sheet it reorders as before; past its edge the sheet steps aside, the member
    // waits as a token beside the pointer, and Sink lights.
    expect(seen[0]).toEqual({ aside: false, lit: [], token: false });
    expect(seen[1]).toEqual({ aside: true, lit: ['Add to Sink'], token: true });
    expect(document.documentElement.hasAttribute('data-stack-out')).toBe(true);
    // Escape puts it back: nothing lit, nothing written, the sheet is back.
    await act(async () => {
      fireEvent.keyDown(sheet(), { key: 'Escape' });
    });
    await frames();
    expect(lit()).toEqual([]);
    expect(sheet().hasAttribute('data-aside')).toBe(false);
    expect(document.documentElement.hasAttribute('data-stack-out')).toBe(false);
    await act(async () => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 150, clientY: 20 });
    });
    expect(stacker.takeOut).not.toHaveBeenCalled();
    expect(stacker.move).not.toHaveBeenCalled();
  });

  it('comes back into the reorder when the pointer comes back over the sheet', async () => {
    mount();
    const seen: { aside: boolean; lit: (string | null)[] }[] = [];
    await drag(
      'b',
      [
        [700, 300],
        [150, 20],
        [700, 300],
      ],
      { atStop: () => void seen.push({ aside: sheet().hasAttribute('data-aside'), lit: lit() }) },
    );
    // Out past the edge, then back over the sheet: it is a reorder again (round 2 review: once out
    // it stayed out, and any release took it out of the stack).
    expect(seen).toEqual([
      { aside: false, lit: [] },
      { aside: true, lit: ['Add to Sink'] },
      { aside: false, lit: [] },
    ]);
    expect(document.documentElement.hasAttribute('data-stack-out')).toBe(false);
    expect(stacker.takeOut).not.toHaveBeenCalled();
  });

  it('stays out over a target drawn where the sheet was (a rail flyout’s row)', async () => {
    const { organize } = mount();
    let seen: { aside: boolean; lit: (string | null)[] } | null = null;
    await drag(
      'b',
      [
        [150, 120],
        [330, 120],
      ],
      { atStop: () => void (seen = { aside: sheet().hasAttribute('data-aside'), lit: lit() }) },
    );
    // Inside the sheet's box, but on a target: still out, and the row takes it.
    expect(seen).toEqual({ aside: true, lit: ['Add to Sink'] });
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['b']);
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['b'], 'sink');
  });

  it('a few pixels past the edge is not out yet', async () => {
    mount();
    let aside: boolean | null = null;
    // The sheet's bottom edge is at y 700: 6 px past it.
    await drag('b', [[700, 706]], {
      release: false,
      atStop: () => void (aside = sheet().hasAttribute('data-aside')),
    });
    expect(aside).toBe(false);
    await act(async () => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 700, clientY: 706 });
    });
    expect(stacker.takeOut).not.toHaveBeenCalled();
  });

  it('a drop on the row takes it out of the stack and adds it there, with one Undo', async () => {
    const { organize, notify } = mount();
    await drag('b', [[150, 20]]);
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['b']);
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['b'], 'sink');
    expect(stacker.move).not.toHaveBeenCalled();
    expect(lit()).toEqual([]);
    expect(sheet().hasAttribute('data-aside')).toBe(false);
    const [message, opts] = notify.mock.calls.at(-1)!;
    expect(message).toBe(t('stack.outAdded', { count: 1, stack: 'Lamps', name: 'Sink' }));
    // The toast's Undo takes it out of Sink and puts it back in the stack.
    await act(async () => {
      opts.action.run();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(organize.setMembership).toHaveBeenLastCalledWith(false, ['b'], 'sink');
    expect(stacker.putBack).toHaveBeenCalledWith(taken);
  });

  it('⌘Z in the sheet undoes the drop out, as the toast does', async () => {
    const { organize } = mount();
    await drag('b', [[150, 20]]);
    await act(async () => {
      fireEvent.keyDown(sheet(), { key: 'z', metaKey: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(organize.setMembership).toHaveBeenLastCalledWith(false, ['b'], 'sink');
    expect(stacker.putBack).toHaveBeenCalledWith(taken);
  });

  it('⌘Z after the toast’s Undo undoes the step before it, not the one the toast took', async () => {
    const { notify } = mount();
    // A reorder first (⌥→ on a member), then a member out onto the grid.
    await act(async () => {
      fireEvent.keyDown(member('a'), { key: 'ArrowRight', altKey: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(stacker.move).toHaveBeenCalledTimes(1);
    await drag('c', [[200, 650]]);
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['c']);
    // The toast's Undo puts the member back: that step is done with.
    await act(async () => {
      notify.mock.calls.at(-1)![1].action.run();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(stacker.putBack).toHaveBeenCalledTimes(1);
    // The first ⌘Z undoes the reorder (before, it spent itself on the step the toast took).
    await act(async () => {
      fireEvent.keyDown(sheet(), { key: 'z', metaKey: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(stacker.restore).toHaveBeenCalledTimes(1);
    expect(stacker.putBack).toHaveBeenCalledTimes(1);
  });

  it('a drop on a collection it is in already only takes it out', async () => {
    const { organize, notify } = mount();
    await drag('b', [[150, 60]]);
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['b']);
    expect(organize.setMembership).not.toHaveBeenCalled();
    expect(notify.mock.calls.at(-1)![0]).toBe(
      t('stack.outAlready', { count: 1, stack: 'Lamps', name: 'Bathroom' }),
    );
  });

  it('a drop anywhere else outside the sheet takes it out of the stack, with Undo', async () => {
    const { organize, notify } = mount();
    await drag('c', [[200, 650]]);
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['c']);
    expect(organize.setMembership).not.toHaveBeenCalled();
    const [message, opts] = notify.mock.calls.at(-1)!;
    expect(message).toBe('Took 1 item out of Lamps');
    await act(async () => {
      opts.action.run();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(stacker.putBack).toHaveBeenCalled();
  });

  it('closes the sheet when the stack went (one member left)', async () => {
    stacker.takeOut.mockResolvedValueOnce({
      ...taken,
      dissolved: {
        name: 'Lamps',
        cover: null,
        origin: 'manual',
        sourceUrl: null,
        order: ['a', 'b'],
      },
    });
    const { onClose } = mount();
    await drag('b', [[200, 650]]);
    expect(onClose).toHaveBeenCalled();
  });

  it('when the stack went, the focus goes to the member left, not the page', async () => {
    // As the app does: the library reads the take-out before it is done (the stack has gone from
    // it while the member joins the collection), the sheet closes, and the grid shows the members
    // on their own (no tile). The e2e found the order shown empty by then (round 2 review).
    const { value } = app();
    const gone = {
      ...value,
      library: {
        ...value.library,
        stacks: new StackIndex(
          [],
          rows.map((r) => ({ ...r, stack_id: null })),
        ),
      },
    } as AppState;
    let readAgain: () => void = () => {};
    stacker.takeOut.mockImplementationOnce(async () => {
      act(() => readAgain());
      await new Promise((r) => setTimeout(r, 30));
      return {
        ...taken,
        dissolved: {
          name: 'Lamps',
          cover: null,
          origin: 'manual',
          sourceUrl: null,
          order: ['a', 'b'],
        },
      };
    });
    function Host() {
      const [open, setOpen] = useState(true);
      const [lib, setLib] = useState(value);
      readAgain = () => setLib(gone);
      return (
        <AppContext.Provider value={lib}>
          <UiContext.Provider value={{ confirm: vi.fn() } as unknown as UiState}>
            <TipProvider>
              <div data-testid="grid" />
              <div data-item="a" tabIndex={-1} data-testid="card-a" />
              {open && <StackSheet stackId="s1" onClose={() => setOpen(false)} />}
            </TipProvider>
          </UiContext.Provider>
        </AppContext.Provider>
      );
    }
    render(<Host />);
    layout();
    await drag('b', [[200, 650]]);
    await act(() => new Promise<void>((r) => setTimeout(r, 120)));
    await frames();
    expect(document.querySelector('[data-stack-sheet]')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('card-a'));
  });

  it('Remove from stack offers Undo too', async () => {
    const { notify } = mount();
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Remove from stack')[0]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['a']);
    const [message, opts] = notify.mock.calls.at(-1)!;
    expect(message).toBe('Took 1 item out of Lamps');
    expect(opts.action.label).toBe('Undo');
  });

  it('a press on a toast’s Undo is no press outside: the sheet stays open', async () => {
    const { onClose } = mount();
    // Radix listens for a press outside from the next tick on.
    await frames();
    // The app's toasts sit outside the sheet's portal, and take the pointer over the modal.
    const stack = document.createElement('div');
    stack.className = 'toast-stack';
    const undo = document.createElement('button');
    stack.append(undo);
    document.body.append(stack);
    // Radix dismisses a modal on the click that ends a press outside.
    const pressOn = (el: Element) =>
      act(async () => {
        fireEvent.pointerDown(el, { ...mouse });
        fireEvent.pointerUp(el, { ...mouse });
        fireEvent.click(el);
        await new Promise((r) => setTimeout(r, 10));
      });
    await pressOn(undo);
    expect(onClose).not.toHaveBeenCalled();
    // A press on anything else outside still closes it, as before.
    const other = document.createElement('div');
    document.body.append(other);
    await frames();
    await pressOn(other);
    expect(onClose).toHaveBeenCalled();
    stack.remove();
    other.remove();
  });
});
