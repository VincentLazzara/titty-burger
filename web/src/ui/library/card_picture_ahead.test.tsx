// @vitest-environment jsdom
// vitest:card_picture_ahead (WP-10.68, feedback 2026-11-17: "whenever I scroll down a row, every
// single time, the cards are empty, then they populate"): a card drawn again after scrolling away,
// or one whose picture was loaded ahead, shows its picture in its first frame with no fade and no
// wait; a picture not here yet still loads near the screen and fades in. The cards just past the
// screen ask the display cache to load their pictures ahead.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { AssetImage, cardPictures, useLookAhead } from './media';

beforeAll(() => {
  // jsdom has no IntersectionObserver: nothing is ever "near" unless the cache already holds it.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => cleanup());

const pic = (id: string, item = 'i1', role = 'original'): Row =>
  ({
    id,
    item_id: item,
    role,
    sha256: id.padEnd(64, '0'),
    bucket: 'assets',
    storage_path: `u/${id}`,
    mime: 'image/jpeg',
    state: 'uploaded',
    deleted_at: null,
  }) as unknown as Row;

function app(known: Record<string, string>, extra: Partial<Record<string, unknown>> = {}) {
  return {
    cache: {
      known: (sha: string) => known[sha] ?? null,
      url: vi.fn(() => new Promise<string>(() => {})),
      prefetch: vi.fn(),
    },
    library: { assets: new Map<string, Row[]>(), products: new Map() },
    ...extra,
  } as unknown as AppState;
}

describe('a card’s picture', () => {
  it('shows at once, without a fade, when this tab already holds it', () => {
    const a = pic('aa');
    const state = app({ [a.sha256 as string]: 'blob:held' });
    const { container } = render(
      <AppContext.Provider value={state}>
        <AssetImage asset={a} alt="" />
      </AppContext.Provider>,
    );
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:held');
    expect(img.className).not.toContain('img-fade');
    expect(state.cache.url).not.toHaveBeenCalled();
  });

  it('waits for the screen and fades in when it is not here yet', () => {
    const state = app({});
    const { container } = render(
      <AppContext.Provider value={state}>
        <AssetImage asset={pic('bb')} alt="" />
      </AppContext.Provider>,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(state.cache.url).not.toHaveBeenCalled();
  });
});

describe('a card’s picture that changes', () => {
  it('fades in a new picture not held yet, though the first one was', () => {
    const a = pic('aa');
    const b = pic('bb');
    const state = app({ [a.sha256 as string]: 'blob:held' });
    const view = (asset: Row) => (
      <AppContext.Provider value={state}>
        <AssetImage asset={asset} alt="" />
      </AppContext.Provider>
    );
    const { container, rerender } = render(view(a));
    expect(container.querySelector('img')!.getAttribute('decoding')).toBe('sync');
    (state.cache as unknown as { known: (s: string) => string | null }).known = (sha) =>
      sha === b.sha256 ? null : 'blob:held';
    rerender(view(b));
    // Still the first picture (the same item's) until the new one is ready, decoded off the
    // main thread and faded in when it comes.
    const img = container.querySelector('img')!;
    expect(img.getAttribute('decoding')).toBe('async');
    expect(img.className).toContain('img-fade');
  });
});

describe('loading ahead', () => {
  it('takes a product’s cut-out, the picture its card shows', () => {
    const item = { id: 'p1', type: 'product' } as unknown as Row;
    const original = pic('or', 'p1', 'original');
    const cut = pic('ct', 'p1', 'polished');
    expect(cardPictures(item, [original, cut], { id: 'p1', item_id: 'p1' } as Row)[0].id).toBe(
      'ct',
    );
  });

  it('asks the cache for the pictures of the cards about to scroll in', async () => {
    const item = { id: 'i1', type: 'image', cover_asset_id: 'cv' } as unknown as Row;
    const cover = pic('cv');
    const state = app({});
    (state.library.assets as Map<string, Row[]>).set('i1', [cover]);
    expect(cardPictures(item, [cover]).map((a) => a.id)).toEqual(['cv']);
    function Ahead() {
      useLookAhead([item]);
      return null;
    }
    render(
      <AppContext.Provider value={state}>
        <Ahead />
      </AppContext.Provider>,
    );
    await vi.waitFor(() => expect(state.cache.prefetch).toHaveBeenCalled());
    const asked = [...(state.cache.prefetch as ReturnType<typeof vi.fn>).mock.calls[0][0]];
    expect(asked).toEqual([expect.objectContaining({ sha256: cover.sha256, bucket: 'assets' })]);
  });
});
