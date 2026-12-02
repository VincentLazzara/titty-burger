// Videos (WP-10.60): a video whose file we have is STORED (its bytes in Storage, like an image's,
// as role `original` with a video/* mime); a video we could not keep (a YouTube or Vimeo page, a
// stream, one over the size cap) is LINKED: its poster and its page. Both are type `video`; an
// older item of type `file` with a video original (a Mac import) is a stored video too.
//
// The embed of a linked YouTube or Vimeo video is built from the id parsed out of its address,
// never from the address itself (the same hosts and paths as site_layout's kindFromUrl).
import { captureVideoMime } from '@saver/extension/acquire/file_rules';
import {
  MAX_VIDEO_BYTES,
  sniffVideoMime,
  type VideoMime,
} from '@saver/extension/acquire/video_mime';
import type { Row } from '@saver/extension/sync/merge';

/** The largest video kept as a file (the extension and web capture refuse more). */
export { MAX_VIDEO_BYTES, sniffVideoMime, type VideoMime };

export const isVideoMime = (mime: unknown): boolean =>
  typeof mime === 'string' && /^video\//i.test(mime);

const live = (a: Row) => a.deleted_at == null;

/**
 * A stored video's file: a `video` item's video/* or audio/* original (status counts any original
 * of a video), or an older `file`'s video/* original (a Mac import; a sound file stays a file).
 * Null for a linked video and for anything else. Its upload may still be pending (this browser
 * then plays its own copy of the bytes), or have failed.
 */
export function storedVideo(item: Row, assets: readonly Row[] | undefined): Row | null {
  if (item.type !== 'video' && item.type !== 'file') return null;
  const media = (m: unknown) =>
    isVideoMime(m) || (item.type === 'video' && typeof m === 'string' && /^audio\//i.test(m));
  return (assets ?? []).find((a) => a.role === 'original' && live(a) && media(a.mime)) ?? null;
}

export type EmbedProvider = 'youtube' | 'vimeo';

export interface Embed {
  provider: EmbedProvider;
  id: string;
  /** The player's address, built from the id alone. */
  src: string;
}

const bare = (h: string) => h.replace(/^(www|m|mobile)\./, '').toLowerCase();
/** Only these characters ever reach a player address (YouTube's ids are 11 of them). */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VIMEO_ID = /^\d{1,20}$/;

function parse(url: unknown): URL | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

/** The YouTube video id of a watch, youtu.be, shorts, live or embed address. */
function youtubeId(u: URL): string | null {
  const h = bare(u.hostname);
  const parts = u.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (h === 'youtu.be') id = parts[0] ?? null;
  else if (h === 'youtube.com' || h === 'music.youtube.com' || h === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed')
      id = parts[1] ?? null;
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/** The Vimeo video id of vimeo.com/<id> or player.vimeo.com/video/<id>. */
function vimeoId(u: URL): string | null {
  const h = bare(u.hostname);
  const parts = u.pathname.split('/').filter(Boolean);
  const id =
    h === 'vimeo.com' ? parts[0] : h === 'player.vimeo.com' && parts[0] === 'video' ? parts[1] : '';
  return id && VIMEO_ID.test(id) ? id : null;
}

/** The player of a linked YouTube or Vimeo video, or null. */
export function linkedEmbed(sourceUrl: unknown): Embed | null {
  const u = parse(sourceUrl);
  if (!u) return null;
  const yt = youtubeId(u);
  if (yt)
    return { provider: 'youtube', id: yt, src: `https://www.youtube-nocookie.com/embed/${yt}` };
  const vm = vimeoId(u);
  if (vm) return { provider: 'vimeo', id: vm, src: `https://player.vimeo.com/video/${vm}` };
  return null;
}

/** The player's address starting at `start` seconds (and playing, when asked). */
export function embedSrc(embed: Embed, opts: { start?: number; autoplay?: boolean } = {}): string {
  const start = Math.max(0, Math.floor(opts.start ?? 0));
  if (embed.provider === 'youtube') {
    const q = new URLSearchParams();
    if (opts.autoplay) q.set('autoplay', '1');
    if (start) q.set('start', String(start));
    const s = q.toString();
    return s ? `${embed.src}?${s}` : embed.src;
  }
  const q = opts.autoplay ? '?autoplay=1' : '';
  return `${embed.src}${q}${start ? `#t=${start}s` : ''}`;
}

/** A video can play here: its file is stored, or it is a YouTube or Vimeo video. */
export function playable(item: Row, assets: readonly Row[] | undefined): boolean {
  if (storedVideo(item, assets)) return true;
  return item.type === 'video' && linkedEmbed(item.source_url) !== null;
}

/** items.source_facts.duration in whole seconds, when known. */
export function videoSeconds(item: Row): number | null {
  const f = item.source_facts;
  const v =
    f && typeof f === 'object' && !Array.isArray(f)
      ? (f as Record<string, unknown>).duration
      : undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** A duration for source_facts: seconds with at most 3 decimals, or null. */
export function factDuration(seconds: number): number | null {
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) / 1000 : null;
}

/**
 * The video type of a dropped or pasted file (web capture), or null: the extension's rule
 * (acquire/file_rules.ts: its allowlist sniffer, never a file the browser calls an image, Ogg only
 * as video/ogg), so both clients keep the same files as videos.
 */
export { captureVideoMime };
