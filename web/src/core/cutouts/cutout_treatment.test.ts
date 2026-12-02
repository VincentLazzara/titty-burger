// vitest:cutout_treatment (WP-10.18, ADR-0014 §3): the browser's port of the worker's polish
// treatment. Mask cleanup and params read tools/fixtures/cutout-treatment-cases.json, written from
// worker/saver_worker/handlers/polish.py (tools/cutout_fixture.py), so both layers agree. The
// composition is transparent and square (1024 px at most), the subject keeps its pixels' color,
// and the shadow sits under it. Subjects are sized by their area, so items from different shops
// read the same size (QA #5), and never upscaled past their source: the canvas shrinks instead
// (QA #9).
import { describe, expect, it } from 'vitest';
import { readFixture } from '../../test/fixtures';
import { tinyMask, tinySegmenter } from './segmenter';
import {
  CutoutError,
  DEFAULT_PADDING_PCT,
  FOOTPRINT_ROWS,
  HOLE_FRACTION,
  LONG_SIDE_LIMIT,
  MAX_LONG_SIDE,
  MIN_OUTPUT_SIDE,
  TARGET_SIZE,
  MASK_MESSAGE,
  MAX_AREA,
  MAX_PADDING_PCT,
  MIN_AREA,
  MIN_STD,
  OUTPUT_SIDE,
  PART_FRACTION,
  SHADOWS,
  SHADOW_SHAPES,
  SUBJECT_ALPHA,
  area,
  cleanMask,
  compose,
  flattenOnWhite,
  gaussian,
  guard,
  isFlat,
  keepsCore,
  polishParams,
  render,
  resample,
  sizeShare,
  type Rgba,
} from './treatment';

interface MaskCase {
  name: string;
  alpha: string[];
  subject: string[];
  area: number;
}
interface Fixture {
  constants: Record<string, unknown>;
  clean_mask: MaskCase[];
  params: { params: Record<string, unknown>; padding_pct: number; shadow: string }[];
}
const fixture = readFixture<Fixture>('cutout-treatment-cases.json');

const ALPHA: Record<string, number> = { '#': 255, '+': 140, '-': 100, '.': 0 };

function image(width: number, height: number, paint: (x: number, y: number) => number[]): Rgba {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = paint(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const at = (img: Rgba, x: number, y: number) =>
  Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

/** A product photo: a two-tone box on a white backdrop. */
function product(w: number, h: number, box: [number, number, number, number]): Rgba {
  const [x0, y0, x1, y1] = box;
  return image(w, h, (x, y) =>
    x >= x0 && x < x1 && y >= y0 && y < y1
      ? y < (y0 + y1) / 2
        ? [200, 40, 30]
        : [20, 90, 160]
      : [255, 255, 255],
  );
}

describe('the worker constants', () => {
  it('are the same in both layers', () => {
    const c = fixture.constants;
    expect({
      SUBJECT_ALPHA,
      MIN_STD,
      MIN_AREA,
      MAX_AREA,
      HOLE_FRACTION,
      PART_FRACTION,
      FOOTPRINT_ROWS,
      DEFAULT_PADDING_PCT,
      MAX_PADDING_PCT,
      MASK_MESSAGE,
    }).toEqual({
      SUBJECT_ALPHA: c.SUBJECT_ALPHA,
      MIN_STD: c.MIN_STD,
      MIN_AREA: c.MIN_AREA,
      MAX_AREA: c.MAX_AREA,
      HOLE_FRACTION: c.HOLE_FRACTION,
      PART_FRACTION: c.PART_FRACTION,
      FOOTPRINT_ROWS: c.FOOTPRINT_ROWS,
      DEFAULT_PADDING_PCT: c.DEFAULT_PADDING_PCT,
      MAX_PADDING_PCT: c.MAX_PADDING_PCT,
      MASK_MESSAGE: c.MASK_MESSAGE,
    });
    expect(SHADOW_SHAPES.map((s) => [...s])).toEqual(c.SHADOW_SHAPES);
    expect(Object.fromEntries(Object.entries(SHADOWS).map(([k, v]) => [k, [...v]]))).toEqual(
      c.SHADOWS,
    );
  });
});

describe('polishParams', () => {
  for (const c of fixture.params) {
    it(`reads ${JSON.stringify(c.params)} as the worker does`, () => {
      expect(polishParams(c.params)).toEqual({ paddingPct: c.padding_pct, shadow: c.shadow });
    });
  }
});

describe('cleanMask', () => {
  for (const c of fixture.clean_mask) {
    it(c.name, () => {
      const h = c.alpha.length;
      const w = c.alpha[0].length;
      const alpha = Uint8Array.from(c.alpha.join(''), (ch) => ALPHA[ch]);
      const subject = cleanMask(alpha, w, h);
      const rows = Array.from({ length: h }, (_, y) =>
        Array.from(subject.slice(y * w, (y + 1) * w), (v) => (v ? '#' : '.')).join(''),
      );
      expect(rows).toEqual(c.subject);
      expect(area(subject)).toBeCloseTo(c.area, 10);
    });
  }
});

describe('the mask guard', () => {
  const mask = (share: number) => {
    const m = new Uint8Array(1000);
    m.fill(1, 0, Math.round(share * 1000));
    return m;
  };
  it('refuses a subject under 5% or over 95% of the image, for good', () => {
    for (const share of [0.0, 0.04, 0.96, 1.0]) {
      let error: unknown;
      try {
        guard(mask(share));
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(CutoutError);
      expect(error).toMatchObject({ code: 'mask_guard', retryable: false, message: MASK_MESSAGE });
    }
  });
  it('passes one in between and returns its area', () => {
    expect(guard(mask(0.05))).toBeCloseTo(0.05);
    expect(guard(mask(0.5))).toBeCloseTo(0.5);
    expect(guard(mask(0.95))).toBeCloseTo(0.95);
  });
});

describe('the source', () => {
  it('flattens transparency on white', () => {
    const flat = flattenOnWhite(image(1, 1, () => [255, 0, 0, 128]));
    expect(at(flat, 0, 0)).toEqual([255, 127, 127, 255]);
  });
  it('counts a blank or single-color image as flat, not a photo', () => {
    expect(isFlat(image(300, 200, () => [120, 120, 120]))).toBe(true);
    expect(isFlat(image(300, 200, (x) => [120 + (x % 2), 120, 120]))).toBe(true);
    expect(isFlat(product(300, 200, [100, 50, 200, 150]))).toBe(false);
  });
});

describe('resample', () => {
  it('is the identity at the same size and averages when shrinking', () => {
    const src = Float32Array.from([1, 2, 3, 4]);
    expect(Array.from(resample(src, 2, 2, 1, 2, 2))).toEqual([1, 2, 3, 4]);
    expect(resample(src, 2, 2, 1, 1, 1)[0]).toBeCloseTo(2.5);
    const flat = new Float32Array(64 * 48).fill(7);
    expect(resample(flat, 64, 48, 1, 23, 17).every((v) => Math.abs(v - 7) < 1e-4)).toBe(true);
  });
  it('blurs with zeros outside, keeping the inside of a large shape at 1', () => {
    const plane = new Float32Array(20 * 20).fill(1);
    const out = gaussian(plane, 20, 20, 0.78);
    expect(out[10 * 20 + 10]).toBeCloseTo(1, 5);
    expect(out[0]).toBeCloseTo(out[10] ** 2, 5); // a corner: half the kernel on each axis
  });
});

describe('compose', () => {
  const params = { paddingPct: 12, shadow: 'none' as const };

  /** A white photo with one solid subject (a rectangle) or a hollow one (a frame of `ring` px). */
  function shape(w: number, h: number, box: [number, number, number, number], ring = 0) {
    const [x0, y0, x1, y1] = box;
    const inside = (x: number, y: number) =>
      x >= x0 &&
      x < x1 &&
      y >= y0 &&
      y < y1 &&
      (!ring || x < x0 + ring || x >= x1 - ring || y < y0 + ring || y >= y1 - ring);
    const src = image(w, h, (x, y) => (inside(x, y) ? [30, 60, 120] : [255, 255, 255]));
    const alpha = Uint8Array.from({ length: w * h }, (_, i) =>
      inside(i % w, Math.floor(i / w)) ? 255 : 0,
    );
    return { src, subject: cleanMask(alpha, w, h) };
  }
  /** The subject's opaque share of the output. */
  const filled = (img: Rgba) => {
    let n = 0;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 127) n++;
    return n / (img.width * img.height);
  };

  it('makes a transparent square of 1024 with the subject centred on its box', () => {
    const { src, subject } = shape(1600, 1200, [400, 240, 1040, 960]);
    const { image: out, box } = compose(src, subject, params);
    expect([out.width, out.height]).toEqual([OUTPUT_SIDE, OUTPUT_SIDE]);
    for (const [x, y] of [
      [0, 0],
      [1023, 0],
      [0, 1023],
      [1023, 1023],
      [512, 40],
    ]) {
      expect(at(out, x, y)[3]).toBe(0);
    }
    const [x0, y0, x1, y1] = box;
    expect(Math.abs(x0 + x1 - 1024)).toBeLessThanOrEqual(1);
    expect(Math.abs(y0 + y1 - 1024)).toBeLessThanOrEqual(1);
    expect(at(out, 512, 512)).toEqual([30, 60, 120, 255]);
  });

  it('sizes a subject by its area, not its longer side (QA #5): a squat one fills the target', () => {
    // A solid square: its visual size is its side, which goes to TARGET_SIZE of the canvas.
    const { src, subject } = shape(1600, 1600, [400, 400, 1200, 1200]);
    const { box } = compose(src, subject, params);
    expect(box[2] - box[0]).toBe(Math.round(TARGET_SIZE * 1024));
    expect(box[3] - box[1]).toBe(Math.round(TARGET_SIZE * 1024));
  });

  it('gives a long, thin subject its longer side up to the cap, never past it', () => {
    // 5 : 1. By its longer side it would fill 76% wide and 15% high: a sliver next to a box.
    const { src, subject } = shape(2000, 1000, [100, 400, 1600, 700]);
    const { box } = compose(src, subject, params);
    expect(box[2] - box[0]).toBe(Math.round(MAX_LONG_SIDE * 1024));
    expect(box[3] - box[1]).toBe(Math.round((MAX_LONG_SIDE * 1024) / 5));
  });

  it('keeps the filled-area spread across shapes far below the longer-side rule', () => {
    const shapes = [
      shape(1600, 1600, [300, 300, 1300, 1300]), // a solid block (the vase)
      shape(1600, 1600, [500, 200, 1000, 1400]), // tall (a boot)
      shape(2000, 1000, [100, 300, 1700, 700]), // wide (a sneaker, 4 : 1)
      shape(1600, 1600, [300, 300, 1300, 1300], 60), // hollow (a chair's outline)
    ];
    const fills = shapes.map(({ src, subject }) => filled(compose(src, subject, params).image));
    const ratio = Math.max(...fills) / Math.min(...fills);
    // The longer-side rule gives 0.58 (block), 0.24 (tall), 0.14 (wide) and 0.13 (hollow): 4.4×.
    expect(ratio).toBeLessThan(2.2);
  });

  it('draws a sparse subject larger than a solid one with the same box', () => {
    const solid = shape(1600, 1600, [300, 300, 1300, 1300]);
    const hollow = shape(1600, 1600, [300, 300, 1300, 1300], 60);
    const a = compose(solid.src, solid.subject, params).box;
    const b = compose(hollow.src, hollow.subject, params).box;
    expect(b[2] - b[0]).toBeGreaterThan(a[2] - a[0]);
    // Never past the cap, however sparse.
    expect(b[2] - b[0]).toBeLessThanOrEqual(Math.round(MAX_LONG_SIDE * 1024));
  });

  it('never makes the longer side shorter than the target (thin items are not tiny)', () => {
    for (const [w, h] of [
      [800, 800],
      [800, 100],
      [100, 800],
      [800, 400],
    ]) {
      const share = sizeShare(w, h, w * h, 12);
      expect(Math.max(w, h) * share).toBeGreaterThanOrEqual(TARGET_SIZE - 1e-9);
      expect(Math.max(w, h) * share).toBeLessThanOrEqual(MAX_LONG_SIDE + 1e-9);
    }
  });

  it('honours the padding: roomy is smaller, tight is larger, but never past the limit', () => {
    const { src, subject } = shape(2000, 1000, [100, 400, 1600, 700]);
    const long = (paddingPct: number) => {
      const { box } = compose(src, subject, { paddingPct, shadow: 'none' });
      return box[2] - box[0];
    };
    expect(long(20)).toBeLessThan(long(12));
    expect(long(6)).toBeGreaterThan(long(12));
    expect(long(0)).toBeLessThanOrEqual(Math.round(LONG_SIDE_LIMIT * 1024));
    expect(long(30)).toBe(Math.round(((MAX_LONG_SIDE * 0.4) / 0.76) * 1024));
  });

  it('never upscales the subject past its source (QA #9): a small subject gets a smaller canvas', () => {
    // A 300 px subject would be drawn 532 px wide on 1024: instead the canvas shrinks so the
    // subject keeps its own pixels, at the same share of the canvas.
    const w = 500;
    const h = 400;
    const src = image(w, h, (x, y) =>
      x >= 100 && x < 400 && y >= 50 && y < 350
        ? [(x * 7) % 256, (y * 11) % 256, (x + y) % 256]
        : [255, 255, 255],
    );
    const alpha = Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w;
      const y = Math.floor(i / w);
      return x >= 100 && x < 400 && y >= 50 && y < 350 ? 255 : 0;
    });
    const subject = cleanMask(alpha, w, h);
    const { image: out, box, scale } = compose(src, subject, params);
    expect(scale).toBe(1);
    expect(out.width).toBe(out.height);
    expect(out.width).toBe(Math.ceil(300 / TARGET_SIZE));
    expect(box[2] - box[0]).toBe(300);
    const [x0, y0] = box;
    let core = 0;
    for (let y = 0; y < 300; y++) {
      for (let x = 0; x < 300; x++) {
        const px = at(out, x0 + x, y0 + y);
        if (px[3] !== 255) continue;
        core++;
        expect(px.slice(0, 3)).toEqual(at(src, 100 + x, 50 + y).slice(0, 3)); // delta E 0
      }
    }
    expect(core).toBeGreaterThan(280 * 280);
  });

  it('keeps a canvas of at least MIN_OUTPUT_SIDE for a tiny subject', () => {
    const { src, subject } = shape(200, 200, [80, 80, 120, 120]);
    const { image: out, scale } = compose(src, subject, params);
    expect(out.width).toBe(MIN_OUTPUT_SIDE);
    expect(scale).toBeCloseTo((TARGET_SIZE * MIN_OUTPUT_SIDE) / 40, 6);
  });

  it('puts a black shadow under the subject: none, soft, strong', () => {
    const src = product(1200, 1200, [400, 240, 800, 960]);
    const subject = cleanMask(tinyAlpha(src), 1200, 1200);
    const below = (kind: 'none' | 'soft' | 'strong') => {
      const { image: out, box } = compose(src, subject, { paddingPct: 12, shadow: kind });
      return at(out, (box[0] + box[2]) >> 1, box[3] + 4);
    };
    expect(below('none')[3]).toBe(0);
    const soft = below('soft');
    const strong = below('strong');
    expect(soft[3]).toBeGreaterThan(0);
    expect(soft.slice(0, 3)).toEqual([0, 0, 0]);
    expect(strong[3]).toBeGreaterThan(soft[3]);
  });
});

const tinyAlpha = tinyMask;

describe('render', () => {
  it('cleans, guards and composes a photo the tiny segmenter cut out', async () => {
    const src = product(320, 240, [80, 40, 240, 200]);
    const alpha = await tinySegmenter.segment(src);
    const out = render(src, alpha, { paddingPct: 12, shadow: 'soft' });
    expect(out.area).toBeCloseTo((160 * 160) / (320 * 240), 3);
    expect(at(out.image, 0, 0)[3]).toBe(0);
  });
  it("refuses a photo where nothing is isolated: Couldn't isolate the item", async () => {
    const src = image(100, 100, () => [250, 250, 250]);
    const alpha = await tinySegmenter.segment(src);
    expect(() => render(src, alpha, { paddingPct: 12, shadow: 'soft' })).toThrow(MASK_MESSAGE);
  });
});

describe('keepsCore', () => {
  const a = image(2, 1, (x) => (x ? [10, 20, 30, 255] : [1, 2, 3, 100]));
  it('accepts an encoding that keeps every opaque pixel', () => {
    const b = image(2, 1, (x) => (x ? [10, 20, 30, 255] : [5, 5, 5, 98]));
    expect(keepsCore(a, b)).toBe(true);
  });
  it('refuses one that changes an opaque pixel (lossy WebP: keep PNG)', () => {
    expect(
      keepsCore(
        a,
        image(2, 1, (x) => (x ? [10, 21, 30, 255] : [1, 2, 3, 100])),
      ),
    ).toBe(false);
    expect(
      keepsCore(
        a,
        image(2, 1, (x) => (x ? [10, 20, 30, 254] : [1, 2, 3, 100])),
      ),
    ).toBe(false);
  });
});
