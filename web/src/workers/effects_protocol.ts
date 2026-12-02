// Messages between a tab and the image effects Web Worker (WP-10.64, ADR-0021 §3). The tab numbers
// each source Blob it sends (`source`), so the worker can keep the decoded pixels across requests:
// a structured-cloned Blob is a new object on every message and cannot be a cache key itself.
import type { EffectSpec } from '@/core/effects/types';

export type EffectsErrorCode =
  /** The bytes are not an image the browser can read. */
  | 'decode_failed'
  /** Neither lossless WebP nor PNG could be written. */
  | 'encode_failed'
  | 'render_failed'
  /** The worker died or stopped answering. */
  | 'crashed';

export type ToEffects =
  | {
      type: 'render';
      id: number;
      source: number;
      blob: Blob;
      spec: EffectSpec;
      maxSide: number;
      /** True: encode the file to upload; false: a preview to draw. */
      bake: boolean;
    }
  /** The tab no longer wants request `id` (aborted, or a newer preview replaced it). */
  | { type: 'cancel'; id: number };

export type FromEffects =
  | { type: 'preview'; id: number; bitmap: ImageBitmap }
  | { type: 'preview'; id: number; width: number; height: number; data: Uint8ClampedArray }
  | {
      type: 'baked';
      id: number;
      blob: Blob;
      mime: 'image/webp' | 'image/png';
      width: number;
      height: number;
      sha256: string;
    }
  /** Request `id` was cancelled before it finished; nothing more comes for it. */
  | { type: 'dropped'; id: number }
  | { type: 'failed'; id: number; code: EffectsErrorCode; message: string };
