// @vitest-environment jsdom
// vitest:video_face (WP-10.60): a stored video's card is its poster (the item's thumbnail) as a
// picture face, with the play mark and its running time from source_facts. Under a fine pointer,
// after 250 ms of hover, the video itself mounts over the poster (muted, looping, inline, from
// its signed URL, or this browser's bytes before the upload), shows once it plays, and is gone
// the moment the pointer leaves; one plays at a time, app-wide; never with reduced motion or on a
// touch screen. A page's tile gets the same. A linked video keeps its poster and never plays on
// its card, and only what can play here wears a play mark.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Card, cardHeight } from '@/ui/library/Card';
import { cardAsset } from '@/ui/library/media';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { Tile } from '@/ui/page/items/Tile';
import { faceLayout } from './layout';
import { asset, item, media, stubBrowser } from './card_test_kit';
import { HOVER_VIDEO } from './Video';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  stubBrowser();
  media();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const VIDEO = (fields: Partial<Row> = {}) =>
  asset('original', {
    id: 'a-video',
    item_id: 'v1',
    mime: 'video/mp4',
    width: 1920,
    height: 1080,
    bucket: 'originals',
    storage_path: 'u/sha-video',
    sha256: 'sha-video',
    ...fields,
  });
const POSTER = asset('thumbnail', {
  id: 'a-poster',
  item_id: 'v1',
  width: 512,
  height: 288,
  bucket: 'derived',
});
const stored = (fields: Partial<Row> = {}) =>
  item({
    id: 'v1',
    type: 'video',
    title: 'Harbour at dusk',
    source_url: null,
    source_kind: 'video',
    source_facts: { duration: 245.2 },
    cover_asset_id: 'a-poster',
    ...fields,
  });

function app(assets: Map<string, Row[]>) {
  const signedUrl = vi.fn((a: { storage_path: string }) =>
    Promise.resolve(`http://127.0.0.1:54321/storage/v1/object/sign/${a.storage_path}?token=t`),
  );
  const getBytes = vi.fn(() => Promise.resolve(new Uint8Array([1, 2, 3])));
  const state = {
    account: { blobs: { signedUrl }, store: { getBytes } },
    library: {
      assets,
      products: new Map(),
      auctions: new Map(),
      index: { collections: [], memberships: new Map() },
    },
    cache: { url: () => new Promise(() => {}) },
    organize: {},
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  return { state, signedUrl, getBytes };
}

function cards(rows: [Row, Row[]][]) {
  const a = app(new Map(rows.map(([r, list]) => [r.id, list])));
  const view = render(
    <AppContext.Provider value={a.state}>
      <UiContext.Provider value={{ openItem: vi.fn(), confirm: vi.fn() } as unknown as UiState}>
        <TipProvider>
          {rows.map(([r, list]) => (
            <Card
              key={r.id}
              item={r}
              width={260}
              height={cardHeight(r, list, 260, {})}
              selected={false}
              onPointer={vi.fn()}
              onOpen={vi.fn()}
            />
          ))}
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  const host = (id: string) => view.container.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
  return { ...a, view, host };
}

const flush = () => act(async () => Promise.resolve());

async function hover(el: HTMLElement, ms: number = HOVER_VIDEO.delayMs) {
  fireEvent.pointerEnter(el);
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
}

const videos = (root: ParentNode = document) =>
  root.querySelectorAll<HTMLVideoElement>('video[data-hover-video]');

describe('a stored video’s card', () => {
  it('is a picture face: the poster, the play mark and its running time', () => {
    const { host } = cards([[stored(), [VIDEO(), POSTER]]]);
    const card = host('v1');
    expect(faceLayout(stored(), [VIDEO(), POSTER], 260).kind).toBe('image');
    expect(card.getAttribute('data-face')).toBe('glass');
    expect(card.querySelector('[data-video-duration]')!.textContent).toBe('4:05');
    expect(card.querySelector('.lucide-play')).not.toBeNull();
    // The poster's shape, not a page's 10:16 panel.
    expect(cardHeight(stored(), [VIDEO(), POSTER], 260, {})).toBe(Math.round(260 / (512 / 288)));
    expect(videos(card).length).toBe(0);
  });

  it('plays its video muted over the poster after 250 ms of hover, until the pointer leaves', async () => {
    const { host, signedUrl } = cards([[stored(), [VIDEO(), POSTER]]]);
    const card = host('v1');
    fireEvent.pointerEnter(card);
    await act(async () => {
      vi.advanceTimersByTime(HOVER_VIDEO.delayMs - 10);
    });
    expect(videos().length).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    await flush();
    expect(signedUrl).toHaveBeenCalledWith(
      { bucket: 'originals', storage_path: 'u/sha-video' },
      false,
    );
    const [v] = videos(card);
    expect(v.getAttribute('src')).toBe(
      'http://127.0.0.1:54321/storage/v1/object/sign/u/sha-video?token=t',
    );
    expect(v.muted).toBe(true);
    expect(v.loop).toBe(true);
    expect(v.autoplay).toBe(true);
    expect(v.hasAttribute('playsinline')).toBe(true);
    expect(v.getAttribute('preload')).toBe('metadata');
    // Hidden until it plays, then faded in with a progress line.
    expect(v.className).toContain('opacity-0');
    expect(card.querySelector('[data-hover-progress]')).toBeNull();
    fireEvent.playing(v);
    expect(v.className).toContain('opacity-100');
    expect(card.querySelector('[data-hover-progress]')).not.toBeNull();
    fireEvent.pointerLeave(card);
    expect(videos().length).toBe(0);
  });

  it('never starts when the pointer leaves first', async () => {
    const { host } = cards([[stored(), [VIDEO(), POSTER]]]);
    fireEvent.pointerEnter(host('v1'));
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.pointerLeave(host('v1'));
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(videos().length).toBe(0);
  });

  it('plays one at a time, app-wide', async () => {
    const other = stored({ id: 'v2', cover_asset_id: null });
    const { host } = cards([
      [stored(), [VIDEO(), POSTER]],
      [other, [VIDEO({ id: 'a-video-2', item_id: 'v2', storage_path: 'u/sha-2' })]],
    ]);
    await hover(host('v1'));
    expect(videos(host('v1')).length).toBe(1);
    // The pointer jumps (a scroll under it): the second card starts, the first stops.
    await hover(host('v2'));
    expect(videos(host('v1')).length).toBe(0);
    expect(videos(host('v2')).length).toBe(1);
    expect(videos().length).toBe(1);
  });

  it('stays a poster before the upload, and never reads the local copy for a hover', async () => {
    const { host, getBytes, signedUrl } = cards([
      [stored(), [VIDEO({ state: 'pending_upload' }), POSTER]],
    ]);
    await hover(host('v1'), 2000);
    expect(videos().length).toBe(0);
    expect(getBytes).not.toHaveBeenCalled();
    expect(signedUrl).not.toHaveBeenCalled();
    expect(host('v1').querySelector('.lucide-play')).not.toBeNull();
  });

  it('shows the cover as its poster, a screenshot of the player too, never the video', () => {
    const shot = asset('screenshot', {
      id: 'a-shot',
      item_id: 'v1',
      mime: 'image/png',
      width: 1280,
      height: 720,
    });
    const preview = asset('preview', { id: 'a-og', item_id: 'v1', width: 600, height: 600 });
    const row = stored({ cover_asset_id: 'a-shot' });
    expect(cardAsset(row, [VIDEO(), preview, shot])).toBe(shot);
    expect(cardAsset(stored(), [VIDEO(), preview, POSTER])).toBe(POSTER);
    expect(cardAsset(stored({ cover_asset_id: 'a-video' }), [VIDEO()])).toBeNull();
    // No poster yet: the card keeps the video's own shape.
    expect(cardHeight(stored({ cover_asset_id: null }), [VIDEO()], 260, {})).toBe(
      Math.round(260 / (1920 / 1080)),
    );
    const { host } = cards([[row, [VIDEO(), shot]]]);
    expect(host('v1').getAttribute('data-face')).toBe('glass');
  });

  it('signs the URL again on a media error', async () => {
    const { host, signedUrl } = cards([[stored(), [VIDEO(), POSTER]]]);
    await hover(host('v1'));
    fireEvent.error(videos()[0]);
    await flush();
    expect(signedUrl).toHaveBeenLastCalledWith(
      { bucket: 'originals', storage_path: 'u/sha-video' },
      true,
    );
  });

  it('stays a poster with reduced motion', async () => {
    media({ reduced: true });
    const { host } = cards([[stored(), [VIDEO(), POSTER]]]);
    await hover(host('v1'), 2000);
    expect(videos().length).toBe(0);
  });

  it('stays a poster on a touch screen, and for a touch or a pen', async () => {
    media({ fine: false });
    const { host } = cards([[stored(), [VIDEO(), POSTER]]]);
    await hover(host('v1'), 2000);
    expect(videos().length).toBe(0);
    media();
    fireEvent.pointerEnter(host('v1'), { pointerType: 'touch' });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(videos().length).toBe(0);
  });

  it('stays a poster when the pointer comes in carrying a drag (its button held)', async () => {
    // A page card dragged over it (round 2 let the drag layer pass the pointer through).
    const { host } = cards([[stored(), [VIDEO(), POSTER]]]);
    fireEvent.pointerEnter(host('v1'), { buttons: 1 });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(videos().length).toBe(0);
  });

  it('is the same for an older file that is a video (a Mac import)', async () => {
    const file = stored({ type: 'file', title: 'clip.mov', source_facts: null });
    const { host } = cards([[file, [VIDEO({ mime: 'video/quicktime' }), POSTER]]]);
    expect(host('v1').querySelector('svg.lucide-file-text')).toBeNull();
    expect(host('v1').querySelector('.lucide-play')).not.toBeNull();
    await hover(host('v1'));
    expect(videos().length).toBe(1);
  });

  it('plays on a page’s tile too', async () => {
    const a = app(new Map([['v1', [VIDEO(), POSTER]]]));
    const { container } = render(
      <AppContext.Provider value={a.state}>
        <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
          <TipProvider>
            <Tile
              item={stored()}
              width={240}
              height={160}
              media={160}
              variant="tile"
              captions={false}
              selected={false}
              onPointer={() => {}}
              onOpen={() => {}}
            />
          </TipProvider>
        </UiContext.Provider>
      </AppContext.Provider>,
    );
    const tile = container.querySelector<HTMLElement>('[data-item="v1"]')!;
    expect(tile.querySelector('[data-video-tile]')).not.toBeNull();
    expect(tile.querySelector('[data-video-duration]')!.textContent).toBe('4:05');
    await hover(tile);
    expect(videos(tile).length).toBe(1);
    fireEvent.pointerLeave(tile);
    expect(videos(tile).length).toBe(0);
  });
});

describe('a linked video’s card', () => {
  const preview = asset('preview', { item_id: 'y1', width: 1280, height: 720 });
  const linked = (url: string) =>
    item({ id: 'y1', type: 'video', title: 'A talk', source_url: url, source_kind: 'video' });

  it('keeps its poster and its play mark, and never plays on the card', async () => {
    const { host, signedUrl } = cards([[linked('https://www.youtube.com/watch?v=abc'), [preview]]]);
    const card = host('y1');
    expect(card.getAttribute('data-face')).toBe('poster');
    expect(card.querySelector('.face-poster-play')).not.toBeNull();
    await hover(card, 2000);
    expect(videos().length).toBe(0);
    expect(signedUrl).not.toHaveBeenCalled();
  });

  it('wears no play mark when it cannot play here', () => {
    const { host } = cards([[linked('https://www.loom.com/share/abc'), [preview]]]);
    expect(host('y1').querySelector('.face-poster-play')).toBeNull();
    expect(host('y1').querySelector('.lucide-play')).toBeNull();
  });
});
