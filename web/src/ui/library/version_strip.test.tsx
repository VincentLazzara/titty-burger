// @vitest-environment jsdom
// vitest:version_strip (WP-10.63, ADR-0021 §1 and §3): the item panel's image versions. The strip
// lists the Original, the Cut-out and each effect (newest first), named through the string catalog
// from edit_params (a typed label wins); the card's version is marked "On card". A tile previews
// its version in the picture; "Show this on the card" writes items.shown_asset_id (the cut-out
// clears it, so the card follows the newest cut-out); "Use original" writes the cover; Delete
// version (effects only, asked first) clears the shown id first when the card shows it. "New
// effect" and "Remake from these settings" open the effects editor (WP-10.64), and a picture with
// only its original gets the strip for its New effect tile.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteVersion, setShownAsset } from '@/data/versions';
import { AppContext, type AppState } from '@/ui/app/context';
import { MediaPane } from '@/ui/content/MediaPane';
import { TipProvider } from '@/ui/kit/popover';
import { effectsEditor } from './effects_editor';
import { PicturePanel } from './Overlay';
import { EFFECTS, effectLabel, showWrites, shownVersionId, versionsOf } from './versions';
import { hasMessage } from '@/messages/t';

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function asset(id: string, role: string, fields: Partial<Row> = {}): Row {
  return {
    id,
    item_id: 'item-1',
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: id.padEnd(64, '0'),
    bucket: role === 'original' ? 'originals' : 'derived',
    storage_path: `u/${id}`,
    width: 900,
    height: 600,
    created_at: '2026-11-10T00:00:00Z',
    ...fields,
  } as Row;
}

const COVER = asset('cover', 'original', {
  mime: 'image/jpeg',
  created_at: '2026-11-01T00:00:00Z',
});
const POLISHED = asset('polished', 'polished', { mime: 'image/webp' });
const RAW = asset('raw', 'cutout', { source_asset_id: 'cover', edit_params: { run: 0 } });
const RISO = asset('riso', 'effect', {
  created_at: '2026-11-12T00:00:00Z',
  source_asset_id: 'cover',
  edit_params: { effect: 'riso', preset: 'pink_blue', params: {}, v: 1 },
});
const HALF = asset('half', 'effect', {
  created_at: '2026-11-14T00:00:00Z',
  source_asset_id: 'raw',
  edit_params: { effect: 'halftone', params: {}, v: 1 },
});

const item = (fields: Partial<Row> = {}) =>
  ({
    id: 'item-1',
    type: 'product',
    title: 'Puma Suede',
    cover_asset_id: 'cover',
    shown_asset_id: null,
    deleted_at: null,
    ...fields,
  }) as Row;

const READY = { id: 'item-1', polish_state: 'ready', polish_params: {} } as Row;

describe('versionsOf', () => {
  it('lists Original, Cut-out, then effects newest first, named through the catalog', () => {
    const v = versionsOf(item(), [COVER, POLISHED, RAW, RISO, HALF]);
    expect(v.map((x) => [x.id, x.kind, x.label])).toEqual([
      ['cover', 'original', 'Original'],
      ['polished', 'cutout', 'Cut-out'],
      ['half', 'effect', 'Halftone · Custom'],
      ['riso', 'effect', 'Riso · Pink & blue'],
    ]);
    // The card image follows the newest cut-out: choosing it clears the shown id.
    expect(v[1].show).toBeNull();
    expect(v[0].show).toBe('cover');
    expect(v.map((x) => x.deletable)).toEqual([false, false, true, true]);
  });

  it('lists the raw cut-out when there is no card image (not a product)', () => {
    const v = versionsOf(item({ type: 'image' }), [COVER, RAW]);
    expect(v.map((x) => [x.id, x.kind, x.show])).toEqual([
      ['cover', 'original', 'cover'],
      ['raw', 'cutout', 'raw'],
    ]);
  });

  it('never offers a poster thumbnail as the Original (a stored video’s cover)', () => {
    const poster = asset('poster', 'thumbnail', { mime: 'image/webp' });
    const fx = { ...RISO, source_asset_id: 'shot' };
    const shot = asset('shot', 'screenshot');
    expect(
      versionsOf(item({ type: 'video', cover_asset_id: 'poster' }), [poster, fx]).map(
        (x) => x.kind,
      ),
    ).toEqual(['effect']);
    // A screenshot cover is a picture as saved: it is the Original.
    expect(versionsOf(item({ type: 'link', cover_asset_id: 'shot' }), [shot])[0].id).toBe('shot');
  });

  it('leaves out deleted and failed versions, and another item’s', () => {
    const v = versionsOf(item(), [
      COVER,
      { ...RISO, deleted_at: '2026-11-15T00:00:00Z' },
      { ...HALF, state: 'failed' },
      { ...HALF, id: 'other', item_id: 'item-2' },
    ]);
    expect(v.map((x) => x.id)).toEqual(['cover']);
  });

  it('names a version by its typed label, else its effect and preset, else "Effect"', () => {
    expect(effectLabel({ ...RISO, label: '  Poster  ' })).toBe('Poster');
    expect(effectLabel(RISO)).toBe('Riso · Pink & blue');
    // A changed preset (null) or one this build does not know reads Custom.
    expect(effectLabel({ ...RISO, edit_params: { effect: 'riso', preset: null } })).toBe(
      'Riso · Custom',
    );
    expect(effectLabel({ ...RISO, edit_params: { effect: 'riso', preset: 'later' } })).toBe(
      'Riso · Custom',
    );
    expect(effectLabel({ ...RISO, edit_params: { effect: 'unknown' } })).toBe('Effect');
    expect(effectLabel({ ...RISO, edit_params: null })).toBe('Effect');
  });

  it('has a catalog name for every effect of the engine', () => {
    for (const e of EFFECTS) expect(hasMessage(`effects.name.${e}`)).toBe(true);
  });

  it('marks the version the card shows: the cut-out by default, a chosen one, or the cover', () => {
    const assets = [COVER, POLISHED, RISO];
    const v = (it: Row, d?: Row) => shownVersionId(it, assets, d, versionsOf(it, assets));
    expect(v(item(), READY)).toBe('polished');
    expect(v(item({ shown_asset_id: 'riso' }), READY)).toBe('riso');
    expect(v(item({ shown_asset_id: 'cover' }), READY)).toBe('cover');
  });

  it('showing the cut-out undoes an older "use original" choice', () => {
    const legacy = { ...READY, polish_params: { use_original: true } } as Row;
    const [, cut] = versionsOf(item(), [COVER, POLISHED]);
    expect(showWrites(cut, legacy)).toEqual({
      items: { shown_asset_id: null },
      polish: { use_original: null },
    });
    expect(showWrites(cut, READY)).toEqual({ items: { shown_asset_id: null } });
  });
});

describe('the version writes', () => {
  it('sets items.shown_asset_id', async () => {
    const write = vi.fn(() => Promise.resolve());
    await setShownAsset({ write, delete: vi.fn() }, 'item-1', 'riso');
    expect(write).toHaveBeenCalledWith('items', 'item-1', { shown_asset_id: 'riso' });
  });

  it('deletes an effect, clearing the shown id first when the card shows it', async () => {
    const log: string[] = [];
    const account = {
      write: vi.fn(
        async (e: string, id: string, f: unknown) =>
          void log.push(`${e} ${id} ${JSON.stringify(f)}`),
      ),
      delete: vi.fn(async (e: string, id: string) => void log.push(`delete ${e} ${id}`)),
    };
    await deleteVersion(account, item({ shown_asset_id: 'riso' }), RISO);
    expect(log).toEqual(['items item-1 {"shown_asset_id":null}', 'delete assets riso']);
    log.length = 0;
    await deleteVersion(account, item({ shown_asset_id: 'cover' }), HALF);
    expect(log).toEqual(['delete assets half']);
    await expect(deleteVersion(account, item(), COVER)).rejects.toThrow();
  });
});

function setup(it: Row, assets: Row[], details?: Row) {
  const write = vi.fn(() => Promise.resolve());
  const del = vi.fn(() => Promise.resolve());
  const sync = vi.fn(() => Promise.resolve());
  const app = {
    account: { write, delete: del },
    sync: { sync },
    cache: { url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)) },
    library: {
      assets: new Map([[it.id, assets]]),
      products: new Map(details ? [[it.id, details]] : []),
      auctions: new Map(),
      index: { reading: new Map(), transcripts: new Map() },
    },
    notify: vi.fn(),
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <MediaPane item={it} />
        <PicturePanel item={it} />
      </TipProvider>
    </AppContext.Provider>,
  );
  return { write, del, sync };
}

const flush = () => act(() => Promise.resolve());
const strip = () => document.querySelector<HTMLElement>('[data-versions]')!;
const picture = () =>
  document.querySelector<HTMLImageElement>('[data-pane="image"] img[data-asset-id]');
const tile = (name: string) =>
  within(strip()).getByRole('button', { name: new RegExp(`^(On card)?${name}$`) });

/** Opens a Radix menu the way a pointer does. */
function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
}

describe('the version strip', () => {
  it('gives a picture with only its original the strip, for New effect', () => {
    setup(item({ type: 'image' }), [COVER]);
    expect(strip().querySelectorAll('[data-version]')).toHaveLength(1);
    expect(strip().querySelector('[data-version-new]')).not.toBeNull();
    expect(document.querySelector('[data-picture-panel]')).toBeNull();
  });

  it('marks the card’s version, previews another, and shows it on the card', async () => {
    const { write, sync } = setup(item(), [COVER, POLISHED, RISO], READY);
    await flush();
    expect(strip().querySelector('[data-on-card]')?.getAttribute('data-version-id')).toBe(
      'polished',
    );
    // The previewed version starts as the card's: no "Show" button, the pill says so.
    expect(picture()?.getAttribute('data-asset-id')).toBe('polished');
    expect(document.querySelector('[data-on-card-pill]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Show this on the card' })).toBeNull();
    expect(document.querySelector('[data-card-shows]')?.textContent).toBe('Cut-out');
    await act(async () => {
      fireEvent.click(tile('Riso · Pink & blue'));
    });
    await flush();
    expect(picture()?.getAttribute('data-asset-id')).toBe('riso');
    expect(tile('Riso · Pink & blue').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-on-card-pill]')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show this on the card' }));
    });
    expect(write).toHaveBeenCalledWith('items', 'item-1', { shown_asset_id: 'riso' });
    expect(sync).toHaveBeenCalled();
  });

  it('Use original writes the cover as the shown version and leaves use_original alone', async () => {
    const { write } = setup(item({ shown_asset_id: 'riso' }), [COVER, POLISHED, RISO], READY);
    await flush();
    expect(document.querySelector('[data-card-shows]')?.textContent).toBe('Riso · Pink & blue');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Use original' }));
    });
    expect(write).toHaveBeenCalledWith('items', 'item-1', { shown_asset_id: 'cover' });
    expect(write).not.toHaveBeenCalledWith('product_details', expect.anything(), expect.anything());
  });

  it('deletes an effect version after asking, the card going back to today’s rule first', async () => {
    const { write, del } = setup(item({ shown_asset_id: 'riso' }), [COVER, POLISHED, RISO], READY);
    await flush();
    openMenu(screen.getByRole('button', { name: 'More for this version' }));
    await flush();
    const menu = document.querySelector<HTMLElement>('[data-version-menu]')!;
    expect(within(menu).getByText('Riso · Pink & blue')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Download PNG' })).toBeTruthy();
    expect(
      within(menu)
        .getByRole('menuitem', { name: 'Remake from these settings' })
        .getAttribute('data-disabled'),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete version' }));
    });
    await flush();
    const dialog = screen.getByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete version' }));
    });
    await flush();
    expect(write).toHaveBeenCalledWith('items', 'item-1', { shown_asset_id: null });
    expect(del).toHaveBeenCalledWith('assets', 'riso');
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(del.mock.invocationCallOrder[0]);
  });

  it('offers no Delete for the original, and says it is kept', async () => {
    setup(item({ shown_asset_id: 'cover' }), [COVER, POLISHED], READY);
    await flush();
    openMenu(screen.getByRole('button', { name: 'More for this version' }));
    await flush();
    const menu = document.querySelector<HTMLElement>('[data-version-menu]')!;
    expect(within(menu).queryByRole('menuitem', { name: 'Delete version' })).toBeNull();
    expect(within(menu).getByText("The original can't be deleted or changed.")).toBeTruthy();
  });

  it('opens the effects editor from New effect, and from Remake with the version', async () => {
    const opened = vi.spyOn(effectsEditor, 'open').mockImplementation(() => undefined);
    setup(item({ shown_asset_id: 'riso' }), [COVER, POLISHED, RISO], READY);
    await flush();
    const add = document.querySelector<HTMLButtonElement>('[data-version-new]')!;
    expect(add.disabled).toBe(false);
    expect(add.textContent).toContain('New effect');
    await act(async () => {
      fireEvent.click(add);
    });
    expect(opened).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'item-1' }));
    openMenu(screen.getByRole('button', { name: 'More for this version' }));
    await flush();
    const menu = document.querySelector<HTMLElement>('[data-version-menu]')!;
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remake from these settings' }));
    });
    expect(opened).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'item-1' }),
      expect.objectContaining({ id: 'riso' }),
    );
    opened.mockRestore();
  });

  it('shows a link’s chosen version instead of its page screenshot (the WP-10.63 review)', async () => {
    const link = item({ type: 'link', shown_asset_id: 'riso', cover_asset_id: null });
    const shot = asset('shot', 'screenshot');
    setup(link, [shot, RISO]);
    await flush();
    const srcs = [...document.querySelectorAll<HTMLImageElement>('[data-pane="link"] img')].map(
      (i) => i.getAttribute('src'),
    );
    expect(srcs).toEqual([`blob:${RISO.sha256 as string}`]);
    cleanup();
    // Without a chosen version the screenshot shows, labelled, as before.
    setup({ ...link, shown_asset_id: null }, [shot, RISO]);
    await flush();
    expect(
      [...document.querySelectorAll<HTMLImageElement>('[data-pane="link"] img')].map((i) =>
        i.getAttribute('src'),
      ),
    ).toContain(`blob:${shot.sha256 as string}`);
  });

  it('offers no Remake for an effect whose settings this build cannot read', async () => {
    const odd = { ...RISO, edit_params: { effect: 'riso', params: {}, v: 2 } } as Row;
    setup(item({ shown_asset_id: 'riso' }), [COVER, odd], READY);
    await flush();
    openMenu(screen.getByRole('button', { name: 'More for this version' }));
    await flush();
    const menu = document.querySelector<HTMLElement>('[data-version-menu]')!;
    expect(
      within(menu)
        .getByRole('menuitem', { name: 'Remake from these settings' })
        .getAttribute('data-disabled'),
    ).not.toBeNull();
  });
});
