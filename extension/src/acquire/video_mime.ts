// The video file rules shared by the extension and the web library (WP-10.60): the size cap and
// the type check on a file's first bytes. Pure: no imports, no DOM and no browser API, so any
// layer can import it (`@saver/extension/acquire/video_mime`).

/** The largest video file a save keeps (200 MiB); a larger one is saved as a link. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** The video types a stored original can have (the contract's list). */
export type VideoMime = 'video/mp4' | 'video/webm' | 'video/quicktime' | 'video/ogg';

const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4VH',
  'M4VP',
  'mmp4',
  'dash',
]);

/**
 * The video type of a file from its first bytes; null when it is not one this library keeps.
 * ftyp with an MP4 brand (or `qt  `, QuickTime), never an image brand (avif, heic, mif1); EBML
 * (1A 45 DF A3) whose DocType is webm, or not given in the first bytes; OggS.
 */
export function sniffVideoMime(bytes: Uint8Array): VideoMime | null {
  const b = bytes;
  const ascii = (o: number, len: number) => String.fromCharCode(...b.subarray(o, o + len));
  if (b.length >= 12 && ascii(4, 4) === 'ftyp') {
    const major = ascii(8, 4);
    if (major === 'qt  ') return 'video/quicktime';
    if (MP4_BRANDS.has(major)) return 'video/mp4';
    return null;
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    const head = ascii(4, Math.min(60, b.length - 4));
    return head.includes('matroska') ? null : 'video/webm';
  }
  if (b.length >= 4 && ascii(0, 4) === 'OggS') return 'video/ogg';
  return null;
}
