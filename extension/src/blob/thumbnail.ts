// Thumbnail and dominant color (rules: tools/fixtures/thumbnail-cases/README.md).
import { sha256Hex } from './sha256';

export const THUMBNAIL_MAX_SIDE = 512;
export const THUMBNAIL_QUALITY = 0.85;

export interface Size {
  width: number;
  height: number;
}

/** Longest side at most 512 px, no upscale, other side rounded half up and at least 1. */
export function thumbnailSize(width: number, height: number, maxSide = THUMBNAIL_MAX_SIDE): Size {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const side = (value: number) => Math.max(1, Math.floor(value * scale + 0.5));
  return { width: side(width), height: side(height) };
}

/** True when any pixel of the RGBA data is not fully opaque. */
export function hasAlpha(rgba: ArrayLike<number>): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
}

/** Mode of 4-bit-per-channel buckets over pixels with alpha >= 128, then the mean inside it. */
export function dominantColor(rgba: ArrayLike<number>): string | null {
  const counts = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    counts[key]++;
    sums[key * 3] += r;
    sums[key * 3 + 1] += g;
    sums[key * 3 + 2] += b;
  }
  let best = -1;
  for (let key = 0; key < 4096; key++) {
    if (counts[key] > 0 && (best < 0 || counts[key] > counts[best])) best = key;
  }
  if (best < 0) return null;
  const hex = [0, 1, 2].map((c) =>
    Math.floor(sums[best * 3 + c] / counts[best] + 0.5)
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${hex.join('')}`;
}

/** The 2D context calls the thumbnail needs. */
export interface Context2D {
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): { data: ArrayLike<number> };
}

export interface Surface {
  readonly source: unknown;
  context(): Context2D;
  encode(type: string, quality: number): Promise<Blob>;
}

export interface DecodedImage extends Size {
  readonly source: unknown;
  close(): void;
}

/** Decoding and drawing. The event page uses `browserCanvas`; tests inject a Node backend. */
export interface CanvasBackend {
  decode(blob: Blob): Promise<DecodedImage>;
  surface(width: number, height: number): Surface;
}

export const browserCanvas: CanvasBackend = {
  async decode(blob) {
    // createImageBitmap applies the EXIF orientation by default (rule 1).
    const bitmap = await createImageBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      source: bitmap,
      close: () => bitmap.close(),
    };
  },
  surface(width, height) {
    const canvas = new OffscreenCanvas(width, height);
    return {
      source: canvas,
      context: () => {
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('OffscreenCanvas 2D context is not available');
        return ctx as unknown as Context2D;
      },
      encode: (type, quality) => canvas.convertToBlob({ type, quality }),
    };
  },
};

export interface Thumbnail extends Size {
  blob: Blob;
  /** The type the encoder returned. */
  mime: string;
  bytes: number;
  sha256: string;
  dominantColor: string | null;
  /** Display dimensions of the source, for the original asset row. */
  source: Size;
}

function draw(from: unknown, size: Size, backend: CanvasBackend): Surface {
  const surface = backend.surface(size.width, size.height);
  const ctx = surface.context();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(from, 0, 0, size.width, size.height);
  return surface;
}

/** Makes the ≤512 px thumbnail of an image. Halving steps first keep large downscales smooth. */
export async function makeThumbnail(
  blob: Blob,
  backend: CanvasBackend = browserCanvas,
): Promise<Thumbnail> {
  const image = await backend.decode(blob);
  try {
    const target = thumbnailSize(image.width, image.height);
    let current: unknown = image.source;
    let size: Size = { width: image.width, height: image.height };
    while (size.width / 2 >= target.width && size.height / 2 >= target.height) {
      size = { width: Math.floor(size.width / 2), height: Math.floor(size.height / 2) };
      current = draw(current, size, backend).source;
    }
    const surface = draw(current, target, backend);
    const pixels = surface.context().getImageData(0, 0, target.width, target.height).data;
    const type = hasAlpha(pixels) ? 'image/webp' : 'image/jpeg';
    const out = await surface.encode(type, THUMBNAIL_QUALITY);
    return {
      ...target,
      blob: out,
      mime: out.type || type,
      bytes: out.size,
      sha256: await sha256Hex(out),
      dominantColor: dominantColor(pixels),
      source: { width: image.width, height: image.height },
    };
  } finally {
    image.close();
  }
}
