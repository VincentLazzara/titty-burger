// @vitest-environment jsdom
// vitest:stack_drop_undo (round 2 review, 2026-12-01): cards dropped on a card stack as one step
// of the library's undo. ⌘Z (and the toast's Undo) takes out only the cards the drop added, and
// its toast says so in the action's place; ⇧⌘Z adds them again. A step whose cards changed since
// (moved to another stack, taken out on another device) is left alone, and the toast says so. A
// native HTML5 drop can't be performed in headless Firefox, so this unit test of the hook's drop
// (jsdom's drag events, the real Stacker on an offline account) is its only cover.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryApp } from '@/test/library_app';
import { AppContext, type AppState } from '@/ui/app/context';
import { libraryUndo } from '../undo';
import { ITEMS_MIME, setActiveDrag } from './payload';
import { STACK_HOLD_MS, useStackDropTarget } from './useStackDropTarget';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setActiveDrag(null);
  libraryUndo.reader = null;
  libraryUndo.clear();
});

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

function Target({ item }: { item: Row }) {
  const { props } = useStackDropTarget(item);
  return <div data-testid="target" {...props} />;
}

type Lib = Awaited<ReturnType<typeof libraryApp>>;
type Notify = ReturnType<typeof vi.fn<(m: string, o?: unknown) => void>>;

/** Drags `ids` over card `onto`, holds it there until it arms, and drops them. */
async function drop(lib: Lib, notify: Notify, onto: string, ids: string[]) {
  const library = await lib.read();
  const app = { account: lib.account, library, notify } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <Target item={library.index.byId.get(onto)!} />
    </AppContext.Provider>,
  );
  const el = screen.getByTestId('target');
  const dt = new Transfer();
  dt.setData(ITEMS_MIME, JSON.stringify({ ids }));
  setActiveDrag({ ids });
  // Only the hold's timer is faked: the store's IndexedDB keeps its own.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.dragEnter(el, { dataTransfer: dt });
  act(() => vi.advanceTimersByTime(STACK_HOLD_MS));
  vi.useRealTimers();
  expect(el.dataset.stackDrop).toBe('armed');
  const before = notify.mock.calls.length;
  fireEvent.drop(el, { dataTransfer: dt });
  await vi.waitFor(() => expect(notify.mock.calls.length).toBeGreaterThan(before));
  cleanup();
}

describe('a drop on a card, on ⌘Z', () => {
  it('takes out only the cards it added to the stack, in its toast’s place; ⇧⌘Z adds them again', async () => {
    const lib = await libraryApp({ items: ['a', 'b', 'd'] });
    const s1 = await lib.stacker.create(['a', 'b']);
    const notify: Notify = vi.fn();
    // B is in the stack already: the drop adds D alone.
    await drop(lib, notify, 'a', ['d', 'b']);
    expect(await lib.stackOf('d')).toBe(s1);
    expect(notify).toHaveBeenLastCalledWith(
      'Added 1 item to the stack',
      expect.objectContaining({ key: `stack:${s1}` }),
    );
    libraryUndo.reader = lib.store;
    expect(await libraryUndo.undo()).toBe(true);
    expect(await lib.stackOf('d')).toBeNull();
    expect(await lib.stackOf('a')).toBe(s1);
    expect(await lib.stackOf('b')).toBe(s1);
    expect(notify).toHaveBeenLastCalledWith('Undone: Added 1 item to the stack', {
      key: `stack:${s1}`,
    });
    expect(await libraryUndo.redo()).toBe(true);
    expect(await lib.stackOf('d')).toBe(s1);
  });

  it('leaves a card moved to another stack since where it is, and says so', async () => {
    const lib = await libraryApp({ items: ['a', 'b', 'd', 'e'] });
    const s1 = await lib.stacker.create(['a', 'b']);
    const notify: Notify = vi.fn();
    await drop(lib, notify, 'a', ['d']);
    // Stacked with E on another device.
    const s2 = await lib.stacker.create(['e', 'd']);
    libraryUndo.reader = lib.store;
    expect(await libraryUndo.undo()).toBe(false);
    expect(await lib.stackOf('d')).toBe(s2);
    expect(await lib.stackOf('e')).toBe(s2);
    expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', {
      key: `stack:${s1}`,
    });
  });

  it('takes apart a stack it made, in its toast’s place; not once its cards changed', async () => {
    const lib = await libraryApp({ items: ['c', 'd', 'e'] });
    const notify: Notify = vi.fn();
    await drop(lib, notify, 'c', ['d']);
    const s = await lib.stackOf('c');
    expect(s).not.toBeNull();
    expect(await lib.stackOf('d')).toBe(s);
    expect(notify).toHaveBeenLastCalledWith(
      'Stacked 2 items',
      expect.objectContaining({ key: `stack:${s}` }),
    );
    libraryUndo.reader = lib.store;
    expect(await libraryUndo.undo()).toBe(true);
    expect(await lib.stackOf('c')).toBeNull();
    expect(await lib.stackOf('d')).toBeNull();
    expect(notify).toHaveBeenLastCalledWith('Undone: Stacked 2 items', { key: `stack:${s}` });

    // Made again; then on another device D is taken out and E put in.
    await drop(lib, notify, 'c', ['d']);
    const s2 = (await lib.stackOf('c'))!;
    await lib.stacker.add(s2, ['e']);
    await lib.stacker.takeOut(s2, ['d']);
    expect(await libraryUndo.undo()).toBe(false);
    expect(await lib.stackOf('c')).toBe(s2);
    expect(await lib.stackOf('e')).toBe(s2);
    expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', {
      key: `stack:${s2}`,
    });
  });
});
