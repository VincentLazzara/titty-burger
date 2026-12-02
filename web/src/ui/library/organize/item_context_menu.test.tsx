// @vitest-environment jsdom
// vitest:page_items (WP-10.15, ADR-0013 §3): the cards' context menu opens on a card only where
// the view says so. On a collection page a long press on the page's own text (a touch screen) is
// the browser's (select, paste), not the cards' menu, even while cards are selected.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryApp } from '@/test/library_app';
import { AppContext, type AppState, type NotifyOptions } from '@/ui/app/context';
import { libraryUndo } from '../undo';
import { UiContext, type UiState } from '../ui-state';
import { ItemContextMenu } from './ItemContextMenu';
import { PinsContext } from './pins';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(only?: string, pins = false) {
  const organize = {
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
  };
  const app = {
    organize,
    notify: vi.fn(),
    library: { index: { collections: [] } },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <PinsContext.Provider value={pins}>
          <ItemContextMenu selectedIds={['i1', 'i2']} trash={false} only={only}>
            <div>
              <div data-item="i1">Brass lamp</div>
              <p>Some page text</p>
            </div>
          </ItemContextMenu>
        </PinsContext.Provider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return { organize, notify: app.notify as ReturnType<typeof vi.fn> };
}

/** A long press of a finger: down, then held past Radix's 700 ms. */
function longPress(el: Element) {
  fireEvent.pointerDown(el, { pointerType: 'touch', button: 0, clientX: 5, clientY: 5 });
  act(() => {
    vi.advanceTimersByTime(800);
  });
}

describe('the cards’ context menu', () => {
  it('opens on a long press of a card', () => {
    setup('[data-item]');
    longPress(screen.getByText('Brass lamp'));
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('leaves a long press on the page’s text to the browser while cards are selected', () => {
    setup('[data-item]');
    longPress(screen.getByText('Some page text'));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerUp(screen.getByText('Some page text'), { pointerType: 'touch' });
    // A card still opens it afterwards.
    longPress(screen.getByText('Brass lamp'));
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('leaves a right-click on the page’s text to the browser where it comes after pointerup', () => {
    // Windows sends contextmenu after the button is up: the press is over by then.
    setup('[data-item]');
    const text = screen.getByText('Some page text');
    fireEvent.pointerDown(text, { pointerType: 'mouse', button: 2 });
    fireEvent.pointerUp(text, { pointerType: 'mouse', button: 2 });
    const event = fireEvent.contextMenu(text);
    expect(screen.queryByRole('menu')).toBeNull();
    // The browser's own menu is not held back.
    expect(event).toBe(true);
    const card = screen.getByText('Brass lamp');
    fireEvent.pointerDown(card, { pointerType: 'mouse', button: 2 });
    fireEvent.pointerUp(card, { pointerType: 'mouse', button: 2 });
    fireEvent.contextMenu(card);
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('offers Pin on a collection page only (WP-10.37)', () => {
    setup();
    longPress(screen.getByText('Brass lamp'));
    expect(screen.queryByRole('menuitem', { name: /^Pin/ })).toBeNull();
    cleanup();
    setup(undefined, true);
    longPress(screen.getByText('Brass lamp'));
    expect(screen.queryByRole('menuitem', { name: /^Pin/ })).not.toBeNull();
  });

  it('moves to the Trash with Undo (WP-10.37)', async () => {
    const { organize, notify } = setup();
    longPress(screen.getByText('Brass lamp'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Move to Trash/ }));
    });
    expect(organize.moveToTrash).toHaveBeenCalledWith(['i1', 'i2']);
    const [message, opts] = notify.mock.calls[0] as [
      string,
      { action: { label: string; run(): void } },
    ];
    expect(message).toBe('Moved 2 items to Trash');
    expect(opts.action.label).toBe('Undo');
    await act(async () => opts.action.run());
    expect(organize.restoreFromTrash).toHaveBeenCalledWith(['i1', 'i2']);
  });

  it('opens anywhere in a view that does not limit it (the library grid)', () => {
    setup();
    longPress(screen.getByText('Some page text'));
    expect(screen.queryByRole('menu')).not.toBeNull();
  });
});

// Round 2 review (2026-12-01): Archive, Favorite, Pin, Add to collection and Remove from stack
// were on no undo stack, so ⌘Z right after them undid an older, unrelated step, and Create stack
// undid without checking its cards. Each is one step now, as F, E and P are: ⌘Z undoes it, ⇧⌘Z
// redoes it, and neither runs once the rows changed since. Real Organizer and Stacker on an offline
// account; real timers, for its IndexedDB.
describe('the menu’s actions on ⌘Z', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    libraryUndo.reader = null;
    libraryUndo.clear();
  });

  async function real({ stacked = false } = {}) {
    const lib = await libraryApp({
      items: ['i1', 'i2', 'i3', 'i4'],
      collections: { c1: 'Kitchen' },
    });
    const stack = stacked ? await lib.stacker.create(['i1', 'i2', 'i3', 'i4']) : null;
    const library = await lib.read();
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const app = {
      account: lib.account,
      organize: lib.organize,
      notify,
      library,
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
          <PinsContext.Provider value>
            <ItemContextMenu selectedIds={['i1', 'i2']} trash={false}>
              <div data-item="i1">Brass lamp</div>
            </ItemContextMenu>
          </PinsContext.Provider>
        </UiContext.Provider>
      </AppContext.Provider>,
    );
    libraryUndo.clear();
    libraryUndo.reader = lib.store;
    // An older, unrelated step: ⌘Z must not reach it.
    const older = vi.fn(() => Promise.resolve());
    libraryUndo.push({ undo: older });
    const push = vi.spyOn(libraryUndo, 'push');
    fireEvent.contextMenu(screen.getByText('Brass lamp'));
    const pushed = () => vi.waitFor(() => expect(push).toHaveBeenCalled());
    return { lib, notify, older, pushed, stack };
  }

  it('undoes Favorite, Pin and Archive, not an older step, and redoes them', async () => {
    const cases: [RegExp, (r: Row) => boolean][] = [
      [/^Favorite/, (r) => r.favorite === true],
      [/^Pin/, (r) => r.pin_key != null],
      [/^Archive/, (r) => r.archived === true],
    ];
    for (const [name, on] of cases) {
      const { lib, older, pushed } = await real();
      fireEvent.click(screen.getByRole('menuitem', { name }));
      await pushed();
      expect(on(await lib.row('i1')) && on(await lib.row('i2'))).toBe(true);
      expect(await libraryUndo.undo()).toBe(true);
      expect(on(await lib.row('i1')) || on(await lib.row('i2'))).toBe(false);
      expect(older).not.toHaveBeenCalled();
      expect(await libraryUndo.redo()).toBe(true);
      expect(on(await lib.row('i2'))).toBe(true);
      cleanup();
      vi.restoreAllMocks();
    }
  });

  it('undoes Add to collection and Remove from stack, not an older step', async () => {
    const add = await real();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Add to collection' }), {
      key: 'ArrowRight',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Kitchen' }));
    await add.pushed();
    expect(await add.lib.collectionsOf('i1')).toEqual(['c1']);
    expect(await libraryUndo.undo()).toBe(true);
    expect(await add.lib.collectionsOf('i1')).toEqual([]);
    expect(await add.lib.collectionsOf('i2')).toEqual([]);
    expect(add.older).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();

    const out = await real({ stacked: true });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Remove from/ }));
    await out.pushed();
    expect(await out.lib.stackOf('i1')).toBeNull();
    expect(await libraryUndo.undo()).toBe(true);
    expect(await out.lib.stackOf('i1')).toBe(out.stack);
    expect(await out.lib.stackOf('i2')).toBe(out.stack);
    expect(out.older).not.toHaveBeenCalled();
    expect(await libraryUndo.redo()).toBe(true);
    expect(await out.lib.stackOf('i2')).toBeNull();
  });

  it('takes back Create stack in its toast’s place, but not once its cards changed', async () => {
    const { lib, notify, pushed } = await real();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Create stack/ }));
    await pushed();
    const s = await lib.stackOf('i1');
    expect(s).not.toBeNull();
    const key = (notify.mock.lastCall![1] as NotifyOptions).key;
    // Taken out of it on another device, and another card put in.
    await lib.stacker.add(s!, ['i3']);
    await lib.stacker.takeOut(s!, ['i2']);
    expect(await libraryUndo.undo()).toBe(false);
    expect(await lib.stackOf('i1')).toBe(s);
    expect(await lib.stackOf('i3')).toBe(s);
    expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', { key });
  });

  it('leaves an Archive changed since on another device, and says so in its toast’s place', async () => {
    const { lib, notify, older, pushed } = await real();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Archive/ }));
    await pushed();
    const [message, opts] = notify.mock.lastCall!;
    expect(message).toBe('Archived 2 items');
    const key = (opts as NotifyOptions).key;
    // Unarchived on another device.
    await lib.account.write('items', 'i2', { archived: false });
    expect(await libraryUndo.undo()).toBe(false);
    expect((await lib.row('i1')).archived).toBe(true);
    expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', { key });
    expect(older).not.toHaveBeenCalled();
  });
});
