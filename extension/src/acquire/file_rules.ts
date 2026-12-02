// The rules for a file the user drops or pastes, shared by the extension (acquire/file_capture.ts)
// and the web library (web/src/core/video.ts, web/src/core/text.ts), so both clients keep the same
// files as videos and the same names as titles. Pure: no DOM and no browser API, so any layer can
// import it (`@saver/extension/acquire/file_rules`).
import { sniffVideoMime, type VideoMime } from './video_mime';

/**
 * The video type of a dropped or pasted file, or null: the allowlist sniffer over its first bytes
 * (video_mime.ts), plus two rules of the browser's own type: a file it calls an image is never a
 * video (a camera raw or a HEIF still can look like one), and an Ogg file is a video only when it
 * says video/ogg (most are sound).
 */
export function captureVideoMime(head: Uint8Array, fileType: string): VideoMime | null {
  if (/^image\//i.test(fileType)) return null;
  const mime = sniffVideoMime(head);
  if (mime === 'video/ogg' && fileType.toLowerCase() !== 'video/ogg') return null;
  return mime;
}

// A title a person can read (ADR-0018 §8). A file named by its content hash or an id (a picture
// dragged out of a blob store: "8d405a978a269c….jpg") is a machine name: cards and captions never
// show it, and capture does not store it as a title. Stored titles are not rewritten.

/**
 * 32 or more hex digits (md5, sha1, sha256), optionally "sha256-" first, or a UUID; then an
 * optional extension.
 */
export const MACHINE_NAME =
  /^(?:sha(?:1|256|512)[-_])?(?:[0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]{1,5})?$/i;

export function isMachineName(name: string): boolean {
  return MACHINE_NAME.test(name.trim());
}

/** The value as a title to show, or null when it is empty, not text, or a machine name. */
export function personTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean && !isMachineName(clean) ? value : null;
}
