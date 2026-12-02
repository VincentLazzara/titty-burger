// The image effects worker's logic (WP-10.64, ADR-0021 §3), apart from the worker globals so Node
// tests can drive it with @napi-rs/canvas. It decodes a source (EXIF orientation applied, scaled
// down to maxSide) once per (source, maxSide) and keeps a few decoded sources, so moving a slider
// re-renders without decoding again. A request the tab cancelled while it waited for its decode is
// dropped before it renders: with a newer preview already queued, rendering the old one is waste.
// A bake is encoded as lossless WebP when every pixel decodes back exactly, else PNG (the cut-out
// pipeline's encode()), and hashed, so the uploader names it by content.
import { encode, type ImageBackend } from '@/core/cutouts/pipeline';
import { renderEffect } from '@/core/effects/render';
import type { Rgba } from '@/core/effects/types';
import type { EffectsErrorCode, FromEffects, ToEffects } from './effects_protocol';

/** ADR-0021 §3: a baked version is at most 2048 px on its long side. */
export const BAKE_MAX_SIDE = 2048;
/** Decoded sources kept, by bytes (a 2048 px source is 16 MB). */
export const CACHE_BYTES = 96 * 2 ** 20;

export interface EffectsBackend extends ImageBackend {
  /** A preview as an ImageBitmap (transferred without a copy); absent in Node. */
  bitmap?(img: Rgba): Promise<ImageBitmap>;
}

type Post = (m: FromEffects, transfer?: Transferable[]) => void;

class EffectsFailure extends Error {
  constructor(
    readonly code: EffectsErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function effectsHost(backend: EffectsBackend, post: Post) {
  const cache = new Map<string, { img: Promise<Rgba>; bytes: number }>();
  /** Requests received and not yet answered, and those of them the tab cancelled. */
  const active = new Set<number>();
  const cancelled = new Set<number>();

  function decoded(source: number, blob: Blob, maxSide: number): Promise<Rgba> {
    const key = `${source}:${maxSide}`;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.img;
    }
    const img: Promise<Rgba> = backend.decode(blob, maxSide).then(
      (d) => {
        const entry = cache.get(key);
        if (entry?.img === img) entry.bytes = d.img.data.byteLength;
        trim(key);
        return d.img;
      },
      (e: unknown) => {
        if (cache.get(key)?.img === img) cache.delete(key);
        throw new EffectsFailure('decode_failed', `The image could not be read: ${String(e)}`);
      },
    );
    cache.set(key, { img, bytes: 0 });
    return img;
  }

  /** Drops the least recently used sources over CACHE_BYTES, never `keep`. */
  function trim(keep: string): void {
    let total = 0;
    for (const v of cache.values()) total += v.bytes;
    for (const [key, v] of cache) {
      if (total <= CACHE_BYTES) break;
      if (key === keep || v.bytes === 0) continue;
      cache.delete(key);
      total -= v.bytes;
    }
  }

  const finish = (id: number) => {
    active.delete(id);
    cancelled.delete(id);
  };

  /** True (and says `dropped`) when the tab cancelled `id`. */
  const dropped = (id: number): boolean => {
    if (!cancelled.has(id)) return false;
    finish(id);
    post({ type: 'dropped', id });
    return true;
  };

  async function render(m: Extract<ToEffects, { type: 'render' }>): Promise<void> {
    const { id } = m;
    active.add(id);
    try {
      const maxSide = Math.max(
        16,
        Math.min(m.bake ? BAKE_MAX_SIDE : 4096, Math.round(m.maxSide) || BAKE_MAX_SIDE),
      );
      const src = await decoded(m.source, m.blob, maxSide);
      if (dropped(id)) return;
      let out: Rgba;
      try {
        out = renderEffect(src, m.spec);
      } catch (e) {
        throw new EffectsFailure('render_failed', `The effect failed: ${String(e)}`);
      }
      if (dropped(id)) return;
      if (!m.bake) {
        finish(id);
        if (backend.bitmap) {
          const bitmap = await backend.bitmap(out);
          post({ type: 'preview', id, bitmap }, [bitmap]);
        } else {
          const { width, height, data } = out;
          post({ type: 'preview', id, width, height, data }, [data.buffer]);
        }
        return;
      }
      let file: Awaited<ReturnType<typeof encode>>;
      try {
        file = await encode(out, backend);
      } catch (e) {
        throw new EffectsFailure('encode_failed', `The image could not be encoded: ${String(e)}`);
      }
      const sha256 = await sha256Hex(file.blob);
      if (dropped(id)) return;
      finish(id);
      post({
        type: 'baked',
        id,
        blob: file.blob,
        mime: file.mime,
        width: out.width,
        height: out.height,
        sha256,
      });
    } catch (e) {
      finish(id);
      const err = e instanceof EffectsFailure ? e : new EffectsFailure('render_failed', String(e));
      post({ type: 'failed', id, code: err.code, message: err.message.slice(0, 300) });
    }
  }

  return function handle(m: ToEffects): Promise<void> {
    if (m.type === 'cancel') {
      if (active.has(m.id)) cancelled.add(m.id);
      return Promise.resolve();
    }
    return render(m);
  };
}
