// @vitest-environment jsdom
// vitest:stack_ui (WP-10.24, 07 §4.6, R-26): a card that dragged cards hover for 500 ms says
// "Create stack" (or "Add to stack") and a drop then stacks them; a drop before that stacks nothing.
// The stack tile shows a count pill and its name or "Stack of N", opens its sheet on a plain click
// or Return, and selects every member on ⌘-click. The sheet renames on blur, unstacks, deletes
// with a confirmation, and says when the stack is gone.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { StackIndex } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '../ui-state';
import { ITEMS_MIME, setActiveDrag } from '../drag/payload';
import { useStackDropTarget } from '../drag/useStackDropTarget';
import { StackCard, stackCardHeight } from './StackCard';
import { StackSheet } from './StackSheet';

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
  // "Remove from stack" takes a member out with Undo (round 2; vitest:stack_drag_out).
  takeOut: vi.fn(async (): Promise<unknown> => ({ stackId: 's1', taken: [], dissolved: null })),
  putBack: vi.fn(async () => 's1'),
};
vi.mock('@/data/stacks', async (orig) => ({
  ...(await orig<typeof import('@/data/stacks')>()),
  useStacker: () => stacker,
}));
const go = vi.fn();
vi.mock('./navigate', () => ({ routeTo: (patch: unknown) => go(patch) }));
vi.mock('../Card', () => ({
  Card: ({
    item,
    onActivate,
    onPointer,
  }: {
    item: Row;
    onActivate?(e: unknown, i: Row): void;
    onPointer(e: unknown, i: Row): void;
  }) => (
    <div
      data-item={item.id}
      tabIndex={-1}
      onMouseDown={(e) => onPointer(e, item)}
      onClick={(e) => onActivate?.(e, item)}
    >
      {item.title as string}
    </div>
  ),
  CatalogFace: () => null,
  cardKind: () => 'image',
  cardHeight: () => 120,
}));

class Transfer {
  data = new Map<string, string>();
  dropEffect = 'none';
  get types() {
    return [...this.data.keys()];
  }
  setData(k: string, v: string) {
    this.data.set(k, v);
  }
  getData(k: string) {
    return this.data.get(k) ?? '';
  }
}

const rows: Row[] = [
  { id: 'a', type: 'image', title: 'Lamp', stack_id: 's1', stack_key: 'V' },
  { id: 'b', type: 'image', title: 'Chair', stack_id: 's1', stack_key: 'k' },
  { id: 'c', type: 'image', title: 'Rug', stack_id: 's1', stack_key: 't' },
  { id: 'd', type: 'image', title: 'Vase' },
];

function app(stacks: Row[] = [{ id: 's1', origin: 'manual', name: null }]) {
  const notify = vi.fn();
  const value = {
    account: {},
    notify,
    library: {
      assets: new Map(),
      index: { byId: new Map(rows.map((r) => [r.id, r])) },
      stacks: new StackIndex(stacks, rows),
    },
  } as unknown as AppState;
  return { value, notify };
}

const confirm = vi.fn(async () => true);
function wrap(value: AppState, children: ReactNode) {
  return render(
    <AppContext.Provider value={value}>
      <UiContext.Provider value={{ confirm } as unknown as UiState}>
        <TipProvider>{children}</TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
}

beforeEach(() => {
  for (const f of Object.values(stacker)) f.mockClear();
  go.mockClear();
  confirm.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setActiveDrag(null);
});

function Target({ item }: { item: Row }) {
  const { props, label } = useStackDropTarget(item);
  return (
    <div data-testid="target" {...props}>
      {label}
    </div>
  );
}

describe('dropping cards onto a card', () => {
  it('arms after a 500 ms hold and creates a stack with the card first', async () => {
    vi.useFakeTimers();
    const { value, notify } = app();
    wrap(value, <Target item={rows[3]} />);
    const el = screen.getByTestId('target');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['b'] }));
    setActiveDrag({ ids: ['b'] });
    fireEvent.dragEnter(el, { dataTransfer: dt });
    expect(el.dataset.stackDrop).toBe('hover');
    act(() => vi.advanceTimersByTime(499));
    expect(el.dataset.stackDrop).toBe('hover');
    act(() => vi.advanceTimersByTime(1));
    expect(el.dataset.stackDrop).toBe('armed');
    expect(el.textContent).toBe('Create stack');
    expect(el.getAttribute('data-stack-label')).toBe('Create stack');
    await act(async () => {
      fireEvent.drop(el, { dataTransfer: dt });
    });
    expect(stacker.create).toHaveBeenCalledWith(['d', 'b']);
    expect(notify.mock.calls[0][0]).toBe('Stacked 2 items');
    expect(el.dataset.stackDrop).toBeUndefined();
  });

  it('stacks nothing on a drop before the hold, and says Add to stack on a stacked card', async () => {
    vi.useFakeTimers();
    const { value } = app();
    wrap(value, <Target item={rows[0]} />);
    const el = screen.getByTestId('target');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['d'] }));
    setActiveDrag({ ids: ['d'] });
    fireEvent.dragEnter(el, { dataTransfer: dt });
    await act(async () => {
      fireEvent.drop(el, { dataTransfer: dt });
    });
    expect(stacker.create).not.toHaveBeenCalled();
    expect(stacker.add).not.toHaveBeenCalled();
    fireEvent.dragEnter(el, { dataTransfer: dt });
    act(() => vi.advanceTimersByTime(500));
    expect(el.textContent).toBe('Add to stack');
    await act(async () => {
      fireEvent.drop(el, { dataTransfer: dt });
    });
    expect(stacker.add).toHaveBeenCalledWith('s1', ['d']);
  });

  it('is no target for the dragged card itself', () => {
    vi.useFakeTimers();
    const { value } = app();
    wrap(value, <Target item={rows[3]} />);
    const el = screen.getByTestId('target');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['d'] }));
    setActiveDrag({ ids: ['d'] });
    fireEvent.dragEnter(el, { dataTransfer: dt });
    act(() => vi.advanceTimersByTime(600));
    expect(el.dataset.stackDrop).toBeUndefined();
  });
});

describe('the stack tile', () => {
  const members = () => new StackIndex([{ id: 's1', origin: 'manual' }], rows).members('s1');

  it('shows a count and "Stack of N", and its height adds the prints and the name', () => {
    const { value } = app();
    wrap(
      value,
      <StackCard
        stack={{ id: 's1', origin: 'manual', name: null }}
        members={members()}
        width={240}
        height={stackCardHeight(200)}
        selection={new Set()}
        onPointer={() => {}}
      />,
    );
    expect(stackCardHeight(200)).toBe(236);
    expect(stackCardHeight(200, { names: false })).toBe(208);
    expect(document.querySelector('.stack-count')?.textContent).toBe('3');
    expect(screen.getByText('Stack of 3')).toBeTruthy();
    expect(document.querySelectorAll('.stack-print')).toHaveLength(2);
  });

  it('opens its sheet on a click or Return, and selects every member on ⌘-click', () => {
    const { value } = app();
    const onPointer = vi.fn();
    const onActivate = vi.fn();
    wrap(
      value,
      <StackCard
        stack={{ id: 's1', origin: 'post', source_url: 'https://x.com/nasa/status/1' }}
        members={members()}
        width={240}
        height={236}
        selection={new Set()}
        onPointer={onPointer}
        onActivate={onActivate}
      />,
    );
    expect(screen.getByText('@nasa')).toBeTruthy();
    expect(screen.getByText('3 items')).toBeTruthy();
    const top = document.querySelector('[data-item="a"]')!;
    fireEvent.click(top);
    expect(go).toHaveBeenCalledWith({ stack: 's1', item: null });
    fireEvent.keyDown(top, { key: 'Enter' });
    expect(go).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(top, { metaKey: true, button: 0 });
    expect(onPointer.mock.calls.map((c) => c[1].id)).toEqual(['a', 'b', 'c']);
    fireEvent.click(top, { metaKey: true });
    expect(onActivate.mock.calls.map((c) => c[1].id)).toEqual(['a', 'b', 'c']);
    expect(go).toHaveBeenCalledTimes(2);
  });

  it('Return or Space on a control inside the tile presses that control, not the stack', () => {
    // Round 2 review, the same mistake as the sheet's: the tile's key handler took every Return
    // that bubbled up from its card's hover bar (Favorite, Add to collection, More) and opened
    // the stack, cancelling the button's press.
    const { value } = app();
    wrap(
      value,
      <StackCard
        stack={{ id: 's1', origin: 'manual', name: null }}
        members={members()}
        width={240}
        height={236}
        selection={new Set()}
        onPointer={() => {}}
      />,
    );
    const top = document.querySelector('[data-item="a"]')!;
    const favorite = document.createElement('button');
    top.append(favorite);
    expect(fireEvent.keyDown(favorite, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(favorite, { key: ' ' })).toBe(true);
    expect(go).not.toHaveBeenCalled();
    // On the card itself Return still opens the stack.
    expect(fireEvent.keyDown(top, { key: 'Enter' })).toBe(false);
    expect(go).toHaveBeenCalledWith({ stack: 's1', item: null });
  });

  it('⌘-click with some members selected adds the rest, and with all of them takes them off', () => {
    const { value } = app();
    const onPointer = vi.fn();
    const tile = (selection: Set<string>) => (
      <StackCard
        stack={{ id: 's1', origin: 'manual', name: 'Lamps' }}
        members={members()}
        width={240}
        height={236}
        selection={selection}
        onPointer={onPointer}
      />
    );
    const first = wrap(value, tile(new Set(['a'])));
    const top = () => document.querySelector('[data-item="a"]')!;
    fireEvent.mouseDown(top(), { metaKey: true, button: 0 });
    expect(onPointer.mock.calls.map((c) => c[1].id)).toEqual(['b', 'c']);
    onPointer.mockClear();
    first.unmount();
    wrap(value, tile(new Set(['a', 'b', 'c'])));
    fireEvent.mouseDown(top(), { metaKey: true, button: 0 });
    expect(onPointer.mock.calls.map((c) => c[1].id)).toEqual(['a', 'b', 'c']);
  });
});

describe('the stack sheet', () => {
  it('renames on blur, unstacks and deletes with a confirmation', async () => {
    const { value } = app([{ id: 's1', origin: 'manual', name: 'Lamps' }]);
    const onClose = vi.fn();
    wrap(value, <StackSheet stackId="s1" onClose={onClose} />);
    const name = screen.getByLabelText('Stack name') as HTMLInputElement;
    expect(name.value).toBe('Lamps');
    expect(screen.getByText('3 items')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'Brass lamps' } });
    fireEvent.blur(name);
    expect(stacker.rename).toHaveBeenCalledWith('s1', 'Brass lamps');
    await act(async () => {
      fireEvent.click(screen.getByText('Delete stack and items…'));
    });
    expect(confirm).toHaveBeenCalled();
    expect(stacker.deleteWithItems).toHaveBeenCalledWith('s1');
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByText('Unstack'));
    });
    expect(stacker.unstack).toHaveBeenCalledWith('s1');
  });

  it('Unstack of a post stack, undone, makes a post stack again: its handle, not a fixed name', async () => {
    const url = 'https://x.com/lumen/status/123';
    const { value, notify } = app([{ id: 's1', origin: 'post', source_url: url, name: null }]);
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByText('Unstack'));
    });
    const [, opts] = notify.mock.calls.at(-1)!;
    await act(async () => {
      opts.action.run();
      await new Promise((r) => setTimeout(r, 20));
    });
    // In stack order (V, k, t), with the post's origin and link (round 2 review).
    expect(stacker.create).toHaveBeenCalledWith(['a', 'b', 'c'], {
      name: null,
      origin: 'post',
      sourceUrl: url,
    });
  });

  it('Return on a control inside a member presses that control; on the member it opens it', () => {
    // Round 2 review: Return on the corner "Remove from stack" opened the item instead (the
    // member's key handler took every Return that bubbled up to it, and cancelled the press).
    const { value } = app();
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    const remove = screen.getAllByLabelText('Remove from stack')[0];
    // Not cancelled: the browser goes on to press the button (a click), as for any button.
    expect(fireEvent.keyDown(remove, { key: 'Enter' })).toBe(true);
    expect(go).not.toHaveBeenCalled();
    const member = screen.getAllByRole('listitem')[0];
    expect(fireEvent.keyDown(member, { key: 'Enter' })).toBe(false);
    expect(go).toHaveBeenCalledWith({ item: 'a' });
  });

  it('moves the focused member with Alt and an arrow key, and removes one from its corner', async () => {
    const { value } = app();
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((i) => i.dataset.member)).toEqual(['a', 'b', 'c']);
    fireEvent.keyDown(items[0], { key: 'ArrowRight', altKey: true });
    // The move names the member it goes before, not an index (AU-2).
    expect(stacker.move).toHaveBeenCalledWith('s1', 'a', 'c');
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Remove from stack')[0]);
    });
    // The first corner is b's now: a moved after it.
    expect(stacker.takeOut).toHaveBeenCalledWith('s1', ['b']);
  });

  it('with a cover on top, Alt+← names the neighbour in the order shown, and ⌘Z undoes', async () => {
    const { value } = app([{ id: 's1', origin: 'manual', name: null, cover_item_id: 'c' }]);
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((i) => i.dataset.member)).toEqual(['c', 'a', 'b']);
    const undo = { keys: { b: 'k' } };
    stacker.move.mockResolvedValueOnce(undo);
    await act(async () => {
      fireEvent.keyDown(items[2], { key: 'ArrowLeft', altKey: true });
    });
    expect(stacker.move).toHaveBeenCalledWith('s1', 'b', 'a');
    await act(async () => {
      fireEvent.keyDown(items[2], { key: 'z', metaKey: true });
    });
    expect(stacker.restore).toHaveBeenCalledWith('s1', undo);
  });

  it('leaves ⌘Z to the name field and to a dialog opened over the sheet', async () => {
    const { value } = app([{ id: 's1', origin: 'manual', name: null, cover_item_id: 'c' }]);
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    stacker.move.mockResolvedValueOnce({ keys: {} });
    const items = screen.getAllByRole('listitem');
    await act(async () => {
      fireEvent.keyDown(items[2], { key: 'ArrowLeft', altKey: true });
    });
    fireEvent.keyDown(screen.getByLabelText('Stack name'), { key: 'z', metaKey: true });
    expect(stacker.restore).not.toHaveBeenCalled();
    // Promote opens its name dialog in a portal over the sheet.
    await act(async () => {
      fireEvent.click(screen.getByText('Promote to collection'));
    });
    const over = screen
      .getAllByRole('dialog')
      .find((d) => !d.hasAttribute('data-stack-sheet') && !d.querySelector('[data-stack-sheet]'))!;
    fireEvent.keyDown(over, { key: 'z', metaKey: true });
    expect(stacker.restore).not.toHaveBeenCalled();
  });

  it('says when the stack is gone', () => {
    const { value } = app([{ id: 's1', origin: 'manual', deleted_at: '2026-11-08T00:00:00Z' }]);
    wrap(value, <StackSheet stackId="s1" onClose={() => {}} />);
    expect(screen.getByText(t('stack.gone'))).toBeTruthy();
  });
});
