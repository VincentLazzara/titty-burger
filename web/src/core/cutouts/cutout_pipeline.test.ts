// One cut-out, start to end (WP-10.18): the cover's size is read from its header before anything
// decodes it, so a decompression bomb or a format the pipeline cannot measure fails for good (the
// card keeps the original) and never reaches createImageBitmap. A plain cover goes through with
// the tiny segmenter and comes out as a square: 1024 px for a large subject, smaller for a small
// one, so the subject is never upscaled past its source (QA #9). A fresh segment also gives the raw
// cut-out (the cover's RGB with the mask's alpha, working size; ADR-0021 §1); a stored cut-out of
// the same shape gives the mask instead, with no segmenter call and no new raw cut-out (WP-10.63).
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { cutout, type ImageBackend } from './pipeline';
import { tinySegmenter, type Segmenter } from './segmenter';
import { CutoutError, fitInside, MAX_SOURCE_PIXELS, MIN_OUTPUT_SIDE } from './treatment';

function backend() {
  const calls = { decode: 0 };
  const b: ImageBackend = {
    async decode(blob, maxSide) {
      calls.decode++;
      const img = await loadImage(Buffer.from(await blob.arrayBuffer()));
      const [w, h] = fitInside(img.width, img.height, maxSide);
      const ctx = createCanvas(w, h).getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      return {
        img: { width: w, height: h, data: new Uint8ClampedArray(data) },
        sourceWidth: img.width,
        sourceHeight: img.height,
      };
    },
    async encode(img, mime) {
      const canvas = createCanvas(img.width, img.height);
      const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      canvas.getContext('2d').putImageData(data, 0, 0);
      const buf =
        mime === 'image/webp'
          ? canvas.encodeSync('webp', 100)
          : mime === 'image/jpeg'
            ? canvas.encodeSync('jpeg', 92)
            : canvas.encodeSync('png');
      return new Blob([new Uint8Array(buf)], { type: mime });
    },
  };
  return { backend: b, calls };
}

const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];

async function failure(p: Promise<unknown>): Promise<CutoutError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof CutoutError) return e;
    throw e;
  }
  throw new Error('expected a CutoutError');
}

describe('cutout', () => {
  it('refuses a picture whose header is over the pixel limit before decoding it', async () => {
    const side = Math.ceil(Math.sqrt(MAX_SOURCE_PIXELS)) + 1;
    const bomb = Uint8Array.from([
      ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      ...be32(13),
      ...[73, 72, 68, 82],
      ...be32(side),
      ...be32(side),
      ...[8, 6, 0, 0, 0],
      ...new Array(64).fill(0),
    ]);
    const { backend: b, calls } = backend();
    const e = await failure(cutout(new Blob([bomb]), {}, tinySegmenter, b));
    expect([e.code, e.retryable]).toEqual(['too_large', false]);
    expect(calls.decode).toBe(0);
  });

  it('does not decode a picture it cannot measure', async () => {
    const { backend: b, calls } = backend();
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>']);
    const e = await failure(cutout(svg, {}, tinySegmenter, b));
    expect([e.code, e.retryable]).toEqual(['decode_failed', false]);
    expect(calls.decode).toBe(0);
  });

  const plain = (w: number, h: number, box: [number, number, number, number]) => {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#204080';
    ctx.fillRect(box[0], box[1], box[2] - box[0], box[3] - box[1]);
    return new Blob([new Uint8Array(canvas.encodeSync('png'))]);
  };

  it('cuts out a large cover into a 1024 px square', async () => {
    const { backend: b, calls } = backend();
    const r = await cutout(plain(1500, 1000, [300, 150, 1200, 850]), {}, tinySegmenter, b);
    expect([r.width, r.height]).toEqual([1024, 1024]);
    expect(r.area).toBeGreaterThan(0.1);
    expect(calls.decode).toBeGreaterThanOrEqual(1);
  });

  it('cuts out a small cover into a smaller square instead of upscaling it', async () => {
    const { backend: b } = backend();
    const r = await cutout(plain(300, 200, [100, 50, 200, 150]), {}, tinySegmenter, b);
    expect(r.width).toBe(r.height);
    expect(r.width).toBeLessThan(1024);
    expect(r.width).toBe(MIN_OUTPUT_SIDE);
  });

  /** The tiny segmenter, counted. */
  const counted = () => {
    const seen = { calls: 0 };
    const seg: Segmenter = {
      name: 'counted',
      segment: async (img) => {
        seen.calls++;
        return tinySegmenter.segment(img);
      },
    };
    return { seg, seen };
  };

  const pixels = async (blob: Blob) => {
    const img = await loadImage(Buffer.from(await blob.arrayBuffer()));
    const ctx = createCanvas(img.width, img.height).getContext('2d');
    ctx.drawImage(img, 0, 0);
    return {
      width: img.width,
      height: img.height,
      at: (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data,
    };
  };

  it('a fresh segment gives the raw cut-out: the cover RGB, the mask as alpha, at the working size', async () => {
    const { backend: b } = backend();
    const r = await cutout(plain(1500, 1000, [300, 150, 1200, 850]), {}, tinySegmenter, b);
    expect(r.raw).toMatchObject({ width: 1500, height: 1000 });
    expect(['image/webp', 'image/png']).toContain(r.raw!.mime);
    const raw = await pixels(r.raw!.blob);
    expect([raw.width, raw.height]).toEqual([1500, 1000]);
    expect(Array.from(raw.at(700, 500))).toEqual([0x20, 0x40, 0x80, 255]); // SHOP-07
    expect(raw.at(10, 10)[3]).toBe(0);
  });

  it('a stored cut-out of the same shape gives the mask: no segment, no new cut-out', async () => {
    const { backend: b } = backend();
    const cover = plain(1500, 1000, [300, 150, 1200, 850]);
    const first = await cutout(cover, {}, tinySegmenter, b);
    const { seg, seen } = counted();
    const again = await cutout(cover, { padding_pct: 6 }, seg, b, undefined, first.raw!.blob);
    expect(seen.calls).toBe(0);
    expect(again.raw).toBeUndefined();
    expect(again.timings.mask).toBeDefined();
    expect(again.width).toBe(again.height);
  });

  it('a stored cut-out of another shape, or one that does not decode, is passed over', async () => {
    const { backend: b } = backend();
    const other = await cutout(plain(600, 600, [200, 200, 400, 400]), {}, tinySegmenter, b);
    const { seg, seen } = counted();
    const cover = plain(1500, 1000, [300, 150, 1200, 850]);
    const r = await cutout(cover, {}, seg, b, undefined, other.raw!.blob);
    expect(seen.calls).toBe(1);
    expect(r.raw).toBeDefined();
    await cutout(cover, {}, seg, b, undefined, new Blob(['not a picture']));
    expect(seen.calls).toBe(2);
  });
});
