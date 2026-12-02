// @vitest-environment jsdom
// vitest:picker_candidates (WP-2.17, docs/dev-plan/06 "Multi-image picker"): the page scan in
// jsdom, then the candidate rules: largest srcset candidate, <picture> sources, CSS backgrounds,
// og:image, no tracking pixels, the minimum size, each normalized URL once, and the origins the
// Save click requests.
import { beforeEach, describe, expect, test } from 'vitest';
import { buildTiles, normalizeImageUrl, requestOrigins } from './candidates';
import { scanPage, type ScanEntry } from './scan';

const PAGE = 'https://shop.example.com/gallery';

function entry(fields: Partial<ScanEntry>): ScanEntry {
  return {
    token: `t-${Math.random()}`,
    kind: 'img',
    srcUrl: '',
    srcsets: [],
    baseUrl: PAGE,
    currentSrc: null,
    src: null,
    width: null,
    height: null,
    alt: '',
    preview: null,
    ...fields,
  };
}

const img = (url: string, width: number | null, height: number | null, more = {}) =>
  entry({ srcUrl: url, currentSrc: url, src: url, width, height, ...more });

describe('buildTiles', () => {
  test('the largest srcset candidate is tried first and gives the size', () => {
    const [tile] = buildTiles(
      [
        img('https://shop.example.com/a-400.jpg', 400, 250, {
          srcsets: ['a-400.jpg 400w, a-800.jpg 800w, a-1600.jpg 1600w'],
        }),
      ],
      200,
    );
    expect(tile.urls).toEqual([
      'https://shop.example.com/a-1600.jpg',
      'https://shop.example.com/a-400.jpg',
    ]);
    expect(tile).toMatchObject({ width: 1600, height: 1000, onPage: true });
    // The grid shows the smaller file the page shows.
    expect(tile.preview).toBe('https://shop.example.com/a-400.jpg');
  });

  test('a <picture> uses the source that holds currentSrc, not another crop', () => {
    const [tile] = buildTiles(
      [
        img('https://shop.example.com/wide-1x.jpg', 600, 300, {
          srcsets: ['tall-1x.jpg 1x, tall-2x.jpg 2x', 'wide-1x.jpg 1x, wide-2x.jpg 2x'],
        }),
      ],
      200,
    );
    expect(tile.urls[0]).toBe('https://shop.example.com/wide-2x.jpg');
  });

  test('tracking pixels and images below the minimum size are dropped; unknown sizes stay', () => {
    const tiles = buildTiles(
      [
        img('https://t.example.net/pixel.gif', 1, 1),
        img('https://shop.example.com/spacer.gif', 600, 1),
        img('https://shop.example.com/icon.png', 24, 24),
        img('https://shop.example.com/thumb.png', 150, 180),
        img('https://shop.example.com/banner.png', 600, 120),
        img('https://shop.example.com/lazy.png', null, null),
      ],
      200,
    );
    expect(tiles.map((t) => t.srcUrl.split('/').pop())).toEqual(['banner.png', 'lazy.png']);
    // The longer side counts: a minimum of 0 keeps the icon, never the pixels.
    expect(
      buildTiles([img('https://shop.example.com/icon.png', 24, 24)], 0).map((t) => t.key),
    ).toEqual(['https://shop.example.com/icon.png']);
    expect(buildTiles([img('https://t.example.net/pixel.gif', 1, 1)], 0)).toEqual([]);
  });

  test('a small shown image with a large srcset candidate is kept', () => {
    const tiles = buildTiles(
      [img('https://shop.example.com/s.jpg', 120, 80, { srcsets: ['s.jpg 120w, l.jpg 1200w'] })],
      200,
    );
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({ width: 1200, height: 800 });
  });

  test('each normalized URL once: the first in page order wins, so an img beats og:image', () => {
    const tiles = buildTiles(
      [
        img('https://shop.example.com/a.jpg', 800, 600, { token: 'first' }),
        img('https://SHOP.example.com:443/a.jpg#zoom', 800, 600, { token: 'second' }),
        entry({ kind: 'og', srcUrl: 'https://shop.example.com/a.jpg', width: 800, height: 600 }),
        entry({ kind: 'og', srcUrl: 'https://shop.example.com/og.jpg', width: 1200, height: 630 }),
        entry({ kind: 'background', srcUrl: 'https://shop.example.com/bg.jpg' }),
      ],
      200,
    );
    expect(tiles.map((t) => [t.token, t.kind])).toEqual([
      ['first', 'img'],
      [expect.any(String), 'og'],
      [expect.any(String), 'background'],
    ]);
    expect(tiles[1]).toMatchObject({ onPage: false, key: 'https://shop.example.com/og.jpg' });
    expect(tiles[2].onPage).toBe(true);
    // Another query is another file.
    expect(normalizeImageUrl('https://shop.example.com/a.jpg?w=2')).not.toBe(
      normalizeImageUrl('https://shop.example.com/a.jpg'),
    );
  });

  test('blob: images use the data: preview; other schemes are not offered', () => {
    const tiles = buildTiles(
      [
        img('blob:https://shop.example.com/0b7e', 320, 200, {
          preview: 'data:image/png;base64,AA',
        }),
        img('blob:https://shop.example.com/1c8f', 320, 200),
        img('data:image/png;base64,iVBORw0KGgo=', 320, 200),
        img('chrome://branding/icon.png', 320, 200),
      ],
      200,
    );
    expect(tiles.map((t) => t.preview)).toEqual([
      'data:image/png;base64,AA',
      null,
      'data:image/png;base64,iVBORw0KGgo=',
    ]);
  });
});

describe('requestOrigins', () => {
  test('cross-origin http(s) URLs ask for their origin and the page; others ask nothing', () => {
    const tiles = buildTiles(
      [
        img('https://shop.example.com/a.jpg', 800, 600),
        img('https://cdn.example.net/b.jpg', 800, 600),
        img('https://img.example.org/c.jpg', 800, 600),
        img('data:image/png;base64,iVBORw0KGgo=', 800, 600),
      ],
      200,
    );
    expect(requestOrigins(tiles.slice(0, 1), PAGE)).toEqual([]);
    expect(requestOrigins(tiles, PAGE)).toEqual([
      'https://cdn.example.net/*',
      'https://img.example.org/*',
      'https://shop.example.com/*',
    ]);
  });
});

describe('scanPage (jsdom)', () => {
  const LIMITS = { maxElements: 1000, probeMs: 20, previewPx: 240 };

  function loaded(el: HTMLImageElement, width: number, height: number) {
    Object.defineProperty(el, 'complete', { value: true });
    Object.defineProperty(el, 'naturalWidth', { value: width });
    Object.defineProperty(el, 'naturalHeight', { value: height });
    Object.defineProperty(el, 'currentSrc', { value: el.src });
  }

  beforeEach(() => {
    const matchMedia = (query: string) => ({ matches: query !== '(max-width: 1px)' });
    Object.assign(globalThis, { matchMedia });
    Object.assign(window, { matchMedia });
    document.head.innerHTML =
      '<title>Gallery</title><meta property="og:image" content="/og.jpg">' +
      '<meta name="description" content="not an image">';
    document.body.innerHTML = `
      <img id="a" src="/a.jpg" alt="Chair">
      <picture>
        <source media="(max-width: 1px)" srcset="/never.jpg 1x">
        <source type="image/x-unknown" srcset="/unknown.jpg 1x">
        <source srcset="/p-1x.jpg 1x, /p-2x.jpg 2x">
        <img id="p" src="/p-fallback.jpg">
      </picture>
      <img id="lazy" loading="lazy" width="300" height="200" data-src="/later.jpg"
        srcset="/l-600.jpg 600w, /l-1200.jpg 1200w">
      <img id="empty">
      <div id="bg" style="background-image: url('/bg.jpg')"></div>`;
    loaded(document.getElementById('a') as HTMLImageElement, 640, 480);
  });

  test('finds img, picture, background and og:image candidates and keeps their elements', async () => {
    const result = await scanPage('scan1', LIMITS);
    expect(result).toMatchObject({ title: 'Gallery', url: location.href });
    const byKind = result.entries.map((e) => [e.kind, e.srcUrl]);
    const base = location.origin;
    expect(byKind).toEqual([
      ['img', `${base}/a.jpg`],
      ['img', `${base}/p-fallback.jpg`],
      ['img', ''],
      ['background', `${base}/bg.jpg`],
      ['og', `${base}/og.jpg`],
    ]);
    const [a, p, lazy, bg, og] = result.entries;
    expect(a).toMatchObject({ width: 640, height: 480, alt: 'Chair' });
    expect(p.srcsets).toEqual(['/p-1x.jpg 1x, /p-2x.jpg 2x']);
    // Not loaded: the attributes give a size until the image loads.
    expect(lazy).toMatchObject({ width: 300, height: 200, srcsets: [expect.any(String)] });
    expect(bg.width).toBeNull();
    const scope = globalThis as unknown as { saverTargets: Map<string, Element> };
    expect(scope.saverTargets.get(a.token)?.id).toBe('a');
    expect(scope.saverTargets.get(bg.token)?.id).toBe('bg');
    expect(scope.saverTargets.has(og.token)).toBe(false);

    const tiles = buildTiles(result.entries, 200);
    expect(tiles.map((t) => t.urls[0].replace(base, ''))).toEqual([
      '/a.jpg',
      '/p-2x.jpg',
      '/l-1200.jpg',
      '/bg.jpg',
      '/og.jpg',
    ]);
  });
});
