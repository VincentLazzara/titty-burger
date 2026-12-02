// vitest:video_capture (WP-10.60): one "Save video" click from the element to the local commit,
// with the browser faked. A file the routes get is stored with its poster frame as the cover; a
// file with no frame takes the element's poster image, then the player's screenshot. A YouTube or
// Vimeo page is linked at once with its transcript queued and no download or prompt; a stream is
// linked with the player's screenshot; a file over the cap or one no route got is linked with a
// video_not_saved notice, and the HUD says why. The permission prompt is the click's first call.
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LinkPreviews, PageRead } from '../background/link_preview';
import { nodeCanvas } from '../blob/test-canvas';
import type { SavedInfo } from '../content/hud/types';
import type { Account } from '../sync/engine';
import type { Install } from '../sync/install';
import { SimDevice } from '../sync/testing/runner';
import { TestStack } from '../sync/testing/stack';
import type { HudState } from './capture';
import type { Fetched } from './plan';
import type { ClickContext } from './routes';
import { VIDEO_NOT_SAVED } from './save';
import type { VideoExecutors, VideoInspection, VideoProbe } from './video';
import { VideoCapture, type VideoBrowser } from './video_capture';

const PAGE = 'https://clips.example.com/watch/42';
const FILE = 'https://media.example.com/clip.mp4';
const MP4 = new Uint8Array([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 9, 9, 9,
]);
const stack = new TestStack();

afterEach(() => vi.unstubAllGlobals());

async function png(width: number, height: number, color: string): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(await canvas.encode('png'));
}

async function jpeg(width: number, height: number, color: string): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(await canvas.encode('jpeg', 90));
}

const video = (over: Partial<VideoInspection> = {}): VideoInspection => ({
  currentSrc: FILE,
  src: FILE,
  sources: [],
  poster: null,
  duration: 8.25,
  live: false,
  width: 1280,
  height: 720,
  srcObject: false,
  mediaKeys: false,
  ...over,
});

interface Setup {
  located?: VideoInspection | null;
  download?: Fetched;
  probe?: VideoProbe;
  shot?: Uint8Array | null;
  /** The frame the element shows, drawn in the page. */
  frame?: Uint8Array | null;
  poster?: { bytes: Uint8Array; mime: string } | null;
  pageUrl?: string;
  /** The option "Take a screenshot when I save a page" (default on). */
  screenshots?: boolean;
}

async function setup(options: Setup) {
  const dev = new SimDevice(stack, `video-${Math.random()}`, 'firefox');
  const account: Account = await dev.install.captureTarget();
  const shown: HudState[] = [];
  const calls: string[] = [];
  const run: VideoExecutors = {
    dataUrl: async () => ({ ok: false, error: 'unused' }),
    pageFetch: async (url) => {
      calls.push(`page_fetch ${url}`);
      return { ok: false, error: 'network TypeError' };
    },
    backgroundFetch: async (url, credentials) => {
      calls.push(`fetch_${credentials} ${url}`);
      return options.download ?? { ok: false, error: 'http_403' };
    },
  };
  const fakeBrowser: VideoBrowser = {
    request: vi.fn(async () => true),
    hasAccess: async () => false,
    screenshotsOn: vi.fn(async () => options.screenshots ?? true),
    locate: async () => (options.located === undefined ? video() : options.located),
    shot: vi.fn(async () => options.shot ?? null),
    frame: vi.fn(async () => options.frame ?? null),
    executors: () => run,
    poster: vi.fn(async () => options.poster ?? null),
    enclosingPost: async () => null,
  };
  const read: PageRead = {
    url: options.pageUrl ?? PAGE,
    tab: null,
    meta: null,
    shot: null,
  };
  const previews = {
    readPage: vi.fn(async () => read),
    fields: () => ({ source_site_name: 'Clips' }),
    start: vi.fn(),
    startShot: vi.fn(),
  };
  const capture = new VideoCapture({
    install: async () => ({ captureTarget: async () => account }) as unknown as Install,
    log: { log: () => {}, warn: () => {}, info: () => {}, error: () => {} } as never,
    sync: vi.fn(),
    show: async (_tab, state) => {
      shown.push(state);
      return true;
    },
    describe: async () => ({ type: 'video' }) as SavedInfo,
    previews: previews as unknown as LinkPreviews,
    browser: fakeBrowser,
    probe: options.probe ?? { probe: async () => Promise.reject(new Error('no decoder')) },
    canvas: nodeCanvas,
  });
  const ctx: ClickContext = {
    itemId: crypto.randomUUID(),
    tabId: 4,
    windowId: 1,
    frameId: 0,
    pageUrl: options.pageUrl ?? PAGE,
    documentUrl: options.pageUrl ?? PAGE,
    pageTitle: 'A short clip',
    srcUrl: FILE,
  };
  const save = () => capture.capture(ctx, 12, Promise.resolve(true));
  return { account, shown, calls, fakeBrowser, previews, capture, ctx, save };
}

const last = (shown: HudState[]) => shown[shown.length - 1];

describe('a stored video', () => {
  it('keeps the file, its size, duration and poster frame; the HUD says a video was saved', async () => {
    const frame = createCanvas(320, 180);
    const g = frame.getContext('2d');
    g.fillStyle = '#2050a0';
    g.fillRect(0, 0, 320, 180);
    const s = await setup({
      download: { ok: true, bytes: MP4, contentType: 'video/mp4' },
      probe: {
        probe: async () => ({
          width: 320,
          height: 180,
          duration: 3.5,
          frame: { width: 320, height: 180, source: frame, close: () => {} },
        }),
      },
      shot: await jpeg(320, 180, '#ff0000'),
    });
    await s.save();
    const item = await s.account.store.row('items', s.ctx.itemId);
    const assets = await s.account.store.rowsOfItem('assets', s.ctx.itemId);
    const original = assets.find((a) => a.role === 'original')!;
    const thumb = assets.find((a) => a.role === 'thumbnail')!;
    expect(item).toMatchObject({
      type: 'video',
      source_kind: 'video',
      source_facts: { duration: 3.5 },
      cover_asset_id: thumb.id,
      dominant_color: '#2050a0',
    });
    expect(original).toMatchObject({
      mime: 'video/mp4',
      width: 320,
      height: 180,
      acquisition: 'background_fetch',
      source_image_url: FILE,
    });
    expect(s.calls).toEqual([`fetch_include ${FILE}`]);
    expect(last(s.shown)).toMatchObject({ phase: 'saved', titleKey: 'hudVideoSaved' });
    expect(await s.account.attention()).toEqual([]);
    expect(s.previews.start).not.toHaveBeenCalled();
  });

  it('without a frame from the file: the poster image, the shown frame, then the screenshot as the cover', async () => {
    const poster = { bytes: await png(600, 400, '#10a050'), mime: 'image/png' };
    const s = await setup({
      located: video({ poster: 'https://media.example.com/poster.jpg' }),
      download: { ok: true, bytes: MP4, contentType: 'video/mp4' },
      poster,
      shot: await jpeg(320, 180, '#ff0000'),
    });
    await s.save();
    const assets = await s.account.store.rowsOfItem('assets', s.ctx.itemId);
    expect(assets.map((a) => a.role).sort()).toEqual(['original', 'thumbnail']);
    expect(await s.account.store.row('items', s.ctx.itemId)).toMatchObject({
      dominant_color: '#10a050',
      // The element's size and duration when the file could not be read here.
      source_facts: { duration: 8.25 },
    });
    expect(assets.find((a) => a.role === 'original')).toMatchObject({ width: 1280, height: 720 });

    const shown = await setup({
      download: { ok: true, bytes: MP4, contentType: 'video/mp4' },
      frame: await png(640, 360, '#1450c8'),
      shot: await jpeg(320, 180, '#ff0000'),
    });
    await shown.save();
    expect(shown.fakeBrowser.frame).toHaveBeenCalledOnce();
    expect(await shown.account.store.row('items', shown.ctx.itemId)).toMatchObject({
      dominant_color: '#1450c8',
    });

    const shotOnly = await setup({
      download: { ok: true, bytes: MP4, contentType: 'video/mp4' },
      shot: await jpeg(320, 180, '#c81e1e'),
    });
    await shotOnly.save();
    const shotItem = await shotOnly.account.store.row('items', shotOnly.ctx.itemId);
    const shotAssets = await shotOnly.account.store.rowsOfItem('assets', shotOnly.ctx.itemId);
    // The screenshot is kept as a screenshot (labeled, originals bucket) and is the cover; it is
    // never passed off as the video's thumbnail.
    expect(shotAssets.map((a) => a.role).sort()).toEqual(['original', 'screenshot']);
    const screenshot = shotAssets.find((a) => a.role === 'screenshot')!;
    expect(screenshot).toMatchObject({
      acquisition: 'screenshot',
      bucket: 'originals',
      mime: 'image/jpeg',
      width: 320,
      height: 180,
    });
    expect(shotItem?.cover_asset_id).toBe(screenshot.id);
    // A JPEG: the color is the screenshot's, give or take the encoding.
    expect(parseInt(String(shotItem?.dominant_color).slice(1, 3), 16)).toBeGreaterThan(0xb0);

    const none = await setup({ download: { ok: true, bytes: MP4, contentType: 'video/mp4' } });
    await none.save();
    const bare = await none.account.store.rowsOfItem('assets', none.ctx.itemId);
    expect(bare.map((a) => a.role)).toEqual(['original']);
    expect((await none.account.store.row('items', none.ctx.itemId))?.cover_asset_id).toBeFalsy();
  });
});

describe('the screenshot option', () => {
  it('off: no screenshot is taken, for a stored or a linked video', async () => {
    const stored = await setup({
      download: { ok: true, bytes: MP4, contentType: 'video/mp4' },
      shot: await jpeg(320, 180, '#c81e1e'),
      screenshots: false,
    });
    await stored.save();
    expect(stored.fakeBrowser.shot).not.toHaveBeenCalled();
    const roles = (await stored.account.store.rowsOfItem('assets', stored.ctx.itemId)).map(
      (a) => a.role,
    );
    expect(roles).toEqual(['original']);

    const linked = await setup({
      located: video({ currentSrc: null, src: null, srcObject: true }),
      shot: await jpeg(320, 180, '#3030f0'),
      screenshots: false,
    });
    await linked.save();
    expect(linked.fakeBrowser.shot).not.toHaveBeenCalled();
    expect(linked.previews.startShot).not.toHaveBeenCalled();
    // The og:image preview still runs.
    expect(linked.previews.start).toHaveBeenCalledOnce();
  });
});

describe('a linked video', () => {
  it('on a YouTube page: no download, no screenshot, the transcript queued', async () => {
    const s = await setup({
      pageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      located: video({ currentSrc: 'blob:https://www.youtube.com/1', src: null, duration: 212 }),
    });
    await s.save();
    expect(s.calls).toEqual([]);
    expect(s.fakeBrowser.shot).not.toHaveBeenCalled();
    expect(await s.account.store.row('items', s.ctx.itemId)).toMatchObject({
      type: 'video',
      title: 'A short clip',
      source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      source_kind: 'video',
      source_kind_by: 'page',
      source_facts: { duration: 212 },
      source_site_name: 'Clips',
    });
    expect(await s.account.store.row('transcripts', s.ctx.itemId)).toMatchObject({
      state: 'queued',
    });
    expect(await s.account.store.rowsOfItem('assets', s.ctx.itemId)).toEqual([]);
    expect(s.previews.start).toHaveBeenCalledOnce();
    expect(s.previews.startShot).not.toHaveBeenCalled();
    expect(last(s.shown)).toMatchObject({
      phase: 'saved',
      titleKey: 'hudVideoSavedAsLink',
      saved: { detailKey: 'hudVideoLater' },
    });
  });

  it('a stream elsewhere: the player screenshot as its poster, no transcript row', async () => {
    const shot = await jpeg(320, 180, '#3030f0');
    const s = await setup({
      located: video({ currentSrc: null, src: null, srcObject: true }),
      shot,
    });
    await s.save();
    expect(s.calls).toEqual([]);
    expect(await s.account.store.row('transcripts', s.ctx.itemId)).toBeFalsy();
    expect(s.previews.startShot).toHaveBeenCalledWith(s.account, s.ctx.itemId, shot);
    expect(await s.account.attention()).toEqual([]);
    expect(last(s.shown)).toMatchObject({ saved: { detailKey: 'hudVideoStream' } });
  });

  it('a DRM video: linked without a screenshot (it can capture black)', async () => {
    const s = await setup({ located: video({ mediaKeys: true }), shot: await jpeg(8, 8, '#000') });
    await s.save();
    expect(s.fakeBrowser.shot).not.toHaveBeenCalled();
    expect(last(s.shown)).toMatchObject({ saved: { detailKey: 'hudVideoProtected' } });
  });

  it('a file no route got: linked with a video_not_saved notice', async () => {
    const s = await setup({ download: { ok: false, error: 'http_403' } });
    await s.save();
    expect(s.calls).toEqual([`fetch_include ${FILE}`]);
    expect(await s.account.store.row('items', s.ctx.itemId)).toMatchObject({ type: 'video' });
    expect(await s.account.store.rowsOfItem('assets', s.ctx.itemId)).toEqual([]);
    expect(await s.account.attention()).toEqual([VIDEO_NOT_SAVED]);
    const notice = (await s.account.store.notices()).find((n) => n.rowId === s.ctx.itemId);
    expect(notice?.detail).toEqual({ reason: 'not_downloaded', url: FILE });
    expect(last(s.shown)).toMatchObject({
      titleKey: 'hudVideoSavedAsLink',
      saved: { detailKey: 'hudVideoNotDownloaded' },
    });
  });

  it('a MediaSource blob: the page cannot read: linked as a stream, without a notice', async () => {
    const blob = 'blob:https://clips.example.com/ms';
    const s = await setup({ located: video({ currentSrc: blob, src: blob }) });
    s.ctx.srcUrl = blob;
    await s.save();
    expect(s.calls).toEqual([`page_fetch ${blob}`]);
    expect(await s.account.attention()).toEqual([]);
    expect(last(s.shown)).toMatchObject({ saved: { detailKey: 'hudVideoStream' } });
  });

  it('a YouTube player embedded in another page: linked, no download', async () => {
    const s = await setup({ located: video({ currentSrc: 'blob:https://www.youtube.com/1' }) });
    s.ctx.documentUrl = 'https://www.youtube.com/embed/dQw4w9WgXcQ';
    s.ctx.frameId = 3;
    await s.save();
    expect(s.calls).toEqual([]);
    expect(await s.account.attention()).toEqual([]);
    expect(await s.account.store.row('transcripts', s.ctx.itemId)).toBeFalsy();
    expect(last(s.shown)).toMatchObject({ saved: { detailKey: 'hudVideoStream' } });
  });

  it('a file over the cap: linked, and the HUD says it was too large to keep', async () => {
    const s = await setup({ download: { ok: false, error: 'too_large' } });
    await s.save();
    const notice = (await s.account.store.notices()).find((n) => n.rowId === s.ctx.itemId);
    expect(notice).toMatchObject({ kind: VIDEO_NOT_SAVED, detail: { reason: 'too_large' } });
    expect(last(s.shown)).toMatchObject({ saved: { detailKey: 'hudVideoTooLarge' } });
  });
});

describe('the click', () => {
  function stubBrowser() {
    vi.stubGlobal('browser', {
      windows: { WINDOW_ID_CURRENT: -2 },
      permissions: { contains: async () => false },
    });
  }

  it('asks for the file origin and the page origin before anything else', async () => {
    stubBrowser();
    const s = await setup({});
    const info = { menuItemId: 'save-video', srcUrl: FILE, pageUrl: PAGE, frameId: 0 };
    s.capture.onClick(info as never, { id: 4, windowId: 1, title: 'A short clip' } as never);
    // Synchronously, before the listener returns.
    expect(s.fakeBrowser.request).toHaveBeenCalledWith([
      'https://media.example.com/*',
      'https://clips.example.com/*',
    ]);
  });

  it('takes the file URL from the video onShown found under an overlay', async () => {
    stubBrowser();
    const s = await setup({});
    const info = { menuItemId: 'save-video-over', pageUrl: PAGE, frameId: 0 };
    s.capture.onClick(info as never, { id: 4, windowId: 1 } as never, {
      tabId: 4,
      frameId: 0,
      src: FILE,
    });
    expect(s.fakeBrowser.request).toHaveBeenCalledOnce();
  });

  it('never asks on a YouTube page or for a same-origin or blob: file', async () => {
    stubBrowser();
    const s = await setup({});
    const tab = { id: 4, windowId: 1 } as never;
    s.capture.onClick(
      { srcUrl: FILE, pageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } as never,
      tab,
    );
    s.capture.onClick({ srcUrl: 'blob:https://clips.example.com/1', pageUrl: PAGE } as never, tab);
    s.capture.onClick({ srcUrl: 'https://clips.example.com/a.mp4', pageUrl: PAGE } as never, tab);
    expect(s.fakeBrowser.request).not.toHaveBeenCalled();
  });
});
