// "Save for reading" on a YouTube or Vimeo page that shows one video makes a video item (DEC-10).
// Channels, playlists and home pages are not one video: they save as articles.

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,}$/;
const YOUTUBE_PATH = /^\/(?:shorts|live|embed)\/([^/]+)\/?$/;
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
// vimeo.com/123, /123/abcdef (unlisted hash), /channels/x/123, /groups/x/videos/123,
// /showcase/x/video/123, player.vimeo.com/video/123.
const VIMEO_PATH =
  /^\/(?:(?:channels\/[^/]+|groups\/[^/]+\/videos|showcase\/[^/]+\/video|video)\/)?\d+(?:\/[0-9a-f]+)?\/?$/i;

export type VideoSite = 'youtube' | 'vimeo';

/** The site when `url` is the page of one YouTube or Vimeo video, else null. */
export function videoSite(url: string): VideoSite | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be') {
    return YOUTUBE_ID.test(parsed.pathname.slice(1).replace(/\/$/, '')) ? 'youtube' : null;
  }
  if (YOUTUBE_HOSTS.has(host)) {
    if (parsed.pathname === '/watch') {
      return YOUTUBE_ID.test(parsed.searchParams.get('v') ?? '') ? 'youtube' : null;
    }
    const m = YOUTUBE_PATH.exec(parsed.pathname);
    return m && YOUTUBE_ID.test(m[1]) ? 'youtube' : null;
  }
  if (VIMEO_HOSTS.has(host)) {
    if (host === 'player.vimeo.com' && !parsed.pathname.startsWith('/video/')) return null;
    return VIMEO_PATH.test(parsed.pathname) ? 'vimeo' : null;
  }
  return null;
}
