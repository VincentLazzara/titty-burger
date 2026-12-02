// @vitest-environment jsdom
// vitest:batch_bar: the selection bar as the library's app dock. It stays a toolbar named with the
// count ("Selection, 2 of 5 items"; the grid's keys leave its buttons alone), shows "n of m
// selected", and keeps every action as a tile named by the action: Pin only on a collection page,
// Create stack from two, Trash and Delete now in the danger tone, Add to collection as a menu on
// its tile, and Clear. On a phone the less common actions go into "More actions" and the count
// takes its own line. Its tray wraps wherever its pane is narrower than it (a tablet too), the
// toasts clear its height as it is, and the Display pill behind it steps aside while it is up.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Row } from '@saver/extension/sync/merge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryApp } from '@/test/library_app';
import { AppContext, type AppState, type NotifyOptions } from '@/ui/app/context';
import { libraryUndo } from '../undo';
import { UiContext, type UiState } from '../ui-state';
import { BatchBar } from './BatchBar';
import { PinsContext } from './pins';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A phone-width window, for useNarrow. */
function phone() {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('max-width: 767px'),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

function setup({ trash = false, pins = false, ids = ['i1', 'i2'] } = {}) {
  const organize = {
    setFavorite: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
    setMembership: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    purge: vi.fn(() => Promise.resolve()),
    updateTags: vi.fn(() => Promise.resolve()),
  };
  const collections = [{ id: 'c1', name: 'Kitchen' }];
  const app = {
    account: {},
    organize,
    notify: vi.fn(),
    library: { index: { collections, byId: new Map(), memberships: new Map() } },
  } as unknown as AppState;
  const confirm = vi.fn(() => Promise.resolve(true));
  const onDone = vi.fn();
  render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ confirm } as unknown as UiState}>
        <PinsContext.Provider value={pins}>
          <BatchBar ids={ids} total={5} trash={trash} sidebar={248} onDone={onDone} />
        </PinsContext.Provider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return { organize, confirm, onDone };
}

const names = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('the selection bar', () => {
  it('is the app dock, a toolbar with the count and every action', () => {
    setup();
    const bar = screen.getByRole('toolbar', { name: 'Selection, 2 of 5 items' });
    expect(bar.classList.contains('dock-app')).toBe(true);
    expect(bar.closest('.batch-bar')).not.toBeNull();
    expect(bar.textContent).toContain('2 of 5 selected');
    expect(names()).toEqual([
      'Favorite',
      'Tag',
      'Add to collection',
      'Create stack',
      'Archive',
      'Move to Trash',
      'Clear the selection',
    ]);
    expect(screen.getByRole('button', { name: 'Move to Trash' }).getAttribute('data-tone')).toBe(
      'danger',
    );
    expect(screen.getAllByRole('button').some((b) => b.hasAttribute('title'))).toBe(false);
  });

  it('offers Pin on a collection page and no Create stack for one item', () => {
    setup({ pins: true, ids: ['i1'] });
    expect(names()).toContain('Pin');
    expect(names()).not.toContain('Create stack');
  });

  it('runs each tile’s action on the selection', async () => {
    const { organize, onDone } = setup({ pins: true });
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(organize.setFavorite).toHaveBeenCalledWith(true, ['i1', 'i2']);
    expect(organize.pin).toHaveBeenCalledWith(['i1', 'i2']);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(organize.setArchived).toHaveBeenCalledWith(true, ['i1', 'i2']);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Clear the selection' }));
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it('opens Add to collection as a menu on its tile', async () => {
    const { organize } = setup();
    const tile = screen.getByRole('button', { name: 'Add to collection' });
    fireEvent.keyDown(tile, { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: 'Kitchen' });
    expect(tile.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(item);
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['i1', 'i2'], 'c1');
  });

  it('opens the tag dialog from the T key’s event', async () => {
    setup();
    act(() => {
      document.dispatchEvent(new Event('saver:tag-selection'));
    });
    expect(await screen.findByRole('dialog')).not.toBeNull();
  });

  it('offers Restore and Delete now in Trash, asking before it deletes', async () => {
    const { organize, confirm, onDone } = setup({ trash: true });
    expect(names()).toEqual(['Restore', 'Delete now', 'Clear the selection']);
    const purge = screen.getByRole('button', { name: 'Delete now' });
    expect(purge.getAttribute('data-tone')).toBe('danger');
    fireEvent.click(purge);
    await waitFor(() => expect(organize.purge).toHaveBeenCalledWith(['i1', 'i2']));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('keeps its height for the toasts, which clear one row or two', () => {
    setup();
    expect(document.documentElement.style.getPropertyValue('--batch-dock-h')).toBe('0px');
    const styles = join(import.meta.dirname, '../../../styles');
    const dock = readFileSync(join(styles, 'dock.css'), 'utf8');
    const layout = readFileSync(join(styles, 'layout.css'), 'utf8');
    // Wraps at every width, not only on a phone.
    expect(dock).toMatch(/\n\.dock-app \{[^}]*flex-wrap: wrap;[^}]*min-width: 0;/);
    expect(layout).toMatch(
      /:root:has\(\.batch-bar\) \.toast-stack \{\s*bottom: calc\(24px \+ var\(--batch-dock-h, 66px\) \+ 40px\);/,
    );
    expect(layout).toMatch(
      /:root:has\(\.batch-bar\) \.display-dock \{\s*opacity: 0;\s*visibility: hidden;/,
    );
  });

  it('is one Tab stop that remembers the tile last focused', () => {
    setup();
    const tiles = screen.getAllByRole('button');
    expect(tiles.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1]);
    const trash = screen.getByRole('button', { name: 'Move to Trash' });
    trash.focus();
    expect(trash.tabIndex).toBe(0);
    expect(tiles.filter((b) => b.tabIndex === 0)).toEqual([trash]);
  });

  it('puts the less common actions in More actions on a phone, and the count on its own line', async () => {
    phone();
    const { organize, onDone } = setup({ pins: true });
    expect(names()).toEqual([
      'Favorite',
      'Tag',
      'Add to collection',
      'More actions',
      'Move to Trash',
      'Clear the selection',
    ]);
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    const entries = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(entries).toEqual(['Pin', 'Create stack', 'Archive']);
    expect(menu).not.toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(organize.setArchived).toHaveBeenCalledWith(true, ['i1', 'i2']);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const dock = readFileSync(join(import.meta.dirname, '../../../styles/dock.css'), 'utf8');
    expect(dock).toMatch(
      /@media \(max-width: 767px\) \{[\s\S]*?\.dock-app \.dock-count \{\s*flex-basis: 100%;/,
    );
  });
});

// Round 2 review (2026-12-01): the bar's actions were on no undo stack (Create stack was, without
// checking its cards), so ⌘Z right after them undid an older, unrelated step. Each is one step now,
// as F, E and P are: ⌘Z undoes it, ⇧⌘Z redoes it, and neither runs once the rows changed since.
// Real Organizer and Stacker on an offline account.
describe('the selection bar on ⌘Z', () => {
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
        <UiContext.Provider value={{ confirm: vi.fn() } as unknown as UiState}>
          <PinsContext.Provider value>
            <BatchBar ids={['i1', 'i2']} total={4} trash={false} onDone={vi.fn()} />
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
    const pushed = () => vi.waitFor(() => expect(push).toHaveBeenCalled());
    return { lib, notify, older, pushed, stack };
  }

  it('undoes Favorite, Pin, Archive and Move to Trash, not an older step, and redoes them', async () => {
    const cases: [string, (r: Row) => boolean][] = [
      ['Favorite', (r) => r.favorite === true],
      ['Pin', (r) => r.pin_key != null],
      ['Archive', (r) => r.archived === true],
      ['Move to Trash', (r) => r.deleted_at != null],
    ];
    for (const [name, on] of cases) {
      const { lib, older, pushed } = await real();
      fireEvent.click(screen.getByRole('button', { name }));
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

  it('undoes Add to collection, Remove from stack and a tag, not an older step', async () => {
    const add = await real();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Add to collection' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Kitchen' }));
    await add.pushed();
    expect(await add.lib.collectionsOf('i2')).toEqual(['c1']);
    expect(await libraryUndo.undo()).toBe(true);
    expect(await add.lib.collectionsOf('i1')).toEqual([]);
    expect(await add.lib.collectionsOf('i2')).toEqual([]);
    expect(add.older).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();

    const out = await real({ stacked: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove from stack' }));
    await out.pushed();
    expect(await out.lib.stackOf('i1')).toBeNull();
    expect(await libraryUndo.undo()).toBe(true);
    expect(await out.lib.stackOf('i1')).toBe(out.stack);
    expect(await out.lib.stackOf('i2')).toBe(out.stack);
    expect(out.older).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();

    const tag = await real();
    act(() => {
      document.dispatchEvent(new Event('saver:tag-selection'));
    });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Tag 2 items' }), {
      target: { value: 'Lamp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    await tag.pushed();
    const tags = async (id: string) =>
      (await tag.lib.store.rowsOfItem('item_tags', id))
        .filter((r) => r.deleted_at == null)
        .map((r) => r.tag_norm);
    expect(await tags('i1')).toEqual(['lamp']);
    expect(await libraryUndo.undo()).toBe(true);
    expect(await tags('i1')).toEqual([]);
    expect(await tags('i2')).toEqual([]);
    expect(tag.older).not.toHaveBeenCalled();
  });

  it('takes back Create stack in its toast’s place, but not once its cards changed', async () => {
    const first = await real();
    fireEvent.click(screen.getByRole('button', { name: 'Create stack' }));
    await first.pushed();
    const s = await first.lib.stackOf('i1');
    expect(s).not.toBeNull();
    const key = (first.notify.mock.lastCall![1] as NotifyOptions).key;
    expect(await libraryUndo.undo()).toBe(true);
    expect(await first.lib.stackOf('i1')).toBeNull();
    expect(await first.lib.stackOf('i2')).toBeNull();
    expect(first.notify).toHaveBeenLastCalledWith('Undone: Stacked 2 items', { key });
    cleanup();
    vi.restoreAllMocks();

    const { lib, notify, pushed } = await real();
    fireEvent.click(screen.getByRole('button', { name: 'Create stack' }));
    await pushed();
    const s2 = (await lib.stackOf('i1'))!;
    // Taken out of it on another device, and another card put in.
    await lib.stacker.add(s2, ['i3']);
    await lib.stacker.takeOut(s2, ['i2']);
    expect(await libraryUndo.undo()).toBe(false);
    expect(await lib.stackOf('i1')).toBe(s2);
    expect(await lib.stackOf('i3')).toBe(s2);
    expect(notify.mock.lastCall![0]).toBe('Changed since, so nothing to undo');
  });
});
