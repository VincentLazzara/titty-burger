// The cut-out treatment (WP-10.18, ADR-0014): a port of the server worker's polish handler
// (worker/saver_worker/handlers/polish.py) to pure functions on RGBA pixels and masks, so the web
// library and the worker make the same card image. The constants are the worker's.
//
// Steps: flatten transparency on white, refuse a blank image, segment (segmenter.ts: fal.ai's
// BiRefNet v2 through the `cutout` Edge Function since ADR-0021 §2, remote.ts), threshold, fill small holes, drop small parts (not "keep the largest": that deletes
// one shoe of a pair), the area guard, then the composition. Differences from the worker, by the
// ruling for the browser (ADR-0014 §3), all deliberate:
// - The canvas is transparent (no baked backdrop, so cards theme in dark mode) and square,
//   OUTPUT_SIDE at most. The worker's canvas is sized from the subject on a light backdrop.
// - The subject is sized by its area, not by its longer side (sizeShare): the user asked that
//   products from different shops look the same size side by side (curated.supply). The worker
//   fits the longer side inside (1 - 2 × padding), so a sneaker came out a sliver next to a vase
//   (QA #5: filled area 11% to 40% of the plate on 22 real cut-outs). padding_pct still sets the
//   size: the default 12% gives TARGET_SIZE and MAX_LONG_SIDE, and other values scale both by
//   their frame (1 - 2 × padding) / (1 - 2 × 12%). It is no longer a literal margin.
// - The subject is never upscaled past its source: when it would be, the canvas shrinks instead
//   (at least MIN_OUTPUT_SIDE), so the card shows the same composition from the source's own
//   pixels (QA #9: low-resolution covers came out with jagged edges at 1024 px). The worker never
//   upscales either (its canvas is sized from the subject).
// - The subject is centred on its alpha box; the shadow is black at the shadow's opacity.
// Subject pixels keep their color: where the feathered alpha is 1 the RGB is the source's
// (resampled only by scale), never tinted or graded (SHOP-07).

export const SUBJECT_ALPHA = 127;
/** Luminance spread (0 to 255) under which the source counts as blank. */
export const MIN_STD = 3.0;
export const MIN_AREA = 0.05;
export const MAX_AREA = 0.95;
/** A hole inside the subject, as a share of the subject, that is filled. */
export const HOLE_FRACTION = 0.003;
/** A part, as a share of the largest part, under which it is dropped. */
export const PART_FRACTION = 0.02;
export const FEATHER_PX = 2.0;
/** The 10% to 90% edge width of a Gaussian is 2.563 sigma. */
export const FEATHER_SIGMA = FEATHER_PX / 2.563;
/** The lowest rows of the subject (share of its height) that touch the ground. */
export const FOOTPRINT_ROWS = 0.06;
/** Width (share of the footprint), half height and blur (share of the canvas) of each shadow ellipse. */
export const SHADOW_SHAPES: readonly (readonly [number, number, number])[] = [
  [0.9, 0.012, 0.008],
  [1.0, 0.03, 0.02],
];
/** Opacity of the tight and the wide shadow ellipse. */
export const SHADOWS = {
  none: [0.0, 0.0],
  soft: [0.35, 0.15],
  strong: [0.55, 0.25],
} as const;
export type ShadowKind = keyof typeof SHADOWS;
export const DEFAULT_PADDING_PCT = 12.0;
export const MAX_PADDING_PCT = 30.0;
/**
 * The subject's visual size at the default padding, as a share of the canvas side: the fourth
 * root of its box area times its filled area (sizeShare). A solid, squat subject (a vase, a mug)
 * gets about this long a side. Tuned on the 14 distinct phase-6 QA cut-outs: their filled area
 * spread went from 3.4x (11.8% to 39.8%) to 1.7x (14.4% to 25.0%), the coefficient of variation
 * from 0.32 to 0.12 (box area alone left 2.1x, 0.19).
 */
export const TARGET_SIZE = 0.52;
/** The longest the subject's longer side gets at the default padding (long, thin, sparse items). */
export const MAX_LONG_SIDE = 0.84;
/** The longest it gets at any padding, so the shadow still fits under it. */
export const LONG_SIDE_LIMIT = 0.9;
export const OUTPUT_SIDE = 1024;
/** The smallest canvas: a subject smaller than this allows is upscaled to it (tiny covers only). */
export const MIN_OUTPUT_SIDE = 256;
/** The source is decoded at most this large: the output is 1024 px, so more adds nothing. */
export const WORK_MAX_SIDE = 2048;
export const MAX_SOURCE_BYTES = 40 * 2 ** 20;
export const MAX_SOURCE_PIXELS = 64_000_000;

// The job errors, as the worker writes them (last_error is data, not UI text).
export const MASK_MESSAGE = "Couldn't isolate the item";
export const READ_MESSAGE = 'The cover image could not be read.';
export const LOAD_MESSAGE = 'The cut-out worker could not start.';
export const DOWNLOAD_MESSAGE = 'The cover image could not be downloaded.';
export const TOO_LARGE_MESSAGE = 'The cover image is too large.';
export const NO_INPUT_MESSAGE = 'The job has no cover image.';
export const CRASH_MESSAGE = 'The cut-out stopped on this picture.';
/** The cut-out service (the `cutout` Edge Function, then fal.ai) failed; it may work later. */
export const SERVICE_MESSAGE = 'The cut-out service failed.';
/** The service answered with a mask that is not one (not a PNG, or the wrong shape). */
export const BAD_MASK_MESSAGE = 'The cut-out service sent an unreadable mask.';

/** Straight (not premultiplied) RGBA, row-major, as ImageData. */
export interface Rgba {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type CutoutErrorCode =
  | 'blank_image'
  | 'mask_guard'
  | 'decode_failed'
  | 'too_large'
  | 'no_input'
  | 'download_failed'
  /** The cut-out worker could not start, or is gone (between two jobs). */
  | 'model_load'
  /** The worker died while it cut out a picture: that picture fails, a new worker starts. */
  | 'crashed'
  // The cut-out service's answers (ADR-0021 §2, remote.ts cutoutReply), as the queue acts on them:
  /** The job is no longer this tab's (another claim, a cancel): nothing is written. */
  | 'superseded'
  /** The account's cut-outs for today are used up: the claim goes back until `retryAt`. */
  | 'daily_cap'
  /** fal.ai has too many of the account's calls at once: the claim goes back for a moment. */
  | 'busy'
  /** No key, or fal.ai refuses it: the claim goes back and the queue pauses. */
  | 'service_unavailable'
  /** A passing failure of the service (fal.ai down, a timeout, a bad answer). */
  | 'service_failed'
  | 'inference_failed'
  | 'encode_failed'
  | 'upload_failed';

export class CutoutError extends Error {
  constructor(
    readonly code: CutoutErrorCode,
    message: string,
    readonly retryable: boolean,
    /** daily_cap and busy: when the service takes calls again (ms since the epoch). */
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

// -- params ----------------------------------------------------------------------------------

export interface PolishParams {
  /** Margin on each side, as a percent of the canvas. */
  paddingPct: number;
  shadow: ShadowKind;
}

/** Per-item values from the job's params (product_details.polish_params without use_original). */
export function polishParams(raw: unknown): PolishParams {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  let padding = p.padding_pct;
  if (typeof padding !== 'number' || !Number.isFinite(padding)) padding = DEFAULT_PADDING_PCT;
  let shadow = p.shadow;
  if (shadow === false) shadow = 'none';
  if (typeof shadow !== 'string' || !(shadow in SHADOWS)) shadow = 'soft';
  return {
    paddingPct: Math.min(Math.max(padding as number, 0), MAX_PADDING_PCT),
    shadow: shadow as ShadowKind,
  };
}

// -- pixels ----------------------------------------------------------------------------------

/** Transparency flattened on white (the worker's decode), opaque RGBA. */
export function flattenOnWhite(img: Rgba): Rgba {
  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3];
    if (a === 255) continue;
    const f = a / 255;
    out[i] = Math.round(out[i] * f + 255 * (1 - f));
    out[i + 1] = Math.round(out[i + 1] * f + 255 * (1 - f));
    out[i + 2] = Math.round(out[i + 2] * f + 255 * (1 - f));
    out[i + 3] = 255;
  }
  return { width: img.width, height: img.height, data: out };
}

/** ITU-R 601-2 luma, as Pillow's convert('L'). */
const luma = (r: number, g: number, b: number) => (r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16;

interface Taps {
  start: Int32Array;
  count: Int32Array;
  weights: Float32Array;
  stride: number;
}

/** Triangle (bilinear) filter taps, widened when shrinking (antialiased, as Pillow's resize). */
function taps(src: number, dst: number): Taps {
  const scale = src / dst;
  const support = Math.max(1, scale);
  const stride = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(dst);
  const count = new Int32Array(dst);
  const weights = new Float32Array(dst * stride);
  for (let x = 0; x < dst; x++) {
    const center = (x + 0.5) * scale;
    const lo = Math.max(0, Math.floor(center - support));
    const hi = Math.min(src, Math.ceil(center + support));
    let sum = 0;
    let n = 0;
    for (let i = lo; i < hi && n < stride; i++, n++) {
      const w = Math.max(0, 1 - Math.abs((i + 0.5 - center) / support));
      weights[x * stride + n] = w;
      sum += w;
    }
    if (sum > 0) for (let k = 0; k < n; k++) weights[x * stride + k] /= sum;
    start[x] = lo;
    count[x] = n;
  }
  return { start, count, weights, stride };
}

/**
 * Resamples interleaved float channels from sw × sh to dw × dh (separable triangle filter). Same
 * size is the identity.
 */
export function resample(
  src: Float32Array,
  sw: number,
  sh: number,
  channels: number,
  dw: number,
  dh: number,
): Float32Array {
  if (sw === dw && sh === dh) return src.slice();
  const tx = taps(sw, dw);
  const mid = new Float32Array(dw * sh * channels);
  for (let y = 0; y < sh; y++) {
    const row = y * sw * channels;
    for (let x = 0; x < dw; x++) {
      const o = (y * dw + x) * channels;
      const s = tx.start[x];
      for (let k = 0; k < tx.count[x]; k++) {
        const w = tx.weights[x * tx.stride + k];
        if (w === 0) continue;
        const i = row + (s + k) * channels;
        for (let c = 0; c < channels; c++) mid[o + c] += src[i + c] * w;
      }
    }
  }
  const ty = taps(sh, dh);
  const out = new Float32Array(dw * dh * channels);
  for (let y = 0; y < dh; y++) {
    const s = ty.start[y];
    for (let k = 0; k < ty.count[y]; k++) {
      const w = ty.weights[y * ty.stride + k];
      if (w === 0) continue;
      const row = (s + k) * dw * channels;
      const o = y * dw * channels;
      for (let i = 0; i < dw * channels; i++) out[o + i] += mid[row + i] * w;
    }
  }
  return out;
}

/** The RGB of an image as interleaved floats (3 channels). */
function rgbFloats(img: Rgba): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = img.data[i * 4];
    out[i * 3 + 1] = img.data[i * 4 + 1];
    out[i * 3 + 2] = img.data[i * 4 + 2];
  }
  return out;
}

/** A size that fits inside max × max, keeping the aspect (never larger than the source). */
export function fitInside(width: number, height: number, max: number): [number, number] {
  const s = Math.min(1, max / Math.max(width, height));
  return [Math.max(1, Math.round(width * s)), Math.max(1, Math.round(height * s))];
}

/**
 * True for a blank or single-color image. The model still returns a mask for one, so the area
 * check cannot catch it. Measured on a copy at most 256 px on its longer side, as the worker does.
 */
export function isFlat(img: Rgba): boolean {
  const [w, h] = fitInside(img.width, img.height, 256);
  const small = resample(rgbFloats(img), img.width, img.height, 3, w, h);
  const n = w * h;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const l = luma(
      Math.round(small[i * 3]),
      Math.round(small[i * 3 + 1]),
      Math.round(small[i * 3 + 2]),
    );
    sum += l;
    sq += l * l;
  }
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sq / n - mean * mean)) < MIN_STD;
}

// -- the mask ----------------------------------------------------------------------------------

/** Connected components of `on` pixels; 4- or 8-connected. Labels start at 1; 0 is off. */
export function label(
  on: Uint8Array,
  width: number,
  height: number,
  eight: boolean,
): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(width * height);
  const sizes = [0];
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || labels[start]) continue;
    const id = sizes.length;
    let size = 0;
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!eight && dx && dy) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (on[j] && !labels[j]) {
            labels[j] = id;
            stack.push(j);
          }
        }
      }
    }
    sizes.push(size);
  }
  return { labels, sizes };
}

/**
 * The subject: threshold, fill small holes, drop parts that are small next to the largest
 * (polish.py clean_mask). 1 for subject pixels.
 */
export function cleanMask(alpha: Uint8Array, width: number, height: number): Uint8Array {
  const subject = new Uint8Array(alpha.length);
  let count = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] > SUBJECT_ALPHA) {
      subject[i] = 1;
      count++;
    }
  }
  if (!count) return subject;
  // Holes: background regions (4-connected, as binary_fill_holes) that do not reach the border.
  const background = new Uint8Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) background[i] = subject[i] ? 0 : 1;
  const bg = label(background, width, height, false);
  const border = new Set<number>();
  for (let x = 0; x < width; x++) {
    border.add(bg.labels[x]);
    border.add(bg.labels[(height - 1) * width + x]);
  }
  for (let y = 0; y < height; y++) {
    border.add(bg.labels[y * width]);
    border.add(bg.labels[y * width + width - 1]);
  }
  const fill = bg.sizes.map(
    (size, id) => id > 0 && !border.has(id) && size <= HOLE_FRACTION * count,
  );
  for (let i = 0; i < subject.length; i++) if (fill[bg.labels[i]]) subject[i] = 1;
  // Parts: 8-connected, as the worker's ndimage.label with a 3 × 3 structure.
  const parts = label(subject, width, height, true);
  const largest = Math.max(...parts.sizes.slice(1));
  const keep = parts.sizes.map((size, id) => id > 0 && size >= PART_FRACTION * largest);
  for (let i = 0; i < subject.length; i++) subject[i] = keep[parts.labels[i]] ? 1 : 0;
  return subject;
}

/** The subject's share of the image. */
export function area(subject: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < subject.length; i++) n += subject[i];
  return n / subject.length;
}

/** The mask guard: an area outside MIN_AREA..MAX_AREA means the model did not find the item. */
export function guard(subject: Uint8Array): number {
  const a = area(subject);
  if (!(a >= MIN_AREA && a <= MAX_AREA)) {
    throw new CutoutError('mask_guard', MASK_MESSAGE, false);
  }
  return a;
}

// -- blur and shapes -----------------------------------------------------------------------------

function kernel(sigma: number): Float32Array {
  const radius = Math.floor(4 * sigma + 0.5); // scipy's truncate = 4
  const k = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp((-0.5 * i * i) / (sigma * sigma));
    k[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** Gaussian blur of a w × h plane, zeros outside (scipy's gaussian_filter, mode constant). */
export function gaussian(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  const k = kernel(sigma);
  const r = (k.length - 1) / 2;
  const mid = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      for (let i = lo; i <= hi; i++) s += src[row + i] * k[i - x + r];
      mid[row + x] = s;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const lo = Math.max(0, y - r);
    const hi = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = lo; i <= hi; i++) s += mid[i * w + x] * k[i - y + r];
      out[y * w + x] = s;
    }
  }
  return out;
}

/** The subject in the canvas: x0, y0, x1, y1 (exclusive). */
export type Box = readonly [number, number, number, number];

/**
 * Shadow opacity per canvas pixel: a tight and a wide blurred ellipse under the part of the
 * subject that touches the ground (polish.py shadow_layer). `alpha` is the subject's w × h alpha
 * in the box. Null for no shadow. Each ellipse is drawn and blurred in its own region only.
 */
export function shadowLayer(
  side: number,
  box: Box,
  alpha: Float32Array,
  kind: ShadowKind,
): Float32Array | null {
  const [x0, , x1, y1] = box;
  const w = x1 - x0;
  const h = alpha.length / w;
  const rows = Math.max(1, Math.round(FOOTPRINT_ROWS * h));
  let left = -1;
  let right = -1;
  for (let x = 0; x < w; x++) {
    for (let y = h - rows; y < h; y++) {
      if (alpha[y * w + x] > 0.5) {
        if (left < 0) left = x;
        right = x + 1;
        break;
      }
    }
  }
  if (left < 0) [left, right] = [0, w];
  const opacities = SHADOWS[kind];
  let shadow: Float32Array | null = null;
  for (let s = 0; s < SHADOW_SHAPES.length; s++) {
    const [width, halfHeight, blur] = SHADOW_SHAPES[s];
    const opacity = opacities[s];
    if (opacity === 0) return null;
    shadow ??= new Float32Array(side * side);
    const halfW = (width * (right - left)) / 2;
    const halfH = halfHeight * side;
    const cx = x0 + (left + right) / 2;
    const cy = y1 - halfH * 0.3;
    const sigma = blur * side;
    const pad = Math.floor(4 * sigma + 0.5) + 1;
    const rx0 = Math.max(0, Math.floor(cx - halfW) - pad);
    const rx1 = Math.min(side, Math.ceil(cx + halfW) + pad);
    const ry0 = Math.max(0, Math.floor(cy - halfH) - pad);
    const ry1 = Math.min(side, Math.ceil(cy + halfH) + pad);
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw <= 0 || rh <= 0 || halfW <= 0) continue;
    const ellipse = new Float32Array(rw * rh);
    for (let y = 0; y < rh; y++) {
      const dy = (ry0 + y + 0.5 - cy) / halfH;
      for (let x = 0; x < rw; x++) {
        const dx = (rx0 + x + 0.5 - cx) / halfW;
        if (dx * dx + dy * dy <= 1) ellipse[y * rw + x] = 1;
      }
    }
    const layer = gaussian(ellipse, rw, rh, sigma);
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = (ry0 + y) * side + rx0 + x;
        shadow[i] = 1 - (1 - shadow[i]) * (1 - layer[y * rw + x] * opacity);
      }
    }
  }
  return shadow;
}

// -- composition ---------------------------------------------------------------------------------

export interface Composite {
  image: Rgba;
  box: Box;
  /** Output pixels per source pixel. */
  scale: number;
}

/** The subject's bounding box in the source: x0, y0, x1, y1 (exclusive). */
export function bbox(subject: Uint8Array, width: number, height: number): Box {
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!subject[y * width + x]) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y >= y1) y1 = y + 1;
    }
  }
  return [x0, y0, x1, y1];
}

/**
 * The subject's size on the canvas, in canvas sides per source pixel, for a subject whose box is
 * `width` × `height` source pixels with `ink` of them in the subject. Its visual size is the
 * fourth root of box area × ink area (the geometric mean of the square roots of the two: the box
 * alone draws a chair's outline as large as a solid block, the ink alone draws a vase small);
 * that goes to TARGET_SIZE, with the longer side capped at MAX_LONG_SIDE. The longer side is
 * never shorter than TARGET_SIZE (the ink is never more than the box, and the longer side is at
 * least the square root of the box), so a long, thin item is never smaller than a squat one; it
 * meets the cap instead. Both scale with the padding's frame (see the header).
 */
export function sizeShare(width: number, height: number, ink: number, paddingPct: number): number {
  const frame = (1 - (2 * paddingPct) / 100) / (1 - (2 * DEFAULT_PADDING_PCT) / 100);
  const size = Math.sqrt(Math.sqrt(width * height) * Math.sqrt(Math.max(1, ink)));
  const cap = Math.min(MAX_LONG_SIDE * frame, LONG_SIDE_LIMIT);
  return Math.min((TARGET_SIZE * frame) / size, cap / Math.max(width, height));
}

/**
 * Crops to the subject, sizes it by its area (sizeShare) on a transparent square of `side` (or
 * smaller, so the subject is never upscaled past its source), centres its box and puts the shadow
 * under it. RGB is resampled weighted by the mask, so the background never bleeds into the edge;
 * pixels outside the subject but inside the feather keep the source's color there, as the
 * worker's do.
 */
export function compose(
  rgb: Rgba,
  subject: Uint8Array,
  params: PolishParams,
  maxSide = OUTPUT_SIDE,
): Composite {
  const [sx0, sy0, sx1, sy1] = bbox(subject, rgb.width, rgb.height);
  const cw = sx1 - sx0;
  const ch = sy1 - sy0;
  let ink = 0;
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) ink += subject[y * rgb.width + x];
  }
  const share = sizeShare(cw, ch, ink, params.paddingPct);
  let side = maxSide;
  let scale = share * side;
  if (scale > 1) {
    // Upscaling: a smaller canvas instead, where the subject keeps its own pixels (scale 1).
    const fit = Math.ceil(1 / share);
    side = Math.min(maxSide, Math.max(MIN_OUTPUT_SIDE, fit));
    scale = side === fit ? 1 : share * side;
  }
  const w = Math.min(side, Math.max(1, Math.round(cw * scale)));
  const h = Math.min(side, Math.max(1, Math.round(ch * scale)));
  // Channels: r·m, g·m, b·m, m, r, g, b.
  const crop = new Float32Array(cw * ch * 7);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = (sy0 + y) * rgb.width + sx0 + x;
      const o = (y * cw + x) * 7;
      const m = subject[si];
      const r = rgb.data[si * 4];
      const g = rgb.data[si * 4 + 1];
      const b = rgb.data[si * 4 + 2];
      crop[o] = r * m;
      crop[o + 1] = g * m;
      crop[o + 2] = b * m;
      crop[o + 3] = m;
      crop[o + 4] = r;
      crop[o + 5] = g;
      crop[o + 6] = b;
    }
  }
  const scaled = resample(crop, cw, ch, 7, w, h);
  const mask = new Float32Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = scaled[i * 7 + 3];
  const alpha = gaussian(mask, w, h, FEATHER_SIGMA);
  const x0 = Math.floor((side - w) / 2);
  const y0 = Math.floor((side - h) / 2);
  const box: Box = [x0, y0, x0 + w, y0 + h];
  const shadow = shadowLayer(side, box, alpha, params.shadow);

  const out = new Uint8ClampedArray(side * side * 4);
  if (shadow) {
    for (let i = 0; i < shadow.length; i++) out[i * 4 + 3] = Math.round(shadow[i] * 255);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      const a = Math.min(1, Math.max(0, alpha[k]));
      if (a <= 0) continue;
      const o = ((y0 + y) * side + x0 + x) * 4;
      const s = shadow ? shadow[(y0 + y) * side + x0 + x] : 0;
      const total = a + s * (1 - a);
      const m = scaled[k * 7 + 3];
      const c = k * 7;
      const pick = (i: number) => (m > 1e-6 ? scaled[c + i] / m : scaled[c + 4 + i]);
      // Over a black shadow: the subject's color, weighted by its share of the total alpha.
      const f = a / total;
      out[o] = Math.round(pick(0) * f);
      out[o + 1] = Math.round(pick(1) * f);
      out[o + 2] = Math.round(pick(2) * f);
      out[o + 3] = Math.round(total * 255);
    }
  }
  return { image: { width: side, height: side, data: out }, box, scale };
}

/** Cleanup, the area guard and the composition for a segmented source (polish.py render). */
export function render(
  rgb: Rgba,
  alpha: Uint8Array,
  params: PolishParams,
  maxSide = OUTPUT_SIDE,
): Composite & { area: number } {
  const subject = cleanMask(alpha, rgb.width, rgb.height);
  const a = guard(subject);
  return { ...compose(rgb, subject, params, maxSide), area: a };
}

/**
 * The encoded image may stand for the composite when every opaque pixel decodes to the same RGB
 * and stays opaque (WebP can be lossy: then the caller keeps PNG).
 */
export function keepsCore(original: Rgba, decoded: Rgba): boolean {
  if (original.width !== decoded.width || original.height !== decoded.height) return false;
  const a = original.data;
  const b = decoded.data;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] !== 255) continue;
    if (b[i + 3] !== 255 || a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      return false;
    }
  }
  return true;
}
