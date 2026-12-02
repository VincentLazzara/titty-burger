// A picture's width and height from its header, without decoding it (WP-10.18). The cut-out
// pipeline checks the size before createImageBitmap: a small, highly compressed file can declare
// tens of thousands of pixels per side and decode to gigabytes, which would crash the worker.
// PNG, JPEG, WebP, GIF, BMP and HEIF/AVIF (the largest `ispe`: a grid image lists its full size);
// anything else gives null, and the pipeline does not decode what it cannot measure.

export interface ImageSize {
  width: number;
  height: number;
}

const ascii = (b: Uint8Array, at: number, s: string) => {
  if (at + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

const be16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const be32 = (b: Uint8Array, at: number) =>
  ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const le16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const le24 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const le32 = (b: Uint8Array, at: number) => le16(b, at) | (le16(b, at + 2) << 16) | 0;

const size = (width: number, height: number): ImageSize | null =>
  width > 0 && height > 0 ? { width, height } : null;

function png(b: Uint8Array): ImageSize | null {
  if (b.length < 24 || !ascii(b, 12, 'IHDR')) return null;
  return size(be32(b, 16), be32(b, 20));
}

/** The first frame header (SOF0 to SOF15, not DHT, JPG or DAC). */
function jpeg(b: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++; // fill byte
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2; // no length
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end, or scan data before any frame
    const length = be16(b, at + 2);
    if (length < 2) return null;
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame) {
      if (at + 9 > b.length) return null;
      return size(be16(b, at + 7), be16(b, at + 5));
    }
    at += 2 + length;
  }
  return null;
}

function webp(b: Uint8Array): ImageSize | null {
  if (ascii(b, 12, 'VP8X')) return b.length < 30 ? null : size(le24(b, 24) + 1, le24(b, 27) + 1);
  if (ascii(b, 12, 'VP8 ')) {
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return size(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
  }
  if (ascii(b, 12, 'VP8L')) {
    if (b.length < 25 || b[20] !== 0x2f) return null;
    const bits = le32(b, 21) >>> 0;
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return null;
}

/** ISOBMFF boxes in [start, end): (type, body start, body end). */
function* boxes(b: Uint8Array, start: number, end: number): Generator<[string, number, number]> {
  let at = start;
  while (at + 8 <= end) {
    let length = be32(b, at);
    let header = 8;
    if (length === 1) {
      if (at + 16 > end || be32(b, at + 8) !== 0) return; // a box over 4 GB: not a cover
      length = be32(b, at + 12);
      header = 16;
    } else if (length === 0) {
      length = end - at;
    }
    if (length < header || at + length > end) return;
    yield [
      String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]),
      at + header,
      at + length,
    ];
    at += length;
  }
}

function heif(b: Uint8Array): ImageSize | null {
  let best: ImageSize | null = null;
  const visit = (start: number, end: number, depth: number) => {
    for (const [type, body, stop] of boxes(b, start, end)) {
      if (type === 'meta' && depth === 0)
        visit(body + 4, stop, 1); // a full box
      else if ((type === 'iprp' && depth === 1) || (type === 'ipco' && depth === 2)) {
        visit(body, stop, depth + 1);
      } else if (type === 'ispe' && depth === 3 && body + 12 <= stop) {
        const s = size(be32(b, body + 4), be32(b, body + 8));
        if (s && (!best || s.width * s.height > best.width * best.height)) best = s;
      }
    }
  };
  visit(0, b.length, 0);
  return best;
}

/** The picture's size from its header, or null when it is not a format this can read. */
export function imageSize(b: Uint8Array): ImageSize | null {
  if (b.length >= 8 && be32(b, 0) === 0x89504e47 && be32(b, 4) === 0x0d0a1a0a) return png(b);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return webp(b);
  if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) {
    return b.length >= 10 ? size(le16(b, 6), le16(b, 8)) : null;
  }
  if (ascii(b, 0, 'BM') && b.length >= 26) return size(le32(b, 18), Math.abs(le32(b, 22)));
  if (ascii(b, 4, 'ftyp')) return heif(b);
  return null;
}
