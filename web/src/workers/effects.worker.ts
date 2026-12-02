// The image effects Web Worker (WP-10.64, ADR-0021 §3): renders effect previews and bakes effect
// versions off the tab's main thread. The logic is effects_host.ts; this file wires in the
// browser's decoder and encoder (the cut-out worker's OffscreenCanvas backend: EXIF orientation,
// straight alpha) and hands previews back as transferred ImageBitmaps.
/// <reference lib="webworker" />
import type { Rgba } from '@/core/effects/types';
import { effectsHost } from './effects_host';
import type { FromEffects, ToEffects } from './effects_protocol';
import { offscreenBackend } from './offscreen';

const scope = self as unknown as DedicatedWorkerGlobalScope;

const handle = effectsHost(
  {
    ...offscreenBackend,
    bitmap: (img: Rgba) =>
      createImageBitmap(
        new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height),
      ),
  },
  (m: FromEffects, transfer?: Transferable[]) => scope.postMessage(m, transfer ?? []),
);

scope.onmessage = (event: MessageEvent<ToEffects>) => {
  void handle(event.data);
};
