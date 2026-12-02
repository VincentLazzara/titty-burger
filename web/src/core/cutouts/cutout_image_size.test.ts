// The cover's size read from its header (WP-10.18, review of phase 4): the pipeline refuses a
// picture over MAX_SOURCE_PIXELS before anything decodes it, so a small file that would decode to
// gigabytes (a decompression bomb) fails as too large instead of crashing the worker.
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { imageSize } from './image_size';

function encoded(format: 'png' | 'jpeg' | 'webp' | 'avif', width: number, height: number) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3a7';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fff';
  ctx.fillRect(2, 2, 5, 5);
  const buf =
    format === 'png'
      ? canvas.encodeSync('png')
      : format === 'avif'
        ? canvas.encodeSync('avif', { quality: 80 })
        : canvas.encodeSync(format, 90);
  return new Uint8Array(buf);
}

const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const le32 = (n: number) => [...le16(n & 0xffff), ...le16(n >>> 16)];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function box(type: string, body: number[]): number[] {
  return [...be32(8 + body.length), ...ascii(type), ...body];
}

describe('imageSize', () => {
  it('reads PNG, JPEG, WebP and AVIF files as the browser writes them', () => {
    for (const format of ['png', 'jpeg', 'webp', 'avif'] as const) {
      expect(imageSize(encoded(format, 37, 23)), format).toEqual({ width: 37, height: 23 });
    }
  });

  it('reads a PNG bomb: a 30000 × 30000 header in a few bytes', () => {
    const png = [
      ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      ...be32(13),
      ...ascii('IHDR'),
      ...be32(30000),
      ...be32(30000),
      8,
      6,
      0,
      0,
      0,
    ];
    expect(imageSize(Uint8Array.from(png))).toEqual({ width: 30000, height: 30000 });
  });

  it('walks JPEG segments to the frame header (past EXIF and restart markers)', () => {
    const app1 = [0xff, 0xe1, ...be16(2 + 300), ...new Array(300).fill(7)];
    const sof2 = [0xff, 0xc2, ...be16(17), 8, ...be16(20000), ...be16(30000), 3];
    const jpeg = [0xff, 0xd8, 0xff, 0xff, ...app1, ...sof2, ...new Array(9).fill(0)];
    expect(imageSize(Uint8Array.from(jpeg))).toEqual({ width: 30000, height: 20000 });
  });

  it('reads the three WebP kinds', () => {
    const riff = (chunk: string, body: number[]) =>
      Uint8Array.from([
        ...ascii('RIFF'),
        ...le32(4 + 8 + body.length),
        ...ascii('WEBP'),
        ...ascii(chunk),
        ...le32(body.length),
        ...body,
      ]);
    const vp8x = riff('VP8X', [0x10, 0, 0, 0, ...le24(16382), ...le24(9999)]);
    expect(imageSize(vp8x)).toEqual({ width: 16383, height: 10000 });
    const vp8 = riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(4000), ...le16(3000), 0, 0]);
    expect(imageSize(vp8)).toEqual({ width: 4000, height: 3000 });
    // VP8L: 0x2f, then 14 bits of width - 1 and 14 bits of height - 1.
    const bits = (1000 - 1) | ((700 - 1) << 14);
    const vp8l = riff('VP8L', [0x2f, ...le32(bits)]);
    expect(imageSize(vp8l)).toEqual({ width: 1000, height: 700 });
  });

  it('takes the largest image of a HEIF/AVIF (a grid lists its full size too)', () => {
    const ispe = (w: number, h: number) => box('ispe', [0, 0, 0, 0, ...be32(w), ...be32(h)]);
    const meta = box('meta', [
      0,
      0,
      0,
      0,
      ...box('hdlr', new Array(24).fill(0)),
      ...box('iprp', box('ipco', [...ispe(512, 512), ...ispe(40000, 30000)])),
    ]);
    const file = Uint8Array.from([...box('ftyp', ascii('avifavif')), ...meta]);
    expect(imageSize(file)).toEqual({ width: 40000, height: 30000 });
  });

  it('reads GIF and BMP', () => {
    const gif = Uint8Array.from([...ascii('GIF89a'), ...le16(640), ...le16(480), 0, 0, 0]);
    expect(imageSize(gif)).toEqual({ width: 640, height: 480 });
    const bmp = new Uint8Array(30);
    bmp.set(ascii('BM'));
    bmp.set(le32(800), 18);
    bmp.set(le32(-600 >>> 0), 22); // top-down rows: a negative height
    expect(imageSize(bmp)).toEqual({ width: 800, height: 600 });
  });

  it('gives null for what it cannot read', () => {
    expect(imageSize(new Uint8Array(0))).toBeNull();
    expect(
      imageSize(Uint8Array.from(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'))),
    ).toBeNull();
    expect(imageSize(encoded('png', 5, 5).slice(0, 20))).toBeNull();
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2]))).toBeNull();
    expect(
      imageSize(Uint8Array.from([...box('ftyp', ascii('avif')), ...box('free', [])])),
    ).toBeNull();
  });
});
