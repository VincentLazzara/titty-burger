// Capture on the web (WP-10.28, R-51, ADR-0015 §4, CAP-11): what the capture bar and window-wide
// paste and drop save. A URL alone is a `bookmark` (the link-preview queue finds it: its
// preview_checked_at is empty); text that is only links (several URLs, or a title line and its
// URL; captureLinks, AU-6) is one bookmark per URL; an image is an `image` and any other file a `file`, each with its
// original bytes in the account database and an upload queue entry, so the BlobStore sends it by
// TUS when the browser is online. A video file (its bytes say mp4, WebM, QuickTime or Ogg, by the
// extension's sniffer) is a stored `video` (WP-10.60): its original, a poster frame as its
// thumbnail and cover, its running time in source_facts; up to 200 MB (MAX_VIDEO_BYTES), where
// other files stop at 50 MB. Inside a collection the items join it. Capture never makes a
// `product` or an `auction`: their values come only from device-side reads.
//
// Hashing and thumbnails run first, because an await on anything but IndexedDB ends a Dexie
// transaction; then one transaction writes the whole batch, and its commit is what "Saved" means.
import { prepareImage, assetRow, putAsset, writeCover } from '@saver/extension/acquire/save';
import type { CanvasBackend } from '@saver/extension/blob/thumbnail';
import { sha256Hex } from '@saver/extension/blob/sha256';
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import { sourceDomain } from '@saver/extension/sync/tags';
import { personTitle } from '../core/text';
import { captureVideoMime, MAX_VIDEO_BYTES } from '../core/video';
import { probeVideo, type VideoFacts, type VideoProbe } from './video_probe';

/** The storage limit of one object (supabase/config.toml `file_size_limit`). */
export const MAX_CAPTURE_BYTES = 50 * 2 ** 20;
export { MAX_VIDEO_BYTES };
/** How many leading bytes say what a file is. */
const HEAD_BYTES = 64;
/** How a file the browser gives without a type is stored. */
const UNKNOWN_MIME = 'application/octet-stream';

/** A URL saves as a bookmark; `title`, when given, is the words that came with it (AU-6). */
export type CaptureInput =
  { kind: 'url'; url: string; title?: string | null } | { kind: 'file'; file: Blob; name: string };

/** `video_too_large`: a video over MAX_VIDEO_BYTES (other files: `too_large`, 50 MB). */
export type CaptureFailure = 'too_large' | 'video_too_large' | 'unreadable' | 'error';

export interface CaptureResult {
  /** The ids of the items committed, in the order given. */
  saved: string[];
  /** What was not saved, and why; `input` is what Retry sends again. */
  failed: { input: CaptureInput; name: string; reason: CaptureFailure }[];
}

/**
 * A URL without the punctuation prose puts after it ("see https://example.com/a."): trailing
 * . , ; : ! ? go, and a ")" goes unless it closes a "(" in the URL (Wikipedia's "Foo_(bar)").
 */
function trimUrlEnd(value: string): string {
  const count = (s: string, c: string) => s.split(c).length - 1;
  let v = value;
  for (;;) {
    const last = v.at(-1);
    if (last && '.,;:!?'.includes(last)) v = v.slice(0, -1);
    else if (last === ')' && count(v, '(') < count(v, ')')) v = v.slice(0, -1);
    else return v;
  }
}

/** One http(s) URL and nothing else around it, normalized; null for anything else. */
export function captureUrl(text: string): string | null {
  const value = trimUrlEnd(text.trim());
  if (!value || /\s/.test(value) || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** One link in text that is only links: its URL and the line of text before it, if any. */
export interface CaptureLink {
  url: string;
  title: string | null;
}

/** A list's marker before a line: "- ", "* ", "• ", "1. ", "2) ". */
const LIST_MARK = /^(?:[-*\u2022]|\d{1,3}[.)])\s+/u;

/**
 * Text that is only links (AU-6), as the links to save: one or more http(s) URLs, one or several to
 * a line (a list's markers and <angle brackets> allowed), each after at most one line of other
 * text, which becomes its title. That is what a share sheet ("Great lamp" then the URL), a copied
 * list of links and a few links pasted together give. Null for anything else (two lines of text in
 * a row, text after the last URL, words and a URL on one line): that text stays a note.
 */
export function captureLinks(text: string): CaptureLink[] | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const links: CaptureLink[] = [];
  let title: string | null = null;
  for (const line of lines) {
    const urls = line
      .replace(LIST_MARK, '')
      .split(/\s+/)
      .map((token) => captureUrl(token.replace(/^<(.+)>$/, '$1')));
    if (urls.every((url) => url !== null)) {
      urls.forEach((url, i) => links.push({ url: url!, title: i === 0 ? title : null }));
      title = null;
    } else if (title === null) {
      title = line;
    } else {
      return null;
    }
  }
  return links.length && title === null ? dedupe(links) : null;
}

/** Each URL once (pasted twice, or dropped with its copy): the first place, the first title. */
function dedupe(links: readonly CaptureLink[]): CaptureLink[] {
  const byUrl = new Map<string, CaptureLink>();
  for (const link of links) {
    const seen = byUrl.get(link.url);
    if (!seen) byUrl.set(link.url, { ...link });
    else if (!seen.title && link.title) seen.title = link.title;
  }
  return [...byUrl.values()];
}

/** Capture inputs for links: one bookmark each. */
export function linkInputs(links: readonly CaptureLink[]): CaptureInput[] {
  return links.map((link) =>
    link.title ? { kind: 'url', url: link.url, title: link.title } : { kind: 'url', url: link.url },
  );
}

/** The links of a drop's text/uri-list (RFC 2483): one per line, "#" lines are comments. */
export function uriListLinks(list: string): CaptureLink[] {
  const links: CaptureLink[] = list
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('#'))
    .map((line) => captureUrl(line))
    .filter((url): url is string => url !== null)
    .map((url) => ({ url, title: null }));
  return dedupe(links);
}

/** Files from a drop, a paste or a picker, as capture inputs. */
export function fileInputs(files: Iterable<File>): CaptureInput[] {
  return [...files].map((file) => ({ kind: 'file', file, name: file.name || '' }));
}

/** A display name for an input (a URL's host and path, a file's name). */
export function inputName(input: CaptureInput): string {
  if (input.kind === 'file') return input.name;
  try {
    const url = new URL(input.url);
    return url.host + (url.pathname === '/' ? '' : url.pathname);
  } catch {
    return input.url;
  }
}

const isImage = (mime: string) => /^image\//i.test(mime);

type Prepared =
  | { input: CaptureInput & { kind: 'url' }; id: string }
  | {
      input: CaptureInput & { kind: 'file' };
      id: string;
      image: Awaited<ReturnType<typeof prepareImage>> | null;
      file: { bytes: Uint8Array; mime: string; sha256: string; width: null; height: null } | null;
    }
  | {
      input: CaptureInput & { kind: 'file' };
      id: string;
      video: {
        file: {
          bytes: Uint8Array;
          mime: string;
          sha256: string;
          width: number | null;
          height: number | null;
        };
        facts: VideoFacts | null;
      };
    };

export class Capture {
  constructor(
    readonly account: Account,
    private readonly canvas?: CanvasBackend,
    private readonly probe: VideoProbe = probeVideo,
  ) {}

  /**
   * Reads and hashes a file (and makes an image's thumbnail, a video's poster) before the
   * transaction.
   */
  private async prepare(input: CaptureInput): Promise<Prepared | CaptureFailure> {
    const id = uuid7();
    if (input.kind === 'url') return { input, id };
    let videoMime: string | null;
    try {
      const head = new Uint8Array(await input.file.slice(0, HEAD_BYTES).arrayBuffer());
      // A sound file (an Ogg or an MP4 the browser calls audio) is kept as a file.
      videoMime = /^audio\//i.test(input.file.type)
        ? null
        : captureVideoMime(head, input.file.type);
    } catch {
      return 'unreadable';
    }
    if (videoMime) {
      if (input.file.size > MAX_VIDEO_BYTES) return 'video_too_large';
    } else if (input.file.size > MAX_CAPTURE_BYTES) return 'too_large';
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await input.file.arrayBuffer());
    } catch {
      return 'unreadable';
    }
    if (videoMime) {
      const sha256 = await sha256Hex(bytes);
      // A file the browser cannot decode is still saved, without a poster.
      const facts: VideoFacts | null = await this.probe(
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: videoMime }),
      ).catch(() => null);
      const file = {
        bytes,
        mime: videoMime,
        sha256,
        width: facts?.width ?? null,
        height: facts?.height ?? null,
      };
      return { input, id, video: { file, facts } };
    }
    const mime = input.file.type || UNKNOWN_MIME;
    if (isImage(mime)) {
      return { input, id, image: await prepareImage(bytes, mime, this.canvas), file: null };
    }
    const sha256 = await sha256Hex(bytes);
    return { input, id, image: null, file: { bytes, mime, sha256, width: null, height: null } };
  }

  /** The rows of one prepared input. Runs inside the batch's transaction. */
  private async write(p: Prepared, collectionId: string | null): Promise<void> {
    const account = this.account;
    if (p.input.kind === 'url') {
      const url = p.input.url;
      await account.write('items', p.id, {
        type: 'bookmark',
        captured_by: 'web',
        title: p.input.title?.trim() || null,
        source_url: url,
        source_domain: sourceDomain(url),
      });
    } else if ('image' in p && p.image) {
      await account.write('items', p.id, { type: 'image', captured_by: 'web', title: null });
      const originalId = uuid7();
      await putAsset(
        account,
        originalId,
        p.image,
        assetRow(account, p.id, 'original', 'import', p.image, null),
      );
      await writeCover(account, p.id, originalId, p.image);
    } else if ('video' in p) {
      const { file, facts } = p.video;
      const duration = facts?.duration ?? null;
      await account.write('items', p.id, {
        type: 'video',
        captured_by: 'web',
        title: personTitle(p.input.name),
        source_kind: 'video',
        source_kind_by: 'page',
        ...(duration !== null ? { source_facts: { duration } } : {}),
      });
      await putAsset(
        account,
        uuid7(),
        file,
        assetRow(account, p.id, 'original', 'import', file, null),
      );
      // The cover is the poster, never the video: a cover is read as a picture everywhere.
      const poster = facts?.poster;
      if (poster) {
        const thumbId = uuid7();
        await putAsset(
          account,
          thumbId,
          poster.thumbnail,
          assetRow(account, p.id, 'thumbnail', 'page_local_reencoded', poster.thumbnail, null),
        );
        await account.write('items', p.id, {
          cover_asset_id: thumbId,
          ...(poster.dominantColor ? { dominant_color: poster.dominantColor } : {}),
        });
      }
    } else if ('file' in p && p.file) {
      await account.write('items', p.id, {
        type: 'file',
        captured_by: 'web',
        // A machine-named file (a content hash or an id) gets no title (ADR-0018 §8).
        title: personTitle(p.input.name),
      });
      const originalId = uuid7();
      await putAsset(
        account,
        originalId,
        p.file,
        assetRow(account, p.id, 'original', 'import', p.file, null),
      );
      await account.write('items', p.id, { cover_asset_id: originalId });
    }
    await account.applyTagRules(p.id, { kind: 'item_created' });
    if (collectionId) {
      const collection = await account.store.row('collections', collectionId);
      if (collection && collection.deleted_at == null) {
        await account.addToCollection(p.id, collectionId);
        await account.applyTagRules(p.id, { kind: 'added_to_collection', collectionId });
      }
    }
  }

  /**
   * Saves the inputs into Home (`collectionId` null) or a collection. Resolves after the local
   * commit: `saved` holds only committed items. A failed commit saves none of the batch.
   */
  async save(inputs: CaptureInput[], collectionId: string | null): Promise<CaptureResult> {
    const result: CaptureResult = { saved: [], failed: [] };
    const ready: Prepared[] = [];
    for (const input of inputs) {
      const p = await this.prepare(input);
      if (typeof p === 'string') result.failed.push({ input, name: inputName(input), reason: p });
      else ready.push(p);
    }
    if (!ready.length) return result;
    try {
      await this.account.store.transaction(async () => {
        for (const p of ready) await this.write(p, collectionId);
      });
      result.saved = ready.map((p) => p.id);
    } catch {
      for (const p of ready) {
        result.failed.push({ input: p.input, name: inputName(p.input), reason: 'error' });
      }
    }
    return result;
  }
}
