// vitest:acquire (WP-1.1, docs/dev-plan/06): route selection and fallback for an image save, the
// srcset choice, the image check on fetched bytes, and the local commit (one transaction, then
// push and upload against the local stack).
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../blob/sha256';
import { nodeCanvas } from '../blob/test-canvas';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import {
  acquire,
  candidateUrls,
  imageMime,
  largestCandidate,
  looksPublic,
  needsHostPermission,
  originPattern,
  parseSrcset,
  permissionOrigins,
  planSteps,
  sniffImageMime,
  urlKind,
  type Executors,
  type Fetched,
} from './plan';
import {
  IMAGE_NOT_SAVED,
  attachImage,
  pendingImage,
  prepareImage,
  saveNewImage,
  saveWithoutImage,
} from './save';

const PAGE = 'https://shop.example.com/tables/walnut';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const HTML = new TextEncoder().encode('<!doctype html><title>Forbidden</title>');

const ok = (bytes: Uint8Array = PNG, contentType: string | null = 'image/png'): Fetched => ({
  ok: true,
  bytes,
  contentType,
});
const fail = (error: string): Fetched => ({ ok: false, error });

/** Executors that answer per step name and URL, and record the calls. */
function fake(answers: Record<string, Fetched | Error>) {
  const calls: string[] = [];
  const answer = async (key: string): Promise<Fetched> => {
    calls.push(key);
    const a = answers[key] ?? fail('unreachable');
    if (a instanceof Error) throw a;
    return a;
  };
  const run: Executors = {
    dataUrl: (url) => answer(`data_url ${url}`),
    pageFetch: (url) => answer(`page_fetch ${url}`),
    pageCanvas: (url) => answer(`page_canvas ${url}`),
    backgroundFetch: (url, credentials) => answer(`fetch_${credentials} ${url}`),
    serverFetch: (url) => answer(`server_fetch ${url}`),
  };
  return { run, calls };
}

describe('URL rules', () => {
  it('classifies URLs and finds cross-origin images', () => {
    expect(urlKind('data:image/png;base64,AAAA')).toBe('data');
    expect(urlKind('blob:https://shop.example.com/0b7e')).toBe('blob');
    expect(urlKind('HTTPS://cdn.example.com/a.jpg')).toBe('http');
    expect(urlKind('file:///tmp/a.png')).toBe('other');
    expect(needsHostPermission('https://cdn.example.com/a.jpg', PAGE)).toBe(true);
    expect(needsHostPermission('https://shop.example.com/a.jpg', PAGE)).toBe(false);
    // Another port is another origin.
    expect(needsHostPermission('https://shop.example.com:8443/a.jpg', PAGE)).toBe(true);
    expect(needsHostPermission('blob:https://shop.example.com/0b7e', PAGE)).toBe(false);
    expect(needsHostPermission('data:image/png;base64,AAAA', PAGE)).toBe(false);
    // No document (a drop from no known page): the image's own origin is needed.
    expect(needsHostPermission('https://cdn.example.com/a.jpg', null)).toBe(true);
    expect(needsHostPermission('data:image/png;base64,AAAA', null)).toBe(false);
  });

  it('builds match patterns without a port', () => {
    expect(originPattern('http://cdn.test:8123/img/a.png?x=1')).toBe('http://cdn.test/*');
    expect(originPattern('https://i.pximg.net/a.jpg')).toBe('https://i.pximg.net/*');
  });

  it('requests the image origin and the page origin (the Referer needs both)', () => {
    expect(permissionOrigins('https://cdn.example.com/a.jpg', PAGE)).toEqual([
      'https://cdn.example.com/*',
      'https://shop.example.com/*',
    ]);
    // Same host on another port: one pattern.
    expect(permissionOrigins('http://page.test:8443/a.png', 'http://page.test:80/p')).toEqual([
      'http://page.test/*',
    ]);
  });

  it('sends only URLs that can be public to fetch-url', () => {
    expect(looksPublic('https://upload.wikimedia.org/a.jpg')).toBe(true);
    expect(looksPublic('http://93.184.215.14/a.jpg')).toBe(true);
    for (const url of [
      'http://127.0.0.1:8080/a.png',
      'http://10.0.0.5/a.png',
      'http://192.168.1.2/a.png',
      'http://localhost/a.png',
      'http://cdn.test/a.png',
      'http://intranet/a.png',
      'http://[::1]/a.png',
      'https://cdn.example.com:8443/a.png',
      'ftp://cdn.example.com/a.png',
    ]) {
      expect(looksPublic(url), url).toBe(false);
    }
  });
});

describe('srcset', () => {
  it('parses width and density descriptors and resolves URLs', () => {
    expect(parseSrcset('a-400.jpg 400w, /img/a-800.jpg 800w,a-1600.jpg  1600w', PAGE)).toEqual([
      { url: 'https://shop.example.com/tables/a-400.jpg', w: 400, x: 1 },
      { url: 'https://shop.example.com/img/a-800.jpg', w: 800, x: 1 },
      { url: 'https://shop.example.com/tables/a-1600.jpg', w: 1600, x: 1 },
    ]);
    expect(parseSrcset('a.jpg, a@2x.jpg 2x', PAGE).map((c) => c.x)).toEqual([1, 2]);
  });

  it('keeps commas inside URLs and drops invalid candidates', () => {
    const set =
      'https://res.example.com/w_400,h_300/a.jpg 400w, https://res.example.com/w_1200,h_900/a.jpg 1200w, bad.jpg 12q';
    expect(parseSrcset(set, PAGE).map((c) => c.url)).toEqual([
      'https://res.example.com/w_400,h_300/a.jpg',
      'https://res.example.com/w_1200,h_900/a.jpg',
    ]);
  });

  it('picks the largest candidate: widths first, then densities', () => {
    const best = largestCandidate(parseSrcset('s.jpg 2x, m.jpg 800w, l.jpg 1600w', PAGE));
    expect(best?.url).toBe('https://shop.example.com/tables/l.jpg');
    expect(largestCandidate(parseSrcset('a.jpg 1x, b.jpg 3x, c.jpg 2x', PAGE))?.x).toBe(3);
    expect(largestCandidate([])).toBeNull();
  });

  it('tries the largest candidate, then the shown image, then the menu URL', () => {
    // A lazy image that has not loaded: currentSrc is empty (S2 D5).
    const lazy = candidateUrls('https://shop.example.com/w400.png', {
      srcsets: ['w400.png 400w, w800.png 800w, w1600.png 1600w'],
      baseUrl: PAGE,
      currentSrc: null,
    });
    expect(lazy).toEqual([
      'https://shop.example.com/tables/w1600.png',
      'https://shop.example.com/w400.png',
    ]);
    const picture = candidateUrls('https://shop.example.com/a.jpg', {
      srcsets: ['a-small.webp 480w', 'a.jpg 640w, a-big.jpg 1280w'],
      baseUrl: 'https://shop.example.com/',
      currentSrc: 'https://shop.example.com/a.jpg',
    });
    expect(picture).toEqual([
      'https://shop.example.com/a-big.jpg',
      'https://shop.example.com/a.jpg',
    ]);
    expect(candidateUrls('https://shop.example.com/a.jpg', null)).toEqual([
      'https://shop.example.com/a.jpg',
    ]);
  });

  it('takes candidates only from the source the browser shows (art direction: other crops)', () => {
    // Two matching <source> elements and the img: the browser shows the first source (wide crop).
    const art = {
      srcsets: ['wide-800.jpg 800w', 'square-1200.jpg 1200w, square-2400.jpg 2400w', 'f.jpg 3000w'],
      baseUrl: 'https://shop.example.com/',
    };
    const wide = 'https://shop.example.com/wide-800.jpg';
    expect(candidateUrls(wide, { ...art, currentSrc: wide })).toEqual([wide]);
    // Lazy, not loaded yet: the first matching source.
    expect(candidateUrls(wide, { ...art, currentSrc: null })).toEqual([wide]);
    // The browser shows the second source (the first type is not supported).
    const square = 'https://shop.example.com/square-1200.jpg';
    expect(candidateUrls(square, { ...art, currentSrc: square })).toEqual([
      'https://shop.example.com/square-2400.jpg',
      square,
    ]);
  });
});

describe('route plan', () => {
  const ctx = (granted: boolean) => ({ documentUrl: PAGE, granted });

  it('uses route 1 for data: and blob: images, with the canvas copy last for blob:', () => {
    expect(planSteps('data:image/png;base64,AAAA', ctx(false))).toEqual(['data_url']);
    expect(planSteps('blob:https://shop.example.com/0b7e', ctx(true))).toEqual([
      'page_fetch',
      'page_canvas',
    ]);
  });

  it('starts same-origin images in the page', () => {
    expect(planSteps('https://shop.example.com/a.jpg', ctx(false))).toEqual([
      'page_fetch',
      'fetch_omit',
      'server_fetch',
    ]);
    expect(planSteps('https://shop.example.com/a.jpg', ctx(true))).toEqual([
      'page_fetch',
      'fetch_include',
      'server_fetch',
    ]);
  });

  it('starts cross-origin images with route 2 when the origin is granted', () => {
    expect(planSteps('https://cdn.example.com/a.jpg', ctx(true))).toEqual([
      'fetch_include',
      'page_fetch',
      'server_fetch',
    ]);
  });

  it('tries routes 1, 2 without credentials, then 3 when access was denied', () => {
    expect(planSteps('https://cdn.example.com/a.jpg', ctx(false))).toEqual([
      'page_fetch',
      'fetch_omit',
      'server_fetch',
    ]);
    // fetch-url refuses private and test hosts, so the plan leaves route 3 out for them.
    expect(planSteps('http://cdn.test:8123/a.png', ctx(false))).toEqual([
      'page_fetch',
      'fetch_omit',
    ]);
  });

  describe('a URL the page chose (a preview image or an icon, fetched with no click)', () => {
    const page = (granted: boolean) => ({ ...ctx(granted), fromPage: true });

    it('fetches it from the event page without cookies, also when the origin is granted', () => {
      expect(planSteps('https://cdn.example.com/og.jpg', page(true))).toEqual([
        'fetch_omit',
        'page_fetch',
        'server_fetch',
      ]);
      expect(planSteps('https://shop.example.com/icon.png', page(true))).toEqual([
        'page_fetch',
        'fetch_omit',
        'server_fetch',
      ]);
      expect(planSteps('https://cdn.example.com/og.jpg', page(false))).toEqual([
        'page_fetch',
        'fetch_omit',
        'server_fetch',
      ]);
    });

    it.each([
      'http://192.168.1.1/cgi-bin/reboot',
      'http://localhost:8080/api/delete?id=1',
      'https://router.lan/apply',
      'http://[::1]/x.png',
      'https://cdn.example.com:8443/og.jpg',
    ])('never sends the event page to a private address: %s', (url) => {
      expect(planSteps(url, page(true))).toEqual(['page_fetch']);
      expect(planSteps(url, page(false))).toEqual(['page_fetch']);
    });

    it('acquire passes the rule on to the routes', async () => {
      const router = 'http://192.168.1.1/cgi-bin/reboot';
      const og = 'https://cdn.example.com/og.jpg';
      const { run, calls } = fake({ [`fetch_omit ${og}`]: ok() });
      expect((await acquire([router, og], page(true), run)).ok).toBe(true);
      expect(calls).toEqual([`page_fetch ${router}`, `fetch_omit ${og}`]);
    });
  });

  it('a right-clicked image keeps the routes with cookies and private addresses', () => {
    expect(planSteps('http://192.168.1.1/cam.jpg', ctx(true))).toEqual([
      'fetch_include',
      'page_fetch',
    ]);
  });
});

describe('acquire', () => {
  const CDN = 'https://cdn.example.com/a.jpg';

  it('returns route 2 bytes with cookies when the origin is granted', async () => {
    const { run, calls } = fake({ [`fetch_include ${CDN}`]: ok() });
    const result = await acquire([CDN], { documentUrl: PAGE, granted: true }, run);
    expect(result).toMatchObject({
      ok: true,
      url: CDN,
      step: 'fetch_include',
      acquisition: 'background_fetch',
      mime: 'image/png',
      attempts: [],
    });
    expect(calls).toEqual([`fetch_include ${CDN}`]);
  });

  it('gets a CORS-enabled image without credentials when access was denied', async () => {
    const { run, calls } = fake({
      [`page_fetch ${CDN}`]: fail('network TypeError'),
      [`fetch_omit ${CDN}`]: ok(),
    });
    const result = await acquire([CDN], { documentUrl: PAGE, granted: false }, run);
    expect(result).toMatchObject({ ok: true, step: 'fetch_omit', acquisition: 'background_fetch' });
    expect(calls).toEqual([`page_fetch ${CDN}`, `fetch_omit ${CDN}`]);
  });

  it('falls back to fetch-url for a public URL', async () => {
    const { run } = fake({
      [`fetch_include ${CDN}`]: fail('http_403'),
      [`page_fetch ${CDN}`]: fail('network'),
      [`server_fetch ${CDN}`]: ok(),
    });
    const result = await acquire([CDN], { documentUrl: PAGE, granted: true }, run);
    expect(result).toMatchObject({ ok: true, step: 'server_fetch', acquisition: 'server_fetch' });
    if (result.ok)
      expect(result.attempts.map((a) => a.step)).toEqual(['fetch_include', 'page_fetch']);
  });

  it('never accepts a page that is not an image', async () => {
    const { run } = fake({
      [`fetch_include ${CDN}`]: ok(HTML, 'text/html; charset=utf-8'),
      [`page_fetch ${CDN}`]: ok(HTML, 'image/jpeg'),
    });
    const result = await acquire([CDN], { documentUrl: PAGE, granted: true }, run);
    expect(result.ok).toBe(false);
    expect(result.attempts).toEqual([
      { url: CDN, step: 'fetch_include', error: 'not_image text/html; charset=utf-8' },
      { url: CDN, step: 'page_fetch', error: 'not_image image/jpeg' },
      { url: CDN, step: 'server_fetch', error: 'unreachable' },
    ]);
  });

  it('records thrown errors and reports every attempt when all routes fail', async () => {
    const { run } = fake({
      [`page_fetch ${CDN}`]: new Error('Missing host permission for the tab'),
    });
    const result = await acquire([CDN], { documentUrl: PAGE, granted: false }, run);
    expect(result).toEqual({
      ok: false,
      attempts: [
        { url: CDN, step: 'page_fetch', error: 'Missing host permission for the tab' },
        { url: CDN, step: 'fetch_omit', error: 'unreachable' },
        { url: CDN, step: 'server_fetch', error: 'unreachable' },
      ],
    });
  });

  it('copies a revoked blob: image from the canvas and labels it re-encoded', async () => {
    const blob = 'blob:https://shop.example.com/0b7e';
    const { run } = fake({
      [`page_fetch ${blob}`]: fail('network TypeError'),
      [`page_canvas ${blob}`]: ok(),
    });
    const result = await acquire([blob], { documentUrl: PAGE, granted: false }, run);
    expect(result).toMatchObject({ ok: true, acquisition: 'page_local_reencoded' });
  });

  it('falls back from the largest srcset candidate to the shown image', async () => {
    const big = 'https://shop.example.com/w1600.png';
    const shown = 'https://shop.example.com/w400.png';
    const { run, calls } = fake({
      [`page_fetch ${big}`]: fail('http_404'),
      [`page_fetch ${shown}`]: ok(),
    });
    const result = await acquire([big, shown], { documentUrl: PAGE, granted: false }, run);
    expect(result).toMatchObject({ ok: true, url: shown, step: 'page_fetch' });
    expect(calls).toEqual([
      `page_fetch ${big}`,
      `fetch_omit ${big}`,
      `server_fetch ${big}`,
      `page_fetch ${shown}`,
    ]);
  });
});

describe('image check', () => {
  it('sniffs image formats from the bytes', () => {
    const bytes = (...parts: (string | number[])[]) =>
      new Uint8Array(
        parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
      );
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageMime(bytes('GIF89a'))).toBe('image/gif');
    expect(sniffImageMime(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageMime(bytes([0, 0, 0, 0x1c], 'ftypavif'))).toBe('image/avif');
    expect(sniffImageMime(bytes([0, 0, 0, 0x18], 'ftypheic'))).toBe('image/heic');
    expect(sniffImageMime(bytes('<?xml version="1.0"?>\n<svg xmlns="x">'))).toBe('image/svg+xml');
    expect(sniffImageMime(HTML)).toBeNull();
  });

  it('accepts an unknown format only with an image content type', () => {
    const jxl = new Uint8Array([0xff, 0x0a, 1, 2]);
    expect(imageMime(jxl, 'image/jxl')).toBe('image/jxl');
    expect(imageMime(jxl, 'application/octet-stream')).toBeNull();
    expect(imageMime(HTML, 'image/svg+xml')).toBeNull();
    expect(imageMime(new Uint8Array(), 'image/png')).toBeNull();
    expect(imageMime(PNG, 'application/octet-stream')).toBe('image/png');
    // A declared type the bytes contradict: an error page sent as image/jpeg.
    expect(imageMime(new Uint8Array([1, 2, 3, 4]), 'image/jpeg')).toBeNull();
  });
});

/** An opaque or transparent PNG with a solid color. */
async function solidPng(width: number, height: number, color: string): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(await canvas.encode('png'));
}

describe('local commit', () => {
  const stack = new TestStack();
  let user: ScenarioUser;
  const TIMEOUT = 60_000;
  const source = { pageUrl: PAGE, pageTitle: 'Walnut side table' };

  beforeAll(async () => {
    user = await stack.createUser('acquire');
  });

  afterAll(async () => {
    if (user) await stack.deleteUser(user.id).catch(() => undefined);
  });

  it('prepares the thumbnail, size and dominant color; transparent images get WebP', async () => {
    const opaque = await prepareImage(
      await solidPng(1600, 1000, '#0a64c8'),
      'image/png',
      nodeCanvas,
    );
    expect(opaque).toMatchObject({ width: 1600, height: 1000, dominantColor: '#0a64c8' });
    expect(opaque.thumbnail).toMatchObject({ width: 512, height: 320, mime: 'image/jpeg' });
    const alpha = await prepareImage(
      await solidPng(300, 200, 'rgba(10,200,30,0.5)'),
      'image/png',
      nodeCanvas,
    );
    expect(alpha.thumbnail?.mime).toBe('image/webp');
    // Bytes that do not decode are still saved, without a thumbnail.
    const broken = await prepareImage(new Uint8Array([1, 2, 3]), 'image/x-unknown', nodeCanvas);
    expect(broken).toMatchObject({ thumbnail: null, width: null, dominantColor: null });
    expect(broken.sha256).toBe(await sha256Hex(new Uint8Array([1, 2, 3])));
  });

  it(
    'commits the item, both assets, their bytes and upload entries together, then uploads them',
    async () => {
      const dev = new SimDevice(stack, 'firefox', 'firefox');
      const acc = await dev.install.signInWithPassword(user.email, user.password);
      const png = await solidPng(800, 500, '#c83214');
      const prepared = await prepareImage(png, 'image/png', nodeCanvas);
      const itemId = uuid7();
      const url = 'https://cdn.example.com/table.png';
      const originalId = await saveNewImage(acc, itemId, source, {
        prepared,
        role: 'original',
        acquisition: 'background_fetch',
        sourceImageUrl: url,
      });

      const ops = (await acc.store.outbox()).map((op) => `${op.entity}:${op.op}`);
      expect(ops).toEqual(['items:upsert', 'assets:upsert', 'assets:upsert', 'items:upsert']);
      const assets = await acc.store.rowsOfItem('assets', itemId);
      expect(assets.map((a) => a.role).sort()).toEqual(['original', 'thumbnail']);
      for (const a of assets) expect(await acc.store.hasBytes(a.id)).toBe(true);
      expect((await acc.store.uploads()).map((u) => u.assetId).sort()).toEqual(
        assets.map((a) => a.id).sort(),
      );
      expect(await acc.store.row('items', itemId)).toMatchObject({
        type: 'image',
        captured_by: 'extension',
        source_url: PAGE,
        source_title: 'Walnut side table',
        source_domain: 'shop.example.com',
        cover_asset_id: originalId,
        dominant_color: '#c83214',
      });

      await acc.sync();
      await acc.upload();
      const server = await stack.select('assets', { item_id: `eq.${itemId}` });
      const original = server.find((a) => a.role === 'original')!;
      expect(original).toMatchObject({
        acquisition: 'background_fetch',
        source_image_url: url,
        mime: 'image/png',
        width: 800,
        height: 500,
        bytes: png.length,
        sha256: await sha256Hex(png),
        state: 'uploaded',
        bucket: 'originals',
      });
      expect(server.find((a) => a.role === 'thumbnail')).toMatchObject({
        state: 'uploaded',
        bucket: 'derived',
        width: 512,
        height: 320,
      });
      expect((await acc.itemStatus(itemId)).sync).toBe('synced');
    },
    TIMEOUT,
  );

  it('saves to the remembered collection, and to Inbox once that collection is deleted', async () => {
    const dev = new SimDevice(stack, 'firefox3', 'firefox');
    const acc = await dev.install.signInWithPassword(user.email, user.password);
    const collection = uuid7();
    await acc.write('collections', collection, { name: 'Apartment', sort_key: 'm' });
    await acc.write('user_settings', user.id, { default_collection_id: collection });
    const prepared = await prepareImage(await solidPng(64, 64, '#123456'), 'image/png', nodeCanvas);
    const file = {
      prepared,
      role: 'original' as const,
      acquisition: 'page_local',
      sourceImageUrl: null,
    };
    const first = uuid7();
    await saveNewImage(acc, first, source, file);
    const adds = await acc.store.rowsOfItem('item_collections', first);
    expect(adds.map((r) => r.collection_id)).toEqual([collection]);

    await acc.delete('collections', collection);
    const second = uuid7();
    await saveNewImage(acc, second, source, file);
    expect(await acc.store.rowsOfItem('item_collections', second)).toEqual([]);
  });

  it('keeps an item without a file with a notice, until a screenshot joins it', async () => {
    const dev = new SimDevice(stack, 'firefox2', 'firefox');
    const acc = await dev.install.captureTarget();
    const itemId = uuid7();
    await saveWithoutImage(acc, itemId, source, { srcUrl: 'https://cdn.example.com/x.png' });
    expect(await acc.store.row('items', itemId)).toMatchObject({ type: 'image' });
    expect(await acc.store.rowsOfItem('assets', itemId)).toEqual([]);
    expect(await acc.attention()).toEqual([IMAGE_NOT_SAVED]);
    expect(await pendingImage(acc, itemId)).toEqual({ srcUrl: 'https://cdn.example.com/x.png' });

    const shot = await prepareImage(await solidPng(240, 120, '#0ac81e'), 'image/png', nodeCanvas);
    const id = await attachImage(acc, itemId, {
      prepared: shot,
      role: 'screenshot',
      acquisition: 'screenshot',
      sourceImageUrl: null,
    });
    expect(await acc.store.row('assets', id)).toMatchObject({
      role: 'screenshot',
      acquisition: 'screenshot',
      bucket: 'originals',
      source_image_url: null,
    });
    expect(await acc.attention()).toEqual([]);
    expect(await pendingImage(acc, itemId)).toBeNull();
    expect((await acc.store.row('items', itemId))?.cover_asset_id).toBe(id);
  });
});
