import { describe, expect, test } from 'vitest';
import {
  backgroundUrl,
  enabledSites,
  imagePixelSize,
  meetsMinimum,
  minPx,
  parseConfig,
  siteOf,
  sitePatterns,
} from './rules';

const base = 'https://shop.example/page/';

describe('hover-save rules', () => {
  test('sites: hosts that are on, the www. host too', () => {
    expect(enabledSites({ 'b.example': true, 'a.example': true, 'off.example': false })).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(enabledSites(null)).toEqual([]);
    expect(enabledSites(['a.example'])).toEqual([]);
    expect(sitePatterns('a.example')).toEqual(['*://a.example/*', '*://www.a.example/*']);
    expect(siteOf('https://www.a.example:8443/x?y')).toBe('a.example');
    expect(siteOf('about:blank')).toBeNull();
  });

  test('config defaults', () => {
    expect(parseConfig(undefined)).toEqual({ sites: [], minPx: 200 });
    expect(parseConfig({ sites: ['a.example', 3], minPx: 0 })).toEqual({
      sites: ['a.example'],
      minPx: 0,
    });
    expect(minPx(-5)).toBe(200);
  });

  test('size: natural size, or the largest srcset candidate', () => {
    const img = { naturalWidth: 200, naturalHeight: 125, srcsets: [] as string[], baseUrl: base };
    expect(imagePixelSize(img)).toEqual({ width: 200, height: 125 });
    expect(meetsMinimum(imagePixelSize(img), 201)).toBe(false);
    const srcset = { ...img, srcsets: ['a.png 400w, b.png 1600w'] };
    expect(imagePixelSize(srcset)).toEqual({ width: 1600, height: 1000 });
    expect(meetsMinimum(imagePixelSize(srcset), 200)).toBe(true);
    const density = { ...img, srcsets: ['a.png 1x, b.png 2x'] };
    expect(imagePixelSize(density)).toEqual({ width: 400, height: 250 });
    // Not loaded yet (a lazy image): no size until it loads.
    expect(imagePixelSize({ ...img, naturalWidth: 0, naturalHeight: 0 })).toBeNull();
  });

  test('minimum: the longer side; 1 px images never', () => {
    expect(meetsMinimum({ width: 900, height: 120 }, 200)).toBe(true);
    expect(meetsMinimum({ width: 199, height: 150 }, 200)).toBe(false);
    expect(meetsMinimum({ width: 200, height: 200 }, 200)).toBe(true);
    expect(meetsMinimum({ width: 1, height: 1 }, 0)).toBe(false);
    expect(meetsMinimum({ width: 600, height: 1 }, 0)).toBe(false);
    expect(meetsMinimum(null, 0)).toBe(false);
  });

  test('CSS background images', () => {
    expect(backgroundUrl('url("img/a.png")', base)).toBe('https://shop.example/page/img/a.png');
    expect(backgroundUrl("url('/b.jpg'), url(c.jpg)", base)).toBe('https://shop.example/b.jpg');
    expect(backgroundUrl('url(data:image/png;base64,AAAA)', base)).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(backgroundUrl('linear-gradient(red, blue)', base)).toBeNull();
    expect(backgroundUrl('none', base)).toBeNull();
  });
});
