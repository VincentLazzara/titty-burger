// vitest:thumbnail (WP-0.6): tools/fixtures/thumbnail-cases through makeThumbnail.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from './sha256';
import { nodeCanvas } from './test-canvas';
import { REPO_ROOT } from './test-stack';
import { dominantColor, hasAlpha, makeThumbnail, thumbnailSize } from './thumbnail';

interface Case {
  id: string;
  file: string;
  mime: string;
  source_width: number;
  source_height: number;
  thumb_width: number;
  thumb_height: number;
  alpha: boolean;
  dominant_color: string;
  color_tolerance: number;
}

const DIR = join(REPO_ROOT, 'tools/fixtures/thumbnail-cases');
const fixture = JSON.parse(readFileSync(join(DIR, 'cases.json'), 'utf8')) as {
  max_side: number;
  cases: Case[];
};

function channels(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

describe('thumbnail-cases fixture', () => {
  it('uses the 512 px rule', () => {
    expect(fixture.max_side).toBe(512);
    expect(fixture.cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(fixture.cases)('$id', async (c) => {
    const input = new Blob([readFileSync(join(DIR, c.file))], { type: c.mime });
    const thumb = await makeThumbnail(input, nodeCanvas);

    expect(thumb.source).toEqual({ width: c.source_width, height: c.source_height });
    expect({ width: thumb.width, height: thumb.height }).toEqual({
      width: c.thumb_width,
      height: c.thumb_height,
    });
    expect(Math.max(thumb.width, thumb.height)).toBeLessThanOrEqual(512);
    expect(thumb.mime).toBe(c.alpha ? 'image/webp' : 'image/jpeg');

    expect(thumb.dominantColor).toMatch(/^#[0-9a-f]{6}$/);
    const got = channels(thumb.dominantColor!);
    const want = channels(c.dominant_color);
    got.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThanOrEqual(c.color_tolerance));

    expect(thumb.bytes).toBe(thumb.blob.size);
    expect(thumb.sha256).toBe(await sha256Hex(thumb.blob));
    const decoded = await nodeCanvas.decode(thumb.blob);
    expect([decoded.width, decoded.height]).toEqual([c.thumb_width, c.thumb_height]);
  });
});

describe('thumbnailSize', () => {
  it('never upscales', () => {
    expect(thumbnailSize(320, 200)).toEqual({ width: 320, height: 200 });
    expect(thumbnailSize(512, 512)).toEqual({ width: 512, height: 512 });
  });

  it('rounds half up and keeps at least 1 px', () => {
    expect(thumbnailSize(1024, 333)).toEqual({ width: 512, height: 167 });
    expect(thumbnailSize(3000, 120)).toEqual({ width: 512, height: 20 });
    expect(thumbnailSize(10000, 1)).toEqual({ width: 512, height: 1 });
    expect(thumbnailSize(900, 1800)).toEqual({ width: 256, height: 512 });
  });
});

describe('dominantColor', () => {
  const px = (...rgba: number[][]) => Uint8ClampedArray.from(rgba.flat());

  it('takes the fullest bucket and its mean', () => {
    expect(dominantColor(px([200, 56, 40, 255], [202, 58, 42, 255], [0, 0, 255, 255]))).toBe(
      '#c93929',
    );
  });

  it('skips pixels with alpha below 128', () => {
    expect(dominantColor(px([0, 0, 255, 127], [0, 0, 255, 0], [10, 200, 10, 128]))).toBe('#0ac80a');
    expect(dominantColor(px([1, 2, 3, 0]))).toBeNull();
  });

  it('breaks a tie with the lowest bucket key', () => {
    expect(dominantColor(px([255, 0, 0, 255], [0, 0, 255, 255]))).toBe('#0000ff');
  });

  it('hasAlpha sees any pixel that is not opaque', () => {
    expect(hasAlpha(px([1, 1, 1, 255], [1, 1, 1, 254]))).toBe(true);
    expect(hasAlpha(px([1, 1, 1, 255]))).toBe(false);
  });
});
