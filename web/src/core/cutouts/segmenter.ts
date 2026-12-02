// What finds the item in a photo (WP-10.18, ADR-0014; ADR-0021 §2). The web library asks fal.ai's
// BiRefNet v2 through the `cutout` Edge Function (remote.ts). The tiny segmenter below is a test
// helper only (unit tests, and the e2e stub of fal does the same thresholding): deterministic, it
// separates a subject from a plain backdrop. The product never runs it.
import type { Rgba } from './treatment';

export interface Segmenter {
  readonly name: string;
  /** The subject's alpha (0 to 255) for each pixel of `img`, which is opaque RGBA. */
  segment(img: Rgba): Promise<Uint8Array>;
}

/** A pixel differs from the backdrop by more than this (largest channel difference). */
const TINY_THRESHOLD = 24;

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** The backdrop is the median color of the border pixels; everything else is the subject. */
export function tinyMask(img: Rgba): Uint8Array {
  const { width: w, height: h, data } = img;
  const border: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) border[c].push(data[i + c]);
  };
  for (let x = 0; x < w; x++) {
    take(x, 0);
    take(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    take(0, y);
    take(w - 1, y);
  }
  const bg = border.map(median);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    const d = Math.max(
      Math.abs(data[i * 4] - bg[0]),
      Math.abs(data[i * 4 + 1] - bg[1]),
      Math.abs(data[i * 4 + 2] - bg[2]),
    );
    out[i] = d > TINY_THRESHOLD ? 255 : 0;
  }
  return out;
}

export const tinySegmenter: Segmenter = {
  name: 'tiny',
  segment: async (img) => tinyMask(img),
};
