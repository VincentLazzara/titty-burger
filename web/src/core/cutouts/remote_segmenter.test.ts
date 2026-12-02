// vitest:remote_segmenter (WP-10.63, ADR-0021 §2): the hosted segmenter. It sends the working
// image as a JPEG, takes only the mask's alpha (or grey level, for fal's mask_only picture) and
// resizes a mask of the same shape to the working size; a mask of another shape is refused. The
// cutout function's answers map to the codes the queue acts on: superseded, the daily cap with its
// time, busy, the service not available, an unreadable or too large picture (for good), and any
// other failure (passing).
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import type { ImageBackend } from './pipeline';
import {
  BUSY_DEFAULT_MS,
  UNAVAILABLE_MS,
  alphaOf,
  cutoutReply,
  dataUri,
  pngFromDataUri,
  remoteSegmenter,
} from './remote';
import { CutoutError, fitInside, READ_MESSAGE, TOO_LARGE_MESSAGE, type Rgba } from './treatment';

const backend: ImageBackend = {
  async decode(blob, maxSide) {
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
  async encode(img, mime, quality = 1) {
    const canvas = createCanvas(img.width, img.height);
    canvas
      .getContext('2d')
      .putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const buf =
      mime === 'image/jpeg'
        ? canvas.encodeSync('jpeg', Math.round(quality * 100))
        : mime === 'image/webp'
          ? canvas.encodeSync('webp', 100)
          : canvas.encodeSync('png');
    return new Blob([new Uint8Array(buf)], { type: mime });
  },
};

function image(w: number, h: number, px: (x: number, y: number) => number[]): Rgba {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data.set(px(x, y), (y * w + x) * 4);
  }
  return { width: w, height: h, data };
}

/** A PNG of `img`. */
const png = (img: Rgba) => backend.encode(img, 'image/png') as Promise<Blob>;

const inBox = (x: number, y: number) => x >= 20 && x < 60 && y >= 10 && y < 30;

async function failure(p: Promise<unknown> | (() => unknown)): Promise<CutoutError> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    if (e instanceof CutoutError) return e;
    throw e;
  }
  throw new Error('expected a CutoutError');
}

describe('alphaOf', () => {
  it("takes a cut-out's alpha, or a grey mask's level when it has no transparency", () => {
    const cut = image(4, 2, (x) => [10, 20, 30, x * 60]);
    expect(Array.from(alphaOf(cut, 4, 2, 'auto')!)).toEqual([0, 60, 120, 180, 0, 60, 120, 180]);
    const grey = image(4, 2, (x) => [x * 60, x * 60, x * 60, 255]);
    expect(Array.from(alphaOf(grey, 4, 2, 'auto')!)).toEqual([0, 60, 120, 180, 0, 60, 120, 180]);
    // A stored cut-out is read for its alpha only, even when it is all opaque.
    expect(Array.from(alphaOf(grey, 4, 2, 'alpha')!)).toEqual(new Array(8).fill(255));
  });

  it('resizes a mask of the same shape, and refuses one of another shape', () => {
    const half = image(40, 20, (x) => (x < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const big = alphaOf(half, 80, 40, 'auto')!;
    expect(big.length).toBe(80 * 40);
    expect(big[0]).toBe(0);
    expect(big[79]).toBe(255);
    expect(alphaOf(half, 81, 40, 'auto')).not.toBeNull(); // rounding of one side
    expect(alphaOf(half, 40, 40, 'auto')).toBeNull();
  });
});

describe('remoteSegmenter', () => {
  it('sends the working image as a JPEG and reads the mask back at its size', async () => {
    const work = image(80, 40, (x, y) => (inBox(x, y) ? [200, 30, 30, 255] : [255, 255, 255, 255]));
    const sent: Blob[] = [];
    const seg = remoteSegmenter(async (jpeg) => {
      sent.push(jpeg);
      // fal's mask at half the size (its operating resolution), grey: white is the subject.
      return png(
        image(40, 20, (x, y) => (inBox(x * 2, y * 2) ? [255, 255, 255, 255] : [0, 0, 0, 255])),
      );
    }, backend);
    const alpha = await seg.segment(work);
    expect(seg.name).toBe('fal-birefnet-v2');
    expect(sent[0].type).toBe('image/jpeg');
    const back = await loadImage(Buffer.from(await sent[0].arrayBuffer()));
    expect([back.width, back.height]).toEqual([80, 40]);
    expect(alpha.length).toBe(80 * 40);
    expect(alpha[20 * 80 + 40]).toBe(255);
    expect(alpha[0]).toBe(0);
  });

  it('a mask of another shape, or no picture at all, is a passing failure of the service', async () => {
    const work = image(80, 40, () => [255, 255, 255, 255]);
    const square = remoteSegmenter(async () => png(image(30, 30, () => [0, 0, 0, 255])), backend);
    expect((await failure(square.segment(work))).code).toBe('service_failed');
    const junk = remoteSegmenter(async () => new Blob(['nope'], { type: 'image/png' }), backend);
    const e = await failure(junk.segment(work));
    expect([e.code, e.retryable]).toEqual(['service_failed', true]);
  });

  it("passes the service's own error through", async () => {
    const seg = remoteSegmenter(async () => {
      throw new CutoutError('superseded', 'gone', false);
    }, backend);
    expect((await failure(seg.segment(image(4, 4, () => [1, 2, 3, 255])))).code).toBe('superseded');
  });
});

describe("the cutout function's answers", () => {
  const NOW = Date.parse('2026-11-16T15:30:00Z');

  it('200: the mask PNG from its data URI', async () => {
    const mask = await png(image(3, 2, () => [255, 255, 255, 255]));
    const uri = await dataUri(mask, 'image/png');
    const blob = cutoutReply(200, { mask: uri, width: 3, height: 2, remaining: 299 }, NOW);
    expect(blob.type).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      new Uint8Array(await mask.arrayBuffer()),
    );
    const e = await failure(() => cutoutReply(200, { mask: 'data:image/png;base64,AAAA' }, NOW));
    expect([e.code, e.retryable]).toEqual(['service_failed', true]);
  });

  it('maps each refusal to what the queue does with it', async () => {
    const code = async (status: number, body: unknown) => {
      const e = await failure(() => cutoutReply(status, body, NOW));
      return [e.code, e.retryable, e.retryAt ?? null, e.message];
    };
    expect((await code(409, { error: 'superseded' })).slice(0, 2)).toEqual(['superseded', false]);
    const at = '2026-11-17T00:00:00Z';
    expect((await code(429, { error: 'daily_cap', retry_at: at })).slice(0, 3)).toEqual([
      'daily_cap',
      true,
      Date.parse(at),
    ]);
    // No time given: the next UTC midnight.
    expect((await code(429, { error: 'daily_cap' }))[2]).toBe(Date.parse('2026-11-17T00:00:00Z'));
    expect((await code(429, { error: 'busy', retry_after_s: 20 }))[2]).toBe(NOW + 20_000);
    expect((await code(429, { error: 'busy' }))[2]).toBe(NOW + BUSY_DEFAULT_MS);
    expect((await code(503, { error: 'cutout_unavailable' })).slice(0, 3)).toEqual([
      'service_unavailable',
      true,
      NOW + UNAVAILABLE_MS,
    ]);
    expect(await code(422, { error: 'unreadable', retryable: false })).toEqual([
      'decode_failed',
      false,
      null,
      READ_MESSAGE,
    ]);
    expect(await code(422, { error: 'too_large', retryable: false })).toEqual([
      'too_large',
      false,
      null,
      TOO_LARGE_MESSAGE,
    ]);
    for (const [status, error] of [
      [502, 'cutout_failed'],
      [504, 'timeout'],
      [502, 'bad_output'],
    ] as const) {
      const [c, retryable, , message] = await code(status, { error, retryable: true });
      expect([c, retryable]).toEqual(['service_failed', true]);
      expect(message).toContain(error);
    }
    // Not JSON at all (a gateway's page): passing.
    expect((await code(500, null)).slice(0, 2)).toEqual(['service_failed', true]);
  });

  it('reads only a PNG data URI', () => {
    expect(pngFromDataUri('data:image/jpeg;base64,/9j/')).toBeNull();
    expect(pngFromDataUri(42)).toBeNull();
    expect(pngFromDataUri('data:image/png;base64,!!')).toBeNull();
  });
});
