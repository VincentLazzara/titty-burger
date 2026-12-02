// Messages between the library tab and the cut-out Web Worker (WP-10.18, ADR-0014; WP-10.63,
// ADR-0021 §2). The worker decodes, treats and encodes; the hosted segmenter's request goes
// through the tab (`segment`), which holds the session, and comes back as `segmented` or
// `segment_failed` (the service's error code passes through unchanged).
import type { CutoutErrorCode } from '@/core/cutouts/treatment';
import type { CutoutMime, EncodedImage } from '@/core/cutouts/pipeline';

/** What the cut-outs run on: the hosted segmenter (the ONNX engines went with ADR-0021). */
export type Engine = 'remote';

export type ToWorker =
  | { type: 'prepare' }
  /** `stored`: the item's stored cut-out to take the mask from (no call to the service). */
  | { type: 'run'; id: number; blob: Blob; params: unknown; stored?: Blob }
  | { type: 'segmented'; seq: number; blob: Blob }
  | {
      type: 'segment_failed';
      seq: number;
      code: CutoutErrorCode;
      message: string;
      retryable: boolean;
    };

export type FromWorker =
  | { type: 'ready'; engine: Engine }
  | { type: 'unavailable'; code: CutoutErrorCode; message: string; passing: boolean }
  /** Run `id` asks the service for the mask of this JPEG; the tab answers under `seq`. */
  | { type: 'segment'; id: number; seq: number; blob: Blob }
  | {
      type: 'done';
      id: number;
      blob: Blob;
      mime: CutoutMime;
      width: number;
      height: number;
      area: number;
      timings: Record<string, number>;
      raw?: EncodedImage;
    }
  | { type: 'failed'; id: number; code: CutoutErrorCode; message: string; retryable: boolean };
