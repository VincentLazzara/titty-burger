// The cut-out Web Worker (WP-10.18, ADR-0014; WP-10.63, ADR-0021 §2): cuts out one cover at a
// time, off the library tab's main thread. The mask comes from the hosted segmenter
// (core/cutouts/remote.ts), whose request the tab sends (`segment`): the worker never holds the
// session. A run with the item's stored cut-out (`stored`) takes the mask from it and asks nothing.
/// <reference lib="webworker" />
import { cutout } from '@/core/cutouts/pipeline';
import { remoteSegmenter } from '@/core/cutouts/remote';
import { CutoutError } from '@/core/cutouts/treatment';
import { offscreenBackend } from './offscreen';
import type { FromWorker, ToWorker } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: FromWorker) => scope.postMessage(m);

let seq = 0;
/** The segment requests on their way through the tab, by their `seq`. */
const asks = new Map<number, { resolve(blob: Blob): void; reject(e: unknown): void }>();

/** Asks the tab for the mask of run `id`'s JPEG. */
const asker = (id: number) => (jpeg: Blob) =>
  new Promise<Blob>((resolve, reject) => {
    const s = ++seq;
    asks.set(s, { resolve, reject });
    post({ type: 'segment', id, seq: s, blob: jpeg });
  });

scope.onmessage = async (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  if (msg.type === 'prepare') {
    post({ type: 'ready', engine: 'remote' });
    return;
  }
  if (msg.type === 'segmented' || msg.type === 'segment_failed') {
    const ask = asks.get(msg.seq);
    asks.delete(msg.seq);
    if (msg.type === 'segmented') ask?.resolve(msg.blob);
    else ask?.reject(new CutoutError(msg.code, msg.message, msg.retryable));
    return;
  }
  if (msg.type === 'run') {
    try {
      const segmenter = remoteSegmenter(asker(msg.id), offscreenBackend);
      const r = await cutout(
        msg.blob,
        msg.params,
        segmenter,
        offscreenBackend,
        undefined,
        msg.stored,
      );
      post({ type: 'done', id: msg.id, ...r });
    } catch (e) {
      const err =
        e instanceof CutoutError
          ? e
          : new CutoutError(
              'inference_failed',
              `The cut-out failed: ${String(e)}`.slice(0, 300),
              true,
            );
      post({
        type: 'failed',
        id: msg.id,
        code: err.code,
        message: err.message,
        retryable: err.retryable,
      });
    }
  }
};
