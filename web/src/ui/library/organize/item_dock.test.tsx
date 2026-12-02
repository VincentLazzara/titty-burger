// @vitest-environment jsdom
// vitest:item_dock: the open item's action row (Direction A). ONE labeled primary: "Open site" for
// a page with a web address, "Download" for a picture or file whose own file is uploaded, none for
// a note. Then quiet icon buttons: Open the source (a picture's page), Favorite, Copy link (with a
// web address), Archive, and More, which holds Pin (on a collection page only), Add to collection
// and Move to Trash. Favorite is pressed while the item is a favorite and flips it; Trash moves it
// with Undo in the toast; the arrows walk the buttons and stop there; Copy link copies the address
// and says so; Download saves the file from the display cache.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryApp } from '@/test/library_app';
import { AppContext, type AppState, type NotifyOptions } from '@/ui/app/context';
import { libraryUndo } from '../undo';
import { ItemDock, primaryAction } from './ItemDock';
import { PinsContext } from './pins';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  libraryUndo.reader = null;
  libraryUndo.clear();
});

const ORIGINAL = {
  id: 'a1',
  item_id: 'i1',
  role: 'original',
  state: 'uploaded',
  deleted_at: null,
  sha256: 'abc',
  bucket: 'originals',
  storage_path: 'u/abc',
  mime: 'image/jpeg',
} as Row;

function setup(
  fields: Partial<Row> = {},
  {
    pins = false,
    member = ['c2'],
    assets = [] as Row[],
    blobs = undefined as Record<string, unknown> | undefined,
  } = {},
) {
  const item = {
    id: 'i1',
    type: 'link',
    title: 'Bleep',
    source_url: 'https://bleep.is/rooms',
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    ...fields,
  } as Row;
  const organize = {
    setFavorite: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
    unpin: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    updateCollections: vi.fn(() => Promise.resolve()),
  };
  const notify = vi.fn();
  const cache = { url: vi.fn(() => Promise.resolve('blob:abc')) };
  const index = {
    collections: [
      { id: 'c1', name: 'Kitchen' },
      { id: 'c2', name: 'Reading' },
    ],
    memberships: new Map([['i1', new Set(member)]]),
  };
  const app = {
    account: { blobs },
    organize,
    notify,
    cache,
    library: { index, assets: new Map([['i1', assets]]) },
  } as unknown as AppState;
  const view = (row: Row) => (
    <AppContext.Provider value={app}>
      <PinsContext.Provider value={pins}>
        <ItemDock item={row} />
      </PinsContext.Provider>
    </AppContext.Provider>
  );
  const { rerender } = render(view(item));
  return { item, organize, notify, cache, rerender: (row: Row) => rerender(view(row)) };
}

/** Each button's name: its label, or its text for the labeled primary. */
const names = () =>
  screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);

/** Opens More and returns its menu. */
async function more() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' });
  return screen.findByRole('menu');
}

describe('the open item’s action row', () => {
  it('is a toolbar with one labeled primary and a link’s quiet actions', () => {
    setup();
    const row = screen.getByRole('toolbar', { name: 'Item actions' });
    expect(row.getAttribute('data-variant')).toBe('row');
    expect(row.getAttribute('data-primary')).toBe('open');
    expect(names()).toEqual(['Open site', 'Favorite', 'Copy link', 'Archive', 'More actions']);
    expect(
      screen.getByRole('button', { name: 'Open site' }).classList.contains('dock-primary'),
    ).toBe(true);
    expect(screen.getAllByRole('button').some((b) => b.hasAttribute('title'))).toBe(false);
  });

  it('chooses its primary by what the item is', () => {
    const web = { source_url: 'https://shop.example/chair' };
    for (const type of ['bookmark', 'link', 'article', 'video', 'product', 'auction']) {
      expect(primaryAction({ id: 'x', type, ...web } as Row, [ORIGINAL])).toBe('open');
      expect(primaryAction({ id: 'x', type, source_url: null } as Row, [])).toBeNull();
    }
    for (const type of ['image', 'snip', 'file']) {
      expect(primaryAction({ id: 'x', type, ...web } as Row, [ORIGINAL])).toBe('download');
      expect(primaryAction({ id: 'x', type, ...web } as Row, [])).toBeNull();
      expect(
        primaryAction({ id: 'x', type } as Row, [{ ...ORIGINAL, state: 'pending_upload' }]),
      ).toBeNull();
    }
    for (const type of ['note', 'text']) {
      expect(primaryAction({ id: 'x', type, ...web } as Row, [ORIGINAL])).toBeNull();
    }
    // A page's address that is not on the web opens nothing.
    expect(primaryAction({ id: 'x', type: 'link', source_url: 'file:///a' } as Row, [])).toBeNull();
  });

  it('has only the quiet actions without a web address or a file', () => {
    setup({ type: 'image', source_url: null }, { pins: true });
    expect(names()).toEqual(['Favorite', 'Archive', 'More actions']);
  });

  it('gives a picture Download and Open the source, and saves its file', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { cache } = setup({ type: 'image', title: 'Portraits' }, { assets: [ORIGINAL] });
    expect(names()).toEqual([
      'Download',
      'Open the source',
      'Favorite',
      'Copy link',
      'Archive',
      'More actions',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(cache.url).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: 'abc', bucket: 'originals', storage_path: 'u/abc' }),
    );
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('Portraits');
  });

  it('gives a stored video Download and Open the source; a linked one Open site (WP-10.60)', () => {
    const video = { ...ORIGINAL, mime: 'video/mp4' } as Row;
    const web = { source_url: 'https://example.com/clip' };
    expect(primaryAction({ id: 'x', type: 'video', ...web } as Row, [video])).toBe('download');
    expect(primaryAction({ id: 'x', type: 'video', source_url: null } as Row, [video])).toBe(
      'download',
    );
    expect(primaryAction({ id: 'x', type: 'file' } as Row, [video])).toBe('download');
    // Not uploaded yet: a page's Open site, as before.
    expect(
      primaryAction({ id: 'x', type: 'video', ...web } as Row, [
        { ...video, state: 'pending_upload' },
      ]),
    ).toBe('open');
    expect(primaryAction({ id: 'x', type: 'video', ...web } as Row, [])).toBe('open');
    setup({ type: 'video', title: 'Harbour' }, { assets: [video] });
    expect(names()).toEqual([
      'Download',
      'Open the source',
      'Favorite',
      'Copy link',
      'Archive',
      'More actions',
    ]);
  });

  it('downloads a video from a signed URL, never through the display cache', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const video = { ...ORIGINAL, mime: 'video/mp4' } as Row;
    const signedUrl = vi.fn(() =>
      Promise.resolve('http://127.0.0.1:54321/storage/v1/object/sign/originals/u/abc?token=t'),
    );
    const { cache } = setup(
      { type: 'video', title: 'Harbour at dusk.mp4' },
      { assets: [video], blobs: { signedUrl } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(cache.url).not.toHaveBeenCalled();
    expect(signedUrl).toHaveBeenCalledWith({ bucket: 'originals', storage_path: 'u/abc' });
    expect((click.mock.contexts[0] as HTMLAnchorElement).href).toBe(
      'http://127.0.0.1:54321/storage/v1/object/sign/originals/u/abc?token=t&download=Harbour%20at%20dusk.mp4',
    );
  });

  it('has no primary for a note', () => {
    setup({ type: 'note', source_url: null });
    expect(screen.getByRole('toolbar').getAttribute('data-primary')).toBe('none');
    expect(names()).toEqual(['Favorite', 'Archive', 'More actions']);
  });

  it('toggles Favorite and shows it pressed', () => {
    const { item, organize, rerender } = setup();
    const fav = screen.getByRole('button', { name: 'Favorite' });
    expect(fav.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(fav);
    expect(organize.setFavorite).toHaveBeenCalledWith(true, ['i1']);
    rerender({ ...item, favorite: true });
    const on = screen.getByRole('button', { name: 'Favorite' });
    expect(on.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(on);
    expect(organize.setFavorite).toHaveBeenLastCalledWith(false, ['i1']);
  });

  it('moves the item to Trash from More, with Undo in its toast, as the context menu does', async () => {
    const { organize, notify } = setup();
    const menu = await more();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to Trash' }));
    expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']);
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        'Moved 1 item to Trash',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
      ),
    );
    const [, opts] = notify.mock.calls[0] as unknown as [string, { action: { run(): void } }];
    opts.action.run();
    expect(organize.restoreFromTrash).toHaveBeenCalledWith(['i1']);
  });

  it('moves between its buttons with the arrows, which go no further', () => {
    setup();
    const onKey = vi.fn();
    window.addEventListener('keydown', onKey);
    const tiles = screen.getAllByRole('button');
    tiles[0]!.focus();
    fireEvent.keyDown(tiles[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tiles[1]);
    fireEvent.keyDown(tiles[1]!, { key: 'End' });
    expect(document.activeElement).toBe(tiles[tiles.length - 1]);
    fireEvent.keyDown(tiles[tiles.length - 1]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tiles[0]);
    fireEvent.keyDown(tiles[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tiles[tiles.length - 1]);
    // The overlay behind it never sees them, so they do not switch the item.
    expect(onKey).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onKey);
  });

  it('pins from More on a collection page only, unpins a pinned item and unarchives', async () => {
    const { organize } = setup({ pin_key: 'a0', archived: true }, { pins: true });
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(organize.setArchived).toHaveBeenCalledWith(false, ['i1']);
    const menu = await more();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Unpin' }));
    expect(organize.unpin).toHaveBeenCalledWith(['i1']);
    cleanup();
    setup();
    const plain = await more();
    expect(within(plain).queryByRole('menuitem', { name: 'Pin' })).toBeNull();
  });

  it('opens the source in a new tab and copies its link', async () => {
    const open = vi.fn();
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('open', open);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { notify } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Open site' }));
    expect(open).toHaveBeenCalledWith('https://bleep.is/rooms', '_blank', 'noopener,noreferrer');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith('https://bleep.is/rooms');
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Link copied'));
  });

  it('says so when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
      configurable: true,
    });
    const { notify } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Could not copy the link', 'error'));
  });

  it('adds to a collection the item is not in, from More', async () => {
    const { organize } = setup();
    const menu = await more();
    fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Add to collection' }), {
      key: 'ArrowRight',
    });
    const kitchen = await screen.findByRole('menuitem', { name: 'Kitchen' });
    expect(screen.queryByRole('menuitem', { name: 'Reading' })).toBeNull();
    fireEvent.click(kitchen);
    expect(organize.updateCollections).toHaveBeenCalledWith('i1', ['c1'], []);
  });

  it('disables Add to collection when the item is in every collection', async () => {
    setup({}, { member: ['c1', 'c2'] });
    const menu = await more();
    expect(
      within(menu)
        .getByRole('menuitem', { name: 'Add to collection' })
        .hasAttribute('data-disabled'),
    ).toBe(true);
  });
});

// Round 2 review (2026-12-01): Favorite, Archive and Pin were on no undo stack, so ⌘Z right after
// them undid an older, unrelated step. Each is one step now, as F, E and P are: ⌘Z undoes it, ⇧⌘Z
// redoes it, and neither runs once the item changed since. Real Organizer on an offline account.
describe('the action row on ⌘Z', () => {
  async function real(fields: Partial<Row> = {}) {
    const lib = await libraryApp({ items: ['i1'], collections: { c1: 'Kitchen' } });
    if (Object.keys(fields).length) await lib.account.write('items', 'i1', fields);
    const library = await lib.read();
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const app = {
      account: lib.account,
      organize: lib.organize,
      notify,
      cache: {},
      library,
      online: false,
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <PinsContext.Provider value>
          <ItemDock item={library.index.byId.get('i1')!} />
        </PinsContext.Provider>
      </AppContext.Provider>,
    );
    libraryUndo.clear();
    libraryUndo.reader = lib.store;
    // An older, unrelated step: ⌘Z must not reach it.
    const older = vi.fn(() => Promise.resolve());
    libraryUndo.push({ undo: older });
    const push = vi.spyOn(libraryUndo, 'push');
    return { lib, notify, older, pushed: () => vi.waitFor(() => expect(push).toHaveBeenCalled()) };
  }

  it('undoes Favorite, not an older step, and redoes it', async () => {
    const { lib, older, pushed } = await real();
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    await pushed();
    expect((await lib.row('i1')).favorite).toBe(true);
    expect(await libraryUndo.undo()).toBe(true);
    expect((await lib.row('i1')).favorite).toBe(false);
    expect(older).not.toHaveBeenCalled();
    expect(await libraryUndo.redo()).toBe(true);
    expect((await lib.row('i1')).favorite).toBe(true);
  });

  it('undoes Archive, its toast replaced in place by the undone one', async () => {
    const { lib, notify, older, pushed } = await real();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await pushed();
    expect((await lib.row('i1')).archived).toBe(true);
    const [message, opts] = notify.mock.lastCall!;
    expect(message).toBe('Archived');
    const key = (opts as NotifyOptions).key;
    expect((opts as NotifyOptions).action?.label).toBe('Undo');
    expect(await libraryUndo.undo()).toBe(true);
    expect((await lib.row('i1')).archived).toBe(false);
    expect(notify).toHaveBeenLastCalledWith('Undone: Archived', { key });
    expect(older).not.toHaveBeenCalled();
  });

  it('undoes Pin and Unpin from More', async () => {
    const { lib, older, pushed } = await real();
    const menu = await more();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pin' }));
    await pushed();
    expect((await lib.row('i1')).pin_key).not.toBeNull();
    expect(await libraryUndo.undo()).toBe(true);
    expect((await lib.row('i1')).pin_key).toBeNull();
    expect(older).not.toHaveBeenCalled();
    cleanup();
    const pinned = await real({ pin_key: 'a0' });
    const again = await more();
    fireEvent.click(within(again).getByRole('menuitem', { name: 'Unpin' }));
    await pinned.pushed();
    expect((await pinned.lib.row('i1')).pin_key).toBeNull();
    expect(await libraryUndo.undo()).toBe(true);
    expect((await pinned.lib.row('i1')).pin_key).not.toBeNull();
    expect(pinned.older).not.toHaveBeenCalled();
  });

  it('undoes Add to collection from More, in its toast’s place', async () => {
    const { lib, notify, older, pushed } = await real();
    const menu = await more();
    fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Add to collection' }), {
      key: 'ArrowRight',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Kitchen' }));
    await pushed();
    expect(await lib.collectionsOf('i1')).toEqual(['c1']);
    const [message, opts] = notify.mock.lastCall!;
    expect(message).toBe('Added to Kitchen');
    expect(await libraryUndo.undo()).toBe(true);
    expect(await lib.collectionsOf('i1')).toEqual([]);
    expect(notify).toHaveBeenLastCalledWith('Undone: Added to Kitchen', {
      key: (opts as NotifyOptions).key,
    });
    expect(older).not.toHaveBeenCalled();
  });

  it('leaves a Favorite changed since on another device, and says so', async () => {
    const { lib, notify, older, pushed } = await real();
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    await pushed();
    // Unfavorited on another device.
    await lib.account.write('items', 'i1', { favorite: false });
    expect(await libraryUndo.undo()).toBe(false);
    expect((await lib.row('i1')).favorite).toBe(false);
    expect(notify.mock.lastCall![0]).toBe('Changed since, so nothing to undo');
    expect(older).not.toHaveBeenCalled();
  });
});
