// @vitest-environment jsdom
// vitest:film_frames (WP-10.19): a film frame of a product or lot is its catalog face (the newest
// cut-out, else the original contained, on the plate); a saved page without a picture is a tinted
// panel of its title and domain, never its site icon stretched over the frame. The list's
// thumbnail follows the card: the cut-out unless the item uses its original.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { FrameContent } from './FilmView';
import { listThumb } from './ListView';

beforeEach(() => {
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const asset = (id: string, role: string, fields: Partial<Row> = {}) =>
  ({
    id,
    item_id: 'item-1',
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: id.padEnd(64, '0'),
    bucket: 'derived',
    storage_path: `u/${id}`,
    created_at: '2026-11-07T00:00:00Z',
    ...fields,
  }) as Row;

function frame(item: Row, assets: Row[], details?: Row) {
  const app = {
    cache: { url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)) },
    library: {
      assets: new Map([[item.id, assets]]),
      products: new Map(details ? [[item.id, details]] : []),
      auctions: new Map(),
    },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <div data-frame="">
        <FrameContent item={item} assets={assets} />
      </div>
    </AppContext.Provider>,
  );
  return document.querySelector<HTMLElement>('[data-frame]')!;
}

describe('film frames', () => {
  it('shows a product as its catalog face, with its cut-out', async () => {
    const original = asset('orig', 'original');
    const cut = asset('cut', 'polished');
    const item = { id: 'item-1', type: 'product', title: 'Lamp', cover_asset_id: 'orig' } as Row;
    const el = frame(item, [original, cut], { id: 'item-1' });
    await act(() => Promise.resolve());
    expect(el.querySelector('[data-cutout]')?.getAttribute('data-cutout')).toBe('polished');
    expect(el.querySelector('.catalog-plate img')?.getAttribute('src')).toBe(
      `blob:${String(cut.sha256)}`,
    );
  });

  it('shows a page without a picture as its words, not its icon', () => {
    const item = {
      id: 'item-1',
      type: 'link',
      title: 'Carris timetables',
      source_domain: 'carris.pt',
      source_url: 'https://carris.pt/',
    } as Row;
    const el = frame(item, [asset('icon', 'icon')]);
    const panel = el.querySelector<HTMLElement>('[data-panel="text"]')!;
    expect(panel).not.toBeNull();
    expect(within(panel).getByText('Carris timetables')).toBeTruthy();
    expect(within(panel).getByText('carris.pt')).toBeTruthy();
  });
});

describe('list thumbnails', () => {
  it('follow the card: the cut-out unless the item uses its original', () => {
    const original = asset('orig', 'original');
    const cut = asset('cut', 'polished');
    const item = { id: 'item-1', type: 'product', cover_asset_id: 'orig' } as Row;
    expect(listThumb(item, [original, cut], { id: 'item-1' })?.id).toBe('cut');
    expect(
      listThumb(item, [original, cut], { id: 'item-1', polish_params: { use_original: true } })?.id,
    ).toBe('orig');
  });
});
