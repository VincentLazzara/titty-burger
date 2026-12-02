// vitest:effects_host (WP-10.64, ADR-0021 §3): the effects worker's logic in Node, with
// @napi-rs/canvas for decoding and encoding. A bake is the effect at the source's size capped at
// 2048 px, encoded so it decodes back to exactly the rendered pixels (lossless WebP, else PNG,
// portrait images too), with the SHA-256 of its bytes. A source is decoded once per size and
// reused; a request cancelled while it waits for its decode is dropped unrendered; an unreadable
// source fails with decode_failed.
import { createHash } from 'node:crypto';
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { fitInside } from '@/core/cutouts/treatment';
import { presetSpec } from '@/core/effects/registry';
import { renderEffect } from '@/core/effects/render';
import type { Rgba } from '@/core/effects/types';
import { effectsHost, type EffectsBackend } from './effects_host';
import type { FromEffects, ToEffects } from './effects_protocol';

function backend(opts: { webp?: boolean } = {}) {
  const calls = { decode: [] as number[] };
  const decodeRaw = async (blob: Blob, maxSide: number) => {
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
  };
  const b: EffectsBackend = {
    async decode(blob, maxSide) {
      calls.decode.push(maxSide);
      return decodeRaw(blob, maxSide);
    },
    async encode(img, mime) {
      if (mime === 'image/webp' && opts.webp === false) return null;
      const canvas = createCanvas(img.width, img.height);
      const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      canvas.getContext('2d').putImageData(data, 0, 0);
      const buf = mime === 'image/webp' ? canvas.encodeSync('webp', 100) : canvas.encodeSync('png');
      return new Blob([new Uint8Array(buf)], { type: mime });
    },
  };
  return { backend: b, calls, decodeRaw };
}

/** A JPEG-free source: a PNG gradient of w × h. */
function png(w: number, h: number): Blob {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#d8463a');
  g.addColorStop(1, '#1b3b8c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(w * 0.2, h * 0.2, w * 0.3, h * 0.3);
  return new Blob([new Uint8Array(canvas.encodeSync('png'))], { type: 'image/png' });
}

function host(b: EffectsBackend) {
  const sent: FromEffects[] = [];
  const handle = effectsHost(b, (m) => sent.push(m));
  return { handle, sent };
}

const render = (
  id: number,
  blob: Blob,
  over: Partial<Extract<ToEffects, { type: 'render' }>> = {},
) =>
  ({
    type: 'render',
    id,
    source: 1,
    blob,
    spec: presetSpec('halftone'),
    maxSide: 400,
    bake: false,
    ...over,
  }) satisfies ToEffects;

describe('effects worker host', () => {
  it('bakes a file that decodes back to exactly the rendered pixels, with its hash', async () => {
    for (const webp of [true, false]) {
      const { backend: b, decodeRaw } = backend({ webp });
      const { handle, sent } = host(b);
      const blob = png(300, 500);
      const spec = presetSpec('riso', 'dots');
      await handle(render(1, blob, { spec, bake: true, maxSide: 2048 }));
      const m = sent[0]!;
      if (m.type !== 'baked') throw new Error(`expected baked, got ${m.type}`);
      expect([m.width, m.height]).toEqual([300, 500]);
      if (!webp) expect(m.mime).toBe('image/png');
      expect(m.blob.type).toBe(m.mime);
      const bytes = Buffer.from(await m.blob.arrayBuffer());
      expect(m.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      const expected = renderEffect((await decodeRaw(blob, 2048)).img, spec);
      const back = (await decodeRaw(m.blob, 2048)).img;
      expect(Buffer.from(back.data).equals(Buffer.from(expected.data))).toBe(true);
    }
  });

  it('caps a bake at 2048 px on the long side', async () => {
    const { backend: b, calls } = backend();
    const { handle, sent } = host(b);
    await handle(
      render(1, png(3000, 1500), { bake: true, maxSide: 5000, spec: presetSpec('bitmap') }),
    );
    const m = sent[0]!;
    expect(m.type === 'baked' && [m.width, m.height]).toEqual([2048, 1024]);
    // The source, then the WebP read back to check it is lossless.
    expect(calls.decode[0]).toBe(2048);
    expect(Math.max(...calls.decode)).toBe(2048);
  });

  it('decodes a source once per size and reuses it', async () => {
    const { backend: b, calls } = backend();
    const { handle, sent } = host(b);
    const blob = png(800, 600);
    await Promise.all([
      handle(render(1, blob, { spec: presetSpec('dither') })),
      handle(render(2, blob, { spec: presetSpec('crt') })),
    ]);
    await handle(render(3, blob, { spec: presetSpec('ascii') }));
    await handle(render(4, blob, { maxSide: 120 }));
    expect(calls.decode).toEqual([400, 120]);
    const previews = sent.filter((m) => m.type === 'preview');
    expect(previews.map((m) => m.id)).toEqual([1, 2, 3, 4]);
    const first = previews[0]!;
    if (!('data' in first)) throw new Error('expected pixels');
    expect([first.width, first.height, first.data.length]).toEqual([400, 300, 400 * 300 * 4]);
  });

  it('drops a request cancelled while it waits for its decode', async () => {
    const { backend: b } = backend();
    const { handle, sent } = host(b);
    const p = handle(render(7, png(200, 200)));
    await handle({ type: 'cancel', id: 7 });
    await p;
    expect(sent).toEqual([{ type: 'dropped', id: 7 }]);
    // A cancel for a request already answered changes nothing.
    await handle(render(8, png(200, 200)));
    await handle({ type: 'cancel', id: 8 });
    expect(sent.map((m) => m.type)).toEqual(['dropped', 'preview']);
  });

  it('fails an unreadable source with decode_failed and does not keep the failure', async () => {
    const { backend: b, calls } = backend();
    const { handle, sent } = host(b);
    const junk = new Blob([new Uint8Array([1, 2, 3, 4])]);
    await handle(render(1, junk, { source: 9 }));
    await handle(render(2, junk, { source: 9 }));
    expect(sent.map((m) => m.type === 'failed' && m.code)).toEqual([
      'decode_failed',
      'decode_failed',
    ]);
    expect(calls.decode.length).toBe(2);
  });

  it('hands previews back as ImageBitmaps when the backend makes them', async () => {
    const { backend: b } = backend();
    const made: Rgba[] = [];
    const bitmap = { close() {} } as unknown as ImageBitmap;
    const sent: { m: FromEffects; transfer?: Transferable[] }[] = [];
    const handle = effectsHost(
      {
        ...b,
        bitmap: async (img) => {
          made.push(img);
          return bitmap;
        },
      },
      (m, transfer) => sent.push({ m, transfer }),
    );
    await handle(render(1, png(100, 80)));
    expect(sent[0]!.m).toEqual({ type: 'preview', id: 1, bitmap });
    expect(sent[0]!.transfer).toEqual([bitmap]);
    expect([made[0]!.width, made[0]!.height]).toEqual([100, 80]);
  });
});
