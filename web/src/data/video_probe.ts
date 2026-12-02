// What a video file says about itself, read in the browser before it is saved (WP-10.60): its
// running time, its frame size and a poster, the frame near min(1 s, 10% of its length) made into
// the ≤512 px thumbnail every picture gets (blob/thumbnail.ts makeThumbnail, with the frame as its
// source). A hidden muted <video> reads the file from a blob: URL; a file this browser cannot
// decode gives null and is still saved, without a poster.
import type { PreparedFile } from '@saver/extension/acquire/save';
import {
  browserCanvas,
  makeThumbnail,
  type CanvasBackend,
  type DecodedImage,
} from '@saver/extension/blob/thumbnail';
import { factDuration } from '@/core/video';

export interface VideoFacts {
  /** Seconds, at most 3 decimals; null when the file does not say (a live recording). */
  duration: number | null;
  width: number | null;
  height: number | null;
  /** The poster's thumbnail and its dominant color, or null when no frame could be drawn. */
  poster: { thumbnail: PreparedFile; dominantColor: string | null } | null;
}

export type VideoProbe = (file: Blob) => Promise<VideoFacts | null>;

/** How long a file may take to show its first frame before it is saved without one. */
const PROBE_TIMEOUT_MS = 15_000;

/** Where the poster frame is: 1 s in, or 10% of a shorter video. */
export function posterTime(duration: number | null): number {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration * 0.1);
}

function once(el: HTMLMediaElement, name: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`video ${name} timed out`)), ms);
    const ok = () => done();
    const bad = () => done(new Error('video could not be read'));
    function done(error?: Error) {
      clearTimeout(timer);
      el.removeEventListener(name, ok);
      el.removeEventListener('error', bad);
      if (error) reject(error);
      else resolve();
    }
    el.addEventListener(name, ok);
    el.addEventListener('error', bad);
  });
}

/** The browser's probe: a hidden <video>, a seek, then the frame drawn into a thumbnail. */
export const probeVideo: VideoProbe = async (file) => {
  if (typeof document === 'undefined') return null;
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const meta = once(video, 'loadedmetadata', PROBE_TIMEOUT_MS);
    video.src = url;
    await meta;
    const raw = video.duration;
    const duration = Number.isFinite(raw) ? factDuration(raw) : null;
    const width = video.videoWidth || null;
    const height = video.videoHeight || null;
    if (!width || !height) return { duration, width: null, height: null, poster: null };
    let poster: VideoFacts['poster'] = null;
    try {
      const at = posterTime(duration);
      if (video.readyState < 2 || at > 0) {
        const seeked = once(video, at > 0 ? 'seeked' : 'loadeddata', PROBE_TIMEOUT_MS);
        if (at > 0) video.currentTime = at;
        await seeked;
      }
      const bitmap = await createImageBitmap(video);
      const frame: CanvasBackend = {
        decode: async (): Promise<DecodedImage> => ({
          width: bitmap.width,
          height: bitmap.height,
          source: bitmap,
          close: () => bitmap.close(),
        }),
        surface: browserCanvas.surface,
      };
      const thumb = await makeThumbnail(new Blob(), frame);
      poster = {
        dominantColor: thumb.dominantColor,
        thumbnail: {
          bytes: new Uint8Array(await thumb.blob.arrayBuffer()),
          mime: thumb.mime,
          sha256: thumb.sha256,
          width: thumb.width,
          height: thumb.height,
        },
      };
    } catch {
      poster = null;
    }
    return { duration, width, height, poster };
  } catch {
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
};
