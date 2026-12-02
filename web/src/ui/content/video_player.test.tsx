// @vitest-environment jsdom
// vitest:video_player (WP-10.60): the overlay plays a video here. A stored video (a `video`, or an
// older `file`, with a video/* original) gets the browser's player, keyed by the item, over its
// poster: streamed from its Storage signed URL (never the display cache), signed again on a media
// error with its place kept, and played from this browser's bytes before the upload. A linked
// YouTube or Vimeo video gets its site's player, built from the parsed id, with the referrer and
// permissions the embed needs; any other linked video its poster and "Open on <site>". The text
// version sits under the player and its times seek it; a YouTube embed reloads at that time.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { useVideoSource } from '@/ui/library/video_source';
import { MediaPane } from './MediaPane';

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

const SEGMENTS = JSON.stringify({
  segments: [
    { start: 0, end: 4, text: 'The harbour at dusk.' },
    { start: 75, end: 80, text: 'The boats come in.' },
  ],
});

function asset(role: string, fields: Partial<Row> = {}): Row {
  return {
    id: `a-${role}`,
    item_id: 'i1',
    role,
    state: 'uploaded',
    deleted_at: null,
    sha256: `sha-${role}`,
    bucket: role === 'original' ? 'originals' : 'derived',
    storage_path: `u/sha-${role}`,
    mime: 'image/jpeg',
    width: 512,
    height: 288,
    bytes: 1000,
    ...fields,
  } as Row;
}

const VIDEO = (fields: Partial<Row> = {}) =>
  asset('original', { mime: 'video/mp4', width: 1920, height: 1080, bytes: 5_000_000, ...fields });
const POSTER = asset('thumbnail');
const SEGMENTS_FILE = asset('transcript', { id: 'a-seg', mime: 'application/json' });

function pane(fields: Partial<Row>, assets: Row[], transcript?: Row) {
  const item = {
    id: 'i1',
    type: 'video',
    title: 'Harbour at dusk',
    source_url: null,
    created_at: '2026-11-14T11:00:00Z',
    deleted_at: null,
    ...fields,
  } as Row;
  let n = 0;
  const signedUrl = vi.fn((_a: unknown, refresh?: boolean) =>
    Promise.resolve(
      `http://127.0.0.1:54321/storage/v1/object/sign/x?token=${++n}${refresh ? 'r' : ''}`,
    ),
  );
  const getBytes = vi.fn(() => Promise.resolve(new Uint8Array([0, 0, 0, 8])));
  const cache = {
    url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)),
    text: vi.fn(() => Promise.resolve(SEGMENTS)),
  };
  const app = {
    account: { blobs: { signedUrl }, store: { getBytes } },
    cache,
    library: {
      assets: new Map([[item.id, assets]]),
      products: new Map(),
      auctions: new Map(),
      index: {
        reading: new Map(),
        readable: new Set(),
        transcripts: new Map(transcript ? [[item.id, transcript]] : []),
      },
      ai: { reader: false },
    },
    organize: {},
    notify: vi.fn(),
    prefs: { theme: 'light', preset: 'lighttable', accent: null },
  } as unknown as AppState;
  const view = render(
    <AppContext.Provider value={app}>
      <MediaPane item={item} />
    </AppContext.Provider>,
  );
  const rerender = (next: Partial<Row>) =>
    view.rerender(
      <AppContext.Provider value={app}>
        <MediaPane item={{ ...item, ...next } as Row} />
      </AppContext.Provider>,
    );
  return { item, signedUrl, getBytes, cache, rerender };
}

const player = () => document.querySelector<HTMLVideoElement>('video[data-video-player]');
const frame = () => document.querySelector<HTMLIFrameElement>('iframe[data-video-embed]');

describe('a stored video', () => {
  it('plays in the browser’s player from its signed URL, over its poster', async () => {
    const { signedUrl, cache } = pane({}, [VIDEO(), POSTER]);
    await flush();
    const v = player()!;
    expect(v).not.toBeNull();
    expect(v.getAttribute('src')).toBe('http://127.0.0.1:54321/storage/v1/object/sign/x?token=1');
    expect(signedUrl).toHaveBeenCalledWith(
      { bucket: 'originals', storage_path: 'u/sha-original' },
      false,
    );
    expect(v.controls).toBe(true);
    expect(v.autoplay).toBe(true);
    expect(v.hasAttribute('playsinline')).toBe(true);
    expect(v.getAttribute('poster')).toBe('blob:sha-thumbnail');
    // The video never goes through the display cache; only its poster does.
    expect(cache.url).not.toHaveBeenCalledWith(expect.objectContaining({ sha256: 'sha-original' }));
  });

  it('signs again after a media error and picks up where it was', async () => {
    const { signedUrl } = pane({}, [VIDEO(), POSTER]);
    await flush();
    const v = player()!;
    fireEvent.loadedMetadata(v);
    v.currentTime = 42;
    fireEvent.timeUpdate(v);
    fireEvent.error(v);
    await flush();
    expect(signedUrl).toHaveBeenLastCalledWith(
      { bucket: 'originals', storage_path: 'u/sha-original' },
      true,
    );
    const again = player()!;
    expect(again).toBe(v);
    expect(again.getAttribute('src')).toBe(
      'http://127.0.0.1:54321/storage/v1/object/sign/x?token=2r',
    );
    again.currentTime = 0;
    fireEvent.loadedMetadata(again);
    expect(again.currentTime).toBe(42);
    // A second error at once is not the URL's age: it says so, with Download.
    fireEvent.error(again);
    await flush();
    expect(player()).toBeNull();
    expect(screen.getByText(t('video.cannotPlay'))).toBeTruthy();
    expect(screen.getByRole('button', { name: /Download/ })).toBeTruthy();
  });

  it('plays this browser’s bytes before the upload', async () => {
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:local', revokeObjectURL: vi.fn() }),
    );
    const { signedUrl, getBytes } = pane({}, [VIDEO({ state: 'pending_upload' })]);
    await flush();
    expect(getBytes).toHaveBeenCalledWith('a-original');
    expect(signedUrl).not.toHaveBeenCalled();
    expect(player()!.getAttribute('src')).toBe('blob:local');
  });

  it('reads and wraps the local copy once while anything plays it, then lets it go', async () => {
    const made = vi.fn(() => 'blob:shared');
    const revoked = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: made, revokeObjectURL: revoked }));
    const bytes = new Uint8Array([0, 0, 0, 8]);
    const getBytes = vi.fn(() => Promise.resolve(bytes));
    const app = { account: { store: { getBytes }, blobs: {} } } as unknown as AppState;
    const video = VIDEO({ id: 'a-shared', state: 'pending_upload' });
    function Probe() {
      return <span data-src={useVideoSource(video).src ?? ''} />;
    }
    const view = render(
      <AppContext.Provider value={app}>
        <Probe />
        <Probe />
      </AppContext.Provider>,
    );
    await flush();
    expect(getBytes).toHaveBeenCalledTimes(1);
    expect(made).toHaveBeenCalledTimes(1);
    const blob = (made.mock.calls[0] as unknown as [Blob])[0];
    expect(blob.size).toBe(4);
    expect(
      [...document.querySelectorAll('[data-src]')].map((e) => e.getAttribute('data-src')),
    ).toEqual(['blob:shared', 'blob:shared']);
    expect(revoked).not.toHaveBeenCalled();
    view.unmount();
    await flush();
    expect(revoked).toHaveBeenCalledWith('blob:shared');
  });

  it('says a video whose upload failed was not saved', async () => {
    const { signedUrl, getBytes } = pane({}, [VIDEO({ state: 'failed' }), POSTER]);
    await flush();
    expect(player()).toBeNull();
    expect(screen.getByText(t('video.uploadFailed'))).toBeTruthy();
    expect(screen.queryByText(t('media.arriving'))).toBeNull();
    expect(signedUrl).not.toHaveBeenCalled();
    expect(getBytes).not.toHaveBeenCalled();
  });

  it('shows a screenshot cover as the player’s poster', async () => {
    const shot = asset('screenshot', { id: 'a-shot', mime: 'image/png', width: 1280, height: 720 });
    pane({ cover_asset_id: 'a-shot' }, [VIDEO(), shot]);
    await flush();
    expect(player()!.getAttribute('poster')).toBe('blob:sha-screenshot');
  });

  it('is a new player for another item', async () => {
    const { rerender } = pane({}, [VIDEO(), POSTER]);
    await flush();
    const first = player();
    rerender({ id: 'i2' });
    await flush();
    expect(player()).not.toBe(first);
  });

  it('plays an older file that is a video (a Mac import)', async () => {
    pane({ type: 'file', title: 'clip.mov' }, [VIDEO({ mime: 'video/quicktime' })]);
    await flush();
    expect(player()).not.toBeNull();
  });

  it('keeps its text version under the player, and its times seek it', async () => {
    const play = vi.fn(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
    pane({}, [VIDEO(), POSTER, SEGMENTS_FILE], {
      state: 'available',
      segments_asset_id: 'a-seg',
    } as unknown as Row);
    await flush();
    expect(screen.getByText(/The boats come in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Play from 1:15' }));
    expect(player()!.currentTime).toBe(75);
    expect(play).toHaveBeenCalled();
    // No link out of the site for a stored video.
    expect(document.querySelector('a[href*="t="]')).toBeNull();
  });
});

describe('a linked video', () => {
  it('plays a YouTube video in its no-cookie player, built from the id', async () => {
    pane({ source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x' }, [
      asset('preview', { width: 1280, height: 720 }),
    ]);
    await flush();
    const f = frame()!;
    expect(f.getAttribute('data-video-embed')).toBe('youtube');
    expect(f.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1',
    );
    expect(f.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(f.getAttribute('allow')).toBe(
      'autoplay; encrypted-media; picture-in-picture; fullscreen',
    );
    expect(f.getAttribute('title')).toBe('Harbour at dusk');
    expect(player()).toBeNull();
  });

  it('plays a Vimeo video in Vimeo’s player', async () => {
    pane({ source_url: 'https://vimeo.com/76979871' }, []);
    await flush();
    expect(frame()!.getAttribute('src')).toBe('https://player.vimeo.com/video/76979871?autoplay=1');
  });

  it('reloads YouTube’s player at a time of its text version', async () => {
    pane({ source_url: 'https://youtu.be/dQw4w9WgXcQ' }, [SEGMENTS_FILE], {
      state: 'available',
      segments_asset_id: 'a-seg',
    } as unknown as Row);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Play from 1:15' }));
    expect(frame()!.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=75',
    );
  });

  it('shows any other video’s poster and Open on its site', async () => {
    pane(
      {
        source_url: 'https://www.loom.com/share/abc',
        source_domain: 'loom.com',
        source_site_name: 'Loom',
      },
      [asset('preview', { width: 1280, height: 720 })],
    );
    await flush();
    expect(frame()).toBeNull();
    expect(player()).toBeNull();
    const open = screen.getByRole('link', { name: 'Open on Loom' });
    expect(open.getAttribute('href')).toBe('https://www.loom.com/share/abc');
  });

  it('says where its text version is when it is not ready', async () => {
    pane({ source_url: 'https://youtu.be/dQw4w9WgXcQ' }, [], { state: 'queued' } as unknown as Row);
    await flush();
    expect(screen.getByText(t('transcript.queued'))).toBeTruthy();
  });
});
