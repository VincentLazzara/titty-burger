// "Save video" (WP-10.60, ADR-0020): what the clicked <video> is, whether its file can be
// downloaded, the routes that download it, and its poster, duration and size from the bytes. Pure
// code apart from `eventPageVideo`: the event page passes executors (video_routes.ts), tests pass
// fakes (video.test.ts).
//
// A video whose file we can get is STORED: the bytes go to Storage like an image's. A YouTube or
// Vimeo page, a stream (MediaSource, HLS, DASH, a MediaStream), a DRM video, a file over
// MAX_VIDEO_BYTES or one no route got is LINKED: the item keeps the page and a poster.
import { makeThumbnail, type CanvasBackend, type DecodedImage } from '../blob/thumbnail';
import { sha256Hex } from '../blob/sha256';
import type { PageVideo } from '../content/page_meta';
import { videoSite } from '../content/reading/video';
import {
  looksPublic,
  needsHostPermission,
  urlKind,
  type Acquisition,
  type Attempt,
  type Fetched,
  type Step,
} from './plan';
import type { PreparedImage } from './save';
import { MAX_VIDEO_BYTES, sniffVideoMime, type VideoMime } from './video_mime';

// The pure part (no DOM, no browser API), for the web library too.
export { MAX_VIDEO_BYTES, sniffVideoMime, type VideoMime } from './video_mime';

/** A download fails when no bytes arrive for this long (waiting for the headers counts too). */
export const VIDEO_STALL_MS = 30_000;
/** The event page stops waiting for an in-page download after this long (the page can hang). */
export const VIDEO_PAGE_MAX_MS = 15 * 60_000;
/** Loading the file's metadata and its poster frame in the event page. */
export const VIDEO_PROBE_TIMEOUT_MS = 15_000;

/** What the page tells about the clicked <video> (video_routes.ts `locateVideo`). */
export interface VideoInspection {
  /** The file the element plays: an http(s) URL, or blob: for a MediaSource or a Blob. */
  currentSrc: string | null;
  /** The src attribute, resolved. */
  src: string | null;
  /** The <source> children, resolved, in order. */
  sources: { src: string; type: string | null }[];
  poster: string | null;
  /** Seconds; null when not known (or Infinity, a live stream: `live`). */
  duration: number | null;
  live: boolean;
  width: number | null;
  height: number | null;
  /** srcObject is set: a MediaStream or a MediaSource with no URL. */
  srcObject: boolean;
  /** mediaKeys is set: Encrypted Media Extensions (DRM). */
  mediaKeys: boolean;
}

export type LinkReason =
  /** A YouTube or Vimeo video page: the web library embeds it. */
  | 'video_site'
  | 'drm'
  /** MediaSource, HLS, DASH, a MediaStream or a live stream. */
  | 'stream'
  /** No URL that could be a file. */
  | 'no_url';

/** One URL to try. `fromPage`: the page's markup named it (og:video), no click chose it. */
export interface VideoCandidate {
  url: string;
  fromPage: boolean;
}

export type VideoPlan =
  { kind: 'linked'; reason: LinkReason } | { kind: 'stored'; candidates: VideoCandidate[] };

/** A playlist or manifest (HLS, DASH), not a file. */
const STREAM_TYPE = /^(application\/(x-mpegurl|vnd\.apple\.mpegurl|dash\+xml)|audio\/mpegurl)\b/i;
const STREAM_PATH = /\.(m3u8|mpd)(?:[?#]|$)/i;
const VIDEO_PATH = /\.(mp4|m4v|mov|webm|ogv|ogg)(?:[?#]|$)/i;

const isStream = (url: string, type?: string | null) =>
  STREAM_PATH.test(url) || (!!type && STREAM_TYPE.test(type));

/**
 * What to do with the clicked video. `srcUrl` is the menu's (the element's currentSrc), `meta`
 * the page's og:video and twitter:player:stream files. The element's own URLs come first; a
 * blob: URL is tried in the page (a Blob gives its bytes, a MediaSource fails), then the files
 * the page names.
 */
export function videoPlan(
  pageUrl: string,
  srcUrl: string,
  inspection: VideoInspection | null,
  meta: PageVideo[],
): VideoPlan {
  if (videoSite(pageUrl)) return { kind: 'linked', reason: 'video_site' };
  if (inspection?.mediaKeys) return { kind: 'linked', reason: 'drm' };
  if (inspection?.srcObject || inspection?.live) return { kind: 'linked', reason: 'stream' };
  const own: { url: string; type: string | null }[] = [];
  if (inspection?.currentSrc) own.push({ url: inspection.currentSrc, type: null });
  if (srcUrl) own.push({ url: srcUrl, type: null });
  if (inspection?.src) own.push({ url: inspection.src, type: null });
  for (const s of inspection?.sources ?? []) own.push({ url: s.src, type: s.type });
  const candidates: VideoCandidate[] = [];
  let streamed = false;
  const add = (url: string, fromPage: boolean) => {
    if (!candidates.some((c) => c.url === url)) candidates.push({ url, fromPage });
  };
  for (const { url, type } of own) {
    const kind = urlKind(url);
    if (kind !== 'http' && kind !== 'blob' && kind !== 'data') continue;
    if (isStream(url, type)) {
      streamed = true;
      continue;
    }
    add(url, false);
  }
  for (const video of meta) {
    if (isStream(video.url, video.type)) continue;
    const typed = video.type?.startsWith('video/') ?? false;
    if (typed || (!video.type && VIDEO_PATH.test(video.url))) add(video.url, true);
  }
  if (candidates.length) return { kind: 'stored', candidates };
  return { kind: 'linked', reason: streamed ? 'stream' : 'no_url' };
}

export interface VideoPlanContext {
  documentUrl: string;
  /** Host permission for the element's file (the click's grant, or one held before). */
  granted: boolean;
}

/**
 * The steps for one candidate, in order: the event page first (with cookies when the origin is
 * granted), then the page's own fetch for a same-origin file or a blob:. A file the page named
 * is fetched from the event page only at a public address and without cookies (PlanContext
 * fromPage in plan.ts). fetch-url and the canvas copy are image routes.
 */
export function videoSteps(candidate: VideoCandidate, context: VideoPlanContext): Step[] {
  const { url } = candidate;
  const kind = urlKind(url);
  if (kind === 'data') return ['data_url'];
  if (kind === 'blob') return ['page_fetch'];
  if (kind !== 'http') return [];
  if (candidate.fromPage) return looksPublic(url) ? ['fetch_omit', 'page_fetch'] : ['page_fetch'];
  const fetch: Step = context.granted ? 'fetch_include' : 'fetch_omit';
  return needsHostPermission(url, context.documentUrl) ? [fetch] : [fetch, 'page_fetch'];
}

/** The routes of a video download (video_routes.ts); every body is capped and stall-timed. */
export interface VideoExecutors {
  dataUrl(url: string): Promise<Fetched>;
  pageFetch(url: string): Promise<Fetched>;
  /** `stayPublic`: refuse an answer that a redirect brought to an address that is not public. */
  backgroundFetch(
    url: string,
    credentials: 'include' | 'omit',
    options: { stayPublic: boolean },
  ): Promise<Fetched>;
}

const STEP_ACQUISITION: Partial<Record<Step, Acquisition>> = {
  data_url: 'page_local',
  page_fetch: 'page_local',
  fetch_include: 'background_fetch',
  fetch_omit: 'background_fetch',
};

export type VideoAcquireResult =
  | {
      ok: true;
      bytes: Uint8Array;
      mime: VideoMime;
      url: string;
      step: Step;
      acquisition: Acquisition;
      attempts: Attempt[];
    }
  | { ok: false; attempts: Attempt[]; tooLarge: boolean };

async function runVideoStep(
  step: Step,
  candidate: VideoCandidate,
  run: VideoExecutors,
): Promise<Fetched> {
  switch (step) {
    case 'data_url':
      return run.dataUrl(candidate.url);
    case 'page_fetch':
      return run.pageFetch(candidate.url);
    case 'fetch_include':
      return run.backgroundFetch(candidate.url, 'include', { stayPublic: candidate.fromPage });
    case 'fetch_omit':
      return run.backgroundFetch(candidate.url, 'omit', { stayPublic: candidate.fromPage });
    default:
      return { ok: false, error: `no_route ${step}` };
  }
}

/**
 * Tries each candidate with its steps until one returns video bytes. A body that is not a video
 * file (an HTML page, an image) counts as a failure. A file over the cap stops the search: the
 * other candidates are the same video.
 */
export async function acquireVideo(
  candidates: VideoCandidate[],
  context: VideoPlanContext,
  run: VideoExecutors,
): Promise<VideoAcquireResult> {
  const attempts: Attempt[] = [];
  for (const candidate of candidates) {
    for (const step of videoSteps(candidate, context)) {
      let fetched: Fetched;
      try {
        fetched = await runVideoStep(step, candidate, run);
      } catch (error) {
        fetched = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (!fetched.ok) {
        attempts.push({ url: candidate.url, step, error: fetched.error });
        if (fetched.error === 'too_large') return { ok: false, attempts, tooLarge: true };
        continue;
      }
      if (fetched.bytes.byteLength > MAX_VIDEO_BYTES) {
        attempts.push({ url: candidate.url, step, error: 'too_large' });
        return { ok: false, attempts, tooLarge: true };
      }
      const mime = sniffVideoMime(fetched.bytes);
      if (!mime) {
        attempts.push({
          url: candidate.url,
          step,
          error: `not_video ${fetched.contentType ?? 'none'}`,
        });
        continue;
      }
      return {
        ok: true,
        bytes: fetched.bytes,
        mime,
        url: candidate.url,
        step,
        acquisition: STEP_ACQUISITION[step] ?? 'page_local',
        attempts,
      };
    }
  }
  return { ok: false, attempts, tooLarge: false };
}

// -- poster, duration and size ----------------------------------------------------------------

/** What the event page reads from a video file. */
export interface ProbedVideo {
  width: number | null;
  height: number | null;
  /** Seconds; null when not known. */
  duration: number | null;
  /** The poster frame, near posterTime(duration); null when it could not be drawn. */
  frame: DecodedImage | null;
  /** Why there is no frame. */
  frameError?: string;
}

/** Reads a video file's size, duration and poster frame. The event page uses `eventPageVideo`. */
export interface VideoProbe {
  probe(blob: Blob): Promise<ProbedVideo>;
}

/** The poster frame's time: min(1 s, 10% of the duration), 0 when the duration is not known. */
export function posterTime(duration: number | null): number {
  return duration && duration > 0 ? Math.min(1, duration * 0.1) : 0;
}

/** Seconds with at most 3 decimals; null for a value that is not a finite positive number. */
export function roundDuration(seconds: number | null | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.round(seconds * 1000) / 1000;
}

function once(target: HTMLVideoElement, event: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`${event}_timeout`)), ms);
    const ok = () => done();
    const failed = () =>
      done(
        new Error(`video_error ${target.error?.code ?? ''} ${target.error?.message ?? ''}`.trim()),
      );
    const done = (error?: Error) => {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener('error', failed);
      if (error) reject(error);
      else resolve();
    };
    target.addEventListener(event, ok, { once: true });
    target.addEventListener('error', failed, { once: true });
  });
}

/**
 * A <video> in the event page plays an object URL of the file (the extension's own Blob, so the
 * frame is not cross-origin), seeks to the poster time and copies that frame to an ImageBitmap.
 */
export const eventPageVideo: VideoProbe = {
  async probe(blob) {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    try {
      const loaded = once(video, 'loadedmetadata', VIDEO_PROBE_TIMEOUT_MS);
      video.src = url;
      await loaded;
      const duration = roundDuration(video.duration);
      const width = video.videoWidth || null;
      const height = video.videoHeight || null;
      let frame: DecodedImage | null = null;
      let frameError: string | undefined = width && height ? undefined : 'no_size';
      if (width && height) {
        try {
          const at = posterTime(duration);
          if (at > 0) {
            const seeked = once(video, 'seeked', VIDEO_PROBE_TIMEOUT_MS);
            video.currentTime = at;
            await seeked;
          }
          if (video.readyState < 2) await once(video, 'loadeddata', VIDEO_PROBE_TIMEOUT_MS);
          const bitmap = await createImageBitmap(video);
          frame = {
            width: bitmap.width,
            height: bitmap.height,
            source: bitmap,
            close: () => bitmap.close(),
          };
        } catch (error) {
          frame = null;
          frameError = error instanceof Error ? `${error.name} ${error.message}` : String(error);
        }
      }
      return { width, height, duration, frame, ...(frameError ? { frameError } : {}) };
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  },
};

/** A video file ready for its local commit (save.ts saveNewVideo). */
export interface PreparedVideo {
  bytes: Uint8Array;
  mime: VideoMime;
  sha256: string;
  width: number | null;
  height: number | null;
  duration: number | null;
  /** The poster's thumbnail and dominant color; null when no frame was drawn. */
  poster: Pick<PreparedImage, 'thumbnail' | 'dominantColor'> | null;
  /** Why the probe gave no metadata or frame (for the log). */
  probeError?: string;
}

/**
 * sha256, then the size, duration and poster frame from the bytes, the frame made into the
 * ≤512 px thumbnail as an image's (makeThumbnail). A file the probe cannot read is still saved:
 * its poster then comes from the page (the caller's fallbacks).
 */
export async function prepareVideo(
  bytes: Uint8Array,
  mime: VideoMime,
  probe: VideoProbe,
  canvas: Pick<CanvasBackend, 'surface'>,
): Promise<PreparedVideo> {
  const sha256 = await sha256Hex(bytes);
  let probed: ProbedVideo = { width: null, height: null, duration: null, frame: null };
  let probeError: string | undefined;
  try {
    probed = await probe.probe(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
    if (!probed.frame) probeError = probed.frameError ?? 'no_frame';
  } catch (error) {
    // No metadata: the poster comes from the page.
    probeError = error instanceof Error ? error.message : String(error);
  }
  let poster: PreparedVideo['poster'] = null;
  const frame = probed.frame;
  if (frame) {
    try {
      const thumb = await makeThumbnail(new Blob(), {
        decode: async () => frame,
        surface: (w, h) => canvas.surface(w, h),
      });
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
      frame.close();
      poster = null;
    }
  }
  return {
    bytes,
    mime,
    sha256,
    width: probed.width,
    height: probed.height,
    duration: roundDuration(probed.duration),
    poster,
    ...(probeError ? { probeError } : {}),
  };
}
