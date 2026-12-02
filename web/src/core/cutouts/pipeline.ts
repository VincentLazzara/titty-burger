// One cut-out, start to end (WP-10.18, ADR-0014): the cover's bytes in, the card image out. Runs
// in the cut-out Web Worker (src/workers/cutout.worker.ts) with OffscreenCanvas, and in Node tests
// with @napi-rs/canvas: decoding and encoding come from an ImageBackend, finding the item from a
// Segmenter, everything else is treatment.ts. The output is WebP with alpha when the browser's
// WebP keeps every opaque pixel exactly, else PNG (SHOP-07: the item's colors never change).
// The cover's size is read from its header first (image_size.ts): a small file that would decode
// to gigabytes fails for good as too large, before anything decodes it.
//
// Image versions (ADR-0021 §1 and §2): a fresh segment also gives the raw cut-out, the cover's own
// RGB with the segmenter's alpha at the working size (SHOP-07: no colour changes, no cleanup), which
// the queue stores as the item's `cutout` version. With `stored` (the newest stored cut-out of the
// same cover and Re-run count, which polish_claim_mine hands out), its alpha is the mask and the
// segmenter is not called: a padding or shadow change composes again in a moment, at no cost
// (this replaces the kept-mask cache of phase-6 QA #9). A stored cut-out that does not decode, or is
// not the working image's shape, is passed over and the segmenter runs.
import { imageSize } from './image_size';
import { alphaOf } from './remote';
import type { Segmenter } from './segmenter';
import {
  CutoutError,
  MASK_MESSAGE,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_PIXELS,
  OUTPUT_SIDE,
  READ_MESSAGE,
  TOO_LARGE_MESSAGE,
  WORK_MAX_SIDE,
  flattenOnWhite,
  isFlat,
  keepsCore,
  polishParams,
  render,
  type Rgba,
} from './treatment';

export type CutoutMime = 'image/webp' | 'image/png';
/** What a backend encodes: the card formats, and the JPEG sent to the cut-out service. */
export type EncodeMime = CutoutMime | 'image/jpeg';

export interface Decoded {
  /** At most `maxSide` on its longer side, EXIF orientation applied. */
  img: Rgba;
  /** The size of the encoded image. */
  sourceWidth: number;
  sourceHeight: number;
}

export interface ImageBackend {
  /** Throws when the bytes are not an image the browser can read. */
  decode(blob: Blob, maxSide: number): Promise<Decoded>;
  /**
   * Null when the browser cannot encode this type (it gave another type back). `quality` is for
   * JPEG (0 to 1); the card formats are always encoded at full quality.
   */
  encode(img: Rgba, mime: EncodeMime, quality?: number): Promise<Blob | null>;
}

/** An encoded image and its size. */
export interface EncodedImage {
  blob: Blob;
  mime: CutoutMime;
  width: number;
  height: number;
}

export interface CutoutResult {
  blob: Blob;
  mime: CutoutMime;
  width: number;
  height: number;
  /** The subject's share of the source. */
  area: number;
  /** Milliseconds per step. */
  timings: Record<string, number>;
  /** The raw cut-out (cover RGB, segmenter alpha, working size): only when the segmenter ran. */
  raw?: EncodedImage;
}

/**
 * The card image of a cover. Throws CutoutError: too_large, decode_failed, blank_image and
 * mask_guard are for good (the card keeps the original); inference_failed and encode_failed may
 * pass.
 */
export async function cutout(
  input: Blob,
  rawParams: unknown,
  segmenter: Segmenter,
  backend: ImageBackend,
  clock: () => number = () => performance.now(),
  stored?: Blob,
): Promise<CutoutResult> {
  const timings: Record<string, number> = {};
  let mark = clock();
  const lap = (name: string) => {
    const now = clock();
    timings[name] = Math.round(now - mark);
    mark = now;
  };
  const params = polishParams(rawParams);
  if (input.size > MAX_SOURCE_BYTES) throw new CutoutError('too_large', TOO_LARGE_MESSAGE, false);
  const bytes = new Uint8Array(await input.arrayBuffer());
  const header = imageSize(bytes);
  if (!header) throw new CutoutError('decode_failed', READ_MESSAGE, false);
  if (header.width * header.height > MAX_SOURCE_PIXELS) {
    throw new CutoutError('too_large', TOO_LARGE_MESSAGE, false);
  }
  let decoded: Decoded;
  try {
    decoded = await backend.decode(input, WORK_MAX_SIDE);
  } catch {
    throw new CutoutError('decode_failed', READ_MESSAGE, false);
  }
  if (decoded.sourceWidth * decoded.sourceHeight > MAX_SOURCE_PIXELS) {
    throw new CutoutError('too_large', TOO_LARGE_MESSAGE, false);
  }
  const rgb = flattenOnWhite(decoded.img);
  if (isFlat(rgb)) throw new CutoutError('blank_image', MASK_MESSAGE, false);
  lap('decode');
  let alpha = stored ? await storedAlpha(stored, rgb.width, rgb.height, backend) : null;
  let raw: EncodedImage | undefined;
  if (alpha) {
    lap('mask');
  } else {
    try {
      alpha = await segmenter.segment(rgb);
    } catch (e) {
      if (e instanceof CutoutError) throw e;
      throw new CutoutError(
        'inference_failed',
        `The cut-out failed: ${String(e)}`.slice(0, 300),
        true,
      );
    }
    lap('segment');
    const cut = withAlpha(rgb, alpha);
    raw = { ...(await encode(cut, backend)), width: cut.width, height: cut.height };
    lap('raw');
  }
  const rendered = render(rgb, alpha, params, OUTPUT_SIDE);
  lap('render');
  const { blob, mime } = await encode(rendered.image, backend);
  lap('encode');
  return {
    blob,
    mime,
    width: rendered.image.width,
    height: rendered.image.height,
    area: rendered.area,
    timings,
    ...(raw ? { raw } : {}),
  };
}

/** The image's RGB with `alpha` as its alpha channel (the raw cut-out). */
export function withAlpha(rgb: Rgba, alpha: Uint8Array): Rgba {
  const data = new Uint8ClampedArray(rgb.data);
  for (let i = 0; i < alpha.length; i++) data[i * 4 + 3] = alpha[i];
  return { width: rgb.width, height: rgb.height, data };
}

/** The alpha of a stored cut-out at width × height, or null when it cannot be used. */
async function storedAlpha(
  stored: Blob,
  width: number,
  height: number,
  backend: ImageBackend,
): Promise<Uint8Array | null> {
  try {
    const decoded = await backend.decode(stored, Math.max(width, height));
    return alphaOf(decoded.img, width, height, 'alpha');
  } catch {
    return null;
  }
}

/** WebP when it decodes back with every opaque pixel unchanged, else PNG. */
export async function encode(
  img: Rgba,
  backend: ImageBackend,
): Promise<{ blob: Blob; mime: CutoutMime }> {
  try {
    const webp = await backend.encode(img, 'image/webp');
    if (webp && webp.size > 0) {
      // The long side: a portrait image decoded at its width would come back smaller and always
      // fall to PNG (the raw cut-out and baked effects are not square; WP-10.64).
      const back = await backend.decode(webp, Math.max(img.width, img.height)).catch(() => null);
      if (back && keepsCore(img, back.img)) return { blob: webp, mime: 'image/webp' };
    }
  } catch {
    // Fall back to PNG.
  }
  const png = await backend.encode(img, 'image/png').catch(() => null);
  if (!png || png.size === 0) {
    throw new CutoutError('encode_failed', 'The cut-out could not be encoded.', true);
  }
  return { blob: png, mime: 'image/png' };
}
