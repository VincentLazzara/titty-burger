// vitest:acquire_video (WP-10.60, contract "save videos like images"): the video file check on
// fetched bytes, what a clicked <video> becomes (stored or linked), the download routes' order,
// the poster, duration and size from the bytes, and the local commit: one transaction with the
// item, the original and the poster thumbnail as the cover; after its verified upload the bytes
// stay on this device, as an image's do.
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../blob/sha256';
import { nodeCanvas } from '../blob/test-canvas';
import type { DecodedImage } from '../blob/thumbnail';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import type { Fetched } from './plan';
import { prepareImage, saveNewVideo, videoItemFields } from './save';
import {
  MAX_VIDEO_BYTES,
  acquireVideo,
  posterTime,
  prepareVideo,
  roundDuration,
  sniffVideoMime,
  videoPlan,
  videoSteps,
  type VideoExecutors,
  type VideoInspection,
  type VideoProbe,
} from './video';

const PAGE = 'https://clips.example.com/watch/42';
const FILE = 'https://media.example.com/clip.mp4';
const SAME = 'https://clips.example.com/files/clip.mp4';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** An ISO BMFF file start: a ftyp box with this major brand, then some bytes. */
const ftyp = (brand: string, rest = 64) =>
  new Uint8Array([
    0,
    0,
    0,
    0x18,
    ...ascii('ftyp'),
    ...ascii(brand),
    0,
    0,
    2,
    0,
    ...Array(rest).fill(7),
  ]);
const MP4 = ftyp('isom');
const EBML = (docType: string) =>
  new Uint8Array([
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x9f,
    0x42,
    0x86,
    0x81,
    0x01,
    0x42,
    0x82,
    0x84,
    ...ascii(docType),
    0,
  ]);

const inspection = (over: Partial<VideoInspection> = {}): VideoInspection => ({
  currentSrc: FILE,
  src: FILE,
  sources: [],
  poster: null,
  duration: 12.5,
  live: false,
  width: 1280,
  height: 720,
  srcObject: false,
  mediaKeys: false,
  ...over,
});

describe('video file check', () => {
  it('knows MP4, QuickTime, WebM and Ogg from their first bytes', () => {
    for (const brand of ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ']) {
      expect(sniffVideoMime(ftyp(brand)), brand).toBe('video/mp4');
    }
    expect(sniffVideoMime(ftyp('qt  '))).toBe('video/quicktime');
    expect(sniffVideoMime(EBML('webm'))).toBe('video/webm');
    expect(sniffVideoMime(new Uint8Array([...ascii('OggS'), 0, 2, 0, 0]))).toBe('video/ogg');
  });

  it('never takes an AVIF or HEIC image, a Matroska file, an HTML page or nothing', () => {
    for (const brand of ['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1']) {
      expect(sniffVideoMime(ftyp(brand)), brand).toBeNull();
    }
    expect(sniffVideoMime(EBML('matroska'))).toBeNull();
    expect(sniffVideoMime(new TextEncoder().encode('<!doctype html><title>x</title>'))).toBeNull();
    expect(sniffVideoMime(new Uint8Array())).toBeNull();
    expect(sniffVideoMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });

  it('rounds durations to 3 decimals and puts the poster at min(1 s, 10%)', () => {
    expect(roundDuration(12.34567)).toBe(12.346);
    expect(roundDuration(Infinity)).toBeNull();
    expect(roundDuration(NaN)).toBeNull();
    expect(roundDuration(0)).toBeNull();
    expect(posterTime(30)).toBe(1);
    expect(posterTime(4)).toBeCloseTo(0.4);
    expect(posterTime(null)).toBe(0);
  });
});

describe('what a clicked video becomes', () => {
  it('links a YouTube or Vimeo page, a DRM video and a stream', () => {
    expect(
      videoPlan('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'blob:x', inspection(), []),
    ).toEqual({ kind: 'linked', reason: 'video_site' });
    expect(videoPlan('https://vimeo.com/76979871', FILE, inspection(), [])).toMatchObject({
      reason: 'video_site',
    });
    expect(videoPlan(PAGE, FILE, inspection({ mediaKeys: true }), [])).toEqual({
      kind: 'linked',
      reason: 'drm',
    });
    expect(
      videoPlan(PAGE, '', inspection({ srcObject: true, currentSrc: null, src: null }), []),
    ).toEqual({ kind: 'linked', reason: 'stream' });
    expect(videoPlan(PAGE, FILE, inspection({ live: true }), [])).toMatchObject({
      reason: 'stream',
    });
    const hls = 'https://media.example.com/master.m3u8';
    expect(videoPlan(PAGE, hls, inspection({ currentSrc: hls, src: hls }), [])).toEqual({
      kind: 'linked',
      reason: 'stream',
    });
    expect(videoPlan(PAGE, '', null, [])).toEqual({ kind: 'linked', reason: 'no_url' });
  });

  it('stores the element file first, then the og:video files, never an embed player', () => {
    const plan = videoPlan(
      PAGE,
      'blob:https://clips.example.com/5e1c',
      inspection({
        currentSrc: 'blob:https://clips.example.com/5e1c',
        src: null,
        sources: [
          { src: 'https://media.example.com/clip.m3u8', type: 'application/x-mpegurl' },
          { src: SAME, type: 'video/mp4' },
        ],
      }),
      [
        { url: 'https://www.youtube.com/embed/x', type: 'text/html', width: null, height: null },
        { url: 'https://cdn.example.com/og.mp4', type: 'video/mp4', width: 640, height: 360 },
        { url: 'https://cdn.example.com/untyped.webm', type: null, width: null, height: null },
        { url: 'https://cdn.example.com/player', type: null, width: null, height: null },
      ],
    );
    expect(plan).toEqual({
      kind: 'stored',
      candidates: [
        { url: 'blob:https://clips.example.com/5e1c', fromPage: false },
        { url: SAME, fromPage: false },
        { url: 'https://cdn.example.com/og.mp4', fromPage: true },
        { url: 'https://cdn.example.com/untyped.webm', fromPage: true },
      ],
    });
  });

  it('downloads in the event page first, with cookies only for the granted click', () => {
    const ctx = { documentUrl: PAGE, granted: true };
    expect(videoSteps({ url: FILE, fromPage: false }, ctx)).toEqual(['fetch_include']);
    expect(videoSteps({ url: FILE, fromPage: false }, { ...ctx, granted: false })).toEqual([
      'fetch_omit',
    ]);
    expect(videoSteps({ url: SAME, fromPage: false }, ctx)).toEqual([
      'fetch_include',
      'page_fetch',
    ]);
    expect(videoSteps({ url: 'blob:https://clips.example.com/1', fromPage: false }, ctx)).toEqual([
      'page_fetch',
    ]);
    // A file the page's markup named: no cookies, and the event page only for a public address.
    expect(videoSteps({ url: FILE, fromPage: true }, ctx)).toEqual(['fetch_omit', 'page_fetch']);
    expect(videoSteps({ url: 'http://192.168.1.4/cam.mp4', fromPage: true }, ctx)).toEqual([
      'page_fetch',
    ]);
  });
});

/** Executors that answer per step and URL, and record the calls. */
function fake(answers: Record<string, Fetched>) {
  const calls: string[] = [];
  const answer = async (key: string): Promise<Fetched> => {
    calls.push(key);
    return answers[key] ?? { ok: false, error: 'unreachable' };
  };
  const run: VideoExecutors = {
    dataUrl: (url) => answer(`data_url ${url}`),
    pageFetch: (url) => answer(`page_fetch ${url}`),
    backgroundFetch: (url, credentials, o) =>
      answer(`fetch_${credentials}${o.stayPublic ? '_public' : ''} ${url}`),
  };
  return { run, calls };
}

const got = (bytes: Uint8Array, contentType: string | null = 'video/mp4'): Fetched => ({
  ok: true,
  bytes,
  contentType,
});

describe('acquireVideo', () => {
  const context = { documentUrl: PAGE, granted: true };

  it('takes the first answer that is a video file and labels its route', async () => {
    const { run, calls } = fake({
      [`fetch_include ${FILE}`]: got(new TextEncoder().encode('<html>sign in</html>'), 'text/html'),
      [`fetch_omit_public https://cdn.example.com/og.mp4`]: got(MP4),
    });
    const result = await acquireVideo(
      [
        { url: FILE, fromPage: false },
        { url: 'https://cdn.example.com/og.mp4', fromPage: true },
      ],
      context,
      run,
    );
    expect(result).toMatchObject({
      ok: true,
      mime: 'video/mp4',
      url: 'https://cdn.example.com/og.mp4',
      step: 'fetch_omit',
      acquisition: 'background_fetch',
      attempts: [{ url: FILE, step: 'fetch_include', error: 'not_video text/html' }],
    });
    expect(calls).toEqual([
      `fetch_include ${FILE}`,
      `fetch_omit_public https://cdn.example.com/og.mp4`,
    ]);
  });

  it('stops at a file over the cap: the other candidates are the same video', async () => {
    const { run, calls } = fake({ [`fetch_include ${FILE}`]: { ok: false, error: 'too_large' } });
    const result = await acquireVideo(
      [
        { url: FILE, fromPage: false },
        { url: 'https://cdn.example.com/og.mp4', fromPage: true },
      ],
      context,
      run,
    );
    expect(result).toMatchObject({ ok: false, tooLarge: true });
    expect(calls).toEqual([`fetch_include ${FILE}`]);
  });

  it('reports every failed route (a MediaSource blob: fails in the page)', async () => {
    const blob = 'blob:https://clips.example.com/ms';
    const { run } = fake({ [`page_fetch ${blob}`]: { ok: false, error: 'network TypeError' } });
    const result = await acquireVideo([{ url: blob, fromPage: false }], context, run);
    expect(result).toEqual({
      ok: false,
      tooLarge: false,
      attempts: [{ url: blob, step: 'page_fetch', error: 'network TypeError' }],
    });
  });

  it('never keeps more than MAX_VIDEO_BYTES, whatever a route returns', async () => {
    const big = { byteLength: MAX_VIDEO_BYTES + 1 } as Uint8Array;
    const { run } = fake({ [`fetch_include ${FILE}`]: got(big) });
    expect(await acquireVideo([{ url: FILE, fromPage: false }], context, run)).toMatchObject({
      ok: false,
      tooLarge: true,
    });
  });
});

/** A node-canvas frame as the probe returns it. */
function frame(width: number, height: number, color: string): DecodedImage & { closed: boolean } {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  const out = {
    width,
    height,
    source: canvas,
    closed: false,
    close: () => {
      out.closed = true;
    },
  };
  return out;
}

describe('prepareVideo', () => {
  it('reads the size, duration and poster frame from the bytes', async () => {
    const poster = frame(1280, 720, '#1e64c8');
    const probe: VideoProbe = {
      probe: vi.fn(async (blob: Blob) => {
        expect(blob.type).toBe('video/mp4');
        expect(blob.size).toBe(MP4.length);
        return { width: 1280, height: 720, duration: 12.34567, frame: poster };
      }),
    };
    const prepared = await prepareVideo(MP4, 'video/mp4', probe, nodeCanvas);
    expect(prepared).toMatchObject({
      mime: 'video/mp4',
      sha256: await sha256Hex(MP4),
      width: 1280,
      height: 720,
      duration: 12.346,
      poster: {
        dominantColor: '#1e64c8',
        thumbnail: { width: 512, height: 288, mime: 'image/jpeg' },
      },
    });
    expect(prepared.bytes).toBe(MP4);
    expect(poster.closed).toBe(true);
  });

  it('still prepares a file the probe cannot read, without a poster', async () => {
    const probe: VideoProbe = { probe: async () => Promise.reject(new Error('video_error 4')) };
    expect(await prepareVideo(MP4, 'video/mp4', probe, nodeCanvas)).toMatchObject({
      width: null,
      height: null,
      duration: null,
      poster: null,
      sha256: await sha256Hex(MP4),
    });
  });
});

describe('video item fields', () => {
  it('sets the kind from the page and merges the duration into the facts', () => {
    expect(videoItemFields(12.5)).toEqual({
      type: 'video',
      source_kind: 'video',
      source_kind_by: 'page',
      source_facts: { duration: 12.5 },
    });
    expect(videoItemFields(3, { minutes: 1 }).source_facts).toEqual({ minutes: 1, duration: 3 });
    expect(videoItemFields(null)).not.toHaveProperty('source_facts');
  });
});

describe('saveNewVideo with a screenshot instead of a poster', () => {
  const stack = new TestStack();

  it('keeps the screenshot as role screenshot and makes it the cover, with no thumbnail', async () => {
    const dev = new SimDevice(stack, `firefox-shot-${Math.random()}`, 'firefox');
    const acc = await dev.install.captureTarget();
    const probe: VideoProbe = { probe: async () => Promise.reject(new Error('no decoder')) };
    const prepared = await prepareVideo(MP4, 'video/mp4', probe, nodeCanvas);
    const canvas = createCanvas(320, 180);
    const g = canvas.getContext('2d');
    g.fillStyle = '#0ac81e';
    g.fillRect(0, 0, 320, 180);
    const shot = await prepareImage(
      new Uint8Array(await canvas.encode('png')),
      'image/png',
      nodeCanvas,
    );
    const itemId = uuid7();
    const ids = await saveNewVideo(
      acc,
      itemId,
      { pageUrl: PAGE, pageTitle: null },
      { prepared, acquisition: 'background_fetch', sourceUrl: FILE, screenshot: shot },
    );
    expect(ids.thumbnailId).toBeNull();
    const assets = await acc.store.rowsOfItem('assets', itemId);
    expect(assets.map((a) => a.role).sort()).toEqual(['original', 'screenshot']);
    expect(await acc.store.row('assets', ids.screenshotId!)).toMatchObject({
      role: 'screenshot',
      acquisition: 'screenshot',
      bucket: 'originals',
      mime: 'image/png',
    });
    expect(await acc.store.row('items', itemId)).toMatchObject({
      cover_asset_id: ids.screenshotId,
      dominant_color: '#0ac81e',
    });
  });
});

describe("the engine's status of a video", () => {
  const stack = new TestStack();

  /** A video item with an uploaded original whose bytes this device does not hold. */
  async function videoItem(original: Record<string, unknown> | null) {
    const dev = new SimDevice(stack, `firefox-status-${Math.random()}`, 'firefox');
    const acc = await dev.install.captureTarget();
    const itemId = uuid7();
    await acc.write('items', itemId, { type: 'video', source_url: PAGE });
    if (original) {
      await acc.write('assets', uuid7(), {
        item_id: itemId,
        role: 'original',
        bucket: 'originals',
        state: 'uploaded',
        origin_device_id: 'another-device',
        ...original,
      });
    }
    return acc.itemStatus(itemId);
  }

  it('reads a live video/* original as a stored video, not by the linked rule', async () => {
    // The linked rule needs no file, so the item would be complete here.
    expect(await videoItem({ mime: 'video/mp4' })).toMatchObject({
      content: 'not_downloaded',
      available_offline: false,
    });
  });

  it('keeps the linked rule without a live media original', async () => {
    expect((await videoItem(null)).content).toBe('complete_here');
    expect(
      (await videoItem({ mime: 'video/mp4', deleted_at: '2026-11-14T00:00:00Z' })).content,
    ).toBe('complete_here');
  });
});

describe('local commit of a stored video', () => {
  const stack = new TestStack();
  let user: ScenarioUser;
  const TIMEOUT = 60_000;

  beforeAll(async () => {
    user = await stack.createUser('video');
  });

  afterAll(async () => {
    if (user) await stack.deleteUser(user.id).catch(() => undefined);
  });

  it(
    'commits the item, the original and the poster thumbnail as the cover; uploads, keeps the bytes',
    async () => {
      const dev = new SimDevice(stack, 'firefox-video', 'firefox');
      const acc = await dev.install.signInWithPassword(user.email, user.password);
      const bytes = new Uint8Array([...MP4, ...new Uint8Array(4096).fill(3)]);
      const probe: VideoProbe = {
        probe: async () => ({
          width: 640,
          height: 360,
          duration: 4.2,
          frame: frame(640, 360, '#c83214'),
        }),
      };
      const prepared = await prepareVideo(bytes, 'video/mp4', probe, nodeCanvas);
      const itemId = uuid7();
      const { originalId, thumbnailId } = await saveNewVideo(
        acc,
        itemId,
        { pageUrl: PAGE, pageTitle: 'A short clip' },
        { prepared, acquisition: 'background_fetch', sourceUrl: FILE },
      );
      expect(thumbnailId).not.toBeNull();
      const ops = (await acc.store.outbox()).map((op) => `${op.entity}:${op.op}`);
      expect(ops).toEqual(['items:upsert', 'assets:upsert', 'assets:upsert', 'items:upsert']);
      expect(await acc.store.row('items', itemId)).toMatchObject({
        type: 'video',
        title: null,
        source_url: PAGE,
        source_title: 'A short clip',
        source_domain: 'clips.example.com',
        source_kind: 'video',
        source_kind_by: 'page',
        source_facts: { duration: 4.2 },
        cover_asset_id: thumbnailId,
        dominant_color: '#c83214',
      });
      expect(await acc.store.row('assets', originalId)).toMatchObject({
        role: 'original',
        mime: 'video/mp4',
        width: 640,
        height: 360,
        bytes: bytes.length,
        bucket: 'originals',
        source_image_url: FILE,
        storage_path: `${user.id}/${await sha256Hex(bytes)}`,
      });
      expect(await acc.store.row('assets', thumbnailId!)).toMatchObject({
        role: 'thumbnail',
        bucket: 'derived',
        width: 512,
        height: 288,
      });
      // A stored video's transcript comes from its file (the server's job); no row from here.
      expect(await acc.store.row('transcripts', itemId)).toBeFalsy();

      await acc.sync();
      await acc.upload();
      const server = await stack.select('assets', { item_id: `eq.${itemId}` });
      expect(server.find((a) => a.id === originalId)).toMatchObject({
        state: 'uploaded',
        mime: 'video/mp4',
        sha256: await sha256Hex(bytes),
      });
      expect(server.find((a) => a.id === thumbnailId)).toMatchObject({ state: 'uploaded' });
      // The saving device keeps the file, as it keeps an image's (Storage GC can ask it to
      // upload again).
      expect(await acc.store.hasBytes(originalId)).toBe(true);
      expect(await acc.store.hasBytes(thumbnailId!)).toBe(true);
      expect(await acc.store.uploads()).toEqual([]);
      const items = await stack.select('items', { id: `eq.${itemId}` });
      expect(items[0]).toMatchObject({ type: 'video', cover_asset_id: thumbnailId });
    },
    TIMEOUT,
  );
});
